/* =========================================================
   transactions.js — Project Nava v4 (dropdown + scan struk)
   - Halaman input full-screen dengan keypad numerik
   - Kategori memakai dropdown (ringkas, tidak makan tempat)
   - Keterangan opsional + tombol scan struk (foto -> isi otomatis)
   - Multi akun (Tunai / Rekening / Kartu) + saldo per akun
   - Riwayat: cari + filter, hapus + undo
   - Rekap: donut komposisi + bar kategori
   ========================================================= */
(function (w) {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return [].slice.call(document.querySelectorAll(s)); };
  var S = w.Store, TG = w.TG, Tx = S.Tx, Groups = S.Groups, Accounts = S.Accounts;

  var el = {};
  var type = 'out';           // 'in' | 'out' (default Pengeluaran, seperti Money Lover)
  var group = null;
  var sub = null;
  var accountId = null;
  var amountStr = '';         // string digit dari keypad
  var currentReceiptImg = null; // dataUrl thumbnail / URL foto struk
  var editingId = null;
  var idemKey = null;
  var saving = false;
  var undoTimer = null, undoId = null;
  var recapYM = S.ymOf(S.todayStr());
  var filter = { type: 'all', group: '', from: recapYM + '-01', to: recapYM + '-31', q: '' };
  var openDays = {};

  var PALETTE = ['#2f6fed', '#12a150', '#f5a524', '#e5484d', '#8b5cf6',
                 '#0ea5a5', '#ec4899', '#64748b', '#84cc16', '#f97316'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(n) {
    n = Math.round(Number(n) || 0);
    return n.toLocaleString('id-ID');
  }
  function signedMoney(t) { return (t.type === 'in' ? '+' : '−') + money(t.amount); }

  function toast(msg, ms) { if (w.App) w.App.toast(msg, ms); }

  function labelOf(t) {
    if (t.sub) return t.sub;
    if (t.note) return t.note;
    return t.group;
  }
  function iconOfTx(t) {
    var g = Groups.of(t.type, t.group);
    if (g) return Groups.iconOf(g, t.sub);
    return t.type === 'in' ? '💰' : '💸';
  }
  function accOf(t) { return Accounts.get(t.account_id); }

  /* =========================================================
     BERANDA
     ========================================================= */
  function renderHome() {
    var ym = S.ymOf(S.todayStr());
    var s = Tx.summary({ from: ym + '-01', to: ym + '-31' });
    var bal = $('#hBalance');
    if (bal) {
      bal.textContent = money(s.net);
      bal.classList.toggle('pos', s.net > 0);
      bal.classList.toggle('neg', s.net < 0);
    }
    var hIn = $('#hIn'); if (hIn) hIn.textContent = money(s.in);
    var hOut = $('#hOut'); if (hOut) hOut.textContent = money(s.out);

    // Kartu akun + saldo (Tunai, Rekening, Kas, dll)
    var accs = Accounts.active();
    var cards = accs.map(function (a) {
      var b = Accounts.balance(a.id);
      return '<button class="acc-card" data-acc="' + esc(a.id) + '">' +
        '<span class="acc-card-top"><span class="acc-ico">' + esc(a.icon) + '</span>' +
        '<span class="acc-name">' + esc(a.name) + '</span></span>' +
        '<span class="acc-bal ' + (b > 0 ? 'pos' : b < 0 ? 'neg' : '') + '">' + money(b) + '</span>' +
        '</button>';
    }).join('');

    // Kartu Dana Bank (berisi Kas Darurat 5% & Kas SDH 5%)
    var bankCard = '';
    var nb = w.NavaBank;
    if (nb) {
      var gb = nb.get();
      var due = nb.wajibSetoranBulanan(Tx.active(), ym);
      var doneWajib = nb.sudahWajib(ym);
      var pct = nb.persenTerpenuhi(Tx.active(), ym);
      bankCard =
        '<button class="acc-card nb-card' + (gb.available > 0 ? ' nb-ok' : '') + '" data-nbank>' +
          '<span class="acc-card-top"><span class="acc-ico">🏦</span>' +
          '<span class="acc-name">Dana Bank</span></span>' +
          '<span class="acc-bal ' + (gb.available > 0 ? 'pos' : gb.available < 0 ? 'neg' : '') + '">' +
            money(gb.available) + '</span>' +
          '<span class="nb-sub" style="font-size:11px;">Darurat: ' + money(gb.daruratAvailable || 0) + ' · Sedekah: ' + money(gb.sdhAvailable || 0) + '</span>' +
        '</button>';
    }

    var hAccEl = $('#hAccounts');
    if (hAccEl) {
      hAccEl.innerHTML = bankCard + cards +
        '<button class="acc-card in-add" data-accadd>＋ Tambah akun</button>';
    }

    // Pencatatan cepat: subkategori yang paling sering dipakai (jika elemen tersedia)
    var hQuick = $('#hQuick');
    if (hQuick) {
      var recent = Tx.frequent('out', 6).concat(Tx.frequent('in', 3));
      hQuick.innerHTML = recent.length
        ? recent.map(function (r) {
            var g = Groups.of(r.type, r.group);
            var ic = g ? Groups.iconOf(g, r.sub) : '💰';
            return '<button class="chip" data-qt="' + esc(r.type) + '" data-qg="' + esc(r.group) +
              '" data-qs="' + esc(r.sub || '') + '">' + ic + ' ' +
              esc(r.sub || r.group) + '</button>';
          }).join('')
        : '<span class="muted xs">Kategori yang sering dipakai akan muncul di sini.</span>';
    }

    // Transaksi hari ini (hanya menampilkan transaksi hari ini)
    var today = S.todayStr();
    var todayTx = Tx.active().filter(function (t) {
      return (t.transaction_date || t.date || '').slice(0, 10) === today;
    });
    var hRecent = $('#hRecent');
    if (hRecent) {
      hRecent.innerHTML = todayTx.length
        ? todayTx.map(txRow).join('')
        : '<div class="empty"><b>Belum ada transaksi hari ini</b>Transaksi yang Anda catat hari ini akan tampil di sini.</div>';
    }
  }

  /* =========================================================
     DANA BANK — dipindah dari modul Mas Cim ke Project Nava
     =========================================================
     Dua aksi saja supaya sederhana:
       • Out / Bon   — pengeluaran biasa (Out) atau bon/utang (Bon),
                       keduanya memakai Dana Bank.
       • Setor       — menambah Dana Bank, termasuk Setoran Kas Wajib.
     Saldo awal diatur lewat tombol "Atur Saldo Awal" yang splendid
     membuka sheet kecil berisi satu isian angka.
     ========================================================= */
  /* Buka sheet dengan penanganan error.
     Fungsi ini berakar dari bug "Out/Bon crash / Atur Saldo Awal tidak
     bisa dibuka": kalau w.App atau w.App.sheet tidak tersedia, panggilan
     langsung melempar galat, jadi tombol mati tanpa jejak. Di sini galat
     ditangkap dan ditunjukkan ke pengguna sebagai toast. */
  function bankSheet(title, html, onOpen) {
    if (!w.App || typeof w.App.sheet !== 'function') {
      if (w.App && w.App.toast) w.App.toast('Form tidak bisa dibuka. Muat ulang aplikasi.');
      return false;
    }
    try {
      w.App.sheet(title, html, onOpen);
      return true;
    } catch (e) {
      if (w.App && w.App.toast) w.App.toast('Form gagal dibuka: ' + (e && e.message ? e.message : 'galat'));
      return false;
    }
  }

  function openBankSheet() {
    if (!w.NavaBank || !w.App || typeof w.App.sheet !== 'function') {
      if (w.App && w.App.toast) w.App.toast('Dana Bank belum siap. Muat ulang aplikasi.');
      return;
    }
    var B = w.NavaBank;
    if (typeof B.syncAutoWajib === 'function') {
      B.syncAutoWajib(Tx.active());
    }
    var g = B.get();
    var ym = S.ymOf(S.todayStr());
    var due = B.wajibSetoranBulanan(Tx.active(), ym);

    var head =
      '<p class="nb-hint">Sisa tersedia <b>' + money(g.available) + '</b> · saldo awal ' +
        money(g.initial) + ' · dipakai ' + money(g.totalOut) + '</p>' +
      (due > 0
        ? '<p class="nb-hint">Setoran kas wajib: <b>10% Otomatis</b> (5% Darurat + 5% Sedekah). Total bulan ini: <b>' + money(due) + '</b> <span class="nb-bar"><i style="width:100%"></i></span></p>'
        : '<p class="nb-hint">Belum ada pemasukan bulan ini. Setoran 10% otomatis langsung aktif saat ada transaksi masuk.</p>');

    var acts =
      '<div class="field-row" style="margin-top:12px">' +
        '<button class="btn ghost" data-bk="out">Out / Bon</button>' +
      '</div>' +
      '<div style="margin-top:14px"><p class="nb-hint"><b>Riwayat</b></p><div id="nbHist"></div></div>';

    bankSheet('Dana Bank', head + acts, function (body) {
      // Riwayat
      var hist = body.querySelector('#nbHist');
      var list = B.entries().slice().reverse().slice(0, 12);
      hist.innerHTML = list.length
        ? list.map(function (e) {
            var masuk = e.moneyIn > 0, jumlah = masuk ? e.moneyIn : e.moneyOut;
            return '<div class="nb-hist"><span>' + esc(e.description || (masuk ? 'Dana masuk' : 'Dana keluar')) +
              '<br><span class="muted xs">' + esc(e.date) + '</span></span>' +
              '<b class="' + (masuk ? 'pos' : 'neg') + '">' + (masuk ? '+' : '-') + money(jumlah) + '</b></div>';
          }).join('')
        : '<p class="nb-hint">Belum ada transaksi Dana Bank.</p>';

      body.addEventListener('click', function (e) {
        var b = e.target.closest('[data-bk]');
        if (!b) return;
        var k = b.dataset.bk;
        if (k === 'out') { sheetOutBon(); }
      });
    });
  }

  function sheetInitial(cur) {
    bankSheet('Atur Saldo Awal Dana Bank',
      '<label class="field"><span class="lbl">Saldo awal</span>' +
      '<input type="number" id="nbInit" inputmode="numeric" value="' + (cur || 0) + '"></label>' +
      '<p class="muted xs" style="margin-top:6px">Saldo awal otomatis terbagi 50% Kas Darurat & 50% Kas Sedekah. ' +
      'Isi 0 bila belum ada.</p>',
      function (body) {
        var b = document.createElement('button');
        b.className = 'btn primary block';
        b.style.marginTop = '12px';
        b.textContent = 'Simpan';
        b.addEventListener('click', function () {
          var v = parseInt(String(body.querySelector('#nbInit').value).replace(/\D/g, ''), 10) || 0;
          w.NavaBank.setInitial(v);
          w.App.closeSheet();
          if (w.App && w.App.toast) w.App.toast('Saldo awal tersimpan (50% Darurat + 50% Sedekah)');
          render();
        });
        body.appendChild(b);
      });
  }

  function sheetOutBon() {
    bankSheet('Out / Bon Kas Darurat',
      '<p class="nb-hint">Pengeluaran biasa atau bon operasional. ' +
      'Diambil dari <b>Kas Darurat</b>.</p>' +
      '<div class="row-2" id="nbKind">' +
        '<button class="chip on" data-kind="Out">Out</button>' +
        '<button class="chip" data-kind="Bon">Bon</button></div>' +
      '<label class="field"><span class="lbl">Keterangan *</span>' +
      '<input type="text" id="nbDesc" placeholder="Contoh: Bensin antar / Bon operasional"></label>' +
      '<label class="field"><span class="lbl">Nominal *</span>' +
      '<input type="number" id="nbAmt" inputmode="numeric" placeholder="0"></label>' +
      '<label class="field"><span class="lbl">Tanggal</span>' +
      '<input id="nbDate" type="date" value="' + S.todayStr() + '"></label>',
      function (body) {
        var kind = 'Out';
        body.querySelectorAll('#nbKind [data-kind]').forEach(function (x) {
          x.addEventListener('click', function () {
            kind = x.dataset.kind;
            body.querySelectorAll('#nbKind [data-kind]').forEach(function (y) { y.classList.remove('on'); });
            x.classList.add('on');
          });
        });
        var btn = document.createElement('button');
        btn.className = 'btn primary block';
        btn.style.marginTop = '12px';
        btn.textContent = 'Simpan';
        btn.addEventListener('click', function () {
          var desc = (body.querySelector('#nbDesc').value || '').trim();
          var amt = parseInt(String(body.querySelector('#nbAmt').value).replace(/\D/g, ''), 10) || 0;
          if (!desc) { if (w.App.toast) w.App.toast('Keterangan wajib diisi'); return; }
          if (amt <= 0) { if (w.App.toast) w.App.toast('Nominal harus lebih dari 0'); return; }
          try {
            w.NavaBank.add({
              description: kind + ' (Darurat) — ' + desc,
              moneyIn: 0,
              moneyOut: amt,
              date: body.querySelector('#nbDate').value || S.todayStr(),
              fund: 'darurat'
            });
            w.App.closeSheet();
            if (w.App.toast) w.App.toast(kind + ' Kas Darurat tersimpan');
            render();
          } catch (err) {
            if (w.App.toast) w.App.toast(err.message);
          }
        });
        body.appendChild(btn);
      });
  }

  function sheetOutSDH() {
    var useUnifiedLock = !!(w.AppLock && typeof w.AppLock.isEnabled === 'function' && w.AppLock.isEnabled() && typeof w.AppLock.verifyOwner === 'function');
    bankSheet('In/Out Kas Sedekah 🔒',
      '<div style="background:rgba(16,185,129,0.1);border:1px solid rgba(52,211,153,0.34);border-radius:10px;padding:10px 12px;margin-bottom:12px;">' +
        '<span style="font-size:12px;font-weight:700;color:#34d399;display:block;">🔒 Khusus Kas Sedekah · Kunci Owner</span>' +
        '<span style="font-size:11.5px;color:var(--text);display:block;margin-top:2px;">Tambah (<b>In</b>) atau keluar (<b>Out</b>) manual hanya berlaku pada <b>Kas Sedekah</b> dan wajib diverifikasi dengan ' +
          (useUnifiedLock ? '<b>PIN login / sidik jari</b>.' : '<b>PIN aplikasi</b> (aktifkan dulu di Lainnya &gt; Keamanan).') + '</span>' +
      '</div>' +
      '<div class="row-2" id="nbSDHDir" style="margin-bottom:10px;">' +
        '<button type="button" class="chip on" data-sdhdir="in">＋ In Kas Sedekah</button>' +
        '<button type="button" class="chip" data-sdhdir="out">－ Out Kas Sedekah</button>' +
      '</div>' +
      '<label class="field"><span class="lbl">Alasan / Keterangan *</span>' +
      '<input type="text" id="nbSDHDesc" placeholder="Contoh: Tambah sedekah pribadi / Santunan Jumat"></label>' +
      '<label class="field"><span class="lbl">Nominal (Rp) *</span>' +
      '<input type="number" id="nbSDHAmt" inputmode="numeric" placeholder="0"></label>' +
      '<label class="field"><span class="lbl">Tanggal</span>' +
      '<input id="nbSDHDate" type="date" value="' + S.todayStr() + '"></label>' +
      (useUnifiedLock
        ? '<p class="hint" style="margin-top:10px;font-size:11.5px;color:#34d399;">Saat menyimpan, layar PIN &amp; sidik jari (Finger on Display) akan muncul otomatis.</p>'
        : '<p class="hint" style="margin-top:10px;font-size:11.5px;color:#f59e0b;">PIN aplikasi belum aktif. Aktifkan dulu di Lainnya &gt; Keamanan — PIN owner lama sudah tidak berlaku.</p>') +
      '<p class="err hidden" id="nbSDHErr" style="margin-top:8px;font-size:12px;"></p>',
      function (body) {
        var dir = 'in';
        var descInp = body.querySelector('#nbSDHDesc');
        var amtInp = body.querySelector('#nbSDHAmt');
        var dateInp = body.querySelector('#nbSDHDate');
        var pinInp = body.querySelector('#nbSDHPin');
        var errEl = body.querySelector('#nbSDHErr');

        function showSdhErr(msg) {
          if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
          if (w.App.toast) w.App.toast(msg);
        }
        function clearSdhErr() {
          if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
        }

        body.querySelectorAll('#nbSDHDir [data-sdhdir]').forEach(function (x) {
          x.addEventListener('click', function () {
            clearSdhErr();
            dir = x.dataset.sdhdir === 'out' ? 'out' : 'in';
            body.querySelectorAll('#nbSDHDir [data-sdhdir]').forEach(function (y) { y.classList.remove('on'); });
            x.classList.add('on');
            if (descInp) {
              descInp.placeholder = dir === 'in'
                ? 'Contoh: Tambah sedekah pribadi / Donasi masuk'
                : 'Contoh: Sedekah Jumat / Santunan';
            }
          });
        });

        [descInp, amtInp, pinInp].forEach(function (inp) {
          if (inp) inp.addEventListener('input', clearSdhErr);
        });

        function commitSdh(desc, amt, authPayload) {
          try {
            var entry = {
              description: (dir === 'in' ? 'In Sedekah — ' : 'Out Sedekah — ') + desc,
              note: 'Alasan: ' + desc,
              moneyIn: dir === 'in' ? amt : 0,
              moneyOut: dir === 'out' ? amt : 0,
              date: (dateInp && dateInp.value) || S.todayStr(),
              fund: 'sdh',
              kind: 'manual_sdh'
            };
            if (authPayload.owner_ticket) entry.owner_ticket = authPayload.owner_ticket;
            w.NavaBank.add(entry);
            w.App.closeSheet();
            if (w.App.toast) {
              w.App.toast(dir === 'in'
                ? 'Pemasukan Kas Sedekah berhasil dicatat'
                : 'Pengeluaran Kas Sedekah berhasil dicatat');
            }
            render();
          } catch (err) {
            showSdhErr(err.message);
          }
        }

        var btn = document.createElement('button');
        btn.className = 'btn primary block';
        btn.style.marginTop = '14px';
        btn.textContent = useUnifiedLock ? 'Verifikasi & Simpan' : 'Verifikasi PIN & Simpan';
        btn.addEventListener('click', function () {
          var desc = (descInp && descInp.value ? descInp.value : '').trim();
          var amt = parseInt(String(amtInp && amtInp.value ? amtInp.value : '').replace(/\D/g, ''), 10) || 0;

          if (!desc) { showSdhErr('Alasan / keterangan wajib diisi'); if (descInp) descInp.focus(); return; }
          if (amt <= 0) { showSdhErr('Nominal harus lebih dari 0'); if (amtInp) amtInp.focus(); return; }

          if (useUnifiedLock) {
            w.AppLock.verifyOwner({
              title: dir === 'in' ? 'In Kas Sedekah' : 'Out Kas Sedekah',
              subtitle: 'Masukkan PIN login atau sentuh sidik jari'
            }).then(function (res) {
              if (!res || !res.ok) return;
              commitSdh(desc, amt, { owner_ticket: res.ticket });
            });
            return;
          }

          showSdhErr('Aktifkan PIN aplikasi dulu (Lainnya > Keamanan). PIN owner lama sudah tidak berlaku.');
        });
        body.appendChild(btn);
      });
  }

  function txRow(t) {
    var ini = t.type === 'in';
    var ket = (t.note || '').trim();
    return '<button class="item tx-row" data-open="' + esc(t.id) + '">' +
      '<span class="tx-icon ' + (ini ? 'in' : 'out') + '">' + esc(iconOfTx(t)) + '</span>' +
      '<span class="item-body">' +
        '<span class="item-title">' + esc(labelOf(t)) + '</span>' +
        '<span class="item-sub">' +
          ((t.sub || ket) ? '<span class="tag">' + esc(t.group) + '</span>' : '') +
          '<span>' + esc(S.dayLabel(t.transaction_date)) + '</span>' +
          (ket ? '<span>📝 ' + esc(ket) + '</span>' : '') +
        '</span>' +
      '</span>' +
      '<span class="item-amt ' + (ini ? 'amt-in' : 'amt-out') + '">' + signedMoney(t) + '</span>' +
      '</button>';
  }

  /* =========================================================
     RIWAYAT
     ========================================================= */
  function renderGroupFilter() {
    if (!el.fGroup) return;
    var opts = ['<option value="">Semua kategori</option>'];
    Groups.for('in').concat(Groups.for('out')).forEach(function (g) {
      opts.push('<option value="' + esc(g.group) + '">' +
        (g.type === 'in' ? '+ ' : '− ') + esc(g.group) + '</option>');
    });
    el.fGroup.innerHTML = opts.join('');
    el.fGroup.value = filter.group;
  }

  function renderHistory() {
    var list = Tx.query(filter);
    if (!list.length) {
      el.hList.innerHTML = '<div class="empty"><b>Tidak ada transaksi</b>Belum ada transaksi pada periode ini.</div>';
      return;
    }
    var byDay = Tx.byDay(list);
    var dates = Object.keys(byDay).sort().reverse();
    el.hList.innerHTML = dates.map(function (d) {
      var items = byDay[d], rin = 0, rout = 0;
      items.forEach(function (t) { if (t.type === 'in') rin += t.amount; else rout += t.amount; });
      var isOpen = !!openDays[d];
      return '<div class="day-group' + (isOpen ? ' open' : '') + '" data-day="' + esc(d) + '">' +
        '<button type="button" class="day-head" data-day-toggle="' + esc(d) + '">' +
          '<div class="day-head-left">' +
            '<span class="day-chevron">▶</span>' +
            '<span class="day-title">' + esc(S.dayLabel(d)) + '</span>' +
            '<span class="day-badge">' + items.length + '</span>' +
          '</div>' +
          '<div class="day-head-right">' +
            (rin ? '<span class="amt-pos">+' + money(rin) + '</span> ' : '') +
            (rout ? '<span class="amt-neg">−' + money(rout) + '</span>' : '') +
          '</div>' +
        '</button>' +
        '<div class="day-items"' + (isOpen ? '' : ' style="display:none;"') + '>' +
          items.map(txRow).join('') +
        '</div>' +
      '</div>';
    }).join('');
  }

  /* =========================================================
     KOMPOSISI PENGELUARAN (Dipindah ke Tab Dashboard)
     ========================================================= */
  var openCats = {};
  var openCatGroups = {};
  var openFlowAcc = { in: false, out: false };

  function fmtPct(part, whole) {
    if (!whole || whole <= 0) return '0%';
    var pct = (part / whole) * 100;
    return (Math.round(pct * 10) / 10).toFixed(1).replace(/\.0$/, '') + '%';
  }

  function groupByParent(flatList, catType) {
    var map = {};
    flatList.forEach(function (c) {
      var gName = c.group || 'Lainnya';
      if (!map[gName]) {
        var gObj = Groups.of(catType, gName);
        map[gName] = {
          group: gName,
          icon: gObj ? (gObj.icon || '•') : (catType === 'in' ? '💰' : '💸'),
          type: catType,
          total: 0,
          count: 0,
          subs: [],
          items: []
        };
      }
      map[gName].total += c.total;
      map[gName].count += (c.items ? c.items.length : (c.count || 0));
      if (c.items && c.items.length) {
        map[gName].items = map[gName].items.concat(c.items);
      }
      if (c.sub) {
        map[gName].subs.push(c);
      } else if (c.items && c.items.length) {
        map[gName].subs.push({
          group: gName,
          sub: '',
          type: catType,
          total: c.total,
          count: c.items.length,
          items: c.items
        });
      }
    });
    var arr = Object.keys(map).map(function (k) {
      var g = map[k];
      g.subs.sort(function (a, b) { return b.total - a.total; });
      return g;
    });
    arr.sort(function (a, b) { return b.total - a.total; });
    return arr;
  }

  function renderTxItemsByDay(items, catType) {
    if (!items || !items.length) {
      return '<div class="cat-items"><div class="empty" style="padding:10px;font-size:12px;">Tidak ada transaksi detail.</div></div>';
    }
    var byDay = {};
    items.forEach(function (t) {
      var d = t.transaction_date || t.date || '';
      (byDay[d] = byDay[d] || []).push(t);
    });
    var dates = Object.keys(byDay).sort().reverse();
    var daysContent = dates.map(function (d) {
      var dayTxs = byDay[d];
      var daySum = dayTxs.reduce(function (a, t) { return a + (Number(t.amount) || 0); }, 0);
      var rows = dayTxs.map(function (t) {
        var ini = t.type === 'in';
        var ket = t.note ? t.note : (t.sub || t.group || '-');
        var tagLabel = t.sub ? t.sub : t.group;
        return '<button type="button" class="item tx-row" data-open="' + esc(t.id) + '" style="margin-bottom:4px;border-radius:10px;text-align:left;width:100%;">' +
          '<span class="tx-icon ' + (ini ? 'in' : 'out') + '">' + esc(iconOfTx(t)) + '</span>' +
          '<span class="item-body">' +
            '<span class="item-title" style="font-size:13px;font-weight:600;">' + esc(ket) + '</span>' +
            '<span class="item-sub">' +
              (t.note && t.sub ? '<span class="tag" style="font-size:10px;padding:1px 5px;">' + esc(tagLabel) + '</span>' : '') +
              '<span>' + esc(S.dayLabel(t.transaction_date)) + '</span>' +
            '</span>' +
          '</span>' +
          '<span class="item-amt ' + (ini ? 'amt-in' : 'amt-out') + '">' + signedMoney(t) + '</span>' +
        '</button>';
      }).join('');

      return '<div class="cat-day-section" style="margin-bottom:8px;">' +
        '<div class="cat-day-head" style="font-size:11.5px;font-weight:700;color:var(--text-2);padding:4px 8px;display:flex;justify-content:space-between;border-bottom:1px solid rgba(255,255,255,0.06);margin-bottom:4px;">' +
          '<span>📅 ' + esc(S.dayLabel(d)) + '</span>' +
          '<span style="color:' + (catType === 'in' ? 'var(--success)' : 'var(--danger)') + ';">' + (catType === 'in' ? '+' : '−') + money(daySum) + '</span>' +
        '</div>' +
        '<div class="cat-day-rows">' + rows + '</div>' +
      '</div>';
    }).join('');

    return '<div class="cat-items" style="margin-top:8px;padding:8px;background:rgba(0,0,0,0.18);border:1px solid var(--line);border-radius:12px;">' +
      daysContent +
    '</div>';
  }

  function renderSubRow(subItem, parentTotal) {
    var subKey = (subItem.group || '') + '|' + (subItem.sub || '') + '|' + subItem.type;
    var subLabel = subItem.sub ? subItem.sub : 'Umum / Tanpa Subkategori';
    var isSubOpen = !!openCats[subKey];
    var items = subItem.items || [];
    var subPct = parentTotal > 0 ? (subItem.total / parentTotal * 100) : 0;
    var subPctLabel = fmtPct(subItem.total, parentTotal);
    var itemsHtml = isSubOpen ? renderTxItemsByDay(items, subItem.type) : '';

    return '<div class="cat-sub-row' + (isSubOpen ? ' open' : '') + '">' +
      '<button type="button" class="cat-sub-head" data-sub-toggle="' + esc(subKey) + '" aria-expanded="' + (isSubOpen ? 'true' : 'false') + '">' +
        '<div class="cr-top">' +
          '<b style="display:flex;align-items:center;gap:6px;min-width:0;">' +
            '<span class="cat-chevron" style="display:inline-block;font-size:9px;color:var(--text-2);transition:transform .2s ease;' + (isSubOpen ? 'transform:rotate(90deg);color:var(--accent);' : '') + '">▶</span>' +
            '<span class="cat-name-txt">' + esc(subLabel) + '</span>' +
            '<span class="tag" style="font-size:10px;padding:1px 5px;font-weight:500;">' + items.length + ' input</span>' +
          '</b>' +
          '<span class="cr-right">' +
            '<span class="cr-pct sub">' + subPctLabel + '</span>' +
            '<span class="cr-amt ' + subItem.type + '">' + (subItem.type === 'in' ? '+' : '−') + money(subItem.total) + '</span>' +
          '</span>' +
        '</div>' +
        '<div class="cr-track sub"><i class="' + subItem.type + '" style="width:' +
        Math.min(100, subPct).toFixed(1) + '%"></i></div>' +
      '</button>' +
      itemsHtml +
    '</div>';
  }

  function renderCatGroupRow(g, flowTotal) {
    var groupKey = g.type + '|' + g.group;
    var isGroupOpen = !!openCatGroups[groupKey];
    var groupPct = flowTotal > 0 ? (g.total / flowTotal * 100) : 0;
    var groupPctLabel = fmtPct(g.total, flowTotal);
    var hasNamedSubs = g.subs.some(function (s) { return !!s.sub; });

    var childrenHtml = '';
    if (isGroupOpen) {
      if (hasNamedSubs) {
        childrenHtml = '<div class="cat-subs-wrap">' +
          '<div class="cat-subs-caption">Sub Kategori (% dari ' + esc(g.group) + ')</div>' +
          g.subs.map(function (s) { return renderSubRow(s, g.total); }).join('') +
        '</div>';
      } else {
        childrenHtml = '<div class="cat-subs-wrap direct">' +
          renderTxItemsByDay(g.items, g.type) +
        '</div>';
      }
    }

    return '<div class="cat-row' + (isGroupOpen ? ' open' : '') + '">' +
      '<button type="button" class="cat-acc-head" data-cat-group-toggle="' + esc(groupKey) + '" aria-expanded="' + (isGroupOpen ? 'true' : 'false') + '">' +
        '<div class="cr-top">' +
          '<b style="display:flex;align-items:center;gap:6px;min-width:0;">' +
            '<span class="cat-chevron" style="display:inline-block;font-size:9px;color:var(--text-2);transition:transform .2s ease;' + (isGroupOpen ? 'transform:rotate(90deg);color:var(--accent);' : '') + '">▶</span>' +
            '<span class="cat-name-txt">' + esc((g.icon ? g.icon + ' ' : '') + g.group) + '</span>' +
            '<span class="tag" style="font-size:10px;padding:1px 5px;font-weight:500;">' + g.count + ' input</span>' +
          '</b>' +
          '<span class="cr-right">' +
            '<span class="cr-pct">' + groupPctLabel + '</span>' +
            '<span class="cr-amt ' + g.type + '">' + (g.type === 'in' ? '+' : '−') + money(g.total) + '</span>' +
          '</span>' +
        '</div>' +
        '<div class="cr-track"><i class="' + g.type + '" style="width:' +
        Math.min(100, groupPct).toFixed(1) + '%"></i></div>' +
      '</button>' +
      childrenHtml +
    '</div>';
  }

  function renderKomposisi(s) {
    var dEl = $('#rDonut'), cEl = $('#rCats');
    if (!dEl || !cEl) return;

    var outs = s.categories.filter(function (c) { return c.type === 'out'; });
    var outGroups = groupByParent(outs, 'out');
    var totalOut = outs.reduce(function (a, c) { return a + c.total; }, 0);
    if (!outGroups.length || !totalOut) {
      dEl.innerHTML = '<div class="donut-empty">Belum ada<br>pengeluaran</div>';
    } else {
      var R = 46, C = 2 * Math.PI * R;
      var acc2 = 0;
      var segs = outGroups.map(function (g, i) {
        var frac = g.total / totalOut;
        var dash = (frac * C).toFixed(2) + ' ' + C.toFixed(2);
        var off = (-acc2 * C).toFixed(2);
        acc2 += frac;
        var col = PALETTE[i % PALETTE.length];
        return '<circle r="' + R + '" cx="60" cy="60" fill="none" stroke="' + col +
          '" stroke-width="16" stroke-dasharray="' + dash + '" stroke-dashoffset="' + off +
          '" transform="rotate(-90 60 60)"></circle>';
      }).join('');
      dEl.innerHTML =
        '<svg class="donut" viewBox="0 0 120 120">' + segs +
        '<text x="60" y="58" class="donut-center-txt" text-anchor="middle">Total</text>' +
        '<text x="60" y="74" text-anchor="middle" style="font-size:12px;font-weight:700;fill:var(--text)">' +
        esc(money(totalOut)) + '</text></svg>' +
        '<div class="donut-legend">' + outGroups.slice(0, 6).map(function (g, i) {
          return '<div class="dl-row"><span class="dl-dot" style="background:' +
            PALETTE[i % PALETTE.length] + '"></span>' +
            '<span class="dl-name">' + esc(g.group) + '</span>' +
            '<span class="dl-val">' + fmtPct(g.total, totalOut) + '</span></div>';
        }).join('') + '</div>';
    }

    // Pisahkan kategori Pemasukan dan Pengeluaran (dikelompokkan per Kategori utama)
    var ins = s.categories.filter(function (c) { return c.type === 'in'; });
    var inGroups = groupByParent(ins, 'in');

    var totalIn = ins.reduce(function (a, c) { return a + c.total; }, 0);
    var countInTxs = ins.reduce(function (a, c) { return a + (c.items ? c.items.length : 0); }, 0);
    var countOutTxs = outs.reduce(function (a, c) { return a + (c.items ? c.items.length : 0); }, 0);

    // Render 2 Tombol Sejajar (Pemasukan & Pengeluaran) + Accordion Dropdown (Default Hidden)
    var html =
      '<div class="flow-acc-grid">' +
        '<button type="button" class="flow-acc-btn in ' + (openFlowAcc.in ? 'open' : '') + '" data-flow-toggle="in" aria-expanded="' + (openFlowAcc.in ? 'true' : 'false') + '">' +
          '<div class="flow-acc-top">' +
            '<span class="flow-acc-badge in">Pemasukan</span>' +
            '<span class="flow-acc-chevron">▼</span>' +
          '</div>' +
          '<div class="flow-acc-val in">+' + money(totalIn) + '</div>' +
          '<div class="flow-acc-sub">' + inGroups.length + ' kategori · ' + countInTxs + ' input</div>' +
        '</button>' +
        '<button type="button" class="flow-acc-btn out ' + (openFlowAcc.out ? 'open' : '') + '" data-flow-toggle="out" aria-expanded="' + (openFlowAcc.out ? 'true' : 'false') + '">' +
          '<div class="flow-acc-top">' +
            '<span class="flow-acc-badge out">Pengeluaran</span>' +
            '<span class="flow-acc-chevron">▼</span>' +
          '</div>' +
          '<div class="flow-acc-val out">−' + money(totalOut) + '</div>' +
          '<div class="flow-acc-sub">' + outGroups.length + ' kategori · ' + countOutTxs + ' input</div>' +
        '</button>' +
      '</div>' +

      // Panel Rincian Pemasukan (Accordion Kategori -> Sub Kategori)
      '<div class="flow-acc-panel in ' + (openFlowAcc.in ? '' : 'hidden') + '" id="flowPanelIn">' +
        '<div class="flow-acc-head">' +
          '<span>Rincian Pemasukan (' + inGroups.length + ' Kategori)</span>' +
          '<span style="color:var(--success); font-weight:700;">+' + money(totalIn) + '</span>' +
        '</div>' +
        (inGroups.length ? inGroups.map(function (g) { return renderCatGroupRow(g, totalIn); }).join('') : '<div class="empty" style="padding:12px 6px; font-size:12px;">Tidak ada pemasukan pada periode ini.</div>') +
      '</div>' +

      // Panel Rincian Pengeluaran (Accordion Kategori -> Sub Kategori)
      '<div class="flow-acc-panel out ' + (openFlowAcc.out ? '' : 'hidden') + '" id="flowPanelOut">' +
        '<div class="flow-acc-head">' +
          '<span>Rincian Pengeluaran (' + outGroups.length + ' Kategori)</span>' +
          '<span style="color:var(--danger); font-weight:700;">−' + money(totalOut) + '</span>' +
        '</div>' +
        (outGroups.length ? outGroups.map(function (g) { return renderCatGroupRow(g, totalOut); }).join('') : '<div class="empty" style="padding:12px 6px; font-size:12px;">Tidak ada pengeluaran pada periode ini.</div>') +
      '</div>';

    cEl.innerHTML = html;
  }

  /* =========================================================
     REKAP
     ========================================================= */
  function renderRecap() {
    var s = Tx.summary({ from: recapYM + '-01', to: recapYM + '-31' });
    var allSum = Tx.summary();
    var rLabel = $('#rLabel'); if (rLabel) rLabel.textContent = S.monthLabel(recapYM);
    var rIn = $('#rIn'); if (rIn) rIn.textContent = money(s.in);
    var rOut = $('#rOut'); if (rOut) rOut.textContent = money(s.out);

    // Saldo Periode (di bawah bulan)
    var net = $('#rNet');
    if (net) {
      net.textContent = money(s.net);
      net.style.color = s.net >= 0 ? 'var(--success)' : 'var(--danger)';
    }

    // Total Saldo Akumulasi (sebelah kanan bulan)
    var totAccum = $('#rTotalAccum');
    if (totAccum) {
      totAccum.textContent = money(allSum.net);
      totAccum.style.color = allSum.net >= 0 ? 'var(--success)' : 'var(--danger)';
    }

    // Donut & rincian kategori pengeluaran bulan yang dipilih di tab Rekap
    renderKomposisi(s);
  }

  /* =========================================================
     TAB: KAS (Kas Darurat & Kas SDH)
     ========================================================= */
  var openBankDays = {};
  var bankYM = null;

  function renderBankView() {
    if (!w.NavaBank) return;
    var B = w.NavaBank;
    if (typeof B.syncAutoWajib === 'function') {
      B.syncAutoWajib(Tx.active());
    }
    var g = B.get();
    if (!bankYM) bankYM = recapYM || S.ymOf(S.todayStr());

    var vbLabel = $('#vbLabel'); if (vbLabel) vbLabel.textContent = S.monthLabel(bankYM);

    var allEntries = B.entries().slice().reverse();
    var monthEntries = allEntries.filter(function (e) {
      return (e.date || '').slice(0, 7) === bankYM;
    });

    // Saldo Periode Dana Bank (di bawah bulan)
    var mIn = 0, mOut = 0;
    monthEntries.forEach(function (e) {
      mIn += (e.moneyIn || 0);
      mOut += (e.moneyOut || 0);
    });
    var mNet = mIn - mOut;
    var vbMonthNet = $('#vbMonthNet');
    if (vbMonthNet) {
      vbMonthNet.textContent = money(mNet);
      vbMonthNet.style.color = mNet >= 0 ? 'var(--success)' : 'var(--danger)';
    }

    // Total Saldo Akumulasi Dana Bank (sebelah kanan bulan)
    var availEl = $('#vbAvail');
    if (availEl) {
      availEl.textContent = money(g.available);
      availEl.style.color = g.available > 0 ? 'var(--success)' : (g.available < 0 ? 'var(--danger)' : 'var(--text)');
    }
    var availDaruratEl = $('#vbAvailDarurat');
    if (availDaruratEl) availDaruratEl.textContent = money(g.daruratAvailable || 0);

    var availSDHEl = $('#vbAvailSDH');
    if (availSDHEl) availSDHEl.textContent = money(g.sdhAvailable || 0);

    var initEl = $('#vbInitial');
    if (initEl) initEl.textContent = money(g.initial);
    var outEl = $('#vbOut');
    if (outEl) outEl.textContent = money(g.totalOut);

    var listEl = $('#vbHistoryList');
    if (listEl) {
      if (!monthEntries.length) {
        listEl.innerHTML = '<div class="empty"><b>Belum ada transaksi Kas pada bulan ini</b>Gunakan tombol aksi di atas untuk mencatat.</div>';
      } else {
        var byDay = {};
        monthEntries.forEach(function (e) {
          var d = e.date || 'Lainnya';
          (byDay[d] = byDay[d] || []).push(e);
        });
        var dates = Object.keys(byDay).sort().reverse();
        // Buka otomatis hari terbaru jika openBankDays masih kosong
        if (Object.keys(openBankDays).length === 0 && dates.length > 0) {
          openBankDays[dates[0]] = true;
        }

        listEl.innerHTML = dates.map(function (d) {
          var items = byDay[d];
          var rin = 0, rout = 0;
          items.forEach(function (e) {
            if (e.moneyIn > 0) rin += e.moneyIn;
            else rout += e.moneyOut;
          });
          var isOpen = !!openBankDays[d];

          var dayRows = items.map(function (e) {
            var masuk = e.moneyIn > 0, jumlah = masuk ? e.moneyIn : e.moneyOut;
            var isSDH = (e.fund === 'sdh');
            var fundBadge = isSDH
              ? '<span class="tag done" style="font-size:10px;padding:2px 6px;margin-right:6px;">Kas Sedekah</span>'
              : '<span class="tag" style="font-size:10px;padding:2px 6px;margin-right:6px;">Kas Darurat</span>';
            return '<div class="item" style="padding:10px 12px;display:flex;align-items:center;background:var(--bg);border-radius:10px;margin-bottom:4px;">' +
              '<div class="item-body" style="flex:1;min-width:0;">' +
                '<div class="item-title" style="font-size:13px;font-weight:600;">' + fundBadge + esc(e.description || (masuk ? 'Dana masuk' : 'Dana keluar')) + '</div>' +
                (e.note ? '<div class="item-sub"><span style="font-size:11px;color:var(--text-2);">' + esc(e.note) + '</span></div>' : '') +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">' +
                '<span class="stat-val ' + (masuk ? 'pos' : 'neg') + '" style="font-size:14px;font-weight:700;white-space:nowrap;">' +
                  (masuk ? '+' : '−') + money(jumlah) +
                '</span>' +
                '<button type="button" class="icon-btn sm" data-vb-del="' + esc(e.id) + '" title="Hapus mutasi" style="color:var(--danger,#ef4444);padding:4px 6px;border:none;background:none;cursor:pointer;font-size:14px;">🗑️</button>' +
              '</div>' +
            '</div>';
          }).join('');

          return '<div class="day-group' + (isOpen ? ' open' : '') + '" data-bank-day="' + esc(d) + '">' +
            '<button type="button" class="day-head" data-day-bank-toggle="' + esc(d) + '">' +
              '<div class="day-head-left">' +
                '<span class="day-chevron">▶</span>' +
                '<span class="day-title">' + (d === 'Lainnya' ? 'Lainnya' : esc(S.dayLabel(d))) + '</span>' +
                '<span class="day-badge">' + items.length + '</span>' +
              '</div>' +
              '<div class="day-head-right">' +
                (rin ? '<span class="amt-pos">+' + money(rin) + '</span> ' : '') +
                (rout ? '<span class="amt-neg">−' + money(rout) + '</span>' : '') +
              '</div>' +
            '</button>' +
            '<div class="day-items"' + (isOpen ? '' : ' style="display:none;"') + '>' +
              dayRows +
            '</div>' +
          '</div>';
        }).join('');
      }
    }
  }

  var _dirty = { home: true, history: true, bank: true };

  function render(forceAll) {
    var cur = (w.App && w.App.view) || 'home';
    if (forceAll) {
      _dirty.home = false;
      _dirty.history = false;
      _dirty.bank = false;
      renderHome();
      renderGroupFilter();
      renderHistory();
      renderRecap();
      renderBankView();
    } else if (cur === 'history') {
      _dirty.history = false;
      _dirty.home = true;
      _dirty.bank = true;
      renderGroupFilter();
      renderHistory();
    } else if (cur === 'bank' || cur === 'kas') {
      _dirty.bank = false;
      _dirty.home = true;
      _dirty.history = true;
      renderBankView();
    } else if (cur === 'home' || cur === 'recap') {
      _dirty.home = false;
      _dirty.history = false;
      _dirty.bank = true;
      renderHome();
      renderRecap();
      renderHistory();
    } else {
      // View aktif bukan Cashflow (mis. Mas Cim, Workflow, Ronce): tunda rebuild DOM sampai tab dibuka
      _dirty.home = true;
      _dirty.history = true;
      _dirty.bank = true;
    }
    try {
      if (w.TargetUI && typeof w.TargetUI.render === 'function' && w.App && w.App.view === 'target') {
        w.TargetUI.render();
      }
    } catch (e) {}
  }

  function renderIfDirty(view) {
    var v = view || (w.App && w.App.view) || 'home';
    if ((v === 'home' || v === 'recap') && (_dirty.home || _dirty.history)) {
      _dirty.home = false;
      _dirty.history = false;
      renderHome();
      renderRecap();
      renderHistory();
    } else if (v === 'history' && _dirty.history) {
      _dirty.history = false;
      renderGroupFilter();
      renderHistory();
    } else if ((v === 'bank' || v === 'kas') && _dirty.bank) {
      _dirty.bank = false;
      renderBankView();
    }
  }

  /* =========================================================
     HALAMAN INPUT — keypad & kategori
     ========================================================= */
  function showErr(msg) {
    if (!el.err) return;
    el.err.textContent = msg;
    el.err.classList.remove('hidden');
  }
  function clearErr() {
    if (!el.err) return;
    el.err.classList.add('hidden');
    el.err.textContent = '';
  }

  /* =========================================================
     POOL TRANSAKSI SEMENTARA (BATCH INPUT CASHFLOW ALIMA)
     ========================================================= */
  var txPool = [];

  function renderTxPool() {
    var poolCard = $('#txPoolCard');
    var poolCount = $('#txPoolCount');
    var poolList = $('#txPoolList');
    var totalOutEl = $('#txPoolTotalOut');
    var totalInEl = $('#txPoolTotalIn');
    if (!poolCard || !poolList) return;

    if (!txPool.length) {
      poolCard.classList.add('hidden');
      poolList.innerHTML = '';
      if (poolCount) poolCount.textContent = '0';
      if (totalOutEl) totalOutEl.textContent = 'Keluar: 0';
      if (totalInEl) totalInEl.textContent = 'Masuk: 0';
      return;
    }

    poolCard.classList.remove('hidden');
    if (poolCount) poolCount.textContent = txPool.length + ' item';

    var totOut = 0, totIn = 0;
    poolList.innerHTML = txPool.map(function (item, idx) {
      var isOut = item.type === 'out';
      if (isOut) totOut += item.amount; else totIn += item.amount;
      var acc = accOf(item);
      var label = item.sub ? (item.group + ' · ' + item.sub) : item.group;
      return '<div class="tx-pool-item">' +
        '<div class="tx-pool-item-info">' +
          '<div class="tx-pool-item-top">' +
            '<span class="tx-pool-tag ' + item.type + '">' + (isOut ? 'Keluar' : 'Masuk') + '</span>' +
            '<span class="tx-pool-cat">' + esc(label) + '</span>' +
          '</div>' +
          '<div class="tx-pool-note">' +
            '<span>' + esc(S.dayLabel(item.date)) + '</span>' +
            (acc ? ' · <span>' + esc(acc.name) + '</span>' : '') +
            (item.note ? ' · <i>' + esc(item.note) + '</i>' : '') +
          '</div>' +
        '</div>' +
        '<div class="tx-pool-item-right">' +
          '<span class="tx-pool-item-amt ' + item.type + '">' + (isOut ? '−' : '+') + money(item.amount) + '</span>' +
          '<button type="button" class="tx-pool-del" data-pool-del="' + idx + '" title="Hapus">×</button>' +
        '</div>' +
      '</div>';
    }).join('');

    if (totalOutEl) totalOutEl.textContent = 'Keluar: ' + money(totOut);
    if (totalInEl) totalInEl.textContent = 'Masuk: ' + money(totIn);
  }

  function addTxToPool() {
    clearErr();
    if (type === 'in' && isLockedIncome(type, group, sub)) {
      showErr('Pemasukan jalur "' + (sub || 'ini') + '" dikunci karena otomatis terisi dari sistem.');
      TG.haptic('warning');
      return;
    }
    var finalAmt = amountValue();
    var form = {
      type: type, group: group, sub: sub,
      amount: finalAmt, date: el.txDate.value,
      note: (el.note.value || '').trim(),
      account_id: accountId || (Accounts.first() || { id: 'acc-cash' }).id,
      receipt_image: currentReceiptImg || null
    };
    var v = S.validateTx(form);
    if (!v.ok) { showErr(v.msg); TG.haptic('warning'); return; }

    txPool.push(form);
    amountStr = '0';
    el.note.value = '';
    currentReceiptImg = null;
    resetScan();
    paintAmount();
    clearErr();
    renderTxPool();
    TG.haptic('success');
    toast('Transaksi dimasukkan ke daftar sementara (' + txPool.length + ')');
  }

  function removeTxFromPool(idx) {
    if (idx >= 0 && idx < txPool.length) {
      txPool.splice(idx, 1);
      renderTxPool();
      TG.haptic('select');
    }
  }

  function clearTxPool() {
    txPool = [];
    renderTxPool();
    TG.haptic('select');
  }

  function evalCalc(str) {
    if (!str) return 0;
    if (w.smartCalc) return w.smartCalc(str);
    var clean = String(str).replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
    clean = clean.replace(/[^0-9+\-*/.]/g, '');
    if (!clean) return 0;
    clean = clean.replace(/[+\-*/]+$/, '');
    if (!clean) return 0;

    try {
      var tokens = clean.match(/(\d+(?:\.\d+)?|[+\-*/])/g);
      if (!tokens || !tokens.length) return 0;

      var nextTokens = [];
      var i = 0;
      while (i < tokens.length) {
        var t = tokens[i];
        if (t === '*' || t === '/') {
          var prev = Number(nextTokens.pop() || 0);
          var next = Number(tokens[i + 1] || 0);
          var res = t === '*' ? (prev * next) : (next !== 0 ? prev / next : 0);
          nextTokens.push(res);
          i += 2;
        } else {
          nextTokens.push(t);
          i++;
        }
      }

      var total = Number(nextTokens[0] || 0);
      var j = 1;
      while (j < nextTokens.length) {
        var op = nextTokens[j];
        var val = Number(nextTokens[j + 1] || 0);
        if (op === '+') total += val;
        else if (op === '-') total -= val;
        j += 2;
      }
      return Math.max(0, Math.round(total));
    } catch (e) {
      return 0;
    }
  }

  function amountValue() {
    if (/[+\-*/×÷−%]/.test(amountStr)) {
      return evalCalc(amountStr);
    }
    var n = Number(amountStr || 0);
    return isFinite(n) ? n : 0;
  }

  function formatExpr(str) {
    if (!str) return '0';
    var parts = String(str).split(/([+\-*/×÷−%])/);
    return parts.map(function (p) {
      if (p === '+' || p === '-' || p === '−') return ' ' + (p === '-' ? '−' : p) + ' ';
      if (p === '*' || p === '×') return ' × ';
      if (p === '/' || p === '÷') return ' ÷ ';
      if (p === '%') return '%';
      var num = Number(p);
      if (p && isFinite(num) && p.indexOf('.') === -1) {
        return money(num);
      }
      return p;
    }).join('');
  }

  var numpadVisible = true;

  function showNumpad() {
    numpadVisible = true;
    if (el.note && document.activeElement === el.note) {
      try { el.note.blur(); } catch (e) {}
    }
    var kp = $('#txKeypad');
    if (kp) kp.classList.remove('hidden');
    if (el.txPage) el.txPage.classList.remove('kbd-mode');
    paintAmount();
  }

  function hideNumpad() {
    numpadVisible = false;
    var kp = $('#txKeypad');
    if (kp) kp.classList.add('hidden');
    if (el.txPage) el.txPage.classList.add('kbd-mode');
    paintAmount();
  }

  function paintAmount() {
    var hasOp = /[+\-*/×÷−%]/.test(amountStr);
    var v = amountValue();
    el.disp.classList.remove('in', 'out');
    el.disp.classList.add(type);

    var kp = $('#txKeypad');
    if (kp) {
      kp.classList.toggle('out', type === 'out');
      kp.classList.toggle('in', type === 'in');
    }

    if (!numpadVisible) {
      el.disp.textContent = hasOp ? formatExpr(amountStr) : (v > 0 ? money(v) : '0');
      el.hint.textContent = 'Ketuk nominal di atas untuk buka numpad';
      el.hint.classList.remove('warn');
      return;
    }

    if (hasOp) {
      el.disp.textContent = formatExpr(amountStr);
      var hint = el.hint;
      hint.textContent = '= ' + money(v) + ' (tekan = hitung, ENTER simpan)';
      hint.classList.remove('warn');
    } else {
      el.disp.textContent = v > 0 ? money(v) : '0';
      var hint = el.hint;
      if (v > 0) {
        hint.textContent = editingId ? 'Ubah nominal lalu tekan ENTER' : (txPool.length ? 'Ada ' + txPool.length + ' di pool · tekan ENTER simpan semua' : 'Tekan ENTER untuk menyimpan');
        hint.classList.remove('warn');
      } else {
        hint.textContent = editingId ? 'Ubah nominal lalu tekan ENTER' : (txPool.length ? 'Ada ' + txPool.length + ' di pool · tekan ENTER simpan semua' : 'Ketik nominal di bawah');
        hint.classList.remove('warn');
      }
    }
  }

  function press(k) {
    if (k === 'c') {
      amountStr = '0';
    } else if (k === 'del') {
      if (amountStr.length > 1) {
        amountStr = amountStr.slice(0, -1);
      } else {
        amountStr = '0';
      }
    } else if (k === '=') {
      if (/[+\-*/×÷−%]/.test(amountStr)) {
        var eqVal = evalCalc(amountStr);
        amountStr = String(eqVal);
      }
      TG.haptic('select');
      clearErr();
      paintAmount();
      return;
    } else if (k === 'ok') {
      if (/[+\-*/×÷−%]/.test(amountStr)) {
        var computed = evalCalc(amountStr);
        amountStr = String(computed);
        paintAmount();
      }
      submit();
      return;
    } else if (k === '+' || k === '-' || k === '*' || k === '/') {
      if (amountStr === '0') {
        if (k === '-') amountStr = '-';
        return;
      }
      if (/[+\-*/×÷−]$/.test(amountStr)) {
        amountStr = amountStr.slice(0, -1) + k;
      } else {
        amountStr += k;
      }
    } else if (k === '%') {
      if (amountStr !== '0' && !/[+\-*/×÷−%]$/.test(amountStr)) {
        amountStr += '%';
      }
    } else if (k === '000') {
      if (amountStr !== '0' && !/[+\-*/×÷−%]$/.test(amountStr)) {
        if (amountStr.length <= 15) {
          amountStr += '000';
        }
      }
    } else if (k === '.') {
      var lastPart = amountStr.split(/[+\-*/×÷−%]/).pop();
      if (lastPart.indexOf('.') === -1) {
        amountStr += '.';
      }
    } else {
      // Digit 0..9
      if (amountStr.length >= 25) return;
      if (amountStr === '0') amountStr = k;
      else amountStr += k;
    }
    TG.haptic('select');
    clearErr();
    paintAmount();
  }

  function renderTxAccounts() {
    // Generate today's date in YYYY-MM-DD format for Riasan & Bantu Absen
    var today = new Date();
    var todayStr = today.getFullYear() + '-' +
      String(today.getMonth() + 1).padStart(2, '0') + '-' +
      String(today.getDate()).padStart(2, '0');

    el.txAccounts.innerHTML =
      '<button type="button" class="tx-acc" data-kalkmode="ronce">Ronce</button>' +
      '<button type="button" class="tx-acc" data-txaction="riasan-client" data-date="' + todayStr + '" title="Input Klien Riasan Hari Ini (' + todayStr + ')">Riasan</button>' +
      '<button type="button" class="tx-acc tx-acc-servis-btn" data-txaction="bantu-servis" title="Input Servis HP (Mas Cim)">Servis</button>' +
      '<button type="button" class="tx-acc" data-txaction="bantu-absen" data-date="' + todayStr + '" title="Absen Hari Ini (' + todayStr + ')">Absen</button>' +
      '<button type="button" class="tx-acc" data-txaction="quick-noted" title="Input Cepat Catatan (Noted)">Noted</button>';
  }

  function openQuickNoteSheet() {
    if (!w.App || typeof w.App.sheet !== 'function' || !S || !S.Notes) {
      toast('Modul Noted belum siap.');
      return;
    }
    var defDate = S.todayStr();
    var dLater = new Date(Date.now() + 3600000);
    var defTime = String(dLater.getHours()).padStart(2, '0') + ':' + String(dLater.getMinutes()).padStart(2, '0');

    var cats = (S.Notes && typeof S.Notes.categories === 'function') ? S.Notes.categories() : [];
    var catOptionsHtml = '<option value="">Tanpa Kategori</option>' + cats.map(function (c) {
      return '<option value="' + esc(c.name) + '">' + esc(c.name) + '</option>';
    }).join('');

    var html =
      '<div class="qn-wrap">' +
        '<div class="fld">' +
          '<label for="qnText">Catatan / Pengingat *</label>' +
          '<textarea id="qnText" class="qn-textarea" maxlength="400" placeholder="Tulis catatan atau pengingat cepat..."></textarea>' +
        '</div>' +
        '<div class="qn-cat-row">' +
          '<div class="fld" style="margin:0;flex:1;min-width:0">' +
            '<label for="qnCatSelect">Kategori</label>' +
            '<select id="qnCatSelect" class="note-cat-select">' + catOptionsHtml + '</select>' +
          '</div>' +
          '<div class="fld" style="margin:0;flex:1;min-width:0">' +
            '<label for="qnSubSelect">Sub Kategori</label>' +
            '<select id="qnSubSelect" class="note-cat-select" disabled><option value="">Tanpa Sub Kategori</option></select>' +
          '</div>' +
        '</div>' +
        '<div class="qn-prio-row">' +
          '<span class="note-prio-lbl">Prioritas:</span>' +
          '<div class="note-prio-chips" id="qnPrioBar">' +
            '<button type="button" class="priority-chip prio-high" data-qnprio="high">🔴 High</button>' +
            '<button type="button" class="priority-chip prio-mid active" data-qnprio="mid">🟡 Mid</button>' +
            '<button type="button" class="priority-chip prio-low" data-qnprio="low">🔵 Low</button>' +
          '</div>' +
        '</div>' +
        '<div>' +
          '<button type="button" class="btn sm ghost" id="qnToggleRemind">⏰ Tambah Pengingat</button>' +
          '<div class="qn-remind-box hidden" id="qnRemindBox" style="margin-top:8px">' +
            '<div class="fld" style="margin:0"><label for="qnRmDate">Tanggal</label><input type="date" id="qnRmDate" min="' + esc(defDate) + '" value="' + esc(defDate) + '"></div>' +
            '<div class="fld" style="margin:0"><label for="qnRmTime">Jam</label><input type="time" id="qnRmTime" value="' + esc(defTime) + '"></div>' +
          '</div>' +
        '</div>' +
        '<p class="err hidden" id="qnErr" style="margin:0;font-size:12px;"></p>' +
        '<div class="qn-actions">' +
          '<button type="button" class="btn ghost" id="qnOpenTab">Buka Tab Noted</button>' +
          '<button type="button" class="btn primary" id="qnSave">💾 Simpan Catatan</button>' +
        '</div>' +
      '</div>';

    w.App.sheet('📝 Catat Cepat (Noted)', html, function (body) {
      var q = function (sel) { return body.querySelector(sel); };
      var txtEl = q('#qnText');
      var catEl = q('#qnCatSelect');
      var subEl = q('#qnSubSelect');
      var errEl = q('#qnErr');
      var rmBtn = q('#qnToggleRemind');
      var rmBox = q('#qnRemindBox');
      var rmDate = q('#qnRmDate');
      var rmTime = q('#qnRmTime');
      var saveBtn = q('#qnSave');
      var openTabBtn = q('#qnOpenTab');
      var prio = 'mid';
      var useRemind = false;

      if (catEl && subEl) {
        catEl.addEventListener('change', function () {
          var selName = String(catEl.value || '').trim();
          var found = cats.filter(function (c) { return c.name === selName; })[0];
          var subHtml = '<option value="">Tanpa Sub Kategori</option>';
          if (found && found.subs && found.subs.length) {
            subHtml += found.subs.map(function (s) {
              return '<option value="' + esc(s) + '">' + esc(s) + '</option>';
            }).join('');
          }
          subEl.innerHTML = subHtml;
          subEl.value = '';
          subEl.disabled = !selName;
        });
      }

      function showQnErr(msg) {
        if (!errEl) return;
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
      function clearQnErr() {
        if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
      }

      body.querySelectorAll('[data-qnprio]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          prio = btn.dataset.qnprio || 'mid';
          body.querySelectorAll('[data-qnprio]').forEach(function (b) {
            b.classList.toggle('active', b === btn);
          });
          if (TG && TG.haptic) TG.haptic('select');
        });
      });

      if (rmBtn && rmBox) {
        rmBtn.addEventListener('click', function () {
          useRemind = !useRemind;
          rmBox.classList.toggle('hidden', !useRemind);
          rmBtn.textContent = useRemind ? '⏰ Pengingat Aktif ✓' : '⏰ Tambah Pengingat';
          if (TG && TG.haptic) TG.haptic('select');
        });
      }

      if (txtEl) {
        if (w.NotesUI && typeof w.NotesUI.bindChecklistInput === 'function') {
          w.NotesUI.bindChecklistInput(txtEl);
        }
        txtEl.addEventListener('input', clearQnErr);
        setTimeout(function () { try { txtEl.focus(); } catch (e) {} }, 120);
      }

      if (openTabBtn) {
        openTabBtn.addEventListener('click', function () {
          w.App.closeSheet();
          closeTxPage();
          if (w.App && w.App.go) w.App.go('workflow');
          if (w.WorkflowUI && typeof w.WorkflowUI.setTab === 'function') {
            w.WorkflowUI.setTab('noted');
          }
          if (TG && TG.haptic) TG.haptic('select');
        });
      }

      if (saveBtn) {
        saveBtn.addEventListener('click', function () {
          var rawVal = txtEl ? txtEl.value : '';
          var text = (w.NotesUI && typeof w.NotesUI.normalizeChecklistText === 'function')
            ? w.NotesUI.normalizeChecklistText(rawVal)
            : rawVal.trim();
          if (!text) {
            showQnErr('Isi catatan wajib ditulis sebelum disimpan.');
            if (TG && TG.haptic) TG.haptic('warning');
            if (txtEl) txtEl.focus();
            return;
          }
          var selCat = catEl ? String(catEl.value || '').trim() : '';
          var selSub = (selCat && subEl) ? String(subEl.value || '').trim() : '';
          var remindAt = (useRemind && rmDate && rmDate.value)
            ? (rmDate.value + 'T' + ((rmTime && rmTime.value) || '09:00'))
            : null;
          S.Notes.add({
            text: text,
            priority: prio,
            category: selCat,
            subcategory: selSub,
            remindAt: remindAt,
            repeat: 'none',
            leadMin: 0
          });
          if (w.NotesUI && typeof w.NotesUI.render === 'function') {
            w.NotesUI.render();
          }
          if (w.Sync && typeof w.Sync.push === 'function') {
            try { w.Sync.push().then(function () {}); } catch (ePush) {}
          }
          w.App.closeSheet();
          if (TG && TG.haptic) TG.haptic('success');
          toast('✓ Catatan disimpan ke Noted');
          if (prio === 'high' && w.NotesUI && typeof w.NotesUI.check === 'function') {
            setTimeout(function () { try { w.NotesUI.check(); } catch (eChk) {} }, 350);
          }
        });
      }
    });
  }

  function isDirect() {
    var g = group ? Groups.of(type, group) : null;
    return !!(g && g.isDirect);
  }
  function needNote() {
    var g = group ? Groups.of(type, group) : null;
    if (!g) return false;
    if (g.isDirect) return true;
    return Groups.subsDetail(g).length === 0;
  }

  function isLockedIncome(tType, gName, sName) {
    if (S.isLockedIncomeSub) return S.isLockedIncomeSub(tType, gName, sName);
    if (tType !== 'in') return false;
    var s = String(sName || '').toLowerCase().trim();
    return s === 'service hp' || s === 'servis hp' || s === 'roncelia' || s === 'ronce' || s === 'riasan' || s === 'rias';
  }

  /* --- KATEGORI: dropdown kelompok + subkategori (ringkas) --- */
  function renderGroupSelect() {
    var list = Groups.for(type);
    if (!list.length) {
      el.selGroup.innerHTML = '<option value="">Belum ada kategori</option>';
      el.selGroup.value = '';
      return;
    }
    var opts = ['<option value="">— Pilih kategori —</option>'];
    list.forEach(function (g) {
      var subs = Groups.subsDetail(g);
      var allLocked = (type === 'in' && !g.isDirect && subs.length > 0 && subs.every(function (s) {
        return isLockedIncome(type, g.group, s.n);
      }));
      var label = esc((g.icon || '•') + ' ' + g.group) + (allLocked ? ' (Otomatis Kalkulator)' : '');
      opts.push('<option value="' + esc(g.group) + '">' + label + '</option>');
    });
    el.selGroup.innerHTML = opts.join('');
    el.selGroup.value = group || '';
  }

  function renderSubSelect() {
    var g = group ? Groups.of(type, group) : null;
    if (!g || g.isDirect || !Groups.subsDetail(g).length) {
      el.subField.classList.add('hidden');
      el.selSub.innerHTML = '';
      return;
    }
    var subs = Groups.subsDetail(g);
    el.subField.classList.remove('hidden');
    var opts = ['<option value="">— Pilih sub —</option>'];
    var hasAvailable = false;
    subs.forEach(function (s) {
      var locked = isLockedIncome(type, group, s.n);
      if (locked) {
        opts.push('<option value="' + esc(s.n) + '" disabled style="color:#888;">🔒 ' +
          esc(s.n) + ' (Otomatis Sistem)</option>');
      } else {
        hasAvailable = true;
        opts.push('<option value="' + esc(s.n) + '">' + esc((s.i || '•') + ' ' + s.n) + '</option>');
      }
    });

    if (!hasAvailable && type === 'in') {
      opts[0] = '<option value="" disabled selected>🔒 Terisi otomatis dari Kalkulator</option>';
    }

    el.selSub.innerHTML = opts.join('');

    if (sub && isLockedIncome(type, group, sub)) {
      sub = null;
    }
    el.selSub.value = sub || '';
  }

  function selectCat(g, s) {
    group = g || null; sub = s || null;
    clearErr();
    renderGroupSelect();
    renderSubSelect();
    TG.haptic('select');
  }

  function setType(t) {
    if (type === t) return;
    type = t; group = null; sub = null;
    $$('#txType .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.t === t); });
    var kp = $('#txKeypad');
    if (kp) {
      kp.classList.toggle('out', type === 'out');
      kp.classList.toggle('in', type === 'in');
    }
    renderGroupSelect();
    renderSubSelect();
    paintAmount();
    clearErr();
    TG.haptic('select');
  }

  function formatTxDate(dateStr) {
    if (!dateStr) return 'Pilih Tanggal';
    var parts = dateStr.split('-');
    if (parts.length === 3) {
      var d = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
      if (!isNaN(d)) {
        return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
      }
    }
    return dateStr;
  }

  function updateTxDateVisual(dateStr) {
    var formatted = formatTxDate(dateStr);
    if (el.dateLabel) el.dateLabel.textContent = formatted;
    var dateBtn = $('#txDateBtn');
    if (dateBtn) dateBtn.title = 'Tanggal: ' + formatted;
  }

  function resetForm() {
    type = 'out';
    group = null; sub = null;
    editingId = null; saving = false;
    idemKey = S.uid();
    amountStr = '';
    currentReceiptImg = null;
    var f = Accounts.first();
    accountId = f ? f.id : null;
    el.txDate.value = S.todayStr();
    delete el.txDate.max;
    updateTxDateVisual(el.txDate.value);
    el.note.value = '';
    el.pageTitle.textContent = 'Tambah Transaksi';
    el.okBtn.disabled = false;
    $$('#txType .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.t === 'out'); });
    var kp = $('#txKeypad');
    if (kp) {
      kp.classList.toggle('out', type === 'out');
      kp.classList.toggle('in', type === 'in');
    }
    renderTxAccounts();
    renderGroupSelect();
    renderSubSelect();
    showNumpad();
    clearErr();
    resetScan();
  }

  function openAdd(seed) {
    resetForm();
    if (seed) {
      type = seed.type || 'out';
      group = seed.group || null;
      sub = seed.sub || null;
      $$('#txType .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.t === type); });
      renderGroupSelect();
      renderSubSelect();
    }
    el.txPage.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    TG.haptic('select');
  }

  function openEdit(id) {
    var t = Tx.get(id);
    if (!t) return;
    if (t.type === 'in' && isLockedIncome(t.type, t.group, t.sub)) {
      toast('Transaksi ini dikelola otomatis dari modul kalkulator');
      TG.haptic('warning');
      return;
    }
    resetForm();
    editingId = id;
    type = t.type;
    group = t.group;
    sub = t.sub;
    amountStr = String(t.amount);
    accountId = Accounts.get(t.account_id) ? t.account_id : accountId;
    el.txDate.value = t.transaction_date;
    delete el.txDate.max;
    updateTxDateVisual(t.transaction_date);
    el.note.value = t.note || '';
    currentReceiptImg = (typeof t.receipt_image === 'string' && t.receipt_image) ? t.receipt_image : null;
    el.pageTitle.textContent = 'Edit Transaksi';
    $$('#txType .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.t === type); });
    renderTxAccounts();
    renderGroupSelect();
    renderSubSelect();
    paintAmount();
    el.txPage.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    TG.haptic('select');
  }

  function closeTxPage() {
    el.txPage.classList.add('hidden');
    document.body.style.overflow = '';
    txPool = [];
    renderTxPool();
    resetForm();
  }

  function focusHistoryDate(dateStr) {
    if (!dateStr) return;
    openDays[dateStr] = true;
    var ym = S.ymOf(dateStr);
    if (ym && ym !== recapYM) {
      recapYM = ym;
      bankYM = ym;
      filter.from = ym + '-01';
      filter.to = ym + '-31';
    }
  }

  function submit() {
    if (saving) return;
    clearErr();
    var txDateVal = (el.txDate && el.txDate.value) ? el.txDate.value : S.todayStr();

    // JIKA ADA TRANSAKSI DI POOL:
    if (txPool && txPool.length > 0) {
      // Cek apakah form aktif saat ini juga memiliki nominal > 0 dan kategori valid
      var curAmt = amountValue();
      if (curAmt > 0 && group) {
        if (!(type === 'in' && isLockedIncome(type, group, sub))) {
          var curForm = {
            type: type, group: group, sub: sub,
            amount: curAmt, date: txDateVal,
            note: (el.note.value || '').trim(),
            account_id: accountId || (Accounts.first() || { id: 'acc-cash' }).id,
            receipt_image: currentReceiptImg || null
          };
          var vCur = S.validateTx(curForm);
          if (vCur.ok) {
            txPool.push(curForm);
          }
        }
      }

      saving = true;
      el.okBtn.disabled = true;

      var count = 0;
      var saveFailed = false;
      var batchId = Date.now();
      var lastDate = null;
      txPool.forEach(function (tItem, i) {
        var rPool = Tx.create({
          type: tItem.type,
          group: tItem.group,
          sub: tItem.sub,
          amount: Number(tItem.amount),
          date: tItem.date || txDateVal,
          note: tItem.note,
          account_id: tItem.account_id,
          receipt_image: tItem.receipt_image || null
        }, 'pool-' + batchId + '-' + i);
        if (!rPool || !rPool.ok || rPool.saved === false) {
          saveFailed = true;
        } else {
          lastDate = tItem.date || txDateVal;
          openDays[lastDate] = true;
          count++;
        }
      });

      if (lastDate) focusHistoryDate(lastDate);
      txPool = [];
      renderTxPool();
      saving = false;
      el.okBtn.disabled = false;
      closeTxPage();
      render();
      if (saveFailed) {
        toast('Sebagian transaksi gagal tersimpan permanen di memori HP!', 3200);
        TG.haptic('warning');
      } else {
        toast(count + ' transaksi dari pool berhasil disimpan!', 2200, 'ok');
        TG.haptic('success');
      }
      if (w.Sync && typeof w.Sync.push === 'function') w.Sync.push();
      return;
    }

    // TRANSAKSI TUNGGAL (SEPERTI BIASA):
    if (type === 'in' && isLockedIncome(type, group, sub)) {
      showErr('Pemasukan jalur "' + (sub || 'ini') + '" dikunci karena otomatis terisi dari sistem.');
      TG.haptic('warning');
      return;
    }
    var finalAmt = amountValue();
    var form = {
      type: type, group: group, sub: sub,
      amount: finalAmt, date: txDateVal,
      note: (el.note.value || '').trim(),
      account_id: accountId || (Accounts.first() || { id: 'acc-cash' }).id,
      receipt_image: currentReceiptImg || null
    };
    var v = S.validateTx(form);
    if (!v.ok) { showErr(v.msg); TG.haptic('warning'); return; }

    saving = true;
    el.okBtn.disabled = true;

    var res;
    if (editingId) {
      res = Tx.update(editingId, {
        type: form.type, group: form.group, sub: form.sub,
        amount: Number(form.amount), date: form.date, note: form.note,
        account_id: form.account_id,
        receipt_image: form.receipt_image
      });
    } else {
      res = Tx.create({
        type: form.type, group: form.group, sub: form.sub,
        amount: Number(form.amount), date: form.date, note: form.note,
        account_id: form.account_id,
        receipt_image: form.receipt_image
      }, idemKey);
    }

    saving = false;
    el.okBtn.disabled = false;

    if (!res || !res.ok) {
      showErr((res && res.msg) || 'Gagal menyimpan transaksi');
      TG.haptic('warning');
      return;
    }
    if (res.saved === false) {
      showErr('Memori penyimpanan perangkat penuh! Hapus cache atau cadangkan data.');
      TG.haptic('warning');
      return;
    }

    focusHistoryDate(form.date);
    var savedMsg = res.duplicate
      ? 'Transaksi sudah tersimpan'
      : (form.type === 'in' ? 'Pemasukan ' : 'Pengeluaran ') + money(form.amount) + ' tersimpan';
    closeTxPage();
    render();
    toast(savedMsg, 2200, 'ok');
    TG.haptic('success');
    // Sinkron otomatis langsung ke Supabase
    if (w.Sync && typeof w.Sync.push === 'function') w.Sync.push();
  }

  /* =========================================================
     SCAN STRUK — foto struk -> isi otomatis
     ========================================================= */
  var scanData = null;   // hasil scan terakhir {amount,date,merchant,category,dataUrl,ocrOk}
  var scanning = false;

  function resetScan() {
    scanData = null;
    if (el.scanStatus) el.scanStatus.classList.add('hidden');
    if (el.scanResult) el.scanResult.classList.add('hidden');
    if (el.btnScan) el.btnScan.disabled = false;
    if (el.scanHint) el.scanHint.textContent = 'Foto struk -> nominal & kategori otomatis';
    if (el.scanFile) el.scanFile.value = '';
  }

  function scanMsg(stage, pct) {
    if (!el.scanStatus) return;
    el.scanStatus.classList.remove('hidden');
    var label = stage === 'mengenali teks'
      ? 'Mengenali teks struk… ' + Math.round((pct || 0) * 100) + '%'
      : 'Menyiapkan foto…';
    el.scanStatusText.textContent = label;
  }

  function doScan(file) {
    if (!file || scanning) return;
    if (!w.Scan) { toast('Modul scan belum siap'); return; }
    scanning = true;
    if (el.btnScan) el.btnScan.disabled = true;
    if (el.scanResult) el.scanResult.classList.add('hidden');
    scanMsg('membaca', 0.05);

    w.Scan.scanReceipt(file, scanMsg)
      .then(function (r) {
        scanning = false;
        if (el.btnScan) el.btnScan.disabled = false;
        scanData = r;
        if (r && (r.thumbDataUrl || r.dataUrl)) {
          currentReceiptImg = r.thumbDataUrl || r.dataUrl;
        }

        var bits = [];
        // Nominal
        if (r.amount) {
          amountStr = String(r.amount);
          paintAmount();
          bits.push('nominal ' + money(r.amount));
        }
        // Tanggal (hanya bila valid & tidak masa depan)
        if (r.date && r.date <= S.todayStr() && /^\d{4}-\d{2}-\d{2}$/.test(r.date)) {
          el.txDate.value = r.date;
          updateTxDateVisual(r.date);
          bits.push('tanggal ' + r.date);
        }
        // Kategori saran
        if (r.category && Groups.of(r.category.type, r.category.group)) {
          if (type !== r.category.type) {
            type = r.category.type;
            $$('#txType .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.t === type); });
            paintAmount();
          }
          group = r.category.group; sub = r.category.sub || null;
          renderGroupSelect(); renderSubSelect();
          bits.push('kategori ' + group + (sub ? ' · ' + sub : ''));
        }
        // Keterangan
        var ket = r.merchant || '';
        if (ket) { el.note.value = ket.slice(0, 200); bits.push('keterangan "' + ket + '"'); }

        if (!r.ocrOk) {
          el.scanHint.textContent = 'Foto tersimpan, teks tidak terbaca. Isi nominal manual.';
          bits.push('teks tidak terbaca');
        } else {
          el.scanHint.textContent = r.amount ? 'Struk terbaca ✓ periksa nominalnya' : 'Struk terbaca, nominal tidak ditemukan';
        }

        // Ringkasan
        if (el.scanResult) {
          el.scanResult.classList.remove('hidden');
          el.scanSummary.textContent = bits.length
            ? 'Terisi otomatis: ' + bits.join(' · ') + '. Periksa lalu tekan ENTER untuk menyimpan.'
            : 'Struk terbaca tetapi nominal/kategori tidak dikenali. Isi manual.';
        }
        TG.haptic('success');
        toast(r.amount ? 'Struk terbaca: ' + money(r.amount) : 'Struk terbaca, lengkapi manual');
      })
      .catch(function (e) {
        scanning = false;
        if (el.btnScan) el.btnScan.disabled = false;
        el.scanHint.textContent = 'Gagal memproses foto';
        toast('Scan gagal: ' + (e && e.message ? e.message : 'tidak diketahui'));
      });
  }

  /* =========================================================
     DETAIL + HAPUS + UNDO
     ========================================================= */
  function safeReceiptSrc(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(s)) return s;
    if (/^https?:\/\//i.test(s)) return s;
    return null;
  }

  function closeReceiptLightbox() {
    var box = $('#txReceiptLightbox');
    if (box) box.classList.add('hidden');
  }

  function openReceiptLightbox(src) {
    var safe = safeReceiptSrc(src);
    if (!safe) return;
    var box = $('#txReceiptLightbox');
    if (!box) {
      box = document.createElement('div');
      box.id = 'txReceiptLightbox';
      box.className = 'tx-receipt-lightbox hidden';
      box.innerHTML =
        '<img class="tx-receipt-lightbox-img" alt="Foto struk transaksi">' +
        '<button type="button" class="tx-receipt-lightbox-close" aria-label="Tutup pratinjau">Tutup</button>';
      box.addEventListener('click', function (ev) {
        if (ev.target === box || ev.target.closest('.tx-receipt-lightbox-close')) {
          closeReceiptLightbox();
        }
      });
      document.body.appendChild(box);
    }
    var img = box.querySelector('.tx-receipt-lightbox-img');
    if (img) img.setAttribute('src', safe);
    box.classList.remove('hidden');
    TG.haptic('select');
  }

  function openDetail(id) {
    var t = Tx.get(id);
    if (!t) return;
    var ini = t.type === 'in';
    var imgSrc = safeReceiptSrc(t.receipt_image);
    var isAuto = (t.type === 'in' && isLockedIncome(t.type, t.group, t.sub)) ||
      (t.idem_key && /^(mascim:|ronce-|rias-)/.test(t.idem_key));
    var sourceName = (t.sub === 'Service HP') ? 'Kalkulator Servis HP'
      : (t.sub === 'Roncelia' || t.sub === 'Ronce') ? 'Kalkulator Ronce'
      : (t.sub === 'Riasan' || t.sub === 'Rias') ? 'Kalkulator Riasan'
      : 'Modul Kalkulator';

    var imgRowHtml = '<div class="r-row r-row-img"><span>Gambar</span>' +
      (imgSrc
        ? '<button type="button" class="tx-receipt-thumb-btn" data-img-preview="' + esc(t.id) + '" aria-label="Lihat foto struk">' +
            '<img class="tx-receipt-thumb" src="' + esc(imgSrc) + '" alt="Foto struk">' +
          '</button>'
        : '<span class="tx-receipt-empty">Tidak ada gambar</span>') +
      '</div>';

    el.dBody.innerHTML =
      '<div style="text-align:center;padding:6px 0 14px">' +
        '<div style="font-size:40px">' + esc(iconOfTx(t)) + '</div>' +
        '<div class="' + (ini ? 'amt-in' : 'amt-out') + '" style="font-size:26px;font-weight:700;margin-top:6px">' +
        signedMoney(t) + '</div>' +
        '<div class="muted" style="font-size:13px;margin-top:2px">' +
        esc(labelOf(t)) + (t.sub ? ' · ' + esc(t.group) : '') + '</div>' +
      '</div>' +
      (isAuto
        ? '<div style="margin:0 0 12px;padding:8px 12px;background:rgba(217,119,6,0.12);border:1px solid rgba(217,119,6,0.3);border-radius:10px;font-size:12px;color:var(--text);text-align:left;">' +
            '<div style="font-weight:700;color:#f59e0b;margin-bottom:2px;">🔒 Transaksi Otomatis Sistem</div>' +
            '<span class="muted" style="font-size:11px;">Tercatat otomatis dari ' + esc(sourceName) + '. Tidak dapat diubah manual.</span>' +
          '</div>'
        : '') +
      '<div class="result card" style="box-shadow:none;background:var(--bg)">' +
        '<div class="r-row"><span>Jenis</span><b>' + (ini ? '+ Pemasukan' : '− Pengeluaran') + '</b></div>' +
        '<div class="r-row"><span>Kategori</span><b>' + esc(t.group) + '</b></div>' +
        (t.sub ? '<div class="r-row"><span>Subkategori</span><b>' + esc(t.sub) + '</b></div>' : '') +
        '<div class="r-row"><span>Tanggal</span><b>' + esc(S.dayLabel(t.transaction_date)) + '</b></div>' +
        (t.note ? '<div class="r-row"><span>Catatan</span><b>' + esc(t.note) + '</b></div>' : '') +
        imgRowHtml +
      '</div>' +
      '<div class="row-2">' +
        (isAuto
          ? '<button class="btn disabled" style="opacity:0.55;cursor:not-allowed;" title="Dikelola otomatis dari kalkulator">🔒 Otomatis Sistem</button>'
          : '<button class="btn" data-edit="' + esc(t.id) + '">Edit</button>') +
        '<button class="btn danger ghost" data-del="' + esc(t.id) + '">Hapus</button>' +
      '</div>';
    el.dSheet.classList.remove('hidden');
    TG.haptic('select');
  }
  function closeDetail() {
    closeReceiptLightbox();
    el.dSheet.classList.add('hidden');
  }

  function askDelete(id) {
    var t = Tx.get(id);
    if (!t) return;
    var isAuto = (t.type === 'in' && isLockedIncome(t.type, t.group, t.sub)) ||
      (t.idem_key && /^(mascim:|ronce-|rias-)/.test(t.idem_key));
    var confirmMsg = isAuto
      ? 'Transaksi ini tercatat otomatis dari modul kalkulator. Hapus dari cashflow Alima?'
      : 'Hapus transaksi ' + labelOf(t) + ' ' + money(t.amount) + '?';
    TG.confirm(confirmMsg, function (ok) {
      if (!ok) return;
      Tx.remove(id);
      closeDetail();
      render();
      TG.haptic('success');
      showUndo(id);
      if (w.Sync && typeof w.Sync.push === 'function') w.Sync.push();
    });
  }

  function showUndo(id) {
    undoId = id;
    el.undoBar.classList.remove('hidden');
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndo, 8000);
  }
  function hideUndo() {
    clearTimeout(undoTimer);
    el.undoBar.classList.add('hidden');
    undoId = null;
  }
  function doUndo() {
    if (!undoId) return;
    var restored = Tx.restore(undoId);
    if (restored && restored.tx && restored.tx.transaction_date) {
      focusHistoryDate(restored.tx.transaction_date);
    }
    hideUndo();
    render();
    TG.haptic('success');
    toast('Transaksi dipulihkan', 2200, 'ok');
    if (w.Sync && typeof w.Sync.push === 'function') w.Sync.push();
  }

  /* =========================================================
     EKSPOR CSV
     ========================================================= */
  function exportCSV() {
    var csv = Tx.toCSV(filter);
    var blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'cashflow-' + S.todayStr() + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    TG.haptic('success');
    toast('CSV diunduh');
  }

  /* Impor CSV dari format Ekspor CSV sebelumnya. */
  function importCSV() {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'text/csv';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.onchange = function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) { if (input.parentNode) input.parentNode.removeChild(input); return; }
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var rows = String(reader.result || '').trim().split(/\r?\n/);
          var parsed = [];
          rows.forEach(function (line) {
            if (!line.trim()) return;
            var f = [], cur = '', inq = false;
            for (var i = 0; i < line.length; i++) {
              var ch = line.charAt(i);
              if (ch === '"') { inq = !inq; }
              else if (ch === ';' && !inq) { f.push(cur); cur = ''; }
              else { cur += ch; }
            }
            f.push(cur);
            for (var k = 0; k < f.length; k++) f[k] = f[k].trim();
            if (/tanggal/i.test(f[0] || '')) return; // header
            parsed.push(f);
          });
          var added = 0;
          parsed.forEach(function (r) {
            var tgl = (r[0] || '').trim();
            var jenis = (r[1] || '').trim().toLowerCase();
            var group = (r[2] || '').trim() || 'Lainnya';
            var sub = (r[3] || '').trim();
            var amount = Math.abs(parseInt(String(r[4] || '').replace(/[^0-9]/g, ''), 10) || 0);
            var akun = (r[5] || '').trim();
            var note = (r[6] || '').trim();
            if (!(amount > 0)) return;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) tgl = S.todayStr();
            var accId = null;
            (S.Accounts.all() || []).forEach(function (a) {
              if (!accId && a && a.name === akun) accId = a.id;
            });
            if (!accId && S.Accounts.all && S.Accounts.all().length) accId = S.Accounts.all()[0].id;
            if (!accId) accId = 'acc-cash';
            S.Tx.create({
              account_id: accId,
              type: (/pemasuk|income|^in$/.test(jenis)) ? 'in' : 'out',
              group: group,
              sub: sub || null,
              amount: amount,
              date: tgl,
              note: note
            }, 'csv-import-' + Date.now() + '-' + added);
            added++;
          });
          render();
          TG.haptic('success');
          App.toast('Impor CSV: ' + added + ' transaksi masuk');
        } catch (err) {
          App.toast('Gagal impor CSV: ' + ((err && err.message) ? err.message : err));
        }
      };
      reader.readAsText(file, 'UTF-8');
    };
    input.onchange = input.onchange;
    input.click();
    setTimeout(function () { if (input.parentNode) input.parentNode.removeChild(input); }, 5000);
  }

  /* =========================================================
     INIT
     ========================================================= */
  var _inited = false;
  function init() {
    if (_inited) return;
    _inited = true;

    el.hBalance = $('#hBalance'); el.hIn = $('#hIn'); el.hOut = $('#hOut');
    el.hAccounts = $('#hAccounts'); el.hQuick = $('#hQuick'); el.hRecent = $('#hRecent');
    el.fQ = $('#fQ'); el.fType = $('#fType'); el.fGroup = $('#fGroup');
    el.fFrom = $('#fFrom'); el.fTo = $('#fTo'); el.hList = $('#hList');
    el.rLabel = $('#rLabel'); el.rCount = $('#rCount');
    el.rIn = $('#rIn'); el.rOut = $('#rOut'); el.rNet = $('#rNet');
    el.rCats = $('#rCats'); el.rDonut = $('#rDonut');

    el.txPage = $('#txPage');
    el.disp = $('#txAmountDisplay'); el.hint = $('#txAmountHint');
    el.txAccounts = $('#txAccounts');
    el.selGroup = $('#txGroup'); el.selSub = $('#txSub'); el.subField = $('#txSubField');
    el.txDate = $('#txDate'); el.dateLabel = $('#txDateLabel');
    el.note = $('#txNote');
    el.err = $('#txErr'); el.pageTitle = $('#txPageTitle'); el.okBtn = $('#txKeypad [data-k=ok]');
    el.btnScan = $('#btnScan'); el.scanFile = $('#scanFile');
    el.scanStatus = $('#scanStatus'); el.scanStatusText = $('#scanStatusText');
    el.scanResult = $('#scanResult'); el.scanSummary = $('#scanSummary');
    el.scanClose = $('#scanClose'); el.scanHint = $('#scanHint');

    el.dSheet = $('#txDetail'); el.dBody = $('#txDetailBody');
    el.undoBar = $('#undoBar'); el.undoBtn = $('#undoBtn');

    /* --- FAB --- */
    $$('[data-fab]').forEach(function (b) {
      b.addEventListener('click', function () { openAdd(); });
    });


    /* --- Akun di Beranda --- */
    if (el.hAccounts) {
      el.hAccounts.addEventListener('click', function (e) {
        if (e.target.closest('[data-accadd]')) { if (w.App && w.App.openAccountSheet) w.App.openAccountSheet(); return; }
        if (e.target.closest('[data-nbank]')) {
          if (w.App && w.App.go) w.App.go('bank');
          else openBankSheet();
          return;
        }
        var b = e.target.closest('[data-acc]');
        if (b) {
          var aId = b.dataset.acc;
          var acc = Accounts.get(aId);
          var isTunai = (aId === 'acc-cash') ||
            (acc && (acc.type === 'cash' || (acc.name && acc.name.toLowerCase().indexOf('tunai') !== -1)));
          if (isTunai) {
            if (w.App && w.App.go) w.App.go('recap');
            return;
          }
          openAdd({ }); accountId = aId; renderTxAccounts();
        }
      });
    }

    /* --- Quick pick (jika elemen tersedia di halaman) --- */
    if (el.hQuick) {
      el.hQuick.addEventListener('click', function (e) {
        var b = e.target.closest('[data-qt]');
        if (!b) return;
        openAdd({ type: b.dataset.qt, group: b.dataset.qg, sub: b.dataset.qs || null });
      });
    }

    /* --- Jenis --- */
    $('#txType').addEventListener('click', function (e) {
      var b = e.target.closest('.seg-btn');
      if (b) setType(b.dataset.t);
    });

    /* --- Kategori: dropdown kelompok + subkategori --- */
    el.selGroup.addEventListener('change', function () {
      selectCat(this.value || null, null);
    });
    el.selSub.addEventListener('change', function () {
      selectCat(group, this.value || null);
    });

    /* --- Scan struk --- */
    el.btnScan.addEventListener('click', function () { el.scanFile.click(); });
    el.scanFile.addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (f) doScan(f);
    });
    if (el.scanClose) {
      el.scanClose.addEventListener('click', function () {
        if (el.scanResult) el.scanResult.classList.add('hidden');
        el.scanHint.textContent = 'Foto struk -> nominal & kategori otomatis';
      });
    }

    /* --- Tombol Shortcut Kalkulator & Bantu Absen di halaman input --- */
    el.txAccounts.addEventListener('click', function (e) {
      var act = e.target.closest('[data-txaction]');
      if (act && act.dataset.txaction === 'riasan-client') {
        closeTxPage();
        var dateStr = act.dataset.date || '';
        if (w.App && w.App.go) {
          w.App.go('riasan');
          // Tunggu sebentar agar riasan termuat, lalu buka modal klien dengan tanggal
          setTimeout(function () {
            if (w.RiasApp && w.RiasApp.openClientModalWithDate) {
              w.RiasApp.openClientModalWithDate(dateStr);
            }
          }, 300);
        }
        TG.haptic('select');
        return;
      }
      if (act && act.dataset.txaction === 'bantu-servis') {
        closeTxPage();
        if (w.App && w.App.go) {
          w.App.go('mascim');
        }
        if (w.MascimUI && w.MascimUI.open) {
          w.MascimUI.open('form');
        }
        TG.haptic('select');
        return;
      }
      if (act && act.dataset.txaction === 'bantu-absen') {
        closeTxPage();
        var absDate = act.dataset.date || '';
        if (w.App && w.App.go) {
          w.App.go('workflow');
        }
        if (w.WorkflowUI && w.WorkflowUI.openAttendancePopup) {
          w.WorkflowUI.openAttendancePopup(absDate, { manual: true });
        }
        TG.haptic('select');
        return;
      }
      if (act && act.dataset.txaction === 'quick-noted') {
        openQuickNoteSheet();
        TG.haptic('select');
        return;
      }
      var b = e.target.closest('[data-kalkmode]');
      if (!b) return;
      var mode = b.dataset.kalkmode;
      closeTxPage();
      if (w.App && w.App.go) {
        w.App.go('ronce');
        if (w.Ronce && w.Ronce.setMainTab) {
          w.Ronce.setMainTab(mode);
        }
      }
      TG.haptic('select');
    });

    /* --- Auto-switch Keyboard OS <-> Numpad saat isi Keterangan vs Nominal --- */
    var amountWrap = $('#txAmountWrap');
    if (amountWrap) {
      amountWrap.addEventListener('pointerdown', function (e) {
        if (el.note && document.activeElement === el.note) {
          e.preventDefault();
        }
        showNumpad();
      });
      amountWrap.addEventListener('click', function () {
        showNumpad();
        TG.haptic('select');
      });
      amountWrap.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          showNumpad();
        }
      });
    }
    if (el.note) {
      el.note.addEventListener('pointerdown', function () {
        hideNumpad();
      });
      el.note.addEventListener('focus', function () {
        hideNumpad();
      });
      el.note.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          showNumpad();
        }
      });
      el.note.addEventListener('blur', function () {
        setTimeout(function () {
          if (el.txPage && !el.txPage.classList.contains('hidden') && document.activeElement !== el.note) {
            showNumpad();
          }
        }, 160);
      });
    }

    /* --- Tanggal --- */
    var dateBtn = $('#txDateBtn');
    if (dateBtn) {
      dateBtn.addEventListener('click', function () {
        if (typeof el.txDate.showPicker === 'function') {
          try { el.txDate.showPicker(); return; } catch (e) {}
        }
        el.txDate.focus();
        el.txDate.click();
      });
    }
    el.txDate.addEventListener('change', function () {
      if (this.value) updateTxDateVisual(this.value);
      clearErr();
    });
    el.txDate.addEventListener('input', function () {
      if (this.value) updateTxDateVisual(this.value);
      clearErr();
    });

    /* --- Keypad --- */
    $('#txKeypad').addEventListener('click', function (e) {
      var b = e.target.closest('[data-k]');
      if (b) press(b.dataset.k);
    });

    /* --- Pool Sementara Tambah Transaksi --- */
    var btnAddPool = $('#btnTxAddPool');
    if (btnAddPool) {
      btnAddPool.addEventListener('click', addTxToPool);
    }
    var btnClearPool = $('#btnTxClearPool');
    if (btnClearPool) {
      btnClearPool.addEventListener('click', clearTxPool);
    }
    var poolListEl = $('#txPoolList');
    if (poolListEl) {
      poolListEl.addEventListener('click', function (e) {
        var b = e.target.closest('[data-pool-del]');
        if (b) {
          var idx = parseInt(b.dataset.poolDel, 10);
          removeTxFromPool(idx);
        }
      });
    }

    /* --- Tutup --- */
    $('#txClose').addEventListener('click', closeTxPage);

    /* --- Detail --- */
    el.dSheet.addEventListener('click', function (e) {
      if (e.target.closest('[data-dclose]')) { closeDetail(); return; }
      var pv = e.target.closest('[data-img-preview]');
      if (pv) {
        var txItem = Tx.get(pv.dataset.imgPreview);
        if (txItem && txItem.receipt_image) openReceiptLightbox(txItem.receipt_image);
        return;
      }
      var ed = e.target.closest('[data-edit]');
      if (ed) { closeDetail(); openEdit(ed.dataset.edit); return; }
      var dl = e.target.closest('[data-del]');
      if (dl) askDelete(dl.dataset.del);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var lb = $('#txReceiptLightbox');
        if (lb && !lb.classList.contains('hidden')) closeReceiptLightbox();
      }
    });
    el.undoBtn.addEventListener('click', doUndo);

    /* --- Buka detail dari daftar & Accordion toggle --- */
    function bindOpen(c) {
      if (!c) return;
      c.addEventListener('click', function (e) {
        var dayToggle = e.target.closest('[data-day-toggle]');
        if (dayToggle) {
          var d = dayToggle.dataset.dayToggle;
          var group = dayToggle.closest('.day-group');
          if (group) {
            var itemsEl = group.querySelector('.day-items');
            var nowOpen = !group.classList.contains('open');
            openDays[d] = nowOpen;
            group.classList.toggle('open', nowOpen);
            if (itemsEl) {
              itemsEl.style.display = nowOpen ? 'block' : 'none';
            }
            TG.haptic('selection');
          }
          return;
        }
        var b = e.target.closest('[data-open]');
        if (b) openDetail(b.dataset.open);
      });
    }
    if (el.hRecent) bindOpen(el.hRecent);
    if (el.hList) bindOpen(el.hList);
    if (el.rCats) {
      el.rCats.addEventListener('click', function (e) {
        var b = e.target.closest('[data-open]');
        if (b) {
          openDetail(b.dataset.open);
          return;
        }
        var flowToggle = e.target.closest('[data-flow-toggle]');
        if (flowToggle) {
          var fType = flowToggle.dataset.flowToggle;
          openFlowAcc[fType] = !openFlowAcc[fType];
          var s = Tx.summary({ from: recapYM + '-01', to: recapYM + '-31' });
          renderKomposisi(s);
          if (TG && typeof TG.haptic === 'function') TG.haptic('selection');
          return;
        }
        var subToggle = e.target.closest('[data-sub-toggle]');
        if (subToggle) {
          var sk = subToggle.dataset.subToggle;
          openCats[sk] = !openCats[sk];
          var sSub = Tx.summary({ from: recapYM + '-01', to: recapYM + '-31' });
          renderKomposisi(sSub);
          if (TG && typeof TG.haptic === 'function') TG.haptic('selection');
          return;
        }
        var catGroupToggle = e.target.closest('[data-cat-group-toggle]');
        if (catGroupToggle) {
          var gk = catGroupToggle.dataset.catGroupToggle;
          openCatGroups[gk] = !openCatGroups[gk];
          var sGrp = Tx.summary({ from: recapYM + '-01', to: recapYM + '-31' });
          renderKomposisi(sGrp);
          if (TG && typeof TG.haptic === 'function') TG.haptic('selection');
        }
      });
    }

    /* --- Filter riwayat (jika elemen filter ada) --- */
    if (el.fQ) {
      var deb = null;
      el.fQ.addEventListener('input', function () {
        clearTimeout(deb);
        var v = this.value;
        deb = setTimeout(function () { filter.q = v.trim(); renderHistory(); }, 180);
      });
    }
    if (el.fType) el.fType.addEventListener('change', function () { filter.type = this.value; renderHistory(); });
    if (el.fGroup) el.fGroup.addEventListener('change', function () { filter.group = this.value; renderHistory(); });
    if (el.fFrom) el.fFrom.addEventListener('change', function () { filter.from = this.value; renderHistory(); });
    if (el.fTo) el.fTo.addEventListener('change', function () { filter.to = this.value; renderHistory(); });
    var clearBtn = $('#fClear');
    if (clearBtn) clearBtn.addEventListener('click', function () {
      if (el.fQ) el.fQ.value = '';
      if (el.fType) el.fType.value = 'all';
      if (el.fGroup) el.fGroup.value = '';
      if (el.fFrom) el.fFrom.value = '';
      if (el.fTo) el.fTo.value = '';
      filter.q = ''; filter.type = 'all'; filter.group = '';
      filter.from = recapYM + '-01'; filter.to = recapYM + '-31';
      renderHistory();
    });
    var expBtn = $('#btnExportCsv');
    if (expBtn) expBtn.addEventListener('click', exportCSV);

    /* --- Rekap Month Switcher & History Sync --- */
    var rPrevBtn = $('#rPrev');
    if (rPrevBtn) rPrevBtn.addEventListener('click', function () {
      recapYM = S.shiftMonth(recapYM, -1);
      bankYM = recapYM;
      filter.from = recapYM + '-01'; filter.to = recapYM + '-31';
      _dirty.home = false; _dirty.history = false; _dirty.bank = true;
      renderRecap(); renderHistory(); TG.haptic('select');
    });
    var rNextBtn = $('#rNext');
    if (rNextBtn) rNextBtn.addEventListener('click', function () {
      recapYM = S.shiftMonth(recapYM, 1);
      bankYM = recapYM;
      filter.from = recapYM + '-01'; filter.to = recapYM + '-31';
      _dirty.home = false; _dirty.history = false; _dirty.bank = true;
      renderRecap(); renderHistory(); TG.haptic('select');
    });

    /* --- Dana Bank Month Switcher --- */
    var vbPrevBtn = $('#vbPrev');
    if (vbPrevBtn) vbPrevBtn.addEventListener('click', function () {
      bankYM = S.shiftMonth(bankYM || recapYM, -1);
      recapYM = bankYM;
      filter.from = recapYM + '-01'; filter.to = recapYM + '-31';
      _dirty.home = true; _dirty.history = true; _dirty.bank = false;
      renderBankView(); TG.haptic('select');
    });
    var vbNextBtn = $('#vbNext');
    if (vbNextBtn) vbNextBtn.addEventListener('click', function () {
      bankYM = S.shiftMonth(bankYM || recapYM, 1);
      recapYM = bankYM;
      filter.from = recapYM + '-01'; filter.to = recapYM + '-31';
      _dirty.home = true; _dirty.history = true; _dirty.bank = false;
      renderBankView(); TG.haptic('select');
    });

    /* --- Aksi di Tab Kas (kartu sebagai tombol trigger) --- */
    var cardDarurat = $('#vbCardDarurat');
    if (cardDarurat) cardDarurat.addEventListener('click', sheetOutBon);
    var cardSDH = $('#vbCardSDH');
    if (cardSDH) cardSDH.addEventListener('click', sheetOutSDH);
    var btnInit = $('#vbBtnInitial');
    if (btnInit) btnInit.addEventListener('click', function () {
      if (!w.NavaBank) return;
      sheetInitial(w.NavaBank.get().initial);
    });
    var btnResetBank = $('#vbBtnResetBank');
    if (btnResetBank) {
      btnResetBank.addEventListener('click', function () {
        if (!w.NavaBank) return;
        var confirmFn = function () {
          w.NavaBank.reset();
          if (w.App && w.App.toast) w.App.toast('Dana Bank berhasil di-reset');
          render();
        };
        var msg = 'Apakah Anda yakin ingin mereset seluruh Dana Bank? Semua saldo awal dan riwayat mutasi Kas Darurat & Kas Sedekah akan dikosongkan.';
        if (TG && typeof TG.confirm === 'function') {
          TG.confirm(msg, function (ok) { if (ok) confirmFn(); });
        } else if (confirm(msg)) {
          confirmFn();
        }
      });
    }
    document.addEventListener('click', function (e) {
      var bankToggle = e.target.closest('[data-day-bank-toggle]');
      if (bankToggle) {
        var bd = bankToggle.dataset.dayBankToggle;
        var group = bankToggle.closest('.day-group');
        if (group) {
          var itemsEl = group.querySelector('.day-items');
          var nowOpen = !group.classList.contains('open');
          openBankDays[bd] = nowOpen;
          group.classList.toggle('open', nowOpen);
          if (itemsEl) {
            itemsEl.style.display = nowOpen ? 'block' : 'none';
          }
          if (TG && typeof TG.haptic === 'function') TG.haptic('selection');
        }
        return;
      }

      var delBtn = e.target.closest('[data-vb-del]');
      if (delBtn) {
        if (!w.NavaBank) return;
        var id = delBtn.dataset.vbDel;
        var doDel = function () {
          w.NavaBank.remove(id);
          if (w.App && w.App.toast) w.App.toast('Mutasi berhasil dihapus');
          render();
        };
        var delMsg = 'Hapus mutasi Dana Bank ini?';
        if (TG && typeof TG.confirm === 'function') {
          TG.confirm(delMsg, function (ok) { if (ok) doDel(); });
        } else if (confirm(delMsg)) {
          doDel();
        }
        return;
      }
    });

    resetForm();
    render(true);
  }

  w.TxUI = {
    init: init, render: render, renderIfDirty: renderIfDirty, money: money,
    exportCSV: exportCSV, importCSV: importCSV,
    openAdd: openAdd, openEdit: openEdit, openDetail: openDetail,
    closeTxPage: closeTxPage, closeDetail: closeDetail,
    press: press, paintAmount: paintAmount,
    selectCat: selectCat, renderGroupSelect: renderGroupSelect, renderSubSelect: renderSubSelect,
    doScan: doScan, resetScan: resetScan
  };
})(window);
