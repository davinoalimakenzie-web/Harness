/* =========================================================
   mascim.js — Modul "Mas Cim Service HP"
   =========================================================
   Modul mandiri di dalam Project Nava, dibuka dari tab
   Lainnya > Alat (atau perintah /mascim di bot).

   Data nota disimpan LOKAL di perangkat (localStorage lewat mesin
   data mascim-local.js), bukan di server, supaya modul tetap
   berfungsi penuh saat offline atau koneksi putus. Server/hosting
   (kalau nanti aktif) hanya dipakai untuk sinkron antar perangkat.
   Semua nominal tetap dihitung satu kali di mesin data agar tidak
   mungkin berbeda antar tampilan.

   Navigasi modul (maksimal empat menu sesuai PRD):
     Beranda | Servis | [ + ] Tambah | Keuangan
   Keuangan hanya satu tampilan: Cashflow modul servis. Dana Bank sudah
   pindah ke Beranda Project Nava.
   ========================================================= */
(function (w) {
  'use strict';

  /* ---------------- state modul ---------------- */
  // Dipasang satu kali saja supaya listener "klik di luar" tidak menumpuk
  // setiap kali layar detail dirender ulang.
  var dropOutsideBound = false;
  var deletingPartMap = {};

  /* Pilihan Estimasi Biaya yang sedang tertampil di form saat form ini
     digambar. readDraft() membandingkannya dengan pilihan sekarang supaya
     Total Biaya hanya diturunkan ulang dari Kalkulator bila pemakai benar-
     benar MENGGANTI pilihannya; kalau tidak, angka yang tersimpan (mis.
     hasil koreksi manual di layar detail) dibiarkan utuh. Disimpan di luar
     M.draft supaya tidak ikut dibandingkan isDirty(). */
  var estAwalForm = '';

  /* Isi kolom "Estimasi biaya (Rp)" saat form terakhir digambar. Dipakai
     readDraft() untuk tahu apakah angka manual benar-benar DIKETIK ULANG:
     tanpa ini, mengetik angka satu per satu (event `input` memicu readDraft
     tiap karakter) membuat Total Biaya tersbeken di digit pertama saja —
     "350000" jadi "3" karena penjaga "hanya isi kalau masih kosong" melihat
     total yang sudah terisi digit pertama. */
  var estManualAwal = '';

  var M = {
    view: 'home',        // home | list | form | detail | money | calc
    tab: 'cashflow',     // cashflow | bank
    homeTab: 'cashflow', // cashflow | transaksi
    homeOpenDay: '',     // YYYY-MM-DD tanggal yang sedang dibuka di tab Transaksi
    editing: null,       // id nota saat edit
    draft: null,         // isian form
    lock: false,         // kunci tombol Simpan saat proses berjalan
    settings: null,
    list: [],
    current: null,
    search: '',
    filter: 'all',       // all | today | month | range
    status: '',          // filter status dari kartu status di Beranda
    from: '', to: ''
  };

  /*
     Status & jenis kunci diambil dari mesin data lokal (mascim-local.js)
     supaya hanya ada satu daftar kebenaran. Kalau modul lokal belum termuat,
     dipakai daftar cadangan yang sama persis.
  */
  var L = w.MascimLocal || {};
  // "Return": unit sudah diambil pelanggan lalu kembali karena trouble
  // dalam masa garansi. Status ini aktif, bukan final.
  var SERVICE_STATUSES = L.SERVICE_STATUSES ||
    ['Progress', 'Done', 'Done Diambil', 'Cancel', 'Cancel Diambil', 'Nggandul', 'Return', 'Return Diambil'];
  var PAYMENT_STATUSES = ['Belum Bayar', 'DP', 'Lunas'];
  // "Pola" sengaja tidak ada: underpin garis/coratnya tidak berfungsi,
  // jadi jenis kunci itu dihapus supaya tidak dipilih.
  var LOCK_TYPES = L.LOCK_TYPES || ['Tanpa Kunci', 'PIN', 'Password'];
  // Sparepart selalu memakai Dana Bank, jadi tidak ada pilihan sumber dana.

  var isNggandulStatus = (L && L.isNggandulStatus) || function (s) {
    return ['Progress', 'Done', 'Cancel', 'Return'].indexOf(s) >= 0;
  };

  // Pilihan status yang VALID saat mengubah status (dropdown konteks).
  // Dibaca dari mesin data supaya aturan UI dan aturan penyimpanan tidak
  // pernah berbeda: hanya status yang masuk akal secara bisnis yang ditawarkan.
  var STATUS_TRANS = L.STATUS_TRANS || {
    'Progress': ['Done', 'Cancel'],
    'Done': ['Done Diambil', 'Cancel'],
    'Cancel': ['Cancel Diambil'],
    // Dari "Done Diambil" tersedia Return dan Done (antisipasi kesalahan data/biaya).
    'Done Diambil': ['Done', 'Return'],
    'Cancel Diambil': [],
    'Return': ['Done', 'Done Diambil', 'Return Diambil'],
    'Return Diambil': [],
    'Nggandul': ['Progress', 'Done', 'Done Diambil', 'Cancel Diambil']
  };
  // Garansi & metode pembayaran juga ikut dari mesin data.
  var WARRANTY_OPTIONS = L.WARRANTY_OPTIONS || ['30 Hari', '60 Hari', 'Non Garansi'];
  var PAYMENT_METHODS = L.PAYMENT_METHODS || ['Tunai', 'Qriss', 'Campuran (Tunai dan Qriss)'];
  var INITIAL_STATUS = L.INITIAL_STATUS || 'Progress';

  /* ---------------- util ---------------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  /* Pengaman: satu elemen hilang tidak boleh mematikan semua tombol lain.
     Semua pemanggilan addEventListener pada elemen tunggal memakai ini. */
  function on(sel, ev, fn, root) {
    var el = $(sel, root);
    if (!el) return false;
    try { el.addEventListener(ev, fn); } catch (e) { return false; }
    return true;
  }
  function onAll(sel, ev, fn, root) {
    var list = $$(sel, root);
    for (var i = 0; i < list.length; i++) {
      try { list[i].addEventListener(ev, fn); } catch (e) { /* abaikan satu elemen */ }
    }
    return list.length;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function rupiah(n) {
    return Math.round(Number(n) || 0).toLocaleString('id-ID');
  }
  function ringkas(n) {
    n = Math.round(Number(n) || 0);
    if (Math.abs(n) >= 1000000000) return (n / 1000000000).toFixed(1).replace('.0', '') + ' M';
    if (Math.abs(n) >= 1000000) return (n / 1000000).toFixed(1).replace('.0', '') + ' jt';
    if (Math.abs(n) >= 1000) return Math.round(n / 1000) + ' rb';
    return String(n);
  }
  function tgl(iso) {
    if (!iso) return '-';
    var d = new Date(iso);
    if (isNaN(d)) return '-';
    return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  function tglJam(iso) {
    if (!iso) return '-';
    var d = new Date(iso);
    if (isNaN(d)) return '-';
    return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) +
      ' ' + d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  }
  function hariIni() { return (w.Store && w.Store.todayStr) ? w.Store.todayStr() : new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10); }
  function bulanIni() { return hariIni().slice(0, 8) + '01'; }
  function toWibYMD(raw) {
    var s = String(raw || '');
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    var ms = Date.parse(s);
    if (isNaN(ms)) return s.slice(0, 10);
    return new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
  }
  function ymBounds(ym) {
    var clean = (ym && /^\d{4}-\d{2}$/.test(ym)) ? ym : hariIni().slice(0, 7);
    var p = clean.split('-');
    var lastDay = new Date(Date.UTC(parseInt(p[0], 10), parseInt(p[1], 10), 0)).getUTCDate();
    return { from: clean + '-01', to: clean + '-' + String(lastDay).padStart(2, '0') };
  }
  function oneMonthAgoYMD(todayStr) {
    var p = String(todayStr || hariIni()).split('-');
    var y = parseInt(p[0], 10);
    var m = parseInt(p[1], 10);
    var d = parseInt(p[2], 10);
    var targetM = m - 1;
    var targetY = y;
    if (targetM < 1) { targetM = 12; targetY -= 1; }
    var maxDay = new Date(Date.UTC(targetY, targetM, 0)).getUTCDate();
    var targetD = Math.min(d, maxDay);
    return targetY + '-' + String(targetM).padStart(2, '0') + '-' + String(targetD).padStart(2, '0');
  }
  function ymOf(dateStr) { return String(dateStr || hariIni()).slice(0, 7); }
  function monthLabel(ym) {
    if (w.Store && w.Store.monthLabel) return w.Store.monthLabel(ym);
    var d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1));
    if (isNaN(d)) return ym;
    return d.toLocaleDateString('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  function shiftMonth(ym, delta) {
    if (w.Store && w.Store.shiftMonth) return w.Store.shiftMonth(ym, delta);
    var d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + delta, 1));
    if (isNaN(d)) return ym;
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
  }
  function toast(msg) { if (w.App && w.App.toast) w.App.toast(msg); }

  /* ------------------------------------------------------------
     Keypad Kalkulator Cerdas Modal Bawaan (Universal untuk Mas Cim)
     Sesuai keypad #txKeypad & w.smartCalc bawaan
  ------------------------------------------------------------ */
  var _calcKeypadTarget = null;
  var _calcKeypadOnApply = null;
  var _calcKeypadStr = '0';

  function formatCalcExpr(str) {
    if (!str) return '0';
    var parts = String(str).split(/([+\-*/×÷−%])/);
    return parts.map(function (p) {
      if (p === '+' || p === '-' || p === '−') return ' ' + (p === '-' ? '−' : p) + ' ';
      if (p === '*' || p === '×') return ' × ';
      if (p === '/' || p === '÷') return ' ÷ ';
      if (p === '%') return '%';
      var num = Number(p);
      if (p && isFinite(num) && p.indexOf('.') === -1) {
        return rupiah(num).replace('Rp\u00a0', '');
      }
      return p;
    }).join('');
  }

  function getSmartCalcOverlay() {
    var ov = document.getElementById('mcCalcOverlay');
    if (ov) return ov;
    ov = document.createElement('div');
    ov.id = 'mcCalcOverlay';
    ov.className = 'mc-calc-overlay hidden';
    ov.innerHTML = '<div class="mc-calc-modal-box">' +
      '<div class="mc-calc-header">' +
        '<span class="mc-calc-title" id="mcCalcTitle">Kalkulator Cerdas</span>' +
        '<button type="button" class="mc-calc-close" id="mcCalcClose" aria-label="Tutup">\u2715</button>' +
      '</div>' +
      '<div class="mc-calc-screen">' +
        '<div class="mc-calc-expr" id="mcCalcExpr">0</div>' +
        '<div class="mc-calc-preview" id="mcCalcPreview">= Rp 0</div>' +
      '</div>' +
      '<div class="keypad mc-calc-keypad" id="mcSmartKeypad">' +
        '<button type="button" class="key key-fn" data-k="c">C</button>' +
        '<button type="button" class="key key-op" data-k="/">÷</button>' +
        '<button type="button" class="key key-op" data-k="*">×</button>' +
        '<button type="button" class="key key-del" data-k="del" aria-label="Hapus">' +
          '<svg class="key-del-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"></path>' +
            '<line x1="18" y1="9" x2="12" y2="15"></line>' +
            '<line x1="12" y1="9" x2="18" y2="15"></line>' +
          '</svg>' +
        '</button>' +
        '<button type="button" class="key" data-k="7">7</button>' +
        '<button type="button" class="key" data-k="8">8</button>' +
        '<button type="button" class="key" data-k="9">9</button>' +
        '<button type="button" class="key key-op" data-k="-">−</button>' +
        '<button type="button" class="key" data-k="4">4</button>' +
        '<button type="button" class="key" data-k="5">5</button>' +
        '<button type="button" class="key" data-k="6">6</button>' +
        '<button type="button" class="key key-op" data-k="+">+</button>' +
        '<button type="button" class="key" data-k="1">1</button>' +
        '<button type="button" class="key" data-k="2">2</button>' +
        '<button type="button" class="key" data-k="3">3</button>' +
        '<button type="button" class="key key-ok" data-k="ok" aria-label="Simpan">' +
          '<svg class="key-arrow-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
            '<polyline points="9 18 15 12 9 6"></polyline>' +
          '</svg>' +
        '</button>' +
        '<button type="button" class="key" data-k="0">0</button>' +
        '<button type="button" class="key" data-k="000">000</button>' +
        '<button type="button" class="key key-op" data-k="%">%</button>' +
      '</div>' +
    '</div>';
    document.body.appendChild(ov);

    ov.addEventListener('click', function (e) {
      if (e.target === ov) closeSmartCalcKeypad();
    });
    var closeBtn = ov.querySelector('#mcCalcClose');
    if (closeBtn) closeBtn.addEventListener('click', closeSmartCalcKeypad);

    var kp = ov.querySelector('#mcSmartKeypad');
    if (kp) {
      kp.addEventListener('click', function (e) {
        var b = e.target.closest('[data-k]');
        if (b) pressCalcKey(b.dataset.k);
      });
    }
    return ov;
  }

  function renderCalcScreen() {
    var exprEl = document.getElementById('mcCalcExpr');
    var prevEl = document.getElementById('mcCalcPreview');
    if (!exprEl || !prevEl) return;
    exprEl.textContent = formatCalcExpr(_calcKeypadStr);
    var val = (w.smartCalc ? w.smartCalc(_calcKeypadStr) : parseInt(String(_calcKeypadStr).replace(/\D/g, ''), 10)) || 0;
    prevEl.textContent = '= Rp ' + rupiah(val);
  }

  function pressCalcKey(k) {
    if (k === 'c') {
      _calcKeypadStr = '0';
    } else if (k === 'del') {
      if (_calcKeypadStr.length > 1) {
        _calcKeypadStr = _calcKeypadStr.slice(0, -1);
      } else {
        _calcKeypadStr = '0';
      }
    } else if (k === 'ok') {
      var finalVal = (w.smartCalc ? w.smartCalc(_calcKeypadStr) : parseInt(String(_calcKeypadStr).replace(/\D/g, ''), 10)) || 0;
      if (_calcKeypadTarget) {
        _calcKeypadTarget.value = String(finalVal);
        _calcKeypadTarget.dispatchEvent(new Event('input', { bubbles: true }));
        _calcKeypadTarget.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (typeof _calcKeypadOnApply === 'function') {
        _calcKeypadOnApply(finalVal);
      }
      if (w.TG && w.TG.haptic) w.TG.haptic('success');
      closeSmartCalcKeypad();
      return;
    } else if (k === '000') {
      if (_calcKeypadStr !== '0' && _calcKeypadStr !== '') {
        _calcKeypadStr += '000';
      }
    } else if (k === '+' || k === '-' || k === '*' || k === '/' || k === '%') {
      var lastChar = _calcKeypadStr.slice(-1);
      if (['+', '-', '*', '/'].indexOf(lastChar) >= 0) {
        _calcKeypadStr = _calcKeypadStr.slice(0, -1) + k;
      } else {
        _calcKeypadStr += k;
      }
    } else {
      // Digit 0-9
      if (_calcKeypadStr === '0') {
        _calcKeypadStr = k;
      } else {
        _calcKeypadStr += k;
      }
    }
    renderCalcScreen();
    if (w.TG && w.TG.haptic) w.TG.haptic('select');
  }

  function openSmartCalcKeypad(options) {
    options = options || {};
    var ov = getSmartCalcOverlay();
    var titleEl = ov.querySelector('#mcCalcTitle');
    if (titleEl) titleEl.textContent = options.title || 'Kalkulator Cerdas';

    _calcKeypadTarget = options.target || null;
    _calcKeypadOnApply = options.onApply || null;

    var init = options.initialValue;
    if (init == null && _calcKeypadTarget) init = _calcKeypadTarget.value;
    var rawStr = String(init || '').trim();
    _calcKeypadStr = rawStr ? rawStr : '0';

    renderCalcScreen();
    ov.classList.remove('hidden');
    if (w.TG && w.TG.haptic) w.TG.haptic('impact');
  }

  function closeSmartCalcKeypad() {
    var ov = document.getElementById('mcCalcOverlay');
    if (ov) ov.classList.add('hidden');
    _calcKeypadTarget = null;
    _calcKeypadOnApply = null;
  }

  function smartVal(raw) {
    if (raw == null) return 0;
    if (w.smartCalc) return w.smartCalc(raw);
    return parseInt(String(raw).replace(/\D/g, ''), 10) || 0;
  }

  function setupSmartCalcInput(inputEl, title, onApply) {
    if (!inputEl) return;
    inputEl.addEventListener('blur', function () {
      var val = smartVal(inputEl.value);
      inputEl.value = val ? String(val) : '';
      if (typeof onApply === 'function') onApply(val);
    });
    var parent = inputEl.closest('.mc-calc-field');
    if (parent) {
      var btn = parent.querySelector('.mc-btn-calc');
      if (btn && !btn.dataset.calcBound) {
        btn.dataset.calcBound = '1';
        btn.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          openSmartCalcKeypad({
            title: title || 'Kalkulator Cerdas',
            target: inputEl,
            initialValue: inputEl.value,
            onApply: onApply
          });
        });
      }
    }
  }

  /** Ambil screen modul, atau buat bila belum ada. */
  function screen() { return $('#mcScreen'); }

  function setBar(sub) {
    var el = $('#mcBarSub');
    if (el) el.textContent = sub;
  }

  var _bbResizeHandler = null;
  var _bbSyncTimers = [];

  function clearBBTimers() {
    while (_bbSyncTimers.length) {
      clearTimeout(_bbSyncTimers.pop());
    }
  }

  function updateBBOrientation() {
    var mc = document.getElementById('mc');
    var root = document.documentElement;
    var active = document.body.classList.contains('mc-bb-active') && M.view === 'list';
    if (!active) {
      document.body.classList.remove('mc-bb-rotated-css');
      if (mc) {
        mc.classList.remove('mc-bb-rotated');
        mc.classList.remove('mc-bb-rotated-css');
      }
      if (root && root.style) {
        root.style.removeProperty('--mc-bb-w');
        root.style.removeProperty('--mc-bb-h');
      }
      M.bbRotated = false;
      return;
    }

    var vv = window.visualViewport;
    var vw = Math.round((vv && vv.width) || window.innerWidth || document.documentElement.clientWidth || 0);
    var vh = Math.round((vv && vv.height) || window.innerHeight || document.documentElement.clientHeight || 0);
    var needRotate = (vw > 0 && vh > 0 && vh > vw);

    if (needRotate) {
      if (root && root.style) {
        root.style.setProperty('--mc-bb-w', vh + 'px');
        root.style.setProperty('--mc-bb-h', vw + 'px');
      }
      document.body.classList.add('mc-bb-rotated-css');
      if (mc) {
        mc.classList.add('mc-bb-rotated');
        mc.classList.add('mc-bb-rotated-css');
      }
      M.bbRotated = true;
    } else {
      if (root && root.style) {
        root.style.removeProperty('--mc-bb-w');
        root.style.removeProperty('--mc-bb-h');
      }
      document.body.classList.remove('mc-bb-rotated-css');
      if (mc) {
        mc.classList.remove('mc-bb-rotated');
        mc.classList.remove('mc-bb-rotated-css');
      }
      M.bbRotated = false;
    }
  }

  function triggerNativeFullscreen() {
    // 1. Telegram WebApp Fullscreen & Colors
    try {
      if (window.Telegram && window.Telegram.WebApp) {
        var twa = window.Telegram.WebApp;
        var hasVer = function (v) {
          return typeof twa.isVersionAtLeast === 'function' && twa.isVersionAtLeast(v);
        };
        if (twa.expand) twa.expand();
        if (twa.requestFullscreen && hasVer('8.0')) {
          try { twa.requestFullscreen(); } catch (eRfs) {}
        }
        if (twa.unlockOrientation && hasVer('8.0')) {
          try { twa.unlockOrientation(); } catch (eUo) {}
        }
        if (twa.setHeaderColor && hasVer('6.1')) {
          try { twa.setHeaderColor('#080c1d'); } catch (eShc) {}
        }
        if (twa.setBackgroundColor && hasVer('6.1')) {
          try { twa.setBackgroundColor('#080c1d'); } catch (eSbc) {}
        }
        if (twa.setBottomBarColor && hasVer('7.10')) {
          try { twa.setBottomBarColor('#080c1d'); } catch (eSbbc) {}
        }
        if (twa.disableVerticalSwipes && hasVer('7.7')) {
          try { twa.disableVerticalSwipes(); } catch (eDvs) {}
        }
      }
    } catch (eTg) {}

    // 2. HTML5 Fullscreen API pada element document.documentElement atau #mc
    try {
      var targetEl = document.documentElement || document.body;
      var rfs = targetEl.requestFullscreen ||
                targetEl.webkitRequestFullscreen ||
                targetEl.mozRequestFullScreen ||
                targetEl.msRequestFullscreen;
      if (rfs && !document.fullscreenElement && !document.webkitFullscreenElement) {
        var p = rfs.call(targetEl);
        if (p && p.catch) p.catch(function () {});
      }
    } catch (eFs) {}

    // 3. Screen orientation lock landscape jika didukung browser
    try {
      if (window.screen && window.screen.orientation && window.screen.orientation.lock) {
        var pOri = window.screen.orientation.lock('landscape');
        if (pOri && pOri.catch) pOri.catch(function () {});
      }
    } catch (eOr) {}
  }

  function enterLandscape() {
    // Mode Buku Besar: aktifkan view Buku Besar Fullscreen Lanskap
    document.documentElement.classList.add('mc-bb-active');
    document.body.classList.add('mc-bb-active');
    var mc = document.getElementById('mc');
    if (mc) mc.classList.add('mc-landscape');

    // Tampilkan tombol Back bawaan Telegram agar navigasi alami berjalan
    try {
      var twaBb = window.Telegram && window.Telegram.WebApp;
      if (twaBb && twaBb.BackButton &&
          typeof twaBb.isVersionAtLeast === 'function' && twaBb.isVersionAtLeast('6.1')) {
        twaBb.BackButton.show();
        twaBb.BackButton.onClick(back);
      }
    } catch (eB) {}

    if (!_bbResizeHandler) {
      _bbResizeHandler = function () { updateBBOrientation(); };
      window.addEventListener('resize', _bbResizeHandler);
      window.addEventListener('orientationchange', _bbResizeHandler);
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', _bbResizeHandler);
      }
    }

    triggerNativeFullscreen();
    updateBBOrientation();
    clearBBTimers();
    _bbSyncTimers.push(setTimeout(updateBBOrientation, 120));
    _bbSyncTimers.push(setTimeout(updateBBOrientation, 380));
  }

  function exitLandscape() {
    clearBBTimers();
    if (_bbResizeHandler) {
      window.removeEventListener('resize', _bbResizeHandler);
      window.removeEventListener('orientationchange', _bbResizeHandler);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', _bbResizeHandler);
      }
      _bbResizeHandler = null;
    }
    if (document.documentElement && document.documentElement.style) {
      document.documentElement.style.removeProperty('--mc-bb-w');
      document.documentElement.style.removeProperty('--mc-bb-h');
    }
    document.documentElement.classList.remove('mc-bb-active');
    document.body.classList.remove('mc-bb-active');
    document.body.classList.remove('mc-bb-rotated-css');
    var mc = document.getElementById('mc');
    if (mc) {
      mc.classList.remove('mc-landscape');
      mc.classList.remove('mc-bb-rotated');
      mc.classList.remove('mc-bb-rotated-css');
    }
    M.bbRotated = false;

    try {
      var twaBbExit = window.Telegram && window.Telegram.WebApp;
      if (twaBbExit && twaBbExit.BackButton &&
          typeof twaBbExit.isVersionAtLeast === 'function' && twaBbExit.isVersionAtLeast('6.1')) {
        twaBbExit.BackButton.hide();
        twaBbExit.BackButton.offClick(back);
      }
    } catch (eB) {}


    try {
      if (window.Telegram && window.Telegram.WebApp) {
        var twa = window.Telegram.WebApp;
        var hasVer = function (v) {
          return typeof twa.isVersionAtLeast === 'function' && twa.isVersionAtLeast(v);
        };
        if (twa.enableVerticalSwipes && hasVer('7.7')) twa.enableVerticalSwipes();
        if (twa.exitFullscreen && hasVer('8.0')) {
          try { twa.exitFullscreen(); } catch (eEfs) {}
        }
        if (twa.setHeaderColor && hasVer('6.1')) {
          try { twa.setHeaderColor('bg_color'); } catch (eShc) {}
        }
        if (twa.setBackgroundColor && hasVer('6.1')) {
          try { twa.setBackgroundColor('bg_color'); } catch (eSbc) {}
        }
        if (twa.unlockOrientation && hasVer('8.0')) {
          try { twa.unlockOrientation(); } catch (eUo) {}
        }
      }
    } catch (eTg) {}

    try {
      var efs = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
      if (efs && (document.fullscreenElement || document.webkitFullscreenElement)) {
        var pe = efs.call(document);
        if (pe && pe.catch) pe.catch(function () {});
      }
    } catch (eFs) {}

    try {
      if (window.screen && window.screen.orientation && window.screen.orientation.unlock) {
        window.screen.orientation.unlock();
      }
    } catch (eOr) {}
  }

  function restoreCalcDom() {
    var pane = document.getElementById('ronceTab-servis');
    var ronceApp = document.getElementById('ronceApp');
    if (!pane || !ronceApp) return;
    if (pane.parentElement !== ronceApp) {
      var afterRonce = document.getElementById('kalkPane-ronce');
      if (afterRonce && afterRonce.parentNode === ronceApp) {
        ronceApp.insertBefore(pane, afterRonce.nextSibling);
      } else {
        ronceApp.appendChild(pane);
      }
    }
    if (w.RonceUI && typeof w.RonceUI.renderMainTab === 'function' && w.App && w.App.view === 'ronce') {
      w.RonceUI.renderMainTab();
    } else {
      pane.hidden = true;
    }
  }

  function renderCalc(s) {
    setBar('Kalkulator Servis');
    s.innerHTML = '<div class="mc-pad mc-calc-host" id="mcCalcHost"></div>';
    var host = document.getElementById('mcCalcHost');
    var pane = document.getElementById('ronceTab-servis');
    if (!host || !pane) {
      if (host) host.innerHTML = '<p class="mc-empty">Kalkulator Servis tidak tersedia.</p>';
      return;
    }
    host.appendChild(pane);
    pane.hidden = false;
    if (w.CalcUI && typeof w.CalcUI.renderList === 'function') {
      try { w.CalcUI.renderList(); } catch (eCalc) {}
    }
  }

  function render() {
    var s = screen();
    if (!s) return;
    restoreCalcDom();
    if (M.view === 'list') {
      enterLandscape();
      renderList(s);
    } else {
      exitLandscape();
      if (M.view === 'home') renderHome(s);
      else if (M.view === 'form') renderForm(s);
      else if (M.view === 'detail') renderDetail(s);
      else if (M.view === 'money') renderMoney(s);
      else if (M.view === 'calc') renderCalc(s);
    }
  }

  /* =========================================================
     BERANDA — ringkasan + sabuk + cashflow menyatu
     ========================================================= */
  function renderHome(s) {
    setBar('Beranda');
    var d = M.dash;
    if (!d) { s.innerHTML = skeleton(); return; }

    var saldoBulanIni = (d.saldoCashflowBulanIni != null) ? d.saldoCashflowBulanIni : (d.saldoCashflow != null ? d.saldoCashflow : 0);
    var saldoAkumulasi = (d.saldoCashflowTotal != null) ? d.saldoCashflowTotal : saldoBulanIni;
    var ymCurrent = M.dashYM || d.ym || ymOf(hariIni());
    var numStats = 5 + (d.returnCount > 0 ? 1 : 0) + (d.returnDiambilCount > 0 ? 1 : 0);
    var statsClass = 'mc-stats' + (numStats === 6 ? ' cols-6' : (numStats >= 7 ? ' cols-7' : ''));

    s.innerHTML =
      '<div class="mc-pad">' +
        // Hero Card Saldo Cashflow dengan filter bulan
        '<div class="mc-hero" style="padding:12px 14px;">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">' +
            '<div style="display:flex;align-items:center;gap:8px;">' +
              '<button id="dashPrevMonth" class="icon-btn sm" aria-label="Bulan Sebelumnya" style="width:32px;height:32px;font-size:18px;background:#1f2824;border:1px solid #2c3a34;border-radius:8px;color:#e8f0ec;cursor:pointer;">‹</button>' +
              '<div>' +
                '<strong id="dashMonthLabel" style="font-size:14px;font-weight:750;display:block;line-height:1.2;color:#e8f0ec;">' + esc(monthLabel(ymCurrent)) + '</strong>' +
                '<strong id="dashMonthNet" class="' + (saldoBulanIni >= 0 ? 'pos' : 'neg') + '" style="font-size:16px;font-weight:800;display:block;line-height:1.2;margin-top:3px;">' + rupiah(saldoBulanIni) + '</strong>' +
                '<span style="font-size:9.5px;color:#8fa39a;display:block;">Saldo Cashflow Bulan Ini</span>' +
              '</div>' +
              '<button id="dashNextMonth" class="icon-btn sm" aria-label="Bulan Berikutnya" style="width:32px;height:32px;font-size:18px;background:#1f2824;border:1px solid #2c3a34;border-radius:8px;color:#e8f0ec;cursor:pointer;">›</button>' +
            '</div>' +
            '<div style="text-align:right;">' +
              '<span style="font-size:10px;color:#8fa39a;text-transform:uppercase;letter-spacing:.5px;display:block;">Total Saldo Akumulasi</span>' +
              '<strong id="dashTotalAvail" class="' + (saldoAkumulasi >= 0 ? 'pos' : 'neg') + '" style="font-size:16.5px;font-weight:800;display:block;line-height:1.2;">' + rupiah(saldoAkumulasi) + '</strong>' +
              '<div class="mc-hero-sub" style="margin-top:3px;font-size:11px;">Dana Bank: ' + rupiah(d.saldoBank || 0) + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="' + statsClass + '">' + statusCards(d) + '</div>' +

        '<div class="mc-nggwrap">' + nggantungCard(d) + '</div>' +

        '<div class="mc-nav mc-kr-belt" role="navigation" aria-label="Menu utama Mas Cim">' +
          '<button type="button" class="mc-kr-wing mc-kr-left" data-mv="list" data-status="">' +
            '<span class="mc-kr-buckle-in">' +
              '<b>Buku Besar</b>' +
              '<span>Daftar &amp; pencarian</span>' +
            '</span>' +
          '</button>' +
          '<div class="mc-kr-driver">' +
            '<span class="mc-kr-top-red" aria-hidden="true"></span>' +
            '<span class="mc-kr-top-tabs" aria-hidden="true"><i class="k"></i><i class="w"></i><i class="r"></i><i class="y"></i></span>' +
            '<span class="mc-kr-side-l" aria-hidden="true">' +
              '<span class="mc-kr-eq"><i></i><i></i><i></i><i></i></span>' +
              '<i class="bluedot"></i>' +
            '</span>' +
            '<span class="mc-kr-side-r" aria-hidden="true"><i class="reddot"></i><i class="grndial"></i></span>' +
            '<button type="button" class="mc-nav-input mc-kr-core" data-mv="form" aria-label="Tambah Servis" title="Input / Tambah Servis">' +
              '<svg class="mc-kr-turbine" viewBox="0 0 100 100" aria-hidden="true">' +
                '<defs>' +
                  '<radialGradient id="krCoreGrad" cx="50%" cy="50%" r="52%">' +
                    '<stop offset="0%" stop-color="#ff453a"/>' +
                    '<stop offset="52%" stop-color="#dc0428"/>' +
                    '<stop offset="88%" stop-color="#8b0000"/>' +
                    '<stop offset="100%" stop-color="#450a0a"/>' +
                  '</radialGradient>' +
                '</defs>' +
                '<circle cx="50" cy="50" r="47" fill="url(#krCoreGrad)"/>' +
                '<g stroke="rgba(255,190,190,0.22)" stroke-width="1" fill="none">' +
                  '<circle cx="50" cy="50" r="14"/><circle cx="50" cy="50" r="24"/><circle cx="50" cy="50" r="34"/><circle cx="50" cy="50" r="43"/>' +
                '</g>' +
                '<g stroke="rgba(35,0,0,0.58)" stroke-width="1.6" fill="none">' +
                  '<path d="M50 3V97M3 50H97M16.8 16.8L83.2 83.2M83.2 16.8L16.8 83.2M27 7L73 93M7 27L93 73M73 7L27 93M93 27L7 73"/>' +
                '</g>' +
                '<circle cx="50" cy="50" r="8" fill="rgba(255,95,86,0.75)"/>' +
              '</svg>' +
            '</button>' +
          '</div>' +
          '<button type="button" class="mc-kr-wing mc-kr-right" data-mv="calc">' +
            '<span class="mc-kr-buckle-in">' +
              '<b>Kalkulator</b>' +
              '<span>Harga servis</span>' +
            '</span>' +
          '</button>' +
        '</div>' +

        (function () {
          var activeHomeTab = (M.homeTab === 'transaksi') ? 'transaksi' : 'cashflow';
          var icoCash = '<svg class="mc-htab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/></svg>';
          var icoTx = '<svg class="mc-htab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 17v-4M12 17v-6M15 17v-2"/></svg>';
          var icoOut = '<svg class="mc-htab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4M8.5 7.5L12 4l3.5 3.5"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>';
          return '<div class="mc-folder-wrap">' +
            '<div class="mc-home-tabs" role="tablist" aria-label="Menu Beranda Mas Cim">' +
              '<button type="button" class="mc-htab mc-htab-1' + (activeHomeTab === 'cashflow' ? ' on' : '') + '" data-mc-htab="cashflow" role="tab" aria-selected="' + (activeHomeTab === 'cashflow' ? 'true' : 'false') + '">' +
                icoCash + '<span class="mc-htab-lbl">Cashflow</span>' +
              '</button>' +
              '<button type="button" class="mc-htab mc-htab-2' + (activeHomeTab === 'transaksi' ? ' on' : '') + '" data-mc-htab="transaksi" role="tab" aria-selected="' + (activeHomeTab === 'transaksi' ? 'true' : 'false') + '">' +
                icoTx + '<span class="mc-htab-lbl">Transaksi</span>' +
              '</button>' +
              '<button type="button" class="mc-htab mc-htab-3 mc-htab-act" id="cfAdd">' +
                icoOut + '<span class="mc-htab-lbl">Out/Modal/Tool</span>' +
              '</button>' +
            '</div>' +
            '<div class="mc-cf-embed">' +
              (activeHomeTab === 'transaksi'
                ? renderDailyTxListHtml(M.cf)
                : renderCashflowSectionHtml(M.cf, { showList: false, showAddBtn: false })) +
            '</div>' +
          '</div>';
        })() +
      '</div>';

    bindMoney();
  }

  /* ------------------------------------------------------------------
     Area pola 3x3.

     Menyimpan koordinat titik yang BENAR-BENAR disentuh jarinya, jadi pola
     hanya bisa dibuka dengan coretan yang sama. Grid 3x3 dipakai hanya
     sebagai alat bantu visual + penangkap titik; yang dibandingkan
     nanti adalah jarak antar titik (lihat matchPattern di mesin data).
  ------------------------------------------------------------------ */
  function patternPad(value, ro) {
    var saved = (window.MascimLocal && MascimLocal.parsePattern) ? MascimLocal.parsePattern(value || '') : [];
    var dots = '';
    for (var i = 0; i < 9; i++) dots += '<i class="mc-pdot" data-dot="' + i + '"></i>';
    /* `ro` (read-only) dipakai layar detail: pola hanya DILIHAT, tidak bisa
       digambar ulang dan tidak perlu tombol simpan. Dulu tombol "Simpan Pola"
       ikut tampil di sana dan hanya memakan tempat (keluhan Alima). */
    return '<div class="mc-pat-wrap' + (ro ? ' ro' : '') + '">' +
      '<input type="hidden" id="fPatSecret" value="' + esc(value || '') + '">' +
      '<div class="mc-pat" id="fPat" role="group" aria-label="Area pola">' +
        '<svg class="mc-pcanvas" id="fPatLine" viewBox="0 0 100 100" preserveAspectRatio="none"></svg>' +
        '<div class="mc-pgrid">' + dots + '</div>' +
        (ro ? '' : '<div class="mc-phint" id="fPatHint">Ketuk lalu tarik untuk menggambar pola</div>') +
      '</div>' +
      (ro ? '' : '<button type="button" class="mc-locksave" id="fPatSave" aria-label="Simpan pola">\u{1F4BE}</button>') +
    '</div>';
  }

  /**
     Pasang perekam pola pada area #fPat. Pointer dipakai (bukan touch/ mouse)
     supaya tetap jalan di HP maupun di browser desktop.
  */
  function bindPatternPad(secretOut) {
    // Area pola dicari dari INDUK input tersembunyinya, bukan dari seluruh
    // dokumen. Area uji di halaman Data memakai kode yang sama seperti
    // form, jadi keduanya bisa hidup berdampingan; pencarian global akan
    // terpasang ke area yang salah.
    var wrap = secretOut ? secretOut.parentNode : null;
    var pad = wrap ? wrap.querySelector('.mc-pat')
                   : document.getElementById('fPat');
    if (!pad) return;
    var line = pad.querySelector('.mc-pcanvas');
    var hint = pad.querySelector('.mc-phint');
    if (!line) return;
    var grid = pad.querySelector('.mc-pgrid');
    var nodeList = pad.querySelectorAll('.mc-dot, .mc-pdot');
    var tracing = false, pts = [], drawn = [];

    function rect() { return grid.getBoundingClientRect(); }
    function clearLine() {
      line.innerHTML = '';
      for (var i = 0; i < nodeList.length; i++) nodeList[i].classList.remove('on', 'hit');
    }
    function drawLine() {
      if (pts.length < 2) { line.innerHTML = ''; return; }
      var r = rect();
      if (!r.width || !r.height) return;
      var d = '';
      for (var i = 0; i < pts.length; i++) {
        var x = ((pts[i].x - r.left) / r.width) * 100;
        var y = ((pts[i].y - r.top) / r.height) * 100;
        d += (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2) + ' ';
      }
      line.innerHTML = '<path d="' + d + '" fill="none" stroke="currentColor" stroke-width="2.5" ' +
        'stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>';
    }
    function light(idx) {
      var el = pad.querySelector('[data-dot="' + idx + '"]');
      if (el) el.classList.add('hit');
    }
    // Titik terdekat dalam radius wajar -> dianggap menyentuh titik pola.
    function nearest(cx, cy) {
      var r = rect();
      if (!r.width) return -1;
      var radius = Math.max(r.width, r.height) * 0.13;
      var best = -1, bestD = radius;
      nodeList.forEach(function (el, i) {
        var b = el.getBoundingClientRect();
        var dx = (b.left + b.width / 2) - cx, dy = (b.top + b.height / 2) - cy;
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d < bestD) { bestD = d; best = i; }
      });
      return best;
    }
    function down(ev) {
      ev.preventDefault();
      tracing = true; pts = []; drawn = [];
      clearLine();
      var r = rect();
      pts.push({ x: ev.clientX, y: ev.clientY });
      var n = nearest(ev.clientX, ev.clientY);
      if (n >= 0) { drawn.push(n); light(n); }
      if (hint) hint.textContent = 'Lanjutkan sampai pola selesai';
      try { pad.setPointerCapture(ev.pointerId); } catch (e) { /* abaikan */ }
    }
    function move(ev) {
      if (!tracing) return;
      ev.preventDefault();
      var last = pts[pts.length - 1];
      // Jarak antar titik Sampling supaya jalan tetap halus di HP.
      if (last && Math.abs(ev.clientX - last.x) + Math.abs(ev.clientY - last.y) < 4) return;
      pts.push({ x: ev.clientX, y: ev.clientY });
      var n = nearest(ev.clientX, ev.clientY);
      if (n >= 0 && drawn.indexOf(n) < 0) { drawn.push(n); light(n); }
      drawLine();
    }
    function selesai() {
      pad.dispatchEvent(new Event('patternchange'));
    }
    function up() {
      if (!tracing) return;
      tracing = false;
      if (!drawn.length) { clearLine(); if (hint) hint.textContent = 'Ketuk lalu tarik untuk menggambar pola'; return; }
      // Simpan sebagai koordinat ternormalisasi 0..1 milik tiap titik.
      var out = [];
      for (var i = 0; i < drawn.length; i++) {
        var el = pad.querySelector('[data-dot="' + drawn[i] + '"]');
        var b = el.getBoundingClientRect();
        var r = rect();
        out.push((((b.left + b.width / 2) - r.left) / r.width).toFixed(4) + ',' +
                 (((b.top + b.height / 2) - r.top) / r.height).toFixed(4));
      }
      if (secretOut) secretOut.value = out.join(';');
      // Beri tahu bagian luar. Tanpa event ini, draft tidak pernah ikut
      // terisi dan pola yang digambar hilang saat form disimpan.
      selesai();
    }
    // Listener sentuh di beberapa WebView Treats sebagai pasif secara
    // default, sehingga preventDefault diabaikan dan gesture browser
    // membatalkan pointer di tengah jalan.
    pad.addEventListener('pointerdown', down, { passive: false });
    pad.addEventListener('pointermove', move, { passive: false });
    pad.addEventListener('pointerup', up, { passive: false });
    pad.addEventListener('pointercancel', function () {
      // Dibatalkan bukan berarti gagal: selesaikan saja apa yang sudah
      // digambar, jangan hapus.
      tracing = false;
      if (drawn.length) selesai();
      else clearLine();
    }, { passive: false });
    clearLine();
  }

  /*
     Kartu status servis (6 status sesuai permintaan) + "Nggantung".
     Setiap kartu bisa diketuk untuk menyaring daftar servis.
  */
  // Tombol untuk MELEPAS filter status. Sebelumnya tidak ada sama sekali:
  // sekali menekan kartu Progress atau Nggandul, M.status terkunci dan
  // daftar selalu terfilter status itu. Menekan kartu lain tidak
  // menyelesaikannya, jadi satu-satunya jalan adalah menutup lalu
  // membuka ulang modul.
  function semuaStatusBtn() {
    var aktif = !M.status;
    return '<button class="mc-stat mc-semua' + (aktif ? ' on' : '') + '"' +
      ' data-mv="list" data-status="" aria-pressed="' + (aktif ? 'true' : 'false') +
      '" title="Tampilkan semua status, lepas penyaringan">' +
      '<b>&#8734;</b><span>Semua</span></button>';
  }

  function statusCards(d) {
    // Default 5 tombol: Progress, Done, Done Diambil, Cancel, Cancel Diambil.
    // Tombol Return dan Return Diambil HANYA muncul jika terjadi return saja (> 0).
    var items = [
      { k: 'Progress', n: d.proses || 0, tone: 'warn', desc: 'Unit baru masuk, masih dikerjakan teknisi' },
      { k: 'Done', n: d.selesai || 0, tone: 'ok', desc: 'Sudah selesai, belum diambil' },
      { k: 'Done Diambil', n: d.doneDiambil || 0, tone: 'ok2', desc: 'Sudah selesai dan sudah diambil' },
      { k: 'Cancel', n: d.cancel || 0, tone: 'neg', desc: 'Dibatalkan, belum diambil' },
      { k: 'Cancel Diambil', n: d.cancelDiambil || 0, tone: 'neg2', desc: 'Dibatalkan dan sudah diambil' }
    ];

    if (d.returnCount && d.returnCount > 0) {
      items.push({ k: 'Return', n: d.returnCount, tone: 'ret', desc: 'Unit retur dalam pengerjaan ulang' });
    }
    if (d.returnDiambilCount && d.returnDiambilCount > 0) {
      items.push({ k: 'Return Diambil', n: d.returnDiambilCount, tone: 'ret2', desc: 'Unit retur selesai dan sudah diambil' });
    }

    return items.map(function (s) {
      return '<button class="mc-stat ' + s.tone + '" data-mv="list" data-status="' + esc(s.k) +
        '" title="' + esc(s.k) + ' — ' + esc(s.desc) + '" aria-label="' + esc(s.k) + ': ' + s.n + '">' +
        '<b>' + s.n + '</b><span>' + esc(pendekStatus(s.k)) + '</span>' +
      '</button>';
    }).join('');
  }

  // Ringkas nama status supaya muat di kartu sempit tanpa terpotong.
  function pendekStatus(s) {
    return s === 'Done Diambil' ? 'Diambil'
      : (s === 'Cancel Diambil' ? 'C. Diambil'
        : (s === 'Return Diambil' ? 'R. Diambil'
        : (s === 'Return' ? 'Retur' : s)));
  }

  /*
     Kartu "Nggantung": jumlah akumulasi nota yang masih menggantung, yaitu
     Progress + Cancel + Done (+ Return jika ada). Warnanya ungu (lihat CSS) dan tetap seperti
     sebelumnya — hanya beda warna. Ketuk untuk menyaring daftar Nggandul.
  */
  function nggantungCard(d) {
    var total = d.nggantung || 0;
    var totalGarapan = d.totalGarapan != null
      ? d.totalGarapan
      : ((d.proses || 0) + (d.selesai || 0) + (d.doneDiambil || 0) +
         (d.cancel || 0) + (d.cancelDiambil || 0) +
         (d.returnCount || 0) + (d.returnDiambilCount || 0));
    var extraChips = '';
    if (d.returnCount && d.returnCount > 0) {
      extraChips += '<span class="mc-ngg-sub" data-mv="list" data-status="Return"><span>Retur</span><b class="mc-ngg-num ret">' + d.returnCount + '</b></span>';
    }
    if (d.returnDiambilCount && d.returnDiambilCount > 0) {
      extraChips += '<span class="mc-ngg-sub" data-mv="list" data-status="Return Diambil"><span>R. Diambil</span><b class="mc-ngg-num ret2">' + d.returnDiambilCount + '</b></span>';
    }
    return '<button type="button" class="mc-total-pool" data-mv="list" data-status=""' +
      ' aria-label="Total Garapan: ' + totalGarapan + ' nota">' +
      '<b>' + totalGarapan + '</b><span>Total Garapan</span>' +
    '</button>' +
    '<div class="mc-nggcnt' + (total ? ' on' : '') + '" data-mv="list" data-status="Nggandul"' +
      ' role="button" aria-label="Nggandul: ' + total + ' nota">' +
      '<div class="mc-nggcnt-l" data-mv="list" data-status="Nggandul"><b>' + total + '</b><span>Nggandul</span></div>' +
      '<div class="mc-nggcnt-r">' +
        '<span class="mc-ngg-sub" data-mv="list" data-status="Progress"><span>Progress</span><b class="mc-ngg-num warn">' + (d.proses || 0) + '</b></span>' +
        '<span class="mc-ngg-sub" data-mv="list" data-status="Done"><span>Done</span><b class="mc-ngg-num ok">' + (d.selesai || 0) + '</b></span>' +
        '<span class="mc-ngg-sub" data-mv="list" data-status="Cancel"><span>Cancel</span><b class="mc-ngg-num neg">' + (d.cancel || 0) + '</b></span>' +
        extraChips +
      '</div>' +
    '</div>';
  }

  // Catatan: kartu Dana Bank TIDAK lagi ada di Beranda modul ini. Dana Bank
  // dipindahkan ke Project Nava (lihat assets/js/nava-bank.js) karena itu alat
  // keuangan, bukan alat servis HP. Di Beranda modul hanya tampil ringkasan
  // kas masuk/keluar.

  function kpi(label, n, tone) {
    return '<div class="mc-kpi-i ' + tone + '"><b>' + n + '</b><span>' + label + '</span></div>';
  }

  function skeleton() {
    return '<div class="mc-pad"><div class="mc-skel"></div><div class="mc-skel short"></div></div>';
  }

  function orderCard(o) {
    var badge = badgeServis(o.serviceStatus);
    var sisa = o.remaining > 0
      ? '<span class="mc-remain">Sisa ' + rupiah(o.remaining) + '</span>'
      : '<span class="mc-done">Lunas</span>';
    return '<button class="mc-card" data-open="' + esc(o.id) + '">' +
      '<div class="mc-card-top">' +
        '<span class="mc-note">' + esc(refNota(o)) + '</span>' +
        badge +
      '</div>' +
      '<div class="mc-card-name">' + esc(o.customerName) + '</div>' +
      '<div class="mc-card-dev">' + esc(o.device) + '</div>' +
      '<div class="mc-card-btm">' +
        '<span class="mc-total">' + rupiah(o.totalCost) + '</span>' +
        sisa +
      '</div>' +
    '</button>';
  }

  function badgeServis(s) {
    // Tiap status punya warna sendiri, sama seperti kartu di Beranda:
    // Progress kuning, Done hijau, Done Diambil biru, Cancel orange,
    // Cancel Diambil merah, Nggandul ungu.
    //
    // Kelas khusus status dipakai, bukan ok/neg/warn yang sudah ada,
    // karena kelas badge those juga dipakai untuk hal lain di preview
    // nota. Mengubah artinya akan mengubah warna yang tidak ada
    // hubungannya dengan status.
    var TONE = {
      'Progress': 'st-prog', 'Done': 'st-done', 'Done Diambil': 'st-ambil',
      'Cancel': 'st-cancel', 'Cancel Diambil': 'st-cambil', 'Nggandul': 'st-ngg',
      'Return': 'st-return', 'Return Diambil': 'st-rambil'
    };
    return '<span class="mc-badge ' + (TONE[s] || 'info') + '">' + esc(s) + '</span>';
  }

  /* ==========================================================
     BACKUP OTOMATIS
     ========================================================== */
  /* Backup otomatis ke HP setiap 10 nota baru tersimpan.

     Berbeda dengan snapshot berkala, ini menyimpan salinan yang benar-benar
     keluar dari aplikasi: file JSON yang mendarat di penyimpanan HP. Kalau
     Telegram dihapus atau cache dibersihkan, localStorage ikut hilang — ini
     satu-satunya jaring pengaman yang tidak bergantung pada app.

     Penanda disimpan sebagai JUMLAH nota terakhir yang sudah diekspor, bukan
     sebagai waktu. Kalau app ditutup selama beberapa nota, celah yang hilang
     tetap ditemukan di buka berikutnya dan langsung diekspor.

     Semua dibungkus try: kegagalan unduhan tidak boleh menggagalkan
     penyimpanan nota. */
  var AUTO_EKSPOR_KEY = 'projectnava.autoExport';

  function autoEksporSetiap10() {
    try {
      var db = (w.MascimLocal && typeof w.MascimLocal._db === 'function')
        ? w.MascimLocal._db() : null;
      if (!db || !Array.isArray(db.orders)) return;
      var total = db.orders.length;
      if (!total) return;
      var last = parseInt(localStorage.getItem(AUTO_EKSPOR_KEY) || '0', 10) || 0;
      if (total < last + 10) return;
      // Tandai dulu: kalau unduhan gagal, nota ini tidak diulang
      // setiap kali ada yang menyimpan berikutnya.
      localStorage.setItem(AUTO_EKSPOR_KEY, String(total));
      if (w.App && typeof w.App.exportJSON === 'function') {
        w.App.exportJSON(true);
      }
    } catch (e) {
      console.warn('mascim: auto-ekspor dilewati', e);
    }
  }

  function formatTglBB(iso) {
    if (!iso) return '-';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 10);
    var bln = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
    var tgl = d.getDate();
    var m = bln[d.getMonth()];
    var thn = d.getFullYear();
    return (tgl < 10 ? '0' + tgl : tgl) + ' ' + m + ' ' + thn;
  }

  /* ==========================================================
     BUKU BESAR — Tampilan Lanskap Desktop (Sesuai Referensi Gambar)
     14 Kolom + Panel Filter Atas
     ========================================================== */
  function renderList(s) {
    setBar('Buku Besar');

    // Inisialisasi default filter jika belum ada
    if (!M.bbFilter) {
      var activeYm = M.dashYM || ymOf(hariIni());
      var bounds = ymBounds(activeYm);
      M.bbFilter = {
        fromActive: true,
        from: bounds.from,
        toActive: true,
        to: bounds.to,
        technician: '',
        status: M.status || '',
        payment: '',
        noteNo: ''
      };
    }
    if (M.status !== undefined && M.status !== null) {
      M.bbFilter.status = M.status;
    }

    var allOrders = M.list || [];
    var bf = M.bbFilter;

    // Filter daftar garapan
    var filtered = allOrders.filter(function (o) {
      var dStr = toWibYMD(o.receivedAt || o.createdAt);
      if (bf.fromActive && bf.from && dStr && dStr < bf.from) return false;
      if (bf.toActive && bf.to && dStr && dStr > bf.to) return false;
      if (bf.technician) {
        var tek = (o.technician || o.handling || '').toUpperCase();
        if (tek.indexOf(bf.technician.toUpperCase()) < 0) return false;
      }
      if (bf.status) {
        if (bf.status === 'Nota Terhapus') {
          if (o.serviceStatus !== 'Terhapus' && !o.deletedAt && !o.isDeleted) return false;
        } else if (bf.status === 'Nggandul') {
          if (!isNggandulStatus(o.serviceStatus)) return false;
        } else if (o.serviceStatus !== bf.status) {
          return false;
        }
      }
      if (bf.payment) {
        var fPay = bf.payment.toUpperCase();
        var matchPay = false;
        var checkMeth = function (str) {
          var s = String(str || '').toUpperCase();
          if (!s) return false;
          if (fPay === 'CASH') return s.indexOf('CASH') >= 0 || s.indexOf('TUNAI') >= 0;
          if (fPay === 'TF') return s.indexOf('TF') >= 0 || s.indexOf('TRANSFER') >= 0;
          if (fPay === 'QRIS') return s.indexOf('QRIS') >= 0;
          return s.indexOf(fPay) >= 0;
        };
        if (checkMeth(o.paymentMethod) || (!o.paymentMethod && o.paymentStatus === 'Lunas' && fPay === 'CASH')) {
          matchPay = true;
        }
        if (!matchPay && o.payments && o.payments.length) {
          matchPay = o.payments.some(function (p) { return p && checkMeth(p.paymentMethod); });
        }
        if (!matchPay) return false;
      }
      if (bf.noteNo) {
        var q = bf.noteNo.trim().toLowerCase();
        var n1 = String(o.noteNumberRaw || o.noteNumber || '').toLowerCase();
        var n2 = String(o.internalRef || '').toLowerCase();
        var n3 = String(o.customerName || '').toLowerCase();
        var n4 = String(o.device || '').toLowerCase();
        var n5 = String(o.whatsapp || '').toLowerCase();
        if (n1.indexOf(q) < 0 && n2.indexOf(q) < 0 && n3.indexOf(q) < 0 && n4.indexOf(q) < 0 && n5.indexOf(q) < 0) {
          return false;
        }
      }
      return true;
    });

    // Hitung total dan metode pembayaran (UANG MASUK, PART & OUT, KOMISI, TF / QRIS, CASHFLOW)
    var totBiaya = 0, totModal = 0, totJasa = 0;
    var totCash = 0, totTf = 0, totQris = 0;

    filtered.forEach(function (o) {
      var b = o.totalCost || 0;
      var m = o.totalPart || 0;
      var j = o.serviceFee != null ? o.serviceFee : (b - m);
      totBiaya += b;
      totModal += m;
      totJasa += j;

      if (o.payments && o.payments.length) {
        o.payments.forEach(function (p) {
          var meth = (p.paymentMethod || '').toUpperCase();
          var amt = p.amount || 0;
          if ((meth.indexOf('CASH') >= 0 || meth.indexOf('TUNAI') >= 0) && (meth.indexOf('QRIS') >= 0 || meth.indexOf('TF') >= 0)) {
            var halfC = Math.round(amt / 2);
            totCash += halfC;
            if (meth.indexOf('TF') >= 0 && meth.indexOf('QRIS') < 0) totTf += (amt - halfC);
            else totQris += (amt - halfC);
          } else if (meth.indexOf('QRIS') >= 0) {
            totQris += amt;
          } else if (meth.indexOf('TF') >= 0 || meth.indexOf('TRANSFER') >= 0) {
            totTf += amt;
          } else if (meth.indexOf('CASH') >= 0 || meth.indexOf('TUNAI') >= 0 || (!meth && o.paymentStatus === 'Lunas')) {
            totCash += amt;
          }
        });
      } else {
        var pm = (o.paymentMethod || (o.paymentStatus === 'Lunas' ? 'CASH' : '')).toUpperCase();
        if ((pm.indexOf('CASH') >= 0 || pm.indexOf('TUNAI') >= 0) && (pm.indexOf('QRIS') >= 0 || pm.indexOf('TF') >= 0)) {
          var halfC2 = Math.round(b / 2);
          totCash += halfC2;
          if (pm.indexOf('TF') >= 0 && pm.indexOf('QRIS') < 0) totTf += (b - halfC2);
          else totQris += (b - halfC2);
        } else if (pm.indexOf('QRIS') >= 0) {
          totQris += b;
        } else if (pm.indexOf('TF') >= 0 || pm.indexOf('TRANSFER') >= 0) {
          totTf += b;
        } else if (pm.indexOf('CASH') >= 0 || pm.indexOf('TUNAI') >= 0 || (!pm && o.paymentStatus === 'Lunas')) {
          totCash += b;
        }
      }
    });

    var totTfQris = totTf + totQris;
    var uangLaci = totCash - totModal;

    var html = '<div class="mc-bb-view">' +
      // HEADER ATAS TERPADU (JUDUL BUKU BESAR & 5 KARTU REKAP SESUAI GAMBAR)
      '<div class="mc-bb-topbar">' +
        '<div class="mc-bb-tb-left">' +
          '<button type="button" class="mc-bb-back-btn" id="mcBack" title="Kembali" aria-label="Kembali">←</button>' +
          '<div class="mc-bb-tb-title">' +
            '<b>BUKU BESAR</b>' +
            '<span class="mc-bb-badge-count">' + filtered.length + ' NOTA</span>' +
          '</div>' +
        '</div>' +

        '<div class="mc-bb-cards-bar">' +
          // 1. UANG MASUK
          '<div class="mc-bb-kpi-card kpi-masuk">' +
            '<div class="mc-bb-kpi-lbl">UANG MASUK</div>' +
            '<div class="mc-bb-kpi-val val-green">' + rupiah(totBiaya) + '</div>' +
            '<div class="mc-bb-kpi-sub">TOTAL BIAYA NOTA PADA FILTER</div>' +
          '</div>' +
          // 2. PART & OUT
          '<div class="mc-bb-kpi-card kpi-part">' +
            '<div class="mc-bb-kpi-lbl">PART &amp; OUT</div>' +
            '<div class="mc-bb-kpi-val val-red">' + rupiah(totModal) + '</div>' +
            '<div class="mc-bb-kpi-sub">PART SERVIS DAN PENGELUARAN</div>' +
          '</div>' +
          // 3. KOMISI
          '<div class="mc-bb-kpi-card kpi-jasa">' +
            '<div class="mc-bb-kpi-lbl">KOMISI</div>' +
            '<div class="mc-bb-kpi-val val-cyan">' + rupiah(totJasa) + '</div>' +
            '<div class="mc-bb-kpi-sub">JASA SERVIS ' + rupiah(totJasa) + '</div>' +
          '</div>' +
          // 4. TF / QRIS
          '<div class="mc-bb-kpi-card kpi-tfqris">' +
            '<div class="mc-bb-kpi-lbl">TF / QRIS</div>' +
            '<div class="mc-bb-kpi-val val-white">' + rupiah(totTfQris) + '</div>' +
            '<div class="mc-bb-kpi-sub">TF ' + rupiah(totTf) + ' • QRIS ' + rupiah(totQris) + '</div>' +
          '</div>' +
          // 5. CASHFLOW (HIGHLIGHTED BORDER GLOW)
          '<div class="mc-bb-kpi-card kpi-laci highlighted">' +
            '<div class="mc-bb-kpi-lbl">CASHFLOW</div>' +
            '<div class="mc-bb-kpi-val val-bold">' + rupiah(uangLaci) + '</div>' +
            '<div class="mc-bb-kpi-sub">CASH CUSTOMER ' + rupiah(totCash) + ' - PART &amp; OUT ' + rupiah(totModal) + '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      // FILTER BAR ATAS (SESUAI GAMBAR, TANPA TOMBOL/FILTER TEKNISI)
      '<div class="mc-bb-filter-bar">' +
        // Dari Tanggal
        '<div class="mc-bb-fcol">' +
          '<span class="mc-bb-flbl">Dari Tanggal</span>' +
          '<div class="mc-bb-fgrp">' +
            '<input type="checkbox" id="bbChkFrom" ' + (bf.fromActive ? 'checked' : '') + ' title="Aktifkan filter Dari Tanggal">' +
            '<input type="date" id="bbInpFrom" class="mc-bb-inp" value="' + esc(bf.from) + '">' +
          '</div>' +
        '</div>' +

        // Sampai Tanggal
        '<div class="mc-bb-fcol">' +
          '<span class="mc-bb-flbl">Sampai Tanggal</span>' +
          '<div class="mc-bb-fgrp">' +
            '<input type="checkbox" id="bbChkTo" ' + (bf.toActive ? 'checked' : '') + ' title="Aktifkan filter Sampai Tanggal">' +
            '<input type="date" id="bbInpTo" class="mc-bb-inp" value="' + esc(bf.to) + '">' +
          '</div>' +
        '</div>' +

        // Status
        '<div class="mc-bb-fcol">' +
          '<span class="mc-bb-flbl">Status</span>' +
          '<select id="bbSelStatus" class="mc-bb-sel">' +
            '<option value="">Semua</option>' +
            ['Done Diambil', 'Done', 'Progress', 'Cancel', 'Cancel Diambil', 'Nggandul', 'Return', 'Return Diambil', 'Nota Terhapus'].map(function (st) {
              return '<option value="' + esc(st) + '" ' + (bf.status === st ? 'selected' : '') + '>' + esc(st) + '</option>';
            }).join('') +
          '</select>' +
        '</div>' +

        // Cash / TF
        '<div class="mc-bb-fcol">' +
          '<span class="mc-bb-flbl">Cash / TF</span>' +
          '<select id="bbSelPayment" class="mc-bb-sel">' +
            '<option value="">Semua</option>' +
            '<option value="CASH" ' + (bf.payment === 'CASH' ? 'selected' : '') + '>Cash</option>' +
            '<option value="TF" ' + (bf.payment === 'TF' ? 'selected' : '') + '>Transfer (TF)</option>' +
            '<option value="QRIS" ' + (bf.payment === 'QRIS' ? 'selected' : '') + '>QRIS</option>' +
          '</select>' +
        '</div>' +

        // No. Nota & RESET
        '<div class="mc-bb-fcol">' +
          '<span class="mc-bb-flbl">No. Nota</span>' +
          '<div class="mc-bb-fgrp">' +
            '<input type="text" id="bbInpNota" class="mc-bb-inp mc-bb-nota-inp" placeholder="No. nota / nama" value="' + esc(bf.noteNo) + '">' +
            '<button type="button" id="bbBtnReset" class="mc-bb-btn">RESET</button>' +
          '</div>' +
        '</div>' +
      '</div>' +

      // TABEL BUKU BESAR (SESUAI GAMBAR)
      '<div class="mc-bb-table-wrap">' +
        '<table class="mc-bb-table">' +
          '<thead>' +
            '<tr>' +
              '<th style="width:65px;">NOTA</th>' +
              '<th style="width:115px;">STATUS</th>' +
              '<th style="width:125px;">USER</th>' +
              '<th style="width:130px;">DEVICE</th>' +
              '<th style="width:170px;">KELUHAN</th>' +
              '<th style="width:95px;">TGLMASUK</th>' +
              '<th style="width:105px; text-align:right;">BIAYA</th>' +
              '<th style="width:100px; text-align:right;">MODAL</th>' +
              '<th style="width:100px; text-align:right;">JASA</th>' +
              '<th style="width:95px;">TGLAMBIL</th>' +
              '<th style="width:80px;">GARANSI</th>' +
              '<th style="width:75px;">BAYAR</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>';

    if (!filtered.length) {
      html += '<tr><td colspan="12" style="text-align:center; padding:32px 16px; color:#64748b; background:#fff; font-size:12px;">' +
        'Tidak ada data garapan yang cocok dengan filter.<br>Gunakan tombol <b>+ INPUT</b> di Beranda untuk menambah garapan baru.' +
      '</td></tr>';
    } else {
      html += filtered.map(function (o) {
        if (!o) return '';
        var notaNum = o.noteNumber || (o.noteNumberRaw ? String(o.noteNumberRaw) : (o.internalRef || (o.id ? String(o.id).slice(-4) : '—')));
        var st = (o.isDeleted || o.serviceStatus === 'Terhapus') ? 'Terhapus' : (o.serviceStatus || 'Progress');
        var stTone = 'st-ngg';
        if (st === 'Done Diambil') stTone = 'st-ambil';
        else if (st === 'Done') stTone = 'st-done';
        else if (st === 'Progress') stTone = 'st-prog';
        else if (st === 'Cancel') stTone = 'st-cancel';
        else if (st === 'Cancel Diambil') stTone = 'st-cambil';
        else if (st === 'Return') stTone = 'st-return';
        else if (st === 'Return Diambil') stTone = 'st-rambil';
        else if (st === 'Terhapus') stTone = 'st-del';

        var uName = (o.customerName || '-').toUpperCase();
        var dev = (o.device || '-').toUpperCase();
        var kel = (o.complaint || '-').toUpperCase();
        var tglMasuk = formatTglBB(o.receivedAt || o.createdAt);
        var biaya = rupiah(Number(o.totalCost) || 0);
        var modal = rupiah(Number(o.totalPart) || 0);
        var jasa = rupiah(o.serviceFee != null ? Number(o.serviceFee) : ((Number(o.totalCost) || 0) - (Number(o.totalPart) || 0)));
        var tglAmbil = (o.serviceStatus === 'Done Diambil' || o.serviceStatus === 'Cancel Diambil' || o.serviceStatus === 'Return Diambil')
          ? formatTglBB(o.takenAt || o.completedAt || o.updatedAt) : '-';
        var garansi = (o.warranty || (o.warrantyNote && o.warrantyNote.warranty) || (o.serviceStatus === 'Done Diambil' ? '30 HARI' : '-')).toUpperCase();
        var bayar = (o.paymentMethod || (o.payments && o.payments[0] && o.payments[0].paymentMethod) || (o.paymentStatus === 'Lunas' ? 'CASH' : '-')).toUpperCase();

        return '<tr data-open="' + esc(o.id || '') + '">' +
          '<td style="text-align:center; font-weight:700;">' + esc(notaNum) + '</td>' +
          '<td style="text-align:center;"><span class="mc-bb-st ' + stTone + '">' + esc(o.serviceStatus || st) + '</span></td>' +
          '<td>' + esc(uName) + '</td>' +
          '<td>' + esc(dev) + '</td>' +
          '<td>' + esc(kel) + '</td>' +
          '<td style="text-align:center;">' + esc(tglMasuk) + '</td>' +
          '<td style="text-align:right; font-weight:700; color:#1d4ed8;">' + esc(biaya) + '</td>' +
          '<td style="text-align:right; font-weight:700; color:#dc2626;">' + esc(modal) + '</td>' +
          '<td style="text-align:right; font-weight:700; color:#15803d;">' + esc(jasa) + '</td>' +
          '<td style="text-align:center;">' + esc(tglAmbil) + '</td>' +
          '<td style="text-align:center;">' + esc(garansi) + '</td>' +
          '<td style="text-align:center; font-weight:600;">' + esc(bayar) + '</td>' +
        '</tr>';
      }).join('');
    }

    html += '</tbody>' +
    '</table>' +
    '</div>' +
    '</div>';

    s.innerHTML = html;
  }

  /* =========================================================
     FORM — satu kolom, isian sesingkat mungkin
     ========================================================= */
  /* Menjalankan perubahan draft + gambar ulang form TANPA merebut fokus dari
     kolom yang sedang diketik.

     Kenapa perlu: chip "Kunci Layar" adalah <button>. Di HP, tombol yang
     baru diklik TETAP memegang fokus, dan selama fokus ada di chip, tombol
     SPASI pada keyboard mengaktifkan chip itu — spasi tidak pernah masuk ke
     kolom Kendala & kondisi unit ("tulisannya menyatu"). blur() lama
     dijalankan SESUDAH render(), padahal render() sudah membuang elemen
     chip-nya, jadi blur() tidak berefek sama sekali.

     Helper ini: simpan kolom + posisi kursor -> lepas fokus -> jalankan
     perubahan -> pasang kembali fokus dan kursornya. Dipakai SEMUA jalur yang
     menggambar ulang form (chip kunci, pilihan brand, pilihan estimasi). */
  function dgnFokus(ubah) {
    var a = document.activeElement;
    var id = (a && a.id && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT')) ? a.id : '';
    var pos = null;
    if (id) { try { pos = a.selectionStart; } catch (e) { pos = null; } }
    if (a && a.blur) a.blur();
    ubah();
    // Jangan biarkan chip memegang fokus setelah form digambar ulang.
    var z = document.activeElement;
    if (z && z.classList && z.classList.contains('mc-lockchip')) z.blur();
    if (!id) return;
    var el = document.getElementById(id);
    if (!el) return;
    el.focus();
    if (pos != null) { try { el.setSelectionRange(pos, pos); } catch (e2) { /* abaikan */ } }
  }

  function blankDraft() {
    return {
      customer_name: '', whatsapp: '', device: '', complaint: '',
      intake_condition: '',
      screen_lock_type: 'Tanpa Kunci', screen_lock_secret: '', screenLockSaved: false,
      // Status buka/tutup area kunci disimpan di draft, bukan di DOM,
      // supaya bertahan meski form digambar ulang.
      lockHidden: false,
      handling: '', total_cost: '', service_status: INITIAL_STATUS,
      dp: 0, dp_manual: '',
      // Estimasi Biaya: brand manual (dropdown brand "Lainnya…"),
      // pilihan harga (nilai "SERI|ruleId" dari Kalkulator, atau "Lainnya"),
      // dan model/estimasi yang diketik sendiri pada pilihan "Lainnya".
      // brand_manual diisi readDraft() supaya bindForm() tahu bahwa dropdown
      // brand harus dikembalikan ke "Lainnya…" setelah form digambar ulang —
      // tanpa itu brand kembali ke "Pilih brand" dan kolom nama brand yang
      // sedang diisi ikut tertutup.
      brand_id: '', brand_lain: '', brand_manual: false,
      est_sel: '', seri_lain: '', est_manual: '', modal_manual: '', jasa_manual: '',
      _receiptSent: false, _receiptSentVia: '',
      parts: [],
    };
  }

  function draftFromOrder(o) {
    /* Brand yang tidak ada di katalog Kalkulator tidak bisa dikenali dari
       string device saja (pisahDevice mengembalikan brand kosong). Nama itu
       disimpan sebagai brand_lain + brand_manual supaya form edit menampilkan
       dropdown "Lainnya…" beserta kolomnya, bukan menebak brand katalog yang
       kebetulan sama persis. */
    var db = pisahDevice(o.device);
    var brandManual = !db[0];
    var dpVal = o.dp || (o.payments && o.payments.filter(function (p) { return p.paymentType === 'DP'; }).reduce(function (s, p) { return s + p.amount; }, 0)) || 0;
    return {
      customer_name: o.customerName, whatsapp: o.whatsapp, device: o.device,
      complaint: o.complaint, intake_condition: o.intakeCondition || '',
      screen_lock_type: o.screenLockType, screen_lock_secret: o.screenLockSecret || '',
      handling: o.handling, total_cost: o.totalCost ? String(o.totalCost) : '',
      service_status: o.serviceStatus,
      dp: dpVal,
      dp_manual: dpVal ? String(dpVal) : '',
      // Pilihan Estimasi Biaya tidak disimpan mesin data (field tetap), jadi
      // saat edit dropdown diisi ulang dari device + Kalkulator lewat
      // bindForm(). Yang penting di sini adalah TOTAL LAMA: kalau dropdown
      // tidak menghasilkan angka, readDraft memakai angka ini kembali.
      brand_id: brandManual ? 'Lainnya' : db[0],
      brand_lain: brandManual ? db[1] : '',
      brand_manual: brandManual,
      est_sel: '', seri_lain: '', est_manual: '', modal_manual: '', jasa_manual: '',
      parts: (o.parts || []).map(function (p) {
        return { part_name: p.partName, capital_cost: String(p.capitalCost) };
      }),
    };
  }

  function renderForm(s) {
    var d = M.draft || (M.draft = blankDraft());
    var editing = !!M.editing;
    setBar(editing ? 'Edit Servis' : 'Servis Baru');

    /* Form ini hanya mencatat PENERIMAAN unit + Estimasi Biaya.
       Estimasi Biaya diambil dari dropdown (harga tersimpan di Kalkulator
       Service HP) dan langsung jadi Total Biaya nota. Modal part TIDAK
       dihitung di sini: modal lahir dari sparepart yang ditambahkan lewat
       sheet "+ Tambah Sparepart" di layar detail. */

    var html = '<div class="mc-pad">';

    /* Kepala statis: alur langkah + tombol bantu navigasi cepat */
    html += '<div class="mc-sticky">';

    // 1. Panel alur: Langkah 1 dari 4 (Input aktif, Progress, Done, Done Diambil)
    var formStep = 1;
    if (editing) {
      if (d.service_status === 'Done Diambil') formStep = 4;
      else if (d.service_status === 'Done') formStep = 3;
      else formStep = 2; // Progress
    }
    var stepItems = [
      { num: 1, label: 'Input', cls: 'mc-step-input' },
      { num: 2, label: 'Progress', cls: 'mc-step-progress' },
      { num: 3, label: 'Done', cls: 'mc-step-done' },
      { num: 4, label: 'Done Diambil', cls: 'mc-step-done-diambil' }
    ];
    var stepCls = function (n) {
      if (n < formStep) return 'ok';
      if (n === formStep) return 'on';
      return '';
    };

    html += '<div class="mc-flow">' +
      '<div class="mc-flow-top">' +
        '<span class="mc-flow-step">Langkah ' + formStep + ' dari 4</span>' +
        '<span class="mc-flow-sisa">' +
          (editing ? '<b>Edit Servis</b>' : '<b>Servis Baru</b>') +
        '</span>' +
      '</div>' +
      '<div class="mc-steps mc-steps-4">' +
        stepItems.map(function (it, idx) {
          var n = idx + 1;
          var stCls = stepCls(n);
          var iconHtml = stCls === 'ok' ? '\u2713' : String(n);
          return '<div class="mc-step ' + it.cls + (stCls ? ' ' + stCls : '') + '">' +
            '<i>' + iconHtml + '</i>' +
            '<span>' + esc(it.label) + '</span>' +
          '</div>';
        }).join('') +
      '</div>' +
    '</div>';

    html += '</div>'; // tutup .mc-sticky

    var hasValidWaInit = validWa(d.whatsapp);
    var savedWaInit = hasValidWaInit && isContactSaved(d.whatsapp);
    var floppySvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path>' +
      '<polyline points="17 21 17 13 7 13 7 21"></polyline>' +
      '<polyline points="7 3 7 8 15 8"></polyline>' +
    '</svg>';

    // Pelanggan — komposisi 1 baris sejajar: Nama 47,5% | WhatsApp 47,5% | Disket Save 5% (tampil saat WA valid)
    html += '<div class="mc-sec" id="qnPelanggan">Pelanggan &amp; WhatsApp</div>' +
      '<div class="mc-field mc-pelanggan"><span class="mc-lbl">Nama Pelanggan &amp; WhatsApp *</span>' +
      '<div class="mc-pelanggan-flex' + (hasValidWaInit ? ' has-save-icon' : '') + '" id="fPelangganRow">' +
        '<div class="mc-pel-col mc-pel-name" id="fNameWrap">' +
          '<input class="mc-inp" id="fName" value="' + esc(d.customer_name) +
            '" placeholder="Nama Pelanggan *" autocomplete="name">' +
        '</div>' +
        '<div class="mc-pel-col mc-pel-wa" id="fWaWrap">' +
          '<input class="mc-inp" id="fWa" inputmode="tel" value="' + esc(d.whatsapp) +
            '" placeholder="WhatsApp *">' +
        '</div>' +
        '<button type="button" class="mc-wa-save-btn' + (hasValidWaInit ? (savedWaInit ? ' is-saved' : '') : ' mc-none') + '" id="fSaveContactFast" title="' + (savedWaInit ? 'Kontak tersimpan (ketuk untuk buka ulang)' : 'Simpan kontak ke HP atau WhatsApp') + '" aria-label="' + (savedWaInit ? 'Kontak tersimpan' : 'Simpan kontak') + '">' + floppySvg + '</button>' +
      '</div></div>';

    // Unit — Baris 1: Brand & Estimasi Biaya sejajar; kolom manual Brand/Model di bawahnya bila Lainnya;
    // Baris 2: Total Biaya (auto dari Estimasi & bisa diedit) & Uang Muka / DP selalu sejajar 1 baris.
    var totalEstNum = parseInt(String(d.total_cost || '').replace(/\D/g, ''), 10) || 0;
    var estDisplayVal = d.est_manual ? d.est_manual : (totalEstNum > 0 ? rupiah(totalEstNum) : '');
    var autoPartHtml = '';
    if (d.parts && d.parts.length && (parseInt(d.parts[0].capital_cost, 10) > 0) && d.est_sel !== 'Lainnya') {
      var modalPart = parseInt(d.parts[0].capital_cost, 10) || 0;
      var jasaEst = totalEstNum > modalPart ? (totalEstNum - modalPart) : 0;
      autoPartHtml = '<div class="mc-money sm" id="fPartAutoBox" style="margin-top:8px">' +
        '<div><span>Sparepart Otomatis</span><b>' + esc(d.parts[0].part_name) + '</b></div>' +
        '<div><span>Modal Part (Kalkulator)</span><b class="neg">' + rupiah(modalPart) + '</b></div>' +
        (jasaEst > 0 ? '<div><span>Estimasi Jasa Bersih</span><b class="pos">' + rupiah(jasaEst) + '</b></div>' : '') +
      '</div>';
    }

    html += '<div class="mc-sec" id="qnDevice">Device &amp; Estimasi Biaya</div>' +
      '<div class="mc-field">' +
        '<div class="mc-row2 mc-unit-pair" id="fUnitRow">' +
          '<div class="mc-field" id="fBrandCol">' +
            '<span class="mc-lbl sm">Device / Brand *</span>' +
            '<select class="mc-inp" id="fBrand"><option value="">Pilih brand</option>' +
              (w.CalcUI && w.CalcUI.BRANDS ? w.CalcUI.BRANDS : []).map(function (b) {
                return '<option value="' + esc(b.id) + '"' +
                  (d.brand_id === b.id ? ' selected' : '') + '>' + esc(b.name) + '</option>';
              }).join('') +
              '<option value="Lainnya"' + (d.brand_id === 'Lainnya' ? ' selected' : '') +
              '>Lainnya\u2026</option>' +
            '</select>' +
          '</div>' +
          '<div class="mc-field" id="fEstSelectCol">' +
            '<span class="mc-lbl sm">Estimasi Biaya</span>' +
            '<select class="mc-inp" id="fEstimasi"><option value="">Estimasi Biaya</option>' +
              '<option value="Lainnya">Lainnya (isi sendiri)\u2026</option></select>' +
          '</div>' +
        '</div>' +
        '<input class="mc-inp sm' + (d.brand_id === 'Lainnya' ? '' : ' mc-none') +
        '" id="fBrandLain" value="' + esc(d.brand_lain || '') +
        '" placeholder="Nama brand (hanya jika pilih Lainnya\u2026)">' +
        '<input class="mc-inp sm mc-none" id="fSeriLain" value="' + esc(d.seri_lain || '') +
        '" placeholder="Model HP">' +
        '<div class="mc-row2 mc-est-dp-pair" id="fEstDpRow">' +
          '<div class="mc-field" id="fEstManualCol">' +
            '<span class="mc-lbl sm">Total Biaya</span>' +
            '<div class="mc-calc-field">' +
              '<input class="mc-inp" id="fEstManual" inputmode="text" value="' +
              esc(estDisplayVal) + '" placeholder="Rp 0">' +
              '<button type="button" class="mc-btn-calc" data-target="fEstManual" title="Buka Kalkulator Cerdas">🧮</button>' +
            '</div>' +
          '</div>' +
          '<div class="mc-field" id="fDpCol">' +
            '<span class="mc-lbl sm">Uang Muka / DP</span>' +
            '<div class="mc-calc-field">' +
              '<input class="mc-inp" id="fDp" inputmode="numeric" value="' +
              esc(d.dp_manual ? d.dp_manual : (d.dp ? rupiah(d.dp) : '')) + '" placeholder="Rp 0 (opsional)">' +
              '<button type="button" class="mc-btn-calc" data-target="fDp" title="Buka Kalkulator Cerdas">🧮</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
        autoPartHtml +
      '</div>';

    // Kendala & kondisi unit
    var complaintList = [
      'LCD mbayang/pecah/lepas/tidak bisa disentuh',
      'Batt kembung/drop',
      'Tidak bisa dicas',
      'Mati total',
      'Bootloop/stuck logo',
      'Restart-restart',
      'Lupa pola'
    ];
    var currentComplaintLower = String(d.complaint || '').toLowerCase();
    var complaintCheckBoxesHtml = complaintList.map(function (item) {
      var isChecked = currentComplaintLower.indexOf(item.toLowerCase()) >= 0;
      return '<label class="mc-cond-item">' +
        '<input type="checkbox" class="mc-complaint-cb" data-item="' + esc(item) + '"' + (isChecked ? ' checked' : '') + '>' +
        '<span>' + esc(item) + '</span>' +
      '</label>';
    }).join('');

    var condList = ['Sim Card', 'Sim Tray', 'Memory Card', 'Battery', 'Back Case', 'Case'];
    var currentCondLower = String(d.intake_condition || '').toLowerCase();
    var checkBoxesHtml = condList.map(function (item) {
      var isChecked = currentCondLower.indexOf(item.toLowerCase()) >= 0;
      return '<label class="mc-cond-item">' +
        '<input type="checkbox" class="mc-cond-cb" data-item="' + esc(item) + '"' + (isChecked ? ' checked' : '') + '>' +
        '<span>' + esc(item) + '</span>' +
      '</label>';
    }).join('');

    html += '<div class="mc-sec" id="qnKendala">Kendala &amp; Kondisi Unit</div>' +
      '<div class="mc-field">' +
        '<span class="mc-lbl">Kendala Unit *<span class="mc-sec-note"> pilih cepat atau isi manual</span></span>' +
        '<div class="mc-cond-grid mc-complaint-grid" id="fComplaintCheckboxes">' + complaintCheckBoxesHtml + '</div>' +
        '<textarea class="mc-inp" id="fComplaint" rows="2" ' +
        'placeholder="Kondisi khusus / kendala manual (misal: kena air, speaker sember, tombol macet)">' +
        esc(d.complaint || '') + '</textarea>' +
      '</div>' +
      '<div class="mc-field" style="margin-top:10px">' +
        '<span class="mc-lbl sm">Kondisi / Kelengkapan Unit <span class="mc-sec-note">pilih kelengkapan fisik</span></span>' +
        '<div class="mc-cond-grid" id="fCondCheckboxes">' + checkBoxesHtml + '</div>' +
      '</div>';

    // Kunci layar
    html += '<div class="mc-sec" id="qnKunci">Kunci Layar</div>' +
      '<div class="mc-field"><span class="mc-lbl">Kunci Layar</span>' +
      '<div class="mc-locks" id="fLockChips">' +
      LOCK_TYPES.map(function (t) {
        return '<button type="button" class="mc-lockchip' +
          (d.screen_lock_type === t ? ' on' : '') + '" data-lock="' + esc(t) + '">' +
          esc(t) + '</button>';
      }).join('') +
      '</div>' +
      '<button type="button" class="mc-locktoggle mc-none" id="fLockToggle">' +
        (d.lockHidden ? '\u25B8 Tampilkan isi kunci' : '\u25BE Sembunyikan isi kunci') +
      '</button>' +
      // Kolom isian menyesuaikan jenis kunci. Untuk "Pola" yang yang tampil
      // adalah area gambar, BUKAN kolom teks: memakai kolom teks untuk pola
      // membuat pengguna mengetik angka-angka pola, dan kunci yang digambar
      // tidak pernah ikut terbaca.
      '<div class="mc-lockwrap' +
          (d.screen_lock_type === 'Tanpa Kunci' ? ' mc-none' : '') +
          '" id="fLockWrap">' +
        (d.screen_lock_type === 'Pola'
          ? patternPad(d.screen_lock_secret)
          : '<div class="mc-lockrow">' +
              '<input class="mc-inp" id="fSecret" type="password" inputmode="' +
              (d.screen_lock_type === 'PIN' ? 'numeric' : 'text') +
              '" autocapitalize="off" autocomplete="new-password"' +
              ' autocorrect="off" spellcheck="false"' +
              '" value="' + esc(d.screen_lock_secret) + '" placeholder="' +
              (d.screen_lock_type === 'PIN' ? 'misal: 1234' : 'isi kunci layar') + '">' +
              '<button class="mc-eye" id="fEye" type="button" aria-label="Tampilkan/Sembunyikan">👁</button>' +
              '<button class="mc-locksave" id="fLockSave" type="button" aria-label="Simpan kunci">\u{1F4BE}</button>' +
            '</div>') +
      '</div>' +
      // Kalau sudah ada kunci yang tersimpan, tampilkan rangkuman supaya
      // teknisi tahu ada kunci tanpa perlu membongkar area gambar pola.
      (d.screen_lock_type !== 'Tanpa Kunci' && d.screen_lock_secret
        ? '<button type="button" class="mc-lockclear" id="fLockClear">Hapus Kunci (' +
          esc(d.screen_lock_type) + ')</button>'
        : '') +
      '</div>';


    // Status
    // Tidak ada pilihan status di form tambah service. Nota baru SELALU
    // berstatus "Progress" dan diubah lewat tombol "Ubah Status" di layar
    // detail. Mesinya juga mengunci nilai ini, jadi mustahil nota dibuat
    // langsung jadi Done / Cancel lewat form.

    // Link Nota Tanda Terima — HANYA pada status Input (form Tambah Servis baru)
    // Menjadi syarat wajib sebelum membuka status Progress.
    var receiptSent = !!d._receiptSent;
    var receiptSkipped = receiptSent && d._receiptSentVia === 'skipped';
    if (!editing) {
      html += '<div class="mc-receipt-bar" style="margin:12px 0 8px">' +
        '<div class="mc-receipt-gate ' + (receiptSent ? 'ok' : 'pending') + '" id="fReceiptGate">' +
          (receiptSent
            ? (receiptSkipped
                ? '<span>✓ <b>Kirim Link Dilewati:</b> Status <b>Progress</b> sudah terbuka.</span>'
                : '<span>✓ <b>Tanda Terima Terkirim:</b> Status <b>Progress</b> sudah terbuka.</span>')
            : '<span>🔒 <b>Syarat Wajib:</b> Kirim <b>Link Nota Tanda Terima</b> ke pelanggan (atau pilih <b>Lewati</b>) untuk membuka status <b>Progress</b>.</span>') +
        '</div>' +
        '<button type="button" class="mc-primary" id="fReceiptBtn" style="width:100%">' +
          (receiptSent
            ? (receiptSkipped ? '📄 Link Nota Tanda Terima (Dilewati)' : '📄 Link Nota Tanda Terima ✓ (Terkirim)')
            : '📄 Kirim Link Nota Tanda Terima (Wajib)') +
        '</button>' +
      '</div>';
    }

    // Dua tombol aksi berdampingan sejajar (Simpan & Buka Progress dan Exit).
    html += '<div class="mc-submit mc-submit-row">' +
      '<button class="' + (editing || receiptSent ? 'mc-ghost-btn' : 'mc-ghost-btn mc-save-locked') + '" id="fSaveOpen">' +
        (editing ? 'Simpan &amp; Buka Detail' : (receiptSent ? '✓ Simpan &amp; Buka Progress' : '🔒 Simpan &amp; Buka Progress')) +
      '</button>' +
      '<button class="mc-ghost-btn danger" id="fExit">Exit</button>' +
    '</div>';

    html += '</div>';
    s.innerHTML = html;
    bindForm();
  }

  function field(label, control) {
    return '<label class="mc-field"><span class="mc-lbl">' + label + '</span>' + control + '</label>';
  }

  function validWa(v) { return /^(\+?62|0)\d{8,14}$/.test(String(v || '').replace(/[\s\-()]/g, '')); }
  function waNum(v) { return String(v || '').replace(/[^\d]/g, '').replace(/^0/, '62'); }

  function openExternalUrl(url) {
    if (!url) return false;
    var hasActiveTg = !!(w.Telegram && w.Telegram.WebApp && w.Telegram.WebApp.initData && typeof w.Telegram.WebApp.openLink === 'function');
    if (hasActiveTg) {
      try {
        w.Telegram.WebApp.openLink(url, { try_instant_view: false });
        return true;
      } catch (e1) {
        try { w.Telegram.WebApp.openLink(url); return true; } catch (e2) {}
      }
    }
    try {
      var a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 600);
      return true;
    } catch (e3) {
      try { w.open(url, '_blank', 'noopener'); return true; } catch (e4) {}
    }
    return false;
  }

  var SAVED_CONTACTS_KEY = 'mascim.savedContacts';
  var _contactSheetBusy = false;

  function normWaKey(wa) {
    var digits = String(wa || '').replace(/[^\d]/g, '');
    if (!digits) return '';
    if (digits.indexOf('0') === 0) return '62' + digits.slice(1);
    return digits;
  }

  function readSavedContactsMap() {
    try {
      var raw = localStorage.getItem(SAVED_CONTACTS_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function isContactSaved(wa) {
    var key = normWaKey(wa);
    if (!key) return false;
    if (M.draft && M.draft._contactSavedWa === key) return true;
    var map = readSavedContactsMap();
    return !!map[key];
  }

  function resolveReceiptTargetWa(o) {
    var map = readSavedContactsMap();
    var directKey = normWaKey(o && o.whatsapp);
    if (directKey && map[directKey] && map[directKey].waKey) {
      return map[directKey].waKey;
    }
    if (directKey) return directKey;
    var cName = String((o && o.customerName) || '').trim().toLowerCase();
    if (cName) {
      var keys = Object.keys(map);
      for (var i = 0; i < keys.length; i++) {
        var entry = map[keys[i]];
        if (entry && String(entry.rawName || entry.name || '').trim().toLowerCase() === cName) {
          return keys[i];
        }
      }
    }
    return waNum((o && o.whatsapp) || '');
  }

  function markContactSaved(wa, display, rawName) {
    var key = normWaKey(wa);
    if (!key) return;
    if (M.draft) {
      M.draft._contactSavedWa = key;
      M.draft._contactSheetHandled = true;
    }
    try {
      var map = readSavedContactsMap();
      map[key] = {
        name: String(display || ''),
        rawName: String(rawName || display || ''),
        waKey: key,
        at: Date.now()
      };
      localStorage.setItem(SAVED_CONTACTS_KEY, JSON.stringify(map));
    } catch (e) {}
    var btnFast = document.getElementById('fSaveContactFast');
    if (btnFast) {
      btnFast.classList.add('is-saved');
      btnFast.title = 'Kontak tersimpan (ketuk untuk buka ulang)';
      btnFast.setAttribute('aria-label', 'Kontak tersimpan');
    }
  }

  /* ------------------------------------------------------------
     Simpan Kontak Pelanggan ke HP atau WhatsApp
     Menghindari popup/unduhan ganda & langsung menembus aplikasi
     Kontak perangkat lewat Android Intent, Telegram openLink /api/vcard,
     atau buka wa.me secara langsung.
  ------------------------------------------------------------ */
  function simpanKontakHPatauWA(nama, wa, ref, dev, isAuto) {
    var rawWa = String(wa || '').replace(/[\s\-()]/g, '');
    if (!validWa(rawWa)) {
      if (!isAuto) alertErr('Nomor WhatsApp belum valid (contoh: 081234567890)');
      return;
    }
    if (isAuto && isContactSaved(rawWa)) {
      return;
    }
    if (_contactSheetBusy || document.getElementById('mcActSaveHp')) {
      return;
    }
    var cleanName = String(nama || '').trim() || 'Pelanggan';
    var refStr = ref ? String(ref).replace(/^#/, '') : '';
    var display = cleanName + (refStr ? ' (#' + refStr + ')' : ' (Servis)');
    var telIntl = waNum(rawWa);
    var telLocal = telIntl.indexOf('62') === 0 ? '0' + telIntl.slice(2) : rawWa;
    var noteTxt = 'Servis Mas Cim' + (refStr ? ' - Nota #' + refStr : '') + (dev ? ' - ' + dev : '');
    var waUrl = 'https://wa.me/' + encodeURIComponent(telIntl);

    var vcard = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:' + display,
      'N:' + cleanName + ';;;;',
      'TEL;TYPE=CELL;TYPE=VOICE;TYPE=PREF:' + telLocal,
      'TEL;TYPE=WORK;TYPE=VOICE:+' + telIntl,
      'NOTE:' + noteTxt,
      'END:VCARD'
    ].join('\r\n');

    var fileName = 'kontak-' + (refStr || cleanName.replace(/[^a-zA-Z0-9]/g, '_')) + '.vcf';
    var blob = new Blob([vcard], { type: 'text/vcard;charset=utf-8' });
    var vcardApiUrl = (window.ALIMA_BASE_URL || '').replace(/\/$/, '') +
      '/api/vcard?name=' + encodeURIComponent(display) +
      '&phone=' + encodeURIComponent(telLocal) +
      '&intl=' + encodeURIComponent(telIntl) +
      '&note=' + encodeURIComponent(noteTxt) +
      '&fn=' + encodeURIComponent(fileName);

    bukaSheetAksiKontak(cleanName, display, telLocal, telIntl, noteTxt, blob, fileName, vcardApiUrl, waUrl, isAuto);
  }

  function triggerContactUrlDownload(vcardApiUrl, blob, fileName) {
    try {
      var a = document.createElement('a');
      a.href = vcardApiUrl;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 1000);
      return true;
    } catch (e) {
      unduhKontak(blob, fileName);
      return false;
    }
  }

  function bukaSheetAksiKontak(cleanName, display, telLocal, telIntl, noteTxt, blob, fileName, vcardApiUrl, waUrl, isAuto) {
    var GC = w.GoogleContacts || null;
    var html = '<div class="mc-save-contact-box">' +
      '<div class="mc-save-contact-header">' +
        '<div class="mc-save-contact-avatar">👤</div>' +
        '<div class="mc-save-contact-meta">' +
          '<div class="mc-save-contact-name">' + esc(display) + '</div>' +
          '<div class="mc-save-contact-tel">' + esc(telLocal) + ' &middot; <span class="mc-badge-intl">+' + esc(telIntl) + '</span></div>' +
        '</div>' +
      '</div>' +
      '<div id="mcGContactsArea" class="mc-gcontacts-box"></div>' +
      '<p class="mc-hint sm" style="margin:6px 0 4px;">Atau gunakan opsi cadangan:</p>' +
      '<div class="mc-save-contact-grid">' +
        '<a class="mc-act-contact-btn wa" id="mcActOpenWa" href="' + esc(waUrl) + '" target="_blank" rel="noopener noreferrer">' +
          '<span class="mc-act-icon">💬</span>' +
          '<span class="mc-act-text">' +
            '<b>Buka di WhatsApp</b>' +
            '<small>Buka chat &amp; tambah kontak WhatsApp</small>' +
          '</span>' +
        '</a>' +
        '<button type="button" class="mc-act-contact-btn hp" id="mcActSaveHp">' +
          '<span class="mc-act-icon">📱</span>' +
          '<span class="mc-act-text">' +
            '<b>Simpan ke Kontak HP (vCard)</b>' +
            '<small>Buka aplikasi Kontak perangkat</small>' +
          '</span>' +
        '</button>' +
      '</div>' +
      '<div class="mc-save-contact-footer">' +
        '<button type="button" class="mc-ghost-btn sm" id="mcActTutupKontak">Tutup</button>' +
      '</div>' +
    '</div>';

    _contactSheetBusy = true;
    sheetOrWarn('Simpan Kontak Pelanggan', html, function (body) {
      _contactSheetBusy = false;
      var q = function (sel) { return $(sel, body); };
      var gcArea = q('#mcGContactsArea');
      var btnHp = q('#mcActSaveHp');
      var btnWa = q('#mcActOpenWa');
      var btnClose = q('#mcActTutupKontak');
      var gcBusy = false;
      var gcNotice = '';
      var gcNoticeType = '';
      var pendingExisting = null;
      var payload = {
        display: display,
        givenName: cleanName,
        phoneLocal: telLocal,
        phoneIntl: telIntl,
        note: noteTxt
      };

      function renderGoogleArea() {
        if (!gcArea) return;
        if (!GC) {
          gcArea.innerHTML = '<div class="mc-gcontacts-notice is-warn">Modul Google Contacts belum dimuat.</div>';
          return;
        }
        var st = GC.getState();
        var noticeHtml = gcNotice
          ? '<div class="mc-gcontacts-notice ' + (gcNoticeType === 'err' ? 'is-err' : (gcNoticeType === 'ok' ? 'is-ok' : 'is-warn')) + '">' + esc(gcNotice) + '</div>'
          : '';

        if (!st.signedIn) {
          gcArea.innerHTML =
            '<div class="mc-gcontacts-head">' +
              '<b>Google Contacts</b>' +
              '<span class="mc-gcontacts-pill">Belum terhubung</span>' +
            '</div>' +
            '<p class="mc-gcontacts-desc">Hubungkan akun Google untuk menyimpan kontak pelanggan ini langsung ke Google Contacts Anda.</p>' +
            '<div class="mc-gcontacts-signin-wrap">' + GC.signInButtonHtml('mcBtnGoogleSignIn') + '</div>' +
            noticeHtml;
          var btnSignIn = q('#mcBtnGoogleSignIn');
          if (btnSignIn) {
            btnSignIn.disabled = !!st.isSigningIn;
            btnSignIn.addEventListener('click', function () {
              gcNotice = '';
              gcNoticeType = '';
              GC.signIn().then(function () {
                pendingExisting = null;
                renderGoogleArea();
                toast('Terhubung ke Google Contacts');
              }).catch(function (err) {
                var code = err && err.code ? String(err.code) : '';
                if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
                  gcNotice = 'Login dibatalkan. Silakan coba lagi untuk menghubungkan Google Contacts.';
                } else if (code === 'auth/popup-blocked') {
                  gcNotice = 'Popup login diblokir browser. Izinkan popup lalu coba lagi.';
                } else {
                  gcNotice = (err && err.message) ? err.message : 'Gagal menghubungkan akun Google.';
                }
                gcNoticeType = 'err';
                renderGoogleArea();
              });
            });
          }
          return;
        }

        var emailTxt = (st.user && st.user.email) ? st.user.email : 'Akun Google';
        var confirmHtml = '';
        if (pendingExisting) {
          var existingName = (pendingExisting.names && pendingExisting.names[0] && pendingExisting.names[0].displayName) || display;
          confirmHtml =
            '<div class="mc-gcontacts-confirm">' +
              '<b>Kontak sudah ada di Google Contacts</b>' +
              '<span>Ditemukan: <em>' + esc(existingName) + '</em>. Perbarui nama &amp; catatan dengan data ini?</span>' +
              '<div class="mc-gcontacts-confirm-btns">' +
                '<button type="button" class="mc-ghost-btn sm" id="mcGcCancelUpdate">Batal</button>' +
                '<button type="button" class="mc-btn-sm is-ok" id="mcGcConfirmUpdate"' + (gcBusy ? ' disabled' : '') + '>' + (gcBusy ? 'Memperbarui...' : 'Perbarui Kontak') + '</button>' +
              '</div>' +
            '</div>';
        }

        gcArea.innerHTML =
          '<div class="mc-gcontacts-head">' +
            '<b>Google Contacts</b>' +
            '<div class="mc-gcontacts-acct">' +
              '<span class="mc-gcontacts-email" title="' + esc(emailTxt) + '">' + esc(emailTxt) + '</span>' +
              '<button type="button" class="mc-gcontacts-signout" id="mcBtnGoogleSignOut">Keluar</button>' +
            '</div>' +
          '</div>' +
          confirmHtml +
          '<button type="button" class="mc-act-contact-btn gcontacts" id="mcActSaveGoogle"' + (gcBusy ? ' disabled' : '') + '>' +
            '<span class="mc-act-icon">☁️</span>' +
            '<span class="mc-act-text">' +
              '<b>' + (gcBusy ? 'Menyimpan ke Google Contacts...' : 'Simpan ke Google Contacts') + '</b>' +
              '<small>Langsung tersimpan ke akun Google Anda</small>' +
            '</span>' +
          '</button>' +
          noticeHtml;

        var btnOut = q('#mcBtnGoogleSignOut');
        if (btnOut) {
          btnOut.addEventListener('click', function () {
            pendingExisting = null;
            gcNotice = '';
            GC.signOut().then(renderGoogleArea);
          });
        }

        var btnSaveG = q('#mcActSaveGoogle');
        if (btnSaveG) {
          btnSaveG.addEventListener('click', function () {
            if (gcBusy) return;
            gcBusy = true;
            gcNotice = '';
            gcNoticeType = '';
            pendingExisting = null;
            renderGoogleArea();

            GC.searchContactByPhone(telLocal, telIntl)
              .then(function (existing) {
                if (existing) {
                  gcBusy = false;
                  pendingExisting = existing;
                  renderGoogleArea();
                  return;
                }
                return GC.createContact(payload).then(function () {
                  gcBusy = false;
                  markContactSaved(telLocal, display, cleanName);
                  toast('Tersimpan ke Google Contacts: ' + display);
                  if (w.TG && w.TG.haptic) w.TG.haptic('success');
                  gcNotice = 'Berhasil disimpan ke Google Contacts.';
                  gcNoticeType = 'ok';
                  renderGoogleArea();
                  setTimeout(function () {
                    if (document.getElementById('mcActSaveGoogle')) tutupSheet();
                  }, 700);
                });
              })
              .catch(function (err) {
                gcBusy = false;
                if (err && err.status === 401) {
                  gcNotice = 'Sesi berakhir. Silakan Sign in with Google lagi.';
                } else {
                  gcNotice = (err && err.message) ? err.message : 'Gagal menyimpan ke Google Contacts.';
                }
                gcNoticeType = 'err';
                renderGoogleArea();
              });
          });
        }

        var btnCancelUp = q('#mcGcCancelUpdate');
        if (btnCancelUp) {
          btnCancelUp.addEventListener('click', function () {
            pendingExisting = null;
            renderGoogleArea();
          });
        }

        var btnConfirmUp = q('#mcGcConfirmUpdate');
        if (btnConfirmUp) {
          btnConfirmUp.addEventListener('click', function () {
            if (gcBusy || !pendingExisting) return;
            var targetPerson = pendingExisting;
            gcBusy = true;
            gcNotice = '';
            renderGoogleArea();
            GC.updateContact(targetPerson, payload)
              .then(function () {
                gcBusy = false;
                pendingExisting = null;
                markContactSaved(telLocal, display, cleanName);
                toast('Kontak Google diperbarui: ' + display);
                if (w.TG && w.TG.haptic) w.TG.haptic('success');
                gcNotice = 'Kontak Google berhasil diperbarui.';
                gcNoticeType = 'ok';
                renderGoogleArea();
                setTimeout(function () {
                  if (document.getElementById('mcActSaveGoogle')) tutupSheet();
                }, 700);
              })
              .catch(function (err) {
                gcBusy = false;
                gcNotice = (err && err.message) ? err.message : 'Gagal memperbarui kontak Google.';
                gcNoticeType = 'err';
                renderGoogleArea();
              });
          });
        }
      }

      renderGoogleArea();

      if (btnHp) {
        btnHp.addEventListener('click', function () {
          markContactSaved(telLocal, display, cleanName);
          tutupSheet();

          var ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
          var isAndroid = /Android/i.test(ua);
          var isTelegramEnv = !!(w.Telegram && w.Telegram.WebApp && w.Telegram.WebApp.initData && typeof w.Telegram.WebApp.openLink === 'function');

          if (isTelegramEnv) {
            try {
              w.Telegram.WebApp.openLink(vcardApiUrl, { try_instant_view: false });
              toast('Membuka Kontak HP untuk menyimpan...');
              if (w.TG && w.TG.haptic) w.TG.haptic('success');
              return;
            } catch (eTgOpen) {}
          }

          if (isAndroid) {
            try {
              var intentUrl = 'intent:#Intent;action=android.intent.action.INSERT;type=vnd.android.cursor.dir/contact;' +
                'S.name=' + encodeURIComponent(display) + ';' +
                'S.phone=' + encodeURIComponent(telLocal) + ';' +
                'i.phone_type=2;' +
                'S.notes=' + encodeURIComponent(noteTxt) + ';' +
                'S.browser_fallback_url=' + encodeURIComponent(vcardApiUrl) + ';end;';
              var aIntent = document.createElement('a');
              aIntent.href = intentUrl;
              aIntent.style.display = 'none';
              document.body.appendChild(aIntent);
              aIntent.click();
              setTimeout(function () { if (aIntent.parentNode) aIntent.parentNode.removeChild(aIntent); }, 1000);
              toast('Membuka aplikasi Kontak HP...');
              if (w.TG && w.TG.haptic) w.TG.haptic('success');
              return;
            } catch (eInt) {}
          }

          if (navigator.share && navigator.canShare) {
            try {
              var vcfFile = new File([blob], fileName, { type: 'text/vcard' });
              if (navigator.canShare({ files: [vcfFile] })) {
                navigator.share({
                  files: [vcfFile],
                  title: display,
                  text: 'Simpan kontak ' + display
                }).then(function () {
                  toast('Kontak berhasil dikirim ke Kontak HP');
                }).catch(function (err) {
                  if (err && err.name === 'AbortError') return;
                  triggerContactUrlDownload(vcardApiUrl, blob, fileName);
                });
                if (w.TG && w.TG.haptic) w.TG.haptic('success');
                return;
              }
            } catch (eShare) {}
          }

          triggerContactUrlDownload(vcardApiUrl, blob, fileName);
          toast('Kontak disiapkan, ketuk file untuk simpan ke Kontak HP');
          if (w.TG && w.TG.haptic) w.TG.haptic('success');
        });
      }

      if (btnWa) {
        btnWa.addEventListener('click', function (ev) {
          markContactSaved(telLocal, display, cleanName);
          var hasActiveTg = !!(w.Telegram && w.Telegram.WebApp && w.Telegram.WebApp.initData && typeof w.Telegram.WebApp.openLink === 'function');
          if (hasActiveTg) {
            ev.preventDefault();
            openExternalUrl(waUrl);
          }
          setTimeout(tutupSheet, 80);
          toast('Membuka WhatsApp...');
          if (w.TG && w.TG.haptic) w.TG.haptic('success');
        });
      }

      if (btnClose) {
        btnClose.addEventListener('click', function () {
          if (M.draft) M.draft._contactSheetHandled = true;
          tutupSheet();
        });
      }
    });
  }

  // Pembayaran hanya boleh dicatat saat status "Done". Satu sumber kebenaran
  // dipakai bersama oleh renderDetail (tombol di layar) dan bindDetail (opsi
  // di sheet "Ubah Status") supaya keduanya tidak pernah berbeda.
  function payLocked(status) { return status !== 'Done'; }

  /*
     Ref nota untuk ditampilkan ke pengguna.

     Nomor nota pelanggan hanya ada setelah nota garansi diterbitkan. Sebelum
     itu nota hanya punya ID internal, jadi itulah yang ditampilkan. Fungsi
     ini satu-satunya sumber untuk hal ini supaya daftar, detail, form, dan
     toast tidak pernah berbeda.
  */
  function refNota(o) {
    if (!o) return '';
    if (o.noteNumber) return '#' + o.noteNumber;
    return o.internalRef || '-';
  }

  /* ---------------- form: ambil isian ---------------- */
  function readDraft() {
    var d = M.draft;
    d.customer_name = ($('#fName') || {}).value || '';
    d.whatsapp = ($('#fWa') || {}).value || '';
    // Device disusun dari dua dropdown, lalu digabung jadi satu string
    // "Brand Seri" supaya seluruh kode lain yang membaca o.device tetap utuh.
    // Dropdown kedua adalah "Estimasi Biaya": isinya harga dari Kalkulator
    // Service HP, dan nilai yang dipilih membawa seri device-nya.
    var bSel = $('#fBrand'), eSel = $('#fEstimasi');
    var brandId = (bSel && bSel.value) || '';
    var brandName = '';
    d.brand_lain = (($('#fBrandLain') || {}).value || '').trim();
    // Diisi di sini (bukan di blankDraft) supaya bindForm() tahu dropdown brand
    // harus dikembalikan ke "Lainnya…" setelah form digambar ulang.
    d.brand_manual = brandId === 'Lainnya';
    /* Brand yang dipilih ikut disimpan di draft: dropdown digambar ulang
       setiap kali form berubah (chip kunci, ganti estimasi, fokus kembali),
       dan tanpa nilai ini pilihan brand — termasuk "Lainnya…" — hilang dan
       kembali ke "Pilih brand". */
    d.brand_id = brandId;
    if (brandId === 'Lainnya') {
      // Brand di luar daftar CalcUI: namanya diketik sendiri, dan tidak ada
      // harga Kalkulator untuk brand ini sehingga estimasinya manual.
      brandName = d.brand_lain;
    } else if (brandId) {
      var b = w.CalcUI.BRANDS.filter(function (x) { return x.id === brandId; })[0];
      brandName = b ? b.name : '';
    }
    d.est_sel = (eSel && eSel.value) || '';
    d.seri_lain = (($('#fSeriLain') || {}).value || '').trim();
    d.est_manual = (($('#fEstManual') || {}).value || '').trim();
    d.modal_manual = '';
    d.jasa_manual = '';
    var seri = '', est = '', presetEst = '';
    var partFromEst = null;
    if (d.est_sel && d.est_sel !== 'Lainnya') {
      /* Nilai dropdown = "SERI|ruleId". Estimasi diambil dari Kalkulator
         untuk mengisi otomatis Total Biaya, namun tetap bisa disunting
         langsung lewat kolom Total Biaya. */
      var bits = String(d.est_sel).split('|');
      seri = bits[0] || '';
      var pilih = ((w.Store && w.Store.state && w.Store.state.templates) || [])
        .map(function (t) { return t.payload || t; })
        .filter(function (p) {
          return p && p.brandId === brandId && p.series === seri && p.ruleId === bits[1];
        })[0];
      if (pilih) {
        presetEst = String(parseInt(pilih.est, 10) || 0);
        var partCost = parseInt(pilih.part, 10) || 0;
        var r = ruleByRuleId(pilih.ruleId);
        var partName = (r && (r.name || r.id)) || pilih.ruleId || 'Sparepart';
        if (partCost > 0) {
          partFromEst = { part_name: partName, capital_cost: String(partCost) };
        }
      }
    } else if (d.est_sel === 'Lainnya') {
      seri = d.seri_lain;
    }

    var evalEst = smartVal(d.est_manual);
    if (d.est_sel !== estAwalForm) {
      est = d.est_manual ? (evalEst ? String(evalEst) : '') : presetEst;
    } else if (d.est_manual !== estManualAwal) {
      est = evalEst ? String(evalEst) : '';
    } else if (presetEst) {
      est = presetEst;
    } else if (evalEst) {
      est = String(evalEst);
    }

    /* Update sparepart:
       - Pada servis baru (!M.editing): selalu ikuti part dari kalkulator
       - Saat edit (M.editing): hanya ubah part jika dropdown estimasi benar-benar diubah oleh pengguna */
    if (!M.editing) {
      if (partFromEst) {
        d.parts = [partFromEst];
      } else if (d.est_sel === '' || d.est_sel === 'Lainnya') {
        d.parts = [];
      }
    } else {
      if (d.est_sel !== estAwalForm) {
        if (partFromEst) {
          d.parts = [partFromEst];
        } else if (d.est_sel === 'Lainnya') {
          d.parts = [];
        }
      }
    }
    /* Nota lama yang tidak menyimpan pilihan estimasi (est_sel kosong) tetap
       harus menyimpan nama modelnya: ambil dari device yang tersimpan. Kunci
       brand-nya harus sama dengan dropdown sekarang supaya seri lama tidak
       ikut pindah saat pemakai memang MENGGANTI brand. */
    if (!seri) {
      var lama = pisahDevice(d.device);
      if (lama[0] && lama[0] === brandId && lama[1]) seri = lama[1];
    }
    /* Total Biaya mengikuti pilihan Estimasi Biaya atau suntingan langsung
       pada kolom Total Biaya (selalu tampil di baris kedua). */
    if (d.est_sel !== estAwalForm || d.est_manual !== estManualAwal) {
      d.total_cost = est;
    } else if (d.total_cost === '' && est) d.total_cost = est;
    d.device = brandName ? (seri && seri !== 'Lainnya' ? brandName + ' ' + seri : brandName) : '';

    d.complaint = ($('#fComplaint') || {}).value || '';
    var condGridEl = $('#fCondCheckboxes');
    if (condGridEl) {
      var condChecked = [];
      [].forEach.call(condGridEl.querySelectorAll('.mc-cond-cb:checked'), function (cb) {
        if (cb.dataset.item) condChecked.push(cb.dataset.item);
      });
      var stdCondLower = ['sim card', 'sim tray', 'memory card', 'battery', 'back case', 'case'];
      var existingCustom = String(d.intake_condition || '').split(',').map(function (x) { return x.trim(); }).filter(function (x) {
        return x && stdCondLower.indexOf(x.toLowerCase()) < 0 && x !== d.complaint;
      });
      d.intake_condition = condChecked.concat(existingCustom).join(', ');
    }
    // Chip kunci layar menyimpan pilihan aktif di atribut data, jadi
    // tidak ada <select> yang perlu dibaca.
    var chipOn = $('#fLockChips .on');
    d.screen_lock_type = chipOn ? chipOn.dataset.lock : 'Tanpa Kunci';
    // Kunci bisa berupa teks (PIN/Password) ATAU pola. Membaca hanya kolom
    // teks membuat pola yang sudah digambar hilang begitu form ini disalin.
    var secTeks = $('#fSecret');
    var secPola = $('#fPatSecret');
    d.screen_lock_secret = (secPola ? secPola.value : (secTeks ? secTeks.value : '')) || '';
    // Status buka/tutup area kunci ikut dibawa, kalau tidak setiap ketukan
    // pada chip akan membukanya lagi tanpa diminta.
    var lockToggleNow = $('#fLockToggle');
    if (lockToggleNow) d.lockHidden = lockToggleNow.textContent.indexOf('Tampilkan') >= 0;
    // Penanganan TIDAK lagi diambil di form ini. Kolomnya hanya muncul di
    // layar Detail dan hanya ketika status sudah Done, jadi di sini
    // nilai lama dibiarkan apa adanya supaya tidak terhapus oleh edit lain.
    // Total Biaya juga tidak diisi di form ini (lihat renderForm) — angka
    // biaya lahir dari sparepart yang ditambahkan di layar detail.
    // Status tidak bisa dipilih di form: selalu Progress untuk nota baru,
    // dan saat mengedit status lama nota tidak ikut berubah karena field ini
    // diabaikan mesin data saat status tidak dikirim eksplisit.
    if (!M.editing) d.service_status = INITIAL_STATUS;
    var elDp = $('#fDp');
    if (elDp) {
      d.dp = smartVal(elDp.value) || 0;
      d.dp_manual = elDp.value;
    }
    return d;
  }

  /* WAJIB berada di scope modul: dipanggil dari bindForm(), bukan hanya dari
     renderForm(). Kalau dideklarasikan di dalam renderForm, pemanggilnya
     dapat ReferenceError dan dropdown estimasi tidak pernah terisi. */
  /* Dropdown "Estimasi Biaya" di form Input Servis.
     Isinya HANYA harga yang benar-benar tersimpan di Kalkulator Service HP
     untuk brand yang dipilih (Store.state.templates) — jadi angka estimasi di
     nota selalu sama dengan Kalkulator, tidak diketik ulang dari nol.
     Label tiap baris memuat seri + jenis part + estimasi supaya teknisi bisa
     memilih langsung dari harganya; nilai yang dipilih membawa seri itu
     sendiri ("SERI|ruleId") sehingga device tetap tersimpan "Brand Seri".
     Model/harga yang belum ada di Kalkulator lewat opsi "Lainnya". */
  function isiEstimasi(brandSel, estSel, brandId, dipilih) {
    if (!estSel) return;
    var tpl = ((w.Store && w.Store.state && w.Store.state.templates) || [])
      .map(function (t) { return t.payload || t; })
      .filter(function (p) {
        return p && p.series && brandId && brandId !== 'Lainnya' && p.brandId === brandId;
      });
    var html = '<option value="">Estimasi Biaya</option>';
    tpl.forEach(function (p) {
      var r = ruleByRuleId(p.ruleId);
      var val = p.series + '|' + p.ruleId;
      html += '<option value="' + esc(val) + '"' + (val === dipilih ? ' selected' : '') + '>' +
        esc(p.series + ' \u00b7 ' + ((r && (r.name || r.id)) || p.ruleId) +
          ' \u2014 ' + rupiah(p.est)) + '</option>';
    });
    html += '<option value="Lainnya"' + (dipilih === 'Lainnya' ? ' selected' : '') +
      '>Lainnya (isi sendiri)\u2026</option>';
    estSel.innerHTML = html;
    /* Brand baru (atau model yang belum punya harga di Kalkulator) tidak
       punya satu baris harga pun, jadi "Lainnya" langsung ditandai supaya
       kolom model + estimasi manual terbuka tanpa satu ketukan tambahan. */
    if (!tpl.length && brandId && !dipilih) estSel.value = 'Lainnya';
  }

  /* Pecah device yang tersimpan jadi [idBrand, seri] supaya form edit bisa
     menandai ulang dropdownnya.
     Brand tidak selalu satu kata: "Samsung Galaxy A54" tapi juga bisa cuma
     "Samsung" (seri dikosongkan). Jadi coba prefiks dari yang panjang dulu —
     pecah di spasi pertama saja akan menganggap "Samsung" bukan brand sama
     sekali. Kalau tidak ada yang cocok, kembalikan string utuh sebagai seri
     supaya tidak ada yang terpotong. */
  /* Brand kustom: brand yang belum ada di daftar Kalkulator. Disimpan dengan
     id khusus + nama bebas, supaya harga tersimpan untuk brand apa pun
     (iPhone, Advan, merek baru) tetap bisa dipakai lagi. */
  var CUSTOM_BRAND_ID = '__custom_brand__';

  /* Cocokkan satu potongan teks dengan brand yang dikenal — nama resmi
     maupun nama lain yang biasa dipakai teknisi ("iphone" -> Apple,
     "redmi" -> Xiaomi). */
  function brandDariTeks(teks) {
    var t = normSeri(teks);
    if (!t) return null;
    var BR = (w.CalcUI && w.CalcUI.BRANDS) || [];
    var AL = (w.CalcUI && w.CalcUI.ALIASES) || {};
    var ketemu = BR.filter(function (b) {
      if (normSeri(b.name) === t) return true;
      return (AL[b.id] || []).some(function (a) { return normSeri(a) === t; });
    })[0];
    return ketemu || null;
  }

  function pisahDevice(device) {
    var d = String(device || '').trim();
    if (!d) return ['', ''];
    var kata = d.split(/\s+/);
    for (var n = Math.min(3, kata.length); n >= 1; n--) {
      var brand = brandDariTeks(kata.slice(0, n).join(' '));
      if (brand) return [brand.id, kata.slice(n).join(' ')];
    }
    return ['', d];
  }

  /* ============================================================
     HARGA SPAREPART DARI KALKULATOR SERVICE HP

     Semua harga sparepart berasal dari Kalkulator Service HP. Pemilih
     hidup di sheet "+ Tambah Sparepart" (openPartSheet) di layar detail,
     bukan di form Tambah Servis: saat nota baru part belum punya orderId
     sehingga tidak bisa disimpan sendiri.

     Alurnya dua dropdown berjajar:
       Jenis   -> LCD / Baterai
       Varian  -> varian yang BENAR-BENAR ada di Kalkulator untuk
                  (brand, seri) device ini saja.
     Varian tanpa harga TIDAK ditampilkan. Kalau part belum ada di
     Kalkulator, pemakai memilih "Lainnya" lalu mengisi nama sparepart
     dan harga part secara manual.
     ============================================================ */

  function jenisDariRule(rule) {
    return /baterai/i.test(rule.id) ? 'baterai' : 'lcd';
  }

  function ruleByRuleId(id) {
    return ((w.CalcUI && w.CalcUI.RULES) || []).filter(function (r) { return r.id === id; })[0] || null;
  }

  /* Semua entri Kalkulator untuk device ini, dikelompokkan per jenis. */
  /* Pembanding nama seri yang tahan beda HURUF BESAR/kecil + spasi ganda.
     Alima sering menyimpan harga dengan seri huruf besar ("GALAXY A05") lalu
     device di nota tertulis biasa ("Galaxy A05"). Dengan perbandingan persis,
     harga yang sudah tersimpan tidak pernah ketemu sehingga sheet sparepart
     terlihat kosong ("tidak menampilkan harga yang tersimpan"). */
  function normSeri(s) {
    return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /* Cocokkan brand entri Kalkulator dengan brand yang sedang dipakai.
     Brand kustom semuanya ber-id sama, jadi namanya yang membedakan. */
  function brandCocok(p, brandId, brandNama) {
    if (p.brandId !== brandId) return false;
    if (brandId !== CUSTOM_BRAND_ID) return true;
    return normSeri(p.brandName || '') === normSeri(brandNama || '');
  }

  function katalogUntukDevice(brandId, seri, brandNama) {
    var out = { lcd: [], baterai: [], lain: [] };
    if (!brandId || !seri) return out;
    (w.Store.state.templates || []).forEach(function (t) {
      var p = t.payload || t;
      if (!brandCocok(p, brandId, brandNama) || normSeri(p.series) !== normSeri(seri)) return;
      var rule = ruleByRuleId(p.ruleId);
      if (!rule) { out.lain.push({ tpl: t, rule: null }); return; }
      out[jenisDariRule(rule)].push({ tpl: t, rule: rule });
    });
    return out;
  }

  /* Semua harga tersimpan BRAND ini untuk seri LAIN. Dipakai sheet Tambah
     Sparepart supaya pemakai bisa MELIHAT (dan memilih) harga yang benar-benar
     tersimpan di Kalkulator walaupun unit di nota belum punya harga sendiri. */
  function katalogBrandLain(brandId, seri, brandNama) {
    var out = [];
    if (!brandId) return out;
    (w.Store.state.templates || []).forEach(function (t) {
      var p = t.payload || t;
      if (!brandCocok(p, brandId, brandNama)) return;
      if (normSeri(p.series) === normSeri(seri)) return;
      out.push({ tpl: t, rule: ruleByRuleId(p.ruleId) });
    });
    return out;
  }

  function labelVarian(v) {
    var p = v.tpl.payload || v.tpl;
    var nama = v.rule ? (v.rule.name || v.rule.id) : (p.ruleName || p.ruleId || 'Lainnya');
    return nama + ' · modal ' + rupiah(p.part) + ' → ' + rupiah(p.est);
  }

  /* Label untuk harga milik seri LAIN: nama serinya ditulis di depan supaya
     pemakai tahu harga itu bukan untuk unit yang sedang dinotakan. */
  function labelVarianSeri(v) {
    var p = v.tpl.payload || v.tpl;
    return (p.series || '-') + ' · ' + labelVarian(v);
  }


  function bindForm() {
    var s = screen();

    // Brand -> Estimasi Biaya. Dropdown estimasi hanya menampilkan harga yang
    // benar-benar tersimpan di Kalkulator Service HP untuk brand terpilih,
    // jadi tidak mungkin memilih harga milik brand lain. Saat form dibuka
    // untuk edit, device yang sudah tersimpan dipecah lalu ditandai ulang.
    var brandSel = $('#fBrand'), estSel = $('#fEstimasi');
    if (brandSel && estSel) {
      var sudah = pisahDevice(M.draft && M.draft.device);
      /* Brand yang diketik manual ("Lainnya…") harus tetap ditandai setelah
         form digambar ulang. Tanpa ini dropdown kembali ke "Pilih brand",
         kolom nama brand ikut tertutup, dan nama yang sedang diketik hilang
         dari device yang disimpan. */
      var manualBrand = !!(M.draft && (M.draft.brand_manual || M.draft.brand_lain));
      if (manualBrand) brandSel.value = 'Lainnya';
      else if (sudah[0]) brandSel.value = sudah[0];
      var estAktif = (M.draft && M.draft.est_sel) || '';
      if (!estAktif && sudah[1]) {
        // Nota lama yang cuma menyimpan "Brand Seri": tandai baris harga
        // pertama untuk seri itu supaya estimasinya ikut terisi kembali.
        var kandidat = ((w.Store && w.Store.state && w.Store.state.templates) || [])
          .map(function (t) { return t.payload || t; })
          .filter(function (p) {
            return p && p.brandId === brandSel.value && p.series === sudah[1];
          })[0];
        if (kandidat) estAktif = kandidat.series + '|' + kandidat.ruleId;
      }
      isiEstimasi(brandSel, estSel, brandSel.value, estAktif);

      /* Kolom manual (nama brand, model) dibuka tepat di bawah Baris 1 saat
         memilih Lainnya, sedangkan Total Biaya dan Uang Muka / DP selalu
         tampil sejajar dalam satu baris di bawahnya. */
      function syncUnitUI() {
        var brandLainIn = $('#fBrandLain');
        if (brandLainIn) brandLainIn.classList.toggle('mc-none', brandSel.value !== 'Lainnya');
        var manual = estSel.value === 'Lainnya';
        var seriLainIn = $('#fSeriLain');
        if (seriLainIn) seriLainIn.classList.toggle('mc-none', !manual);
      }
      syncUnitUI();

      function syncTotalFromPreset(clearWhenEmpty) {
        var estManEl = $('#fEstManual');
        if (!estManEl) return;
        var val = estSel.value || '';
        if (val && val !== 'Lainnya') {
          var bits = String(val).split('|');
          var seriSel = bits[0] || '';
          var pilih = ((w.Store && w.Store.state && w.Store.state.templates) || [])
            .map(function (t) { return t.payload || t; })
            .filter(function (p) {
              return p && p.brandId === brandSel.value && p.series === seriSel && p.ruleId === bits[1];
            })[0];
          var estNum = pilih ? (parseInt(pilih.est, 10) || 0) : 0;
          estManEl.value = estNum > 0 ? rupiah(estNum) : '';
        } else if (clearWhenEmpty && estAwalForm && estAwalForm !== 'Lainnya') {
          estManEl.value = '';
        }
      }

      /* Baris harga yang sedang tertampil menjadi patokan readDraft(): selama
         pemakai tidak mengubahnya, Total Biaya nota tidak diturunkan ulang
         dari Kalkulator. */
      estAwalForm = estSel.value || '';
      /* Angka manual ikut dicatat sebagai patokan yang sama, supaya Total
         Biaya yang sudah disunting tidak dianggap berubah kalau tidak disentuh. */
      estManualAwal = (($('#fEstManual') || {}).value || '').trim();

      var estManIn = $('#fEstManual');
      if (estManIn) {
        setupSmartCalcInput(estManIn, 'Total Biaya', function () {
          readDraft();
        });
        estManIn.addEventListener('input', function () { readDraft(); });
      }

      var dpIn = $('#fDp');
      if (dpIn) {
        setupSmartCalcInput(dpIn, 'Uang Muka / DP', function () {
          readDraft();
        });
        dpIn.addEventListener('input', function () { readDraft(); });
      }

      var seriLainIn = $('#fSeriLain');
      if (seriLainIn) seriLainIn.addEventListener('input', function () { readDraft(); });

      brandSel.addEventListener('change', function () {
        dgnFokus(function () {
          // Dropdown estimasi diisi ulang dari brand yang baru; "Lainnya"
          // ditandai otomatis kalau brand itu belum punya harga di Kalkulator.
          isiEstimasi(brandSel, estSel, brandSel.value, '');
          syncTotalFromPreset(true);
          // readDraft() dulu supaya M.draft.device & total_cost terisi dari
          // select yang barusan berubah.
          readDraft();
          render();
        });
      });
      estSel.addEventListener('change', function () {
        dgnFokus(function () {
          syncTotalFromPreset(true);
          readDraft();
          render();
        });
      });
      // Mengetik di kolom manual tidak perlu menggambar ulang form (kursor
      // akan hilang), cukup disalin ke draft supaya ikut tersimpan.
      var brandLainIn = $('#fBrandLain');
      if (brandLainIn) brandLainIn.addEventListener('input', function () { readDraft(); });
    }

    // Ikon Save disket (5%) hanya aktif & tampil setelah nomor WhatsApp valid;
    // Nama pelanggan 47,5% & WhatsApp 47,5% tetap sejajar 1 baris tanpa melewati tepi.
    var nameIn = $('#fName');
    var waIn = $('#fWa');
    var pelangganRow = $('#fPelangganRow');
    var saveContactFastBtn = $('#fSaveContactFast');
    function updateWaSaveBtnVisibility() {
      if (!saveContactFastBtn || !waIn) return;
      var hasValidWa = validWa(waIn.value);
      saveContactFastBtn.classList.toggle('mc-none', !hasValidWa);
      if (pelangganRow) pelangganRow.classList.toggle('has-save-icon', hasValidWa);
      if (hasValidWa) {
        var already = isContactSaved(waIn.value);
        saveContactFastBtn.classList.toggle('is-saved', already);
        saveContactFastBtn.title = already ? 'Kontak tersimpan (ketuk untuk buka ulang)' : 'Simpan kontak ke HP atau WhatsApp';
        saveContactFastBtn.setAttribute('aria-label', already ? 'Kontak tersimpan' : 'Simpan kontak');
      } else {
        saveContactFastBtn.classList.remove('is-saved');
        saveContactFastBtn.title = 'Simpan kontak ke HP atau WhatsApp';
        saveContactFastBtn.setAttribute('aria-label', 'Simpan kontak');
      }
    }
    if (waIn) {
      waIn.addEventListener('input', updateWaSaveBtnVisibility);
    }
    updateWaSaveBtnVisibility();

    if (saveContactFastBtn) {
      saveContactFastBtn.addEventListener('click', function (e) {
        e.preventDefault();
        var cName = (nameIn ? nameIn.value : '') || '';
        var cWa = waIn ? waIn.value : '';
        var dev = (M.draft && M.draft.device) ? M.draft.device : '';
        simpanKontakHPatauWA(cName, cWa, '', dev, false);
      });
    }

    // Kunci layar: daftar centang. Memilih chip langsung menyimpan ke draft
    // tanpa menggambar ulang seluruh form, supaya layar tidak berkedip.
    // Kolom isian muncul setelah ada yang dicentang dan disembunyikan lagi
    // begitu terisi, jadi tidak memakan tempat di layar HP.
    var chips = document.querySelectorAll('#fLockChips .mc-lockchip');
    var wrap = $('#fLockWrap'), lockOk = $('#fLockOk'), lockIn = $('#fSecret');
    var on = $('#fLockChips .on');

    function syncLockUI() {
      if (!wrap) return;
      var tipe = (on ? on.dataset.lock : 'Tanpa Kunci');
      // Isi kunci bisa ada di kolom teks ATAU di area pola, tergantung
      // jenis kuncinya. Hanya membaca kolom teks membuat "tersimpan" tidak
      // pernah muncul untuk pola.
      var patSecret = $('#fPatSecret');
      var isi = ((patSecret ? patSecret.value : (lockIn ? lockIn.value : '')) || '').trim();
      // Dua jenis kunci punya aturan berbeda, dan dicampur jadi satu akan
      // merusak salah satunya:
      //  - PIN / Password: disembunyikan begitu terisi, seperti diminta.
      //  - Pola: TIDAK cukup digambar, harus disimpan lewat tombol dulu.
      //    Kalau langsung disembunyikan begitu ada isi, pola yang baru
      //    digambar hilang sebelum sempat dilihat.
      // Area kunci SELALU terbuka selama jenisnya sudah dipilih. Menyembunyikan
      // otomatis adalah sumber bug yang berulang: pad disembunyikan selama
      // belum ada yang tersimpan, padahal tombol Simpan justru berada DI
      // DALAM pad itu — jadi tidak ada jalan masuk sama sekali.
      // Sembunyikan hanya lewat tombol yang ditekan pengguna.
      var tampil = tipe !== 'Tanpa Kunci';
      wrap.classList.toggle('mc-none', !tampil);
      if (lockOk) lockOk.hidden = !(tipe !== 'Tanpa Kunci' && !!isi);
      var tog = $('#fLockToggle');
      if (tog) {
        tog.textContent = M.draft.lockHidden
          ? '\u25B8 Tampilkan isi kunci'
          : '\u25BE Sembunyikan isi kunci';
      }
    }

    for (var ci = 0; ci < chips.length; ci++) {
      /* Jangan pernah memberi fokus ke chip: mousedown dicegah, jadi chip
         tidak menjadi document.activeElement dan tombol SPASI tetap milik
         kolom teks yang sedang diketik. Klik-nya sendiri tetap jalan. */
      chips[ci].addEventListener('mousedown', function (e) { e.preventDefault(); });

      chips[ci].addEventListener('click', function () {
        var pilih = this.dataset.lock;
        // Chip yang sama dicentang lagi berarti membatalkan kunci.
        var aktif = this.classList.contains('on');
        /* WAJIB: salin dulu isian yang sedang diketik (Kendala, Nama, No. WA)
           ke draft SEBELUM form digambar ulang. Tanpa ini render() membangun
           ulang textarea dari draft yang masih basi dan teks yang baru
           diketik hilang — keluhan "ketik Kendala lalu tekan spasi, tulisan
           hilang". */
        /* Form digambar ulang, BUKAN hanya mengubah kelas chip. Setiap jenis
           kunci punya isian yang berbeda: PIN dan Password memakai kolom
           teks, Pola memakai area gambar. Tanpa menggambar ulang, memilih
           Pola hanya menampilkan kolom teks dan area gambarnya tidak pernah
           muncul — karena juga bindPatternPad tidak pernah menemukan
           elemen #fPat untuk dipasangkan.
           dgnFokus() menjaga teks yang sedang diketik tetap ada DAN fokus
           kembali ke kolom itu, jadi pemakai bisa langsung lanjut mengetik
           (termasuk spasi) setelah menekan chip. */
        dgnFokus(function () {
          readDraft();
          M.draft.screen_lock_type = aktif ? 'Tanpa Kunci' : pilih;
          M.draft.screen_lock_secret = '';
          render();
        });
      });
      /* Tombol SPASI pada keyboard HP tidak boleh mengaktifkan chip ini:
         chip yang masih ter-fokus akan terpicu tiap spasi, menggambar ulang
         form, membalik pilihan kunci, dan (sebelum perbaikan draft) menghapus
         teks Kendala yang sedang diketik. Enter tetap berfungsi. */
      chips[ci].addEventListener('keydown', function (e) {
        var k = e.key, c = e.keyCode;
        // 229 = tombol keyboard HP/IME yang tidak melaporkan keyCode asli.
        if (k === ' ' || k === 'Spacebar' || c === 32 || c === 229) e.preventDefault();
      });
    }

    // Sembunyikan/tampilkan isi kunci: pilihan pengguna, bukan otomatis, dan
    // tetap berlaku di status apa pun karena ini milik field kunci layar.
    var lockToggle = $('#fLockToggle');
    if (lockToggle) {
      lockToggle.addEventListener('click', function () {
        M.draft.lockHidden = !M.draft.lockHidden;
        syncLockUI();
      });
    }

    var clear = $('#fLockClear');
    if (clear) {
      clear.addEventListener('click', function () {
        dgnFokus(function () {
          readDraft();
          M.draft.screen_lock_secret = '';
          render();
        });
      });
    }

    if (lockIn) {
      lockIn.addEventListener('input', function () {
        M.draft.screen_lock_secret = lockIn.value;
        syncLockUI();
      });
    }

    /* SEMUA tombol di form ini tidak boleh merebut fokus dari kolom teks.
       Alasannya sama dengan chip kunci: selama sebuah <button> memegang
       fokus, tombol SPASI pada keyboard HP menjalankan tombol itu — spasi
       tidak pernah masuk ke kolom Kendala & kondisi unit dan tulisannya
       tampak menyatu. mousedown dicegah (bukan click), jadi tombolnya tetap
       berfungsi normal. */
    [].forEach.call(document.querySelectorAll('#mcScreen button'), function (b) {
      if (b.__tanpaFokus) return;
      b.__tanpaFokus = true;
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    });

    /* Kolom teks menyalin isinya ke draft setiap ketikan — TANPA menggambar
       ulang, jadi kursor tidak hilang. Dengan begitu tidak ada jalur render()
       mana pun (chip kunci, tombol pola, atau kode baru di kemudian hari)
       yang bisa menghapus teks yang sedang diketik. */
    ['#fName', '#fWa', '#fComplaint'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.addEventListener('input', function () { readDraft(); });
    });

    // Checkbox pengisian cepat Kendala Unit + sinkronisasi kondisi khusus manual
    var complaintPresets = [
      'LCD mbayang/pecah/lepas/tidak bisa disentuh',
      'Batt kembung/drop',
      'Tidak bisa dicas',
      'Mati total',
      'Bootloop/stuck logo',
      'Restart-restart',
      'Lupa pola'
    ];
    var complaintPresetsLower = complaintPresets.map(function (x) { return x.toLowerCase(); });
    var compGrid = $('#fComplaintCheckboxes');
    var inpComp = $('#fComplaint');
    if (compGrid && inpComp) {
      compGrid.addEventListener('change', function (e) {
        if (!e.target || !e.target.classList.contains('mc-complaint-cb')) return;
        var checkedItems = [];
        [].forEach.call(compGrid.querySelectorAll('.mc-complaint-cb:checked'), function (cb) {
          if (cb.dataset.item) checkedItems.push(cb.dataset.item);
        });
        var currentVal = inpComp.value.trim();
        var customParts = currentVal ? currentVal.split(',').map(function (part) { return part.trim(); }).filter(function (part) {
          return part && complaintPresetsLower.indexOf(part.toLowerCase()) < 0;
        }) : [];
        inpComp.value = checkedItems.concat(customParts).join(', ');
        readDraft();
      });
      inpComp.addEventListener('input', function () {
        var valLower = inpComp.value.toLowerCase();
        [].forEach.call(compGrid.querySelectorAll('.mc-complaint-cb'), function (cb) {
          var item = cb.dataset.item || '';
          cb.checked = item ? valLower.indexOf(item.toLowerCase()) >= 0 : false;
        });
      });
    }

    // Checkbox kelengkapan & kondisi unit
    var condGrid = $('#fCondCheckboxes');
    if (condGrid) {
      condGrid.addEventListener('change', function (e) {
        if (!e.target || !e.target.classList.contains('mc-cond-cb')) return;
        readDraft();
      });
    }

    // Pola: simpan hasil gambar ke draft setiap kali selesai.
    var patSecret = $('#fPatSecret');
    var pat = $('#fPat');
    if (pat && patSecret) {
      pat.addEventListener('patternchange', function () {
        M.draft.screen_lock_secret = patSecret.value || '';
        // Digambar BUKAN tersimpan. Area tetap terbuka sampai tombol Simpan
        // ditekan.
        M.draft.screenLockSaved = false;
        syncLockUI();
      });
    }

    // Tombol Simpan pola: satu-satunya cara menutup area pola, dan berlaku
    // di status apa pun karena area ini milik field kunci layar.
    var patSave = $('#fPatSave');
    if (patSave) {
      patSave.addEventListener('click', function () {
        var secret = $('#fPatSecret');
        if (!secret || !secret.value) { alertErr('Gambar pola dulu'); return; }
        readDraft();
        M.draft.screen_lock_secret = secret.value;
        M.draft.screenLockSaved = true;
        render();
        this.blur();
      });
    }
    syncLockUI();

    var eye = $('#fEye');
    if (eye) {
      eye.addEventListener('click', function () {
        var i = $('#fSecret');
        if (!i) return;
        i.type = i.type === 'password' ? 'text' : 'password';
        eye.textContent = i.type === 'password' ? '👁' : '🙈';
      });
    }
    var lockSave = $('#fLockSave');
    if (lockSave) {
      lockSave.addEventListener('click', function () {
        var i = $('#fSecret');
        if (!i) return;
        M.draft.screen_lock_secret = i.value;
        M.draft.screenLockSaved = true;
        render();
      });
    }

    // Perekam pola (hanya saat jenis kunci = Pola)
    if (document.getElementById('fPat')) {
      bindPatternPad($('#fPatSecret'));
      // Restore pola yang sudah tersimpan agar terlihat (bukan kosong)
      var _patSec = $('#fPatSecret');
      var _patPad = document.getElementById('fPat');
      if (_patSec && _patSec.value && _patPad) {
        var _line = _patPad.querySelector('.mc-pcanvas');
        var _grid = _patPad.querySelector('.mc-pgrid');
        var _nodes = _patPad.querySelectorAll('.mc-pdot');
        var _hint = _patPad.querySelector('.mc-phint');
        var _saved = (window.MascimLocal && MascimLocal.parsePattern) ? MascimLocal.parsePattern(_patSec.value) : [];
        if (_saved.length > 0) {
          for (var _i = 0; _i < _saved.length; _i++) {
            var _idx = Math.round(_saved[_i].y * 2) * 3 + Math.round(_saved[_i].x * 2);
            if (_idx >= 0 && _idx < 9) {
              var _dot = _patPad.querySelector('[data-dot="' + _idx + '"]');
              if (_dot) _dot.classList.add('hit');
            }
          }
          if (_saved.length >= 2 && _line && _grid) {
            var _r = _grid.getBoundingClientRect();
            if (_r.width && _r.height) {
              var _d = '';
              for (var _i = 0; _i < _saved.length; _i++) {
                var _x = _saved[_i].x * 100;
                var _y = _saved[_i].y * 100;
                _d += (_i ? 'L' : 'M') + _x.toFixed(2) + ' ' + _y.toFixed(2) + ' ';
              }
              _line.innerHTML = '<path d="' + _d + '" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>';
            }
          }
          // area pola tetap rapi — tanpa tulisan "simpan"
        }
      }
    }

    // Sparepart dan Total Biaya tidak lagi ada di form ini (lihat renderForm),
    // jadi tidak ada baris part maupun kolom total yang perlu dipasangi
    // listener di sini. Keduanya dikerjakan di layar detail.

    // Status tidak lagi bisa dipilih di form ini; lihat catatan di renderForm.

    bindStickySlim();
    var qn = s ? s.querySelector('.mc-quicknav') : null;
    if (qn) {
      qn.addEventListener('click', function (e) {
        var b = e.target.closest('[data-qn]');
        if (!b) return;
        var target = document.getElementById(b.dataset.qn);
        if (!target) return;
        Array.prototype.forEach.call(qn.querySelectorAll('button'), function (x) {
          x.classList.remove('on');
        });
        b.classList.add('on');
        var scrEl = document.getElementById('mcScreen');
        var headEl = scrEl && scrEl.querySelector('.mc-sticky');
        var headH = headEl ? (headEl.offsetHeight + 8) : 130;
        if (scrEl) {
          var y = target.getBoundingClientRect().top -
                  scrEl.getBoundingClientRect().top + scrEl.scrollTop - headH;
          scrEl.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
        } else {
          target.scrollIntoView({ block: 'start' });
        }
        if (w.TG && TG.haptic) TG.haptic('select');
      });
    }

    // fSave tidak ada lagi — satu-satunya aksi adalah "Simpan & Buka Detail".
    // Tombol diklik -> berubah kuning dulu, baru submit(). Submit() sendiri
    // memanggil render() yang menghapus elemen ini, jadi tanpa jeda singkat
    // kuningnya tidak pernah sempat terlihat sama sekali.
    function syncReceiptGateUI() {
      if (M.editing) return;
      var sent = !!(M.draft && M.draft._receiptSent);
      var skipped = sent && M.draft._receiptSentVia === 'skipped';
      var gateEl = $('#fReceiptGate');
      var rBtn = $('#fReceiptBtn');
      var saveBtn = $('#fSaveOpen');
      if (gateEl) {
        gateEl.className = 'mc-receipt-gate ' + (sent ? 'ok' : 'pending');
        gateEl.innerHTML = sent
          ? (skipped
              ? '<span>✓ <b>Kirim Link Dilewati:</b> Status <b>Progress</b> sudah terbuka.</span>'
              : '<span>✓ <b>Tanda Terima Terkirim:</b> Status <b>Progress</b> sudah terbuka.</span>')
          : '<span>🔒 <b>Syarat Wajib:</b> Kirim <b>Link Nota Tanda Terima</b> ke pelanggan (atau pilih <b>Lewati</b>) untuk membuka status <b>Progress</b>.</span>';
      }
      if (rBtn) {
        rBtn.textContent = sent
          ? (skipped ? '📄 Link Nota Tanda Terima (Dilewati)' : '📄 Link Nota Tanda Terima ✓ (Terkirim)')
          : '📄 Kirim Link Nota Tanda Terima (Wajib)';
      }
      if (saveBtn) {
        saveBtn.classList.toggle('mc-save-locked', !sent);
        saveBtn.innerHTML = sent ? '✓ Simpan &amp; Buka Progress' : '🔒 Simpan &amp; Buka Progress';
      }
    }

    var fReceiptBtn = $('#fReceiptBtn');
    if (fReceiptBtn) {
      fReceiptBtn.addEventListener('click', function () {
        var d = readDraft();
        var nama = String(d.customer_name || '').trim();
        var waStr = String(d.whatsapp || '').trim();
        var dev = String(d.device || '').trim();
        var compStr = String(d.complaint || '').trim();
        if (!nama) {
          alertErr('Isi Nama Pelanggan terlebih dahulu sebelum membuat Link Nota Tanda Terima.');
          var elN = $('#fName'); if (elN && elN.focus) elN.focus();
          return;
        }
        if (!validWa(waStr)) {
          alertErr('Isi Nomor WhatsApp yang valid terlebih dahulu (contoh: 081234567890).');
          var elW = $('#fWa'); if (elW && elW.focus) elW.focus();
          return;
        }
        if (!dev) {
          alertErr('Pilih Device terlebih dahulu sebelum membuat Link Nota Tanda Terima.');
          var elB = $('#fBrand'); if (elB && elB.focus) elB.focus();
          return;
        }
        if (!compStr) {
          alertErr('Isi Kendala Unit terlebih dahulu sebelum membuat Link Nota Tanda Terima.');
          var elC = $('#fComplaint'); if (elC && elC.focus) elC.focus();
          return;
        }
        var refCode = d._receiptRef || (M.draft._receiptRef = 'TT-' + Date.now().toString(36).slice(-5).toUpperCase());
        var totalNum = d.total_cost === '' ? 0 : (parseInt(String(d.total_cost).replace(/\D/g, ''), 10) || 0);
        showReceiptSheet({
          internalRef: refCode,
          customerName: nama,
          whatsapp: waStr,
          device: dev,
          complaint: compStr,
          intakeCondition: String(d.intake_condition || '').trim(),
          totalCost: totalNum,
          dp: Number(d.dp) || 0,
          receivedAt: new Date().toISOString()
        }, {
          requireSend: true,
          alreadySent: !!d._receiptSent,
          onSent: function (via) {
            if (M.draft) {
              M.draft._receiptSent = true;
              M.draft._receiptSentVia = via || 'whatsapp';
            }
            syncReceiptGateUI();
          },
          onProceedProgress: function () {
            if (!M.lock) submit(true);
          }
        });
      });
    }

    var so = $('#fSaveOpen');
    var saving = false;
    if (so) {
      so.addEventListener('click', function () {
        if (M.lock || saving) return;
        if (!M.editing && !(M.draft && M.draft._receiptSent)) {
          alertErr('Syarat wajib: kirim Link Nota Tanda Terima ke pelanggan terlebih dahulu untuk membuka status Progress.');
          var rb = $('#fReceiptBtn');
          if (rb) {
            try { rb.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (eS) {}
            rb.classList.add('mc-pulse');
            setTimeout(function () { rb.classList.remove('mc-pulse'); }, 1400);
          }
          if (w.TG && TG.haptic) TG.haptic('error');
          return;
        }
        saving = true;
        so.classList.add('tersimpan');
        so.innerHTML = '✓ Tersimpan';
        setTimeout(function () { submit(true); }, 700);
      });
    }
    var ex = $('#fExit');
    if (ex) ex.addEventListener('click', exitForm);
  }

  function dPushPart() {
    M.draft.parts.push({ part_name: '', capital_cost: '' });
  }

  /** Keluar dari form; kalau ada perubahan belum disimpan, konfirmasi dulu. */
  function exitForm() {
    if (isDirty()) {
      // App.confirm tidak tersedia di app ini, jadi konfirmasi dibangun lewat
      // sheet. Tanpa ini, tombol keluar jadi tidak berfungsi sama sekali
      // karena penjaga di bawahnya tidak pernah terpenuhi.
      sheetOrWarn('Keluar Tanpa Simpan?',
        '<p class="mc-hint">Ada perubahan yang belum disimpan. ' +
        'Kalau keluar sekarang, perubahan ini hilang.</p>',
        function (body) {
          var row = document.createElement('div');
          row.style.display = 'grid';
          row.style.gridTemplateColumns = '1fr 1fr';
          row.style.gap = '8px';
          row.style.marginTop = '12px';

          var btnLanjut = document.createElement('button');
          btnLanjut.className = 'mc-ghost-btn';
          btnLanjut.textContent = 'Lanjut Isi';
          btnLanjut.addEventListener('click', function () { tutupSheet(); });

          var btnKeluar = document.createElement('button');
          btnKeluar.className = 'mc-primary';
          btnKeluar.textContent = 'Keluar';
          btnKeluar.addEventListener('click', function () {
            tutupSheet();
            M.draft = null; M.editing = null; M.view = 'home'; reload();
          });

          row.appendChild(btnLanjut);
          row.appendChild(btnKeluar);
          body.appendChild(row);
        });
      return;
    }
    M.draft = null; M.editing = null; M.view = 'home'; reload();
  }

  function isDirty() {
    var d = M.draft;
    if (!d) return false;
    var b = blankDraft();
    if (!M.editing) {
      return !!(d.customer_name || d.device || d.complaint || d.total_cost || d.parts.length);
    }
    return JSON.stringify(d) !== JSON.stringify(draftFromOrder(M.current || {}));
  }

  /* ---------------- form: simpan (idempoten) ---------------- */
  function submit(openAfter) {
    if (M.lock) return;               // kunci: klik berulang tidak jadi dobel
    var d = readDraft();

    if (!M.editing && !d._receiptSent) {
      alertErr('Syarat wajib: kirim Link Nota Tanda Terima terlebih dahulu untuk membuka status Progress.');
      var rb = $('#fReceiptBtn');
      if (rb) {
        try { rb.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (eS) {}
        rb.classList.add('mc-pulse');
        setTimeout(function () { rb.classList.remove('mc-pulse'); }, 1400);
      }
      return;
    }

    var waClean = String(d.whatsapp || '').trim().replace(/[\s-]/g, '');
    if (!waClean) {
      alertErr('Nomor WhatsApp wajib diisi');
      var elWa = document.getElementById('fWa');
      if (elWa) elWa.focus();
      return;
    }
    if (!/^(\+?62|0)\d{8,14}$/.test(waClean)) {
      alertErr('Nomor WhatsApp tidak valid (contoh: 081234567890)');
      var elWa2 = document.getElementById('fWa');
      if (elWa2) elWa2.focus();
      return;
    }

    M.lock = true;
    render();

    var payload = {
      customer_name: d.customer_name.trim(),
      whatsapp: d.whatsapp.trim(),
      device: d.device.trim(),
      complaint: d.complaint.trim(),
      intake_condition: String(d.intake_condition || '').trim(),
      screen_lock_type: d.screen_lock_type,
      screen_lock_secret: d.screen_lock_secret,
      handling: d.handling.trim(),
      total_cost: d.total_cost === '' ? 0 : parseInt(String(d.total_cost).replace(/\D/g, ''), 10),
      dp: d.dp || 0,
      parts: d.parts.filter(function (p) {
        return String(p.part_name || '').trim() && (parseInt(String(p.capital_cost).replace(/\D/g, ''), 10) > 0);
      }).map(function (p) {
        return {
          part_name: String(p.part_name).trim(),
          capital_cost: parseInt(String(p.capital_cost).replace(/\D/g, ''), 10) || 0,
        };
      }),
    };

    // Nota baru SELALU berstatus Progress (mesin data juga mengunci ini).
    // Saat mengedit, service_status sengaja TIDAK dikirim supaya status
    // yang sedang berjalan (mis. Done) tidak terpaksa balik jadi Progress.
    if (!M.editing) payload.service_status = INITIAL_STATUS;

    var req;
    if (M.editing) {
      req = api('PATCH', '/api/mascim/services/' + encodeURIComponent(M.editing), payload);
    } else {
      // Kunci idempotensi per isi form: menekan Simpan berkali-kali
      // hanya menghasilkan SATU nota.
      if (!d._idem) d._idem = 'nota-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      payload.idem_key = d._idem;
      req = api('POST', '/api/mascim/services', payload);
    }

    var prevContactHandled = !!(d && d._contactSheetHandled);
    var prevSavedWa = d ? d._contactSavedWa : '';

    req.then(function (r) {
      M.lock = false;
      M.draft = null;
      var wasEdit = !!M.editing;   // dibaca SEBELUM dikosongkan
      M.editing = null;
      var svc = r.service;

      // Simpan nomor pelanggan ke kontak perangkat HANYA jika belum pernah disimpan
      // via tombol Save saat pengisian input (mencegah popup & unduhan muncul 2 kali).
      if (!wasEdit) {
        var svcWaKey = normWaKey(svc && svc.whatsapp);
        var alreadySaved = (svcWaKey && (prevSavedWa === svcWaKey || isContactSaved(svcWaKey))) || prevContactHandled;
        if (!alreadySaved) {
          simpanKontak(svc);
        }
        // Backup otomatis ke HP setiap 10 nota baru.
        autoEksporSetiap10();
      }

      if (openAfter) {
        M.view = 'detail';
        M.current = svc;
        M.id = svc.id;
        loadDetail(svc.id);
      } else {
        M.view = 'home';
        toast((wasEdit ? 'Perubahan tersimpan' : refNota(svc) + ' tersimpan'));
        reload();
        return;
      }
      reload();
    }).catch(function (e) {
      M.lock = false;
      render();
      alertErr(e.message);
    });
  }

  /* ------------------------------------------------------------
     Simpan pelanggan ke kontak perangkat.
  ------------------------------------------------------------ */
  function simpanKontak(svc) {
    if (!svc) return;
    var wa = String(svc.whatsapp || '').trim();
    if (!validWa(wa) || isContactSaved(wa)) return;
    var nama = String(svc.customerName || '').trim() || 'Pelanggan';
    var ref = svc.noteNumber || svc.internalRef || 'nota';
    var dev = svc.device || '';
    simpanKontakHPatauWA(nama, wa, ref, dev, true);
  }

  function unduhKontak(blob, fileName) {
    try {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    } catch (e) {
      // Tidak bisa mengunduh (mis. browser membatasi) — abaikan, jangan
      // ganggu alur simpan nota yang sudah berhasil.
    }
  }

  function alertErr(msg) { toast(msg || 'Gagal menyimpan'); }

  /* =========================================================
     DETAIL SERVIS — semua data satu halaman
     ========================================================= */
  // Tentukan di langkah berapa nota ini dan apa aksi berikutnya. Satu fungsi
  // ini menjadi sumber kebenaran untuk seluruh alur nota, jadi tampilan,
  // tombol, dan aturan mesin data tidak pernah berbeda.
  function flowOf(o) {
    var st = o.serviceStatus;
    var sisa = o.remaining;

    // Alur Cancel: 2 langkah (Cancel -> Cancel Diambil)
    if (st === 'Cancel') {
      return { step: 1, total: 2, flowType: 'cancel', kode: 'taken-cancel', label: 'Tandai Sudah Diambil', tone: 'ghost' };
    }
    if (st === 'Cancel Diambil') {
      return { step: 2, total: 2, flowType: 'cancel', kode: 'batal', label: 'Dibatalkan & Taken', tone: 'gray' };
    }

    // Alur Return: 2 langkah (Return -> Return Diambil)
    if (st === 'Return') {
      return { step: 1, total: 2, flowType: 'return', kode: 'done', label: 'Selesaikan Garapan (Done)', tone: '' };
    }
    if (st === 'Return Diambil') {
      return { step: 2, total: 2, flowType: 'return', kode: 'selesai', label: 'Selesai & Diambil', tone: 'gray' };
    }

    // Alur Normal: 4 langkah (Input -> Progress -> Done -> Done Diambil)
    if (st === 'Done Diambil') {
      return { step: 4, total: 4, flowType: 'normal', kode: 'selesai', label: 'Selesai & Lunas', tone: 'gray' };
    }
    if (st === 'Done') {
      if (sisa <= 0) return { step: 3, total: 4, flowType: 'normal', kode: 'konfirmasi', label: 'Konfirmasi Garansi & Metode', tone: '' };
      return { step: 3, total: 4, flowType: 'normal', kode: 'bayar', label: 'Catat Pembayaran', tone: '' };
    }
    if (st === 'Nggandul') {
      return { step: 2, total: 4, flowType: 'normal', kode: 'status', label: 'Tentukan Status', tone: 'ghost' };
    }
    return { step: 2, total: 4, flowType: 'normal', kode: 'done', label: 'Selesaikan Garapan (Done)', tone: '' };
  }

  function renderDetail(s) {
    var o = M.current;
    if (!o) { s.innerHTML = skeleton(); return; }
    setBar((o.noteIssued ? 'Nota ' : 'Servis ') + refNota(o));

    // Pembayaran hanya sah saat status "Done" (lihat helper payLocked).
    var payIsLocked = payLocked(o.serviceStatus);
    var flow = flowOf(o);

    var html = '<div class="mc-pad">';

    /* Kepala statis: panel alur + navigasi cepat TIDAK ikut tergulir.
       Halaman detail panjang, jadi "saya di langkah berapa" harus selalu
       kelihatan tanpa menggulir balik ke atas. */
    html += '<div class="mc-sticky">';

    // Panel alur dinamis: langkah spesifik per alur & warna identitas tiap tombol
    var stepItems = [];
    if (flow.flowType === 'cancel') {
      stepItems = [
        { num: 1, label: 'Cancel', cls: 'mc-step-cancel' },
        { num: 2, label: 'Cancel Diambil', cls: 'mc-step-cancel-diambil' }
      ];
    } else if (flow.flowType === 'return') {
      stepItems = [
        { num: 1, label: 'Return', cls: 'mc-step-return' },
        { num: 2, label: 'Return Diambil', cls: 'mc-step-return-diambil' }
      ];
    } else {
      stepItems = [
        { num: 1, label: 'Input', cls: 'mc-step-input' },
        { num: 2, label: 'Progress', cls: 'mc-step-progress' },
        { num: 3, label: 'Done', cls: 'mc-step-done' },
        { num: 4, label: 'Done Diambil', cls: 'mc-step-done-diambil' }
      ];
    }

    var stepCls = function (n) {
      if (n < flow.step) return 'ok';
      if (n === flow.step) return 'on';
      return '';
    };

    html += '<div class="mc-flow">' +
      '<div class="mc-flow-top">' +
        '<span class="mc-flow-step">Langkah ' + flow.step + ' dari ' + flow.total + '</span>' +
        '<span class="mc-flow-sisa">' +
          (o.remaining > 0 ? 'Sisa <b>' + rupiah(o.remaining) + '</b>' : '<b>Lunas</b>') +
        '</span>' +
      '</div>' +
      '<div class="mc-steps mc-steps-' + stepItems.length + '">' +
        stepItems.map(function (it, idx) {
          var n = idx + 1;
          var stCls = stepCls(n);
          var iconHtml = stCls === 'ok' ? '\u2713' : String(n);
          return '<div class="mc-step ' + it.cls + (stCls ? ' ' + stCls : '') + '">' +
            '<i>' + iconHtml + '</i>' +
            '<span>' + esc(it.label) + '</span>' +
          '</div>';
        }).join('') +
      '</div>' +
    '</div>';

    // Navigasi cepat antar-seksi. Halaman detail panjang (pelanggan → status),
    // jadi chip ini menghemat gulir jauh hanya untuk mengubah status.
    /* Seksi Nota hanya ada kalau notanya sudah terbit atau memang sudah bisa
       diterbitkan. Di status Progress (belum selesai / belum lunas) seluruh
       bagian itu tidak ditampilkan, jadi chip "Nota" juga tidak perlu ada. */
    var isDoneDiambil = (o.serviceStatus === 'Done Diambil');
    var tampilNota = !!(o.noteIssued && o.warrantyNote) || !!o.canIssueNote;
    html += '<div class="mc-quicknav">' +
      (isDoneDiambil && tampilNota ? '<button type="button" data-qn="qnNota">Nota</button>' : '') +
      '<button type="button" data-qn="qnPelanggan">Pelanggan</button>' +
      '<button type="button" data-qn="qnKendala">Unit</button>' +
      (isDoneDiambil
        ? '<button type="button" data-qn="qnBiaya">Biaya &amp; Pelunasan</button>'
        : '<button type="button" data-qn="qnBiaya">Biaya+Part</button>') +
      (!isDoneDiambil && tampilNota ? '<button type="button" data-qn="qnNota">Nota</button>' : '') +
    '</div>';

    html += '</div>'; // tutup .mc-sticky

    // No. Nota dan Tanggal Masuk selalu tampil di semua status. Nomor resmi
    // baru ada setelah nota garansi diterbitkan; sebelum itu yang ditampilkan
    // adalah ref internal, tetap memakai kolom yang sama.
    html += '<div class="mc-dhead">' +
      '<div class="mc-dnote' + (o.noteIssued ? '' : ' ref') + '">' +
        '<span class="mc-dlbl">No. Nota</span>' +
        (o.noteIssued ? '#' + esc(o.noteNumber) : esc(o.internalRef || 'Tanpa ref')) +
      '</div>' +
      '<div class="mc-dtgl"><span class="mc-dlbl">Tanggal Masuk</span>' + tglJam(o.receivedAt) + '</div>' +
      '<div class="mc-dbadges">' + badgeServis(o.serviceStatus) +
        '<span class="mc-badge ' + (o.paymentStatus === 'Lunas' ? 'ok' : o.paymentStatus === 'DP' ? 'warn' : 'neg') + '">' +
        esc(o.paymentStatus) + '</span></div>' +
    '</div>';

    if (o.isDeleted || o.serviceStatus === 'Terhapus') {
      html += '<div class="mc-warn" style="margin:0 0 10px; display:flex; align-items:center; justify-content:space-between; gap:8px;">' +
        '<span>⚠️ <b>Nota Terhapus (Pool Sementara)</b> — Garapan ini tersimpan di arsip sementara.</span>' +
        '<button type="button" class="mc-primary sm" id="dBtnAktifkanCepat" style="padding:4px 10px; font-size:12px; font-weight:700; white-space:nowrap;">🔄 Aktifkan Garapan</button>' +
      '</div>';
    }

    // Nggandul: data nota berubah sehingga status sebelumnya tidak lagi
    // pasti. Kasih tahu alasannya supaya pemilik tahu kenapa harus memilih
    // ulang statusnya (bukan status sembarang).
    if (o.serviceStatus === 'Nggandul') {
      html += '<div class="mc-nggbox"><b>Status Nggandul \u2014 perlu dikonfirmasi</b>' +
        '<span>' + esc(o.nggandulReason || 'Data nota berubah, status sebenarnya belum pasti.') + '</span>' +
        '<span>Pilih status yang benar di bawah: Done, Done Diambil, Progress, Cancel, atau Cancel Diambil.</span></div>';
    }

    if (o.lastRevisionReason && o.serviceStatus !== 'Done Diambil') {
      html += '<div class="mc-revbox">' +
        '<b>Mode Revisi Nota (dari Done Diambil \u2192 Done)</b>' +
        '<span>Alasan: ' + esc(o.lastRevisionReason) + '</span>' +
      '</div>';
    }

    // 1. Pada status Done Diambil: PINDAH NOTA GARANSI KE PALING ATAS DI BAWAH LAYOUT NO. NOTA
    if (isDoneDiambil && tampilNota) {
      html += '<div class="mc-sec" id="qnNota">Nota Garansi</div>';
      if (o.noteIssued && o.warrantyNote) {
        var wn = o.warrantyNote;
        html += '<div class="mc-noteok">' +
          '<div class="mc-noteok-head"><b>Nota #' + esc(wn.numberLabel) + '</b>' +
          (wn.revoked
            ? '<span class="mc-badge neg">Link dicabut</span>'
            : '<span class="mc-badge ok">Aktif</span>') +
          '</div>' +
          '<div class="mc-kv"><span>Terbit</span><b>' + tglJam(wn.issuedAt) + '</b></div>' +
          '<div class="mc-kv"><span>Garansi</span><b>' + (Number(wn.warrantyDays) > 0 ? (wn.warrantyDays + ' hari &middot; sampai ' + tglJam(wn.warrantyUntil)) : 'Non Garansi') + '</b></div>' +
          '<div class="mc-acts" style="margin-top:8px">' +
            '<button class="mc-primary" id="nOpen">Lihat Nota</button>' +
            '<button class="mc-ghost-btn" id="nCopy">Salin Link</button>' +
            '<button class="mc-ghost-btn" id="nWa"' + (wn.whatsapp || '' ? '' : ' hidden') + '>Bagikan WhatsApp</button>' +
          '</div>' +
          '<div class="mc-row2" style="margin-top:6px">' +
            '<button class="mc-ghost-btn" id="nPrint">Cetak / PDF</button>' +
            (wn.revoked
              ? '<button class="mc-ghost-btn danger" id="nRevoke">Batalkan Pencabutan</button>'
              : '<button class="mc-ghost-btn danger" id="nRevoke">Cabut Link Nota</button>') +
          '</div>' +
        '</div>';
      } else if (o.canIssueNote) {
        html += '<button class="mc-next" id="nIssue">Terbitkan Nota Garansi ' +
          '<em>\u00b7 buat nomor, garansi 60 hari, dan link</em></button>';
      }
    }

    // 2. Pelanggan & unit
    html += '<div class="mc-sec" id="qnPelanggan">Pelanggan &amp; Unit</div>' +
      kv('Nama', o.customerName) +
      (o.whatsapp
        ? kv('WhatsApp', '<a class="mc-link" href="https://wa.me/' + waNum(o.whatsapp) + '" target="_blank" rel="noopener">' + esc(o.whatsapp) + '</a>')
        : '') +
      kv('Device', o.device) +
      kv('Kunci Layar', o.screenLockType + (o.hasScreenLock ? ' (tersimpan)' : '')) +
      /* Kunci tersimpan = satu baris yang bisa dibuka-tutup. Tertutup secara
         bawaan supaya hemat tempat; sekali ketuk langsung terlihat. */
      (o.screenLockType !== 'Tanpa Kunci' && o.screenLockSecret
        ? '<button type="button" class="mc-locktoggle" id="dLockToggle" aria-expanded="false" aria-controls="dLockBox">' +
            '<span>' + esc(o.screenLockType === 'Pola' ? 'Pola tersimpan' : 'Kunci tersimpan') + '</span>' +
            '<i aria-hidden="true">\u25b8</i></button>' +
          '<div class="mc-detail-lock mc-none" id="dLockBox">' +
            (o.screenLockType === 'Pola'
              ? patternPad(o.screenLockSecret, true)
              : '<input class="mc-inp" type="text" readonly value="' + esc(o.screenLockSecret) + '">') +
          '</div>'
        : '');

    // 3. Kendala & Penanganan (Seksi Gabungan)
    var kendalaTeks = String(o.complaint || '').trim();
    var kondisiTeks = String(o.intakeCondition || '').trim();
    if (kondisiTeks === 'undefined' || kondisiTeks === 'null') kondisiTeks = '';
    var canShowHandling = (o.serviceStatus === 'Done' || o.serviceStatus === 'Done Diambil');

    html += '<div class="mc-sec" id="qnKendala">' + (canShowHandling ? 'Kendala &amp; Penanganan' : 'Kendala &amp; Kondisi Unit') + '</div>' +
      '<label class="mc-field"><span class="mc-lbl">Kendala Kerusakan Unit</span>' +
        '<textarea class="mc-inp" id="dComplaint" rows="2" placeholder="Contoh: Layar pecah, mati total, keypad hilang">' +
          esc(kendalaTeks || '') + '</textarea>' +
      '</label>' +
      '<label class="mc-field" style="margin-top:8px"><span class="mc-lbl">Kondisi / Kelengkapan Unit</span>' +
        '<textarea class="mc-inp" id="dIntakeCondition" rows="2" placeholder="Contoh: Sim Tray, Battery, lecet pemakaian">' +
          esc(kondisiTeks || '') + '</textarea>' +
      '</label>';
    if (canShowHandling) {
      html += '<label class="mc-field" style="margin-top:8px"><span class="mc-lbl">Penanganan</span>' +
        '<textarea class="mc-inp" id="dHandling" rows="2" placeholder="Contoh: ganti LCD, ganti baterai, perbaikan tombol luar dalam">' +
          esc(o.handling || '') + '</textarea>' +
      '</label>';
    }
    html += '<p class="mc-hint sm" id="dSavedHint"></p>';

    var statusOpts = (STATUS_TRANS[o.serviceStatus] || []).filter(function (st) {
      if (st === 'Return' && o.serviceStatus !== 'Done Diambil') return false;
      return true;
    });

    if (isDoneDiambil) {
      // ========================================================
      // TATA ULANG KHUSUS STATUS "DONE DIAMBIL" (RAPI, SIMPLE & MINIMALIS)
      // ========================================================

      // 4. Rincian Biaya & Pelunasan (Seksi Gabungan)
      var hasParts = !!(o.parts && o.parts.length);
      html += '<div class="mc-sec" id="qnBiaya">Rincian Biaya &amp; Pelunasan</div>' +
        '<div class="mc-money">' +
          '<div><span>Total Biaya</span><b>' + rupiah(o.totalCost) + '</b></div>' +
          '<div' + (hasParts ? ' class="mc-row-accordion" id="dTogglePartAcc" role="button" tabindex="0" aria-expanded="false"' : '') + '>' +
            '<span>Modal Sparepart' +
              (hasParts ? ' <i class="mc-part-acc-arrow">▸</i> <small style="font-size:11px;color:var(--mc-txt2);font-weight:normal">(' + o.parts.length + ' part)</small>' : '') +
            '</span>' +
            '<b class="neg">' + rupiah(o.totalPart) + '</b>' +
          '</div>' +
        '</div>';

      // Sparepart dimasukkan ke dalam accordion di bawah Modal Sparepart (default tersembunyi, meluncur ke bawah saat diklik)
      if (hasParts) {
        html += '<div class="mc-part-acc" id="dPartAccBox">' +
          '<div class="mc-ptable" style="margin-top:-4px;margin-bottom:8px">';
        o.parts.forEach(function (p) {
          html += '<div class="mc-prow"><span>' + esc(p.partName) +
            '<em>' + esc(p.fundingSource) + '</em></span><b>' + rupiah(p.capitalCost) + '</b></div>';
        });
        html += '</div></div>';
      }

      html += '<div class="mc-money">' +
        '<div><span>Jasa</span><b class="' + (Number(o.serviceFee) < 0 ? 'neg' : 'pos') + '">' + rupiah(o.serviceFee) + '</b></div>' +
      '</div>';

      if (o.serviceFeeWarning) html += '<p class="mc-warn">' + esc(o.serviceFeeWarning) + '</p>';
      if (o.overpaidAmount) {
        html += '<p class="mc-warn">Kelebihan bayar ' + rupiah(o.overpaidAmount) + '. Catat sebagai refund atau koreksi.</p>';
      }

      // Bagian Pelunasan tergabung rapi di bawah rincian biaya
      if (o.warranty || o.paymentMethod) {
        html += '<div class="mc-money" style="margin-top:6px"><div><span>Garansi</span><b>' + esc(o.warranty || '-') + '</b></div>' +
          '<div><span>Metode Bayar</span><b>' + esc(o.paymentMethod || '-') + '</b></div></div>';
      }

      if (o.payments && o.payments.length) {
        html += '<div class="mc-ptable" style="margin-top:6px">';
        o.payments.forEach(function (p) {
          var extra = [];
          if (p.paymentMethod) extra.push('Metode: ' + esc(p.paymentMethod));
          if (p.warranty) extra.push('Garansi: ' + esc(p.warranty));
          html += '<div class="mc-prow"><span>' + tglJam(p.paidAt) + '<em>' + esc(p.paymentType) +
            (extra.length ? ' · ' + extra.join(' · ') : '') + '</em></span><b class="pos">+' +
            rupiah(p.amount) + '</b></div>';
        });
        html += '</div>';
      }

      if (o.bankUsed > 0) {
        html += '<div class="mc-money" style="margin-top:6px">' +
          '<div><span>Dipakai dari Dana Bank</span><b class="neg">' + rupiah(o.bankUsed) + '</b></div>' +
          '<div><span>Status Dana Bank</span><b class="pos">Lunas</b></div>' +
        '</div>';
      }

      // 5. Ubah Status
      var isDel = !!(o.isDeleted || o.deletedAt || o.serviceStatus === 'Terhapus');
      var canDelete = (o.serviceStatus === 'Done Diambil' && !isDel);
      var canRestore = isDel;

      html += '<div class="mc-sec" id="qnStatus">Ubah Status</div>' +
        '<div class="mc-acts mc-side">' +
          '<button class="mc-ghost-btn mc-save-side" id="dSaveSide">Simpan</button>' +
          '<div class="mc-drop mc-grow" id="dStatusDrop">' +
            '<button class="mc-ghost-btn" id="dStatusBtn">Status lain \u25be</button>' +
            '<div class="mc-dropmenu" id="dStatusMenu">' +
              (canRestore ? '' : (statusOpts || []).map(function (st) {
                var lbl = st === 'Done' ? 'Done (Revisi Nota)' : st;
                return '<button class="mc-pick" data-st="' + esc(st) + '">' + esc(lbl) + '</button>';
              }).join('')) +
              (canDelete ? '<button class="mc-pick mc-pick-bahaya" id="dHapusNota">Hapus garapan ini</button>' : '') +
              (canRestore ? '<button class="mc-pick mc-pick-aktifkan" id="dAktifkanNota">🔄 Aktifkan garapan</button>' : '') +
            '</div>' +
          '</div>' +
        '</div>';

    } else {
      // ========================================================
      // TAMPILAN UNTUK STATUS LAIN (PROGRESS, DONE, CANCEL, DSB)
      // ========================================================
      var tampilBayar = (o.serviceStatus === 'Done');
      html += '<div class="mc-sec" id="qnBiaya">Rincian Biaya &amp; Pelunasan</div>' +
        '<label class="mc-field"><span class="mc-lbl">Total Biaya (Rp)</span>' +
          '<div class="mc-calc-field">' +
            '<input class="mc-inp" id="dTotal" inputmode="text" placeholder="0" value="' +
            esc(o.totalCost != null && o.totalCost !== '' ? String(o.totalCost) : '') + '">' +
            '<button type="button" class="mc-btn-calc" data-target="dTotal" title="Buka Kalkulator Cerdas">🧮</button>' +
          '</div>' +
        '</label>' +
        '<div class="mc-money">' +
          '<div><span>Modal Sparepart</span><b class="neg">' + rupiah(o.totalPart) + '</b></div>' +
        '</div>';

      // Sparepart dimasukkan di bawah Modal Sparepart beserta tombol Tambah Sparepart
      if (o.parts && o.parts.length) {
        var hasFinalPay = (o.payments || []).some(function (pay) { return pay && pay.paymentType !== 'DP'; });
        var bisaHapusPart = o.serviceStatus !== 'Done Diambil' &&
          o.serviceStatus !== 'Cancel Diambil' &&
          o.serviceStatus !== 'Return Diambil' &&
          !hasFinalPay;
        html += '<div class="mc-ptable" style="margin-top:-4px;margin-bottom:8px">';
        o.parts.forEach(function (p) {
          html += '<div class="mc-prow"><span>' + esc(p.partName) +
            '<em>' + esc(p.fundingSource) + '</em></span><b>' + rupiah(p.capitalCost) + '</b>' +
            (bisaHapusPart ? '<button type="button" class="mc-x mc-x-sm" data-delpart="' + esc(p.id) + '" aria-label="Hapus ' + esc(p.partName) + '">\u2715</button>' : '') +
            '</div>';
        });
        html += '</div>';
      }
      html += '<button class="mc-ghost-btn" id="dAddPart" style="margin-top:-4px;margin-bottom:8px">+ Tambah Sparepart</button>';

      // Jasa
      var adaDp = (o.paid > 0 && !tampilBayar);
      html += '<div class="mc-money">' +
        '<div><span>Jasa</span><b class="' + (Number(o.serviceFee) < 0 ? 'neg' : 'pos') + '">' + rupiah(o.serviceFee) + '</b></div>' +
        (tampilBayar || adaDp
          ? '<div><span>' + (adaDp ? 'Uang Muka (DP)' : 'Sudah Dibayar') + '</span><b class="pos">' + rupiah(o.paid) + '</b></div>'
          : '') +
      '</div>';

      if (tampilBayar || adaDp) {
        html += '<div class="mc-money big"><div><span>' + (adaDp ? 'Sisa Tagihan' : 'Sisa Pelunasan') + '</span><b class="' +
          (o.remaining > 0 ? 'neg' : 'pos') + '">' + rupiah(o.remaining) + '</b></div></div>';
      }
      if (o.serviceFeeWarning) html += '<p class="mc-warn">' + esc(o.serviceFeeWarning) + '</p>';
      if (o.overpaidAmount) {
        html += '<p class="mc-warn">Kelebihan bayar ' + rupiah(o.overpaidAmount) + '. Catat sebagai refund atau koreksi.</p>';
      }

      // Pembayaran
      if (tampilBayar || adaDp) {
        html += '<div class="mc-money" style="margin-top:6px"><div><span>Riwayat Pembayaran</span><b>' +
          (o.payments.length ? o.payments.length + ' transaksi' : 'Belum ada') + '</b></div></div>';
        if (o.payments.length) {
          html += '<div class="mc-ptable">';
          o.payments.forEach(function (p) {
            var extra = [];
            if (p.paymentMethod) extra.push('Metode: ' + esc(p.paymentMethod));
            if (p.warranty) extra.push('Garansi: ' + esc(p.warranty));
            html += '<div class="mc-prow"><span>' + tglJam(p.paidAt) + '<em>' + esc(p.paymentType) +
              (extra.length ? ' · ' + extra.join(' · ') : '') + '</em></span><b class="pos">+' +
              rupiah(p.amount) + '</b></div>';
          });
          html += '</div>';
        } else {
          html += '<p class="mc-empty sm">Belum ada pembayaran.</p>';
        }
      }

      if (o.warranty || o.paymentMethod) {
        html += '<div class="mc-money"><div><span>Garansi</span><b>' + esc(o.warranty || '-') + '</b></div>' +
          '<div><span>Metode Bayar</span><b>' + esc(o.paymentMethod || '-') + '</b></div></div>';
      }

      // Dana Bank
      if (o.bankUsed > 0) {
        var bankSisa = o.bankUsed - o.bankReturned;
        html += '<div class="mc-money" style="margin-top:6px"><div><span>Dipakai dari Dana Bank</span><b class="neg">' + rupiah(o.bankUsed) + '</b></div>' +
          '<div><span>Sudah dikembalikan</span><b class="pos">' + rupiah(o.bankReturned) + '</b></div></div>';
      }

      // Nota garansi pelanggan
      if (tampilNota) html += '<div class="mc-sec" id="qnNota">Nota Garansi</div>';
      if (o.noteIssued && o.warrantyNote) {
        var wn = o.warrantyNote;
        html += '<div class="mc-noteok">' +
          '<div class="mc-noteok-head"><b>Nota #' + esc(wn.numberLabel) + '</b>' +
          (wn.revoked
            ? '<span class="mc-badge neg">Link dicabut</span>'
            : '<span class="mc-badge ok">Aktif</span>') +
          '</div>' +
          '<div class="mc-kv"><span>Terbit</span><b>' + tglJam(wn.issuedAt) + '</b></div>' +
          '<div class="mc-kv"><span>Garansi</span><b>' + (Number(wn.warrantyDays) > 0 ? (wn.warrantyDays + ' hari &middot; sampai ' + tglJam(wn.warrantyUntil)) : 'Non Garansi') + '</b></div>' +
          '<div class="mc-acts" style="margin-top:8px">' +
            '<button class="mc-primary" id="nOpen">Lihat Nota</button>' +
            '<button class="mc-ghost-btn" id="nCopy">Salin Link</button>' +
            '<button class="mc-ghost-btn" id="nWa"' + (wn.whatsapp || '' ? '' : ' hidden') + '>Bagikan WhatsApp</button>' +
          '</div>' +
          '<div class="mc-row2" style="margin-top:6px">' +
            '<button class="mc-ghost-btn" id="nPrint">Cetak / PDF</button>' +
            (wn.revoked
              ? '<button class="mc-ghost-btn danger" id="nRevoke">Batalkan Pencabutan</button>'
              : '<button class="mc-ghost-btn danger" id="nRevoke">Cabut Link Nota</button>') +
          '</div>' +
        '</div>';
      } else if (o.canIssueNote) {
        html += '<button class="mc-next" id="nIssue">Terbitkan Nota Garansi ' +
          '<em>\u00b7 buat nomor, garansi 60 hari, dan link</em></button>';
      }

      // Ubah Status
      var isDel = !!(o.isDeleted || o.deletedAt || o.serviceStatus === 'Terhapus');
      var canDelete = ((o.serviceStatus === 'Done Diambil' || o.serviceStatus === 'Cancel Diambil') && !isDel);
      var canRestore = isDel;

      html += '<div class="mc-sec" id="qnStatus">Ubah Status</div>';
      var NEXT_ST = {
        'Progress': 'Done',
        'Done': 'Done Diambil',
        'Cancel': 'Cancel Diambil',
        'Return': 'Return Diambil'
      };
      var NEXT_LBL = {
        'Done': '\u2713 Selesai (Done)',
        'Done Diambil': '\u2713 Sudah Diambil & Lunas',
        'Cancel Diambil': '\u2713 Unit Cancel Sudah Diambil',
        'Return Diambil': '\u2713 Unit Return Sudah Diambil'
      };
      var nextWant = (!canRestore && o.serviceStatus !== 'Cancel Diambil') ? NEXT_ST[o.serviceStatus] : null;
      if (nextWant && statusOpts.indexOf(nextWant) >= 0) {
        html += '<button type="button" class="mc-primary sm mc-next" id="dNextSt" data-st="' + esc(nextWant) + '">' +
          esc(NEXT_LBL[nextWant] || nextWant) + '</button>';
      }
      var hasMenuItems = (!canRestore && statusOpts && statusOpts.length > 0) || canDelete || canRestore;
      html += '<div class="mc-acts mc-side">' +
        '<button class="mc-ghost-btn mc-save-side" id="dSaveSide">Simpan</button>' +
        (hasMenuItems ? ('<div class="mc-drop mc-grow" id="dStatusDrop">' +
          '<button class="mc-ghost-btn" id="dStatusBtn">' + (nextWant && statusOpts.indexOf(nextWant) >= 0 ? 'Status lain' : 'Ubah Status') + ' \u25be</button>' +
          '<div class="mc-dropmenu" id="dStatusMenu">' +
            (canRestore ? '' : (statusOpts || []).map(function (st) {
              return '<button class="mc-pick" data-st="' + esc(st) + '">' + esc(st) + '</button>';
            }).join('')) +
            (canDelete ? '<button class="mc-pick mc-pick-bahaya" id="dHapusNota">Hapus garapan ini</button>' : '') +
            (canRestore ? '<button class="mc-pick mc-pick-aktifkan" id="dAktifkanNota">🔄 Aktifkan garapan</button>' : '') +
          '</div>' +
        '</div>') : '') +
      '</div>';
    }

    html += '</div>';
    s.innerHTML = html;
    bindDetail();
    // Restore pola tersimpan di layar detail (read-only visual)
    var detailPat = document.querySelector('.mc-detail-lock .mc-pcanvas');
    var detailSec = document.querySelector('.mc-detail-lock #fPatSecret');
    if (detailPat && detailSec && detailSec.value) {
      var _saved = (window.MascimLocal && MascimLocal.parsePattern) ? MascimLocal.parsePattern(detailSec.value) : [];
      if (_saved.length > 0) {
        var _grid = detailPat.parentElement.querySelector('.mc-pgrid');
        var _d = '';
        for (var _i = 0; _i < _saved.length; _i++) {
          var _x = _saved[_i].x * 100;
          var _y = _saved[_i].y * 100;
          _d += (_i ? 'L' : 'M') + _x.toFixed(2) + ' ' + _y.toFixed(2) + ' ';
          var _idx = Math.round(_saved[_i].y * 2) * 3 + Math.round(_saved[_i].x * 2);
          var _dot = document.querySelector('.mc-detail-lock [data-dot="' + _idx + '"]');
          if (_dot) _dot.classList.add('hit');
        }
        detailPat.innerHTML = '<path d="' + _d + '" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>';
      }
    }
  }

  function kv(k, v) {
    return '<div class="mc-kv"><span>' + esc(k) + '</span><b>' + (v === '' ? '-' : v) + '</b></div>';
  }

  // Ubah status nota. Dipakai oleh dropdown "Ubah Status" dan oleh tombol
  // dari dropdown "Ubah Status", jadi semuanya lewat satu jalur yang sama (satu tempat
  // untuk validasi, pesan sukses, dan penanganan error).
  function applyStatus(orderId, want, extraPayload) {
    var payload = Object.assign({ service_status: want }, extraPayload || {});
    return api('POST', '/api/mascim/services/' + encodeURIComponent(orderId) + '/status', payload)
      .then(function () {
        loadDetail(orderId); reload();
        toast('Status: ' + want);
      })
      .catch(function (er) { alertErr(er.message); throw er; });
  }

  function openRevisionDoneSheet(o) {
    if (!o) return;
    var chips = [
      'Salah nominal biaya',
      'Revisi sparepart / modal',
      'Salah metode bayar',
      'Salah masa garansi',
      'Salah catatan penanganan',
      'Salah input data'
    ];
    var chipHtml = chips.map(function (c) {
      return '<button type="button" class="mc-reason-chip" data-revchip="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('');

    var useUnifiedRev = !!(w.AppLock && typeof w.AppLock.isEnabled === 'function' && w.AppLock.isEnabled() && typeof w.AppLock.verifyOwner === 'function');
    sheetOrWarn('Kembalikan ke Done (Revisi Nota)',
      '<div class="mc-pin-dialog">' +
        '<p class="mc-hint">Status nota akan dikembalikan dari <b>Done Diambil</b> ke <b>Done</b> agar nota bisa direvisi. Pencatatan pelunasan akhir (Cashflow Alima &amp; Dana Bank) akan dibatalkan otomatis sampai nota diselesaikan ulang.</p>' +
        '<div>' +
          '<span class="mc-lbl">Pilih cepat alasan (opsional):</span>' +
          '<div class="mc-reason-chips" id="dRevChips">' + chipHtml + '</div>' +
        '</div>' +
        '<label class="mc-field">' +
          '<span class="mc-lbl">Alasan Revisi Nota *</span>' +
          '<textarea class="mc-inp" id="dRevReason" rows="2" placeholder="Tulis alasan revisi nota (wajib diisi)..."></textarea>' +
        '</label>' +
        (useUnifiedRev
          ? '<p class="mc-hint" style="margin:2px 0 0;color:#34d399;font-size:12px;">🔒 Dilindungi PIN login &amp; sidik jari (Finger on Display).</p>'
          : '<label class="mc-field">' +
              '<span class="mc-lbl">PIN Owner (4 Digit) *</span>' +
              '<input class="mc-inp mc-pin-inp" id="dRevPin" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="\u2022\u2022\u2022\u2022">' +
            '</label>') +
        '<p class="mc-warn" id="dRevErr" style="display:none;margin:0;"></p>' +
      '</div>',
      function (body) {
        var reasonInp = $('#dRevReason', body);
        var pinInp = $('#dRevPin', body);
        var errBox = $('#dRevErr', body);
        var chipBtns = $$('[data-revchip]', body);

        function showErr(msg) {
          if (!errBox) { alertErr(msg); return; }
          errBox.textContent = msg;
          errBox.style.display = 'block';
        }
        function clearErr() {
          if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
        }

        chipBtns.forEach(function (ch) {
          ch.addEventListener('click', function () {
            clearErr();
            var label = ch.getAttribute('data-revchip') || '';
            var cur = reasonInp ? reasonInp.value.trim() : '';
            var wasOn = ch.classList.contains('on');
            chipBtns.forEach(function (x) { x.classList.remove('on'); });
            if (!wasOn) {
              ch.classList.add('on');
              if (reasonInp) {
                if (!cur || chips.indexOf(cur) >= 0) {
                  reasonInp.value = label;
                } else if (cur.toLowerCase().indexOf(label.toLowerCase()) < 0) {
                  reasonInp.value = label + ' — ' + cur;
                }
              }
            } else if (reasonInp && cur === label) {
              reasonInp.value = '';
            }
          });
        });

        if (reasonInp) reasonInp.addEventListener('input', clearErr);
        if (pinInp) pinInp.addEventListener('input', function () {
          pinInp.value = String(pinInp.value || '').replace(/\D/g, '').slice(0, 4);
          clearErr();
        });

        var b = document.createElement('button');
        b.className = 'mc-primary';
        b.style.marginTop = '8px';
        b.textContent = useUnifiedRev ? 'Verifikasi & Kembalikan ke Done' : 'Kembalikan ke Done & Revisi';

        function runRev(reason, authPayload) {
          clearErr();
          b.disabled = true;
          b.textContent = 'Memproses...';
          var meta = { reason: reason };
          if (authPayload.owner_ticket) meta.owner_ticket = authPayload.owner_ticket;
          if (authPayload.owner_pin) meta.owner_pin = authPayload.owner_pin;
          applyStatus(o.id, 'Done', meta)
            .then(function () {
              tutupSheet();
              toast('Dikembalikan ke Done — silakan revisi nota');
            })
            .catch(function (er) {
              b.disabled = false;
              b.textContent = useUnifiedRev ? 'Verifikasi & Kembalikan ke Done' : 'Kembalikan ke Done & Revisi';
              showErr((er && er.message) || 'Gagal mengembalikan status nota.');
            });
        }

        b.addEventListener('click', function () {
          if (b.disabled) return;
          var reason = reasonInp ? reasonInp.value.trim() : '';
          if (!reason) {
            showErr('Alasan revisi nota wajib diisi.');
            if (reasonInp) reasonInp.focus();
            return;
          }
          if (useUnifiedRev) {
            w.AppLock.verifyOwner({
              title: 'Revisi Nota Servis HP',
              subtitle: 'Masukkan PIN login atau sentuh sidik jari'
            }).then(function (res) {
              if (!res || !res.ok) return;
              runRev(reason, { owner_ticket: res.ticket });
            });
            return;
          }
          var pin = pinInp ? String(pinInp.value || '').trim() : '';
          if (!/^\d{4}$/.test(pin) || pin !== '1234') {
            showErr('PIN Owner salah. Masukkan 4 digit PIN Owner yang benar.');
            if (pinInp) { pinInp.value = ''; pinInp.focus(); }
            return;
          }
          runRev(reason, { owner_pin: pin });
        });
        body.appendChild(b);
      });
  }

  /* Kepala sticky tetap utuh dan stabil, tidak lagi berganti kelas saat digulir
     sehingga tombol navigasi dan panel langkah tidak pernah hilang-timbul atau berkedip cepat. */
  function bindStickySlim() {}

  function bindDetail() {
    bindStickySlim();
    /* Navigasi cepat antar-seksi. Hanya menggulir — tidak menyentuh status
       atau data apa pun, jadi aman dipasang di layar detail. */
    var _qn = document.querySelector('.mc-quicknav');
    if (_qn) {
      _qn.addEventListener('click', function (e) {
        var b = e.target.closest('[data-qn]');
        if (!b) return;
        var target = document.getElementById(b.dataset.qn);
        if (!target) return;
        Array.prototype.forEach.call(_qn.querySelectorAll('button'), function (x) {
          x.classList.remove('on');
        });
        b.classList.add('on');
        /* Gulir sendiri, jangan scrollIntoView: kepala detail menempel
           (sticky) dan mengecil saat digulir, jadi posisi tujuan dihitung
           dari tinggi kepala versi ringkas supaya judul seksi tidak
           tertutup. */
        var scrEl = document.getElementById('mcScreen');
        var headEl = scrEl && scrEl.querySelector('.mc-sticky');
        var headH = headEl ? (headEl.offsetHeight + 8) : 130;
        if (scrEl) {
          var y = target.getBoundingClientRect().top -
                  scrEl.getBoundingClientRect().top + scrEl.scrollTop - headH;
          scrEl.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
        } else {
          target.scrollIntoView({ block: 'start' });
        }
        TG.haptic('select');
      });
    }

    /* Buka/tutup kunci tersimpan di layar detail. Hanya soal tampilan. */
    var lockTgl = $('#dLockToggle');
    if (lockTgl) {
      lockTgl.addEventListener('click', function () {
        var box = $('#dLockBox');
        if (!box) return;
        var tutup = box.classList.toggle('mc-none');
        lockTgl.setAttribute('aria-expanded', tutup ? 'false' : 'true');
        var ic = lockTgl.querySelector('i');
        if (ic) ic.textContent = tutup ? '\u25b8' : '\u25be';
        TG.haptic('select');
      });
    }

    /* Accordion buka-tutup rincian sparepart pada modal sparepart */
    var togglePartBtn = $('#dTogglePartAcc');
    var partAccBox = $('#dPartAccBox');
    if (togglePartBtn && partAccBox) {
      togglePartBtn.addEventListener('click', function () {
        var isOpen = partAccBox.classList.toggle('mc-open');
        togglePartBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if (window.TG && TG.haptic) TG.haptic('select');
      });
      togglePartBtn.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          togglePartBtn.click();
        }
      });
    }

    // Penyimpanan otomatis: nilai dikirim saat kursor berpindah dari kolom,
    // bukan lewat tombol. Dua kolom memakai satu jalur supaya tidak ada
    // permintaan yang saling menimpa ketika keduanya berubah berdekatan.
    var sedangSimpan = false;
    // Penanda kecil di bawah kolom: memberi tahu penanganan sudah benar-benar
    // tersimpan, jadi tidak perlu menebak apakah tombol status bisa dipakai.
    function markTersimpan(pesan) {
      var el = $('#dSavedHint');
      if (el) el.textContent = pesan || '\u2713 Tersimpan';
    }

    function simpanOtomatis(bidang, nilai, label) {
      if (sedangSimpan) return;
      var id = idNota();
      if (!id) { alertErr('Nota ini belum punya identitas. Muat ulang halamannya.'); return; }
      sedangSimpan = true;
      api('PATCH', '/api/mascim/services/' + encodeURIComponent(id), bidang)
        .then(function (r) {
          sedangSimpan = false;
          if (r.service) { M.current = r.service; M.id = r.service.id; }
          toast(label + ' tersimpan');
          markTersimpan('\u2713 ' + label + ' tersimpan');
          reload();
        })
        .catch(function (err) {
          sedangSimpan = false;
          alertErr('Gagal menyimpan ' + label.toLowerCase() + ': ' + (err && err.message || err));
        });
    }
    // Id nota selalu diambil dari nota yang sedang tampil, bukan dari
    // penanda yang bisa saja tertinggal.
    function idNota() {
      return (M.current && M.current.id) || M.id;
    }

    // Tombol Simpan di sebelah Ubah Status: menyimpan penanganan DAN total
    // biaya sekaligus, dengan umpan balik yang jelas.
    var sideSave = $('#dSaveSide');
    if (sideSave) {
      sideSave.addEventListener('click', function () {
        if (sedangSimpan || M.lock) return;
        var id = idNota();
        if (!id) { alertErr('Nota ini belum punya identitas. Muat ulang halamannya.'); return; }
        var tEl = $('#dTotal'), hEl = $('#dHandling'), cEl = $('#dComplaint'), condEl = $('#dIntakeCondition');
        var biaya = tEl ? smartVal(tEl.value) : null;
        var handling = hEl ? hEl.value.trim() : '';
        var complaint = cEl ? cEl.value.trim() : '';
        var intakeCond = condEl ? condEl.value.trim() : '';
        sedangSimpan = true;
        sideSave.disabled = true;
        var isi = {};
        if (biaya !== null && (!M.current || biaya !== M.current.totalCost)) isi.total_cost = biaya;
        if (hEl && handling !== (M.current ? (M.current.handling || '') : '')) isi.handling = handling;
        if (cEl && complaint && complaint !== (M.current ? (M.current.complaint || '') : '')) {
          isi.complaint = complaint;
        }
        if (condEl && intakeCond !== (M.current ? (M.current.intakeCondition || '') : '')) {
          isi.intake_condition = intakeCond;
        }
        if (!Object.keys(isi).length) {
          sedangSimpan = false;
          sideSave.disabled = false;
          sideSave.textContent = '\u2713 Sudah tersimpan';
          setTimeout(function () { sideSave.textContent = 'Simpan'; }, 1400);
          return;
        }
        api('PATCH', '/api/mascim/services/' + encodeURIComponent(id), isi)
          .then(function (r) {
            sedangSimpan = false;
            if (r.service) { M.current = r.service; M.id = r.service.id; }
            sideSave.textContent = '\u2713 Tersimpan';
            setTimeout(function () { sideSave.textContent = 'Simpan'; }, 1400);
            markTersimpan();
            loadDetail(id);
          })
          .catch(function (err) {
            sedangSimpan = false;
            sideSave.disabled = false;
            sideSave.textContent = 'Simpan';
            alertErr('Gagal menyimpan: ' + (err && err.message || err));
          });
      });
    }

    var dTotal = $('#dTotal');
    if (dTotal) {
      setupSmartCalcInput(dTotal, 'Total Biaya Servis', function (v) {
        if (M.current && v === M.current.totalCost) return;
        simpanOtomatis({ total_cost: v }, v, 'Total Biaya');
      });
    }
    var dHandling = $('#dHandling');
    if (dHandling) {
      dHandling.addEventListener('blur', function () {
        var v = dHandling.value.trim();
        if (M.current && v === (M.current.handling || '')) return;
        simpanOtomatis({ handling: v }, v, 'Penanganan');
      });
    }
    var dComplaint = $('#dComplaint');
    if (dComplaint) {
      dComplaint.addEventListener('blur', function () {
        var v = dComplaint.value.trim();
        if (!v) {
          if (M.current && M.current.complaint) dComplaint.value = M.current.complaint;
          return;
        }
        if (M.current && v === (M.current.complaint || '')) return;
        simpanOtomatis({ complaint: v }, v, 'Kendala');
      });
    }
    var dIntakeCond = $('#dIntakeCondition');
    if (dIntakeCond) {
      dIntakeCond.addEventListener('blur', function () {
        var v = dIntakeCond.value.trim();
        if (M.current && v === (M.current.intakeCondition || '')) return;
        simpanOtomatis({ intake_condition: v }, v, 'Kondisi Unit');
      });
    }
    var s = screen();
    var o = M.current;

    // Tombol "Ubah Status" sekarang dropdown inline (bukan sheet). Hanya
    // pilihan status yang valid sesuai status saat ini yang ditawarkan.
    var statusBtn = $('#dStatusBtn');
    if (statusBtn) statusBtn.addEventListener('click', function () {
      var menu = $('#dStatusMenu');
      if (!menu) return;
      var open = menu.style.display === 'block';
      menu.style.display = open ? '' : 'block';
    });
    // Tutup dropdown kalau user mengklik di luar. Listener dipasang satu kali
    // saja (dijaga flag) — kalau ditambah tiap kali detail dirender, penumpukan
    // listener membuat satu klik memicu banyak handler sekaligus.
    if (!dropOutsideBound) {
      dropOutsideBound = true;
      document.addEventListener('click', function (e) {
        var menu = $('#dStatusMenu');
        var drop = $('#dStatusDrop');
        if (!menu || !drop) return;
        if (drop.contains(e.target)) return;
        menu.style.display = '';
      });
    }
    function getLegacyOwnerPin() {
      var pin = '1234';
      try {
        var rawR = w.localStorage ? w.localStorage.getItem('nava_ronce_data_v2') : null;
        if (rawR) {
          var pR = JSON.parse(rawR);
          if (pR && Array.isArray(pR.users)) {
            var own = pR.users.filter(function (u) { return u && u.role === 'owner'; })[0];
            if (own && own.pin) pin = String(own.pin).trim();
          }
        }
      } catch (eP) {}
      return pin || '1234';
    }

    function konfirmasiPinOwner(opts, onValid) {
      opts = opts || {};
      var judul = opts.judul || 'Validasi PIN Owner';
      var pesan = opts.pesan || 'Konfirmasi keamanan Owner untuk melanjutkan:';
      var btnTeks = opts.btnTeks || 'Konfirmasi';
      var isDanger = !!opts.isDanger;
      var useUnified = !!(w.AppLock && typeof w.AppLock.isEnabled === 'function' && w.AppLock.isEnabled() && typeof w.AppLock.verifyOwner === 'function');

      var html = '<div class="mc-pin-dialog">' +
        '<p class="mc-hint" style="margin:0 0 10px;line-height:1.5;">' + pesan + '</p>' +
        (useUnified
          ? '<p class="mc-hint" style="margin:0;color:#34d399;font-size:12px;">🔒 Verifikasi menggunakan PIN login &amp; sidik jari (Finger on Display).</p>'
          : '<label class="mc-field">' +
              '<span class="mc-lbl">PIN Owner (4 Angka) *</span>' +
              '<input class="mc-inp mc-pin-inp" type="password" id="dInputOwnerPin" maxlength="4" pattern="[0-9]*" inputmode="numeric" placeholder="••••" autocomplete="off">' +
            '</label>' +
            '<p class="mc-warn sm" id="dOwnerPinErr" style="display:none;margin-top:6px;font-weight:600;"></p>') +
        '<div class="mc-row2" style="margin-top:14px;gap:8px;">' +
          '<button type="button" class="mc-ghost-btn" id="dBtnPinBatal">Batal</button>' +
          '<button type="button" class="mc-primary' + (isDanger ? ' danger' : '') + '" id="dBtnPinSubmit">' + esc(btnTeks) + '</button>' +
        '</div>' +
      '</div>';

      sheetOrWarn(judul, html, function (body) {
        var pinInp = $('#dInputOwnerPin', body);
        var errEl = $('#dOwnerPinErr', body);
        var btnBatal = $('#dBtnPinBatal', body);
        var btnSubmit = $('#dBtnPinSubmit', body);

        if (pinInp) {
          setTimeout(function () { try { pinInp.focus(); } catch (eF) {} }, 200);
          pinInp.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
              e.preventDefault();
              btnSubmit && btnSubmit.click();
            }
          });
        }
        if (btnBatal) {
          btnBatal.addEventListener('click', function () { tutupSheet(); });
        }
        if (btnSubmit) {
          btnSubmit.addEventListener('click', function () {
            if (useUnified) {
              w.AppLock.verifyOwner({
                title: judul.replace(/^[^\w]+/, '').trim() || 'Verifikasi Owner',
                subtitle: 'Masukkan PIN login atau sentuh sidik jari'
              }).then(function (res) {
                if (!res || !res.ok) return;
                tutupSheet();
                if (window.TG && TG.haptic) TG.haptic('success');
                onValid(res.ticket);
              });
              return;
            }
            var val = (pinInp ? pinInp.value : '').trim();
            if (val !== getLegacyOwnerPin()) {
              if (errEl) {
                errEl.textContent = 'PIN Owner salah! Masukkan 4 angka PIN yang benar.';
                errEl.style.display = 'block';
              }
              if (pinInp) {
                pinInp.value = '';
                pinInp.focus();
              }
              if (window.TG && TG.haptic) TG.haptic('error');
              return;
            }
            tutupSheet();
            if (window.TG && TG.haptic) TG.haptic('success');
            onValid('');
          });
        }
      });
    }

    // Tombol Hapus: memindahkan nota ke pool sementara Nota Terhapus dengan validasi PIN Owner
    var hapusNotaBtn = $('#dHapusNota');
    if (hapusNotaBtn) hapusNotaBtn.addEventListener('click', function () {
      var menuH = $('#dStatusMenu');
      if (menuH) menuH.style.display = '';
      var idH = idNota();
      if (!idH) { alertErr('Nota ini belum punya identitas. Muat ulang halamannya.'); return; }
      var o = M.current || {};
      var ref = refNota(o);
      var info = (o.customerName ? o.customerName : '') + (o.device ? ' — ' + o.device : '');

      konfirmasiPinOwner({
        judul: '⚠️ Hapus Garapan — Owner',
        pesan: 'Pindahkan garapan <b>' + esc(ref) + '</b>' + (info ? ' (' + esc(info) + ')' : '') +
          ' ke pool sementara <b>Nota Terhapus</b>?<br><br>' +
          'Nota ini akan dikeluarkan dari daftar nota aktif dan dapat dipulihkan sewaktu-waktu.',
        btnTeks: 'Ya, Hapus Garapan',
        isDanger: true
      }, function () {
        api('DELETE', '/api/mascim/services/' + encodeURIComponent(idH), { fromFinal: true, hard: false })
          .then(function () {
            M.current = null;
            M.id = '';
            renderList();
            toast('Nota dipindahkan ke pool Nota Terhapus');
            if (w.Sync && typeof w.Sync.push === 'function') w.Sync.push();
          })
          .catch(function (err) {
            alertErr('Gagal menghapus: ' + (err && err.message ? err.message : 'tidak diketahui'));
          });
      });
    });

    // Tombol "Aktifkan garapan" di bawah Hapus garapan ini (memulihkan nota terhapus dengan validasi PIN Owner)
    function jalankanAktifkanNota() {
      var menuH = $('#dStatusMenu');
      if (menuH) menuH.style.display = '';
      var idH = idNota();
      if (!idH) { alertErr('Nota ini belum punya identitas. Muat ulang halamannya.'); return; }
      var o = M.current || {};
      var ref = refNota(o);
      var info = (o.customerName ? o.customerName : '') + (o.device ? ' — ' + o.device : '');

      konfirmasiPinOwner({
        judul: '🔄 Aktifkan Garapan — Owner',
        pesan: 'Aktifkan kembali garapan <b>' + esc(ref) + '</b>' + (info ? ' (' + esc(info) + ')' : '') +
          ' ke daftar <b>Nota Aktif Mas Cim</b>?<br><br>' +
          'Setoran otomatis Cashflow Alima dan Kas Wajib 10% juga akan dipulihkan seperti semula.',
        btnTeks: 'Ya, Aktifkan Garapan',
        isDanger: false
      }, function () {
        api('POST', '/api/mascim/services/' + encodeURIComponent(idH) + '/restore')
          .then(function () {
            toast('Garapan berhasil diaktifkan kembali. Setoran Cashflow Alima & Kas Wajib telah dipulihkan.');
            loadDetail(idH);
            reload();
            if (w.TxUI && typeof w.TxUI.render === 'function') {
              try { w.TxUI.render(); } catch (eTx) {}
            }
            if (w.Sync && typeof w.Sync.push === 'function') w.Sync.push();
          })
          .catch(function (err) {
            alertErr('Gagal mengaktifkan garapan: ' + (err && err.message ? err.message : err));
          });
      });
    }
    var aktifkanNotaBtn = $('#dAktifkanNota');
    if (aktifkanNotaBtn) aktifkanNotaBtn.addEventListener('click', jalankanAktifkanNota);
    var aktifkanCepatBtn = $('#dBtnAktifkanCepat');
    if (aktifkanCepatBtn) aktifkanCepatBtn.addEventListener('click', jalankanAktifkanNota);

    var statusMenu = $('#dStatusMenu');
    // Status final tidak punya pilihan berikutnya, jadi menu-nya memang tidak
    // ada. Jangan pernah dereference langsung — kalau tidak, error ini
    // menghentikan seluruh penempelan listener di bawah (Ubah Status/Simpan/
    // Tambah Pembayaran/Hapus ikut mati semua).
    if (statusMenu) statusMenu.addEventListener('click', function (e) {
      var st = e.target.closest('[data-st]');
      if (!st) return;
      pilihStatus(st.dataset.st);
    });
    // Tombol satu-ketuk "langkah berikutnya": memakai jalur yang SAMA dengan
    // dropdown, jadi syarat penanganan & sheet garansi tetap berlaku.
    var nextSt = $('#dNextSt');
    if (nextSt) nextSt.addEventListener('click', function () { pilihStatus(nextSt.dataset.st); });

    function pilihStatus(want) {
      if (!o) return;
      if (!statusMenu) statusMenu = { style: {} };
      statusMenu.style.display = '';
      if (want === 'Done' && o.serviceStatus === 'Done Diambil') {
        statusMenu.style.display = 'none';
        openRevisionDoneSheet(o);
        return;
      }
      // Menutup nota jadi "Done Diambil" tidak langsung mengubah status:
      // garansi dan metode pembayaran harus dipilih dulu lewat sheet, dan
      // tombol submit di sheet itulah yang benar-benar menutup nota. Jadi
      // tidak ada nota "Done Diambil" yang tanpa garansi.
      if (want === 'Done Diambil') {
        // Syarat wajib: penanganan harus terisi lebih dulu. Nota yang ditutup
        // tanpa keterangan pekerjaan tidak bisa ditindaklanjuti Exceptions,
        // dan biaya pun tidak bisa dipertanggungjawabkan ke pelanggan.
        // Ditahan di sini, bukan hanya di lapisan data, supaya sheet garansi tidak
        // pernah terbuka untuk nota yang belum lengkap.
        // Yang dibaca adalah kolom yang SEDANG diketik, bukan salinan nota
        // di memori. Kolom bisa sudah berisi teks sementara catatannya masih
        // kosong karena simpan otomatisnya belum selesai; membaca yang lama
        // membuat penanganan yang sudah diketik tetap dianggap kosong.
        var el = $('#dHandling');
        var ketik = el ? el.value.trim() : '';
        var tersimpan = (o.handling || '').trim();
        if (!ketik && !tersimpan) {
          alertErr('Penanganan wajib diisi sebelum status diubah ke Done Diambil.\n\n' +
            'Tulis dulu apa yang dikerjakan pada nota ini — kolomnya ada di ' +
            'bagian "Penanganan" pada layar ini.');
          statusMenu.style.display = 'none';
          if (el) { el.focus(); el.scrollIntoView({ block: 'center' }); }
          return;
        }
        // Tombol status bisa ditekan sebelum blur sempat menyimpan. Simpan
        // dulu, baru buka sheet — kalau tidak, nota bisa tertutup tanpa
        // penanganan ikut tersimpan.
        if (ketik && ketik !== tersimpan) {
          statusMenu.style.display = 'none';
          var idGuard = idNota();
          if (!idGuard) { alertErr('Nota ini belum punya identitas. Muat ulang halamannya.'); return; }
          api('PATCH', '/api/mascim/services/' + encodeURIComponent(idGuard), { handling: ketik })
            .then(function () {
              markTersimpan('\u2713 Penanganan tersimpan');
              return loadDetail(idGuard).catch(function () { return null; });
            })
            .then(function () { openConfirmSheet(); })
            .catch(function (err) {
              alertErr('Gagal menyimpan penanganan: ' + (err && err.message || err));
              statusMenu.style.display = '';
            });
          return;
        }
        statusMenu.style.display = 'none';
        openConfirmSheet();
        return;
      }
      applyStatus(o.id, want);
    }

    // Tombol aksi besar dihapus: perubahan status hanya lewat dropdown
    // "Ubah Status", jadi tidak ada dua jalur yang bisa berbeda.

    // Tombol "Edit Data" membuka form isian nota.
    // Tombol Edit dihapus: Penanganan dan Total Biaya bisa langsung diketik
    // di layar ini, jadi tidak perlu membuka form.

    // --- Nota garansi pelanggan ---
    // Terbitkan: hanya aktif setelah syarat terpenuhi. Mesin data tetap
    // memeriksa lagi, jadi menekan lewat Developer Tools tidak bisa membuat
    // nota terbit lebih awal.
    var issueBtn = $('#nIssue');
    if (issueBtn) issueBtn.addEventListener('click', function () {
      if (!M.current || issueBtn.disabled) return;
      issueBtn.disabled = true;
      var curId = M.current.id;
      var curWar = M.current.warranty;
      api('POST', '/api/mascim/services/' + encodeURIComponent(curId) + '/issue-note', { warranty: curWar })
        .then(function (r) {
          loadDetail(curId);
          toast(r.reused
            ? 'Nota #' + r.note.numberLabel + ' sudah ada — link sama, tidak dibuat baru'
            : 'Nota #' + r.note.numberLabel + ' terbit \u00b7 ' + (Number(r.note.warrantyDays) > 0 ? ('garansi ' + r.note.warrantyDays + ' hari') : 'Non Garansi'));
          setTimeout(function () { openNoteSheet(r.note); }, 250);
        })
        .catch(function (e) {
          issueBtn.disabled = false;
          toast(errMsg(e));
        });
    });

    var noteOpen = $('#nOpen');
    if (noteOpen) noteOpen.addEventListener('click', function () {
      if (!M.current) return;
      openNoteSheet(M.current.warrantyNote);
    });
    var noteCopy = $('#nCopy');
    if (noteCopy) noteCopy.addEventListener('click', function () {
      if (!M.current) return;
      var wn = M.current.warrantyNote;
      if (!wn) return;
      if (wn.revoked) { toast('Link sudah dicabut, tidak bisa disalin'); return; }
      // Tombol "salin" memakai link token online ringkas (atau mandiri sebagai cadangan)
      // supaya tautan tidak terpotong dan bisa dibuka dari HP mana pun.
      var link = (wn.token ? noteLink(wn, 'token') : '') || noteLink(wn, 'mandiri') || noteLink(wn, 'lokal');
      copyText(link, 'Link nota disalin');
    });
    var noteWa = $('#nWa');
    if (noteWa) noteWa.addEventListener('click', function () {
      if (!M.current) return;
      bagikanWhatsapp(M.current.warrantyNote);
    });
    var notePrint = $('#nPrint');
    if (notePrint) notePrint.addEventListener('click', function () {
      if (!M.current) return;
      cetakNota(M.current.warrantyNote);
    });
    var noteRevoke = $('#nRevoke');
    if (noteRevoke) noteRevoke.addEventListener('click', function () {
      if (!M.current) return;
      konfirmasiCabutNota(M.current.warrantyNote);
    });

    var partBtn = $('#dAddPart');
    if (partBtn) partBtn.addEventListener('click', function () { openPartSheet(); });

    // Hapus sparepart ditangani terpusat di bindGlobal() agar listener
    // tidak pernah menumpuk setiap layar detail digambar ulang.
  }

  // Menutup sheet dengan aman. Semua aksi Simpan memanggil ini; kalau w.App
  // tidak tersedia, menutup sheet tidak boleh melempar error karena itu
  // akan membatalkan penyimpanan yang sedang berjalan.
  /* =========================================================
     NOTA GARANSI — tampilan, link, berbagi, cetak
     =========================================================

     Semua isi yang ditampilkan ke pelanggan dibangun dari objek nota yang
     sudah disaring mesin data (lihat publicNote). Fungsi-fungsi di bawah
     TIDAK membaca data nota mentah, jadi tidak ada jalan bagi PIN, pola
     layar, modal sparepart, Dana Bank, atau catatan internal untuk ikut
     terbawa ke link, pesan WhatsApp, maupun cetakan.

  */
  function noteLink(wn, jenis) {
    if (!wn) return '';
    var dir = '';
    dir = w.ALIMA_BASE_URL || ''; if (!dir) { try { dir = w.location.href.split('#')[0].replace(/[^/]+$/, ''); } catch (e) { dir = ''; } }

    // Prioritas utama untuk tautan ringkas & stabil: token server Supabase
    // Token hanya ~76 karakter (bukan 700+ karakter seperti mandiri), sehingga
    // TIDAK PERNAH terpotong oleh batasan panjang intent/URL WhatsApp di Android.
    if (jenis === 'token' || (!jenis && wn.token)) {
      if (wn.token) return dir + 'nota?t=' + wn.token;
    }

    if (jenis === 'mandiri') {
      // Isi nota ikut di dalam tautan (cadangan bila offline)
      var muatan = '';
      try { muatan = (L && L.encodePublicNote) ? L.encodePublicNote(wn) : ''; } catch (e) { muatan = ''; }
      if (!muatan) return '';
      return dir + 'nota?s=' + muatan;
    }
    if (wn.token) return dir + 'nota?t=' + wn.token;
    var muatan2 = '';
    try { muatan2 = (L && L.encodePublicNote) ? L.encodePublicNote(wn) : ''; } catch (e) { muatan2 = ''; }
    return muatan2 ? (dir + 'nota?s=' + muatan2) : '';
  }

  // Satu-satunya sumber isi nota. Dipakai LIHAT, SALIN, WHATSAPP, dan CETAK
  // supaya keempat tampilan itu dijamin sama persis.
  function noteHtml(wn) {
    if (!wn) return '<p class="mc-empty">Nota belum diterbitkan.</p>';
    if (wn.revoked) {
      return '<div class="mc-noterevoked">' +
        '<b>Nota ini sudah dicabut</b>' +
        '<span>Link-nya tidak berlaku lagi. Hubungi Mas Cim Service HP bila ' +
        'masih membutuhkan info nota.</span></div>';
    }
    var h = '<div class="mc-note-doc">' +
      '<div class="mc-note-doc-head">' +
        '<div><span>Nota Service</span><b>#' + esc(wn.numberLabel) + '</b></div>' +
      '</div>';

    // Wajib sama persis dengan htmlNota() di nota.html. Kalau isinya berbeda,
    // apa yang terlihat saat preview bisa berbeda dari yang dilihat pelanggan
    // dari link — dan itu tidak boleh terjadi.
    h += '<div class="mc-sec">Pelanggan &amp; Unit</div>' +
      kv('Nama', esc(wn.customerName)) +
      kv('Unit', esc(wn.device)) +
      (wn.whatsapp ? kv('WhatsApp', esc(waSamar(wn.whatsapp))) : '');

    h += '<div class="mc-sec">Penanganan</div>' +
      kv('Penanganan akhir', esc(wn.handling || 'Tidak ada penanganan tambahan'));

    h += '<div class="mc-sec">Biaya &amp; Garansi</div>' +
      '<div class="mc-money big"><div><span>Total Biaya</span><b>' + rupiah(wn.totalCost) + '</b></div></div>' +
      kv('Masa Garansi', Number(wn.warrantyDays) > 0
        ? (wn.warrantyDays + ' hari · berlaku sampai ' + tglJam(wn.warrantyUntil))
        : 'Non Garansi') +
      kv('Tanggal Pengambilan', wn.takenAt ? tglJam(wn.takenAt) : 'Belum diambil');

    h += '</div>';
    return h;
  }

  // Nomor WhatsApp ditampilkan sebagian saja di nota. Link nota bisa
  // diteruskan, jadi nomor penuh tidak perlu ikut.
  function waSamar(wa) {
    var s = String(wa || '').replace(/[\s-]/g, '');
    if (s.length <= 6) return s;
    return s.slice(0, 5) + '*****' + s.slice(-3);
  }

  function copyText(text, pesan) {
    var selesai = function () { toast(pesan || 'Disalin'); };
    var gagal = function () { alertErr('Tidak bisa menyalin otomatis. Salin manual dari layar nota.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(selesai, function () { fallbackCopy(text, selesai, gagal); });
    } else {
      fallbackCopy(text, selesai, gagal);
    }
  }

  function fallbackCopy(text, ok, no) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var copied = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
      if (copied) ok(); else no();
    } catch (e) { no(); }
  }

  /* ------------------------------------------------------------
     TANDA TERIMA — bukti penerimaan unit (status Input)

     Nota garansi baru terbit pada status Done. Sebelum itu pelanggan
     tetap butuh bukti bahwa unitnya sudah diterima, jadi pada status
     Input dibuat tautan tanda terima mandiri: isinya ikut di dalam
     tautan, bisa dibuka dari HP mana pun tanpa server, dan tidak
     membawa garansi maupun pembayaran (memang belum ada).
     ------------------------------------------------------------ */
  function receiptLink(o) {
    if (!o) return '';
    var muatan = '';
    try {
      muatan = (L && typeof L.encodeReceipt === 'function') ? L.encodeReceipt(o) : '';
    } catch (e) { muatan = ''; }
    if (!muatan) return '';
    var dir = '';
    dir = w.ALIMA_BASE_URL || ''; if (!dir) { try { dir = w.location.href.split('#')[0].replace(/[^/]+$/, ''); } catch (e) { dir = ''; } }
    return dir + 'nota?s=' + muatan;
  }

  // Pratinjau tanda terima. Isinya dijaga sama dengan htmlReceipt() di
  // nota.html supaya apa yang dilihat teknisi sama dengan yang dilihat
  // pelanggan dari tautannya.
  function receiptHtml(o) {
    var compItems = String(o.complaint || '')
      .split(/[\n,]+/)
      .map(function (x) { return x.trim(); })
      .filter(Boolean);
    var compTagsHtml = compItems.length
      ? compItems.map(function (item) {
          return '<span class="mc-rcpt-tag issue"><i>&bull;</i>' + esc(item) + '</span>';
        }).join('')
      : '<span class="mc-rcpt-empty">Belum dicatat</span>';

    var condItemsStd = ['Sim Card', 'Sim Tray', 'Memory Card', 'Battery', 'Back Case', 'Case'];
    var condLowerList = condItemsStd.map(function (x) { return x.toLowerCase(); });
    var rawCond = String(o.intakeCondition || '').trim();
    var rawCondParts = rawCond ? rawCond.split(/[\n,]+/).map(function (x) { return x.trim(); }).filter(Boolean) : [];
    var rawCondLower = rawCond.toLowerCase();
    var condGridHtml = condItemsStd.map(function (item) {
      var hasItem = rawCondLower.indexOf(item.toLowerCase()) >= 0;
      return '<div class="mc-rcpt-cond-item' + (hasItem ? ' on' : '') + '">' +
        '<i>' + (hasItem ? '&#10003;' : '&mdash;') + '</i>' +
        '<span>' + esc(item) + '</span>' +
      '</div>';
    }).join('');
    var customCondParts = rawCondParts.filter(function (part) {
      return condLowerList.indexOf(part.toLowerCase()) < 0;
    });
    var dpVal = Number(o.dp != null ? o.dp : o.paid) || 0;

    return '<div class="mc-note-doc">' +
      '<div class="mc-note-doc-head">' +
        '<div><span>Tanda Terima Unit</span><b>' +
          esc(o.noteNumber ? '#' + o.noteNumber : (o.internalRef || '-')) + '</b></div>' +
        '<div class="mc-rcpt-badge">TANDA TERIMA &middot; INPUT</div>' +
      '</div>' +
      '<div class="mc-sec">Pelanggan &amp; Unit</div>' +
        kv('Nama', esc(o.customerName || '-')) +
        kv('Unit', esc(o.device || '-')) +
        (o.whatsapp ? kv('WhatsApp', esc(waSamar(o.whatsapp))) : '') +
        kv('Tanggal Terima', tglJam(o.receivedAt)) +
      '<div class="mc-sec">Kendala &amp; Kondisi Unit</div>' +
        '<div class="mc-rcpt-card">' +
          '<div class="mc-rcpt-block">' +
            '<div class="mc-rcpt-lbl">Kendala Unit (Kerusakan)</div>' +
            '<div class="mc-rcpt-tags">' + compTagsHtml + '</div>' +
          '</div>' +
          '<div class="mc-rcpt-block">' +
            '<div class="mc-rcpt-lbl">Kondisi &amp; Kelengkapan Unit</div>' +
            '<div class="mc-rcpt-cond-grid">' + condGridHtml + '</div>' +
            (customCondParts.length
              ? '<div class="mc-rcpt-note">Catatan kondisi: <b>' + esc(customCondParts.join(', ')) + '</b></div>'
              : '') +
          '</div>' +
        '</div>' +
      '<div class="mc-sec">Estimasi Biaya</div>' +
        '<div class="mc-money big"><div><span>Estimasi Total Biaya</span><b>' +
          rupiah(o.totalCost) + '</b></div></div>' +
        (dpVal > 0 ? '<div class="mc-money"><div><span>Uang Muka / DP</span><b class="pos">' + rupiah(dpVal) + '</b></div></div>' : '') +
      '</div>';
  }

  function showReceiptSheet(o, opts) {
    if (!o) return;
    opts = opts || {};
    var link = receiptLink(o);
    var body = receiptHtml(o);

    if (opts.requireSend) {
      var sentNow = !!opts.alreadySent;
      body += '<div class="mc-receipt-gate ' + (sentNow ? 'ok' : 'pending') + '" id="rcptGateStatus" style="margin-top:10px">' +
        (sentNow
          ? '<span>✓ <b>Syarat Terpenuhi.</b> Status <b>Progress</b> siap dibuka.</span>'
          : '<span>🔒 <b>Wajib kirim:</b> Pilih <b>Kirim Link</b> atau <b>Lewati</b> di bawah untuk membuka status <b>Progress</b>.</span>') +
      '</div>';
    }

    if (link) {
      body += '<div class="mc-note-link">' +
        '<span>Link tanda terima &mdash; untuk dikirim ke pelanggan</span>' +
        '<code>' + esc(link) + '</code>' +
        '<small>Bisa dibuka dari HP mana pun tanpa server.</small>' +
      '</div>' +
      '<div class="mc-receipt-actions" id="rcptActionsWrap"></div>';
    } else {
      body += '<div class="mc-warn">Tautan tanda terima belum bisa dibuat. ' +
        'Simpan nota ini dulu lalu coba lagi.</div>' +
      '<div class="mc-receipt-actions" id="rcptActionsWrap"></div>';
    }

    sheetOrWarn('Tanda Terima', body, function (sheetBody) {
      var scope = sheetBody || document.querySelector('#sheetBody .sheet-scope') || document.querySelector('#sheetBody') || document;
      var wrap = scope.querySelector('#rcptActionsWrap') || scope;
      function tombol(teks, fn, mati, extraClass) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = extraClass || 'mc-primary';
        b.textContent = teks;
        b.disabled = !!mati;
        b.addEventListener('click', fn);
        return b;
      }
      function taruh(b) { if (wrap) wrap.appendChild(b); }

      function markSent(via) {
        if (typeof opts.onSent === 'function') opts.onSent(via);
        var stBox = scope.querySelector('#rcptGateStatus');
        if (stBox) {
          stBox.className = 'mc-receipt-gate ok';
          stBox.innerHTML = via === 'skipped'
            ? '<span>✓ <b>Kirim Link Dilewati!</b> Status <b>Progress</b> sudah terbuka.</span>'
            : '<span>✓ <b>Tanda Terima Terkirim!</b> Status <b>Progress</b> sudah terbuka.</span>';
        }
      }

      var sendBtn = tombol('Kirim Link', function () {
        if (!link) return;
        var targetWa = resolveReceiptTargetWa(o);
        var teks = ('Tanda terima unit ' + (o.customerName || '') +
          ' (' + (o.device || '') + ')' +
          (o.complaint ? '\nKendala: ' + o.complaint : '') +
          (o.intakeCondition ? '\nKelengkapan: ' + o.intakeCondition : '') +
          '\nEstimasi biaya: ' + rupiah(o.totalCost) +
          '\n\nLihat tanda terima:\n' + link).replace(/&/g, '＆');
        var url = targetWa
          ? ('https://wa.me/' + encodeURIComponent(targetWa) + '?text=' + encodeURIComponent(teks))
          : ('https://wa.me/?text=' + encodeURIComponent(teks));
        openExternalUrl(url);
        markSent('whatsapp');
        if (opts.requireSend) {
          tutupSheet();
          toast('Link dikirim — status Progress sudah terbuka');
        }
      }, !link, 'mc-primary');
      sendBtn.id = 'rcptSendLinkBtn';
      taruh(sendBtn);

      var skipBtn = tombol('Lewati', function () {
        markSent('skipped');
        tutupSheet();
        if (opts.requireSend) toast('Link dilewati — status Progress sudah terbuka');
        if (w.TG && w.TG.haptic) w.TG.haptic('select');
      }, false, 'mc-ghost-btn');
      skipBtn.id = 'rcptSkipBtn';
      taruh(skipBtn);

      var previewBtn = tombol('Preview', function () {
        if (!link) return;
        openExternalUrl(link);
      }, !link, 'mc-ghost-btn');
      previewBtn.id = 'rcptPreviewBtn';
      taruh(previewBtn);
    });
  }

  // Sheet "Lihat Nota": pratinjau persis seperti yang dilihat pelanggan,
  // ditambah link supaya bisa disalin.
  function openNoteSheet(wn) {
    if (!wn) return;
    var linkToken = wn.token ? noteLink(wn, 'token') : '';
    var linkMandiri = noteLink(wn, 'mandiri');
    var linkLokal = noteLink(wn, 'lokal');

    var body = '';
    if (!wn.revoked) {
      if (linkToken) {
        body += '<div class="mc-note-link">' +
          '<span>Link online ringkas &mdash; untuk dikirim ke pelanggan</span>' +
          '<code id="nLinkText">' + esc(linkToken) + '</code>' +
          '<small>Ringkas, tidak terpotong WhatsApp, dan bisa dibuka dari HP mana pun.</small>' +
        '</div>';
      } else if (linkMandiri) {
        body += '<div class="mc-note-link">' +
          '<span>Link mandiri &mdash; untuk dikirim ke pelanggan</span>' +
          '<code id="nLinkText">' + esc(linkMandiri) + '</code>' +
          '<small>Bisa dibuka dari HP mana pun. Hanya berisi data nota yang memang ' +
          'boleh dilihat pelanggan.</small>' +
        '</div>';
      }
      if (linkLokal) {
        body += '<div class="mc-note-link alt">' +
          '<span>Link lokal &mdash; bisa dicabut</span>' +
          '<code>' + esc(linkLokal) + '</code>' +
          '<small>Hanya berlaku di perangkat ini, tapi bisa dicabut bila ' +
          'link-nya tidak ingin dibagikan lagi.</small>' +
        '</div>';
      }
    }
    body += noteHtml(wn);

    sheetOrWarn('Nota #' + wn.numberLabel, body, function (sheetBody) {
      function tombol(teks, fn, mati) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'mc-primary';
        b.style.marginTop = '12px';
        b.textContent = teks;
        b.disabled = !!mati;
        b.addEventListener('click', fn);
        return b;
      }
      var wrap = sheetBody || document.querySelector('#sheetBody .sheet-scope') || document.querySelector('#sheetBody') || null;
      function taruh(b) { if (wrap) wrap.appendChild(b); else b.style.display = 'block'; }

      var linkUtama = linkToken || linkMandiri;
      if (linkUtama) {
        taruh(tombol('Salin Link Nota', function () {
          copyText(linkUtama, 'Link nota disalin');
        }, wn.revoked));
      }
      if (linkLokal) {
        taruh(tombol('Salin Link Lokal (bisa dicabut)', function () {
          copyText(linkLokal, 'Link lokal disalin');
        }, wn.revoked));
      }
    });
  }

  // Pesan WhatsApp. Isinya ringkas: identitas, penanganan, biaya, garansi,
  // dan link. Tidak ada PIN, tidak ada modal part, tidak ada Dana Bank.
    // Nama usaha dan nomor WhatsApp usaha. Bisa diubah dari pengaturan,
  // tapi ada nilai bawaan agar pesan tetap rapi tanpa konfigurasi.
  var NOTA_NAMA_USAHA = 'Mas Cim Service HP';
  var NOTA_TELP_USAHA = '08976990006';

  function pesanWhatsapp(wn) {
    if (!wn || wn.revoked) return null;
    var link = (wn.token ? noteLink(wn, 'token') : '') || noteLink(wn, 'mandiri');
    var namaPelanggan = (M.current && (M.current.customerName || M.current.customer_name || M.current.name)) || (wn && wn.customerName) || 'Pelanggan';
    namaPelanggan = String(namaPelanggan).trim() || 'Pelanggan';

    var L = [];
    L.push('Hai, Kak *' + namaPelanggan + '* 👋😊');
    L.push('');
    L.push('Terima kasih telah mempercayakan perbaikan perangkat Kakak kepada *Mas Cim Service HP*.');
    L.push('');
    L.push('Kepuasan pelanggan adalah prioritas kami. Kami selalu berusaha memberikan pelayanan terbaik dengan mengutamakan kualitas pengerjaan, transparansi, dan kenyamanan pelanggan. 🙏');
    L.push('');
    L.push('📄 *BUKTI TRANSAKSI ＆ GARANSI*');
    L.push('');
    L.push('Silakan klik tautan berikut untuk melihat atau mengunduh bukti transaksi Kakak.');
    L.push('');
    L.push('🔗 *Link Bukti Transaksi:*');
    if (link) {
      L.push(link);
    } else {
      L.push('_Tautan nota belum tersedia._');
    }
    L.push('');
    L.push('⏳ *Masa Berlaku Tautan dan Garansi:* ' + (Number(wn.warrantyDays) > 0 ? (wn.warrantyDays + ' × 24 jam (' + wn.warrantyDays + ' hari) sejak diterbitkan.') : 'Tanpa masa garansi (Non Garansi).'));
    L.push('');
    L.push('');
    L.push('⭐️ *BANTU KAMI MENJADI LEBIH BAIK*');
    L.push('');
    L.push('Jika Kakak merasa puas dengan pelayanan kami, kami akan sangat berterima kasih apabila Kakak bersedia memberikan ulasan jujur di Google Maps. Masukan Kakak sangat berarti bagi perkembangan layanan kami dan membantu calon pelanggan lain mengenal Mas Cim Service HP.');
    L.push('');
    L.push('📍 *Google Maps Mas Cim Service HP:*');
    L.push('https://maps.app.goo.gl/Q7ATScHNYQgJ55Kc7');
    L.push('');
    L.push('Ulasan diberikan secara sukarela sesuai pengalaman Kakak. ❤️');
    L.push('');
    L.push('Terima kasih atas kepercayaan Kakak.');
    L.push('');
    L.push('*MAS CIM SERVICE HP*');
    L.push('📱 WhatsApp: 08976990006');
    return L.join('\n');
  }

  /* Salin teks ke papan klip.
     Coba document.execCommand('copy') secara sinkron terlebih dahulu karena
     ini paling stabil dan diizinkan dalam event klik WebView Telegram Android,
     lalu fallback ke navigator.clipboard jika tersedia. */
  function salin(teks) {
    if (!teks) return false;
    var ok = false;
    try {
      var ta = document.createElement('textarea');
      ta.value = teks;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.left = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      ok = !!(document.execCommand && document.execCommand('copy'));
      document.body.removeChild(ta);
    } catch (e) { ok = false; }
    if (!ok && navigator.clipboard && navigator.clipboard.writeText) {
      try {
        navigator.clipboard.writeText(teks).catch(function () {});
        ok = true;
      } catch (e2) {}
    }
    return ok;
  }

  function bagikanWhatsapp(wn) {
    if (!wn) return;
    if (wn.revoked) { toast('Link sudah dicabut, tidak bisa dibagikan'); return; }
    var pesan = pesanWhatsapp(wn);
    if (!pesan) return;
    var target = (M.current && M.current.whatsapp) ? waNum(M.current.whatsapp) : '';

    // Selalu salin pesan utuh ke papan klip terlebih dahulu agar pengguna
    // bisa langsung tempel jika ada aplikasi yang memotong teks intent.
    try { salin(pesan); } catch (e) {}

    // Ganti ampersand ASCII (&) menjadi fullwidth (＆) pada URL agar parser intent
    // Android / WhatsApp web-to-app redirect TIDAK memotong teks di karakter &
    var safePesan = pesan.replace(/&/g, '＆');
    var safeText = encodeURIComponent(safePesan);
    var url = target
      ? 'https://wa.me/' + encodeURIComponent(target) + '?text=' + safeText
      : 'https://wa.me/?text=' + safeText;

    var belumTerbuka = setTimeout(function () {
      var msg = 'Pesan + link nota sudah disalin ke papan klip — tempel di chat pelanggan.';
      alertErr(msg);
    }, 2500);
    var tandai = function () { clearTimeout(belumTerbuka); };

    if (openExternalUrl(url)) {
      tandai();
    } else {
      tandai();
      alertErr('Pesan + link nota sudah disalin ke papan klip — tempel di chat pelanggan.');
    }
  }

  // Cetak / PDF. Cetak ke printer atau simpan jadi PDF lewat dialog cetak
  // perangkat. Isinya sama persis dengan noteHtml, jadi tidak ada data
  // tambahan yang bocor saat dicetak.
  function cetakNota(wn) {
    if (!wn) return;
    if (wn.revoked) { toast('Link sudah dicabut, nota tidak bisa dicetak'); return; }
    var host = document.getElementById('mcPrint');
    if (!host) {
      host = document.createElement('div');
      host.id = 'mcPrint';
      host.className = 'mc-print';
      document.body.appendChild(host);
    }
    host.innerHTML =
      '<div class="mc-print-doc">' +
        '<div class="mc-print-head">' +
          '<div class="mc-print-brand">MAS CIM SERVICE HP</div>' +
          '<div class="mc-print-no">NOTA #<b>' + esc(wn.numberLabel) + '</b></div>' +
        '</div>' +
        noteHtml(wn) +
        '<p class="mc-print-foot">' + (Number(wn.warrantyDays) > 0
          ? ('Nota ini bersifat baca saja dan berlaku ' + wn.warrantyDays + ' hari sejak tanggal terbit.')
          : 'Nota ini bersifat baca saja (Non Garansi).') + '</p>' +
      '</div>';
    // Beri jeda supaya browser sempat menghitung ulang tampilan sebelum
    // membuka dialog cetak.
    setTimeout(function () {
      try { w.print(); } catch (e) { toast('Tidak bisa membuka dialog cetak'); }
    }, 60);
  }

  function konfirmasiCabutNota(wn) {
    if (!wn) return;
    var mencabut = !wn.revoked;
    sheetOrWarn(mencabut ? 'Cabut Link Nota' : 'Batalkan Pencabutan',
      '<p class="mc-hint">' + (mencabut
        ? 'Setelah dicabut, link yang sudah dibagikan ke pelanggan tidak bisa ' +
          'dibuka lagi. Nomor nota dan datanya tetap tersimpan.'
        : 'Link nota akan aktif lagi dan bisa dibuka dari tautan yang sebelumnya.') + '</p>',
      function (body) {
        var b = document.createElement('button');
        b.className = 'mc-primary' + (mencabut ? ' danger' : '');
        b.style.marginTop = '12px';
        b.textContent = mencabut ? 'Ya, Cabut Link' : 'Ya, Aktifkan Lagi';
        b.addEventListener('click', function () {
          tutupSheet();
          api('POST', '/api/mascim/services/' + encodeURIComponent(M.current.id) +
            (mencabut ? '/revoke-note' : '/unrevoke-note'))
            .then(function () {
              loadDetail(M.current.id);
              toast(mencabut ? 'Link nota dicabut' : 'Link nota aktif lagi');
            })
            .catch(function (e) { alertErr(errMsg(e)); });
        });
        body.appendChild(b);
      });
  }

  function tutupSheet() {
    try { if (w.App && w.App.closeSheet) w.App.closeSheet(); } catch (e) {}
  }

  // Semua form Mas Cim lewat sheet. Kalau App.sheet tidak tersedia (mis.
  // modul app.js belum termuat) jangan diam-diam gagal: beri tahu user.
  function sheetOrWarn(title, html, onOpen) {
    if (!w.App || typeof w.App.sheet !== 'function') {
      alertErr('Form tidak bisa dibuka. Muat ulang aplikasi.');
      return;
    }
    w.App.sheet(title, html, onOpen);
  }

  /* Label satu harga tersimpan di Kalkulator Service.
       Dipakai ulang oleh sheet Tambah Sparepart supaya labelnya sama persis
       dengan yang tampil di daftar "Harga tersimpan". */
  function labelTplSingkat(p) {
    var brand = p.brandName || 'Tanpa brand';
    var seri = p.series || '-';
    return brand + ' ' + seri;
  }

  /* Simpan harga sparepart ke Kalkulator Service supaya bisa dipakai lagi
     di nota berikutnya tanpa diketik ulang.
     Bentuk payload-nya sengaja dibuat sama persis dengan calc.js (lihat
     saveTpl di sana) supaya keduanya membaca koleksi yang sama: kunci unik
     brand + seri + ruleId, sama seperti logika anti-duplikat di Kalkulator. */
  /* Menyimpan harga ke Kalkulator lewat satu fungsi di store.js, sama dengan
     yang dipakai Kalkulator Service. Fungsi itu memakai kunci
     brand|seri|rule yang deterministik: kombinasi sama SELALU mengganti
     harga lamanya, tidak pernah menumpuk. Hasilnya dikembalikan supaya
     kegagalan bisaditunjukkan ke pengguna, bukan diam-diam hilang. */
  function upsertTplBrandSeri(brandId, seri, rule, part, est, brandNama) {
    if (!brandId || !seri || !rule) {
      return { ok: false, reason: 'Pilih brand, seri, dan perhitungan dulu' };
    }
    var brand = (w.CalcUI.BRANDS || []).filter(function (b) {
      return b.id === brandId;
    })[0];
    /* Brand yang belum ada di daftar Kalkulator tetap boleh disimpan: masuk
       sebagai brand kustom dengan nama yang diketik pemakai. Tanpa ini,
       "iPhone" gagal disimpan hanya karena namanya belum terdaftar. */
    if (!brand) {
      var namaKustom = String(brandNama || '').trim();
      if (!namaKustom) return { ok: false, reason: 'Isi nama brand dulu' };
      brand = { id: CUSTOM_BRAND_ID, name: namaKustom };
      brandId = CUSTOM_BRAND_ID;
    }
    // Pakai ejaan seri yang SUDAH ada di Kalkulator ("GALAXY A15") supaya
    // tidak lahir entri kembar beda huruf besar/kecil ("Galaxy A15").
    (w.Store.state.templates || []).some(function (t) {
      var p = t.payload || t;
      if (p.brandId === brandId && p.series && normSeri(p.series) === normSeri(seri)) { seri = p.series; return true; }
      return false;
    });
    return w.Store.upsertTemplate({
      brandId: brandId, brandName: brand.name,
      series: seri, ruleId: rule.id, ruleName: rule.name || undefined, part: part, est: est,
      isManual: !!rule.isManual
    });
  }


  /* Harga tersimpan untuk device + jenis part tertentu, kalau ada. */
  function cariTplBrandSeri(brandId, seri, ruleId, brandNama) {
    return (w.Store.state.templates || []).filter(function (t) {
      var p = t.payload || t;
      return brandCocok(p, brandId, brandNama) && p.series === seri && p.ruleId === ruleId;
    })[0] || null;
  }

  /* Nama jenis sparepart yang wajar dipakai di nota, dari id rule Kalkulator.
     Rule-nya sebenarnya soal rumus harga (LCD/Baterai/dll), jadi nama part
     diturunkan dari situ supaya konsisten dengan Kalkulator. */
  function namaPartDariRule(rule) {
    if (/iphone/i.test(rule.id)) return rule.id.indexOf('baterai') === 0 ? 'Baterai iPhone' : 'LCD iPhone';
    if (/baterai/i.test(rule.id)) return 'Baterai';
    if (/oled/i.test(rule.id)) return 'LCD OLED';
    if (/incell/i.test(rule.id)) return 'LCD Incell';
    if (/bagus/i.test(rule.id)) return 'LCD Premium';
    return 'LCD';
  }

  function openPartSheet() {
    /* TAMBAH SPAREPART — alur disederhanakan (2026-10-22).
       Tiga cara, dipilih lewat tab di atas (dulu tersembunyi sebagai opsi di
       dalam dropdown sehingga terasa rancu):
         1. Kalkulator — ketuk satu harga tersimpan, langsung masuk daftar.
         2. Hitung     — aturan LCD/OLED/Baterai + harga part, rumusnya sama
                         persis dengan Kalkulator Service HP (CalcUI.hitung).
         3. Manual     — nama + harga part, estimasi = harga x 2.
       Baris di daftar bisa dikoreksi langsung (tanpa tombol centang; dulu
       koreksi yang belum dicentang hilang diam-diam saat disimpan).
       Harga dari mode Hitung baru disimpan ke Kalkulator saat "Simpan"
       ditekan, BUKAN saat ditambah ke daftar: sheet ditutup = tidak ada yang
       tersimpan. */
    var bits = pisahDevice(M.current && M.current.device);
    var brandId = bits[0], seri = bits[1];
    var BR = (w.CalcUI && w.CalcUI.BRANDS) || [];
    var RULES = (w.CalcUI && w.CalcUI.RULES) || [];
    /* Nama brand yang sedang dipakai. Brand yang belum terdaftar di
       Kalkulator disimpan sebagai brand kustom: id tetap, namanya bebas. */
    var brandNama = '';
    if (brandId) {
      var _b0 = BR.filter(function (x) { return x.id === brandId; })[0];
      brandNama = _b0 ? _b0.name : '';
    }
    /* Device dengan brand yang belum dikenal (mis. "Zuk Z2"): kalau seri itu
       pernah disimpan di Kalkulator, pakai brand dari entri lama supaya harga
       tersimpannya langsung muncul tanpa mengetik brand lagi. */
    if (!brandId && seri) {
      (w.Store && w.Store.state.templates || []).some(function (t) {
        var p2 = t.payload || t;
        if (!p2.series || normSeri(p2.series) !== normSeri(seri)) return false;
        brandId = p2.brandId;
        brandNama = p2.brandName || '';
        if (brandId !== CUSTOM_BRAND_ID) {
          var _b1 = BR.filter(function (x) { return x.id === brandId; })[0];
          brandNama = _b1 ? _b1.name : brandNama;
        }
        seri = p2.series;
        return true;
      });
    }
    function namaBrand(id) {
      if (id === CUSTOM_BRAND_ID) return brandNama;
      var b = BR.filter(function (x) { return x.id === id; })[0];
      return b ? b.name : '';
    }
    function angka(v) { return parseInt(String(v == null ? '' : v).replace(/\D/g, ''), 10) || 0; }
    function estDari(part, rule) {
      if (rule && w.CalcUI && w.CalcUI.hitung) return w.CalcUI.hitung(part, rule).est;
      return part * 2;
    }

    var tambah = [];      // { name, cost, est, rule, simpanKalk }
    var ruleCur = null;
    var opsi = [];        // harga tersimpan yang sedang ditampilkan di tab Kalkulator
    var modeCur = 'kalk'; // tab aktif (kalk, atur, manual)

    var html = '<div class="mc-pad mc-spx">' +
      '<div class="mc-row2">' +
        '<label class="mc-field"><span class="mc-lbl">Brand HP</span>' +
          '<input class="mc-inp" id="spBrand" list="spBrandList" placeholder="mis. Samsung"></label>' +
        '<label class="mc-field"><span class="mc-lbl">Seri HP</span>' +
          '<input class="mc-inp" id="spSeri" list="spSeriList" placeholder="mis. Galaxy A05"></label>' +
      '</div>' +
      '<datalist id="spBrandList"></datalist><datalist id="spSeriList"></datalist>' +
      '<p class="mc-hint sm">Brand atau seri belum ada di daftar? Ketik saja bebas \u2014 ' +
        'langsung tersimpan dan muncul lagi di nota berikutnya.</p>' +
      '<div class="mc-seg3" id="spMode" role="tablist">' +
        '<button type="button" data-mode="kalk" class="on">Kalkulator</button>' +
        '<button type="button" data-mode="atur">Hitung</button>' +
        '<button type="button" data-mode="manual">Manual</button>' +
      '</div>' +
      '<div id="spPaneKalk">' +
        '<p class="mc-hint" id="spInfo"></p>' +
        '<div class="mc-spgrid" id="spKalk"></div>' +
      '</div>' +
      '<div id="spPaneAtur" class="mc-none">' +
        '<div class="mc-rules" id="spRuleBtns"></div>' +
        '<label class="mc-field"><span class="mc-lbl">Harga part (Rp)</span>' +
          '<div class="mc-calc-field">' +
            '<input class="mc-inp" id="spRuleCost" inputmode="text" placeholder="0">' +
            '<button type="button" class="mc-btn-calc" data-target="spRuleCost" title="Buka Kalkulator Cerdas">🧮</button>' +
          '</div>' +
        '</label>' +
        '<p class="mc-hint" id="spRuleInfo">Pilih aturan, lalu isi harga part.</p>' +
        '<div class="mc-sp-rule-acts">' +
          '<button type="button" class="mc-ghost-btn" id="spRuleAdd" disabled>+ Tambah ke daftar</button>' +
          '<button type="button" class="mc-ghost-btn mc-disk-btn" id="spRuleSaveCalc" title="Simpan estimasi baru ke Kalkulator Servis HP" disabled>💾 Simpan ke Kalkulator</button>' +
        '</div>' +
      '</div>' +
      '<div id="spPaneManual" class="mc-none">' +
        '<div class="mc-row2">' +
          '<label class="mc-field"><span class="mc-lbl">Nama sparepart</span>' +
            '<input class="mc-inp" id="spName" placeholder="Contoh: Konektor cas"></label>' +
          '<label class="mc-field"><span class="mc-lbl">Harga part (Rp)</span>' +
            '<div class="mc-calc-field">' +
              '<input class="mc-inp" id="spCost" inputmode="text" placeholder="0">' +
              '<button type="button" class="mc-btn-calc" data-target="spCost" title="Buka Kalkulator Cerdas">🧮</button>' +
            '</div>' +
          '</label>' +
        '</div>' +
        '<button type="button" class="mc-ghost-btn" id="spManAdd" disabled>+ Tambah ke Pool Sementara</button>' +
      '</div>' +
      '<div class="mc-sec">Pool Sementara Sparepart <span class="mc-sec-note" id="spCount"></span></div>' +
      '<div class="mc-parts" id="spList"></div>' +
      '<div class="mc-calc" id="spCalcWrap">' +
        '<div><span>Total Modal Part</span><b id="spTotal">0</b></div>' +
      '</div>' +
    '</div>';

    sheetOrWarn('Tambah Sparepart', html, function (body) {
      var q = function (sel) { return $(sel, body); };
      var brandIn = q('#spBrand'), seriIn = q('#spSeri');
      var brandListD = q('#spBrandList'), seriListD = q('#spSeriList');
      var info = q('#spInfo'), kalkBox = q('#spKalk');
      var ruleBtns = q('#spRuleBtns'), ruleIn = q('#spRuleCost'), ruleInfo = q('#spRuleInfo'), ruleAdd = q('#spRuleAdd'), ruleSaveCalc = q('#spRuleSaveCalc');
      var nameIn = q('#spName'), costIn = q('#spCost'), manInfo = q('#spManualInfo'), manAdd = q('#spManAdd');
      var listBox = q('#spList'), totalEl = q('#spTotal'), totalEstEl = q('#spTotalEst'), countEl = q('#spCount');
      var calcWrap = q('#spCalcWrap');
      var saveBtn = null;

      /* ---- tab mode ---- */
      var modeBox = q('#spMode');
      modeBox.addEventListener('click', function (e) {
        var b = e.target.closest('[data-mode]');
        if (!b) return;
        gantiMode(b.dataset.mode);
      });
      function gantiMode(m) {
        modeCur = m;
        Array.prototype.forEach.call(modeBox.querySelectorAll('button'), function (x) {
          x.classList.toggle('on', x.dataset.mode === m);
        });
        q('#spPaneKalk').classList.toggle('mc-none', m !== 'kalk');
        q('#spPaneAtur').classList.toggle('mc-none', m !== 'atur');
        q('#spPaneManual').classList.toggle('mc-none', m !== 'manual');
        // Poin 5: Pada mode kalkulator, hilangkan container total modal part
        if (calcWrap) calcWrap.classList.toggle('mc-none', m === 'kalk');
        gambarDaftar();
      }

      /* ---- unit (brand + seri) ---- */
      /* Daftar saran brand = brand bawaan Kalkulator + brand kustom yang
         sudah pernah tersimpan, supaya nama yang sudah dipakai muncul lagi
         dan tidak lahir ejaan kembar. */
      function isiBrandList() {
        var nama = {}, arr = [];
        BR.forEach(function (b) {
          var k = normSeri(b.name);
          if (!nama[k]) { nama[k] = true; arr.push(b.name); }
        });
        (w.Store && w.Store.state.templates || []).forEach(function (t) {
          var p = t.payload || t;
          if (p.brandId !== CUSTOM_BRAND_ID || !p.brandName) return;
          var k = normSeri(p.brandName);
          if (!nama[k]) { nama[k] = true; arr.push(p.brandName); }
        });
        brandListD.innerHTML = arr.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('');
      }
      function isiSeriList() {
        var seen = {}, arr = [];
        (w.Store && w.Store.state.templates || []).forEach(function (t) {
          var p = t.payload || t;
          if (!brandId || !brandCocok(p, brandId, brandNama) || !p.series) return;
          var k = normSeri(p.series);
          if (!seen[k]) { seen[k] = true; arr.push(p.series); }
        });
        seriListD.innerHTML = arr.map(function (s) { return '<option value="' + esc(s) + '">'; }).join('');
      }
      isiBrandList();
      brandIn.value = namaBrand(brandId);
      seriIn.value = seri || '';
      brandIn.addEventListener('input', function () {
        var teks = (brandIn.value || '').trim();
        var kenal = brandDariTeks(teks);
        var idBaru = kenal ? kenal.id : (teks ? CUSTOM_BRAND_ID : '');
        var namaBaru = kenal ? kenal.name : teks;
        /* Seri hanya dikosongkan kalau brand BENAR-BENAR berganti ke brand
           lain yang dikenal. Mengetik nama brand baru huruf demi huruf tidak
           boleh menghapus seri yang sudah diisi. */
        var ganti = (idBaru !== brandId) && (brandId !== '' || !!kenal);
        brandId = idBaru;
        brandNama = namaBaru;
        if (ganti) { seri = ''; seriIn.value = ''; }
        isiSeriList();
        gambarKalk();
      });
      seriIn.addEventListener('input', function () {
        seri = (seriIn.value || '').trim();
        gambarKalk();
        syncRuleCost();
      });

      /* ---- tab Kalkulator: kartu yang bisa diketuk ---- */
      function kartu(v, i, lain) {
        var p = v.tpl.payload || v.tpl;
        var nama = v.rule ? (v.rule.name || v.rule.id) : (p.ruleName || p.ruleId || 'Sparepart');
        return '<button type="button" class="mc-spcard" data-i="' + i + '">' +
          '<span class="mc-spcard-t">' + esc(nama) +
            (lain ? '<em>' + esc(p.series || '-') + '</em>' : '') + '</span>' +
          '<span class="mc-spcard-v">modal ' + rupiah(angka(p.part)) +
            '<b>' + rupiah(angka(p.est)) + '</b></span>' +
        '</button>';
      }
      function gambarKalk() {
        opsi = [];
        var kat = katalogUntukDevice(brandId, seri, brandNama);
        var unit = kat.lcd.concat(kat.baterai, kat.lain);
        var lain = katalogBrandLain(brandId, seri, brandNama);
        opsi = unit.concat(lain);
        var h = '';
        if (unit.length) {
          h += '<div class="mc-spgrp">Untuk unit ini' + (seri ? ' (' + esc(seri) + ')' : '') + '</div>' +
            unit.map(function (v, i) { return kartu(v, i, false); }).join('');
        }
        if (lain.length) {
          h += '<div class="mc-spgrp">Seri lain ' + esc(namaBrand(brandId)) + '</div>' +
            lain.map(function (v, i) { return kartu(v, unit.length + i, true); }).join('');
        }
        kalkBox.innerHTML = h;
        if (!brandId) {
          info.textContent = 'Isi Brand HP dan Seri HP dulu — brand apa saja boleh, ' +
            'termasuk yang belum ada di daftar.';
        } else if (!opsi.length) {
          info.textContent = 'Belum ada harga tersimpan untuk ' + (namaBrand(brandId) || 'brand ini') +
            '. Pakai tab Hitung: harganya otomatis ikut tersimpan.';
        } else {
          info.textContent = 'Ketuk harga untuk menambahkan ke daftar.';
        }
      }
      kalkBox.addEventListener('click', function (e) {
        var c = e.target.closest('[data-i]');
        if (!c) return;
        var v = opsi[+c.dataset.i];
        if (!v) return;
        var p = v.tpl.payload || v.tpl;
        var cost = angka(p.part);
        if (cost <= 0) { alertErr('Harga part di Kalkulator kosong'); return; }
        tambah.push({
          // Nama persis dari Kalkulator ("LCD Biasa"), bukan diratakan jadi "LCD".
          name: v.rule ? (v.rule.name || namaPartDariRule(v.rule)) : (p.ruleName || p.ruleId || 'Sparepart'),
          cost: cost, est: angka(p.est) || estDari(cost, v.rule),
          rule: v.rule || null, simpanKalk: false
        });
        c.classList.add('added');
        setTimeout(function () { c.classList.remove('added'); }, 600);
        gambarDaftar();
        if (w.TG && w.TG.haptic) w.TG.haptic('success');
      });

      /* ---- tab Hitung (aturan Kalkulator) ---- */
      ruleBtns.innerHTML = RULES.map(function (r) {
        return '<button type="button" class="mc-rule-btn" data-rule="' + esc(r.id) + '">' +
          esc(r.name) + (r.pct ? ' +' + r.pct + '%' : '') + '</button>';
      }).join('');
      ruleBtns.addEventListener('click', function (e) {
        var b = e.target.closest('[data-rule]');
        if (!b) return;
        ruleCur = ruleByRuleId(b.dataset.rule);
        Array.prototype.forEach.call(ruleBtns.querySelectorAll('.mc-rule-btn'), function (x) {
          x.classList.toggle('on', x === b);
        });
        syncRuleCost();
        hitungRule();
      });
      function syncRuleCost() {
        if (!ruleCur || ruleIn.value) return;
        var ada = cariTplBrandSeri(brandId, seri, ruleCur.id, brandNama);
        if (ada) ruleIn.value = String(angka((ada.payload || ada).part) || '');
        hitungRule();
      }
      function hitungRule() {
        var part = smartVal(ruleIn.value);
        ruleAdd.disabled = !(ruleCur && part > 0);
        if (ruleSaveCalc) {
          var sr = (seriIn.value || seri || '').trim();
          ruleSaveCalc.disabled = !(ruleCur && part > 0 && sr);
        }
        if (!ruleCur) { ruleInfo.textContent = 'Pilih aturan, lalu isi harga part.'; return; }
        if (!part) { ruleInfo.textContent = 'Isi harga part.'; return; }
        var h = w.CalcUI && w.CalcUI.hitung ? w.CalcUI.hitung(part, ruleCur) : { dasar: part, est: part };
        ruleInfo.textContent = rupiah(part) +
          (ruleCur.pct ? ' +' + ruleCur.pct + '%' : '') + ' \u2192 estimasi jasa ' + rupiah(h.est);
      }
      setupSmartCalcInput(ruleIn, 'Harga Part (Hitung)', function () { hitungRule(); });
      ruleIn.addEventListener('input', hitungRule);
      ruleAdd.addEventListener('click', function () {
        var part = smartVal(ruleIn.value);
        if (!ruleCur || part <= 0) return;
        tambah.push({
          name: ruleCur.name || namaPartDariRule(ruleCur),
          cost: part, est: estDari(part, ruleCur), rule: ruleCur, simpanKalk: true
        });
        ruleIn.value = '';
        hitungRule();
        gambarDaftar();
        if (w.TG && w.TG.haptic) w.TG.haptic('success');
      });
      if (ruleSaveCalc) {
        ruleSaveCalc.addEventListener('click', function () {
          var part = smartVal(ruleIn.value);
          var sr = (seriIn.value || seri || '').trim();
          var bId = brandId, bNama = brandNama;
          if (!ruleCur || part <= 0) {
            alertErr('Pilih aturan dan isi harga part terlebih dahulu');
            return;
          }
          if (!sr) {
            alertErr('Isi Seri HP terlebih dahulu untuk menyimpan ke Kalkulator');
            seriIn.focus();
            return;
          }
          var est = estDari(part, ruleCur);
          var res = upsertTplBrandSeri(bId, sr, ruleCur, part, est, bNama);
          if (!res || res.ok === false) {
            alertErr('Gagal menyimpan: ' + (res && res.reason ? res.reason : 'Periksa brand dan seri'));
            return;
          }
          toast('Estimasi ' + (ruleCur.name || ruleCur.id) + ' tersimpan ke Kalkulator Servis HP');
          isiSeriList();
          gambarKalk();
          if (w.TG && w.TG.haptic) w.TG.haptic('success');
        });
      }

      /* ---- tab Manual ---- */
      function cekManual() {
        var harga = smartVal(costIn.value);
        manAdd.disabled = !((nameIn.value || '').trim() && harga > 0);
        if (manInfo) manInfo.textContent = '';
      }
      setupSmartCalcInput(costIn, 'Harga Part (Manual)', function () { cekManual(); });
      nameIn.addEventListener('input', cekManual);
      costIn.addEventListener('input', cekManual);
      manAdd.addEventListener('click', function () {
        var nama = (nameIn.value || '').trim(), harga = smartVal(costIn.value);
        if (!nama || harga <= 0) return;
        tambah.push({ name: nama, cost: harga, est: harga * 2, rule: null, simpanKalk: true, isManual: true });
        nameIn.value = ''; costIn.value = '';
        cekManual();
        gambarDaftar();
        nameIn.focus();
        if (w.TG && w.TG.haptic) w.TG.haptic('success');
      });

      /* ---- daftar: edit langsung, total ikut berubah ---- */
      function hitungTotal() {
        var tm = 0;
        tambah.forEach(function (p) { tm += p.cost; });
        totalEl.textContent = rupiah(tm);
        if (totalEstEl) totalEstEl.textContent = '';
        countEl.textContent = tambah.length ? '(' + tambah.length + ')' : '';
        if (saveBtn) {
          saveBtn.disabled = !tambah.length;
          saveBtn.textContent = tambah.length ? 'Simpan ' + tambah.length + ' Sparepart (' + rupiah(tm) + ')' : 'Simpan Sparepart';
        }
      }
      function gambarDaftar() {
        listBox.innerHTML = tambah.length
          ? tambah.map(function (p, i) {
              return '<div class="mc-part mc-part2">' +
                '<input class="mc-inp sm" data-spname="' + i + '" value="' + esc(p.name) + '" placeholder="Nama sparepart" aria-label="Nama sparepart">' +
                '<div class="mc-calc-field sm">' +
                  '<input class="mc-inp sm" data-spcost="' + i + '" inputmode="text" value="' + (p.cost || '') + '" placeholder="Harga (Rp)" aria-label="Harga part">' +
                  '<button type="button" class="mc-btn-calc sm" data-spcost-btn="' + i + '" title="Kalkulator">🧮</button>' +
                '</div>' +
                '<button type="button" class="mc-x" data-spdel="' + i + '" aria-label="Hapus dari daftar">\u2715</button>' +
              '</div>';
            }).join('')
          : (modeCur === 'kalk' ? '' : '<p class="mc-empty sm">Belum ada sparepart di daftar.</p>');
        hitungTotal();
      }
      listBox.addEventListener('input', function (e) {
        var t = e.target, i;
        if (t.dataset.spname != null) {
          i = +t.dataset.spname;
          if (tambah[i]) tambah[i].name = t.value;
        } else if (t.dataset.spcost != null) {
          i = +t.dataset.spcost;
          if (tambah[i]) {
            tambah[i].cost = smartVal(t.value);
            tambah[i].est = tambah[i].rule ? estDari(tambah[i].cost, tambah[i].rule) : 0;
          }
        }
        hitungTotal();
      });
      listBox.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-spcost-btn]');
        if (btn) {
          var idx = +btn.dataset.spcostBtn;
          var inEl = listBox.querySelector('[data-spcost="' + idx + '"]');
          if (inEl && tambah[idx]) {
            openSmartCalcKeypad({
              title: 'Harga ' + (tambah[idx].name || 'Part'),
              target: inEl,
              initialValue: inEl.value,
              onApply: function (val) {
                tambah[idx].cost = val;
                tambah[idx].est = tambah[idx].rule ? estDari(val, tambah[idx].rule) : 0;
                hitungTotal();
              }
            });
          }
          return;
        }
        var d = e.target.closest('[data-spdel]');
        if (!d) return;
        tambah.splice(+d.dataset.spdel, 1);
        gambarDaftar();
      });

      function resolveManualCalcRule(partName) {
        var clean = String(partName || '').trim();
        var normName = normSeri(clean);
        var builtIn = RULES.filter(function (r) {
          return normSeri(r.name) === normName || normSeri(r.id) === normName;
        })[0];
        if (builtIn) return builtIn;
        var slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'part';
        return { id: 'manual-' + slug, name: clean, pct: 0, isManual: true };
      }

      function findExistingCalcTpl(bId, sr, bNama, ruleObj, partName) {
        var list = (w.Store && w.Store.state && w.Store.state.templates) || [];
        var normPart = normSeri(partName);
        return list.filter(function (t) {
          var p = t.payload || t;
          if (!brandCocok(p, bId, bNama) || normSeri(p.series) !== normSeri(sr)) return false;
          if (ruleObj && p.ruleId === ruleObj.id) return true;
          if (normPart && (normSeri(p.ruleName || '') === normPart || normSeri(p.ruleId || '') === normPart)) return true;
          return false;
        })[0] || null;
      }

      function openManualCalcConfirmModal(summaryList, unitLabel, onProceed) {
        var ov = document.createElement('div');
        ov.className = 'mc-manual-confirm-overlay';
        var rowsHtml = summaryList.map(function (it) {
          var badge = it.existing
            ? '<span class="mc-mc-badge replace">REPLACE HARGA LAMA</span>'
            : '<span class="mc-mc-badge create">HARGA BARU</span>';
          var detail = it.existing
            ? 'Harga lama di Kalkulator Servis (Modal <b>' + rupiah(angka(it.existing.part)) + '</b> · Est <b>' + rupiah(angka(it.existing.est)) + '</b>) akan diganti dengan harga baru (Modal <b>' + rupiah(it.cost) + '</b> · Est <b>' + rupiah(it.est) + '</b>).'
            : 'Part belum ada di Kalkulator Servis — akan disimpan sebagai harga baru (Modal <b>' + rupiah(it.cost) + '</b> · Est <b>' + rupiah(it.est) + '</b>) agar bisa dipilih langsung pada input selanjutnya.';
          return '<div class="mc-mc-item">' +
            '<div class="mc-mc-item-head"><b>' + esc(it.name) + '</b>' + badge + '</div>' +
            '<p class="mc-mc-item-desc">' + detail + '</p>' +
          '</div>';
        }).join('');

        ov.innerHTML =
          '<div class="mc-manual-confirm-box" role="dialog" aria-modal="true">' +
            '<div class="mc-mc-title">⚠️ Sinkron Harga ke Kalkulator Servis</div>' +
            '<p class="mc-mc-sub">Unit: <b>' + esc(unitLabel) + '</b></p>' +
            '<div class="mc-mc-list">' + rowsHtml + '</div>' +
            '<div class="mc-mc-actions">' +
              '<button type="button" class="mc-ghost-btn" id="mcMcCancel">Batal</button>' +
              '<button type="button" class="mc-primary" id="mcMcConfirm">Simpan &amp; Sinkron Kalkulator</button>' +
            '</div>' +
          '</div>';
        document.body.appendChild(ov);

        function closeOv() {
          if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
        }
        ov.addEventListener('click', function (ev) {
          if (ev.target === ov) closeOv();
        });
        ov.querySelector('#mcMcCancel').addEventListener('click', closeOv);
        ov.querySelector('#mcMcConfirm').addEventListener('click', function () {
          closeOv();
          onProceed();
        });
      }

      /* ---- simpan ---- */
      saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'mc-primary';
      saveBtn.style.marginTop = '12px';
      saveBtn.addEventListener('click', function () {
        if (!tambah.length) { alertErr('Belum ada sparepart di daftar'); return; }
        for (var k = 0; k < tambah.length; k++) {
          if (!String(tambah[k].name || '').trim() || !(tambah[k].cost > 0)) {
            alertErr('Baris ' + (k + 1) + ': isi nama & harga part dulu');
            return;
          }
        }
        var orderId = M.current && M.current.id;
        if (!orderId) { alertErr('Nota tidak ditemukan. Muat ulang.'); return; }

        var srInput = (seriIn.value || seri || '').trim();
        var brInput = (brandIn.value || brandNama || '').trim();
        var effBrandId = brandId || (brInput ? CUSTOM_BRAND_ID : CUSTOM_BRAND_ID);
        var effBrandNama = brandNama || brInput || 'Umum';
        var effSeri = srInput || ((M.current && M.current.device) || '').trim() || 'Umum';

        var daftar = tambah.map(function (p) {
          var isMan = !!p.isManual;
          var rObj = p.rule || (isMan ? resolveManualCalcRule(p.name) : null);
          var estVal = isMan ? estDari(p.cost, rObj) : (p.est || 0);
          return {
            name: String(p.name).trim(),
            cost: p.cost,
            est: estVal,
            rule: rObj,
            simpanKalk: !!(p.simpanKalk || isMan),
            isManual: isMan
          };
        });

        function executeSaveParts() {
          var totalEst = daftar.reduce(function (a, p) { return a + (p.est || 0); }, 0);
          saveBtn.disabled = true;
          saveBtn.textContent = 'Menyimpan\u2026';
          var masuk = 0;
          var rantai = Promise.resolve();
          daftar.forEach(function (p) {
            rantai = rantai.then(function () {
              return api('POST', '/api/mascim/services/' + encodeURIComponent(orderId) + '/parts',
                { part_name: p.name, capital_cost: p.cost }).then(function () { masuk++; });
            });
          });
          rantai
            .then(function () {
              var kini = (M.current && M.current.totalCost) || 0;
              if (kini > 0) return null;
              return api('PATCH', '/api/mascim/services/' + encodeURIComponent(orderId), { total_cost: totalEst });
            })
            .then(function () {
              var gagalKalk = 0;
              var calcUpdated = 0;
              daftar.forEach(function (p) {
                if (!p.simpanKalk || !p.rule) return;
                var bUse = p.isManual ? effBrandId : brandId;
                var sUse = p.isManual ? effSeri : srInput;
                var nUse = p.isManual ? effBrandNama : brandNama;
                var r = upsertTplBrandSeri(bUse, sUse, p.rule, p.cost, p.est, nUse);
                if (!r || r.ok === false) gagalKalk++;
                else calcUpdated++;
              });
              if (calcUpdated > 0) {
                if (w.CalcUI && typeof w.CalcUI.render === 'function') {
                  try { w.CalcUI.render(); } catch (eCalc) {}
                }
                if (w.Sync && typeof w.Sync.push === 'function') {
                  try { w.Sync.push().then(function () {}); } catch (eSync) {}
                }
              }
              tutupSheet();
              toast(masuk + ' sparepart ditambahkan' +
                (calcUpdated ? ' & harga disinkronkan ke Kalkulator Servis' : '') +
                (gagalKalk ? ' (harga belum tersimpan ke Kalkulator: isi brand & seri)' : ''));
              if ((brandId || effBrandId) && !gagalKalk) isiBrandList();
              loadDetail(orderId);
              reload();
            })
            .catch(function (e) {
              saveBtn.disabled = false;
              hitungTotal();
              alertErr((masuk ? masuk + ' sparepart sudah masuk. ' : '') + 'Gagal: ' + (e && e.message || e));
              if (masuk) { tambah.splice(0, masuk); gambarDaftar(); loadDetail(orderId); }
            });
        }

        var manualItems = daftar.filter(function (p) { return p.isManual; });
        if (manualItems.length) {
          var summaries = manualItems.map(function (p) {
            var tpl = findExistingCalcTpl(effBrandId, effSeri, effBrandNama, p.rule, p.name);
            return {
              name: p.name,
              cost: p.cost,
              est: p.est,
              existing: tpl ? (tpl.payload || tpl) : null
            };
          });
          var unitTitle = (effBrandNama && effSeri && effSeri.toLowerCase().indexOf(effBrandNama.toLowerCase()) === 0)
            ? effSeri
            : (effBrandNama + ' ' + effSeri).trim();
          openManualCalcConfirmModal(summaries, unitTitle || 'Umum', executeSaveParts);
        } else {
          executeSaveParts();
        }
      });
      body.appendChild(saveBtn);

      isiSeriList();
      gambarKalk();
      gambarDaftar();
      // Belum ada harga tersimpan sama sekali untuk brand ini: langsung buka
      // tab Hitung, supaya tidak berhenti di layar kosong.
      if (brandId && !opsi.length) gantiMode('atur');
    });
  }

  /*
     Step 2 — Catat pembayaran.

     Sengaja dibuat sesingkat mungkin: hanya nominal, tombol Lunasi, penanda DP,
     dan catatan. Garansi & metode pembayaran TIDAK ditanyakan di sini karena
     keduanya baru bermakna setelah pelunasan, dan menanyakannya di awal hanya
     membuat sheet ini panjang tanpa ada gunanya. Keduanya dipindah ke step 3
     (konfirmasi) — lihat openConfirmSheet.
  */
  function openPaySheet() {
    var o = M.current;
    if (!o) return;
    var sisa = o.remaining;
    var dp = o.paid === 0 && sisa > 0;
    var sheetNonce = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);

    sheetOrWarn('Catat Pembayaran',
      '<p class="mc-hint">Sisa tagihan: <b class="' + (sisa > 0 ? 'neg' : 'pos') + '">' + rupiah(sisa) + '</b></p>' +
      '<div class="mc-amtrow">' +
        '<label class="mc-field"><span class="mc-lbl">Nominal (Rp) *</span>' +
        '<div class="mc-calc-field">' +
          '<input class="mc-inp" id="payAmt" inputmode="text" value="' + (sisa > 0 ? sisa : '') + '">' +
          '<button type="button" class="mc-btn-calc" data-target="payAmt" title="Buka Kalkulator Cerdas">🧮</button>' +
        '</div>' +
        '</label>' +
        (sisa > 0 ? '<button class="mc-lunasi" id="payFull">Lunasi</button>' : '') +
      '</div>' +
      (dp ? '<label class="mc-check"><input type="checkbox" id="payDp"> Tandai sebagai DP</label>' : '') +
      '<label class="mc-field"><span class="mc-lbl">Catatan (opsional)</span>' +
        '<input class="mc-inp" id="payNote" placeholder="mis. lewat transfer"></label>' +
      '<p class="mc-hint sm">Garansi &amp; metode pembayaran diminta setelah lunas, satu langkah lagi.</p>' +
      (sisa > 0 ? '' : '<p class="mc-warn">Nota ini sudah lunas. Pembayaran lagi hanya untuk refund atau koreksi.</p>'),
      function (body) {
        var payInp = $('#payAmt', body);
        if (payInp) setupSmartCalcInput(payInp, 'Nominal Pembayaran');

        // Tombol Lunasi: isi nominal dengan sisa tagihan, satu ketukan.
        var fullBtn = $('#payFull', body);
        if (fullBtn) fullBtn.addEventListener('click', function () {
          var amtInp = $('#payAmt', body);
          if (amtInp) amtInp.value = sisa;
        });

        var b = document.createElement('button');
        b.className = 'mc-primary';
        b.style.marginTop = '12px';
        b.textContent = 'Simpan Pembayaran';
        b.addEventListener('click', function () {
          if (b.disabled) return;
          var amt = smartVal(payInp ? payInp.value : '');
          if (amt <= 0) { alertErr('Nominal harus lebih dari 0'); return; }
          var dpChk = $('#payDp', body);
          var noteInp = $('#payNote', body);
          var isDp = dp && dpChk && dpChk.checked;
          var note = (noteInp && noteInp.value ? noteInp.value : '').trim();
          var orderId = o.id;
          b.disabled = true;
          tutupSheet();
          api('POST', '/api/mascim/services/' + encodeURIComponent(orderId) + '/payments', {
            amount: amt,
            payment_type: isDp ? 'DP' : 'Pelunasan',
            note: note,
            // allow_overpay hanya bila nota sudah lunas & nominal sengaja lebih
            allow_overpay: sisa === 0 ? true : undefined,
            idem_key: 'pay-' + orderId + '-' + sheetNonce,
          })
            .then(function () {
              // Pelunasan penuh tidak lagi menutup nota dengan sendirinya. Nota
              // sekarang menunggu konfirmasi garansi & metode pembayaran —
              // tombol utama berubah jadi "Konfirmasi Garansi & Metode".
              toast('Pembayaran tersimpan');
              loadDetail(orderId);
              reload();
            })
            .catch(function (e) { alertErr(e.message); });
        });
        body.appendChild(b);
      });
  }

  /*
     Step 3 — Konfirmasi garansi & metode pembayaran.

     Ini validasi terakhir sebelum nota ditutup jadi "Done Diambil". Sheet-nya
     sengaja dibuat sangat pendek: dua dropdown (garansi + metode bayar) dan
     satu tombol. Nilai lama diisi ulang otomatis dari pembayaran terakhir /
     konfirmasi sebelumnya, jadi pada kasus umum pengguna tinggal menekan satu
     tombol tanpa memilih ulang.
  */
  function openConfirmSheet() {
    var o = M.current;
    if (!o) return;

    // Isi ulang dari pembayaran terakhir, lalu dari konfirmasi sebelumnya.
    // Dengan begitu registroan tidak perlu memilih ulang setiap kali.
    var lastPay = o.payments && o.payments.length ? o.payments[o.payments.length - 1] : null;
    var warNow = (lastPay && lastPay.warranty) || o.warranty || WARRANTY_OPTIONS[0];
    var metNow = (lastPay && lastPay.paymentMethod) || o.paymentMethod || PAYMENT_METHODS[0];

    var garansiOpts = WARRANTY_OPTIONS.map(function (g) {
      return '<option value="' + esc(g) + '"' + (g === warNow ? ' selected' : '') + '>' + esc(g) + '</option>';
    }).join('');

    var methods = PAYMENT_METHODS.slice();
    if (methods.indexOf('Cash + QRIS/TF') < 0) methods.push('Cash + QRIS/TF');
    var metodeOpts = methods.map(function (m) {
      return '<option value="' + esc(m) + '"' + (m === metNow ? ' selected' : '') + '>' + esc(m) + '</option>';
    }).join('');

    // Status pembayaran harus jujur. Sebelumnya sheet selalu
    // menulis "lunas" apa pun keadaannya, padahal lapisan data menolak
    // nota yang belum lunas — jadi user menekan tombol lalu mendapat
    // kesalahan yang tidak dijelaskan sebelumnya.
    // Satu langkah, bukan dua. Sisa tagihan dilunasi otomatis memakai
    // metode yang dipilih, jadi tidak ada lagi jalan buntu "belum lunas"
    // yang membuat nota tertahan di status Done.
    var kurang = Math.max(0, Number(o.remaining) || 0);
    var banner = kurang > 0
      ? '<p class="mc-hint">Sisa tagihan <b class="neg">' + kurang.toLocaleString('id-ID') +
        '</b> akan dilunasi otomatis dengan metode yang kamu pilih di bawah. ' +
        'Belum perlu mencatat pembayaran terpisah.</p>'
      : '<p class="mc-hint">Pembayaran <b class="pos">lunas</b>. Pilih garansi &amp; metode pembayaran untuk menutup nota.</p>';

    var halfCash = Math.round(kurang / 2);
    var halfQris = kurang - halfCash;
    var splitBoxHtml = '<div id="cfSplitBox" style="' + (metNow === 'Cash + QRIS/TF' && kurang > 0 ? '' : 'display:none;') + 'margin-top:10px;padding:10px;background:#0d1527;border:1px solid #1e293b;border-radius:8px;">' +
      '<span class="mc-lbl" style="font-size:11px;font-weight:700;color:#38bdf8;margin-bottom:6px;display:block;">Pecahan Pembayaran Kombinasi (Sisa: ' + rupiah(kurang) + ')</span>' +
      '<div class="mc-row2">' +
        '<label class="mc-field"><span class="mc-lbl sm">Porsi Cash (Rp)</span>' +
          '<input class="mc-inp" id="cfSplitCash" inputmode="numeric" placeholder="0" value="' + (kurang > 0 ? rupiah(halfCash) : '0') + '">' +
        '</label>' +
        '<label class="mc-field"><span class="mc-lbl sm">Porsi QRIS / TF (Rp)</span>' +
          '<input class="mc-inp" id="cfSplitQris" inputmode="numeric" placeholder="0" value="' + (kurang > 0 ? rupiah(halfQris) : '0') + '">' +
        '</label>' +
      '</div>' +
    '</div>';

    sheetOrWarn('Konfirmasi Pelunasan',
      banner +
      '<div class="mc-row2">' +
        '<label class="mc-field"><span class="mc-lbl">Garansi *</span>' +
          '<select class="mc-inp" id="cfWarranty">' + garansiOpts + '</select></label>' +
        '<label class="mc-field"><span class="mc-lbl">Metode Bayar *</span>' +
          '<select class="mc-inp" id="cfMethod">' + metodeOpts + '</select></label>' +
      '</div>' +
      splitBoxHtml +
      '<p class="mc-hint sm" style="margin-top:8px;">Setelah dikonfirmasi, nota menjadi <b>Done Diambil</b> dan Dana Bank nota ini otomatis lunas.</p>',
      function (body) {
        var metSel = $('#cfMethod');
        var splitBox = $('#cfSplitBox');
        var inpCash = $('#cfSplitCash');
        var inpQris = $('#cfSplitQris');

        function updateSplitVis() {
          if (!splitBox) return;
          var isSplit = metSel && metSel.value === 'Cash + QRIS/TF';
          splitBox.style.display = (isSplit && kurang > 0) ? 'block' : 'none';
        }

        if (metSel) {
          metSel.addEventListener('change', updateSplitVis);
        }

        if (inpCash && inpQris && kurang > 0) {
          inpCash.addEventListener('input', function () {
            var cVal = parseInt(String(inpCash.value).replace(/\D/g, ''), 10) || 0;
            if (cVal > kurang) cVal = kurang;
            var qVal = kurang - cVal;
            inpQris.value = rupiah(qVal);
          });
          inpCash.addEventListener('blur', function () {
            var cVal = parseInt(String(inpCash.value).replace(/\D/g, ''), 10) || 0;
            if (cVal > kurang) cVal = kurang;
            inpCash.value = rupiah(cVal);
          });
          inpQris.addEventListener('input', function () {
            var qVal = parseInt(String(inpQris.value).replace(/\D/g, ''), 10) || 0;
            if (qVal > kurang) qVal = kurang;
            var cVal = kurang - qVal;
            inpCash.value = rupiah(cVal);
          });
          inpQris.addEventListener('blur', function () {
            var qVal = parseInt(String(inpQris.value).replace(/\D/g, ''), 10) || 0;
            if (qVal > kurang) qVal = kurang;
            inpQris.value = rupiah(qVal);
          });
        }

        var b = document.createElement('button');
        b.className = 'mc-primary';
        b.style.marginTop = '12px';
        b.textContent = kurang > 0
          ? 'Lunasi ' + kurang.toLocaleString('id-ID') + ' & Tandai Diambil'
          : 'Selesaikan & Tandai Diambil';
        b.addEventListener('click', function () {
          var war = $('#cfWarranty') ? $('#cfWarranty').value : '';
          var met = $('#cfMethod') ? $('#cfMethod').value : '';
          if (!war) { alertErr('Pilih garansi lebih dulu'); return; }
          if (!met) { alertErr('Pilih metode pembayaran lebih dulu'); return; }

          var payload = { warranty: war, payment_method: met };
          if (met === 'Cash + QRIS/TF' && kurang > 0) {
            var cVal = parseInt(String(inpCash ? inpCash.value : '').replace(/\D/g, ''), 10) || 0;
            var qVal = parseInt(String(inpQris ? inpQris.value : '').replace(/\D/g, ''), 10) || 0;
            if (cVal + qVal !== kurang) {
              alertErr('Total pecahan Cash (' + rupiah(cVal) + ') + QRIS/TF (' + rupiah(qVal) + ') harus sama dengan sisa tagihan (' + rupiah(kurang) + ')');
              return;
            }
            payload.cash_amount = cVal;
            payload.qris_amount = qVal;
          }

          tutupSheet();
          api('POST', '/api/mascim/services/' + encodeURIComponent(M.current.id) + '/confirm-taken', payload)
            .then(function (r) {
              var svc = r.service || {};
              M.current = svc;
              toast('Nota selesai — Done Diambil');
              loadDetail(M.current.id);
              reload();
              if (svc.note) {
                toast('Nota #' + svc.note.numberLabel +
                  ' terbit — kirim linknya ke pelanggan dari tombol "Bagikan WhatsApp".');
              } else {
                alertErr('Nota ditutup, tapi nota garansi gagal terbit');
              }
            })
            .catch(function (e) { alertErr(e.message); });
        });
        body.appendChild(b);
      });
  }

  /* =========================================================
     KEUANGAN — Cashflow modul Mas Cim

     Catatan: tab "Dana Bank" sudah DIHAPUS dari modul ini. Dana Bank
     adalah alat keuangan Project Nava, bukan alat servis HP, jadi
     sekarang berdiri di Beranda Nava — tepat di sebelah kartu
     "Tunai"/"Rekening Saya". Tombol Out/Bon dan Atur Saldo Awal
     juga pindah ke sana.
     ========================================================= */
  function cfLabel(t) {
    var s = String(t || '').trim();
    if (s === 'Pembayaran Servis' || s === 'Pembayaran Service') return 'Komisi';
    if (s === 'Modal Sparepart') return 'Sparepart';
    return s;
  }

  function dayLabelMc(dateStr) {
    if (!dateStr || dateStr === 'lainnya') return 'Lainnya';
    if (w.Store && typeof w.Store.dayLabel === 'function') return w.Store.dayLabel(dateStr);
    var today = hariIni();
    if (dateStr === today) return 'Hari ini';
    var ms = Date.parse(dateStr + 'T00:00:00Z');
    if (isNaN(ms)) return dateStr;
    return new Date(ms).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
  }

  function renderDailyTxListHtml(d) {
    if (!d) {
      return '<div class="mc-card"><div class="mc-skel"></div><div class="mc-skel"></div></div>';
    }
    var entries = Array.isArray(d.entries) ? d.entries : [];
    if (!entries.length) {
      return '<p class="mc-empty">Belum ada transaksi pada bulan ini.</p>';
    }
    var byDay = {};
    entries.forEach(function (e) {
      var dayKey = toWibYMD(e.entryDate || e.createdAt) || 'lainnya';
      if (!byDay[dayKey]) byDay[dayKey] = [];
      byDay[dayKey].push(e);
    });
    var dates = Object.keys(byDay).sort().reverse();
    var html = '<div class="mc-count">' + entries.length + ' transaksi · ' + dates.length + ' hari</div>';
    html += '<div class="mc-day-list">';
    html += dates.map(function (dayKey) {
      var items = byDay[dayKey];
      var rin = 0, rout = 0;
      items.forEach(function (it) {
        rin += Number(it.moneyIn) || 0;
        rout += Number(it.moneyOut) || 0;
      });
      var isOpen = (M.homeOpenDay === dayKey);
      return '<div class="day-group mc-day-group' + (isOpen ? ' open' : '') + '" data-day="' + esc(dayKey) + '">' +
        '<button type="button" class="day-head mc-day-head" data-mc-day="' + esc(dayKey) + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
          '<div class="day-head-left">' +
            '<span class="day-chevron" aria-hidden="true">▶</span>' +
            '<span class="day-title">' + esc(dayLabelMc(dayKey)) + '</span>' +
            '<span class="day-badge">' + items.length + '</span>' +
          '</div>' +
          '<div class="day-head-right">' +
            (rin ? '<span class="amt-pos">+' + ringkas(rin) + '</span> ' : '') +
            (rout ? '<span class="amt-neg">\u2212' + ringkas(rout) + '</span>' : '') +
          '</div>' +
        '</button>' +
        '<div class="day-items mc-day-items"' + (isOpen ? '' : ' style="display:none;"') + '>' +
          items.map(cfRow).join('') +
        '</div>' +
      '</div>';
    }).join('');
    html += '</div>';
    return html;
  }

  function renderCashflowSectionHtml(d, opts) {
    opts = opts || {};
    var showList = (opts.showList !== false);
    var showAddBtn = (opts.showAddBtn !== false);
    if (!d) {
      return '<div class="mc-card"><div class="mc-skel"></div><div class="mc-skel"></div></div>';
    }
    var sm = d.summary || {};
    var moneyIn = sm.moneyIn != null ? sm.moneyIn : 0;
    var partModal = sm.partModal != null ? sm.partModal : 0;
    var otherExpense = sm.otherExpense != null ? sm.otherExpense : 0;
    var qrisTf = sm.qrisTf != null ? sm.qrisTf : 0;
    var dpUnpaid = sm.dpUnpaid != null ? sm.dpUnpaid : 0;
    var totalSetelah = (sm.netAfterPartOutBon != null) ? sm.netAfterPartOutBon
      : (sm.netServiceFee != null ? sm.netServiceFee : (moneyIn - partModal - otherExpense));

    var html = '';
    // Baris 1: Uang Masuk & Sparepart
    html += '<div class="mc-money"><div><span>Uang Masuk</span><b class="pos">' + rupiah(moneyIn) + '</b></div>' +
      '<div><span>Sparepart</span><b class="neg">' + rupiah(partModal) + '</b></div></div>';

    // Baris 2: Out/Modal/Tool & QRIS / TF
    html += '<div class="mc-money"><div><span>Out/Modal/Tool</span><b class="neg">' + rupiah(otherExpense) + '</b></div>' +
      '<div><span>QRIS / TF</span><b class="pos" style="color:#38bdf8;">' + rupiah(qrisTf) + '</b></div></div>';

    // Baris 3: Tombol/Kartu DP & Total setelah Part/Out/Modal
    html += '<div class="mc-money"><div id="cfBtnDp" style="cursor:pointer;" title="Klik untuk lihat rincian DP nota belum lunas">' +
      '<span style="display:flex;align-items:center;justify-content:space-between;">DP <small style="font-size:9.5px;color:#94a3b8;cursor:pointer;">(Belum Lunas) ℹ️</small></span>' +
      '<b class="pos" style="color:#f59e0b;">' + rupiah(dpUnpaid) + '</b></div>' +
      '<div><span>Total setelah Part/Out/Modal</span><b class="' + (totalSetelah >= 0 ? 'pos' : 'neg') + '">' + rupiah(totalSetelah) + '</b></div></div>';

    if (showAddBtn) {
      html += '<button class="mc-primary sm" id="cfAdd" style="margin-top:8px;">+ Out/Modal/Tool</button>';
    }

    if (showList) {
      html += renderDailyTxListHtml(d);
    }
    return html;
  }

  function renderMoney(s) {
    setBar('Cashflow');
    var d = M.cf;
    var html = '<div class="mc-pad">';
    if (!d) { html += skeleton(); s.innerHTML = html + '</div>'; return; }
    var sm = d.summary || {};
    var monthBal = (sm && sm.balance != null) ? sm.balance : 0;
    var totalAvail = (M.cfAll && M.cfAll.summary && M.cfAll.summary.balance != null)
      ? M.cfAll.summary.balance : monthBal;

    // Strip Filter Bulan, Saldo Perbulan Ini (di bawah bulan) & Total Saldo Akumulasi (di sebelah kanan)
    html += '<div class="card" style="margin-bottom:12px;padding:10px 14px;background:#141a17;border:1px solid #26302b;border-radius:14px;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">' +
        '<div style="display:flex;align-items:center;gap:8px;">' +
          '<button id="cfPrevMonth" class="icon-btn sm" aria-label="Bulan Sebelumnya" style="width:32px;height:32px;font-size:18px;background:#1f2824;border:1px solid #2c3a34;border-radius:8px;color:#e8f0ec;cursor:pointer;">‹</button>' +
          '<div>' +
            '<strong id="cfMonthLabel" style="font-size:14.5px;font-weight:750;display:block;line-height:1.2;color:#e8f0ec;">' + esc(monthLabel(M.cfYM || ymOf(hariIni()))) + '</strong>' +
            '<strong id="cfMonthNet" style="font-size:15.5px;font-weight:750;display:block;line-height:1.2;margin-top:3px;color:' + (monthBal >= 0 ? '#30d97a' : '#ff6369') + ';">' + rupiah(monthBal) + '</strong>' +
          '</div>' +
          '<button id="cfNextMonth" class="icon-btn sm" aria-label="Bulan Berikutnya" style="width:32px;height:32px;font-size:18px;background:#1f2824;border:1px solid #2c3a34;border-radius:8px;color:#e8f0ec;cursor:pointer;">›</button>' +
        '</div>' +
        '<div style="text-align:right;">' +
          '<span style="font-size:10px;color:#8fa39a;text-transform:uppercase;letter-spacing:.5px;display:block;">Total Saldo Akumulasi</span>' +
          '<strong id="cfTotalAvail" style="font-size:16.5px;font-weight:750;display:block;line-height:1.2;color:' + (totalAvail >= 0 ? '#30d97a' : '#ff6369') + ';">' + rupiah(totalAvail) + '</strong>' +
        '</div>' +
      '</div>' +
    '</div>';

    html += renderCashflowSectionHtml(d);
    html += '</div>';
    s.innerHTML = html;
    bindMoney();
  }

  function openDpSheet() {
    var sm = (M.cf && M.cf.summary) || {};
    var orders = sm.dpUnpaidOrders || [];
    var totalDp = sm.dpUnpaid || 0;

    var content = '<p class="mc-hint" style="margin-bottom:12px;">Daftar uang muka (DP) dari nota servis yang <b>belum lunas</b>. ' +
      'Saat pelunasan nota, DP otomatis tergabung dan ditarik dari daftar ini.</p>';

    if (!orders.length) {
      content += '<p class="mc-empty">Tidak ada DP dari nota yang belum lunas saat ini.</p>';
    } else {
      content += '<div class="mc-ptable">';
      orders.forEach(function (o) {
        content += '<div class="mc-prow" style="cursor:pointer;padding:8px 6px;" data-open-dp="' + esc(o.id) + '">' +
          '<span><b>#' + esc(o.ref) + ' · ' + esc(o.customerName) + '</b>' +
          '<em>' + esc(o.device || 'Unit') + ' · Sisa: ' + rupiah(o.remaining) + '</em></span>' +
          '<b class="pos" style="color:#f59e0b;">+' + rupiah(o.dp) + '</b>' +
        '</div>';
      });
      content += '</div>';
      content += '<div style="margin-top:12px;text-align:right;font-size:13px;font-weight:700;">' +
        'Total DP Belum Lunas: <span style="color:#f59e0b;">' + rupiah(totalDp) + '</span></div>';
    }

    sheetOrWarn('Daftar DP (Belum Lunas)', content, function (body) {
      Array.prototype.forEach.call(body.querySelectorAll('[data-open-dp]'), function (row) {
        row.addEventListener('click', function () {
          tutupSheet();
          loadDetail(row.dataset.openDp);
        });
      });
    });
  }

  function cfRow(e) {
    return '<div class="mc-row">' +
      '<div class="mc-row-l"><b>' + esc(cfLabel(e.entryType)) + '</b><span>' + tgl(e.entryDate) +
        (e.description ? ' · ' + esc(e.description) : '') + '</span>' +
        (e.lastEditReason ? '<span class="mc-cf-edited-note">✎ Revisi: ' + esc(e.lastEditReason) + '</span>' : '') +
      '</div>' +
      '<div class="mc-cf-row-main">' +
        '<div class="mc-row-r">' +
          (e.moneyIn ? '<b class="pos">+' + ringkas(e.moneyIn) + '</b>' : '') +
          (e.moneyOut ? '<b class="neg">-' + ringkas(e.moneyOut) + '</b>' : '') +
          '<span class="mc-bal">' + ringkas(e.running) + '</span>' +
        '</div>' +
        '<button type="button" class="mc-cf-del-btn" data-cf-del="' + esc(e.id) + '" aria-label="Hapus Transaksi">🗑 Hapus</button>' +
      '</div>' +
    '</div>';
  }

  function openDeleteCashflowSheet(entry) {
    if (!entry) {
      alertErr('Entri cashflow tidak ditemukan.');
      return;
    }
    var nomText = entry.moneyIn
      ? ('+' + rupiah(entry.moneyIn))
      : ('-' + rupiah(entry.moneyOut));
    var chips = [
      'Salah input transaksi',
      'Transaksi dibatalkan',
      'Duplikat / double catat',
      'Koreksi pembukuan owner'
    ];
    var chipHtml = chips.map(function (c) {
      return '<button type="button" class="mc-reason-chip" data-cfdelchip="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('');

    var useUnifiedDel = !!(w.AppLock && typeof w.AppLock.isEnabled === 'function' && w.AppLock.isEnabled() && typeof w.AppLock.verifyOwner === 'function');
    var html =
      '<div class="mc-pin-dialog">' +
        '<div class="mc-cf-del-summary">' +
          '<div class="mc-cf-del-top"><b>' + esc(cfLabel(entry.entryType)) + '</b><b class="' + (entry.moneyIn ? 'pos' : 'neg') + '">' + esc(nomText) + '</b></div>' +
          '<div class="mc-cf-del-meta">' + tgl(entry.entryDate) + (entry.description ? ' · ' + esc(entry.description) : '') + '</div>' +
        '</div>' +
        '<p class="mc-warn" style="margin:0;">Menghapus transaksi ini akan <b>menghapus permanen</b> entri ini sekaligus <b>mencabut mutasi terkait</b> pada Cashflow Mas Cim, Cashflow Alima, dan Dana Bank.</p>' +
        '<div>' +
          '<span class="mc-lbl">Pilih cepat alasan / keterangan (wajib):</span>' +
          '<div class="mc-reason-chips" id="cfDelChips">' + chipHtml + '</div>' +
        '</div>' +
        '<label class="mc-field">' +
          '<span class="mc-lbl">Alasan / Keterangan Hapus *</span>' +
          '<textarea class="mc-inp" id="cfDelReason" rows="2" placeholder="Tulis alasan atau keterangan hapus (wajib diisi)..."></textarea>' +
        '</label>' +
        (useUnifiedDel
          ? '<p class="mc-hint" style="margin:2px 0 0;color:#34d399;font-size:12px;">🔒 Dilindungi PIN login &amp; sidik jari (Finger on Display).</p>'
          : '<label class="mc-field">' +
              '<span class="mc-lbl">PIN Owner (4 Digit) *</span>' +
              '<input class="mc-inp mc-pin-inp" id="cfDelPin" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="••••">' +
            '</label>') +
        '<p class="mc-warn" id="cfDelErr" style="display:none;margin:0;"></p>' +
      '</div>';

    sheetOrWarn('Hapus Transaksi Cashflow', html, function (body) {
      var reasonInp = $('#cfDelReason', body);
      var pinInp = $('#cfDelPin', body);
      var errBox = $('#cfDelErr', body);
      var chipBtns = $$('[data-cfdelchip]', body);

      function showErr(msg) {
        if (!errBox) { alertErr(msg); return; }
        errBox.textContent = msg;
        errBox.style.display = 'block';
      }
      function clearErr() {
        if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
      }

      chipBtns.forEach(function (ch) {
        ch.addEventListener('click', function () {
          clearErr();
          var label = ch.getAttribute('data-cfdelchip') || '';
          var cur = reasonInp ? reasonInp.value.trim() : '';
          var wasOn = ch.classList.contains('on');
          chipBtns.forEach(function (x) { x.classList.remove('on'); });
          if (!wasOn) {
            ch.classList.add('on');
            if (reasonInp) {
              if (!cur || chips.indexOf(cur) >= 0) {
                reasonInp.value = label;
              } else if (cur.toLowerCase().indexOf(label.toLowerCase()) < 0) {
                reasonInp.value = label + ' — ' + cur;
              }
            }
          } else if (reasonInp && cur === label) {
            reasonInp.value = '';
          }
          if (w.TG && w.TG.haptic) w.TG.haptic('select');
        });
      });

      if (reasonInp) reasonInp.addEventListener('input', clearErr);
      if (pinInp) pinInp.addEventListener('input', function () {
        pinInp.value = String(pinInp.value || '').replace(/\D/g, '').slice(0, 4);
        clearErr();
      });

      var delBtn = document.createElement('button');
      delBtn.className = 'mc-primary danger';
      delBtn.style.marginTop = '8px';
      delBtn.textContent = useUnifiedDel ? 'Verifikasi & Hapus Permanen' : 'Hapus Permanen & Cabut Transaksi';

      function runDel(reason, authPayload) {
        clearErr();
        delBtn.disabled = true;
        delBtn.textContent = 'Menghapus & mencabut...';
        var payload = { reason: reason };
        if (authPayload.owner_ticket) payload.owner_ticket = authPayload.owner_ticket;
        if (authPayload.owner_pin) payload.owner_pin = authPayload.owner_pin;
        api('DELETE', '/api/mascim/cashflow/' + encodeURIComponent(entry.id), payload).then(function () {
          tutupSheet();
          if (w.TG && w.TG.haptic) w.TG.haptic('success');
          toast('Transaksi dihapus & mutasi Cashflow Alima / Dana Bank dicabut');
          if (M.view === 'home') reload();
          else { loadMoney(); reload(); }
        }).catch(function (er) {
          delBtn.disabled = false;
          delBtn.textContent = useUnifiedDel ? 'Verifikasi & Hapus Permanen' : 'Hapus Permanen & Cabut Transaksi';
          showErr((er && er.message) || 'Gagal menghapus transaksi cashflow.');
        });
      }

      delBtn.addEventListener('click', function () {
        if (delBtn.disabled) return;
        var reason = reasonInp ? reasonInp.value.trim() : '';

        if (!reason) {
          showErr('Alasan / keterangan hapus wajib diisi.');
          if (reasonInp) reasonInp.focus();
          return;
        }
        if (useUnifiedDel) {
          w.AppLock.verifyOwner({
            title: 'Hapus Transaksi Cashflow',
            subtitle: 'Masukkan PIN login atau sentuh sidik jari'
          }).then(function (res) {
            if (!res || !res.ok) return;
            runDel(reason, { owner_ticket: res.ticket });
          });
          return;
        }
        var pin = pinInp ? String(pinInp.value || '').trim() : '';
        if (!/^\d{4}$/.test(pin) || pin !== '1234') {
          showErr('PIN Owner salah. Masukkan 4 digit PIN Owner yang benar.');
          if (pinInp) { pinInp.value = ''; pinInp.focus(); }
          return;
        }
        runDel(reason, { owner_pin: pin });
      });
      body.appendChild(delBtn);
    });
  }

  function bindMoney() {
    var prev = $('#cfPrevMonth');
    if (prev) {
      prev.addEventListener('click', function () {
        M.cfYM = shiftMonth(M.cfYM || ymOf(hariIni()), -1);
        M.dashYM = M.cfYM;
        loadMoney();
        if (w.TG && w.TG.haptic) w.TG.haptic('select');
      });
    }
    var next = $('#cfNextMonth');
    if (next) {
      next.addEventListener('click', function () {
        M.cfYM = shiftMonth(M.cfYM || ymOf(hariIni()), 1);
        M.dashYM = M.cfYM;
        loadMoney();
        if (w.TG && w.TG.haptic) w.TG.haptic('select');
      });
    }

    var btnDp = $('#cfBtnDp');
    if (btnDp) {
      btnDp.addEventListener('click', function () {
        openDpSheet();
      });
    }

    var sEl = screen();
    if (sEl) {
      Array.prototype.forEach.call(sEl.querySelectorAll('[data-mc-htab]'), function (btn) {
        btn.addEventListener('click', function () {
          var nextTab = btn.getAttribute('data-mc-htab') === 'transaksi' ? 'transaksi' : 'cashflow';
          if (M.homeTab === nextTab) return;
          M.homeTab = nextTab;
          if (w.TG && w.TG.haptic) w.TG.haptic('select');
          render();
        });
      });
      Array.prototype.forEach.call(sEl.querySelectorAll('[data-mc-day]'), function (btn) {
        btn.addEventListener('click', function () {
          var clickedDay = btn.getAttribute('data-mc-day') || '';
          var willOpen = (M.homeOpenDay !== clickedDay);
          M.homeOpenDay = willOpen ? clickedDay : '';
          var groups = sEl.querySelectorAll('.mc-day-group');
          for (var gi = 0; gi < groups.length; gi++) {
            var g = groups[gi];
            var gDay = g.getAttribute('data-day');
            var openNow = (gDay === M.homeOpenDay);
            g.classList.toggle('open', openNow);
            var hd = g.querySelector('[data-mc-day]');
            if (hd) hd.setAttribute('aria-expanded', openNow ? 'true' : 'false');
            var bodyEl = g.querySelector('.mc-day-items');
            if (bodyEl) bodyEl.style.display = openNow ? '' : 'none';
          }
          if (w.TG && w.TG.haptic) w.TG.haptic('select');
        });
      });
      Array.prototype.forEach.call(sEl.querySelectorAll('[data-cf-del]'), function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.dataset.cfDel;
          var list = (M.cf && M.cf.entries) || [];
          var hit = list.filter(function (x) { return x && x.id === id; })[0];
          if (!hit) { alertErr('Entri cashflow tidak ditemukan.'); return; }
          openDeleteCashflowSheet(hit);
        });
      });
    }

    var add = $('#cfAdd');
    if (add) add.addEventListener('click', function () {
      var expectedPin = '1234';
      try {
        var rawRonce = w.localStorage ? w.localStorage.getItem('nava_ronce_data_v2') : null;
        if (rawRonce) {
          var parsedRonce = JSON.parse(rawRonce);
          if (parsedRonce && Array.isArray(parsedRonce.users)) {
            var ownerU = parsedRonce.users.filter(function (u) { return u && u.role === 'owner'; })[0];
            if (ownerU && ownerU.pin) expectedPin = String(ownerU.pin).trim();
          }
        }
      } catch (ePin) {}

      var reasonChips = [
        'Beli modal / tool servis',
        'Bensin antar / operasional',
        'Bon teknisi',
        'Konsumsi / kebutuhan toko'
      ];
      var chipsHtml = reasonChips.map(function (c) {
        return '<button type="button" class="mc-reason-chip" data-exchip="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('');

      var useUnifiedEx = !!(w.AppLock && typeof w.AppLock.isEnabled === 'function' && w.AppLock.isEnabled() && typeof w.AppLock.verifyOwner === 'function');
      sheetOrWarn('Out/Modal/Tool 🔒',
        '<div class="mc-pin-dialog">' +
          '<p class="mc-warn" style="margin:0;">Transaksi <b>Out/Modal/Tool</b> dilindungi keamanan <b>Kunci Owner</b> dan wajib disertai alasan / keterangan.</p>' +
          '<div>' +
            '<span class="mc-lbl">Pilih cepat alasan / keterangan (wajib):</span>' +
            '<div class="mc-reason-chips" id="exReasonChips">' + chipsHtml + '</div>' +
          '</div>' +
          '<label class="mc-field"><span class="mc-lbl">Alasan / Keterangan *</span>' +
          '<input class="mc-inp" id="exDesc" placeholder="Contoh: Beli lem LCD / Bensin antar / Bon teknisi"></label>' +
          '<label class="mc-field"><span class="mc-lbl">Nominal (Rp) *</span>' +
          '<div class="mc-calc-field">' +
            '<input class="mc-inp" id="exAmt" inputmode="text" placeholder="0">' +
            '<button type="button" class="mc-btn-calc" data-target="exAmt" title="Buka Kalkulator Cerdas">🧮</button>' +
          '</div>' +
          '</label>' +
          '<label class="mc-field"><span class="mc-lbl">Tanggal</span>' +
          '<input class="mc-inp" id="exDate" type="date" value="' + hariIni() + '"></label>' +
          (useUnifiedEx
            ? '<p class="mc-hint" style="margin:2px 0 0;color:#34d399;font-size:12px;">🔒 Dilindungi PIN login &amp; sidik jari (Finger on Display).</p>'
            : '<label class="mc-field"><span class="mc-lbl">🔑 PIN Owner (4 Digit) *</span>' +
              '<input class="mc-inp mc-pin-inp" id="exPin" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="••••"></label>') +
          '<p class="mc-warn" id="exErr" style="display:none;margin:0;"></p>' +
        '</div>',
        function (body) {
          var descInp = $('#exDesc', body);
          var amtInp = $('#exAmt', body);
          var dateInp = $('#exDate', body);
          var pinInp = $('#exPin', body);
          var errBox = $('#exErr', body);
          var chipEls = $$('[data-exchip]', body);

          function showExErr(msg) {
            if (!errBox) { alertErr(msg); return; }
            errBox.textContent = msg;
            errBox.style.display = 'block';
          }
          function clearExErr() {
            if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
          }

          chipEls.forEach(function (ch) {
            ch.addEventListener('click', function () {
              clearExErr();
              var label = ch.getAttribute('data-exchip') || '';
              var cur = descInp ? descInp.value.trim() : '';
              var wasOn = ch.classList.contains('on');
              chipEls.forEach(function (x) { x.classList.remove('on'); });
              if (!wasOn) {
                ch.classList.add('on');
                if (descInp) {
                  if (!cur || reasonChips.indexOf(cur) >= 0) {
                    descInp.value = label;
                  } else if (cur.toLowerCase().indexOf(label.toLowerCase()) < 0) {
                    descInp.value = label + ' — ' + cur;
                  }
                }
              } else if (descInp && cur === label) {
                descInp.value = '';
              }
              if (w.TG && w.TG.haptic) w.TG.haptic('select');
            });
          });

          if (descInp) descInp.addEventListener('input', clearExErr);
          if (amtInp) {
            setupSmartCalcInput(amtInp, 'Nominal Out/Modal/Tool');
            amtInp.addEventListener('input', clearExErr);
          }
          if (pinInp) pinInp.addEventListener('input', function () {
            pinInp.value = String(pinInp.value || '').replace(/\D/g, '').slice(0, 4);
            clearExErr();
          });

          var b = document.createElement('button');
          b.className = 'mc-primary';
          b.style.marginTop = '12px';
          b.textContent = useUnifiedEx ? 'Verifikasi & Simpan' : 'Verifikasi PIN & Simpan';

          function runEx(desc, amt, authPayload) {
            clearExErr();
            var date = (dateInp && dateInp.value) || hariIni();
            b.disabled = true;
            b.textContent = 'Menyimpan...';
            var payload = {
              entry_type: 'Out/Modal/Tool',
              description: desc,
              reason: desc,
              money_in: 0,
              money_out: amt,
              entry_date: date + 'T00:00:00.000Z'
            };
            if (authPayload.owner_ticket) payload.owner_ticket = authPayload.owner_ticket;
            if (authPayload.owner_pin) payload.owner_pin = authPayload.owner_pin;
            api('POST', '/api/mascim/cashflow', payload).then(function () {
              tutupSheet();
              if (w.TG && w.TG.haptic) w.TG.haptic('success');
              toast('Transaksi Out/Modal/Tool tercatat');
              M.homeTab = 'transaksi';
              M.homeOpenDay = date;
              var savedYM = ymOf(date);
              if (savedYM) {
                M.dashYM = savedYM;
                M.cfYM = savedYM;
              }
              if (M.view === 'home') reload();
              else { M.view = 'home'; reload(); }
            }).catch(function (e) {
              b.disabled = false;
              b.textContent = useUnifiedEx ? 'Verifikasi & Simpan' : 'Verifikasi PIN & Simpan';
              showExErr((e && e.message) || 'Gagal menyimpan Out/Modal/Tool.');
            });
          }

          b.addEventListener('click', function () {
            if (b.disabled) return;
            var desc = (descInp && descInp.value ? descInp.value : '').trim();
            var amt = smartVal(amtInp ? amtInp.value : '');

            if (!desc) {
              showExErr('Alasan / keterangan wajib diisi.');
              if (descInp) descInp.focus();
              return;
            }
            if (amt <= 0) {
              showExErr('Nominal harus lebih dari 0.');
              if (amtInp) amtInp.focus();
              return;
            }
            if (useUnifiedEx) {
              w.AppLock.verifyOwner({
                title: 'Out / Modal / Tool',
                subtitle: 'Masukkan PIN login atau sentuh sidik jari'
              }).then(function (res) {
                if (!res || !res.ok) return;
                runEx(desc, amt, { owner_ticket: res.ticket });
              });
              return;
            }
            var pin = pinInp ? String(pinInp.value || '').trim() : '';
            if (!/^\d{4}$/.test(pin) || pin !== expectedPin) {
              showExErr('PIN Owner salah. Masukkan 4 digit PIN Owner yang benar.');
              if (pinInp) { pinInp.value = ''; pinInp.focus(); }
              return;
            }
            runEx(desc, amt, { owner_pin: pin });
          });
          body.appendChild(b);
        });
    });
  }

  /* =========================================================
     pemuatan data
     ========================================================= */
  function listFilter() {
    var f = {};
    if (!M.status) {
      if (M.filter === 'today') { f.from = hariIni(); f.to = hariIni(); }
      else if (M.filter === 'month') { f.from = bulanIni(); }
      else if (M.filter === 'range' && M.from) { f.from = M.from; f.to = M.to; }
    }
    // Status yang dipilih lewat kartu status di Beranda.
    if (M.status) f.status = M.status;
    return f;
  }

  function cfFilter() {
    if (M.filter === 'today') return { from: hariIni(), to: hariIni() };
    if (M.filter === 'month') return { from: bulanIni() };
    if (M.filter === 'year') return { from: new Date().toISOString().slice(0, 4) + '-01-01' };
    return { from: '2000-01-01' };
  }

  function qs(o) {
    var p = [];
    Object.keys(o).forEach(function (k) { if (o[k]) p.push(encodeURIComponent(k) + '=' + encodeURIComponent(o[k])); });
    return p.length ? '?' + p.join('&') : '';
  }

  function reload() {
    // Tampilkan memuat lebih dulu supaya layar tidak pernah kosong
    // selagi mesin lokal sedang menyiapkan ringkasan & cashflow.
    if (M.view === 'home' && !M.dash) showLoading();
    if (!M.dashYM) M.dashYM = ymOf(hariIni());
    M.cfYM = M.dashYM;
    var mFrom = M.cfYM + '-01';
    var mTo = M.cfYM + '-31';
    return Promise.all([
      api('GET', '/api/mascim/dashboard' + qs({ ym: M.dashYM })),
      api('GET', '/api/mascim/cashflow' + qs({ from: mFrom, to: mTo })),
      api('GET', '/api/mascim/cashflow?from=2000-01-01')
    ]).then(function (res) {
      M.dash = res[0].dashboard;
      M.cf = res[1];
      M.cfAll = res[2];
      render();
      updateToolInfo();
    }).catch(function (e) { if (M.view === 'home') renderOffline(e.message); });
  }

  /** Placeholder memuat. */
  function showLoading() {
    restoreCalcDom();
    var s = screen();
    if (!s) return;
    s.innerHTML = '<div class="mc-pad"><div class="mc-hero"><div class="mc-hero-lbl">Memuat data…</div>' +
      '<div class="mc-hero-sub">Mohon tunggu sebentar</div></div>' +
      '<div class="mc-kpi">' + kpi('Servis masuk', '…', 'in') + kpi('Progress', '…', 'warn') +
      kpi('Done', '…', 'ok') + kpi('Cancel', '…', 'neg') + '</div>' +
      '<div class="mc-card"><div class="mc-skel"></div><div class="mc-skel"></div></div></div>';
  }

  /*
     Halaman ini hanya muncul kalau mesin data lokal sendiri gagal dibuka
     (mis. penyimpanan lokal diblokir). Kode lokal tidak pernah butuh
     jaringan, jadi pesan "server tidak terjangkau" tidak lagi relevan.
  */
  function renderOffline(msg) {
    restoreCalcDom();
    screen().innerHTML = '<div class="mc-pad"><p class="mc-empty">' +
      esc(msg || 'Data lokal tidak bisa dibuka') + '<br><br>' +
      'Modul ini menyimpan data di perangkat. Coba muat ulang aplikasi, ' +
      'atau izinkan penyimpanan lokal pada browser ini.</p></div>';
  }

  function loadList() {
    return api('GET', '/api/mascim/services' + qs(Object.assign({ q: M.search }, listFilter())))
      .then(function (r) { M.list = r.services; render(); });
  }

  function loadDetail(id) {
    // Id nota disetel di sini, bukan di tiap pemanggil. Sebelumnya hanya
    // jalur "Simpan & buka detail" yang menyetelnya; membuka nota dari
    // daftar hanya memanggil loadDetail, sehingga M.id tetap kosong dan
    // setiap PATCH dari layar detail tertuju ke /services/undefined yang
    // dijawab "Nota tidak ditemukan".
    M.id = id;
    return api('GET', '/api/mascim/services/' + encodeURIComponent(id))
      .then(function (r) { M.id = r.service.id; M.current = r.service; render(); })
      .catch(function (e) { alertErr(e.message); M.view = 'home'; reload(); });
  }

  function loadMoney() {
    if (!M.cfYM) M.cfYM = ymOf(hariIni());
    var mFrom = M.cfYM + '-01';
    var mTo = M.cfYM + '-31';

    return Promise.all([
      api('GET', '/api/mascim/cashflow' + qs({ from: mFrom, to: mTo })),
      api('GET', '/api/mascim/cashflow?from=2000-01-01')
    ]).then(function (res) {
      M.cf = res[0];
      M.cfAll = res[1];
      render();
    }).catch(function (e) { alertErr(e.message); });
  }

  function updateToolInfo() {
    var el = document.getElementById('hMascimInfo');
    if (!el) return;
    if (!M.dash) { el.textContent = 'Input servis & kas'; return; }
    // Yang paling mendesak itu Nggandul
    // (status belum dikonfirmasi), lalu nota yang masih Progress.
    var ngg = M.dash.nggandul || 0;
    var prs = M.dash.proses || 0;
    if (ngg) el.textContent = ngg + ' nota Nggandul — perlu konfirmasi';
    else if (prs) el.textContent = prs + ' servis masih Progress';
    else el.textContent = 'Input servis & kas';
  }

  /* =========================================================
     buka / tutup modul
     ========================================================= */
  function open(initial) {
    var m = document.getElementById('mc');
    if (!m) return;
    m.classList.remove('hidden');
    m.setAttribute('aria-hidden', 'false');
    document.body.classList.add('mc-open');
    if (initial) M.view = initial;
    if (!initial || initial === 'home') {
      M.homeTab = 'cashflow';
      M.homeOpenDay = '';
    }
    if (initial === 'form') {
      M.draft = blankDraft();
      M.editing = null;
      render();
    }
    if (M.view === 'money') loadMoney();
    else if (M.view === 'list') loadList();
    else if (M.view === 'calc') render();
    else reload();
  }

  function close() {
    restoreCalcDom();
    exitLandscape();
    var m = document.getElementById('mc');
    if (!m) return;
    m.classList.add('hidden');
    m.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('mc-open');
    M.draft = null; M.editing = null;
    if (w.App && w.App.view === 'mascim') {
      w.App.go('home');
    }
  }

  function refresh() {
    if (!isOpen()) return;
    if (M.view === 'list') loadList();
    else if (M.view === 'money') loadMoney();
    else if (M.view === 'detail' && M.id) loadDetail(M.id);
    else if (M.view === 'home') reload();
    else render();
  }

  function isOpen() {
    var m = document.getElementById('mc');
    return m && !m.classList.contains('hidden');
  }

  /* ---------------- event delegation global ---------------- */
  function bindGlobal() {
    var m = document.getElementById('mc');
    if (!m) return;

    m.addEventListener('click', function (e) {
      var t;

      // Navigasi Filter Bulan Dashboard Mascim
      if (e.target.id === 'dashPrevMonth' || e.target.closest('#dashPrevMonth')) {
        M.dashYM = shiftMonth(M.dashYM || ymOf(hariIni()), -1);
        M.homeOpenDay = '';
        reload();
        if (w.TG && w.TG.haptic) w.TG.haptic('select');
        return;
      }
      if (e.target.id === 'dashNextMonth' || e.target.closest('#dashNextMonth')) {
        M.dashYM = shiftMonth(M.dashYM || ymOf(hariIni()), 1);
        M.homeOpenDay = '';
        reload();
        if (w.TG && w.TG.haptic) w.TG.haptic('select');
        return;
      }

      // Navigasi & Aksi Buku Besar
      if (e.target.id === 'bbBtnRefresh' || e.target.closest('#bbBtnRefresh')) {
        loadList();
        return;
      }

      // Filter Buku Besar - Tombol RESET (klik 1: default bulan ini, klik 2: semua bulan)
      if (e.target.id === 'bbBtnReset' || e.target.closest('#bbBtnReset')) {
        var curBounds = ymBounds(ymOf(hariIni()));
        M.filter = 'all';
        M.from = '';
        M.to = '';
        M.status = '';
        M.search = '';
        if (M.bbResetStep !== 1) {
          M.bbResetStep = 1;
          M.bbFilter = {
            fromActive: true,
            from: curBounds.from,
            toActive: true,
            to: curBounds.to,
            technician: '',
            status: '',
            payment: '',
            noteNo: ''
          };
          loadList().then(function () {
            toast('Filter default bulan ini (' + curBounds.from + ' s/d ' + curBounds.to + ')');
          });
        } else {
          M.bbResetStep = 2;
          M.bbFilter = {
            fromActive: false,
            from: curBounds.from,
            toActive: false,
            to: curBounds.to,
            technician: '',
            status: '',
            payment: '',
            noteNo: ''
          };
          loadList().then(function () {
            toast('Filter keseluruhan total garapan semua bulan');
          });
        }
        if (w.TG && w.TG.haptic) w.TG.haptic('select');
        return;
      }

      // navigasi view
      if ((t = e.target.closest('[data-mv]'))) {
        var v = t.dataset.mv;
        M.view = v;
        M.bbResetStep = 0;
        // Kartu status juga menentukan tab atau filter tujuan.
        if (t.dataset.mtab) M.tab = t.dataset.mtab;
        if ('status' in t.dataset) {
          M.status = t.dataset.status || '';
          var dashBounds = ymBounds(M.dashYM || ymOf(hariIni()));
          M.bbFilter = {
            fromActive: true,
            from: dashBounds.from,
            toActive: true,
            to: dashBounds.to,
            technician: (M.bbFilter && M.bbFilter.technician) || '',
            status: M.status,
            payment: (M.bbFilter && M.bbFilter.payment) || '',
            noteNo: ''
          };
        }
        if (v === 'form') { M.draft = blankDraft(); M.editing = null; render(); }
        else if (v === 'calc') { render(); }
        else if (v === 'list') {
          enterLandscape();
          triggerNativeFullscreen();
          loadList();
        }
        else if (v === 'money') loadMoney();
        else reload();
        return;
      }
      // buka detail
      if ((t = e.target.closest('[data-open]'))) {
        M.view = 'detail';
        loadDetail(t.dataset.open);
        return;
      }
      // hapus sparepart (terpusat di bindGlobal + kunci anti-double-delete + konfirmasi in-app)
      if ((t = e.target.closest('[data-delpart]'))) {
        var partId = t.dataset.delpart;
        if (!partId || deletingPartMap[partId]) return;
        var nm = (t.getAttribute('aria-label') || '').replace(/^Hapus /, '') || 'sparepart ini';
        var orderId = (M.current && M.current.id) || M.id;
        sheetOrWarn('Hapus Sparepart',
          '<p class="mc-hint">Hapus sparepart <b>' + esc(nm) + '</b> dari nota ini?<br>' +
          'Modal part akan dikembalikan ke Dana Bank (1x pencatatan).</p>',
          function (body) {
            var b = document.createElement('button');
            b.className = 'mc-primary danger';
            b.style.marginTop = '12px';
            b.textContent = 'Ya, Hapus Sparepart';
            b.addEventListener('click', function () {
              if (deletingPartMap[partId]) return;
              deletingPartMap[partId] = true;
              b.disabled = true;
              tutupSheet();
              api('DELETE', '/api/mascim/parts/' + encodeURIComponent(partId))
                .then(function () {
                  delete deletingPartMap[partId];
                  toast('Sparepart dihapus');
                  if (orderId) loadDetail(orderId);
                  reload();
                })
                .catch(function (er) {
                  delete deletingPartMap[partId];
                  alertErr(errMsg(er) || (er && er.message) || 'Gagal menghapus sparepart');
                });
            });
            body.appendChild(b);
          });
        return;
      }
      // filter daftar
      if ((t = e.target.closest('[data-filter]'))) {
        var f = t.dataset.filter;
        // Chip "Nggandul" bukan rentang tanggal, melainkan penyaringan
        // kelompok status. Sebelumnya hanya menulis M.filter = 'ngg' yang
        // tidak punya cabang di listFilter(), jadi chip itu kelihatan
        // seperti menyaring padahal tidak berpengaruh apa pun.
        if (f === 'ngg') { M.status = L.NGGANDUL || 'Nggandul'; loadList(); return; }
        M.filter = f;
        if (M.filter === 'range' && !M.from) M.from = bulanIni();
        if (M.filter === 'range' && !M.to) M.to = hariIni();
        loadList();
        return;
      }
      // Lepas penyaringan status, tomography langsung dari daftar.
      if ((t = e.target.closest('[data-clearstatus]'))) {
        M.status = '';
        loadList();
        return;
      }
      // tombol kembali
      if (e.target.closest('#mcBack')) { back(); return; }
      if (e.target.closest('#mcRefresh')) { reload(); loadListSafe(); toast('Muat ulang'); return; }
    });

    // pencarian: tunggu pengguna berhenti mengetik
    m.addEventListener('input', function (e) {
      if (e.target.id === 'mcSearch') {
        M.search = e.target.value;
        clearTimeout(m._st);
        m._st = setTimeout(function () {
          loadList().then(function () {
            var i = document.getElementById('mcSearch');
            if (i) { i.focus(); try { i.setSelectionRange(i.value.length, i.value.length); } catch (x) {} }
          });
        }, 350);
      }
      if (e.target.id === 'mcFrom') M.from = e.target.value;
      if (e.target.id === 'mcTo') M.to = e.target.value;
      if (e.target.id === 'bbInpNota') {
        if (!M.bbFilter) M.bbFilter = {};
        M.bbFilter.noteNo = e.target.value;
        M.bbResetStep = 0;
        clearTimeout(m._bbt);
        m._bbt = setTimeout(function () {
          var curNota = document.getElementById('bbInpNota');
          var posStart = curNota ? (curNota.selectionStart || 0) : 0;
          var posEnd = curNota ? (curNota.selectionEnd || 0) : 0;
          render();
          var nextNotaInp = document.getElementById('bbInpNota');
          if (nextNotaInp) {
            nextNotaInp.focus();
            try { nextNotaInp.setSelectionRange(posStart, posEnd); } catch (x) {}
          }
        }, 180);
      }
    });

    m.addEventListener('change', function (e) {
      if (e.target.id === 'mcFrom' || e.target.id === 'mcTo') loadList();
      if (!M.bbFilter) M.bbFilter = {};
      if (e.target.id === 'bbChkFrom') { M.bbFilter.fromActive = e.target.checked; M.bbResetStep = 0; render(); }
      if (e.target.id === 'bbInpFrom') { M.bbFilter.from = e.target.value; M.bbResetStep = 0; render(); }
      if (e.target.id === 'bbChkTo') { M.bbFilter.toActive = e.target.checked; M.bbResetStep = 0; render(); }
      if (e.target.id === 'bbInpTo') { M.bbFilter.to = e.target.value; M.bbResetStep = 0; render(); }
      if (e.target.id === 'bbSelStatus') {
        M.bbFilter.status = e.target.value;
        M.status = e.target.value;
        M.bbResetStep = 0;
        loadList();
      }
      if (e.target.id === 'bbSelPayment') { M.bbFilter.payment = e.target.value; M.bbResetStep = 0; render(); }
    });

    m.addEventListener('keydown', function (e) {
      if (e.target.id === 'bbInpNota' && e.key === 'Enter') {
        e.preventDefault();
        if (!M.bbFilter) M.bbFilter = {};
        M.bbFilter.noteNo = e.target.value.trim();
        render();
      }
      // tombol kembali Android
      if (e.key === 'Escape' && isOpen()) back();
    });
  }

  function loadListSafe() {
    if (M.view === 'list') loadList().catch(function () {});
  }

  function back() {
    exitLandscape();
    if (M.view === 'home') {
      if (w.App && w.App.go) w.App.go('home');
      else close();
      return;
    }
    if (M.view === 'form') { exitForm(); return; }
    if (M.view === 'detail') { M.view = 'list'; loadList(); return; }
    if (M.view === 'list' || M.view === 'money' || M.view === 'calc') { M.view = 'home'; reload(); return; }
    if (w.App && w.App.go) w.App.go('home');
    else close();
  }

  /* =========================================================
     API — SEPENUHNYA LOKAL.

     Modul Mas Cim memakai mesin data lokal (mascim-local.js) sebagai
     satu-satunya sumber kebenaran. Tidak ada permintaan jaringan sama
     sekali: semua tombol tetap berfungsi saat offline atau saat
     server bot mati.

     Panggilan ke server sengaja dihapus (sebelumnya ada dorongan
     latar "fire-and-forget"). Selain boros, itu membuat modul terasa
     bergantung pada jaringan padahal datanya sudah ada di perangkat.
     ========================================================= */
  function api(method, path, body) {
    if (!w.MascimLocal || !w.MascimLocal.handle) {
      return Promise.reject(new Error('Mesin data lokal Mas Cim belum termuat'));
    }
    return w.MascimLocal.handle(method, path, body);
  }

  /* ---------------- init ----------------
     Pola init sama seperti modul lain: app.js yang memanggil
     w.MascimUI.init(). Kalau document sudah siap (mis. modul
     dimuat belakangan), init langsung dijalankan. */
  function init() {
    if (w.MascimUI && w.MascimUI._inited) return;
    w.MascimUI = w.MascimUI || {};
    w.MascimUI._inited = true;

    bindGlobal();

    // tombol di tab Lainnya
    // Pakai data-mascim-open (bukan data-goto) supaya tidak ikut
    // ditangani router App.go() yang hanya untuk view utama.
    var tool = document.querySelector('[data-mascim-open]');
    if (tool) {
      tool.addEventListener('click', function (e) {
        e.preventDefault();
        if (w.App && w.App.go) w.App.go('mascim');
        else open('home');
      });
    }

    w.MascimUI = Object.assign(w.MascimUI, {
      init: init,
      open: open,
      close: close,
      back: back,
      reload: reload,
      refresh: refresh,
      isOpen: isOpen,
      render: render,
      _state: M,
      _util: { rupiah: rupiah, tgl: tgl, tglJam: tglJam }
    });
  }

  // Dibuat lebih awal supaya w.MascimUI selalu ada, tapi init()
  // (pemasangan listener) diserahkan ke app.js agar tidak ada listener
  // ganda bila modul ini dimuat saat DOM sudah siap.
  w.MascimUI = w.MascimUI || {};
  w.MascimUI.init = init;
  w.MascimUI.open = open;
  w.MascimUI.close = close;
  // render diekspor supaya test bisa memaksa gambar ulang layar setelah
  // mengubah state langsung (mis. setelah ubah status lewat mesin data).
  w.MascimUI.render = render;
  // Dibantu test untuk memastikan navigasi benar-benar berpindah halaman/tab.
  w.MascimUI.viewName = function () { return M.view; };
  w.MascimUI.tabName = function () { return M.tab; };
  // flowOf diekspor supaya test bisa memverifikasi alur pembayaran/pelunasan
  // tanpa menebak-nebak langkah mana yang harus tampil untuk status apa.
  w.MascimUI.flowOf = function (order) { return order ? flowOf(order) : null; };
  w.MascimUI.applyStatus = applyStatus;
  // Helper nota garansi diekspor untuk pengujian: test harus bisa memastikan
  // pesan WhatsApp dan isi cetakan benar-benar bebas data internal, bukan
  // hanya terlihat benar di layar.
  // Area pola dan perekamnya diekspor supaya bisa diuji langsung dari
  // halaman Data tanpa harus membuat nota dulu. Keduanya adalah kode yang
  // sama persis dengan yang dipakai di form Tambah Service — kalau area
  // pola gagal di sini, berarti gagal juga di form.
  w.MascimUI._testPad = {
    patternPad: patternPad,
    bindPatternPad: bindPatternPad
  };
  w.MascimUI._testNote = {
    pesanWhatsapp: pesanWhatsapp,
    noteHtml: noteHtml,
    noteLink: noteLink,
    refNota: refNota,
    waSamar: waSamar
  };
})(window);
