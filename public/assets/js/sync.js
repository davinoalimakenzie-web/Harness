/* =========================================================
   sync.js — Sinkronisasi Terpadu Mini App & Browser Link
   =========================================================
   TUJUAN:
   Input lewat mana pun (link browser maupun Telegram Mini App)
   saat disinkronisasi WAJIB tersimpan menjadi satu tanpa ada
   data yang hilang atau terduplikasi.

   TRANSPORT:
   Tabel `vault` di Supabase, kunci: `cashflow_data`.
   Berfungsi 100% baik di Telegram Mini App maupun di browser
   biasa (Chrome, Safari, dsb.) via REST API Supabase.

   MEKANISME PENGGABUNGAN (2-Way Merge):
   - Transaksi (txs): digabung berdasarkan id & idem_key.
     Jika salah satu dihapus (deleted_at), tombstone dipertahankan.
     Transaksi baru dari perangkat manapun digabung ke dalam daftar.
   - Catatan (notes): digabung per id, timestamp terbaru menang.
   - Akun (accounts): digabung per id.
   - Kategori (categories): digabung per id.
   - Dana Bank (bank): entri digabung per id, wajibBulanan & pelunasanBulanan digabung.
   - Mas Cim (mascim): orders, parts, payments, cashflow, bank digabung per id.
   ========================================================= */
