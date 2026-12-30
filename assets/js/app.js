/* =========================================================
   app.js — Inisialisasi, router, pengaturan, backup
   Project Nava v3 — Cashflow Mini App (gaya Money Lover)
   ========================================================= */
(function (w) {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return [].slice.call(document.querySelectorAll(s)); };
  var S = w.Store, TG = w.TG;

  var TITLES = {
    home:    ['Cashflow Alima', 'Ringkasan & riwayat transaksi'],
    bank:    ['Dana Bank', 'Kas Darurat (5%) & Kas Sedekah (5%)'],
    kas:     ['Dana Bank', 'Kas Darurat (5%) & Kas Sedekah (5%)'],
    history: ['Riwayat', 'Semua transaksi tersimpan'],
    recap:   ['Cashflow Alima', 'Ringkasan & riwayat transaksi'],
    more:    ['Lainnya', 'Alat, kategori, akun & data'],
    workflow:['Workflow', 'Absensi, Payroll Gaji & Catatan Prioritas'],
    notes:   ['Workflow', 'Absensi, Payroll Gaji & Catatan Prioritas'],
    ronce:   ['Kalkulator', 'Ronce, Servis HP & Riasan'],
    fbpp:    ['AutoPostFB', 'Jadwal posting grup Facebook'],
    target:  ['Target Financial', 'Sistem Target Tertutup (Closed-Loop)'],
    pantau:  ['Daftar Pantau Bayar', 'Omzet sewa, jatuh tempo & chat teknisi'],
    mascim:  ['Mas cim', 'Service HP']
  };

  var App = {
    view: 'home',

    // Dipakai juga oleh auto-export Mas Cim dan tombol Bagikan.
    exportJSON: exportJSON,
    bagikanKeTelegram: bagikanKeTelegram,

    toast: function (msg, ms, kind) {
      var t = $('#toast');
      /* Pengaman: halaman standalone (mis. service.html) bisa saja belum
         punya elemen #toast. Dulu ini melempar error sehingga konfirmasi
         simpan tidak pernah muncul dan pengguna tidak tahu hasilnya. */
      if (!t) { try { console.log('[toast]', msg); } catch (e) {} return; }
      t.textContent = msg;
      t.classList.remove('hidden');
      /* kind 'ok' = toast sukses (hijau) supaya konfirmasi simpan jelas. */
      t.classList.toggle('ok', kind === 'ok');
      clearTimeout(App._tt);
      App._tt = setTimeout(function () { t.classList.add('hidden'); t.classList.remove('ok'); }, ms || 2200);
    },

    // Bunyi peringatan sederhana (Web Audio, tanpa file)
    alertSound: function () {
      try {
        var AC = w.AudioContext || w.webkitAudioContext;
        if (!AC) return;
        var ctx = App._ac || (App._ac = new AC());
        if (ctx.state === 'suspended') ctx.resume();
        [0, 0.22, 0.44].forEach(function (t, i) {
          var o = ctx.createOscillator(), g = ctx.createGain();
          o.type = 'sine';
          o.frequency.value = i === 2 ? 880 : 660;
          g.gain.setValueTime(0, ctx.currentTime + t);
          g.gain.linearRampToValueAtTime(0.18, ctx.currentTime + t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
          o.connect(g); g.connect(ctx.destination);
          o.start(ctx.currentTime + t);
          o.stop(ctx.currentTime + t + 0.22);
        });
      } catch (e) {}
    },

    go: function (v) {
      /* Gerbang pemilik belum terbuka: jangan render data apa pun.
         View tujuan diingat dan diterapkan sesudah gerbang terbuka. */
      if (w.Gate && w.Gate.mode() === 'pemilik' && !w.Gate.isReady()) {
        App._pendingView = v;
        return;
      }
      /* Mode mitra (buka link akses ?m=ID): mitra TERKUNCI di Kalkulator
         Garapan. Semua upaya pindah view diabaikan — termasuk App.go('home')
         di akhir init dan tombol back — supaya mitra tidak bisa nyasar
         kembali ke menu Project Nava. */
      if (w.document.body.classList.contains('mitra-mode') && v !== 'ronce') return;
      if (v === 'recap') v = 'home';
      if (v === 'kas') v = 'bank';
      var isWorkflow = (v === 'workflow' || v === 'notes');
      App.view = v;
      $$('.tab').forEach(function (b) { b.classList.toggle('active', b.dataset.view === v); });
      $$('.view').forEach(function (s) {
        var match = s.id === 'view-' + v;
        if (isWorkflow && (s.id === 'view-workflow' || s.id === 'view-notes')) match = true;
        s.classList.toggle('active', match);
      });
      var t = TITLES[v] || ['', ''];
      $('#pageTitle').textContent = t[0];
      $('#pageSub').textContent = t[1];
      w.scrollTo(0, 0);
      TG.haptic('select');
      /* Nav bawah (Beranda/Riwayat/+/Rekap/Lainnya) disembunyikan saat alat
         penuh layar dibuka — Kalkulator & Workflow — supaya kontennya tampak
         full screen dan tidak ada tombol pengganggu. Pakai tombol kembali
         (back) Telegram untuk berpindah. */
      var navbawah = $('.tabbar');
      if (navbawah) navbawah.style.display = (v === 'ronce' || isWorkflow || v === 'fbpp' || v === 'target' || v === 'pantau') ? 'none' : '';
      if (w.document.body) {
        w.document.body.classList.toggle('wf-standalone-mode', isWorkflow);
        w.document.body.classList.toggle('tf-standalone-mode', v === 'target');
      }
      if (v === 'workflow') {
        if (w.WorkflowUI && w.WorkflowUI.setTab) w.WorkflowUI.setTab('absensi');
        if (w.WorkflowUI && w.WorkflowUI.render) w.WorkflowUI.render();
        if (w.Sync && typeof w.Sync.pullWorkflow === 'function') {
          try { w.Sync.pullWorkflow(true); } catch (eWfPullGo) {}
        }
      } else if (v === 'notes') {
        if (w.WorkflowUI && w.WorkflowUI.setTab) w.WorkflowUI.setTab('noted');
        if (w.NotesUI && w.NotesUI.render) w.NotesUI.render();
      }
      if (v === 'target' && w.TargetUI && w.TargetUI.onShow) {
        w.TargetUI.onShow();
      }
      if (v === 'more') {
        refreshMore();
        if (App.renderAutoBackup) App.renderAutoBackup();
        if (w.AppLock && typeof w.AppLock.renderSettings === 'function') w.AppLock.renderSettings();
        if (w.DaftarPantauUI && typeof w.DaftarPantauUI.refreshBadge === 'function') w.DaftarPantauUI.refreshBadge();
      }
      if (v === 'fbpp' && w.FbPosterUI && w.FbPosterUI.onShow) w.FbPosterUI.onShow();
      if (v === 'pantau' && w.DaftarPantauUI && w.DaftarPantauUI.onShow) w.DaftarPantauUI.onShow();
      if (v === 'ronce') {
        var tb = $('.topbar');
        if (tb) document.documentElement.style.setProperty('--topbar-h', tb.offsetHeight + 'px');
        if (w.Ronce && w.Ronce.onShow) w.Ronce.onShow();
      }
      if (v === 'mascim') {
        if (w.MascimUI && w.MascimUI.open) w.MascimUI.open('home');
      } else {
        if (w.MascimUI && w.MascimUI.isOpen && w.MascimUI.isOpen()) {
          w.MascimUI.close();
        }
      }
      if (w.TxUI && typeof w.TxUI.renderIfDirty === 'function') {
        w.TxUI.renderIfDirty(v);
      }
    },

    home: function () { App.go('home'); }
  };
  w.App = App;

  /* ---------------- Sheet ---------------- */

  // Sheet modal used across modules. The third argument is an optional
  // onOpen(body) callback so a module can wire its own buttons and inputs
  // after the markup is in the DOM. Mas Cim relies on this for status,
  // sparepart, and payment sheets.
  // PENTING: onOpen harus menerima elemen yang BARU setiap kali sheet dibuka.
  // openSheet() hanya mengisi ulang #sheetBody lewat innerHTML, sehingga
  // listener yang menempel di #sheetBody itu sendiri tidak ikut hilang.
  // Akibatnya setiap pembukaan sheet menambah satu listener baru, dan satu klik
  // memicu semuanya sekaligus: handler paling lama menutup sheet lalu
  // menggeser order yang SUDAH tidak lagi ditampilkan. Itu sebabnya tombol
  // "Ubah Status" tampak tidak berfungsi.
  // Solusinya: buat wrapper baru setiap sheet dibuka, listener menempel ke
  // wrapper itu, dan ikut hilang bersama isinya saat sheet ditutup.
  App.sheet = function (title, html, onOpen) {
    openSheet(title, html);
    if (typeof onOpen === 'function') {
      try { onOpen(freshSheetBody()); }
      catch (e) { console.error('sheet onOpen gagal:', e); App.toast('Terjadi kesalahan di form'); }
    }
  };
  App.closeSheet = function () { closeSheet(); };
  App.isSheetOpen = function () { return !$('#sheet').classList.contains('hidden'); };

  function openSheet(title, html) {
    $('#sheetTitle').textContent = title;
    $('#sheetBody').innerHTML = html;
    $('#sheet').classList.remove('hidden');
  }
  // Membungkus isi sheet di dalam elemen baru supaya listener yang dipasang
  // pemanggil (onOpen) tidak menumpuk dari pembukaan ke pembukaan berikutnya.
  function freshSheetBody() {
    var host = $('#sheetBody');
    var wrap = w.document.createElement('div');
    wrap.className = 'sheet-scope';
    while (host.firstChild) wrap.appendChild(host.firstChild);
    host.appendChild(wrap);
    return wrap;
  }
  function closeSheet() { $('#sheet').classList.add('hidden'); }

  /* Sheet input sederhana untuk ubah nama kategori. */
  function promptSheet(title, label, value, onOk) {
    openSheet(title,
      '<div class="fld"><label for="promptIn">' + esc(label) + '</label>' +
      '<input type="text" id="promptIn" maxlength="40" value="' + esc(value || '') + '"></div>' +
      '<div class="row-2" style="margin-top:12px">' +
      '<button class="btn ghost" data-close>Batal</button>' +
      '<button class="btn" id="promptOk">Simpan</button></div>');
    var input = $('#promptIn');
    setTimeout(function () { input.focus(); input.select(); }, 120);
    function done() {
      var v = input.value.trim();
      closeSheet();
      if (v) onOk(v);
    }
    $('#promptOk').addEventListener('click', done);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') done();
    });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- Menu ringkasan ---------------- */
  function buildMenu() {
    var s = S.state;
    var today = S.todayStr();
    var dsum = S.Tx.summary({ from: today, to: today });
    openSheet('Menu', [
      '<div class="item"><div class="item-body">' +
      '<div class="item-title">' + esc(TG.userName()) + '</div>' +
      '<div class="item-sub"><span class="tag">' + (TG.isTelegram ? 'Telegram' : 'Browser') + '</span>' +
      (TG.isTelegram && TG.user && TG.user.username ? '<span>@' + esc(TG.user.username) + '</span>' : '') +
      '</div></div></div>',
      '<div class="list-head"><strong>Hari ini</strong></div>',
      '<div class="item"><div class="tx-icon in">↓</div><div class="item-body"><div class="item-title">Pemasukan</div></div>' +
      '<div class="item-amt amt-in">+' + w.TxUI.money(dsum.in) + '</div></div>',
      '<div class="item"><div class="tx-icon out">↑</div><div class="item-body"><div class="item-title">Pengeluaran</div></div>' +
      '<div class="item-amt amt-out">−' + w.TxUI.money(dsum.out) + '</div></div>',
      '<div class="item"><div class="tx-icon in">=</div><div class="item-body"><div class="item-title">Saldo hari ini</div></div>' +
      '<div class="item-amt">' + w.TxUI.money(dsum.net) + '</div></div>',
      '<div class="list-head"><strong>Data</strong></div>',
      '<div class="item"><div class="item-body"><div class="item-title">Transaksi</div>' +
      '<div class="item-sub"><span>' + S.Tx.active().length + ' transaksi</span></div></div></div>',
      '<div class="item"><div class="item-body"><div class="item-title">Catatan</div>' +
      '<div class="item-sub"><span>' + s.notes.length + ' catatan</span></div></div></div>',
      '<div class="item"><div class="item-body"><div class="item-title">Template kalkulator</div>' +
      '<div class="item-sub"><span>' + s.templates.length + ' template</span></div></div></div>'
    ].join(''));
  }

  /* ---------------- Kelola akun (tab Lainnya) ---------------- */
  function renderAccountEditor() {
    var wrap = $('#accEditor');
    if (!wrap) return;
    var accs = S.Accounts.all();
    wrap.innerHTML = accs.map(function (a) {
      var bal = S.Accounts.balance(a.id);
      var typeLbl = { cash: 'Tunai', bank: 'Rekening', card: 'Kartu', ewallet: 'E-Wallet' }[a.type] || 'Akun';
      return '<div class="item"><div class="tx-icon in">' + esc(a.icon) + '</div>' +
        '<div class="item-body"><div class="item-title">' + esc(a.name) + '</div>' +
        '<div class="item-sub"><span class="tag">' + typeLbl + '</span>' +
        '<span>Saldo ' + w.TxUI.money(bal) + '</span></div></div>' +
        '<button class="mini-btn danger" data-delacc="' + esc(a.id) + '">Hapus</button></div>';
    }).join('') +
      '<button class="tool" id="addAccBtn"><span class="tool-ico in">＋</span>' +
      '<span class="tool-body"><b>Tambah akun</b><span>Tunai, rekening, atau kartu</span></span></button>';
  }

  function openAccountSheet() {
    openSheet('Tambah Akun', [
      '<div class="field-row">',
      '<select id="accIcon" class="field"><option value="💵">💵</option><option value="🏦">🏦</option>' +
      '<option value="💳">💳</option><option value="📱">📱</option><option value="💰">💰</option><option value="🏷️">🏷️</option></select>',
      '<input type="text" id="accName" class="grow" placeholder="Nama akun (mis. Kas++, BCA)">',
      '</div>',
      '<label class="field mt"><span class="lbl">Jenis akun</span>',
      '<select id="accType"><option value="cash">Tunai</option><option value="bank">Rekening</option>' +
      '<option value="card">Kartu debit/kredit</option><option value="ewallet">E-Wallet</option></select></label>',
      '<label class="field"><span class="lbl">Saldo awal</span>',
      '<input type="number" id="accOpening" inputmode="numeric" min="0" step="1000" value="0"></label>',
      '<button id="accSave" class="btn primary block">Simpan akun</button>'
    ].join(''));
    $('#accSave').addEventListener('click', function () {
      var res = S.Accounts.add($('#accName').value, $('#accType').value, $('#accIcon').value);
      if (!res.ok) { App.toast(res.msg); return; }
      var acc = res.account;
      var opening = Math.round(Number($('#accOpening').value) || 0);
      if (opening) S.Accounts.update(acc.id, { opening: opening });
      closeSheet();
      renderAccountEditor();
      w.TxUI.render();
      TG.haptic('success');
      App.toast('Akun "' + acc.name + '" ditambahkan');
    });
  }

  /* ---------------- Kelola kategori (tab Lainnya) ---------------- */
  var _openCatIds = {};

  function renderCatEditor() {
    var wrap = $('#catManager');
    if (!wrap) return;
    var all = S.Groups.all();
    var byType = { in: [], out: [] };
    all.forEach(function (g) { if (byType[g.type]) byType[g.type].push(g); });
    byType.in.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
    byType.out.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });

    function renderCol(type, label) {
      var groups = byType[type];
      var rows = groups.length
        ? groups.map(function (g) {
            var detail = S.Groups.subsDetail(g);
            var used = S.Groups.groupUsage(g.id);
            var isOpen = !!_openCatIds[g.id];
            var subCount = g.isDirect ? 0 : detail.length;
            return '<div class="cm-acc' + (g.active === false ? ' off' : '') + (isOpen ? ' open' : '') + '">' +
              '<button type="button" class="cm-head" data-cat-acc="' + esc(g.id) + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
                '<span class="cm-ico" aria-hidden="true">' + esc(g.icon || '•') + '</span>' +
                '<span class="cm-name" title="' + esc(g.group) + '">' + esc(g.group) + '</span>' +
                (subCount ? '<span class="cm-cnt">' + subCount + '</span>' : '') +
                '<span class="cm-chev" aria-hidden="true">▾</span>' +
              '</button>' +
              '<div class="cm-body"' + (isOpen ? '' : ' hidden') + '>' +
                '<div class="cm-meta">' +
                  (used ? '<span>' + used + ' tx</span>' : '<span>0 tx</span>') +
                  (g.active === false ? '<span class="cm-off-lbl">Nonaktif</span>' : '') +
                '</div>' +
                '<div class="cm-acts">' +
                  '<button type="button" class="cm-act" data-ce-edit="' + esc(g.id) + '" title="Ubah nama">✎ Ubah</button>' +
                  '<button type="button" class="cm-act" data-toggle="' + esc(g.id) + '" title="' + (g.active === false ? 'Aktifkan' : 'Nonaktifkan') + '">' +
                    (g.active === false ? 'Aktif' : 'Off') + '</button>' +
                  '<button type="button" class="cm-act danger" data-ce-del="' + esc(g.id) + '" title="Hapus kategori">🗑</button>' +
                '</div>' +
                (g.isDirect
                  ? '<div class="cm-direct">Input langsung (wajib ket.)</div>'
                  : '<div class="cm-subs">' + (detail.length
                      ? detail.map(function (s) {
                          var su = S.Groups.subUsage(g.id, s.n);
                          var lockedIncome = (type === 'in' && S.isLockedIncomeSub && S.isLockedIncomeSub(type, g.group, s.n));
                          var lockedPerm = !!(s.locked || (S.Groups.isLockedSub && S.Groups.isLockedSub(g.id, s.n)));
                          if (lockedIncome || lockedPerm) {
                            return '<div class="cm-sub locked" title="' +
                              (lockedIncome ? 'Otomatis dari Sistem' : 'Dikunci permanen agar tidak hilang lagi') + '">' +
                              '<span class="cm-sub-lbl">' + esc(s.i || '•') + ' ' + esc(s.n) + '</span>' +
                              '<span class="cm-lock-tag" aria-label="' + (lockedIncome ? 'Sistem' : 'Terkunci') + '">🔒</span>' +
                              '</div>';
                          }
                          return '<div class="cm-sub">' +
                            '<span class="cm-sub-lbl">' + esc(s.i || '•') + ' ' + esc(s.n) + '</span>' +
                            '<span class="cm-sub-acts">' +
                              '<button type="button" class="ce-sub-x" data-ce-subedit="' + esc(g.id) + '" data-ce-sub="' + esc(s.n) + '" title="Ubah">✎</button>' +
                              (su ? '' : '<button type="button" class="ce-sub-x" data-ce-subdel="' + esc(g.id) + '" data-ce-sub="' + esc(s.n) + '" title="Hapus">🗑</button>') +
                            '</span>' +
                            '</div>';
                        }).join('')
                      : '<div class="cm-direct">Belum ada subkategori</div>') + '</div>') +
              '</div>' +
            '</div>';
          }).join('')
        : '<div class="cm-empty">Kosong</div>';

      var addBtnHtml = type === 'in'
        ? '<button type="button" class="cm-add-btn" id="btnAddCatTrigger">＋ Tambah Kategori</button>'
        : '';

      return '<div class="cm-col">' +
        '<div class="cm-col-head ' + type + '">' +
          '<span class="cm-dot"></span>' +
          '<strong>' + label + '</strong>' +
          '<span class="cm-col-cnt">' + groups.length + '</span>' +
        '</div>' +
        '<div class="cm-list">' + rows + addBtnHtml + '</div>' +
      '</div>';
    }

    wrap.className = 'cat-editor cm-grid';
    wrap.innerHTML = renderCol('in', 'Pemasukan') + renderCol('out', 'Pengeluaran');
  }

  function openAddCatSheet() {
    openSheet('Tambah Kategori',
      '<div class="row-2" id="popCatMode" style="margin-bottom:10px">' +
        '<button type="button" class="chip on" data-mode="group">Kategori Baru</button>' +
        '<button type="button" class="chip" data-mode="sub">Subkategori</button>' +
      '</div>' +
      '<label class="field"><span class="lbl">Jenis</span>' +
        '<select id="popCatType">' +
          '<option value="out">Pengeluaran</option>' +
          '<option value="in">Pemasukan</option>' +
        '</select>' +
      '</label>' +
      '<label class="field mt" id="popCatParentWrap" hidden><span class="lbl">Kategori Induk</span>' +
        '<select id="popCatParent"></select>' +
      '</label>' +
      '<label class="field mt"><span class="lbl" id="popCatNameLbl">Nama Kategori</span>' +
        '<input type="text" id="popCatName" placeholder="Contoh: Langganan / Bonus">' +
      '</label>' +
      '<button type="button" id="popCatSave" class="btn primary block" style="margin-top:14px">Simpan</button>'
    );

    var mode = 'group';
    var typeSel = $('#popCatType');
    var parentWrap = $('#popCatParentWrap');
    var parentSel = $('#popCatParent');
    var nameLbl = $('#popCatNameLbl');
    var nameInp = $('#popCatName');

    function fillParents() {
      var groups = S.Groups.for(typeSel.value);
      parentSel.innerHTML = groups.length
        ? groups.map(function (g) { return '<option value="' + esc(g.id) + '">' + esc(g.group) + '</option>'; }).join('')
        : '<option value="">— belum ada kategori —</option>';
    }
    fillParents();

    document.querySelectorAll('#popCatMode [data-mode]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        mode = btn.dataset.mode === 'sub' ? 'sub' : 'group';
        document.querySelectorAll('#popCatMode [data-mode]').forEach(function (b) { b.classList.remove('on'); });
        btn.classList.add('on');
        var isSub = mode === 'sub';
        if (parentWrap) parentWrap.hidden = !isSub;
        if (nameLbl) nameLbl.textContent = isSub ? 'Nama Subkategori' : 'Nama Kategori';
        if (nameInp) nameInp.placeholder = isSub ? 'Contoh: Kopi / Parkir' : 'Contoh: Langganan / Bonus';
        if (isSub) fillParents();
        if (nameInp) nameInp.focus();
      });
    });

    typeSel.addEventListener('change', fillParents);

    $('#popCatSave').addEventListener('click', function () {
      var name = (nameInp.value || '').trim();
      if (!name) { App.toast('Isi nama terlebih dahulu'); nameInp.focus(); return; }
      var ok = false;
      if (mode === 'group') {
        ok = !!S.Groups.addGroup(typeSel.value, name);
      } else {
        var pid = parentSel.value;
        if (!pid) { App.toast('Pilih kategori induk dulu'); return; }
        ok = !!S.Groups.addSub(pid, name);
        if (ok) _openCatIds[pid] = true;
      }
      if (ok) {
        closeSheet();
        refreshMore();
        w.TxUI.render();
        TG.haptic('success');
        App.toast(mode === 'group' ? 'Kategori ditambahkan' : 'Subkategori ditambahkan');
      } else {
        App.toast('Gagal menambahkan (mungkin sudah ada)');
      }
    });

    setTimeout(function () { try { nameInp.focus(); } catch (e) {} }, 120);
  }

  function renderNewParent() {
    var typeEl = $('#ncType');
    var sel = $('#ncParent');
    if (!typeEl || !sel) return;
    var groups = S.Groups.for(typeEl.value);
    sel.innerHTML = groups.length
      ? groups.map(function (g) { return '<option value="' + esc(g.id) + '">' + esc(g.group) + '</option>'; }).join('')
      : '<option value="">— tidak ada kategori —</option>';
  }

  function refreshMore() {
    renderCatEditor();
    renderNewParent();
    if (App.renderAutoBackup) App.renderAutoBackup();
  }

  /* ---------------- Backup ---------------- */
  /* Export semua: Project Nava + Mas Cim.
     Versi lama hanya menulis Project Nava, jadi seluruh data Mas Cim
     hilang dari file backup padahal justru data yang paling cepat bertambah.
     Tambahan "mascim" kunci baru, importJSON mengabaikannya sehingga
     file lama tetap bisa diimpor.
     senyap = dipanggil otomatis, tidak perlu toast manual. */
  /* Susun file backup. Dipakai oleh dua jalur: unduh ke HP, dan bagikan
     ke chat Telegram lewat share sheet. */
  function backupFile() {
    var obj = JSON.parse(S.Data.exportJSON());
    var parts = [];
    if (Array.isArray(obj.txs)) parts.push(obj.txs.length + ' tx');
    try {
      if (w.MascimLocal && typeof w.MascimLocal._db === 'function') {
        obj.mascim = w.MascimLocal._db();
        parts.push('Servis HP');
      }
    } catch (e) {}
    try {
      if (w.Ronce && typeof w.Ronce._data === 'function') {
        obj.ronce = w.Ronce._data();
        parts.push('Ronce');
      } else {
        var rawRonce = w.localStorage.getItem('nava_ronce_v3');
        if (rawRonce) {
          obj.ronce = JSON.parse(rawRonce);
          parts.push('Ronce');
        }
      }
    } catch (e) {}
    try {
      var rawBank = w.localStorage.getItem('nava.bank.v1');
      if (rawBank) {
        obj.danaBank = JSON.parse(rawBank);
        parts.push('Dana Bank');
      }
    } catch (e) {}
    var t = new Date();
    var fname = 'backup-alima-' + S.todayStr() + '-' +
      [t.getHours(), t.getMinutes(), t.getSeconds()]
        .map(function (n) { return String(n).padStart(2, '0'); }).join('') + '.json';
    return {
      nama: fname,
      ringkas: parts.join(' · '),
      adaMascim: !!obj.mascim,
      blob: new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' })
    };
  }

  /* Unduh file ke penyimpanan HP. */
  function exportJSON(senyap) {
    var f = backupFile();
    var url = URL.createObjectURL(f.blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = f.nama;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    try {
      w.localStorage.setItem('alima_last_backup_at', new Date().toISOString());
      renderSyncStatus();
    } catch (e) {}
    TG.haptic('success');
    App.toast(senyap
      ? 'Backup otomatis tersimpan'
      : 'Backup lengkap diunduh' + (f.ringkas ? ' (' + f.ringkas + ')' : ''));
  }

  /* Bagikan file backup ke chat Telegram. */
  function bagikanKeTelegram() {
    var f = backupFile();
    var file = null;
    try { file = new File([f.blob], f.nama, { type: 'application/json' }); }
    catch (e) { file = null; }

    var bisa = false;
    try {
      bisa = !!(navigator.canShare && navigator.share && file &&
        navigator.canShare({ files: [file] }));
    } catch (e) { bisa = false; }

    if (!bisa) {
      exportJSON(false);
      App.toast('Bagikan file belum tersedia di sini — backup diunduh ke HP');
      return;
    }
    navigator.share({
      files: [file],
      title: 'Backup ' + S.todayStr(),
      text: 'Backup lengkap Cashflow Alima ' + S.todayStr()
    }).then(function () {
      TG.haptic('success');
      App.toast('Pilih Telegram untuk mengirim file backup');
    }).catch(function (e) {
      if (e && e.name === 'AbortError') return;
      App.toast('Gagal membagikan: ' + ((e && e.message) || e));
    });
  }

  function importJSON(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        if (!parsed || typeof parsed !== 'object') {
          throw new Error('Format file backup tidak valid.');
        }
        var txCount = Array.isArray(parsed.txs) ? parsed.txs.length : 0;
        var hasMascim = !!(parsed.mascim && typeof parsed.mascim === 'object');
        var hasRonce = !!(parsed.ronce && typeof parsed.ronce === 'object');
        var hasBank = !!(parsed.danaBank && typeof parsed.danaBank === 'object');

        var detail = [txCount + ' transaksi'];
        if (hasMascim) detail.push('Servis HP');
        if (hasRonce) detail.push('Ronce');
        if (hasBank) detail.push('Dana Bank');

        TG.confirm('Pulihkan cadangan ini?\n\nIsi: ' + detail.join(' · ') + '\n\nData lokal di perangkat ini akan diganti sesuai isi file.', function (ok) {
          if (!ok) return;
          try {
            S.Data.importJSON(reader.result);
            if (hasMascim) {
              try {
                if (w.MascimLocal && typeof w.MascimLocal._replace === 'function') w.MascimLocal._replace(parsed.mascim);
                else w.localStorage.setItem('nava.mascim.local.v1', JSON.stringify(parsed.mascim));
              } catch (eM) {}
            }
            if (hasRonce) {
              try {
                w.localStorage.setItem('nava_ronce_v3', JSON.stringify(parsed.ronce));
                if (w.Ronce && typeof w.Ronce._muat === 'function') w.Ronce._muat();
              } catch (eR) {}
            }
            if (hasBank) {
              try { w.localStorage.setItem('nava.bank.v1', JSON.stringify(parsed.danaBank)); } catch (eB) {}
            }
            refreshMore();
            if (w.NotesUI && w.NotesUI.render) w.NotesUI.render();
            if (w.TxUI && w.TxUI.render) w.TxUI.render();
            if (w.CalcUI && w.CalcUI.render) w.CalcUI.render();
            if (w.Sync && w.Sync.push) { try { w.Sync.push(); } catch (eS) {} }
            if (w.RonceSync && w.RonceSync.kirim) { try { w.RonceSync.kirim(); } catch (eRS) {} }
            TG.haptic('success');
            App.toast('Cadangan dipulihkan (' + detail.join(' · ') + ')');
          } catch (err2) {
            TG.alert('Gagal memulihkan: ' + err2.message);
          }
        });
      } catch (e) {
        TG.alert('Gagal membaca file: ' + e.message);
      }
    };
    reader.readAsText(file);
  }

  function seedDemo() {
    var today = S.todayStr();
    var yesterday = S.todayStr(new Date(Date.now() - 86400000));
    var cash = S.Accounts.all().filter(function (a) { return a.type === 'cash'; })[0];
    var bank = S.Accounts.all().filter(function (a) { return a.type === 'bank'; })[0];
    var cashId = cash ? cash.id : null, bankId = bank ? bank.id : null;

    S.Tx.create({ type: 'in',  group: 'Income Ali',      sub: 'Gaji Intika',   amount: 5000000, date: today, note: '', account_id: bankId }, S.uid());
    S.Tx.create({ type: 'out', group: 'Support Bulanan', sub: 'Belanja Dapur', amount: 100000, date: today, note: '', account_id: cashId }, S.uid());
    S.Tx.create({ type: 'in',  group: 'Income Ali',      sub: 'Service HP',    amount: 350000, date: today, note: '', account_id: cashId }, S.uid());
    S.Tx.create({ type: 'out', group: 'Support Bulanan', sub: 'Bensin',        amount: 50000,  date: yesterday, note: '', account_id: cashId }, S.uid());
    S.Tx.create({ type: 'in',  group: 'Rejeki Tak Terduga', sub: null,          amount: 25000,  date: yesterday, note: 'Balik modal koin', account_id: cashId }, S.uid());
    S.Tx.create({ type: 'out', group: 'Kebutuhan Anak',  sub: 'Daffa',        amount: 75000,  date: yesterday, note: '', account_id: cashId }, S.uid());

    S.Notes.add({ text: 'Bayar pajak kendaraan' });
    S.Notes.add({ text: 'Cek kapan servis motor berikutnya' });
    S.Notes.add({
      text: 'Isi token listrik',
      remindAt: (function () {
        var d = new Date(Date.now() + 2 * 3600000);
        return S.todayStr(d) + 'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      })(),
      repeat: 'none', leadMin: 15
    });

    refreshMore();
    w.NotesUI.render(); w.TxUI.render();
    TG.haptic('success');
    App.toast('Data contoh dibuat');
  }

  function clearAll() {
    var doReset = function () {
      TG.confirm('Hapus SEMUA transaksi, catatan, template, dan kembali ke akun default? Tindakan ini tidak bisa dibatalkan.', function (ok) {
        if (!ok) return;
        S.Data.clearAll();
        refreshMore();
        w.NotesUI.render(); w.TxUI.render(); w.CalcUI.render();
        TG.haptic('success');
        App.toast('Semua data dihapus');
      });
    };
    if (w.AppLock && typeof w.AppLock.isEnabled === 'function' && w.AppLock.isEnabled() && typeof w.AppLock.verifyOwner === 'function') {
      w.AppLock.verifyOwner({
        title: 'Reset Data Perangkat',
        subtitle: 'Konfirmasi dengan PIN login atau sidik jari'
      }).then(function (res) {
        if (res && res.ok) doReset();
      });
      return;
    }
    doReset();
  }

  /* ---------------- Init ---------------- */
  var _inited = false;
  function init() {
    if (_inited) return;   // jaga agar listener tidak terpasang dua kali
    _inited = true;

    // Jaring pengaman: di dalam WebView Telegram, error yang tidak
    // tertangani bisa membuat halaman ditutup paksa. Semua error
    // dicatat, bukan dilempar ke atas.
    w.addEventListener('error', function (ev) {
      try { console.error('nava: error', ev && ev.message, ev && ev.filename, ev && ev.lineno); } catch (e) {}
    });
    w.addEventListener('unhandledrejection', function (ev) {
      try {
        console.error('nava: promise ditolak', ev && ev.reason && (ev.reason.message || ev.reason));
        if (ev && ev.preventDefault) ev.preventDefault();
      } catch (e) {}
    });
    TG.init();

    // Tab utama + navigasi alat
    $$('.tab').forEach(function (b) {
      if (b.dataset.view) b.addEventListener('click', function () { App.go(b.dataset.view); });
    });

    // Deep-link via query param atau hash: ?view=workflow, #workflow, dll.
    function checkInitialView() {
      var s = w.location.search || '';
      var qMatch = s.match(/[?&]view=([a-z]+)/i);
      if (qMatch && TITLES[qMatch[1].toLowerCase()]) return qMatch[1].toLowerCase();
      var h = String(w.location.hash || '');
      var m = h.match(/^(?:#|#view=)([a-z]+)$/i);
      if (m && TITLES[m[1].toLowerCase()]) return m[1].toLowerCase();
      return null;
    }
    function hashView() {
      return checkInitialView();
    }
    w.addEventListener('hashchange', function () {
      var v = hashView();
      if (v) App.go(v);
    });
    // Apply initial view immediately
    var initialV = checkInitialView();
    if (initialV) App.go(initialV);
    document.addEventListener('click', function (e) {
      var g = e.target.closest('[data-goto]');
      if (g) App.go(g.dataset.goto);
    });
    $('#btnMore').addEventListener('click', function () { App.go('more'); });



    $('#sheet').addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) closeSheet();
    });

    // Back button Telegram
    TG.back.show(function () {
      // Urutan: layer paling atas dulu
      // Modul Mas Cim adalah overlay penuh, harus ditutup lebih dulu.
      if (w.MascimUI && w.MascimUI.isOpen && w.MascimUI.isOpen()) { w.MascimUI.back(); return; }
      // Nava Trader juga overlay penuh, ada setelah Mas Cim.
      if (w.NavaTraderUI && w.NavaTraderUI.isOpen && w.NavaTraderUI.isOpen()) {
        if (w.NavaTraderUI.viewName() !== 'home') w.NavaTraderUI.go('home');
        else w.NavaTraderUI.close();
        return;
      }
      var txPage = $('#txPage');
      if (txPage && !txPage.classList.contains('hidden')) { w.TxUI.closeTxPage(); return; }
      var txDetail = $('#txDetail');
      if (txDetail && !txDetail.classList.contains('hidden')) { w.TxUI.closeDetail(); return; }
      if (!$('#sheet').classList.contains('hidden')) { closeSheet(); return; }
      if (App.view === 'target' || App.view === 'pantau') { App.go('more'); return; }
      if (App.view !== 'home') App.go('home');
      else TG.wa.close();
    });

    // Sub-modul
    try { if (w.WorkflowUI && w.WorkflowUI.init) w.WorkflowUI.init(); } catch (e) { console.error('WorkflowUI init error:', e); }
    try { if (w.NotesUI && w.NotesUI.init) w.NotesUI.init(); } catch (e) { console.error('NotesUI init error:', e); }
    try { if (w.TxUI && w.TxUI.init) w.TxUI.init(); } catch (e) { console.error('TxUI init error:', e); }
    try { if (w.TargetUI && w.TargetUI.init) w.TargetUI.init(); } catch (e) { console.error('TargetUI init error:', e); }
    try { if (w.CalcUI && w.CalcUI.init) w.CalcUI.init(); } catch (e) { console.error('CalcUI init error:', e); }
    try { if (w.MascimUI && w.MascimUI.init) w.MascimUI.init(); } catch (e) { console.error('MascimUI init error:', e); }
    try { if (w.Ronce && w.Ronce.init) w.Ronce.init(); } catch (e) { console.error('Ronce init error:', e); }
    try { if (w.NavaTraderUI && w.NavaTraderUI.init) w.NavaTraderUI.init(); } catch (e) { console.error('NavaTraderUI init error:', e); }
    try { if (w.FbPosterUI && w.FbPosterUI.init) w.FbPosterUI.init(); } catch (e) { console.error('FbPosterUI init error:', e); }
    try { if (w.DaftarPantauUI && w.DaftarPantauUI.init) w.DaftarPantauUI.init(); } catch (e) { console.error('DaftarPantauUI init error:', e); }
    try { if (w.FbPosterSync && w.FbPosterSync.mulai) w.FbPosterSync.mulai(); } catch (e) { console.error('FbPosterSync init error:', e); }
    // Auto refresh harga IHSG berkala hanya saat app terlihat & layar Nava Trader dibuka.
    if (w.NavaTraderQuote && typeof w.NavaTraderQuote.muat === 'function') {
      w.setInterval(function () {
        try {
          if (document.hidden) return;
          if (!(w.NavaTraderUI && w.NavaTraderUI.isOpen && w.NavaTraderUI.isOpen())) return;
          var codes = [];
          if (w.NavaTraderUI) {
            if (w.NavaTraderUI.codesWatchlist) codes = w.NavaTraderUI.codesWatchlist() || [];
            if (!codes.length && w.NavaTraderUI._state && w.NavaTraderUI._state.pasar && w.NavaTraderUI._state.pasar.saham) {
              codes = w.NavaTraderUI._state.pasar.saham.map(function (s) { return s.kode; });
            }
          }
          w.NavaTraderQuote.muat(codes, true);
        } catch (e) {}
      }, 60000);
    }

    var dExpCsv = $('#dExportCsv');
    if (dExpCsv) dExpCsv.addEventListener('click', function () {
      if (w.TxUI && typeof w.TxUI.exportCSV === 'function') w.TxUI.exportCSV();
    });
    var dImpCsv = $('#dImportCsv');
    if (dImpCsv) dImpCsv.addEventListener('click', function () {
      if (w.TxUI && typeof w.TxUI.importCSV === 'function') w.TxUI.importCSV();
    });
    if (w.NavaTraderQuote && w.NavaTraderQuote.init) w.NavaTraderQuote.init();
    if (w.NavaTraderAlert && w.NavaTraderAlert.init) w.NavaTraderAlert.init();
    refreshMore();

    // Kategori
    var catResetBtn = $('#catReset');
    if (catResetBtn) catResetBtn.addEventListener('click', function () {
      S.Settings.resetCategories();
      refreshMore();
      w.TxUI.render();
      TG.haptic('success');
      App.toast('Kategori direset ke default');
    });
    $('#catManager').addEventListener('click', function (e) {
      // Tombol tambah kategori pop-up (di bawah Rejeki Tak Terduga)
      var addTrig = e.target.closest('#btnAddCatTrigger');
      if (addTrig) {
        TG.haptic('light');
        openAddCatSheet();
        return;
      }

      // Lipat / buka dropdown kategori
      var acc = e.target.closest('[data-cat-acc]');
      if (acc) {
        var cid = acc.dataset.catAcc;
        if (_openCatIds[cid]) delete _openCatIds[cid];
        else _openCatIds[cid] = true;
        renderCatEditor();
        TG.haptic('select');
        return;
      }

      // Ubah nama kelompok
      var ed = e.target.closest('[data-ce-edit]');
      if (ed) {
        var ge = S.Groups.all().filter(function (x) { return x.id === ed.dataset.ceEdit; })[0];
        if (!ge) return;
        promptSheet('Ubah Nama Kategori', 'Nama kategori', ge.group, function (v) {
          var r = S.Groups.renameGroup(ge.id, v);
          if (!r.ok) { App.toast(r.msg); return; }
          refreshMore(); w.TxUI.render();
          TG.haptic('success');
          App.toast('Nama kategori diubah');
        });
        return;
      }

      // Hapus kelompok
      var del = e.target.closest('[data-ce-del]');
      if (del) {
        var gd = S.Groups.all().filter(function (x) { return x.id === del.dataset.ceDel; })[0];
        if (!gd) return;
        var n = S.Groups.groupUsage(gd.id);
        var msg = n > 0
          ? '"' + gd.group + '" dipakai ' + n + ' transaksi.\n\nKategori akan DINONAKTIFKAN supaya riwayat lama tetap utuh. Lanjutkan?'
          : 'Hapus kategori "' + gd.group + '"?';
        TG.confirm(msg, function (ok) {
          if (!ok) return;
          var r = S.Groups.removeGroup(gd.id);
          if (!r.ok) { App.toast(r.msg); return; }
          refreshMore(); w.TxUI.render();
          TG.haptic('success');
          App.toast(r.mode === 'deactivated'
            ? 'Kategori dinonaktifkan (dipakai ' + r.used + ' transaksi)'
            : 'Kategori dihapus');
        });
        return;
      }

      // Ubah nama subkategori
      var sed = e.target.closest('[data-ce-subedit]');
      if (sed) {
        var gs = S.Groups.all().filter(function (x) { return x.id === sed.dataset.ceSubedit; })[0];
        if (!gs) return;
        if (gs.type === 'in' && S.isLockedIncomeSub && S.isLockedIncomeSub(gs.type, gs.group, sed.dataset.ceSub)) {
          App.toast('Subkategori ini dikunci karena digunakan otomatis oleh sistem kalkulator');
          return;
        }
        if (S.Groups.isLockedSub && S.Groups.isLockedSub(gs.id, sed.dataset.ceSub)) {
          App.toast('Subkategori "' + sed.dataset.ceSub + '" dikunci permanen dan tidak bisa diubah.');
          return;
        }
        promptSheet('Ubah Subkategori', 'Nama subkategori', sed.dataset.ceSub, function (v) {
          var r = S.Groups.renameSub(gs.id, sed.dataset.ceSub, v);
          if (!r.ok) { App.toast(r.msg); return; }
          refreshMore(); w.TxUI.render();
          TG.haptic('success');
          App.toast('Subkategori diubah');
        });
        return;
      }

      // Hapus subkategori
      var sdel = e.target.closest('[data-ce-subdel]');
      if (sdel) {
        var gs2 = S.Groups.all().filter(function (x) { return x.id === sdel.dataset.ceSubdel; })[0];
        if (!gs2) return;
        var sub = sdel.dataset.ceSub;
        if (gs2.type === 'in' && S.isLockedIncomeSub && S.isLockedIncomeSub(gs2.type, gs2.group, sub)) {
          App.toast('Subkategori ini dikunci karena digunakan otomatis oleh sistem kalkulator');
          return;
        }
        if (S.Groups.isLockedSub && S.Groups.isLockedSub(gs2.id, sub)) {
          App.toast('Subkategori "' + sub + '" dikunci permanen agar tidak hilang lagi.');
          return;
        }
        var r0 = S.Groups.removeSub(gs2.id, sub);
        if (!r0.ok) { App.toast(r0.msg); return; }
        refreshMore(); w.TxUI.render();
        TG.haptic('success');
        App.toast(r0.mode === 'deleted' ? 'Subkategori dihapus' : r0.msg);
        return;
      }

      // Aktif / nonaktif
      var t = e.target.closest('[data-toggle]');
      if (!t) return;
      var g = S.Groups.all().filter(function (x) { return x.id === t.dataset.toggle; })[0];
      if (g) {
        S.Groups.setActive(g.id, g.active === false);
        renderCatEditor();
        w.TxUI.render();
        TG.haptic('select');
      }
    });
    var ncTypeEl = $('#ncType');
    var ncAddEl = $('#ncAdd');
    if (ncTypeEl) ncTypeEl.addEventListener('change', renderNewParent);
    if (ncAddEl) ncAddEl.addEventListener('click', function () {
      var type = $('#ncType').value;
      var groupName = $('#ncGroup').value.trim();
      var subName = $('#ncSub').value.trim();
      var parentId = $('#ncParent').value;
      var ok = false;
      if (groupName) {
        if (S.Groups.addGroup(type, groupName)) {
          ok = true;
          $('#ncGroup').value = '';
          $('#ncSub').value = '';
        }
      } else if (parentId && subName) {
        if (S.Groups.addSub(parentId, subName)) {
          ok = true;
          $('#ncSub').value = '';
        }
      }
      if (ok) {
        refreshMore();
        w.TxUI.render();
        TG.haptic('success');
        App.toast('Kategori ditambahkan');
      } else {
        App.toast('Isi kategori atau pilih induk + subkategori');
      }
    });

    // Akun (dihapus dari view-more Alima, dijaga aman bila elemen tidak ada)
    var accWrap = $('#accEditor');
    if (accWrap) {
      accWrap.addEventListener('click', function (e) {
        if (e.target.closest('#addAccBtn')) { openAccountSheet(); return; }
        var d = e.target.closest('[data-delacc]');
        if (d) {
          var acc = S.Accounts.get(d.dataset.delacc);
          TG.confirm('Hapus akun "' + (acc ? acc.name : '') + '"?', function (ok) {
            if (!ok) return;
            var res = S.Accounts.remove(d.dataset.delacc);
            if (!res.ok) { App.toast(res.msg); return; }
            renderAccountEditor();
            w.TxUI.render();
            TG.haptic('success');
            App.toast('Akun dihapus');
          });
        }
      });
    }
    App.openAccountSheet = openAccountSheet;

    // Data
    // Dibungkus: tanpa ini objek Event masuk sebagai argumen `senyap`,
    // sehingga ekspor manual memakai pesan "backup otomatis".
    $('#dExport').addEventListener('click', function () { exportJSON(); });
    var shareBtn = $('#dShareTelegram');
    if (shareBtn) shareBtn.addEventListener('click', bagikanKeTelegram);
    $('#dImport').addEventListener('click', function () { $('#dFile').click(); });
    $('#dFile').addEventListener('change', function (e) {
      if (e.target.files[0]) importJSON(e.target.files[0]);
      e.target.value = '';
    });
    var dDemo = $('#dDemo');
    if (dDemo) dDemo.addEventListener('click', seedDemo);
    var dClear = $('#dClear');
    if (dClear) dClear.addEventListener('click', clearAll);

    // ---------------- Cadangan otomatis ----------------
    function renderAutoBackup() {
      if (!w.AutoBackup) return;
      var info = $('#abInfo'), list = $('#abList');
      if (!info || !list) return;
      var snaps = w.AutoBackup.list();
      if (!snaps.length) {
        try { w.AutoBackup.run(false); snaps = w.AutoBackup.list(); } catch (e) {}
      }
      if (!snaps.length) {
        info.textContent = 'Belum ada cadangan. App akan menyimpan sendiri setiap 1 jam.';
        list.innerHTML = '';
        return;
      }
      var latest = snaps[0];
      info.textContent = 'Cadangan terakhir: ' + w.AutoBackup.fmtWaktu(latest.savedAt) +
        ' — total ' + snaps.length + ' salinan.';
      list.innerHTML = snaps.map(function (s) {
        return '<div class="ab-row" data-ab="' + esc(s.id) + '">' +
          '<span>' + esc(w.AutoBackup.fmtWaktu(s.savedAt)) + '</span>' +
          '<em>' + Math.round(s.bytes / 1024) + ' KB</em>' +
          '<button data-ab-restore="' + esc(s.id) + '" class="btn sm">Pulihkan</button>' +
        '</div>';
      }).join('');
    }
    App.renderAutoBackup = renderAutoBackup;

    if (w.AutoBackup) {
      w.AutoBackup.onChange(renderAutoBackup);
      // Mulai penjadwalan snapshot berkala.
      w.AutoBackup.start();
      var abNow = $('#abNow'), abRestore = $('#abRestore'), abList = $('#abList');
      if (abNow) abNow.addEventListener('click', function () {
        var r = w.AutoBackup.run(true);
        renderAutoBackup();
        App.toast(r ? 'Cadangan disimpan' : 'Belum ada data untuk dicadangkan');
      });
      if (abRestore) abRestore.addEventListener('click', function () {
        var latest = w.AutoBackup.latest();
        if (!latest) { App.toast('Belum ada cadangan'); return; }
        doRestoreAutoBackup(latest.id);
      });
      if (abList) abList.addEventListener('click', function (e) {
        var b = e.target.closest('[data-ab-restore]');
        if (!b) return;
        doRestoreAutoBackup(b.dataset.abRestore);
      });
      renderAutoBackup();
    }

    function doRestoreAutoBackup(id) {
      if (!w.confirm('Pulihkan data dari cadangan ini?\nData sekarang akan diganti.')) return;
      var r = w.AutoBackup.restore(id);
      if (r.ok) {
        App.toast('Data dipulihkan');
        setTimeout(function () { w.location.reload(); }, 700);
      } else {
        App.toast('Gagal memulihkan: ' + (r.error || 'tidak diketahui'));
      }
    }

    // Menu
    App.buildMenu = buildMenu;

    // About
    var about = 'Cashflow Alima v4.0 — Cashflow Mini App (gaya Money Lover).\n';
    about += TG.isTelegram ? 'Terhubung via Telegram.' : 'Mode browser (untuk preview).';
    $('#aboutText').textContent = about;

    // Tema Telegram berubah -> update
    try {
      TG.wa.onEvent && TG.wa.onEvent('themeChanged', function () {
        TG.applyTheme(TG.wa.colorScheme);
      });
    } catch (e) {}

    // Perbarui saat kembali ke app
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      w.TxUI.render(); w.NotesUI.render(); w.NotesUI.check();
      if (w.Sync) { w.Sync.pull().then(function (r) { if (r && (r.added || r.updated)) { w.TxUI.render(); renderSyncStatus(); } }); }
      // Pool dari bot: cepat-cepat ditarik saat kembali ke app supaya
      // transaksi baru dari chat langsung terlihat.
      if (w.Sync && w.Sync.pullPool) {
        w.Sync.pullPool().then(function (r) {
          if (r && r.added > 0) { w.TxUI.render(); renderSyncStatus(); }
        });
      }
    });

    // Saat koneksi kembali, dorong pending data yang tertahan offline.
    w.addEventListener('online', function () {
      try {
        if (w.Supa && typeof w.Supa.kuras === 'function') w.Supa.kuras(true);
        if (w.Sync && typeof w.Sync.sync === 'function') {
          w.Sync.sync().then(function () { try { renderSyncStatus(); } catch (e) {} });
        } else { renderSyncStatus(); }
      } catch (e) {}
    });



    // ---- Penyimpanan terpusat ----
    // Tarikan otomatis sudah dikelola tunggal oleh Sync.init() (sync.js) agar
    // tidak terjadi tarikan ganda setiap 15 detik. Di sini cukup segarkan
    // indikator status saat tab Lainnya sedang terlihat.
    renderSyncStatus();
    w.addEventListener('nava:syncstatus', function () {
      if (App.view === 'more') renderSyncStatus();
    });
    w.setInterval(function () {
      if (document.hidden || App.view !== 'more') return;
      renderSyncStatus();
    }, 15000);
    // ---- Sinkronisasi dengan bot ----
    initSyncUI();
    if (w.Sync) {
      w.Sync.sync().then(function (r) {
        if (r && r.error) {
          App.toast('Belum tersinkron — data di layar mungkin basi');
        } else if (r && (r.added || r.updated || r.pushed)) {
          w.TxUI.render();
          App.toast('Data tersinkron');
        }
        renderSyncStatus();
      });
      // Jadwal adaptif sinkronisasi berkala
      var FULL_STEPS = [60000, 120000, 180000, 300000];
      var fullTimer = null, fullFails = 0;

      function pick(steps, fails) { return steps[Math.min(fails, steps.length - 1)]; }

      // Render dibungkus try/catch: bila ada error saat refresh, jadwal
      // tetap jalan dan errornya tidak disembunyikan. Tanpa ini satu
      // error render bisa menghentikan seluruh siklus sinkronisasi.
      function renderAman() {
        try {
          if (w.TxUI && w.TxUI.render) w.TxUI.render();
          renderSyncStatus();
        } catch (e) { console.error('nava: render sinkron gagal', e); }
      }

      function scheduleFull() {
        if (fullTimer) clearTimeout(fullTimer);
        fullTimer = setTimeout(function () {
          if (document.hidden) { scheduleFull(); return; }
          Promise.resolve()
            .then(function () { return w.Sync.pull(); })
            .then(function (r) {
              if (r && (r.added || r.updated)) renderAman();
              if (r && r.error) { fullFails++; } else { fullFails = 0; }
            })
            .catch(function (e) { fullFails++; })
            .then(function () { scheduleFull(); });
        }, pick(FULL_STEPS, fullFails));
      }

      scheduleFull();
    }

    /* Mode mitra (buka link akses ?m=ID): JANGAN balik ke beranda — mitra
       harus mendarat langsung di Kalkulator Garapan. Ronce.init() yang
       dipanggil di atas sudah menandai body.mitra-mode + mengaktifkan
       view ronce, jadi App.go('home') di sini akan merusaknya. */
    if (!w.document.body.classList.contains('mitra-mode')) {
      App.go(App._pendingView || 'home');
      App._pendingView = null;
    }
    console.log('Cashflow Alima siap. Telegram:', TG.isTelegram);
  }

  /* ---------------- UI Sinkronisasi ---------------- */
  // Status penyimpanan terpusat. Dulu kartu ini menampilkan "Tersimpan
  // di perangkat ini saja". Sekarang data juga dicadangkan ke Supabase,
  // jadi yang ditampilkan adalah keadaan sebenarnya: masih di antrean,
  // gagal, atau sudah sampai di server.
  function renderSyncStatus() {
    var teks = $('#sb-kartu-status');
    var titik = $('#sb-kartu-titik');
    if (!teks) return;
    if (!w.Supa) {
      teks.textContent = 'Cadangan ke server belum tersedia di versi ini.';
      return;
    }
    var syncSt = (w.Sync && typeof w.Sync.getStatus === 'function') ? w.Sync.getStatus() : null;
    var s = w.Supa.status();
    var warna = function (k) {
      return titik ? 'background:' + k : '';
    };

    var metaEl = $('#bkMeta');
    if (metaEl) {
      var lastBk = '';
      try {
        var rawBk = w.localStorage.getItem('alima_last_backup_at');
        if (rawBk) {
          var dbk = new Date(rawBk);
          if (!isNaN(dbk.getTime())) {
            lastBk = dbk.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' }) + ' ' +
              dbk.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
          }
        }
      } catch (e) {}
      metaEl.textContent = lastBk
        ? 'Cadangan file terakhir: ' + lastBk + ' · mencakup semua modul.'
        : 'File JSON mencakup Cashflow, Dana Bank, Servis HP & Ronce.';
    }

    /* Indikator jujur: hijau hanya bila pull sesi ini berhasil dan
       tidak ada error/antrean. Dulu "Tersinkron" tampil hanya karena
       antrean kosong, walau pull gagal dan data di layar basi. */
    if (syncSt && syncSt.isSyncing) {
      teks.textContent = 'Menyinkronkan…';
      if (titik) titik.style.cssText = warna('var(--warn)');
      return;
    }
    if (syncSt && (syncSt.lastError || !syncSt.pullAwalOk)) {
      teks.textContent = 'Belum tersinkron — data mungkin basi';
      if (titik) titik.style.cssText = warna('var(--danger, #e05a5a)');
      return;
    }
    if (s.antrean) {
      teks.textContent = s.antrean + ' menunggu sinkron…';
      if (titik) titik.style.cssText = warna('var(--warn)');
      return;
    }
    if (syncSt && syncSt.lastSync) {
      var d = new Date(syncSt.lastSync);
      var jam = isNaN(d.getTime()) ? '' : d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
      teks.textContent = 'Tersinkron' + (jam ? ' · ' + jam : '');
      if (titik) titik.style.cssText = warna('var(--success)');
      return;
    }
    teks.textContent = 'Menghubungkan…';
    if (titik) titik.style.cssText = warna('var(--warn)');
  }

  function initSyncUI() {
    renderSyncStatus();

    var btnManual = $('#btnManualSync');
    if (btnManual) {
      btnManual.addEventListener('click', function () {
        btnManual.disabled = true;
        btnManual.textContent = '⏳…';
        if (w.Sync && w.Sync.sync) {
          w.Sync.sync().then(function (r) {
            btnManual.disabled = false;
            btnManual.textContent = '🔄 Sinkron';
            if (r && r.error) {
              App.toast('Gagal sinkron: ' + r.error);
            } else {
              var count = (r && r.total != null) ? r.total : (w.Store && w.Store.state && w.Store.state.txs ? w.Store.state.txs.filter(function (t) { return !t.deleted_at; }).length : 0);
              App.toast('✅ Tersinkron (' + count + ' transaksi)');
              if (w.TxUI && w.TxUI.render) w.TxUI.render();
            }
            renderSyncStatus();
          }).catch(function (e) {
            btnManual.disabled = false;
            btnManual.textContent = '🔄 Sinkron';
            App.toast('Gagal sinkron: ' + (e.message || 'jaringan'));
          });
        } else {
          btnManual.disabled = false;
          btnManual.textContent = '🔄 Sinkron';
        }
      });
    }

    var now = $('#syncNow'), save = $('#syncSave'), url = $('#syncUrl');
    if (!now || !save || !url) return;

    save.addEventListener('click', function () {
      var v = url.value.trim();
      if (v && !/^https?:\/\//i.test(v)) {
        App.toast('Alamat harus diawali http:// atau https://');
        return;
      }
      w.Sync.configure(v, true);
      App.toast(v ? 'Alamat server disimpan' : 'Alamat server dikosongkan');
      if (!v) { renderSyncStatus(); return; }
      save.disabled = true;
      w.Sync.sync().then(function (r) {
        save.disabled = false;
        if (r && r.error) { App.toast('Gagal: ' + r.error); }
        else {
          w.TxUI.render();
          App.toast('Sinkron selesai');
        }
        renderSyncStatus();
      });
    });

    now.addEventListener('click', function () {
      now.disabled = true;
      App.toast('Menyinkronkan…');
      if (w.Supa && typeof w.Supa.kuras === 'function') w.Supa.kuras(true);
      w.Sync.sync().then(function (r) {
        now.disabled = false;
        if (r && r.error) App.toast('Gagal: ' + r.error);
        else { w.TxUI.render(); App.toast('Sinkron selesai'); }
        renderSyncStatus();
      });
    });
  }

  /* Semua kolom isian otomatis huruf besar — seperti CAPS LOCK menyala
     permanen. Nilai yang tersimpan ikut huruf besar, bukan hanya tampilannya.
     Setiap bagian dibungkus try/catch: fitur ini TIDAK BOLEH membuat
     aplikasi gagal (pelajaran: halaman kosong = aplikasi tidak render). */
  function capsPermanen() {
    try {
      if (document._capsDelegated) return;
      document._capsDelegated = true;
      /* Satu delegated listener focusout menggantikan polling setInterval 1,2 detik:
         menghilangkan pemindaian DOM berkala sambil tetap mencakup field dinamis. */
      document.addEventListener('focusout', function (e) {
        var el = e && e.target;
        if (!el || !el.tagName) return;
        var tag = el.tagName;
        if (tag !== 'TEXTAREA') {
          if (tag !== 'INPUT') return;
          var tp = (el.getAttribute('type') || 'text').toLowerCase();
          if (tp !== 'text' && tp !== 'search') return;
        }
        var v = el.value;
        if (!v || v === v.toUpperCase()) return;
        el.value = v.toUpperCase();
      });
    } catch (e) { try { console.warn('[app] capsPermanen:', e && e.message); } catch (e2) {} }
  }

  function mulaiAplikasi() {
    capsPermanen();
    var jalankanInit = function () {
      try { init(); } catch (e) { try { console.warn('[app] init selesai sebagian:', e && e.message); } catch (e2) {} }
    };
    /* Fail-closed: render data + semua sync ditahan sampai status
       kunci diketahui, PIN/biometrik benar (bila aktif), dan sesi
       pemilik ada. Mode mitra langsung jalan terkunci di Ronce. */
    if (w.Gate && w.Gate.mode() === 'pemilik') {
      w.Gate.whenReady().then(jalankanInit);
    } else {
      jalankanInit();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mulaiAplikasi);
  } else {
    mulaiAplikasi();
  }

  // Apply initial hash/query after ALL scripts loaded and DOM ready.
  // Must stay INSIDE the IIFE — TITLES is not global.
  function applyInitialHash() {
    var s = w.location.search || '';
    var qMatch = s.match(/[?&]view=([a-z]+)/i);
    if (qMatch && TITLES[qMatch[1].toLowerCase()]) {
      App.go(qMatch[1].toLowerCase());
      return;
    }
    var h = String(w.location.hash || '');
    var m = h.match(/^(?:#|#view=)([a-z]+)$/i);
    if (m && TITLES[m[1].toLowerCase()]) App.go(m[1].toLowerCase());
  }
  if (document.readyState === 'complete') {
    applyInitialHash();
  } else {
    w.addEventListener('load', applyInitialHash);
  }
})(window);
