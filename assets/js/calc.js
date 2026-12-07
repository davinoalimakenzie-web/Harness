/* =========================================================
   calc.js — Kalkulator Harga Servis HP

   Satu rumus untuk semua jenis pekerjaan:
        harga estimasi = (harga part x 2) + persen

   Contoh: LCD biasa, part Rp150.000
        (150.000 x 2) + 20% = 300.000 + 60.000 = Rp360.000

   Tabel perhitungan estimasi biaya (sesuai acuan):
      LCD biasa      = part x 2 + 20%
      LCD bagus      = part x 2 + 20%
      LCD OLED       = part x 2 + 10%
      Baterai        = part x 2 + 10%

   Brand dan seri HP diisi lewat dropdown. Daftar seri memakai
   model yang umum beredar di Indonesia; seri juga bisa diisi
   sendiri lewat opsi "Lainnya / ketik manual" supaya model
   yang belum terdaftar tetap bisa dipakai.
   ========================================================= */
(function (w) {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var S = w.Store, TG = w.TG;

  var el = {};
  var ruleId = 'lcd-biasa';
  var brandId = 'samsung';
  var seriesId = '';
  var filterBrand = 'samsung'; // brand filter untuk daftar harga tersimpan
  var tplHidden = false;       // daftar harga tersimpan disembunyikan (klik brand aktif 2x)
  var editingKey = null;       // entri lama yang sedang diedit (lewat tombol ↺)
  var justSavedKey = null;     // entri yang barusan tersimpan (kilatan hijau)
  var _justSavedT = null;

  /* Aturan harga. `pct` adalah persen yang ditambahkan ke (part x 2). */
  var RULES = [
    { id: 'lcd-biasa', name: 'LCD Biasa', pct: 20, icon: '📱', note: 'LCD biasa' },
    { id: 'lcd-bagus', name: 'LCD Bagus', pct: 20, icon: '📱', note: 'LCD bagus' },
    { id: 'lcd-incell', name: 'LCD Incell', pct: 20, icon: '📱', note: 'LCD Incell' },
    { id: 'lcd-oled', name: 'LCD OLED', pct: 10, icon: '✨', note: 'LCD OLED' },
    { id: 'baterai', name: 'Baterai', pct: 10, icon: '🔋', note: 'Baterai' },
    { id: 'harga-khusus', name: 'Harga Khusus', pct: 0, icon: '⭐', note: 'Harga khusus (part × 2)' }
  ];

  /* Brand HP yang dipakai (dropdown brand HP dibatasi 9 opsi: Lainnya + 8 brand ini). */
  var BRANDS = [
    { id: 'samsung', name: 'Samsung' },
    { id: 'oppo', name: 'OPPO' },
    { id: 'realme', name: 'Realme' },
    { id: 'vivo', name: 'Vivo' },
    { id: 'xiaomi', name: 'Xiaomi' },
    { id: 'infinix', name: 'Infinix' },
    { id: 'iphone', name: 'iPhone' },
    { id: 'tecno', name: 'Tecno' }
  ];

  /* Nama lain yang sering dipakai teknisi untuk brand yang sama. Dipakai
     saat menebak brand dari teks device ("iPhone 13" -> iPhone). */
  var ALIASES = {
    iphone: ['iphone', 'ipad', 'ios', 'apple'],
    apple: ['iphone', 'ipad', 'ios', 'apple'],
    samsung: ['galaxy'],
    xiaomi: ['redmi', 'poco', 'mi'],
    oppo: ['find', 'reno'],
    vivo: ['iqoo']
  };

  var CUSTOM_BRAND = '__custom_brand__';

  /* Seri HP per brand. Daftar ini model yang lazim dijumpai di
     layanan servis HP harian; kolom ini bisa ditambah bebas. */
  var SERIES = {
    samsung: [
      'Galaxy A05', 'Galaxy A05s', 'Galaxy A15', 'Galaxy A16', 'Galaxy A25', 'Galaxy A35',
      'Galaxy A55', 'Galaxy A56', 'Galaxy S21', 'Galaxy S22', 'Galaxy S23', 'Galaxy S24',
      'Galaxy S25', 'Galaxy M12', 'Galaxy M14', 'Galaxy M34', 'Galaxy M36',
      'Galaxy Z Flip', 'Galaxy Z Fold', 'Galaxy J5', 'Galaxy J7'
    ],
    oppo: [
      'A3', 'A5s', 'A31', 'A52', 'A53', 'A54', 'A57', 'A58', 'A59', 'A72', 'A74', 'A76',
      'A77', 'A78', 'A79', 'A94', 'A95', 'A96', 'A98',
      'Reno 5', 'Reno 6', 'Reno 7', 'Reno 8', 'Reno 10', 'Reno 11', 'Reno 12', 'Reno 13',
      'Reno 14', 'Find X3', 'Find X5', 'Find X7', 'Find X8'
    ],
    realme: [
      '5i', '6i', '7i', '8i', '9i', '10i', '11i', '12i', '13i', '14i',
      'C55', 'C65', 'C67', 'Narzo 20', 'Narzo 30', 'Narzo 50', 'Narzo 60',
      'Note 50', 'Note 60'
    ],
    vivo: [
      'V15', 'V19', 'V20', 'V21', 'V22', 'V23', 'V25', 'V27', 'V29', 'V30',
      'Y15', 'Y17', 'Y19', 'Y20', 'Y21', 'Y22', 'Y25', 'Y27', 'Y28', 'Y29',
      'Y33', 'Y36', 'X80', 'X100', 'X200'
    ],
    xiaomi: [
      'Redmi 9', 'Redmi 9A', 'Redmi 10', 'Redmi 10C', 'Redmi 11', 'Redmi 12',
      'Redmi 12C', 'Redmi 13', 'Redmi 13C', 'Redmi 14', 'Redmi 14C',
      'Redmi Note 10', 'Redmi Note 11', 'Redmi Note 12', 'Redmi Note 13',
      'Redmi Note 14', 'Xiaomi 12', 'Xiaomi 13', 'Xiaomi 14', 'Xiaomi 15',
      'Poco C55', 'Poco M5', 'Poco X5', 'Poco X6', 'Poco X7'
    ],
    infinix: [
      'Hot 20', 'Hot 20i', 'Hot 30', 'Hot 30i', 'Hot 40', 'Hot 40i', 'Hot 50', 'Hot 50i',
      'Hot 60', 'Hot 60i', 'Note 12', 'Note 20', 'Note 30', 'Note 40', 'Note 50',
      'Smart 6', 'Smart 7', 'Smart 8', 'Zero 20', 'Zero 30', 'Zero 40',
      'GT 20', 'GT 30'
    ]
  };

  /* Seri bawaan iPhone & Tecno */
  SERIES.iphone = [
    'iPhone 7', 'iPhone 7+', 'iPhone 8', 'iPhone 8+', 'iPhone X', 'iPhone XR',
    'iPhone XS', 'iPhone XS Max', 'iPhone 11', 'iPhone 11 Pro', 'iPhone 11 Pro Max',
    'iPhone 12', 'iPhone 12 Mini', 'iPhone 12 Pro', 'iPhone 12 Pro Max',
    'iPhone 13', 'iPhone 13 Mini', 'iPhone 13 Pro', 'iPhone 13 Pro Max',
    'iPhone 14', 'iPhone 14 Pro', 'iPhone 14 Pro Max',
    'iPhone 15', 'iPhone 15 Pro', 'iPhone 15 Pro Max',
    'iPhone 16', 'iPhone 16 Pro', 'iPhone 16 Pro Max'
  ];
  SERIES.apple = SERIES.iphone;
  SERIES.tecno = [
    'Spark 7', 'Spark 8', 'Spark 9', 'Spark 10', 'Spark 20', 'Spark 20 Pro',
    'Camon 18', 'Camon 19', 'Camon 20', 'Camon 30', 'Pova 4', 'Pova 5', 'Pova 6'
  ];

  var CUSTOM_SERIES = '__custom__';

  /* --- Seed data: 1 seri per brand dengan harga part awal --- */
  var SEED_DATA = [
    { brandId: 'samsung', brandName: 'Samsung', series: 'Galaxy A05', ruleId: 'lcd-biasa', part: 105000 },
    { brandId: 'oppo',    brandName: 'OPPO',    series: 'A5s',       ruleId: 'lcd-biasa', part: 105000 },
    { brandId: 'vivo',    brandName: 'Vivo',    series: 'Y91',       ruleId: 'lcd-biasa', part: 105000 },
    { brandId: 'realme',  brandName: 'Realme',  series: 'C3',        ruleId: 'lcd-biasa', part: 105000 },
    { brandId: 'xiaomi',  brandName: 'Xiaomi',  series: 'Redmi 10',   ruleId: 'lcd-biasa', part: 105000 },
    { brandId: 'infinix', brandName: 'Infinix', series: 'Smart 5',   ruleId: 'lcd-biasa', part: 105000 }
  ];

  /* Data pricelist iPhone bawaan (LCD Incell, LCD OLED, Baterai).
     Sesuai instruksi: harga part sengaja dikosongkan (0) karena akan
     diinput manual oleh admin saat pembelian sparepart. */
  var IPHONE_PRICELIST = [
    // --- LCD Incell (25 model) ---
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 7', ruleId: 'lcd-incell', part: 0, est: 300000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 7+', ruleId: 'lcd-incell', part: 0, est: 300000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 8', ruleId: 'lcd-incell', part: 0, est: 300000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 8+', ruleId: 'lcd-incell', part: 0, est: 350000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone X', ruleId: 'lcd-incell', part: 0, est: 400000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone XR', ruleId: 'lcd-incell', part: 0, est: 400000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone XS', ruleId: 'lcd-incell', part: 0, est: 400000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone XS Max', ruleId: 'lcd-incell', part: 0, est: 550000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 11', ruleId: 'lcd-incell', part: 0, est: 450000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 11 Pro', ruleId: 'lcd-incell', part: 0, est: 500000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 11 Pro Max', ruleId: 'lcd-incell', part: 0, est: 585000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12', ruleId: 'lcd-incell', part: 0, est: 550000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Mini', ruleId: 'lcd-incell', part: 0, est: 800000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Pro', ruleId: 'lcd-incell', part: 0, est: 575000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Pro Max', ruleId: 'lcd-incell', part: 0, est: 650000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13', ruleId: 'lcd-incell', part: 0, est: 800000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Mini', ruleId: 'lcd-incell', part: 0, est: 750000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Pro', ruleId: 'lcd-incell', part: 0, est: 820000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Pro Max', ruleId: 'lcd-incell', part: 0, est: 1000000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14', ruleId: 'lcd-incell', part: 0, est: 780000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14 Pro', ruleId: 'lcd-incell', part: 0, est: 1400000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14 Pro Max', ruleId: 'lcd-incell', part: 0, est: 1200000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15', ruleId: 'lcd-incell', part: 0, est: 840000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15 Pro', ruleId: 'lcd-incell', part: 0, est: 1000000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15 Pro Max', ruleId: 'lcd-incell', part: 0, est: 1275000 },

    // --- LCD OLED (19 model) ---
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone X', ruleId: 'lcd-oled', part: 0, est: 700000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone XS', ruleId: 'lcd-oled', part: 0, est: 800000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone XS Max', ruleId: 'lcd-oled', part: 0, est: 900000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 11 Pro', ruleId: 'lcd-oled', part: 0, est: 900000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 11 Pro Max', ruleId: 'lcd-oled', part: 0, est: 1200000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12', ruleId: 'lcd-oled', part: 0, est: 1250000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Mini', ruleId: 'lcd-oled', part: 0, est: 1500000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Pro', ruleId: 'lcd-oled', part: 0, est: 1300000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Pro Max', ruleId: 'lcd-oled', part: 0, est: 1400000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13', ruleId: 'lcd-oled', part: 0, est: 1600000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Mini', ruleId: 'lcd-oled', part: 0, est: 2400000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Pro', ruleId: 'lcd-oled', part: 0, est: 2700000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Pro Max', ruleId: 'lcd-oled', part: 0, est: 2800000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14', ruleId: 'lcd-oled', part: 0, est: 1800000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14 Pro', ruleId: 'lcd-oled', part: 0, est: 3000000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14 Pro Max', ruleId: 'lcd-oled', part: 0, est: 3500000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15', ruleId: 'lcd-oled', part: 0, est: 2500000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15 Pro', ruleId: 'lcd-oled', part: 0, est: 3500000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15 Pro Max', ruleId: 'lcd-oled', part: 0, est: 4000000 },

    // --- Baterai (28 model) ---
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 7', ruleId: 'baterai', part: 0, est: 206000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 7+', ruleId: 'baterai', part: 0, est: 224000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 8', ruleId: 'baterai', part: 0, est: 204000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 8+', ruleId: 'baterai', part: 0, est: 220000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone X', ruleId: 'baterai', part: 0, est: 328000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone XR', ruleId: 'baterai', part: 0, est: 268000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone XS', ruleId: 'baterai', part: 0, est: 348000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone XS Max', ruleId: 'baterai', part: 0, est: 346000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 11', ruleId: 'baterai', part: 0, est: 330000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 11 Pro', ruleId: 'baterai', part: 0, est: 474000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 11 Pro Max', ruleId: 'baterai', part: 0, est: 454000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12', ruleId: 'baterai', part: 0, est: 442000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Mini', ruleId: 'baterai', part: 0, est: 430000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Pro', ruleId: 'baterai', part: 0, est: 442000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 12 Pro Max', ruleId: 'baterai', part: 0, est: 494000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13', ruleId: 'baterai', part: 0, est: 466000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Mini', ruleId: 'baterai', part: 0, est: 412000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Pro', ruleId: 'baterai', part: 0, est: 520000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 13 Pro Max', ruleId: 'baterai', part: 0, est: 476000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14', ruleId: 'baterai', part: 0, est: 432000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14 Pro', ruleId: 'baterai', part: 0, est: 432000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 14 Pro Max', ruleId: 'baterai', part: 0, est: 550000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15', ruleId: 'baterai', part: 0, est: 600000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15 Pro', ruleId: 'baterai', part: 0, est: 700000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 15 Pro Max', ruleId: 'baterai', part: 0, est: 750000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 16', ruleId: 'baterai', part: 0, est: 800000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 16 Pro', ruleId: 'baterai', part: 0, est: 950000 },
    { brandId: 'iphone', brandName: 'iPhone', series: 'iPhone 16 Pro Max', ruleId: 'baterai', part: 0, est: 1000000 }
  ];

  /* Tombol sinkronisasi manual di kartu "Harga tersimpan". Dipasang dari
     sini supaya halaman mana pun yang memuat kalkulator (index.html,
     service.html, ronce.html) ikut mendapatkannya. */
  function pasangTombolSync() {
    if (!w.CalcSync) return;
    var total = $('#kTotalTpl');
    var head = total && total.closest ? total.closest('.list-head') : null;
    if (!head || head.querySelector('.k-sync-wrap')) return;
    var wrap = document.createElement('span');
    wrap.className = 'k-sync-wrap';
    wrap.style.cssText = 'display:inline-flex;gap:6px;margin-left:8px;vertical-align:middle';
    function tombol(label, judul, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'icon-btn sm k-sync-btn';
      b.textContent = label;
      b.title = judul;
      b.setAttribute('aria-label', judul);
      b.addEventListener('click', fn);
      return b;
    }
    wrap.appendChild(tombol('\u2193', 'Tarik harga tersimpan dari server', function () {
      if (w.App && w.App.toast) w.App.toast('Mencari harga tersimpan di server\u2026', 2200);
      w.CalcSync.tarik(false);
    }));
    wrap.appendChild(tombol('\u2191', 'Kirim harga tersimpan ke server', function () {
      w.CalcSync.kirim();
      if (w.App && w.App.toast) w.App.toast('Harga tersimpan dikirim ke server', 2400, 'ok');
    }));
    head.appendChild(wrap);
  }

  function seedIfNeeded() {
    var t = S.state.templates || [];
    /* Hanya untuk pemasangan baru (daftar masih kosong). Kalau sudah ada
       harga tersimpan, seed TIDAK boleh ikut menambah atau menimpanya —
       dulu seed selalu dipaksa masuk untuk setiap brand yang belum ada
       isinya, sehingga daftar bisa berubah sendiri. */
    if (t.length) return;
    SEED_DATA.forEach(function (s) {
      // Paksa seed: tambah kalau brand ini belum punya data
      var exists = t.some(function (x) { return (x.payload || {}).brandId === s.brandId; });
      if (!exists) {
        var rule = ruleById(s.ruleId);
        t.push({
          /* `seed` = entri contoh bawaan. Ditandai supaya modul sinkronisasi
             bisa membuangnya kalau server sudah punya daftar harga nyata. */
          seed: true,
          id: 'seed-' + s.brandId,
          payload: {
            brandId: s.brandId, brandName: s.brandName, series: s.series,
            ruleId: s.ruleId, part: s.part, est: s.part * 2 + Math.round(s.part * 2 * rule.pct / 100)
          }
        });
      }
    });
    S.save();
  }

  /* Inisialisasi daftar harga iPhone ke template tersimpan.
     Memastikan seluruh 72 pricelist iPhone tersimpan otomatis ke
     Store.state.templates tanpa menimpa perubahan harga yang mungkin
     sudah dibuat pengguna. */
  function seedIPhoneTemplates() {
    var t = S.state.templates || (S.state.templates = []);
    var ditambahkan = false;
    var stamp = new Date().toISOString();
    IPHONE_PRICELIST.forEach(function (s) {
      var key = S.templateKey ? S.templateKey(s) : [s.brandId, s.series.toUpperCase(), s.ruleId].join('|');
      var exists = t.some(function (x) {
        var p = x && (x.payload || x);
        return p && (S.templateKey ? S.templateKey(p) === key : false);
      });
      if (!exists) {
        t.push({
          id: 'tpl_' + key,
          createdAt: stamp,
          payload: {
            brandId: s.brandId,
            brandName: s.brandName,
            series: s.series,
            ruleId: s.ruleId,
            part: s.part,
            est: s.est
          }
        });
        ditambahkan = true;
      }
    });
    if (ditambahkan) {
      S.save();
    }
    return ditambahkan;
  }

  /* Cek apakah sebuah seri adalah seri yang terkunci (tidak bisa dihapus) */
  function isLockedSeries(brandId, series) {
    var list = SERIES[brandId];
    return list && list.indexOf(series) !== -1;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    n = Math.round(Number(n) || 0);
    return n.toLocaleString('id-ID');
  }
  function ruleById(id) {
    for (var i = 0; i < RULES.length; i++) if (RULES[i].id === id) return RULES[i];
    return RULES[0];
  }
  function ruleLabelFor(p) {
    if (!p) return RULES[0].name;
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i].id === p.ruleId) return RULES[i].name;
    }
    if (p.ruleName) return String(p.ruleName);
    if (p.ruleId && String(p.ruleId).indexOf('manual-') === 0) {
      return String(p.ruleId).slice(7).replace(/-/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
    }
    return p.ruleId || RULES[0].name;
  }
  function brandById(id) {
    if (id === CUSTOM_BRAND) return { id: CUSTOM_BRAND, name: (el.kBrandNameInput && el.kBrandNameInput.value.trim()) || 'Lainnya' };
    if (id === 'apple') id = 'iphone';
    for (var i = 0; i < BRANDS.length; i++) if (BRANDS[i].id === id) return BRANDS[i];
    return BRANDS[0];
  }

  /* ---------------- Input ---------------- */
  /* Terima "150000", "150.000", "150,000", serta ekspresi aritmatika kalkulator ("120000+15000", "50000*2", "100000-10%"). */
  function parsePart(raw) {
    if (raw == null) return 0;
    if (typeof raw === 'number') return isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
    var s = String(raw).trim();
    if (!s) return 0;
    if (/[+\-*/×÷−%]/.test(s)) {
      if (w.smartCalc) return w.smartCalc(s);
      if (w.Store && w.Store.smartCalc) return w.Store.smartCalc(s);
    }
    var digits = s.replace(/[^\d]/g, '');
    if (!digits) return 0;
    return parseInt(digits, 10) || 0;
  }

  /* ---------------- Perhitungan ----------------
     Rumus inti: harga estimasi = (part x 2) + persen dari (part x 2) */
  function hitung(part, rule) {
    part = Math.max(0, Math.round(Number(part) || 0));
    var pct = rule ? Number(rule.pct) || 0 : 0;
    var dasar = part * 2;              // part x 2
    var tambahan = Math.round(dasar * pct / 100);
    var est = dasar + tambahan;
    return {
      part: part,
      dasar: dasar,
      pct: pct,
      tambahan: tambahan,
      jual: est,                       // kept: nilai estimasi
      est: est,
      laba: est - part
    };
  }

  /* ---------------- Brand & Seri ---------------- */
  function renderBrands() {
    var opts = '<option value="' + CUSTOM_BRAND + '"' +
      (brandId === CUSTOM_BRAND ? ' selected' : '') + '>Lainnya</option>';
    opts += BRANDS.map(function (b) {
      return '<option value="' + esc(b.id) + '"' + (b.id === brandId ? ' selected' : '') +
        '>' + esc(b.name) + '</option>';
    }).join('');
    el.kBrand.innerHTML = opts;

    /* Tempelkan id brand ke select dan ke kotak pembungkusnya supaya CSS
       bisa mewarnai sesuai brand (Samsung biru, Xiaomi orange, dst).
       Kotak Seri HP ikut warna brand yang sedang dipilih. */
    el.kBrand.setAttribute('data-brand', brandId);
    var tileBrand = el.kBrand.closest ? el.kBrand.closest('.q-brand') : null;
    if (tileBrand) tileBrand.setAttribute('data-brand', brandId);
    var tileSeries = el.kSeries && el.kSeries.closest ? el.kSeries.closest('.q-series') : null;
    if (tileSeries) tileSeries.setAttribute('data-brand', brandId);
    /* Tombol simpan juga diberi data-brand supaya latar kolom tengahnya
       ikut warna brand (menyatu dengan kotak Brand HP & Seri HP). */
    if (el.kSaveTpl) el.kSaveTpl.setAttribute('data-brand', brandId);
    updatePickLabels();
  }

  /* Seri HP untuk satu brand, satu sumber untuk semua modul.
     Isinya HANYA seri yang sudah disimpan di Kalkulator Service HP
     (Store.state.templates) — katalog bawaan SERIES sengaja TIDAK dipakai.
     Seri menentukan harga part, jadi kalau daftar seri dan daftar harga tidak
     berasal dari sumber yang sama, harga yang dipakai bisa berbeda dari harga
     di Kalkulator. Modul lain (Mas Cim) WAJIB pakai fungsi ini. */
  function seriTersimpan(brandId) {
    var out = [];
    (w.Store.state.templates || []).forEach(function (t) {
      var p = t && (t.payload || t);
      if (!p || p.brandId !== brandId || !p.series) return;
      if (out.indexOf(p.series) === -1) out.push(p.series);
    });
    return out;
  }

  function renderSeries() {
    var saved = {};
    (w.Store.state.templates || []).forEach(function (t) {
      var p = (t && (t.payload || t));
      if (p && p.brandId === brandId && p.series) saved[p.series] = true;
    });
    var list = Object.keys(saved);
    if (seriesId && seriesId !== CUSTOM_SERIES && list.indexOf(seriesId) === -1) {
      list.push(seriesId);
    }
    /* "Lainnya…" ditaruh PALING ATAS supaya tidak tenggelam di bawah daftar
       harga yang makin panjang. Kalau belum ada pilihan, yang terpilih
       tetap seri tersimpan pertama (bukan "Lainnya…"). */
    var terpilih = (seriesId && seriesId !== CUSTOM_SERIES) ? seriesId : (list[0] || '');
    var opts = '<option value="' + CUSTOM_SERIES + '"' +
      (seriesId === CUSTOM_SERIES ? ' selected' : '') + '>Lainnya…</option>';
    opts += list.map(function (s) {
      return '<option value="' + esc(s) + '"' +
        ((s === seriesId || (!seriesId && s === terpilih)) ? ' selected' : '') +
        '>' + esc(s) + '</option>';
    }).join('');

    /* Jangan replace innerHTML kalau seriesId sudah CUSTOM_SERIES —
       browser mobile bisa "reset" select yang cuma punya 1 opsi. */
    if (seriesId !== CUSTOM_SERIES) {
      el.kSeries.innerHTML = opts;
    }

    /* Selaraskan state dengan yang BENAR-BENAR tampil di dropdown.
       Kalau seriesId kosong, browser otomatis memilih opsi pertama sehingga
       dropdown terlihat sudah terisi padahal state masih kosong — akibatnya
       tombol simpan menolak dengan "Pilih seri HP dulu" walaupun seri sudah
       kelihatan terpilih. Kalau dropdown cuma berisi "Lainnya…", anggap
       seri manual supaya kolom isiannya langsung muncul. */
    if (!seriesId && el.kSeries && el.kSeries.value) {
      seriesId = el.kSeries.value;
    }

    /* Saat brand custom: tampilkan 2 input sejajar (kiri brand, kanan seri).
       Saat seri "Lainnya…": tampilkan kolom input seri manual. */
    var isCustomBrand = brandId === CUSTOM_BRAND;
    var isCustomSeries = seriesId === CUSTOM_SERIES;

    // Brand custom: show dual input (brand + seri)
    el.kBrandName.classList.toggle('hidden', !isCustomBrand);
    el.kBrandName.classList.toggle('k-custom-brand', isCustomBrand);
    el.kBrandName.setAttribute('aria-hidden', isCustomBrand ? 'false' : 'true');
    el.kBrandName.style.display = isCustomBrand ? '' : 'none';

    // Seri "Lainnya…": show manual input (only if brand is NOT custom)
    var showSeriesInput = isCustomSeries && !isCustomBrand;
    el.kName.classList.toggle('hidden', !showSeriesInput);
    el.kName.classList.toggle('k-custom-series', showSeriesInput);
    el.kName.setAttribute('aria-hidden', showSeriesInput ? 'false' : 'true');
    el.kName.style.display = showSeriesInput ? '' : 'none';

    /* Mode edit selalu menang: kotak Seri HP tetap jadi kolom isian. */
    updatePickLabels();
    syncEditMode();
  }
  function readSeries() {
    /* Mode edit: nama seri dibaca langsung dari kolom isian di kotak Seri HP. */
    if (editingKey && el.kSeriesEdit && el.kSeriesEdit.value.trim()) {
      return el.kSeriesEdit.value.trim();
    }
    if (brandId === CUSTOM_BRAND) {
      return el.kSeriesNameInput.value.trim();
    }
    if (seriesId === CUSTOM_SERIES) {
      return el.kName.value.trim();
    }
    if (seriesId) return seriesId;
    /* Jaring pengaman: kalau state kosong, pakai nilai yang benar-benar
       tampil di dropdown supaya simpan tidak gagal padahal seri sudah
       terlihat terpilih di layar. */
    var shown = el.kSeries ? el.kSeries.value : '';
    if (shown && shown !== CUSTOM_SERIES) return shown;
    return el.kName.value.trim();
  }

  /* ---------------- Render ---------------- */
  function renderRules() {
    el.kRules.innerHTML = RULES.map(function (r) {
      var ct = r.pct === 0 ? 'part &times; 2' : ('part &times; 2 + ' + r.pct + '%');
      return '<button type="button" class="k-rule' + (r.id === ruleId ? ' on' : '') +
        '" data-rule="' + esc(r.id) + '">' +
        '<span class="k-rule-ic">' + r.icon + '</span>' +
        '<span class="k-rule-nm">' + esc(r.name) + '</span>' +
        '<span class="k-rule-ct">' + ct + '</span>' +
        '</button>';
    }).join('');
  }

  function renderOut() {
    var part = parsePart(el.kPart.value);
    var rule = ruleById(ruleId);
    var h = hitung(part, rule);

    var estVal = h.est;
    if (part === 0 && editingKey) {
      var t = (S.state.templates || []).filter(function (x) {
        return S.templateKey(x.payload || {}) === editingKey;
      })[0];
      if (t && (t.payload || {}).est > 0) estVal = t.payload.est;
    }

    el.kEst.textContent = money(estVal);
    el.kFormulaOut.textContent = part > 0
      ? (h.pct === 0
          ? '(' + money(part) + ' × 2) = ' + money(estVal)
          : '(' + money(part) + ' × 2) + ' + h.pct + '% = ' + money(estVal))
      : (estVal > 0 ? 'Estimasi tersimpan: ' + money(estVal) + ' (isi harga part saat dibeli)' : 'Isi harga part, lalu pilih perhitungan estimasi biaya.');
  }

  /* ---------------- Ringkasan ---------------- */
  function summary() {
    var rule = ruleById(ruleId);
    var h = hitung(parsePart(el.kPart.value), rule);
    var brand = brandById(brandId).name;
    var seri = readSeries();
    var lines = [];
    if (seri) {
      var judul = (seri && brand && seri.toLowerCase().indexOf(brand.toLowerCase()) === 0)
        ? seri : (brand + ' ' + seri);
      lines.push('*' + judul + '*'); lines.push('');
    }
    lines.push('Perhitungan: ' + rule.name);
    lines.push('Harga part: ' + money(h.part));
    lines.push('Harga estimasi: ' + money(h.est));
    lines.push(h.pct === 0 ? 'Rumus: part × 2' : ('Rumus: (part × 2) + ' + h.pct + '%'));
    lines.push('');
    lines.push('_Kalkulator Service HP — Project Nava_');
    return lines.join('\n');
  }

  /* ---------------- Harga tersimpan ----------------
     Disimpan dari kombinasi brand HP, seri HP, dan estimasi biaya. */
  function labelTpl(p) {
    var ruleTxt = ruleLabelFor(p);
    var brand = p.brandName || brandById(p.brandId).name;
    var seri = p.series || '-';
    var prefix = '';
    if (seri && brand && seri.toLowerCase().indexOf(brand.toLowerCase()) === 0) {
      prefix = seri;
    } else {
      prefix = (brand ? brand + ' ' : '') + seri;
    }
    return prefix + ' · ' + ruleTxt + ' · ' + money(p.est);
  }

  /* ---------------- Konfirmasi & mode edit ----------------
     renderEditNote: penanda "sedang mengedit" yang muncul setelah tombol ↺
     dipakai, supaya jelas entri lama akan DIGANTI (bukan ditambah) saat
     disimpan — inilah cara memperbarui nama seri lama / menambah persamaan
     namanya kalau ada temuan baru.
     flashSaved: tombol simpan berubah hijau + centang sekejap. */
  /* Mode edit: kotak Seri HP berubah jadi kolom isian yang bisa langsung
     diketik (tanpa lewat "Lainnya…"), jadi nama seri lama gampang diperbarui
     atau ditambah persamaan namanya. */
  function syncEditMode() {
    var on = !!editingKey;
    if (el.kSeriesEdit) {
      el.kSeriesEdit.classList.toggle('hidden', !on);
      el.kSeriesEdit.style.display = on ? '' : 'none';
      el.kSeriesEdit.setAttribute('aria-hidden', on ? 'false' : 'true');
    }
    /* Tombol pemilih seri disembunyikan saat mode edit (diganti kolom isian). */
    if (el.kSeriesPick) {
      el.kSeriesPick.classList.toggle('hidden', on);
      el.kSeriesPick.style.display = on ? 'none' : '';
    }
    /* Kolom seri manual di bawah kotak tidak dipakai saat mode edit. */
    if (on) setNameInput(false);
  }

  function renderEditNote() {
    if (!el.kEditNote) { syncEditMode(); return; }
    var on = !!editingKey;
    if (on) {
      var t = (S.state.templates || []).filter(function (x) {
        return S.templateKey(x.payload || {}) === editingKey;
      })[0];
      if (el.kEditName) el.kEditName.textContent = t ? labelTpl(t.payload || {}) : editingKey;
    }
    el.kEditNote.classList.toggle('hidden', !on);
    el.kEditNote.style.display = on ? '' : 'none';
    el.kEditNote.setAttribute('aria-hidden', on ? 'false' : 'true');
    syncEditMode();
  }

  function flashSaved() {
    if (!el.kSaveTpl) return;
    el.kSaveTpl.classList.add('ok');
    clearTimeout(flashSaved._t);
    flashSaved._t = setTimeout(function () { el.kSaveTpl.classList.remove('ok'); }, 1700);
  }

  /* ---------------- Pencarian seri (pencarian lokal) ----------------
     Kolom "Lainnya…" pada Seri HP berlaku seperti mesin pencari: begitu
     diketik, harga tersimpan yang cocok muncul sebagai daftar saran.
     Memilih saran = memuat entri itu ke form dalam mode edit, jadi seri
     yang sama tidak dibuat dua kali dan persamaan nama seri gampang
     ditambahkan. */
  var SUGGEST_MAX = 6;

  function setNameInput(on) {
    if (el.kName) {
      el.kName.classList.toggle('hidden', !on);
      el.kName.classList.toggle('k-custom-series', on);
      el.kName.setAttribute('aria-hidden', on ? 'false' : 'true');
      el.kName.style.display = on ? '' : 'none';
    }
    if (!on) hideSuggest();
  }

  function seriesSuggestions(q) {
    q = String(q == null ? '' : q).trim().toLowerCase();
    if (!q) return [];
    var mine = [], other = [];
    (S.state.templates || []).forEach(function (x) {
      var p = x.payload || {};
      if (!p.series) return;
      var hay = (p.series + ' ' + (p.brandName || '')).toLowerCase();
      if (hay.indexOf(q) === -1) return;
      var it = {
        brandId: p.brandId, brandName: p.brandName || brandById(p.brandId).name,
        series: p.series, ruleId: p.ruleId, ruleName: p.ruleName || '', part: p.part, est: p.est
      };
      /* Seri dari brand yang sedang dipilih didahulukan. */
      if (p.brandId === brandId) mine.push(it); else other.push(it);
    });
    return mine.concat(other).slice(0, SUGGEST_MAX);
  }

  function hideSuggest() {
    if (!el.kSuggest) return;
    el.kSuggest.classList.add('hidden');
    el.kSuggest.style.display = 'none';
    el.kSuggest.setAttribute('aria-hidden', 'true');
  }

  function renderSuggest(src) {
    if (!el.kSuggest || !src) return;
    var list = seriesSuggestions(src.value);
    if (!list.length) { hideSuggest(); return; }
    var card = el.kSuggest.parentElement;
    var cr = card.getBoundingClientRect(), ir = src.getBoundingClientRect();
    el.kSuggest.style.top = Math.round(ir.bottom - cr.top + 4) + 'px';
    el.kSuggest.innerHTML =
      '<div class="k-suggest-head">' + list.length + ' harga tersimpan cocok \u2014 ketuk untuk memuat</div>' +
      list.map(function (it, i) {
        return '<button type="button" class="k-suggest-item" data-suggest="' + i + '" role="option">' +
          '<span class="k-suggest-name">' + esc(it.series) + '</span>' +
          '<span class="k-suggest-meta">' + esc(it.brandName) + ' &middot; ' + esc(ruleLabelFor(it)) + ' &middot; ' + money(it.est) + '</span>' +
          '</button>';
      }).join('');
    el.kSuggest._list = list;
    el.kSuggest.classList.remove('hidden');
    el.kSuggest.style.display = '';
    el.kSuggest.setAttribute('aria-hidden', 'false');
  }

  function pickSuggest(i) {
    var list = (el.kSuggest && el.kSuggest._list) || [];
    var it = list[i];
    if (!it) return;
    hideSuggest();
    applyTpl(it);
    editingKey = S.templateKey ? S.templateKey(it) : null;
    if (el.kSeriesEdit) el.kSeriesEdit.value = it.series || '';
    renderEditNote();
    TG.haptic('success');
    w.App.toast('Ditemukan: ' + it.brandName + ' ' + it.series + ' \u2014 harga lama dimuat', 3000, 'ok');
  }

  /* ---------------- Pemilih brand/seri (dropdown buatan sendiri) ----------------
     Dropdown bawaan browser tidak bisa diatur warnanya di Android WebView —
     muncul sebagai daftar putih dengan teks yang tak terbaca (bug "dropdown
     putih"). Karena itu brand & seri dipilih lewat daftar buatan aplikasi;
     elemen <select> aslinya tetap dipertahankan (disembunyikan) sebagai
     penyimpan state supaya seluruh logika lama tidak perlu diubah. */
  var pickWhich = null;

  function updatePickLabels() {
    if (el.kBrandVal && el.kBrand) {
      var b = brandById(el.kBrand.value);
      el.kBrandVal.textContent = (b && b.name) ? b.name : 'Pilih brand';
    }
    if (el.kSeriesVal && el.kSeries) {
      var v = el.kSeries.value;
      if (v === CUSTOM_SERIES) el.kSeriesVal.textContent = 'Lainnya\u2026';
      else if (!v) el.kSeriesVal.textContent = '\u2014';
      else el.kSeriesVal.textContent = v;
    }
  }

  function hidePick() {
    pickWhich = null;
    if (el.kBrandPick) el.kBrandPick.setAttribute('aria-expanded', 'false');
    if (el.kSeriesPick) el.kSeriesPick.setAttribute('aria-expanded', 'false');
    if (!el.kPickList) return;
    el.kPickList.classList.add('hidden');
    el.kPickList.style.display = 'none';
    el.kPickList.setAttribute('aria-hidden', 'true');
  }

  function openPick(which) {
    if (!el.kPickList) return;
    var src = which === 'brand' ? el.kBrand : el.kSeries;
    var btn = which === 'brand' ? el.kBrandPick : el.kSeriesPick;
    if (!src || !btn) return;
    var html = '<div class="k-suggest-head">' + (which === 'brand' ? 'Pilih brand HP' : 'Pilih seri HP') + '</div>';
    html += Array.prototype.map.call(src.options, function (o, i) {
      var val = o.value;
      var isCustom = (val === CUSTOM_SERIES || val === CUSTOM_BRAND);
      var on = val === src.value;
      var meta = '';
      if (which === 'brand' && !isCustom) {
        var n = (S.state.templates || []).filter(function (x) { return (x.payload || {}).brandId === val; }).length;
        meta = '<span class="k-suggest-meta">' + n + ' harga tersimpan</span>';
      } else if (which === 'series' && !isCustom) {
        var t = (S.state.templates || []).filter(function (x) {
          var p = x.payload || {};
          return p.brandId === brandId && p.series === val;
        })[0];
        if (t) meta = '<span class="k-suggest-meta">' + esc(ruleLabelFor(t.payload || {})) + ' &middot; ' + money((t.payload || {}).est) + '</span>';
      }
      var cls = 'k-suggest-item k-pick-item' + (which === 'brand' && !isCustom ? ' k-pick-brand' : '') + (on ? ' on' : '');
      var attr = (which === 'brand' && !isCustom) ? ' data-tplbrand="' + esc(val) + '"' : '';
      return '<button type="button" class="' + cls + '" data-pick="' + i + '"' + attr + ' role="option">' +
        '<span class="k-suggest-name">' + esc(o.textContent) + '</span>' + meta + '</button>';
    }).join('');
    el.kPickList.innerHTML = html;
    var card = el.kPickList.parentElement;
    var cr = card.getBoundingClientRect(), br = btn.getBoundingClientRect();
    el.kPickList.style.top = Math.round(br.bottom - cr.top + 4) + 'px';
    el.kPickList.classList.remove('hidden');
    el.kPickList.style.display = '';
    el.kPickList.setAttribute('aria-hidden', 'false');
    btn.setAttribute('aria-expanded', 'true');
    pickWhich = which;
    TG.haptic('select');
  }

  function choosePick(i) {
    var which = pickWhich;
    var src = which === 'brand' ? el.kBrand : el.kSeries;
    if (!src || !src.options[i]) { hidePick(); return; }
    var val = src.options[i].value;
    hidePick();
    if (src.value !== val) {
      src.value = val;
      /* Pakai handler 'change' yang sudah ada supaya semua logika lama
         (warna brand, daftar seri, mode edit) tetap berjalan. */
      src.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      updatePickLabels();
    }
  }

  function renderTpl() {
    var t = S.state.templates || [];
    /* Total entri tersimpan ditampilkan di sebelah judul. */
    if (el.kTotalTpl) el.kTotalTpl.textContent = t.length;
    // Brand filter — grid 2 kolom: Samsung-Xiaomi / Oppo-Vivo / Realme-Infinix / iPhone-Tecno
    var brandPairs = [
      ['samsung', 'xiaomi'],
      ['oppo', 'vivo'],
      ['realme', 'infinix'],
      ['iphone', 'tecno']
    ];
    var brandBtns = brandPairs.map(function (pair) {
      var btns = pair.map(function (bid) {
        var b = brandById(bid);
        var count = t.filter(function (x) { return (x.payload || {}).brandId === bid; }).length;
        var aktif = bid === filterBrand;
        var caret = aktif ? (tplHidden ? '▸' : '▾') : '';
        return '<button class="tpl-brand-btn' + (aktif ? ' on' : '') + '" data-tplbrand="' + esc(bid) + '">' +
          esc(b.name) + (count ? ' <span class="tpl-count">' + count + '</span>' : '') +
          (caret ? ' <span class="tpl-caret">' + caret + '</span>' : '') + '</button>';
      }).join('');
      return '<div class="tpl-brand-pair">' + btns + '</div>';
    }).join('');

    var html = '<div class="tpl-brand-row">' + brandBtns + '</div>';

    var list = filterBrand
      ? t.filter(function (x) { return (x.payload || {}).brandId === filterBrand; })
      : t;
      if (tplHidden) {
        /* Klik brand aktif 2x → daftar disembunyikan, brand tetap terpilih. */
        html += '<p class="hint xs">Ketuk brand untuk melihat harga tersimpan.</p>';
      } else if (!list.length) {
        html += '<p class="hint xs">Belum ada harga tersimpan untuk brand ini.</p>';
      } else {
        html += list.map(function (x) {
          var p = x.payload || {};
          var locked = isLockedSeries(p.brandId, p.series);
          var delBtn = locked
            ? '<button class="icon-btn sm" disabled title="Seri terkunci">🔒</button>'
            : '<button class="icon-btn sm" data-tpldel="' + esc(x.id) + '">🗑</button>';
          var isFresh = justSavedKey && S.templateKey && S.templateKey(p) === justSavedKey;
          var partTag = (p.part > 0)
            ? '<span class="tag">part ' + money(p.part) + '</span>'
            : '<span class="tag">part -</span>';
          return '<div class="item' + (isFresh ? ' just-saved' : '') + '" data-tpl="' + esc(x.id) + '">' +
            '<div class="item-body"><div class="item-title">' + esc(labelTpl(p)) + '</div>' +
            '<div class="item-sub">' + partTag +
            '<span>estimasi ' + money(p.est) + '</span></div></div>' +
            '<div class="item-actions"><button class="icon-btn sm" data-tpluse="' + esc(x.id) + '">↺</button>' +
            delBtn + '</div></div>';
        }).join('');
      }

    el.tpl.innerHTML = html;
  }

  function saveTpl() {
    var part = parsePart(el.kPart.value);
    var rule = ruleById(ruleId);
    var seri = readSeries();
    if (!seri) { w.App.toast('Pilih seri HP dulu'); return; }
    var brandName = brandById(brandId).name;
    if (brandId === CUSTOM_BRAND && !brandName) { w.App.toast('Isi brand manual dulu'); return; }

    var h = hitung(part, rule);
    var est = h.est;
    if (est <= 0 && editingKey) {
      var tLama = (S.state.templates || []).filter(function (x) {
        return S.templateKey(x.payload || {}) === editingKey;
      })[0];
      if (tLama && (tLama.payload || {}).est > 0) est = tLama.payload.est;
    }
    if (part <= 0 && est <= 0) { w.App.toast('Isi harga part dulu'); return; }

    var payload = {
      brandId: brandId, brandName: String(brandName || '').toUpperCase(),
      series: String(seri || '').toUpperCase(), ruleId: rule.id, part: part,
      est: est
    };
    var newKey = S.templateKey ? S.templateKey(payload) : '';
    var hasil = S.upsertTemplate(payload);
    if (!hasil.ok) {
      w.App.toast('Gagal menyimpan: ' + hasil.reason);
      return;
    }
    /* Sedang mengedit entri lama lalu identitasnya berubah (mis. nama seri
       diperbarui / ditambah persamaan nama): entri lamanya dihapus supaya
       tidak jadi dua entri kembar. */
    if (editingKey && newKey && editingKey !== newKey) {
      S.state.templates = (S.state.templates || []).filter(function (x) {
        return S.templateKey(x.payload || {}) !== editingKey;
      });
      S.save();
      hasil.replaced = true;
    }
    editingKey = null;
    renderEditNote();
    /* Tampilkan brand yang barusan disimpan supaya baris yang berkilat
       hijau langsung terlihat (kalau tidak, daftarnya masih tersaring
       brand lain dan pengguna mengira tidak ada yang berubah). */
    filterBrand = payload.brandId;
    tplHidden = false;
    justSavedKey = newKey;
    clearTimeout(_justSavedT);
    _justSavedT = setTimeout(function () { justSavedKey = null; }, 2600);
    renderTpl();
    renderSeries();
    TG.haptic('success');
    flashSaved();
    /* Sinkronkan ke cloud supaya tautan/perangkat lain ikut terbarui. */
    if (w.CalcSync) w.CalcSync.tandaiBerubah();
    w.App.toast(hasil.replaced
      ? '\u2713 Tersimpan — entri lama diperbarui'
      : '\u2713 Tersimpan (' + hasil.total + ' entri)', 2800, 'ok');
  }

  function applyTpl(p) {
    el.kPart.value = (p.part > 0) ? p.part : '';
    brandId = p.brandId || 'samsung';
    if (brandId === 'apple') brandId = 'iphone';
    seriesId = p.series || '';
    ruleId = p.ruleId || 'lcd-biasa';
    if (brandId === CUSTOM_BRAND) {
      el.kBrandNameInput.value = p.brandName || '';
      el.kSeriesNameInput.value = p.series || '';
    } else if (seriesId && (SERIES[brandId] || []).indexOf(seriesId) === -1) {
      el.kName.value = p.series || '';
      seriesId = CUSTOM_SERIES;
    }
    renderBrands();
    renderSeries();
    renderRules();
    renderOut();
  }

  /* ---------------- Init ---------------- */
  var _inited = false;
  function init() {
    if (_inited) return;
    _inited = true;

    el.kPart = $('#kPart');
    el.kName = $('#kName');
    el.kBrand = $('#kBrand');
    el.kSeries = $('#kSeries');
    el.kBrandName = $('#kBrandName');
    el.kBrandNameInput = $('#kBrandNameInput');
    el.kSeriesNameInput = $('#kSeriesNameInput');
    el.kRules = $('#kRules');
    el.kEst = $('#kEst');
    el.kFormulaOut = $('#kFormulaOut');
    el.tpl = $('#tplList');
    el.kSaveTpl = $('#kSaveTpl');
    el.kEditNote = $('#kEditNote');
    el.kEditName = $('#kEditName');
    el.kSeriesEdit = $('#kSeriesEdit');
    el.kSuggest = $('#kSeriesSuggest');
    el.kTotalTpl = $('#kTotalTpl');
    el.kPickList = $('#kPickList');
    el.kBrandPick = $('#kBrandPick');
    el.kBrandVal = $('#kBrandVal');
    el.kSeriesPick = $('#kSeriesPick');
    el.kSeriesVal = $('#kSeriesVal');

    renderBrands();
    renderSeries();
    renderRules();
    renderOut();
    renderTpl();
    renderEditNote();

    /* Sinkronisasi harga tersimpan antar tautan/perangkat (real-time). */
    if (w.CalcSync) w.CalcSync.mulai();
    pasangTombolSync();

    /* Entri contoh dipasang SETELAH sinkronisasi pertama dan hanya kalau
       daftar masih kosong. Dulu seed dipasang lebih dulu, sehingga
       perangkat baru ikut mengirim entri contoh ke server dan daftar harga
       tumbuh sendiri (73 -> 79). */
    if (w.CalcSync && typeof w.CalcSync.tarik === 'function') {
      w.CalcSync.tarik(true).then(function () {
        var sebelum = (S.state.templates || []).length;
        seedIfNeeded();
        seedIPhoneTemplates();
        if ((S.state.templates || []).length !== sebelum) {
          renderSeries(); renderTpl();
          if (w.CalcSync) w.CalcSync.tandaiBerubah();
        }
      });
    } else {
      seedIfNeeded();
      seedIPhoneTemplates();
    }

    if ($('#kEditCancel')) {
      $('#kEditCancel').addEventListener('click', function () {
        editingKey = null;
        renderEditNote();
        w.App.toast('Mode edit dibatalkan — simpan akan jadi entri baru');
      });
    }

    el.kPart.addEventListener('input', renderOut);
    el.kPart.addEventListener('blur', function () {
      if (/[+\-*/×÷−%]/.test(this.value)) {
        var computed = parsePart(this.value);
        if (computed > 0) this.value = computed;
        renderOut();
      }
    });
    el.kName.addEventListener('input', function () { if (seriesId === CUSTOM_SERIES) renderOut(); });

    /* Pencarian lokal: kolom seri manual ("Lainnya…") dan kolom edit seri
       di kotak Seri HP sama-sama menampilkan saran dari harga tersimpan. */
    [el.kName, el.kSeriesEdit].forEach(function (inp) {
      if (!inp) return;
      inp.addEventListener('input', function () { renderSuggest(inp); });
      inp.addEventListener('focus', function () { if (inp.value) renderSuggest(inp); });
      inp.addEventListener('blur', function () { setTimeout(hideSuggest, 240); });
    });
    if (el.kSuggest) {
      /* mousedown dicegah supaya kolom isian tidak blur sebelum ketukan
         saran diproses. */
      el.kSuggest.addEventListener('mousedown', function (e) {
        if (e.target.closest && e.target.closest('[data-suggest]')) e.preventDefault();
      });
      el.kSuggest.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('[data-suggest]');
        if (b) pickSuggest(parseInt(b.dataset.suggest, 10) || 0);
      });
    }

    /* Pemilih brand/seri buatan sendiri (pengganti dropdown bawaan browser) */
    if (el.kBrandPick) {
      el.kBrandPick.addEventListener('click', function (e) {
        e.stopPropagation();
        if (pickWhich === 'brand') hidePick(); else openPick('brand');
      });
    }
    if (el.kSeriesPick) {
      el.kSeriesPick.addEventListener('click', function (e) {
        e.stopPropagation();
        if (pickWhich === 'series') hidePick(); else openPick('series');
      });
    }
    if (el.kPickList) {
      el.kPickList.addEventListener('mousedown', function (e) {
        if (e.target.closest && e.target.closest('[data-pick]')) e.preventDefault();
      });
      el.kPickList.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('[data-pick]');
        if (b) choosePick(parseInt(b.dataset.pick, 10) || 0);
      });
    }
    /* Ketuk di luar daftar = tutup */
    document.addEventListener('click', function (e) {
      if (!el.kPickList || el.kPickList.classList.contains('hidden')) return;
      if (e.target.closest && (e.target.closest('#kPickList') || e.target.closest('#kBrandPick') || e.target.closest('#kSeriesPick'))) return;
      hidePick();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hidePick(); });

    el.kBrand.addEventListener('change', function () {
      brandId = el.kBrand.value;
      seriesId = '';
      el.kName.value = '';
      /* Ganti brand = bukan lagi mengedit entri lama (entri akan dibuat
         untuk brand baru), jadi mode edit dimatikan supaya entri lama
         tidak terhapus tanpa disadari. */
      editingKey = null;
      renderEditNote();
      if (brandId === CUSTOM_BRAND) {
        el.kBrandNameInput.value = '';
        el.kSeriesNameInput.value = '';
      }
      renderBrands();          // perbarui warna brand di kotak Brand HP
      renderSeries();
      renderOut();
      TG.haptic('select');
    });

    function onSeriesChange() {
      var next = el.kSeries.value;
      var wasCustom = seriesId === CUSTOM_SERIES;
      seriesId = next;

      // Saat "Lainnya…" dipilih — langsung tampilkan input di bawah
      if (seriesId === CUSTOM_SERIES && brandId !== CUSTOM_BRAND) {
        /* Hanya kosongkan kolom manual kalau barusan BERPINDAH ke
           "Lainnya…". Kalau memang sudah di "Lainnya…", ketikan yang
           sudah ada jangan dihapus — dulu ini bikin seri hilang dan
           tombol simpan menolak ("Pilih seri HP dulu"). */
        if (!wasCustom) el.kName.value = '';
        setNameInput(true);
        renderSuggest(el.kName);
        updatePickLabels();
        renderOut();
        TG.haptic('select');
        return;
      }

      // Seri lain dipilih — sembunyikan input
      setNameInput(false);
      renderSeries();
      renderOut();
      TG.haptic('select');
    }
    el.kSeries.addEventListener('change', onSeriesChange);
    el.kSeries.addEventListener('input', onSeriesChange);

    el.kBrandNameInput.addEventListener('input', function () {
      if (brandId === CUSTOM_BRAND) renderOut();
    });
    el.kSeriesNameInput.addEventListener('input', function () {
      if (brandId === CUSTOM_BRAND) renderOut();
    });

    el.kRules.addEventListener('click', function (e) {
      var b = e.target.closest('[data-rule]');
      if (!b) return;
      ruleId = b.dataset.rule;
      renderRules();
      renderOut();
      TG.haptic('select');
    });

    $('#kSaveTpl').addEventListener('click', saveTpl);

    el.tpl.addEventListener('click', function (e) {
      var brandBtn = e.target.closest('[data-tplbrand]');
      var use = e.target.closest('[data-tpluse]');
      var del = e.target.closest('[data-tpldel]');
      if (brandBtn) {
        var bid = brandBtn.dataset.tplbrand;
        /* Klik brand → tampilkan daftar harga tersimpan brand itu.
           Klik brand yang SAMA sekali lagi → sembunyikan daftar (brand tetap
           terpilih, jadi tidak balik menampilkan semua brand). */
        if (filterBrand === bid) {
          tplHidden = !tplHidden;
        } else {
          filterBrand = bid;
          tplHidden = false;
        }
        renderTpl();
        TG.haptic('select');
        return;
      }
      if (use) {
        var x = (S.state.templates || []).filter(function (t) { return t.id === use.dataset.tpluse; })[0];
        if (x) {
          applyTpl(x.payload || {});
          /* Masuk MODE EDIT: entri ini akan diganti (bukan ditambah) saat
             disimpan, jadi nama seri lama bisa diperbarui / ditambah
             persamaan namanya tanpa membuat entri kembar. Nama seri langsung
             bisa diketik di kotak Seri HP. */
          editingKey = S.templateKey ? S.templateKey(x.payload || {}) : null;
          if (el.kSeriesEdit) el.kSeriesEdit.value = (x.payload || {}).series || '';
          renderEditNote();
          w.scrollTo({ top: 0, behavior: 'smooth' });
          TG.haptic('success');
          w.App.toast('Mode edit: nama seri bisa langsung diketik di kotak Seri HP', 3000);
        }
      } else if (del) {
        var delKey = '';
        var d = (S.state.templates || []).filter(function (t) { return t.id === del.dataset.tpldel; })[0];
        if (d && S.templateKey) delKey = S.templateKey(d.payload || {});
        S.state.templates = (S.state.templates || []).filter(function (t) { return t.id !== del.dataset.tpldel; });
        if (delKey && delKey === editingKey) { editingKey = null; renderEditNote(); }
        S.save(); renderTpl(); TG.haptic('success');
        if (w.CalcSync) w.CalcSync.tandaiBerubah();
      }
    });
  }

  w.CalcUI = {
    init: init,
    render: renderOut,
    /* Dipakai modul sinkronisasi untuk menggambar ulang daftar + dropdown
       setelah data dari perangkat lain masuk. */
    renderList: function () { renderSeries(); renderTpl(); },
    renderTpl: function () { renderSeries(); renderTpl(); },
    RULES: RULES,
    BRANDS: BRANDS,
    SERIES: SERIES,
    ALIASES: ALIASES,
    CUSTOM_BRAND: CUSTOM_BRAND,
    /* Satu sumber daftar seri untuk modul lain (Mas Cim). Hanya seri yang
       punya harga tersimpan di Kalkulator — tanpa katalog bawaan. */
    seriTersimpan: seriTersimpan,
    hitung: hitung,
    parsePart: parsePart,
    applyTpl: applyTpl
  };
})(window);
