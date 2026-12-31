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

  var VERSI_SINKRON = '20261228f';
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

  var pullAwalOk = false;      // pull cashflow sukses pada sesi ini
  var pullWfAwalOk = false;    // pull workflow sukses pada sesi ini
  var pushTimer = null;
  var autoTimer = null;
  var isPulling = false;
  var isPushing = false;
  var pendingRepush = false;
  var pushPromise = null;
  var lastPullAt = 0;
  var lastLocalMutationAt = 0;
  var pullPromise = null;        // pull yang sedang berjalan (dibagi pemanggil)
  var lastRemoteCashflow = null; // salinan remote cashflow terakhir (basis union push)
  var retryPullTimer = null;
  var retryPullKe = 0;
  var sudahMintaPinOtomatis = false;

  function emitSyncStatus() {
    try {
      if (w.dispatchEvent && typeof w.CustomEvent === 'function') {
        w.dispatchEvent(new w.CustomEvent('nava:syncstatus'));
      }
    } catch (e) {}
  }

  function S() { return w.Store; }

  /* Sync pemilik hanya jalan sesudah gerbang (kunci + sesi pemilik)
     terbuka, dan berhenti lagi selama layar terkunci. Mode mitra
     tidak pernah menyinkronkan cashflow/workflow pemilik. */
  function bolehSync() {
    if (!w.Gate) return true;
    return w.Gate.mode() === 'pemilik' && w.Gate.isReady();
  }
  function tungguGerbangLaluSync() {
    if (!w.Gate || w.Gate.mode() !== 'pemilik') return;
    w.Gate.whenReady().then(function () {
      if (bolehSync()) sync();
    });
  }
  /* Label kejujuran sinkron: selama pull pertama belum berhasil, data
     lokal di layar TIDAK boleh tampak final. Label menetap sampai pull
     sukses, dan bisa diketuk untuk mencoba lagi sekarang. */
  function tampilLabelBasi(pesan) {
    if (!w.document || !w.document.body || !w.document.body.appendChild) return;
    var el = w.document.getElementById('syncStaleLabel');
    if (!pesan) { if (el) el.remove(); return; }
    if (!el) {
      el = w.document.createElement('div');
      el.id = 'syncStaleLabel';
      el.setAttribute('role', 'button');
      el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);' +
        'bottom:calc(env(safe-area-inset-bottom,0px) + 82px);z-index:9998;' +
        'background:#3a2f07;color:#ffe9a8;border:1px solid #8a6d1a;border-radius:999px;' +
        'padding:8px 14px;font:700 12px/1.35 system-ui,sans-serif;cursor:pointer;' +
        'max-width:92vw;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,.45)';
      el.addEventListener('click', function () {
        // Tanpa sesi pemilik (mis. dibuka sidik jari), retry biasa
        // akan gagal sama selamanya: minta PIN sinkronisasi dulu.
        // Kegagalan sesudah PIN TIDAK ditelan: sebabnya ditulis di
        // badge supaya terdiagnosis dari screenshot pemilik.
        if (status.perluPin && w.Gate && typeof w.Gate.mintaPinSinkron === 'function') {
          tampilLabelBasi('Meminta PIN untuk sinkronisasi…');
          w.Gate.mintaPinSinkron().then(function (hasil) {
            if (hasil && hasil.ok) {
              tampilLabelBasi('PIN diterima — menarik data terbaru…');
              return sync();
            }
            var sebab = (hasil && (hasil.err || hasil.status)) || 'sesi belum dibuat';
            tampilLabelBasi('⚠ Sinkronisasi gagal: ' + sebab +
              (hasil && hasil.code ? ' (HTTP ' + hasil.code + ')' : '') +
              '. Ketuk untuk coba lagi');
            return null;
          }).catch(function (e) {
            tampilLabelBasi('⚠ Sinkronisasi gagal: ' +
              ((e && e.message) || 'tidak dikenal') + '. Ketuk untuk coba lagi');
          });
          return;
        }
        tampilLabelBasi('Menarik data terbaru…');
        sync();
      });
      w.document.body.appendChild(el);
    }
    el.textContent = pesan + ' · v' + VERSI_SINKRON;
  }
  /* Pull gagal dicoba lagi sendiri (5/15/30 detik, lalu berkala 30
     detik yang sudah ada) supaya ruang tidak menetap basi hanya karena
     satu kegagalan proxy/timeout sesudah PIN. */
  /* Badge push gagal wajib menyebut sebab + HTTP code, bukan generik:
     pemilik frustrasi karena badge lama tidak memberi petunjuk apa pun. */
  function tampilLabelPushGagal(sebab, code) {
    var teks = String(sebab || 'tidak dikenal');
    tampilLabelBasi('⚠ Belum tersinkron — push gagal: ' + teks +
      (code ? ' (HTTP ' + code + ')' : '') + '. Ketuk untuk coba lagi');
  }
  function jadwalRetryPull() {
    if (retryPullTimer || !bolehSync()) return;
    var jeda = [5000, 15000, 30000][Math.min(retryPullKe, 2)];
    retryPullKe++;
    retryPullTimer = setTimeout(function () {
      retryPullTimer = null;
      if (bolehSync() && !(w.document && w.document.hidden)) pull(false);
    }, jeda);
  }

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

    // Masukkan remote terlebih dahulu (dedupe per id/idem_key: cloud
    // yang terlanjur berisi duplikat tidak menggandakan tampilan).
    (remoteList || []).forEach(function (r) {
      var k = getKey(r);
      if (!k) return;
      var sudah = (r.id && byKey[r.id]) || (r.idem_key && byKey[r.idem_key]);
      if (sudah) {
        var tBaru = r.updated_at || r.created_at || '';
        var tLama = sudah.updated_at || sudah.created_at || '';
        if (tBaru > tLama) Object.assign(sudah, r);
        return;
      }
      var copy = Object.assign({}, r);
      if (r.id) byKey[r.id] = copy;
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
        /* Terbaru menang per entri, termasuk tombstone: hapus vs
           edit/pulihkan diputuskan dari cap waktu paling baru, bukan
           hapus selalu menang. Waktu edit = updated_at (restore/remove
           mengisinya), cadangan restored_at/deleted_at/created_at. */
        function waktuEntri(t) {
          return t.updated_at || t.restored_at || t.deleted_at || t.created_at || '';
        }
        var lTime = waktuEntri(l);
        var mTime = waktuEntri(match);
        // Bandingkan tanpa peka urutan field (normalisasi lokal
        // mengurutkan field berbeda dari salinan cloud).
        function sidik(t) {
          return Object.keys(t).sort().map(function (k) {
            return k + '=' + JSON.stringify(t[k]);
          }).join('|');
        }
        var samaIsi = sidik(l) === sidik(match);
        if (samaIsi) return;
        if (lTime > mTime) {
          Object.assign(match, l);
          remoteNeedsPush = true;
          updated++;
        } else {
          /* Remote lebih baru, atau seri tetapi isi beda: cloud adalah
             acuan bersama antarperangkat (lokal origin baru bisa
             ter-normalisasi/terpotong field-nya), jadi remote menang
             dan lokal diperbarui. Edit lokal sah selalu menaikkan
             updated_at, sehingga tidak kalah oleh aturan seri ini. */
          Object.assign(l, match);
          updated++;
        }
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
    var lockedSubs = {
      'out-harian': { 'keluarga': true, 'belanja dapur': true },
      'out-bulanan': { 'belanja dapur': true, 'galon': true, 'gas': true }
    };

    function mergeSubs(catId, remoteSubs, localSubs) {
      var out = [];
      var seen = {};
      var skipMap = lockedSubs[catId] || null;
      function ingest(list) {
        (Array.isArray(list) ? list : []).forEach(function (s) {
          var name = String(typeof s === 'string' ? s : (s && s.n) || '').trim();
          if (!name) return;
          var ov = (s && typeof s === 'object' && s.override) ? String(s.override).trim() : '';
          var low = name.toLowerCase();
          var ovLow = ov.toLowerCase();
          if (skipMap && (skipMap[low] || skipMap[ovLow])) return;
          var key = ovLow ? (low + '|' + ovLow) : low;
          if (!seen[key]) {
            seen[key] = true;
            out.push(typeof s === 'string' ? s : Object.assign({}, s));
          }
        });
      }
      ingest(remoteSubs);
      ingest(localSubs);
      return out;
    }

    (remoteCats || []).forEach(function (r) {
      if (!r || !r.id) return;
      var copy = Object.assign({}, r);
      byId[r.id] = copy;
      result.push(copy);
    });
    (localCats || []).forEach(function (l) {
      if (!l || !l.id) return;
      if (!byId[l.id]) {
        var copyL = Object.assign({}, l);
        if (Array.isArray(l.subs)) copyL.subs = mergeSubs(l.id, [], l.subs);
        result.push(copyL);
        byId[l.id] = copyL;
      } else {
        var mergedSubs = mergeSubs(l.id, byId[l.id].subs, l.subs);
        if (mergedSubs.length || Array.isArray(byId[l.id].subs) || Array.isArray(l.subs)) {
          byId[l.id].subs = mergedSubs;
        }
      }
    });
    // Pastikan entri yang hanya ada di remote juga dibersihkan dari sub terlarang/terkunci
    result.forEach(function (c) {
      if (Array.isArray(c.subs)) {
        c.subs = mergeSubs(c.id, c.subs, []);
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
          /* Edit part/payment tidak selalu mengubah createdAt; pakai cap
             terbesar dari updatedAt/createdAt supaya edit terbaru dari
             perangkat mana pun menang, bukan salinan basi lokal. */
          function waktuM(x) {
            var a = x.updatedAt || '', b = x.createdAt || '';
            var c = timeProp ? (x[timeProp] || '') : '';
            return a > b ? (a > c ? a : c) : (b > c ? b : c);
          }
          var lTime = waktuM(l);
          var mTime = waktuM(match);
          if (lTime > mTime) Object.assign(match, l);
          else if (mTime > lTime) Object.assign(l, match);
          else if (JSON.stringify(l) !== JSON.stringify(match)) Object.assign(l, match);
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
     Helper Gabung Workflow (Absensi & Payroll)
     ------------------------------------------------------------ */
  var WF_PREFIX = 'calm_workflow_payroll_';
  var WF_REMIND_KEY = 'calm_wf_remind_last_at';
  var WF_ANGSURAN_KEY = 'calm_workflow_angsuran_plan';
  var WF_WIFI_KEY = 'calm_workflow_wifi_auto';
  var WORKFLOW_VAULT_KEY = 'workflow_data';
  var isPullingWf = false;
  var lastPullWfAt = 0;
  var isPushingWf = false;
  var pendingWfRepush = false;
  var wfPushTimer = null;
  var lastRemoteWorkflow = null;
  var wfPullPromise = null;
  var wfPushPromise = null;

  function wfHasPayrollMeta(m) {
    if (!m || typeof m !== 'object') return false;
    if (m.mapsAfter !== '' && m.mapsAfter != null && Number(m.mapsAfter) > 0) return true;
    if (Number(m.bonusUnitCount || 0) > 0) return true;
    if (Number(m.bonusBon || 0) > 0) return true;
    if (Number(m.bonusAngsuran || 0) > 0) return true;
    if (m.thpLocked) return true;
    if (m.thpManual !== null && m.thpManual !== undefined && m.thpManual !== '') return true;
    if (m.mapsBefore != null && Number(m.mapsBefore) > 0 && Number(m.mapsBefore) !== 1160) return true;
    return false;
  }

  function wfDayFilled(d) {
    return !!(d && d.status && d.status !== 'none');
  }

  function wfCountFilledDays(m) {
    if (!m || !m.days || typeof m.days !== 'object') return 0;
    var n = 0;
    Object.keys(m.days).forEach(function (k) {
      if (wfDayFilled(m.days[k])) n++;
    });
    return n;
  }

  function wfIsBlankMonth(m) {
    if (!m || typeof m !== 'object') return true;
    if (wfCountFilledDays(m) > 0) return false;
    if (m.mapsAfter !== '' && m.mapsAfter != null && Number(m.mapsAfter) > 0) return false;
    if (Number(m.bonusUnitCount || 0) > 0) return false;
    if (Number(m.bonusBon || 0) > 0) return false;
    if (Number(m.bonusAngsuran || 0) > 0) return false;
    if (m.thpLocked) return false;
    if (m.thpManual !== null && m.thpManual !== undefined && m.thpManual !== '') return false;
    if (m.mapsBefore != null && Number(m.mapsBefore) > 0 && Number(m.mapsBefore) !== 1160) return false;
    return true;
  }

  function wfRichnessScore(m) {
    if (!m || typeof m !== 'object') return 0;
    var days = wfCountFilledDays(m);
    var after = Number(m.mapsAfter || 0) || 0;
    var unit = Number(m.bonusUnitCount || 0) || 0;
    var bon = Number(m.bonusBon || 0) || 0;
    var ang = Number(m.bonusAngsuran || 0) || 0;
    var lock = m.thpLocked ? 1 : 0;
    return days * 100000 + lock * 10000 + after * 10 + unit + (bon > 0 ? 500 : 0) + (ang > 0 ? 200 : 0);
  }

  function wfTimeMs(ts) {
    if (!ts) return 0;
    var ms = Date.parse(ts);
    return isFinite(ms) ? ms : 0;
  }

  function mergeWorkflowMonth(localM, remoteM) {
    var lBlank = wfIsBlankMonth(localM);
    var rBlank = wfIsBlankMonth(remoteM);
    if (lBlank && rBlank) return Object.assign({}, remoteM || localM || {});
    if (lBlank && !rBlank) return JSON.parse(JSON.stringify(remoteM));
    if (!lBlank && rBlank) return JSON.parse(JSON.stringify(localM));

    var lTs = wfTimeMs(localM.updatedAt);
    var rTs = wfTimeMs(remoteM.updatedAt);
    var lHasMeta = wfHasPayrollMeta(localM);
    var rHasMeta = wfHasPayrollMeta(remoteM);
    var localWinsMeta;
    if (lTs && rTs && lTs !== rTs) {
      localWinsMeta = lTs > rTs;
    } else if (lTs && !rTs) {
      // Cegah draf lokal tipis (misal 1 hari tanpa metadata payroll) menimpa
      // metadata payroll lengkap hasil cadangan lama yang belum punya updatedAt.
      localWinsMeta = (!lHasMeta && rHasMeta) ? false : true;
    } else if (!lTs && rTs) {
      localWinsMeta = (lHasMeta && !rHasMeta) ? true : false;
    } else {
      localWinsMeta = wfRichnessScore(localM) >= wfRichnessScore(remoteM);
    }

    var primary = localWinsMeta ? localM : remoteM;
    var secondary = localWinsMeta ? remoteM : localM;
    var merged = Object.assign({}, secondary, primary);

    // Jika secondary sudah terkunci THP sementara primary belum punya metadata, pertahankan secondary
    if (secondary.thpLocked && !primary.thpLocked && !wfHasPayrollMeta(primary)) {
      merged = Object.assign({}, primary, secondary);
    }

    // Gabung hari per tanggal agar absensi terbaru dari perangkat mana pun tidak pernah hilang
    var mergedDays = {};
    var lDays = (localM && localM.days && typeof localM.days === 'object') ? localM.days : {};
    var rDays = (remoteM && remoteM.days && typeof remoteM.days === 'object') ? remoteM.days : {};
    var allDates = {};
    Object.keys(rDays).forEach(function (d) { allDates[d] = true; });
    Object.keys(lDays).forEach(function (d) { allDates[d] = true; });

    Object.keys(allDates).sort().forEach(function (d) {
      var ld = lDays[d];
      var rd = rDays[d];
      var lFilled = wfDayFilled(ld);
      var rFilled = wfDayFilled(rd);
      if (lFilled && !rFilled) {
        var rDelTs = wfTimeMs(rd && rd.updatedAt);
        var lDayTs0 = wfTimeMs(ld && ld.updatedAt);
        mergedDays[d] = (rDelTs && lDayTs0 && rDelTs > lDayTs0) ? Object.assign({}, rd) : Object.assign({}, ld);
      } else if (!lFilled && rFilled) {
        var lDelTs = wfTimeMs(ld && ld.updatedAt);
        var rDayTs0 = wfTimeMs(rd && rd.updatedAt);
        mergedDays[d] = (lDelTs && rDayTs0 && lDelTs > rDayTs0) ? Object.assign({}, ld) : Object.assign({}, rd);
      } else if (lFilled && rFilled) {
        var lDT = wfTimeMs(ld.updatedAt);
        var rDT = wfTimeMs(rd.updatedAt);
        if (lDT && rDT && lDT !== rDT) {
          mergedDays[d] = Object.assign({}, lDT > rDT ? ld : rd);
        } else if (lDT && !rDT) {
          mergedDays[d] = Object.assign({}, ld);
        } else if (!lDT && rDT) {
          mergedDays[d] = Object.assign({}, rd);
        } else {
          mergedDays[d] = Object.assign({}, localWinsMeta ? ld : rd);
        }
      } else if (ld || rd) {
        mergedDays[d] = Object.assign({}, localWinsMeta ? (ld || rd) : (rd || ld));
      }
    });
    merged.days = mergedDays;

    // Pastikan bonusMapsCount selaras dengan mapsBefore & mapsAfter
    var bf = Math.max(0, parseInt(merged.mapsBefore, 10) || 0);
    var afRaw = merged.mapsAfter;
    var af = (afRaw === '' || afRaw == null) ? 0 : Math.max(0, parseInt(afRaw, 10) || 0);
    merged.bonusMapsCount = af > bf ? (af - bf) : 0;

    var maxTs = Math.max(lTs, rTs);
    if (maxTs > 0) merged.updatedAt = new Date(maxTs).toISOString();
    else delete merged.updatedAt;
    return merged;
  }

  function readLocalWorkflow() {
    if (w.WorkflowUI && typeof w.WorkflowUI.exportAll === 'function') {
      try { return w.WorkflowUI.exportAll(); } catch (e) {}
    }
    var months = {};
    try {
      for (var i = 0; i < w.localStorage.length; i++) {
        var k = w.localStorage.key(i);
        if (!k || k.indexOf(WF_PREFIX) !== 0) continue;
        var ym = k.slice(WF_PREFIX.length);
        if (!/^\d{4}-\d{2}$/.test(ym)) continue;
        var raw = w.localStorage.getItem(k);
        if (!raw) continue;
        try {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') months[ym] = parsed;
        } catch (eP) {}
      }
    } catch (eL) {}
    var remindLastAt = null;
    try {
      var rRaw = w.localStorage.getItem(WF_REMIND_KEY);
      if (rRaw) remindLastAt = JSON.parse(rRaw);
    } catch (eR) {}
    var angsuranPlan = null;
    try {
      var aRaw = w.localStorage.getItem(WF_ANGSURAN_KEY);
      if (aRaw) angsuranPlan = JSON.parse(aRaw);
    } catch (eA) {}
    var wifiAuto = null;
    try {
      var wfRaw = w.localStorage.getItem(WF_WIFI_KEY);
      if (wfRaw) wifiAuto = JSON.parse(wfRaw);
    } catch (eWf) {}
    return { months: months, remindLastAt: remindLastAt, angsuranPlan: angsuranPlan, wifiAuto: wifiAuto };
  }

  function mergeWorkflow(localW, remoteW) {
    localW = localW && typeof localW === 'object' ? localW : {};
    remoteW = remoteW && typeof remoteW === 'object' ? remoteW : {};
    var lMonths = (localW.months && typeof localW.months === 'object') ? localW.months : {};
    var rMonths = (remoteW.months && typeof remoteW.months === 'object') ? remoteW.months : {};
    var allYms = {};
    Object.keys(rMonths).forEach(function (ym) { if (/^\d{4}-\d{2}$/.test(ym)) allYms[ym] = true; });
    Object.keys(lMonths).forEach(function (ym) { if (/^\d{4}-\d{2}$/.test(ym)) allYms[ym] = true; });

    var mergedMonths = {};
    var localChanged = false;
    var remoteChanged = false;

    Object.keys(allYms).sort().forEach(function (ym) {
      var lm = lMonths[ym] || null;
      var rm = rMonths[ym] || null;
      var m = mergeWorkflowMonth(lm, rm);
      // Jangan kirim bulan yang benar-benar kosong ke remote bila sebelumnya tidak ada di remote
      if (wfIsBlankMonth(m) && !rm) return;
      mergedMonths[ym] = m;
      if (JSON.stringify(lm) !== JSON.stringify(m)) localChanged = true;
      if (JSON.stringify(rm) !== JSON.stringify(m)) remoteChanged = true;
    });

    var lRem = localW.remindLastAt || null;
    var rRem = remoteW.remindLastAt || null;
    var mergedRem = lRem;
    if (rRem && (!lRem || (Number(rRem.ts || 0) > Number(lRem.ts || 0)))) {
      mergedRem = rRem;
      localChanged = true;
    } else if (lRem && (!rRem || (Number(lRem.ts || 0) > Number(rRem.ts || 0)))) {
      remoteChanged = true;
    }

    var lAng = (localW.angsuranPlan && typeof localW.angsuranPlan === 'object') ? localW.angsuranPlan : null;
    var rAng = (remoteW.angsuranPlan && typeof remoteW.angsuranPlan === 'object') ? remoteW.angsuranPlan : null;
    var mergedAng = lAng;
    if (lAng && rAng) {
      var lAngTs = wfTimeMs(lAng.updatedAt);
      var rAngTs = wfTimeMs(rAng.updatedAt);
      if (rAngTs > lAngTs) {
        mergedAng = JSON.parse(JSON.stringify(rAng));
        if (JSON.stringify(lAng) !== JSON.stringify(mergedAng)) localChanged = true;
      } else if (lAngTs > rAngTs) {
        mergedAng = JSON.parse(JSON.stringify(lAng));
        if (JSON.stringify(rAng) !== JSON.stringify(mergedAng)) remoteChanged = true;
      }
    } else if (!lAng && rAng) {
      mergedAng = JSON.parse(JSON.stringify(rAng));
      localChanged = true;
    } else if (lAng && !rAng) {
      remoteChanged = true;
    }

    var lWifi = (localW.wifiAuto && typeof localW.wifiAuto === 'object') ? localW.wifiAuto : null;
    var rWifi = (remoteW.wifiAuto && typeof remoteW.wifiAuto === 'object') ? remoteW.wifiAuto : null;
    var mergedWifi = lWifi;
    if (lWifi && rWifi) {
      var lWifiTs = wfTimeMs(lWifi.updatedAt);
      var rWifiTs = wfTimeMs(rWifi.updatedAt);
      if (rWifiTs > lWifiTs) {
        mergedWifi = JSON.parse(JSON.stringify(rWifi));
        if (JSON.stringify(lWifi) !== JSON.stringify(mergedWifi)) localChanged = true;
      } else if (lWifiTs > rWifiTs) {
        mergedWifi = JSON.parse(JSON.stringify(lWifi));
        if (JSON.stringify(rWifi) !== JSON.stringify(mergedWifi)) remoteChanged = true;
      } else if (!lWifi.token && rWifi.token) {
        mergedWifi = JSON.parse(JSON.stringify(rWifi));
        localChanged = true;
      }
    } else if (!lWifi && rWifi) {
      mergedWifi = JSON.parse(JSON.stringify(rWifi));
      localChanged = true;
    } else if (lWifi && !rWifi) {
      remoteChanged = true;
    }

    return {
      data: {
        months: mergedMonths,
        remindLastAt: mergedRem || null,
        angsuranPlan: mergedAng || null,
        wifiAuto: mergedWifi || null
      },
      localChanged: localChanged,
      remoteChanged: remoteChanged
    };
  }

  function applyMergedWorkflowToLocal(mergedData) {
    if (!mergedData || typeof mergedData !== 'object') return;
    var months = mergedData.months || {};
    Object.keys(months).forEach(function (ym) {
      try {
        w.localStorage.setItem(WF_PREFIX + ym, JSON.stringify(months[ym]));
      } catch (eSet) {}
    });
    if (mergedData.remindLastAt) {
      try { w.localStorage.setItem(WF_REMIND_KEY, JSON.stringify(mergedData.remindLastAt)); } catch (eRemSet) {}
    }
    if (mergedData.angsuranPlan && typeof mergedData.angsuranPlan === 'object') {
      try { w.localStorage.setItem(WF_ANGSURAN_KEY, JSON.stringify(mergedData.angsuranPlan)); } catch (eAngSet) {}
    }
    if (mergedData.wifiAuto && typeof mergedData.wifiAuto === 'object') {
      try { w.localStorage.setItem(WF_WIFI_KEY, JSON.stringify(mergedData.wifiAuto)); } catch (eWifiSet) {}
    }
    try {
      if (w.WorkflowUI && typeof w.WorkflowUI.reloadFromStorage === 'function') {
        w.WorkflowUI.reloadFromStorage();
      } else if (w.WorkflowUI && typeof w.WorkflowUI.render === 'function') {
        w.WorkflowUI.render();
      }
    } catch (eWfUi) {}
  }

  function pullWorkflow(silent) {
    if (!bolehSync()) return Promise.resolve({ skipped: true, gated: true });
    if (isPullingWf) return wfPullPromise || Promise.resolve({ skipped: true });
    if (silent && (Date.now() - lastPullWfAt) < SILENT_COOLDOWN_MS) return Promise.resolve({ skipped: true });
    if (!w.Supa || typeof w.Supa.vaultGet !== 'function') return Promise.resolve({ skipped: true });

    isPullingWf = true;
    lastPullWfAt = Date.now();
    wfPullPromise = w.Supa.vaultGet(WORKFLOW_VAULT_KEY)
      .then(function (hasil) {
        isPullingWf = false;
        wfPullPromise = null;
        if (!hasil || !hasil.ok) {
          var sebabWf = (hasil && hasil.err) || 'gagal';
          status.lastError = 'workflow: ' + sebabWf;
          if (pullAwalOk) {
            tampilLabelBasi('⚠ Absensi/workflow belum tersinkron (' + sebabWf +
              ((hasil && hasil.code) ? ', HTTP ' + hasil.code : '') +
              '). Ketuk untuk coba lagi');
          }
          return { ok: false, error: sebabWf, code: hasil && hasil.code };
        }
        pullWfAwalOk = true;
        var remoteWf = (hasil.found && hasil.isi && typeof hasil.isi === 'object') ? hasil.isi : { months: {}, remindLastAt: null };
        lastRemoteWorkflow = JSON.parse(JSON.stringify(remoteWf));

        var localWf = readLocalWorkflow();
        var mergedWf = mergeWorkflow(localWf, remoteWf);
        if (mergedWf.localChanged) {
          applyMergedWorkflowToLocal(mergedWf.data);
        }
        if (mergedWf.remoteChanged && (Object.keys(mergedWf.data.months || {}).length > 0 || mergedWf.data.angsuranPlan)) {
          lastRemoteWorkflow = JSON.parse(JSON.stringify(mergedWf.data));
          scheduleWorkflowPush();
        }
        return {
          ok: true,
          localChanged: mergedWf.localChanged,
          remoteChanged: mergedWf.remoteChanged,
          months: Object.keys(mergedWf.data.months || {})
        };
      })
      .catch(function (err) {
        isPullingWf = false;
        wfPullPromise = null;
        return { ok: false, error: err && err.message ? err.message : String(err) };
      });
    return wfPullPromise;
  }

  function pushWorkflow() {
    if (!bolehSync()) return Promise.resolve({ skipped: true, gated: true });
    if (!pullWfAwalOk) {
      // Push hanya sesudah pull workflow berhasil pada sesi ini.
      return pullWorkflow(false).then(function (r) {
        return (r && r.ok) ? pushWorkflow() : { pushed: false, ditolak: 'pull-awal-belum-berhasil' };
      });
    }
    if (wfPushTimer) {
      clearTimeout(wfPushTimer);
      wfPushTimer = null;
    }
    if (isPushingWf) {
      pendingWfRepush = true;
      return wfPushPromise || Promise.resolve({ queued: true });
    }
    if (!w.Supa || typeof w.Supa.vaultPut !== 'function') return Promise.resolve({ skipped: true });

    var localWf = readLocalWorkflow();
    // Selalu gabung dengan salinan remote terakhir sebelum menulis agar tidak pernah menimpa data cloud
    var baseRemote = lastRemoteWorkflow || { months: {}, remindLastAt: null };
    var mergedWf = mergeWorkflow(localWf, baseRemote);
    var cleanMonths = {};
    Object.keys(mergedWf.data.months || {}).forEach(function (ym) {
      if (!wfIsBlankMonth(mergedWf.data.months[ym])) {
        cleanMonths[ym] = mergedWf.data.months[ym];
      }
    });
    if (!Object.keys(cleanMonths).length) {
      return Promise.resolve({ skipped: true, reason: 'empty' });
    }

    var payload = {
      updatedAt: new Date().toISOString(),
      months: cleanMonths,
      remindLastAt: mergedWf.data.remindLastAt || null
    };

    isPushingWf = true;
    var queuedOk = w.Supa.vaultPut(WORKFLOW_VAULT_KEY, payload);
    if (!queuedOk) {
      isPushingWf = false;
      return Promise.resolve({ pushed: false });
    }
    lastRemoteWorkflow = JSON.parse(JSON.stringify(payload));

    var drainPromise = (typeof w.Supa.kuras === 'function')
      ? w.Supa.kuras(true)
      : Promise.resolve({ ok: true });

    wfPushPromise = Promise.resolve(drainPromise).then(function (kRes) {
      isPushingWf = false;
      wfPushPromise = null;
      if (pendingWfRepush) {
        pendingWfRepush = false;
        return pushWorkflow();
      }
      return { pushed: !kRes || kRes.ok !== false };
    }).catch(function () {
      isPushingWf = false;
      wfPushPromise = null;
      return { pushed: false };
    });
    return wfPushPromise;
  }

  function scheduleWorkflowPush() {
    if (!bolehSync()) { tungguGerbangLaluSync(); return; }
    if (wfPushTimer) clearTimeout(wfPushTimer);
    wfPushTimer = setTimeout(function () {
      wfPushTimer = null;
      pushWorkflow();
    }, PUSH_DEBOUNCE_MS);
  }

  /* ------------------------------------------------------------
     PULL: Tarik data dari Supabase vault dan gabungkan ke lokal
     ------------------------------------------------------------ */
  function pull(silent) {
    if (!bolehSync()) return Promise.resolve({ skipped: true, gated: true });
    /* Pull yang sedang berjalan dibagi ke semua pemanggil: dulu
       pemanggil kedua menerima {skipped} tanpa ok, sehingga sync()
       menyerah dan tidak ada yang menunggu hasil sebenarnya. */
    if (isPulling && pullPromise) return pullPromise;
    if (silent && pullAwalOk && (Date.now() - lastPullAt) < SILENT_COOLDOWN_MS) {
      return Promise.resolve({ ok: true, skipped: true });
    }
    if (!w.Supa || typeof w.Supa.vaultGet !== 'function') return Promise.resolve({ skipped: true });

    isPulling = true;
    var pullStartedAt = Date.now();
    lastPullAt = pullStartedAt;
    status.isSyncing = true;
    emitSyncStatus();
    if (!pullAwalOk) {
      tampilLabelBasi('Memuat data terbaru dari server…');
    }

    pullPromise = w.Supa.vaultGet(VAULT_KEY)
      .then(function (hasil) {
        if (!hasil || !hasil.ok) {
          var errPull = new Error((hasil && hasil.err) || 'gagal');
          errPull.code = hasil && hasil.code;
          errPull.needOwner = !!(hasil && hasil.needOwner);
          throw errPull;
        }
        var remote = hasil.found ? hasil.isi : null;
        /* Baris ada tetapi bentuknya rusak = error, bukan kosong:
           pull gagal berlabel basi dan push ditahan. */
        if (remote && !Array.isArray(remote.txs)) {
          throw new Error('data-cloud-rusak');
        }
        pullAwalOk = true;
        retryPullKe = 0;
        if (remote && remote.txs.length) return remote;
        /* cashflow_data kosong/tidak ada: fallback snapshot harian
           (hari ini, lalu kemarin — Telegram mungkin terakhir dibuka
           kemarin). Error snapshot dibedakan dari kosong: bila gagal,
           remote cashflow kosong tetap dipakai dan snapshot tidak
           ditimpa; hasil snapshot digabung, bukan menggantikan
           mascim/bank remote yang mungkin ada. */
        function dariSnapshot(snapHasil) {
          if (!snapHasil || !snapHasil.ok || !snapHasil.found || !snapHasil.isi ||
              !snapHasil.isi['projectnava.v3']) return null;
          try {
            var parsedP = JSON.parse(snapHasil.isi['projectnava.v3']);
            if (!parsedP || !Array.isArray(parsedP.txs) || !parsedP.txs.length) return null;
            return {
              txs: parsedP.txs,
              notes: parsedP.notes || [],
              accounts: parsedP.accounts || [],
              categories: (parsedP.settings && parsedP.settings.categories) || [],
              noteCategories: (parsedP.settings && parsedP.settings.noteCategories) || [],
              targetFinancial: (parsedP.settings && parsedP.settings.targetFinancial) || null,
              mascim: snapHasil.isi['nava.mascim.local.v1']
                ? JSON.parse(snapHasil.isi['nava.mascim.local.v1']) : null,
              bank: snapHasil.isi['nava.bank.v1']
                ? JSON.parse(snapHasil.isi['nava.bank.v1']) : null
            };
          } catch (eP) { return null; }
        }
        function gabungSnapshot(snap) {
          if (!snap) return remote;
          if (!remote) return snap;
          return Object.assign({}, snap, {
            mascim: remote.mascim || snap.mascim,
            bank: remote.bank || snap.bank,
            notes: (remote.notes && remote.notes.length) ? remote.notes : snap.notes
          });
        }
        var hariIni = new Date();
        var kemarin = new Date(hariIni.getTime() - 86400000);
        return w.Supa.vaultGet('app:' + hariIni.toISOString().slice(0, 10))
          .then(function (snapHasil) {
            var snap = dariSnapshot(snapHasil);
            if (snap) return gabungSnapshot(snap);
            return w.Supa.vaultGet('app:' + kemarin.toISOString().slice(0, 10))
              .then(function (snapKemarin) {
                return gabungSnapshot(dariSnapshot(snapKemarin));
              });
          });
      })
      .then(function (remote) {
        isPulling = false;
        pullPromise = null;
        status.isSyncing = false;
        tampilLabelBasi(null);
        /* Cloud kosong yang sah (server menjawab, baris tidak ada):
           lanjutkan alur yang sama — lokal ditampilkan apa adanya dan
           didorong untuk mengisi cloud. Bukan jalan pintas tanpa
           status/render seperti sebelumnya. */
        if (!remote) remote = { txs: [] };
        lastRemoteCashflow = JSON.parse(JSON.stringify(remote));

        var store = S();
        if (!store || !store.state) return { ok: true, added: 0, updated: 0 };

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

        var catMergedPreview = (remote.categories && remote.categories.length)
          ? mergeCategories(store.state.settings && store.state.settings.categories || [], remote.categories)
          : (store.state.settings && store.state.settings.categories || []);
        var catsChanged = !!(remote.categories && remote.categories.length &&
          JSON.stringify(catMergedPreview) !== JSON.stringify((store.state.settings && store.state.settings.categories) || []));
        /* Akun ikut digabung selalu: dulu akun remote hanya diterapkan
           bila transaksi/catatan berubah, sehingga origin baru bisa
           menampilkan akun bawaan dan saldo per akun yang salah. */
        var mergedAccounts = (remote.accounts && remote.accounts.length)
          ? mergeAccounts(store.state.accounts || [], remote.accounts)
          : (store.state.accounts || []);
        var accountsChanged = !!(remote.accounts && remote.accounts.length &&
          JSON.stringify(mergedAccounts) !== JSON.stringify(store.state.accounts || []));

        if (hasLocalChanges || notesChanged || noteCatsChanged || tfChanged || catsChanged || accountsChanged) {
          store.state.txs = merged.list;
          if (remote.notes && remote.notes.length) {
            store.state.notes = mergedNotes;
          }
          if (remote.accounts && remote.accounts.length) {
            store.state.accounts = mergedAccounts;
          }
          if (!store.state.settings) store.state.settings = {};
          if (remote.categories && remote.categories.length) {
            store.state.settings.categories = catMergedPreview;
          }
          if (noteCatsChanged) {
            store.state.settings.noteCategories = mergedNoteCats;
          }
          if (tfChanged && mergedTF) {
            store.state.settings.targetFinancial = mergedTF;
          }
          if (typeof store.applyCategoryMigrations === 'function') {
            store.applyCategoryMigrations(store.state);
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
          } catch (eM) {
            status.lastError = 'mascim-gagal-digabung: ' + ((eM && eM.message) || eM);
            tampilLabelBasi('⚠ Data Mas Cim gagal dimuat dari server (' +
              status.lastError + '). Ketuk untuk coba lagi');
          }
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
          } catch (eB) {
            status.lastError = 'dana-bank-gagal-digabung: ' + ((eB && eB.message) || eB);
            tampilLabelBasi('⚠ Dana Bank gagal dimuat dari server (' +
              status.lastError + '). Ketuk untuk coba lagi');
          }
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

        // Tarik Workflow (Absensi & Payroll) dari kunci terpisah workflow_data
        // agar tidak pernah terhapus oleh klien lama yang masih mendorong cashflow_data.
        try { pullWorkflow(false); } catch (eWfPull) {}

        /* Render final sesudah merge, tanpa syarat perubahan terdeteksi:
           deteksi perubahan bisa meleset (mis. akun/mascim saja yang
           berubah) dan layar tidak boleh menetap menampilkan render
           lokal sebelum pull. */
        try { if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render(); } catch (eR4) {}
        try { if (w.NotesUI && typeof w.NotesUI.render === 'function') w.NotesUI.render(); } catch (eR5) {}
        /* Modul Mas Cim yang sedang terbuka wajib dimuat ulang dari
           cache hasil merge; render() saja menggambar dashboard basi
           yang tersimpan di state UI. */
        try {
          if (w.MascimUI && typeof w.MascimUI.refresh === 'function') w.MascimUI.refresh();
          else if (w.MascimUI && typeof w.MascimUI.reload === 'function') w.MascimUI.reload();
        } catch (eR6) {}
        try {
          if (w.WorkflowUI && typeof w.WorkflowUI.reloadFromStorage === 'function') w.WorkflowUI.reloadFromStorage();
          else if (w.WorkflowUI && typeof w.WorkflowUI.render === 'function') w.WorkflowUI.render();
        } catch (eR7) {}

        status.online = true;
        status.perluPin = false;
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

        return { ok: true, added: merged.added, updated: merged.updated, total: status.lastCount };
      })
      .catch(function (err) {
        isPulling = false;
        pullPromise = null;
        status.isSyncing = false;
        /* pullAwalOk TIDAK direset: sekali pull berhasil sesi ini, push
           tetap aman karena digabung union dengan remote terakhir.
           Meresetnya membuat tulis ruang tertahan sesudah satu pull
           gagal sesaat. Kegagalan pertama tetap menahan push. */
        status.lastError = err && err.message ? err.message : String(err);
        status.perluPin = !!(err && (err.needOwner ||
          status.lastError === 'sesi-pin-belum-ada' ||
          status.lastError === 'sesi-pin-habis'));
        tampilLabelBasi(status.perluPin
          ? '⚠ Belum tersinkron — ketuk lalu masukkan PIN agar data terbaru ditarik'
          : '⚠ Belum tersinkron (' + status.lastError +
            ') — data di layar mungkin basi. Ketuk untuk coba lagi');
        emitSyncStatus();
        /* Jaring pengaman: bila alur gerbang terlewat meminta PIN
           (mis. sesi habis di tengah jalan), minta sekali otomatis
           sesudah pull pertama gagal karena perlu PIN. */
        if (status.perluPin && !sudahMintaPinOtomatis && bolehSync() &&
            w.Gate && typeof w.Gate.mintaPinSinkron === 'function') {
          sudahMintaPinOtomatis = true;
          w.Gate.mintaPinSinkron().then(function (hasil) {
            if (hasil && hasil.ok) sync();
            else if (hasil && (hasil.err || hasil.status)) {
              tampilLabelBasi('⚠ Sinkronisasi gagal: ' +
                (hasil.err || hasil.status) +
                (hasil.code ? ' (HTTP ' + hasil.code + ')' : '') +
                '. Ketuk badge untuk coba lagi');
            }
          });
        }
        jadwalRetryPull();
        try { pullWorkflow(true); } catch (eWfGagal) {}
        return { ok: false, error: status.lastError };
      });
    return pullPromise;
  }

  /* ------------------------------------------------------------
     PUSH: Kirim data lokal saat ini ke Supabase vault
     ------------------------------------------------------------ */
  function push(force) {
    if (!bolehSync()) return Promise.resolve({ skipped: true, gated: true });
    if (!pullAwalOk) {
      return Promise.resolve({ pushed: false, ditolak: 'pull-awal-belum-berhasil' });
    }
    /* Push dokumen utuh tanpa pull segar bisa menimpa tulisan
       perangkat lain (Telegram) yang masuk sesudah pull terakhir.
       Bila pull terakhir sudah >45 detik, tarik dulu lalu dorong
       hasil gabungannya. flush saat pagehide memakai force karena
       pull mungkin tidak sempat selesai. */
    if (!force && !isPulling && (Date.now() - lastPullAt) > 45000) {
      return pull(false).then(function (r) {
        if (!r || !r.ok) return { pushed: false, ditolak: 'pull-segar-gagal', error: r && r.error };
        return push(true);
      });
    }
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

    /* Union dengan remote terakhir sebelum menulis (pola yang sama
       dengan workflow): payload tidak pernah kehilangan transaksi/
       nota/order yang sudah ada di cloud hanya karena salinan lokal
       origin ini sebagian, dan mascim/bank kosong lokal tidak
       menghapus mascim/bank cloud. Hasil gabungan diterapkan balik
       ke lokal supaya layar dan cloud konvergen. */
    var noteCategories = (store.state.settings && store.state.settings.noteCategories) || [];
    var targetFinancial = (store.state.settings && store.state.settings.targetFinancial) || null;
    if (lastRemoteCashflow) {
      var lr = lastRemoteCashflow;
      txs = mergeTxs(txs, lr.txs || []).list;
      if (lr.notes && lr.notes.length) notes = mergeNotes(notes, lr.notes);
      if (lr.accounts && lr.accounts.length) accounts = mergeAccounts(lr.accounts, accounts);
      if (lr.categories && lr.categories.length) categories = mergeCategories(lr.categories, categories);
      if (lr.noteCategories && lr.noteCategories.length) {
        noteCategories = mergeNoteCategories(noteCategories, lr.noteCategories);
      }
      if (lr.targetFinancial) targetFinancial = mergeTargetFinancial(targetFinancial, lr.targetFinancial);
      if (lr.mascim) mascimData = mascimData ? mergeMascim(mascimData, lr.mascim) : lr.mascim;
      if (lr.bank) bankData = bankData ? mergeBank(bankData, lr.bank) : lr.bank;

      var lokalBerubah = JSON.stringify(store.state.txs || []) !== JSON.stringify(txs) ||
        JSON.stringify(store.state.notes || []) !== JSON.stringify(notes) ||
        JSON.stringify(store.state.accounts || []) !== JSON.stringify(accounts);
      store.state.txs = txs;
      store.state.notes = notes;
      store.state.accounts = accounts;
      if (!store.state.settings) store.state.settings = {};
      store.state.settings.categories = categories;
      store.state.settings.noteCategories = noteCategories;
      if (targetFinancial) store.state.settings.targetFinancial = targetFinancial;
      if (lokalBerubah) {
        try { store.saveNow(true); } catch (eSimpan) {}
        try { if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render(); } catch (eRender) {}
      }
      try {
        if (mascimData && w.MascimLocal && typeof w.MascimLocal._db === 'function' &&
            JSON.stringify(w.MascimLocal._db()) !== JSON.stringify(mascimData)) {
          w.localStorage.setItem('nava.mascim.local.v1', JSON.stringify(mascimData));
          if (typeof w.MascimLocal.reloadCache === 'function') w.MascimLocal.reloadCache(mascimData);
        }
      } catch (eM2) {}
      try {
        if (bankData && w.NavaBank && typeof w.NavaBank.exportJSON === 'function' &&
            JSON.stringify(w.NavaBank.exportJSON()) !== JSON.stringify(bankData) &&
            typeof w.NavaBank.importJSON === 'function') {
          w.NavaBank.importJSON(bankData);
        }
      } catch (eB2) {}
    }

    var payload = {
      updatedAt: new Date().toISOString(),
      txs: txs,
      notes: notes,
      accounts: accounts,
      categories: categories,
      noteCategories: noteCategories,
      targetFinancial: targetFinancial,
      mascim: mascimData,
      bank: bankData
    };

    var queuedOk = w.Supa.vaultPut(VAULT_KEY, payload);
    if (!queuedOk) {
      var sebabTolak = (typeof w.Supa.pushDitolak === 'function' && w.Supa.pushDitolak()) ||
        'push-ditolak-anti-timpa';
      status.lastError = sebabTolak;
      tampilLabelPushGagal(sebabTolak, null);
    }
    if (queuedOk) {
      // Payload antrean adalah basis union berikutnya (superset remote).
      lastRemoteCashflow = JSON.parse(JSON.stringify(payload));
    }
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
        tampilLabelBasi(null);
        if (pushedIds.length && store.Tx && typeof store.Tx.clearPushed === 'function') {
          try { store.Tx.clearPushed(pushedIds, true); } catch (eClr) {}
        }
      } else {
        status.lastError = (kRes && kRes.err) ? kRes.err : 'Menunggu sinkronisasi';
        tampilLabelPushGagal(status.lastError, kRes && kRes.code);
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
      tampilLabelPushGagal(status.lastError, err && err.code);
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
    if (!bolehSync()) { tungguGerbangLaluSync(); return; }
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      push();
    }, PUSH_DEBOUNCE_MS);
  }

  /* ------------------------------------------------------------
     SYNC: Tarik dulu (merge) lalu dorong hasilnya
     ------------------------------------------------------------ */
  var syncPromise = null;
  function sync() {
    if (!bolehSync()) return Promise.resolve({ skipped: true, gated: true });
    if (syncPromise) return syncPromise;
    syncPromise = pull().then(function (r) {
      if (!r || !r.ok) return r;   // pull gagal: JANGAN push
      return push(true).then(function (p) {
        return Object.assign({}, r, { pushed: !!(p && p.pushed), pushResult: p });
      });
    }).then(function (hasil) {
      syncPromise = null;
      return hasil;
    }, function (err) {
      syncPromise = null;
      throw err;
    });
    return syncPromise;
  }

  function flushIfPending() {
    if (!bolehSync()) return;
    try {
      var hasWfTimer = !!wfPushTimer;
      if (hasWfTimer) pushWorkflow();
      var hasTimer = !!pushTimer;
      var hasTxPending = !!(w.Store && w.Store.Tx && w.Store.Tx.pendingPush && w.Store.Tx.pendingPush().length);
      var hasSupaQueue = !!(w.Supa && w.Supa.status && w.Supa.status().antrean > 0);
      if (hasTimer || hasTxPending) {
        push(true);
      } else if (hasSupaQueue && w.Supa && typeof w.Supa.kuras === 'function') {
        w.Supa.kuras(true);
      }
    } catch (e) {}
  }

  /* ------------------------------------------------------------
     Mulai & Event Listeners
     ------------------------------------------------------------ */
  function tampilPenandaVersi() {
    try {
      if (!w.document || !w.document.body || w.document.getElementById('versiAlima')) return;
      var chip = w.document.createElement('div');
      chip.id = 'versiAlima';
      chip.textContent = 'v' + VERSI_SINKRON;
      chip.style.cssText = 'position:fixed;left:8px;bottom:calc(env(safe-area-inset-bottom,0px) + 84px);' +
        'z-index:9997;background:rgba(0,0,0,.55);color:#ffe9a8;border:1px solid rgba(255,233,168,.35);' +
        'border-radius:999px;padding:2px 7px;font:700 10px/1.4 system-ui,sans-serif;pointer-events:none';
      w.document.body.appendChild(chip);
    } catch (e) {}
  }
  var _initDimulai = false;
  function init() {
    tampilPenandaVersi();
    if (_initDimulai) return Promise.resolve(true);
    _initDimulai = true;
    if (w.Gate && w.Gate.mode() === 'pemilik') {
      tampilLabelBasi('Memuat data terbaru dari server…');
      // Sesudah relock dibuka lagi, sinkronkan ulang.
      w.addEventListener('alima:gate-ready', function () {
        if (bolehSync()) sync();
      });
      /* Pull cashflow SEGERA sesudah gerbang terbuka (dulu ditunda
         800ms + workflow 200ms berebut proxy): layar awal berlabel
         "memuat data terbaru" sampai merge pertama selesai, lalu
         render final. Workflow ditarik sesudah cashflow agar tidak
         berebut jalur proxy yang sama. */
      w.Gate.whenReady().then(function () {
        sync().then(function () {
          try { pullWorkflow(false); } catch (eWfInit) {}
        });
      });
    } else if (!w.Gate) {
      sync().then(function () {
        try { pullWorkflow(false); } catch (eWfInit) {}
      });
    }
    // Mode mitra: tidak ada sync pemilik sama sekali.

    // Sinkronisasi saat kembali aktif atau sebelum meninggalkan tab/aplikasi
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flushIfPending();
      else {
        pull(true);
        try { pullWorkflow(true); } catch (eWfVis) {}
      }
    });
    w.addEventListener('pagehide', flushIfPending);
    w.addEventListener('focus', function () {
      pull(true);
      try { pullWorkflow(true); } catch (eWfFoc) {}
    });

    // Sinkronisasi berkala tiap 30 detik
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = setInterval(function () {
      if (!document.hidden) {
        flushIfPending();
        pull(true);
        try { pullWorkflow(true); } catch (eWfInt) {}
      }
    }, AUTO_PULL_MS);

    // Deteksi perubahan dari tab/jendela lain
    w.addEventListener('storage', function (e) {
      if (!bolehSync()) return;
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
    pullWorkflow: pullWorkflow,
    pushWorkflow: pushWorkflow,
    scheduleWorkflowPush: scheduleWorkflowPush,
    sync: sync,
    schedulePush: schedulePush,
    pullPool: function () { return Promise.resolve({ added: 0 }); },
    isConfigured: function () { return true; },
    hasInitData: function () { return true; },
    getStatus: function () { return Object.assign({}, status, { pullAwalOk: pullAwalOk, versi: VERSI_SINKRON }); },
    _test: {
      mergeTxs: mergeTxs,
      mergeNotes: mergeNotes,
      mergeAccounts: mergeAccounts,
      mergeMascim: mergeMascim,
      mergeBank: mergeBank,
      mergeWorkflow: mergeWorkflow,
      lastRemote: function () { return lastRemoteCashflow; }
    },
    getConfig: function () { return { baseUrl: 'https://tpolunkalvyrrwodvdov.supabase.co', autoPush: true }; },
    configure: function () { return true; },
    discover: function () { return Promise.resolve('https://tpolunkalvyrrwodvdov.supabase.co'); },
    mascimApi: function (method, path, body) {
      return fetch(path, {
        method: method || 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
          return j;
        });
      });
    }
  };

})(window);