(function (w) {
  'use strict';

  var VAULT_KEY = 'cashflow_data';
  var PUSH_DEBOUNCE_MS = 400;
  var AUTO_PULL_MS = 30000;
  var SILENT_COOLDOWN_MS = 3000;

  var status = {
    online: true,
    configured: true,
    lastSync: null,
    lastCount: 0,
    lastError: null,
    isSyncing: false
  };

  var pushTimer = null;
  var autoTimer = null;
  var isPulling = false;
  var isPushing = false;
  var pendingRepush = false;
  var pushPromise = null;
  var lastPullAt = 0;
  var lastLocalMutationAt = 0;

  function emitSyncStatus() {
    try {
      if (w.dispatchEvent && typeof w.CustomEvent === 'function') {
        w.dispatchEvent(new w.CustomEvent('nava:syncstatus'));
      }
    } catch (e) {}
  }

  function S() { return w.Store; }

  /* ------------------------------------------------------------
     Helper Gabung Transaksi (Dua Arah & Aman)
     ------------------------------------------------------------ */
  function mergeTxs(localList, remoteList) {
    var byKey = {};
    var result = [];

    function getKey(t) {
      if (!t) return null;
      return t.id || t.idem_key || null;
    }

    // Masukkan remote terlebih dahulu
    (remoteList || []).forEach(function (r) {
      var k = getKey(r);
      if (!k) return;
      var copy = Object.assign({}, r);
      byKey[r.id] = copy;
      if (r.idem_key) byKey[r.idem_key] = copy;
      result.push(copy);
    });

    var added = 0;
    var updated = 0;
    var remoteNeedsPush = false;

    // Gabungkan lokal
    (localList || []).forEach(function (l) {
      var k = getKey(l);
      if (!k) return;
      var match = byKey[l.id] || (l.idem_key && byKey[l.idem_key]);
      if (!match) {
        // Transaksi lokal yang belum ada di remote -> tambahkan
        var copyL = Object.assign({}, l);
        result.push(copyL);
        byKey[l.id] = copyL;
        if (l.idem_key) byKey[l.idem_key] = copyL;
        added++;
        remoteNeedsPush = true;
      } else {
        var changed = false;
        // 1. Tombstone soft delete vs pemulihan (restore) terbaru
        if (l.deleted_at && !match.deleted_at) {
          if (match.restored_at && match.restored_at > l.deleted_at) {
            l.deleted_at = null;
            l.restored_at = match.restored_at;
            l.updated_at = match.updated_at || match.restored_at;
            changed = true;
          } else {
            match.deleted_at = l.deleted_at;
            match.updated_at = l.updated_at || l.deleted_at;
            changed = true;
            remoteNeedsPush = true;
          }
        } else if (match.deleted_at && !l.deleted_at) {
          if (l.restored_at && l.restored_at > match.deleted_at) {
            match.deleted_at = null;
            match.restored_at = l.restored_at;
            match.updated_at = l.updated_at || l.restored_at;
            changed = true;
            remoteNeedsPush = true;
          } else {
            l.deleted_at = match.deleted_at;
            l.updated_at = match.updated_at || match.deleted_at;
            changed = true;
          }
        }

        // 2. Data terbaru menang (perbandingan waktu)
        var lTime = l.updated_at || l.created_at || '';
        var mTime = match.updated_at || match.created_at || '';
        if (lTime > mTime) {
          Object.assign(match, l);
          changed = true;
          remoteNeedsPush = true;
        } else if (mTime > lTime) {
          Object.assign(l, match);
          changed = true;
        }
        if (changed) updated++;
      }
    });

    return { list: result, added: added, updated: updated, remoteNeedsPush: remoteNeedsPush };
  }

  /* ------------------------------------------------------------
     Helper Gabung Catatan (Notes)
     ------------------------------------------------------------ */
  function mergeNotes(localNotes, remoteNotes) {
    var byId = {};
    var result = [];
    (remoteNotes || []).forEach(function (r) {
      if (!r || !r.id) return;
      var copy = Object.assign({}, r);
      byId[r.id] = copy;
      result.push(copy);
    });
    (localNotes || []).forEach(function (l) {
      if (!l || !l.id) return;
      var match = byId[l.id];
      if (!match) {
        var copyL = Object.assign({}, l);
        result.push(copyL);
        byId[l.id] = copyL;
      } else {
        var lTime = l.updatedAt || l.createdAt || '';
        var mTime = match.updatedAt || match.createdAt || '';
        if (lTime >= mTime) Object.assign(match, l);
        else Object.assign(l, match);
      }
    });
    return result;
  }

  /* ------------------------------------------------------------
     Helper Gabung Akun (Accounts)
     ------------------------------------------------------------ */
  function mergeAccounts(localAccs, remoteAccs) {
    var byId = {};
    var result = [];
    (remoteAccs || []).forEach(function (r) {
      if (!r || !r.id) return;
      byId[r.id] = r;
      result.push(Object.assign({}, r));
    });
    (localAccs || []).forEach(function (l) {
      if (!l || !l.id) return;
      if (!byId[l.id]) {
        result.push(l);
        byId[l.id] = l;
      }
    });
    return result.length ? result : localAccs;
  }

  /* ------------------------------------------------------------
     Helper Gabung Kategori (Categories)
     ------------------------------------------------------------ */
  function mergeCategories(localCats, remoteCats) {
    var byId = {};
    var result = [];
    (remoteCats || []).forEach(function (r) {
      if (!r || !r.id) return;
      byId[r.id] = r;
      result.push(Object.assign({}, r));
    });
    (localCats || []).forEach(function (l) {
      if (!l || !l.id) return;
      if (!byId[l.id]) {
        result.push(l);
        byId[l.id] = l;
      }
    });
    return result.length ? result : localCats;
  }

  /* ------------------------------------------------------------
     Helper Gabung Kategori Catatan (noteCategories)
     ------------------------------------------------------------ */
  function mergeNoteCategories(localList, remoteList) {
    var byKey = {};
    var res = [];
    function ingest(list) {
      (Array.isArray(list) ? list : []).forEach(function (c) {
        var obj = typeof c === 'string' ? { name: c, subs: [] } : c;
        if (!obj || !obj.name) return;
        var nm = String(obj.name).trim();
        if (!nm) return;
        var k = nm.toLowerCase();
        if (!byKey[k]) {
          byKey[k] = { name: nm, subs: [], _s: {} };
          res.push(byKey[k]);
        }
        (Array.isArray(obj.subs) ? obj.subs : []).forEach(function (s) {
          var sn = String(s || '').trim();
          if (!sn) return;
          var sk = sn.toLowerCase();
          if (!byKey[k]._s[sk]) {
            byKey[k]._s[sk] = true;
            byKey[k].subs.push(sn);
          }
        });
      });
    }
    ingest(remoteList);
    ingest(localList);
    return res.map(function (c) { return { name: c.name, subs: c.subs }; });
  }

  /* ------------------------------------------------------------
     Helper Gabung Target Financial (targetFinancial)
     ------------------------------------------------------------ */
  function mergeTargetFinancial(localTF, remoteTF) {
    if (!remoteTF) return localTF;
    if (!localTF) return remoteTF;
    var normFn = (w.Store && typeof w.Store.normalizeTargetFinancial === 'function')
      ? w.Store.normalizeTargetFinancial
      : function (x) { return x; };
    var l = normFn(localTF);
    var r = normFn(remoteTF);
    var delMap = {};
    (l.deletedTargetIds || []).concat(r.deletedTargetIds || []).forEach(function (id) {
      if (id) delMap[id] = true;
    });
    var byId = {};
    var mergedTargets = [];
    (r.targets || []).forEach(function (t) {
      if (!t || !t.id || delMap[t.id]) return;
      var copy = Object.assign({}, t);
      byId[t.id] = copy;
      mergedTargets.push(copy);
    });
    (l.targets || []).forEach(function (t) {
      if (!t || !t.id || delMap[t.id]) return;
      var match = byId[t.id];
      if (!match) {
        var copy = Object.assign({}, t);
        byId[t.id] = copy;
        mergedTargets.push(copy);
      } else {
        var lt = t.updatedAt || '';
        var rt = match.updatedAt || '';
        if (lt >= rt) Object.assign(match, t);
      }
    });
    var lUpd = l.updatedAt || '';
    var rUpd = r.updatedAt || '';
    var winner = (lUpd >= rUpd) ? l : r;
    return normFn(Object.assign({}, winner, {
      deletedTargetIds: Object.keys(delMap),
      targets: mergedTargets
    }));
  }

  /* ------------------------------------------------------------
     Helper Gabung Mas Cim (Orders, Parts, Payments, Cashflow, Bank)
     ------------------------------------------------------------ */
  function mergeMascim(localM, remoteM) {
    if (!remoteM) return localM;
    if (!localM) return remoteM;

    // Kumpulkan ID terhapus dari kedua belah pihak agar tidak bangkit kembali saat sync
    function collectMap(a, b) {
      var m = {};
      (a || []).concat(b || []).forEach(function (id) { if (id) m[id] = true; });
      return m;
    }
    var deletedMap = collectMap(localM.deletedOrderIds, remoteM.deletedOrderIds);
    var delPartMap = collectMap(localM.deletedPartIds, remoteM.deletedPartIds);
    var delPayMap = collectMap(localM.deletedPaymentIds, remoteM.deletedPaymentIds);
    var delBankMap = collectMap(localM.deletedBankIds, remoteM.deletedBankIds);
    var delCfMap = collectMap(localM.deletedCashflowIds, remoteM.deletedCashflowIds);

    function mergeById(localArr, remoteArr, timeProp, checkOrder, itemDelMap) {
      var map = {};
      var res = [];
      (remoteArr || []).forEach(function (r) {
        if (!r || !r.id) return;
        if (deletedMap[r.id] || (checkOrder && deletedMap[r.orderId])) return;
        if (itemDelMap && itemDelMap[r.id]) return;
        var copy = Object.assign({}, r);
        map[r.id] = copy;
        res.push(copy);
      });
      (localArr || []).forEach(function (l) {
        if (!l || !l.id) return;
        if (deletedMap[l.id] || (checkOrder && deletedMap[l.orderId])) return;
        if (itemDelMap && itemDelMap[l.id]) return;
        var match = map[l.id];
        if (!match) {
          var copyL = Object.assign({}, l);
          res.push(copyL);
          map[l.id] = copyL;
        } else {
          var lTime = (timeProp ? l[timeProp] : '') || l.updatedAt || l.createdAt || '';
          var mTime = (timeProp ? match[timeProp] : '') || match.updatedAt || match.createdAt || '';
          if (lTime >= mTime) Object.assign(match, l);
          else Object.assign(l, match);
        }
      });
      return res;
    }

    var mergedOrders = mergeById(localM.orders, remoteM.orders, 'updatedAt', false);
    var mergedParts = mergeById(localM.parts, remoteM.parts, 'createdAt', true, delPartMap);
    var mergedPayments = mergeById(localM.payments, remoteM.payments, 'createdAt', true, delPayMap);
    var mergedCashflow = mergeById(localM.cashflow, remoteM.cashflow, 'createdAt', true, delCfMap);
    var mergedBank = mergeById(localM.bank, remoteM.bank, 'createdAt', true, delBankMap);

    // Gabungkan pool deletedOrders untuk nota yang masuk arsip sementara
    var delOrdMap = {};
    var activeOrderMap = {};
    mergedOrders.forEach(function (o) { if (o && o.id) activeOrderMap[o.id] = true; });
    var mergedDeletedOrders = [];
    (remoteM.deletedOrders || []).concat(localM.deletedOrders || []).forEach(function (d) {
      if (!d || !d.id || activeOrderMap[d.id]) return;
      if (!delOrdMap[d.id]) {
        delOrdMap[d.id] = Object.assign({}, d);
        mergedDeletedOrders.push(delOrdMap[d.id]);
      } else {
        var dTime = d.deletedAt || d.updatedAt || '';
        var mTime = delOrdMap[d.id].deletedAt || delOrdMap[d.id].updatedAt || '';
        if (dTime >= mTime) Object.assign(delOrdMap[d.id], d);
      }
    });

    if (mergedOrders.length === 0) {
      mergedParts = [];
      mergedPayments = [];
      mergedCashflow = [];
      mergedBank = [];
    } else {
      mergedCashflow = mergedCashflow.filter(function (c) { return !c.orderId || activeOrderMap[c.orderId]; });
      mergedParts = mergedParts.filter(function (p) { return activeOrderMap[p.orderId]; });
      mergedPayments = mergedPayments.filter(function (p) { return activeOrderMap[p.orderId]; });
      mergedBank = mergedBank.filter(function (b) { return activeOrderMap[b.orderId]; });
    }

    var noteCounter = Math.max(
      (localM.settings && localM.settings.noteCounter) || 0,
      (remoteM.settings && remoteM.settings.noteCounter) || 0
    );

    var bankInit = mergedOrders.length === 0 ? 0 : Math.max(
      (localM.settings && localM.settings.bankFundInitial) || 0,
      (remoteM.settings && remoteM.settings.bankFundInitial) || 0
    );

    return {
      version: 1,
      settings: Object.assign({}, remoteM.settings, localM.settings, { noteCounter: noteCounter, bankFundInitial: bankInit, seeded: true }),
      deletedOrderIds: Object.keys(deletedMap),
      deletedPartIds: Object.keys(delPartMap),
      deletedPaymentIds: Object.keys(delPayMap),
      deletedBankIds: Object.keys(delBankMap),
      deletedCashflowIds: Object.keys(delCfMap),
      orders: mergedOrders,
      deletedOrders: mergedDeletedOrders,
      parts: mergedParts,
      payments: mergedPayments,
      cashflow: mergedCashflow,
      bank: mergedBank
    };
  }

  /* ------------------------------------------------------------
     Helper Gabung Dana Bank (nava.bank.v1)
     ------------------------------------------------------------ */
  function mergeBank(localB, remoteB) {
    if (!remoteB) return localB;
    if (!localB) return remoteB;

    // Periksa resetAt: jika salah satu sisi telah di-reset,
    // entri lama sebelum resetAt dibuang permanen!
    var localReset = localB.resetAt ? new Date(localB.resetAt).getTime() : 0;
    var remoteReset = remoteB.resetAt ? new Date(remoteB.resetAt).getTime() : 0;
    var resetTime = Math.max(localReset, remoteReset);

    var deletedMap = {};
    (localB.deletedIds || []).concat(remoteB.deletedIds || []).forEach(function (id) {
      if (id) deletedMap[id] = true;
    });

    var map = {};
    var seenWajib = {};
    var resEntries = [];

    function processBankEntry(entry) {
      if (!entry || !entry.id || deletedMap[entry.id]) return;
      if (resetTime > 0) {
        var eTime = new Date(entry.createdAt || entry.date || 0).getTime();
        if (eTime <= resetTime) return;
      }
      // Cegah duplikasi kas wajib per-transaksi antar-perangkat
      if (entry.kind === 'wajib' && entry.txId) {
        var wKey = entry.txId + '_' + (entry.fund === 'sdh' ? 'sdh' : 'darurat');
        if (seenWajib[wKey]) return;
        seenWajib[wKey] = true;
      }
      if (!map[entry.id]) {
        var copy = Object.assign({}, entry);
        map[entry.id] = copy;
        resEntries.push(copy);
      }
    }

    (remoteB.entries || []).forEach(processBankEntry);
    (localB.entries || []).forEach(processBankEntry);

    var initial = 0;
    if (resetTime > 0) {
      initial = (localReset >= remoteReset) ? Number(localB.initial || 0) : Number(remoteB.initial || 0);
    } else {
      initial = Math.max(Number(localB.initial || 0), Number(remoteB.initial || 0));
    }

    return {
      initial: initial,
      resetAt: resetTime > 0 ? new Date(resetTime).toISOString() : null,
      deletedIds: Object.keys(deletedMap),
      entries: resEntries,
      wajibBulanan: resetTime > 0 ? (localReset >= remoteReset ? (localB.wajibBulanan || {}) : (remoteB.wajibBulanan || {})) : Object.assign({}, remoteB.wajibBulanan, localB.wajibBulanan),
      pelunasanBulanan: resetTime > 0 ? (localReset >= remoteReset ? (localB.pelunasanBulanan || {}) : (remoteB.pelunasanBulanan || {})) : Object.assign({}, remoteB.pelunasanBulanan, localB.pelunasanBulanan)
    };
  }

  /* ------------------------------------------------------------
     PULL: Tarik data dari Supabase vault dan gabungkan ke lokal
     ------------------------------------------------------------ */
  function pull(silent) {
    if (isPulling) return Promise.resolve({ skipped: true });
    if (silent && (Date.now() - lastPullAt) < SILENT_COOLDOWN_MS) return Promise.resolve({ skipped: true });
    if (!w.Supa || typeof w.Supa.vaultGet !== 'function') return Promise.resolve({ skipped: true });

    isPulling = true;
    var pullStartedAt = Date.now();
    lastPullAt = pullStartedAt;
    status.isSyncing = true;

    return w.Supa.vaultGet(VAULT_KEY)
      .then(function (baris) {
        var remote = (baris && baris.isi) || null;
        if (!remote || !remote.txs || !remote.txs.length) {
          // Fallback: periksa cadangan harian terbaru bila cashflow_data masih kosong
          return w.Supa.vaultGet('app:' + new Date().toISOString().slice(0, 10))
            .then(function (snapBaris) {
              if (snapBaris && snapBaris.isi && snapBaris.isi['projectnava.v3']) {
                try {
                  var parsedP = JSON.parse(snapBaris.isi['projectnava.v3']);
                  var parsedM = snapBaris.isi['nava.mascim.local.v1'] ? JSON.parse(snapBaris.isi['nava.mascim.local.v1']) : null;
                  var parsedB = snapBaris.isi['nava.bank.v1'] ? JSON.parse(snapBaris.isi['nava.bank.v1']) : null;
                  return {
                    txs: parsedP.txs || [],
                    notes: parsedP.notes || [],
                    accounts: parsedP.accounts || [],
                    categories: (parsedP.settings && parsedP.settings.categories) || [],
                    mascim: parsedM,
                    bank: parsedB
                  };
                } catch (eP) { return null; }
              }
              return remote;
            });
        }
        return remote;
      })
      .then(function (remote) {
        isPulling = false;
        status.isSyncing = false;
        if (!remote) return { added: 0, updated: 0 };

        var store = S();
        if (!store || !store.state) return { added: 0, updated: 0 };

        var localTxs = store.state.txs || [];
        var merged = mergeTxs(localTxs, remote.txs || []);

        var localLen = localTxs.length;
        var remoteLen = (remote.txs || []).length;
        var hasLocalChanges = (merged.list.length !== localLen) || (merged.added > 0) || (merged.updated > 0);
        var hasRemoteChanges = !!merged.remoteNeedsPush || (merged.list.length !== remoteLen) || (merged.added > 0) || (lastLocalMutationAt > pullStartedAt);

        var localNotes = store.state.notes || [];
        var mergedNotes = (remote.notes && remote.notes.length)
          ? mergeNotes(localNotes, remote.notes)
          : localNotes;
        var notesChanged = (mergedNotes !== localNotes) && (JSON.stringify(mergedNotes) !== JSON.stringify(localNotes));
        var localNoteCats = (store.state.settings && store.state.settings.noteCategories) || [];
        var mergedNoteCats = (remote.noteCategories && remote.noteCategories.length)
          ? mergeNoteCategories(localNoteCats, remote.noteCategories)
          : localNoteCats;
        var noteCatsChanged = (mergedNoteCats !== localNoteCats) && (JSON.stringify(mergedNoteCats) !== JSON.stringify(localNoteCats));
        var localTF = (store.state.settings && store.state.settings.targetFinancial) || null;
        var mergedTF = remote.targetFinancial ? mergeTargetFinancial(localTF, remote.targetFinancial) : localTF;
        var tfChanged = !!(remote.targetFinancial && JSON.stringify(mergedTF) !== JSON.stringify(localTF));

        if (hasLocalChanges || notesChanged || noteCatsChanged || tfChanged) {
          store.state.txs = merged.list;
          if (remote.notes && remote.notes.length) {
            store.state.notes = mergedNotes;
          }
          if (remote.accounts && remote.accounts.length) {
            store.state.accounts = mergeAccounts(store.state.accounts || [], remote.accounts);
          }
          if (!store.state.settings) store.state.settings = {};
          if (remote.categories && remote.categories.length) {
            store.state.settings.categories = mergeCategories(store.state.settings.categories || [], remote.categories);
          }
          if (noteCatsChanged) {
            store.state.settings.noteCategories = mergedNoteCats;
          }
          if (tfChanged && mergedTF) {
            store.state.settings.targetFinancial = mergedTF;
          }
          try { store.saveNow(true); } catch (e) {}

          // Refresh UI
          try { if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render(); } catch (e) {}
          try { if (w.NotesUI && typeof w.NotesUI.render === 'function') w.NotesUI.render(); } catch (e) {}
          try { if (w.TargetUI && typeof w.TargetUI.render === 'function') w.TargetUI.render(); } catch (e) {}
          if (notesChanged && w.PushMgr && typeof w.PushMgr.syncNow === 'function') {
            try { w.PushMgr.syncNow({ immediate: false }); } catch (ePush) {}
          }
        }

        // Gabung Mas Cim jika tersedia
        var mascimChangedFromRemote = false;
        var needLegacyPurgeCheck = false;
        if (remote.mascim && w.MascimLocal && typeof w.MascimLocal._db === 'function') {
          try {
            var localM = w.MascimLocal._db();
            var mergedM = mergeMascim(localM, remote.mascim);
            if (JSON.stringify(localM) !== JSON.stringify(mergedM)) {
              mascimChangedFromRemote = true;
              w.localStorage.setItem('nava.mascim.local.v1', JSON.stringify(mergedM));
              if (typeof w.MascimLocal.reloadCache === 'function') {
                w.MascimLocal.reloadCache(mergedM);
              }
              if (w.MascimUI && typeof w.MascimUI.refresh === 'function') w.MascimUI.refresh();
              else if (w.MascimUI && typeof w.MascimUI.render === 'function') w.MascimUI.render();
            }
            if (!(mergedM && mergedM.settings && mergedM.settings.legacyPurgedAt)) {
              needLegacyPurgeCheck = true;
            }
            if (JSON.stringify(remote.mascim) !== JSON.stringify(mergedM)) {
              hasRemoteChanges = true;
            }
          } catch (eM) {}
        }

        // Gabung Dana Bank jika tersedia
        if (remote.bank && w.NavaBank && typeof w.NavaBank.exportJSON === 'function') {
          try {
            var localB = w.NavaBank.exportJSON();
            var mergedB = mergeBank(localB, remote.bank);
            if (JSON.stringify(localB) !== JSON.stringify(mergedB)) {
              w.NavaBank.importJSON(mergedB);
              try { if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render(); } catch (eR) {}
            }
            if (typeof w.NavaBank.syncAutoWajib === 'function' && store && store.state && Array.isArray(store.state.txs)) {
              w.NavaBank.syncAutoWajib(store.state.txs.filter(function (t) { return !t.deleted_at; }));
            }
            if (JSON.stringify(remote.bank) !== JSON.stringify(w.NavaBank.exportJSON())) {
              hasRemoteChanges = true;
            }
          } catch (eB) {}
        }

        // Pastikan nota uji coba lama & jejak arus kas/Dana Bank yang mungkin
        // baru tertarik dari cloud ikut dibersihkan hanya saat ada perubahan Mas Cim atau belum pernah dicek.
        if ((mascimChangedFromRemote || needLegacyPurgeCheck) && w.MascimLocal && typeof w.MascimLocal.purgeLegacyOrders === 'function') {
          try {
            if (w.MascimLocal.purgeLegacyOrders()) {
              hasRemoteChanges = true;
              try { if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render(); } catch (eR2) {}
              try {
                if (w.MascimUI && typeof w.MascimUI.refresh === 'function') w.MascimUI.refresh();
                else if (w.MascimUI && typeof w.MascimUI.render === 'function') w.MascimUI.render();
              } catch (eM2) {}
            }
          } catch (ePurge) {}
        }

        // Rekonsiliasi aman: isi jika ada nota Done Diambil yang belum punya entri mascim-jasa:*
        if (w.MascimLocal && typeof w.MascimLocal.reconcileMissingJasaToNava === 'function') {
          try {
            if (w.MascimLocal.reconcileMissingJasaToNava() > 0) {
              hasRemoteChanges = true;
              try { if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render(); } catch (eR3) {}
            }
          } catch (eRecSync) {}
        }

        status.online = true;
        status.lastSync = new Date().toISOString();
        status.lastCount = merged.list.filter(function (t) { return !t.deleted_at; }).length;
        status.lastError = null;
        emitSyncStatus();

        // Jika lokal memiliki data yang belum ada di remote, dorong kembali ke remote
        if (hasRemoteChanges || (store.Tx && typeof store.Tx.pendingPush === 'function' && store.Tx.pendingPush().length > 0)) {
          if (lastLocalMutationAt > pullStartedAt) {
            push();
          } else {
            schedulePush();
          }
        }

        return { added: merged.added, updated: merged.updated, total: status.lastCount };
      })
      .catch(function (err) {
        isPulling = false;
        status.isSyncing = false;
        status.lastError = err && err.message ? err.message : String(err);
        emitSyncStatus();
        return { error: status.lastError };
      });
  }

  /* ------------------------------------------------------------
     PUSH: Kirim data lokal saat ini ke Supabase vault
     ------------------------------------------------------------ */
  function push() {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    if (isPushing) {
      pendingRepush = true;
      return pushPromise || Promise.resolve({ queued: true });
    }
    if (!w.Supa || typeof w.Supa.vaultPut !== 'function') return Promise.resolve({ skipped: true });

    var store = S();
    if (!store || !store.state) return Promise.resolve({ skipped: true });

    isPushing = true;
    status.isSyncing = true;
    emitSyncStatus();

    var txs = store.state.txs || [];
    var notes = store.state.notes || [];
    var accounts = store.state.accounts || [];
    var categories = (store.state.settings && store.state.settings.categories) || [];
    var pushedIds = (store.Tx && typeof store.Tx.pendingPush === 'function')
      ? store.Tx.pendingPush().map(function (p) { return p.id; })
      : [];

    var mascimData = null;
    try {
      if (w.MascimLocal && typeof w.MascimLocal._db === 'function') {
        mascimData = w.MascimLocal._db();
      }
    } catch (eM) {}

    var bankData = null;
    try {
      if (w.NavaBank && typeof w.NavaBank.exportJSON === 'function') {
        bankData = w.NavaBank.exportJSON();
      }
    } catch (eB) {}

    var payload = {
      updatedAt: new Date().toISOString(),
      txs: txs,
      notes: notes,
      accounts: accounts,
      categories: categories,
      noteCategories: (store.state.settings && store.state.settings.noteCategories) || [],
      targetFinancial: (store.state.settings && store.state.settings.targetFinancial) || null,
      mascim: mascimData,
      bank: bankData
    };

    var queuedOk = w.Supa.vaultPut(VAULT_KEY, payload);
    if (!queuedOk) {
      isPushing = false;
      status.isSyncing = false;
      pushPromise = null;
      emitSyncStatus();
      return Promise.resolve({ pushed: false, txCount: txs.length });
    }

    var drainPromise = (typeof w.Supa.kuras === 'function')
      ? w.Supa.kuras(true)
      : Promise.resolve({ ok: true });

    pushPromise = Promise.resolve(drainPromise).then(function (kRes) {
      var ok = !kRes || kRes.ok !== false;
      isPushing = false;
      status.isSyncing = false;
      pushPromise = null;
      if (ok) {
        status.lastSync = payload.updatedAt;
        status.online = true;
        status.lastError = null;
        if (pushedIds.length && store.Tx && typeof store.Tx.clearPushed === 'function') {
          try { store.Tx.clearPushed(pushedIds, true); } catch (eClr) {}
        }
      } else {
        status.lastError = (kRes && kRes.err) ? kRes.err : 'Menunggu sinkronisasi';
      }
      emitSyncStatus();
      if (pendingRepush) {
        pendingRepush = false;
        return push();
      }
      return { pushed: ok, txCount: txs.length, err: status.lastError };
    }).catch(function (err) {
      isPushing = false;
      status.isSyncing = false;
      pushPromise = null;
      status.lastError = (err && err.message) ? err.message : 'jaringan';
      emitSyncStatus();
      if (pendingRepush) {
        pendingRepush = false;
        return push();
      }
      return { pushed: false, txCount: txs.length, err: status.lastError };
    });

    return pushPromise;
  }

  /* ------------------------------------------------------------
     Jadwalkan PUSH (Debounced)
     ------------------------------------------------------------ */
  function schedulePush() {
    lastLocalMutationAt = Date.now();
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      push();
    }, PUSH_DEBOUNCE_MS);
  }

  /* ------------------------------------------------------------
     SYNC: Tarik dulu (merge) lalu dorong hasilnya
     ------------------------------------------------------------ */
  function sync() {
    return pull().then(function (r) {
      return push().then(function () { return r; });
    });
  }

  function flushIfPending() {
    try {
      var hasTimer = !!pushTimer;
      var hasTxPending = !!(w.Store && w.Store.Tx && w.Store.Tx.pendingPush && w.Store.Tx.pendingPush().length);
      var hasSupaQueue = !!(w.Supa && w.Supa.status && w.Supa.status().antrean > 0);
      if (hasTimer || hasTxPending) {
        push();
      } else if (hasSupaQueue && w.Supa && typeof w.Supa.kuras === 'function') {
        w.Supa.kuras(true);
      }
    } catch (e) {}
  }

  /* ------------------------------------------------------------
     Mulai & Event Listeners
     ------------------------------------------------------------ */
  function init() {
    // Sinkronisasi otomatis saat pertama kali dibuka
    setTimeout(function () {
      sync();
    }, 800);

    // Sinkronisasi saat kembali aktif atau sebelum meninggalkan tab/aplikasi
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flushIfPending();
      else pull(true);
    });
    w.addEventListener('pagehide', flushIfPending);
    w.addEventListener('focus', function () {
      pull(true);
    });

    // Sinkronisasi berkala tiap 30 detik
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = setInterval(function () {
      if (!document.hidden) {
        flushIfPending();
        pull(true);
      }
    }, AUTO_PULL_MS);

    // Deteksi perubahan dari tab/jendela lain
    w.addEventListener('storage', function (e) {
      if (e && e.key && (e.key === 'projectnava.v3' || e.key === 'nava.mascim.local.v1')) {
        try { if (w.Store && w.Store.load) w.Store.load(); } catch (err) {}
        try { if (w.TxUI && w.TxUI.render) w.TxUI.render(); } catch (err) {}
      }
    });

    return Promise.resolve(true);
  }

  /* Inisialisasi otomatis */
  if (w.document) {
    if (w.document.readyState === 'loading') {
      w.document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  /* ------------------------------------------------------------
     API Kompatibilitas Publik
     ------------------------------------------------------------ */
  w.Sync = {
    init: init,
    pull: pull,
    push: push,
    sync: sync,
    schedulePush: schedulePush,
    pullPool: function () { return Promise.resolve({ added: 0 }); },
    isConfigured: function () { return true; },
    hasInitData: function () { return true; },
    getStatus: function () { return Object.assign({}, status); },
    getConfig: function () { return { baseUrl: 'https://tpolunkalvyrrwodvdov.supabase.co', autoPush: true }; },
    configure: function () { return true; },
    discover: function () { return Promise.resolve('https://tpolunkalvyrrwodvdov.supabase.co'); },
    mascimApi: function () { return Promise.reject(new Error('Bot server tidak aktif')); }
  };

})(window);
