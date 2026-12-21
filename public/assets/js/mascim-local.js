/*
 * Mas Cim — mesin data LOKAL (local-first).
 *
 * Kenapa file ini ada:
 *   Modul Mas Cim menyimpan datanya di server bot. Server itu hanya bisa
 *   dijangkau lewat tunnel HTTPS, dan tunnel gratis (Cloudflare Quick) di
 *   lingkungan ini mati dalam hitungan detik. Akibatnya modul tidak bisa
 *   dibuka dan tidak ada tombol yang bisa dipakai.
 *
 * Apa yang dilakukan file ini:
 *   Meniru seluruh aturan bisnis Mas Cim (nomor nota, hitungan jasa, sisa
 *   pelunasan, sparepart, cashflow, Dana Bank) DI DALAM Mini App, memakai
 *   localStorage sebagai sumber kebenaran. Jadi semua tombol tetap berfungsi
 *   walau server tidak terjangkau sama sekali. Server hanya jadi bonus
 *   (sinkron) ketika kebetulan hidup.
 *
 * Aturan bisnis di sini SALINAN dari bot/src/mascim-db.js supaya hasilnya
 * sama: semua angka turunan dihitung dari detail, tidak pernah disimpan
 * terpisah, jadi mustahil tidak sinkron.
 */
(function (w) {
  'use strict';

  var KEY = 'nava.mascim.local.v1';

  /*
     Status servis — HANYA 6, sesuai permintaan:
       1. Done            — selesai, barang belum diambil
       2. Done Diambil    — selesai, barang sudah diambil
       3. Progress        — sedang dikerjakan (status awal setiap nota masuk)
       4. Cancel          — dibatalkan, barang belum diambil
       5. Cancel Diambil  — dibatalkan, barang sudah diambil pelanggan
       6. Nggandul        — gabungan Cancel/Progress/Done: data nota berubah
                             sehingga status sebenarnya belum pasti dan WAJIB
                             dikonfirmasi ulang oleh pemilik.
  */
  // "Return" dipakai ketika unit sudah diambil pelanggan lalu kembali ke
  // meja karena trouble dalam masa garansi. Status ini masih aktif: unit
  // sedang dikerjakan ulang, jadi bukan status final.
  var SERVICE_STATUSES = ['Progress', 'Done', 'Done Diambil', 'Cancel', 'Cancel Diambil', 'Nggandul', 'Return', 'Return Diambil'];

  // Status saat nota pertama kali masuk — selalu Progress, tidak ada pilihan lain.
  var INITIAL_STATUS = 'Progress';

  // Status yang berarti "masih dikerjakan".
  var ACTIVE_STATUS = 'Progress';
  // Status final (sudah keluar dari meja kerja).
  var DONE_STATUSES = ['Done', 'Done Diambil'];
  var CANCEL_STATUSES = ['Cancel', 'Cancel Diambil'];
  var CLOSED_STATUSES = DONE_STATUSES.concat(CANCEL_STATUSES).concat(['Return Diambil']);
  // Return TIDAK ikut CLOSED: unitnya masih di meja kerja.
  var RETURN_STATUS = 'Return';
  function isReturnStatus(s) { return s === RETURN_STATUS || s === 'Return Diambil'; }
  var NGGANDUL = 'Nggandul';
  // Status yang dihitung sebagai "nggantung": masih ada di meja, belum
  // keluar sebagai unit final. Hanya SATU predikat ini yang dipakai, baik
  // untuk angka di Beranda maupun untuk isi daftarnya.
  // Sebelumnya angka memakai Progress+Done+Cancel sementara daftarnya
  // menyaring status bernama "Nggandul" yang tak pernah ada pada nota —
  // akibatnya kartu bisa menunjuk angka 1 sementara daftarnya kosong.
  var NGGANDUL_STATUSES = ['Progress', 'Done', 'Cancel', RETURN_STATUS];
  function isNggandulStatus(s) { return NGGANDUL_STATUSES.indexOf(s) >= 0; }

  /*
     Transisi status yang valid. Ini satu-satunya sumber kebenaran: UI dropdown
     membacanya, dan mesin data memvalidasinya (lihat setServiceStatus).
       - Progress  -> Done atau Cancel
       - Done      -> Done Diambil
       - Cancel    -> Cancel Diambil
       - Nggandul  -> semua status, karena nota dalam Nggandul perlu ditinjau
                     teknisi dan bisa diselesaikan ke arah mana pun
  */
  var STATUS_TRANS = {
    'Progress': ['Done', 'Cancel'],
    // Dari "Done" masih boleh dibatalkan: pekerjaan selesai tapi pelanggan
    // berubah pikiran atau unit tidak diambil. Tanpa ini, nota yang salah
    // masuk Done tidak punya jalan keluar selain membiarkan nota menggantung.
    'Done': ['Done Diambil', 'Cancel'],
    // Dari "Cancel" hanya boleh ke "Cancel Diambil": barang tetap keluar
    // meskipun dibatalkan, jadi tanggal pengambilan tetap tercatat.
    'Cancel': ['Cancel Diambil'],
    // Dari "Done Diambil" (pelanggan sudah ambil & bayar) jalan keluar:
    // Return bila trouble dalam masa garansi, atau Done untuk antisipasi
    // jika terjadi kesalahan (total biaya, modal sparepart, jasa, dll).
    'Done Diambil': ['Done', 'Return'],
    'Cancel Diambil': [],
    // Unit yang sedang dikerjakan ulang (Return) boleh diselesaikan atau
    // diambil kembali tanpa lewat Done.
    'Return': ['Done', 'Done Diambil', 'Return Diambil'],
    'Return Diambil': [],
    // Nggandul: nota belum lunas & butuh ditinjau.
    'Nggandul': ['Progress', 'Done', 'Done Diambil', 'Cancel Diambil']
  };

  var PAYMENT_STATUSES = ['Belum Bayar', 'DP', 'Lunas'];

  /*
     Garansi: masa garansi yang salesman bisa pilih saat mencatat pembayaran.
     "Non Garansi" dipakai kalau tidak ada garansi sama sekali.
  */
  var WARRANTY_OPTIONS = ['7 Hari', '30 Hari', '60 Hari', 'Non Garansi'];

  /*
     Metode pembayaran. "Campuran" dipakai kalau sebagian Tunai sebagian
     Qriss; total nominal tetap satu baris (yang sudah diinput teknisi).
  */
  var PAYMENT_METHODS = ['Cash', 'QRIS', 'Transfer Bank', 'Cash + QRIS/TF'];

  /*
     Terima nilai opsional dari payload dan pastikan ia salah satu dari daftar
     yang sah. Nilai kosong/undefined jadi null (tidak diisi), nilai yang tidak
     dikenal ditolak supaya data tidak pernah diam-diam menyimpan salah ketik.
  */
  function normOpt(v, allowed, label) {
    if (v == null) return null;
    var s = String(v).trim();
    if (!s) return null;
    if (label === 'Metode pembayaran') {
      if (s === 'Cash + QRIS' || s === 'Cash + TF' || s === 'Tunai + QRIS' || s === 'Tunai + TF') {
        s = 'Cash + QRIS/TF';
      }
    }
    if (allowed.indexOf(s) < 0) {
      throw bad(label + ' tidak dikenal: "' + s + '". Pilihan yang tersedia: ' + allowed.join(', '));
    }
    return s;
  }

  /*
     Masa garansi pada nota pelanggan. Sesuai ketentuan, nota garansi berlaku
     60 hari dihitung dari tanggal nota diterbitkan (bukan dari tanggal nota
     dibuat, dan bukan dari tanggal pembayaran).
  */
  /* Lama garansi dari label pilihan. "Non Garansi" (dan apa pun yang tidak
     dikenali) berarti tanpa batas waktu, jadi 0. */
  function hariGaransi(label) {
    var m = String(label == null ? '' : label).match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  var WARRANTY_NOTE_DAYS = 60;

  /*
     Kunci layar. "Pola" TIDAK memakai teks "1-2-3": pola disimpan sebagai
     koordinat titik yang benar-benar digambar pengguna lalu dihitung jaraknya
     dari titik acuan, sehingga tebakan teks tidak akan pernah cocok.
  */
  var LOCK_TYPES = ['Tanpa Kunci', 'Pola', 'PIN', 'Password'];

  /*
     Pendanaan sparepart: sesuai permintaan SETIAP sparepart otomatis memakai
     Dana Bank, jadi pilihan "Uang Sendiri" dihapus.
  */
  var FUNDING_PART = 'Dana Bank';

  /* ------------------------------------------------------------------
     Pola layar (pattern lock).

     Pola disimpan sebagai RANGKO KOORDINAT TITIK yang benar-benar digambar
     pengguna, bukan teks seperti "1-2-3". Setiap titik disimpan sebagai
     koordinat ternormalisasi 0..1 (bukan 0..8), lalu dibandingkan memakai
     jarak dari titik acuan. Konsekuensinya:

       - pola yang benar hanya bisa dibuka oleh coretan yang sama_, sehingga
         tebakan teks tidak akan pernah berhasil;
       - pola tetap jalan walau ukuran layar atau kepadatan piksel berbeda,
         karena yang dibandingkan jarak relatif, bukan nomor indeks.

     Format: "x,y;x,y;x,y..." (titik acuan yang sedang disentuh, urut waktu).
  ------------------------------------------------------------------ */
  var PATTERN_MIN_POINTS = 4;   // minimal titik agar bukan coretan acak
  var PATTERN_TOLERANCE = 0.22; // toleransi jarak antar titik (skala 0..1)

  function isPatternSecret(s) {
    return parsePattern(s).length >= PATTERN_MIN_POINTS;
  }

  /** Ubah teks pola -> array koordinat ternormalisasi. Aman untuk input rusak. */
  function parsePattern(s) {
    if (typeof s !== 'string' || !s) return [];
    return s.split(';').map(function (pair) {
      var xy = pair.split(',');
      if (xy.length !== 2) return null;
      var x = Number(xy[0]), y = Number(xy[1]);
      if (!isFinite(x) || !isFinite(y)) return null;
      // Terima baik koordinat 0..1 (asli) maupun indeks 0..8 (mode lama)
      // supaya pola yang tersimpan sebelumnya tetap bisa dipakai.
      if (x > 1 || y > 1) { x = x / 8; y = y / 8; }
      if (x < 0 || x > 1 || y < 0 || y > 1) return null;
      return { x: x, y: y };
    }).filter(Boolean);
  }

  /**
     Cocokkan coretan baru dengan pola tersimpan.
     Semua titik pada pola harus muncul pada coretan (dalam urutan), dan
     panjang coretan tidak boleh jauh lebih panjang supaya coretan acak
     tambahan tidak dipakai menembak pola.
  */
  function matchPattern(secret, attempt) {
    var pat = parsePattern(secret);
    var att = parsePattern(attempt);
    if (pat.length < PATTERN_MIN_POINTS || att.length < PATTERN_MIN_POINTS) return false;
    if (att.length > pat.length + 2) return false;

    // Cocokkan tiap titik pola ke titik coretan terdekat yang belum terpakai.
    var used = new Array(att.length).fill(false);
    for (var i = 0; i < pat.length; i++) {
      var best = -1, bestD = Infinity;
      for (var j = 0; j < att.length; j++) {
        if (used[j]) continue;
        var dx = att[j].x - pat[i].x, dy = att[j].y - pat[i].y;
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d < bestD) { bestD = d; best = j; }
      }
      if (best < 0 || bestD > PATTERN_TOLERANCE) return false;
      used[best] = true;
    }
    return true;
  }

  /* Peta status lama -> status baru, untuk data yang sudah tersimpan. */
  var STATUS_MIGRATION = {
    'Masuk': 'Progress',
    'Proses': 'Progress',
    'Menunggu Part': 'Progress',
    'Selesai': 'Done',
    'Sudah Diambil': 'Done Diambil',
    'Batal': 'Cancel'
  };

  function isDoneStatus(s) { return DONE_STATUSES.indexOf(s) >= 0; }
  function isCancelStatus(s) { return CANCEL_STATUSES.indexOf(s) >= 0; }
  function isClosedStatus(s) { return CLOSED_STATUSES.indexOf(s) >= 0; }

  /*
     Status yang mengunci pembayaran.

     Pembayaran hanya sah saat nota berstatus "Done" (garapan sudah selesai,
     pelanggan tinggal bayar). Jadi status Progress, Cancel, Cancel Diambil
     dan Done Diambil semuanya terkunci. Alurnya: ubah status ke Done ->
     catat pembayaran -> pelunasan penuh otomatis jadi "Done Diambil".

     Aturan ditegakkan di mesin data, bukan hanya di layar, jadi tidak bisa
     dilewati lewat permintaan langsung.
  */
  function isPayLocked(s) { return s !== 'Done'; }

  /* ------------------------------------------------------------
     Penyimpanan
     ------------------------------------------------------------ */
  function blank() {
    return {
      version: 1,
      settings: { bankFundInitial: 0, noteCounter: 0 },
      orders: [],             // nota servis (soft delete lewat deletedAt)
      deletedOrders: [],      // pool sementara nota terhapus
      deletedOrderIds: [],    // tombstone id nota terhapus
      deletedPartIds: [],     // tombstone id part terhapus (anti-resurrection sync)
      deletedPaymentIds: [],  // tombstone id pembayaran terhapus/dibatalkan
      deletedBankIds: [],     // tombstone id mutasi dana bank terhapus
      deletedCashflowIds: [], // tombstone id mutasi cashflow terhapus
      parts: [],              // { id, orderId, partName, capitalCost, fundingSource, createdAt }
      payments: [],           // { id, orderId, amount, paymentType, paidAt, note, warranty, paymentMethod, createdAt, idemKey }
      cashflow: [],           // { id, orderId, entryType, description, moneyIn, moneyOut, entryDate, createdAt, reversedAt }
      bank: []                // { id, orderId, description, moneyIn, moneyOut, entryDate, createdAt, reversedAt }
    };
  }

  var cache = null;

  /*
     Nama-nama, nomor WA, dan kode ref nota uji coba lama yang harus dibersihkan
     permanen beserta seluruh jejak arus kas / Dana Bank / Cashflow Alima.
     Pembersihan tetap berjalan aman di load(), reloadCache(), maupun setelah
     Sync.pull() agar data uji coba lama tidak pernah muncul kembali dari cloud
     snapshot, sekaligus tidak menyentuh nota pelanggan riil setelah 2026-12-03.
  */
  var LEGACY_TEST_NAMES = ['andi wijaya', 'siti aminah', 'budi santoso'];
  var LEGACY_TEST_PHONES = ['085611223344', '081298765432', '081234567890'];
  var LEGACY_TEST_REFS = ['TRK-CC74GF', 'TRK-AQYWBW', 'TRK-GMWTAA'];
  var LEGACY_TEST_IDS = ['so-mvxbzzs5-nntsnz', 'so-mvxbzzsf-ax2t29', 'so-mvxbzzsf-w4mgdw'];
  var LEGACY_CUTOFF_DATE = '2026-12-03';

  function isLegacyTestOrder(o) {
    if (!o || typeof o !== 'object') return false;
    var oid = String(o.id || '').trim();
    if (oid && LEGACY_TEST_IDS.indexOf(oid) >= 0) return true;
    var ref = String(o.internalRef || '').trim().toUpperCase();
    if (ref && LEGACY_TEST_REFS.indexOf(ref) >= 0) return true;
    var name = String(o.customerName || '').trim().toLowerCase();
    if (LEGACY_TEST_NAMES.indexOf(name) < 0) return false;
    var wa = String(o.whatsapp || '').trim().replace(/[\s-]/g, '');
    if (wa && LEGACY_TEST_PHONES.indexOf(wa) >= 0) return true;
    var created = String(o.createdAt || o.receivedAt || '');
    return !created || created < LEGACY_CUTOFF_DATE;
  }

  function collectLegacyRefs(orders, deletedOrders) {
    var refs = {};
    LEGACY_TEST_REFS.forEach(function (r) { refs[r.toUpperCase()] = true; });
    [orders || [], deletedOrders || []].forEach(function (arr) {
      arr.forEach(function (o) {
        if (!isLegacyTestOrder(o)) return;
        if (o.internalRef) refs[String(o.internalRef).trim().toUpperCase()] = true;
        if (o.noteNumber) refs[String(o.noteNumber).trim().toUpperCase()] = true;
        if (o.noteNumberRaw) refs[pad4(o.noteNumberRaw).toUpperCase()] = true;
      });
    });
    return Object.keys(refs);
  }

  function matchesLegacyTrace(text, dateStr, refs) {
    var raw = String(text || '');
    if (!raw) return false;
    var upper = raw.toUpperCase();
    for (var i = 0; i < refs.length; i++) {
      if (refs[i] && upper.indexOf(refs[i]) >= 0) return true;
    }
    var dt = String(dateStr || '');
    if (!dt || dt < LEGACY_CUTOFF_DATE) {
      var lower = raw.toLowerCase();
      for (var j = 0; j < LEGACY_TEST_NAMES.length; j++) {
        if (lower.indexOf(LEGACY_TEST_NAMES[j]) >= 0) return true;
      }
    }
    return false;
  }

  function purgeLegacyOrders(shouldSave) {
    if (!cache) return false;
    var changed = false;
    if (!cache.settings) cache.settings = {};
    if (!Array.isArray(cache.deletedOrderIds)) cache.deletedOrderIds = [];

    var idSet = {};
    LEGACY_TEST_IDS.forEach(function (id) { idSet[id] = true; });
    (cache.orders || []).forEach(function (o) {
      if (isLegacyTestOrder(o) && o.id) idSet[o.id] = true;
    });
    (cache.deletedOrders || []).forEach(function (o) {
      if (isLegacyTestOrder(o) && o.id) idSet[o.id] = true;
    });

    var refs = collectLegacyRefs(cache.orders, cache.deletedOrders);
    var ids = Object.keys(idSet);

    // Kumpulkan ID entri Dana Bank terkait sebelum array cache.bank disaring
    var bankIdSet = {};
    (cache.bank || []).forEach(function (b) {
      if (!b) return;
      if (idSet[b.orderId] || matchesLegacyTrace(b.description, b.entryDate || b.createdAt, refs)) {
        if (b.id) bankIdSet[b.id] = true;
      }
    });

    // 1. Cabut transaksi jasa terkait di Cashflow Alima (beserta 10% Kas Wajib via syncAutoWajib)
    var purgedTxIds = {};
    try {
      if (w.Store && w.Store.Tx && typeof w.Store.Tx.all === 'function' && typeof w.Store.Tx.remove === 'function') {
        w.Store.Tx.all().slice().forEach(function (t) {
          if (!t) return;
          var key = String(t.idem_key || '');
          var oid = '';
          if (key.indexOf('mascim-jasa:') === 0) oid = key.slice('mascim-jasa:'.length);
          else if (key.indexOf('mascim:') === 0) oid = key.slice('mascim:'.length);
          var isMatch = (oid && idSet[oid]) ||
            (key.indexOf('mascim') === 0 && matchesLegacyTrace(t.note, t.transaction_date || t.created_at, refs));
          if (isMatch) {
            if (t.id) purgedTxIds[t.id] = true;
            if (!t.deleted_at) {
              try {
                w.Store.Tx.remove(t.id);
                changed = true;
              } catch (eTx) {}
            }
          }
        });
      }
    } catch (eTxAll) {}

    // 2. Cabut mutasi Dana Bank terkait di NavaBank (nava.bank.v1)
    try {
      if (w.NavaBank && typeof w.NavaBank.entries === 'function' && typeof w.NavaBank.remove === 'function') {
        w.NavaBank.entries().slice().forEach(function (b) {
          if (!b || !b.id) return;
          if (bankIdSet[b.id] || (b.txId && purgedTxIds[b.txId]) || matchesLegacyTrace(b.description, b.date, refs)) {
            try {
              if (w.NavaBank.remove(b.id)) changed = true;
            } catch (eBank) {}
          }
        });
      }
    } catch (eBankAll) {}

    // 3. Bersihkan seluruh tabel lokal Mas Cim
    var prevOrders = (cache.orders || []).length;
    var prevDelOrders = (cache.deletedOrders || []).length;
    var prevParts = (cache.parts || []).length;
    var prevPays = (cache.payments || []).length;
    var prevBank = (cache.bank || []).length;
    var prevCf = (cache.cashflow || []).length;

    cache.orders = (cache.orders || []).filter(function (o) { return !o || !idSet[o.id]; });
    cache.deletedOrders = (cache.deletedOrders || []).filter(function (o) { return !o || !idSet[o.id]; });
    cache.parts = (cache.parts || []).filter(function (p) { return !p || !idSet[p.orderId]; });
    cache.payments = (cache.payments || []).filter(function (p) { return !p || !idSet[p.orderId]; });
    cache.bank = (cache.bank || []).filter(function (b) {
      if (!b) return false;
      if (idSet[b.orderId] || bankIdSet[b.id]) return false;
      return !matchesLegacyTrace(b.description, b.entryDate || b.createdAt, refs);
    });
    cache.cashflow = (cache.cashflow || []).filter(function (c) {
      if (!c) return false;
      if (idSet[c.orderId]) return false;
      return !matchesLegacyTrace(c.description, c.entryDate || c.createdAt, refs);
    });

    if (cache.orders.length !== prevOrders || cache.deletedOrders.length !== prevDelOrders ||
        cache.parts.length !== prevParts || cache.payments.length !== prevPays ||
        cache.bank.length !== prevBank || cache.cashflow.length !== prevCf) {
      changed = true;
    }

    // 4. Catat ID nota ke deletedOrderIds agar Sync.mergeMascim tidak membangkitkan
    //    kembali nota tersebut dari Supabase vault.
    ids.forEach(function (id) {
      if (cache.deletedOrderIds.indexOf(id) === -1) {
        cache.deletedOrderIds.push(id);
        changed = true;
      }
    });

    if (changed) {
      cache.settings.legacyPurgedAt = nowIso();
      cache.settings.seeded = true;
      if (shouldSave) save();
      try {
        if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render();
      } catch (eR) {}
    } else if (!cache.settings.legacyPurgedAt) {
      cache.settings.legacyPurgedAt = nowIso();
      changed = true;
    }

    return changed;
  }

  /*
     Fungsi permanen: menghapus order dan SEMUA data terkait secara total.
     - Menghapus dari cache.orders, cache.deletedOrders, cache.parts, cache.payments,
       cache.bank, cache.cashflow.
     - Mencabut transaksi terkait di w.Store.Tx (cashflow alima) dan w.NavaBank (dana bank).
     - Mencatat ID ke deletedOrderIds agar sinkronisasi cloud tidak mengembalikannya.
   */
  function permanentDeleteOrders(ids) {
    if (!ids || !Array.isArray(ids) || ids.length === 0) return false;
    var db = load();
    var idSet = {};
    var validIds = [];
    ids.forEach(function (id) {
      if (id && !idSet[id]) {
        idSet[id] = true;
        validIds.push(id);
      }
    });
    if (!validIds.length) return false;

    if (!Array.isArray(db.deletedOrderIds)) db.deletedOrderIds = [];

    // Kumpulkan ID bank terkait sebelum db.bank difilter
    var bankIds = {};
    (db.bank || []).forEach(function (b) {
      if (b && idSet[b.orderId] && b.id) bankIds[b.id] = true;
    });

    // 1. Cabut dari w.Store.Tx (cashflow alima + otomatis sinkron Kas Wajib 10%)
    try {
      if (w.Store && w.Store.Tx && typeof w.Store.Tx.all === 'function' && typeof w.Store.Tx.remove === 'function') {
        w.Store.Tx.all().slice().forEach(function (t) {
          if (!t || !t.idem_key || t.deleted_at) return;
          var oid = String(t.idem_key).replace(/^mascim-jasa:/, '').replace(/^mascim:/, '');
          if (idSet[oid]) {
            try { w.Store.Tx.remove(t.id); } catch (e) {}
          }
        });
      }
    } catch (e) {}

    // 2. Cabut dari w.NavaBank (mutasi dana bank)
    try {
      if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
        Object.keys(bankIds).forEach(function (bid) {
          try { w.NavaBank.remove(bid); } catch (e) {}
        });
      }
    } catch (e) {}

    // 3. Cabut dari orders, deletedOrders, parts, payments, bank, cashflow
    db.orders = (db.orders || []).filter(function (o) { return !o || !idSet[o.id]; });
    db.deletedOrders = (db.deletedOrders || []).filter(function (o) { return !o || !idSet[o.id]; });
    db.parts = (db.parts || []).filter(function (p) { return !p || !idSet[p.orderId]; });
    db.payments = (db.payments || []).filter(function (p) { return !p || !idSet[p.orderId]; });
    db.bank = (db.bank || []).filter(function (b) { return !b || !idSet[b.orderId]; });
    db.cashflow = (db.cashflow || []).filter(function (c) { return !c || !idSet[c.orderId]; });

    // 4. Catat di deletedOrderIds untuk mencegah resurrection saat cloud sync
    validIds.forEach(function (id) {
      if (db.deletedOrderIds.indexOf(id) === -1) db.deletedOrderIds.push(id);
    });

    cache = db;
    save();
    try {
      if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render();
    } catch (eR) {}
    return true;
  }

  function load() {
    if (cache) return cache;
    try {
      var raw = w.localStorage.getItem(KEY);
      cache = raw ? JSON.parse(raw) : blank();
    } catch (e) {
      cache = blank();
    }
    if (!cache || typeof cache !== 'object') cache = blank();
    if (!Array.isArray(cache.orders)) cache.orders = [];
    if (!Array.isArray(cache.deletedOrders)) cache.deletedOrders = [];
    if (!Array.isArray(cache.deletedOrderIds)) cache.deletedOrderIds = [];
    if (!Array.isArray(cache.deletedPartIds)) cache.deletedPartIds = [];
    if (!Array.isArray(cache.deletedPaymentIds)) cache.deletedPaymentIds = [];
    if (!Array.isArray(cache.deletedBankIds)) cache.deletedBankIds = [];
    if (!Array.isArray(cache.deletedCashflowIds)) cache.deletedCashflowIds = [];
    if (!Array.isArray(cache.parts)) cache.parts = [];
    if (!Array.isArray(cache.payments)) cache.payments = [];
    if (!Array.isArray(cache.cashflow)) cache.cashflow = [];
    if (!Array.isArray(cache.bank)) cache.bank = [];
    if (!cache.settings) cache.settings = { bankFundInitial: 0, noteCounter: 0 };

    var mP = purgeLegacyOrders();
    var m0 = recoverLostOrders();
    var m1 = migrate();
    var m2 = sanitizeDangling();
    var m3 = sanitizeBankAnomalies();
    if (mP || m0 || m1 || m2 || m3) save();
    return cache;
  }

  /*
     Pemulihan nota yang sempat hilang akibat reset uji coba.
     Menjamin nota yang sudah ada transaksinya di Cashflow Alima tidak hilang dari daftar nota Mas Cim.
  */
  function recoverLostOrders() {
    var changed = false;
    if (!Array.isArray(cache.orders)) cache.orders = [];
    if (!Array.isArray(cache.deletedOrders)) cache.deletedOrders = [];
    if (!Array.isArray(cache.parts)) cache.parts = [];
    if (!Array.isArray(cache.payments)) cache.payments = [];
    if (!Array.isArray(cache.cashflow)) cache.cashflow = [];
    if (!Array.isArray(cache.bank)) cache.bank = [];
    if (!Array.isArray(cache.deletedOrderIds)) cache.deletedOrderIds = [];

    // Bersihkan nota dummy uji coba lama (Rp 60.000) jika ada
    var dummyAhmadId = 'so-mwozw70p-w2pbsa';
    if (cache.orders.some(function (o) { return o.id === dummyAhmadId; })) {
      cache.orders = cache.orders.filter(function (o) { return o.id !== dummyAhmadId; });
      changed = true;
    }
    if (cache.deletedOrders && cache.deletedOrders.some(function (x) { return x.id === dummyAhmadId; })) {
      cache.deletedOrders = cache.deletedOrders.filter(function (x) { return x.id !== dummyAhmadId; });
      changed = true;
    }
    if (cache.parts.some(function (p) { return p.orderId === dummyAhmadId; })) {
      cache.parts = cache.parts.filter(function (p) { return p.orderId !== dummyAhmadId; });
      changed = true;
    }
    if (cache.payments.some(function (p) { return p.orderId === dummyAhmadId; })) {
      cache.payments = cache.payments.filter(function (p) { return p.orderId !== dummyAhmadId; });
      changed = true;
    }
    if (cache.bank.some(function (b) { return b.orderId === dummyAhmadId; })) {
      cache.bank = cache.bank.filter(function (b) { return b.orderId !== dummyAhmadId; });
      changed = true;
    }
    if (cache.cashflow.some(function (c) { return c.orderId === dummyAhmadId; })) {
      cache.cashflow = cache.cashflow.filter(function (c) { return c.orderId !== dummyAhmadId; });
      changed = true;
    }
    try {
      if (w.Store && w.Store.Tx && typeof w.Store.Tx.all === 'function') {
        var dummyTx = w.Store.Tx.all().find(function (t) { return t.idem_key === 'mascim-jasa:' + dummyAhmadId; });
        if (dummyTx && !dummyTx.deleted_at && typeof w.Store.Tx.remove === 'function') {
          w.Store.Tx.remove(dummyTx.id);
        }
      }
    } catch (eTxDummy) {}

    /*
       Pulihkan NOTA ASLI: Mas ahmad Rp 300.000 (so-mwqa4sl6-3210dr, No. Nota #0001).
       Hanya dijalankan SEKALI. Setelah pengguna menghapus nota ini secara sengaja,
       nota tidak akan pernah muncul kembali (mencegah "input lama masuk lagi").
    */
    var realAhmadId = 'so-mwqa4sl6-3210dr';
    if (!cache.settings) cache.settings = {};
    if (!cache.settings.realAhmadRecovered) {
    if (cache.deletedOrderIds.indexOf(realAhmadId) >= 0) {
      cache.deletedOrderIds = cache.deletedOrderIds.filter(function (x) { return x !== realAhmadId; });
      changed = true;
    }
    if (cache.deletedOrders && cache.deletedOrders.some(function (x) { return x.id === realAhmadId; })) {
      cache.deletedOrders = cache.deletedOrders.filter(function (x) { return x.id !== realAhmadId; });
      changed = true;
    }

    var existReal = cache.orders.filter(function (o) { return o.id === realAhmadId; })[0];
    if (!existReal) {
      cache.orders.push({
        id: realAhmadId,
        device: 'Realme C15',
        idemKey: 'nota-1795257785272-ili9ne',
        takenAt: '2026-11-21T15:49:50.348Z',
        handling: 'Ganti batre+repair tombol luar dalam',
        warranty: '60 Hari',
        whatsapp: '085712445595',
        complaint: 'Keypad hilang, batre kembung',
        createdAt: '2026-11-21T10:43:05.274Z',
        deletedAt: null,
        totalCost: 300000,
        updatedAt: '2026-11-21T15:49:50.350Z',
        receivedAt: '2026-11-21T10:43:05.274Z',
        completedAt: '2026-11-21T15:49:50.348Z',
        internalRef: 'TRK-3A7R8D',
        customerName: 'Mas ahmad',
        warrantyNote: {
          number: 1,
          numberLabel: '0001',
          issuedAt: '2026-11-21T15:49:50.350Z',
          warrantyDays: 60,
          warrantyUntil: '2027-01-20T15:49:50.350Z',
          token: '76985cc0-e38c-4528-97f4-fd020f8b1451',
          revokedAt: null
        },
        noteNumberRaw: 1,
        noteNumber: '0001',
        noteIssued: true,
        paymentMethod: 'Cash',
        serviceStatus: 'Done Diambil',
        nggandulReason: null,
        screenLockType: 'Tanpa Kunci',
        intakeCondition: 'Keypad hilang, batre kembung',
        screenLockSecret: ''
      });
      changed = true;
    } else {
      if (existReal.noteNumber !== '0001' || existReal.totalCost !== 300000 || existReal.serviceStatus !== 'Done Diambil' || existReal.deletedAt) {
        existReal.noteNumber = '0001';
        existReal.noteNumberRaw = 1;
        existReal.noteIssued = true;
        existReal.deletedAt = null;
        existReal.totalCost = 300000;
        existReal.serviceStatus = 'Done Diambil';
        existReal.warranty = '60 Hari';
        if (!existReal.warrantyNote) {
          existReal.warrantyNote = {
            number: 1,
            numberLabel: '0001',
            issuedAt: '2026-11-21T15:49:50.350Z',
            warrantyDays: 60,
            warrantyUntil: '2027-01-20T15:49:50.350Z',
            token: '76985cc0-e38c-4528-97f4-fd020f8b1451',
            revokedAt: null
          };
        } else {
          existReal.warrantyNote.revokedAt = null;
          existReal.warrantyNote.token = existReal.warrantyNote.token || '76985cc0-e38c-4528-97f4-fd020f8b1451';
        }
        changed = true;
      }
    }

    // 4 Rincian sparepart riil (Modal Rp 139.000)
    var realParts = [
      { id: 'sp-mwqaai7c-91qs7z', orderId: realAhmadId, partName: 'BATT BLP793 - LF', capitalCost: 128000, fundingSource: 'Dana Bank', createdAt: '2026-11-21T10:47:31.752Z' },
      { id: 'sp-mwqaai8e-q2l77y', orderId: realAhmadId, partName: 'KEYPAD REALME C15', capitalCost: 3000, fundingSource: 'Dana Bank', createdAt: '2026-11-21T10:47:31.790Z' },
      { id: 'sp-mwqaai9b-jakyhp', orderId: realAhmadId, partName: 'FLEX O/F+VOL REALME C15', capitalCost: 3000, fundingSource: 'Dana Bank', createdAt: '2026-11-21T10:47:31.823Z' },
      { id: 'sp-mwqbtehr-e45cu4', orderId: realAhmadId, partName: 'ANTIGORES', capitalCost: 5000, fundingSource: 'Dana Bank', createdAt: '2026-11-21T11:30:13.023Z' }
    ];
    realParts.forEach(function (rp) {
      if (!cache.parts.some(function (p) { return p.id === rp.id; })) {
        cache.parts.push(rp);
        changed = true;
      }
    });

    // Pembayaran riil Rp 300.000 Lunas
    if (!cache.payments.some(function (p) { return p.orderId === realAhmadId; })) {
      cache.payments.push({
        id: 'pay-mwql39zy-qkiybc',
        orderId: realAhmadId,
        amount: 300000,
        paidAt: '2026-11-21T15:49:50.302Z',
        paymentType: 'Pembayaran Servis',
        paymentMethod: 'Cash',
        idemKey: 'taken-lunas-so-mwqa4sl6-3210dr',
        createdAt: '2026-11-21T15:49:50.302Z',
        note: '',
        warranty: '60 Hari'
      });
      changed = true;
    }

    // Mutasi Dana Bank riil Mas Cim
    var realBank = [
      { id: 'bf-mwqaai7d-qxh7gb', orderId: realAhmadId, description: 'Beli BATT BLP793 - LF — nota TRK-3A7R8D', moneyIn: 0, moneyOut: 128000, entryDate: '2026-11-21T10:47:31.752Z', createdAt: '2026-11-21T10:47:31.785Z' },
      { id: 'bf-mwqaai8e-1wy8lo', orderId: realAhmadId, description: 'Beli KEYPAD REALME C15 — nota TRK-3A7R8D', moneyIn: 0, moneyOut: 3000, entryDate: '2026-11-21T10:47:31.790Z', createdAt: '2026-11-21T10:47:31.822Z' },
      { id: 'bf-mwqaai9b-y7z8xq', orderId: realAhmadId, description: 'Beli FLEX O/F+VOL REALME C15 — nota TRK-3A7R8D', moneyIn: 0, moneyOut: 3000, entryDate: '2026-11-21T10:47:31.823Z', createdAt: '2026-11-21T10:47:31.860Z' },
      { id: 'bf-mwqbtehs-t6ot6y', orderId: realAhmadId, description: 'Beli ANTIGORES — nota TRK-3A7R8D', moneyIn: 0, moneyOut: 5000, entryDate: '2026-11-21T11:30:13.023Z', createdAt: '2026-11-21T11:30:13.042Z' },
      { id: 'bf-mwql39zy-zztdz7', orderId: realAhmadId, description: 'Lunasi Dana Bank otomatis — nota TRK-3A7R8D', moneyIn: 139000, moneyOut: 0, entryDate: '2026-11-21T15:49:50.302Z', createdAt: '2026-11-21T15:49:50.348Z' }
    ];
    realBank.forEach(function (rb) {
      if (!cache.bank.some(function (b) { return b.id === rb.id; })) {
        cache.bank.push(rb);
        changed = true;
      }
    });

    // Mutasi Cashflow Mas Cim riil
    var realCf = [
      { id: 'cf-mwqaai7c-my9tl2', orderId: realAhmadId, entryType: 'Modal Sparepart', description: 'BATT BLP793 - LF — nota TRK-3A7R8D', moneyIn: 0, moneyOut: 128000, entryDate: '2026-11-21T10:47:31.752Z', createdAt: '2026-11-21T10:47:31.753Z' },
      { id: 'cf-mwqaai8e-ltruw0', orderId: realAhmadId, entryType: 'Modal Sparepart', description: 'KEYPAD REALME C15 — nota TRK-3A7R8D', moneyIn: 0, moneyOut: 3000, entryDate: '2026-11-21T10:47:31.790Z', createdAt: '2026-11-21T10:47:31.790Z' },
      { id: 'cf-mwqaai9b-ieoeql', orderId: realAhmadId, entryType: 'Modal Sparepart', description: 'FLEX O/F+VOL REALME C15 — nota TRK-3A7R8D', moneyIn: 0, moneyOut: 3000, entryDate: '2026-11-21T10:47:31.823Z', createdAt: '2026-11-21T10:47:31.823Z' },
      { id: 'cf-mwqbtehs-hcadzg', orderId: realAhmadId, entryType: 'Modal Sparepart', description: 'ANTIGORES — nota TRK-3A7R8D', moneyIn: 0, moneyOut: 5000, entryDate: '2026-11-21T11:30:13.023Z', createdAt: '2026-11-21T11:30:13.024Z' },
      { id: 'cf-mwql39zy-j5afsc', orderId: realAhmadId, entryType: 'Pembayaran Servis', description: 'Nota TRK-3A7R8D — Mas ahmad', moneyIn: 300000, moneyOut: 0, entryDate: '2026-11-21T15:49:50.302Z', createdAt: '2026-11-21T15:49:50.302Z' }
    ];
    realCf.forEach(function (rc) {
      if (!cache.cashflow.some(function (c) { return c.id === rc.id; })) {
        cache.cashflow.push(rc);
        changed = true;
      }
    });

      cache.settings.realAhmadRecovered = true;
      changed = true;
    }

    // Otomatis sinkronkan mutasi bank ke NavaBank dan jasa ke Cashflow Alima & Kas Wajib
    try {
      syncExistingBankEntriesToNava();
    } catch (eB) {}
    try {
      if (cache.orders.some(function (o) { return o.id === realAhmadId; })) {
        syncJasaToNava(realAhmadId);
      }
    } catch (eJ) {}

    return changed;
  }

  function isPartCancelEntry(b) {
    if (!b) return false;
    if (b.isPartCancel) return true;
    var id = String(b.id || '');
    if (id.indexOf('bf-batal-part-') === 0) return true;
    var desc = String(b.description || '');
    return desc.indexOf('Batal ') === 0;
  }

  function recordDeletedId(arrName, id) {
    if (!cache || !id) return;
    if (!Array.isArray(cache[arrName])) cache[arrName] = [];
    if (cache[arrName].indexOf(id) === -1) cache[arrName].push(id);
  }

  function reloadCache(newData) {
    if (newData && typeof newData === 'object') {
      cache = newData;
      if (!Array.isArray(cache.orders)) cache.orders = [];
      if (!Array.isArray(cache.deletedOrders)) cache.deletedOrders = [];
      if (!Array.isArray(cache.deletedOrderIds)) cache.deletedOrderIds = [];
      if (!Array.isArray(cache.deletedPartIds)) cache.deletedPartIds = [];
      if (!Array.isArray(cache.deletedPaymentIds)) cache.deletedPaymentIds = [];
      if (!Array.isArray(cache.deletedBankIds)) cache.deletedBankIds = [];
      if (!Array.isArray(cache.deletedCashflowIds)) cache.deletedCashflowIds = [];
      if (!Array.isArray(cache.parts)) cache.parts = [];
      if (!Array.isArray(cache.payments)) cache.payments = [];
      if (!Array.isArray(cache.cashflow)) cache.cashflow = [];
      if (!Array.isArray(cache.bank)) cache.bank = [];
      if (!cache.settings) cache.settings = { bankFundInitial: 0, noteCounter: 0 };
      purgeLegacyOrders();
      recoverLostOrders();
      sanitizeDangling();
      sanitizeBankAnomalies();
      save();
    } else {
      cache = null;
      load();
    }
    return cache;
  }

  /*
     Pembersihan data cashflow / sparepart / mutasi yang menggantung
     hanya jika nota terkait memang dihapus (ada di deletedOrderIds atau deletedAt)
     atau jika item tercatat pada tombstone terhapus.
  */
  function sanitizeDangling() {
    var changed = false;
    var deletedMap = {};
    (cache.deletedOrderIds || []).forEach(function (did) { if (did) deletedMap[did] = true; });
    (cache.orders || []).forEach(function (o) { if (o && o.deletedAt) deletedMap[o.id] = true; });

    var delPartMap = {};
    (cache.deletedPartIds || []).forEach(function (id) { if (id) delPartMap[id] = true; });
    var delPayMap = {};
    (cache.deletedPaymentIds || []).forEach(function (id) { if (id) delPayMap[id] = true; });
    var delBankMap = {};
    (cache.deletedBankIds || []).forEach(function (id) { if (id) delBankMap[id] = true; });
    var delCfMap = {};
    (cache.deletedCashflowIds || []).forEach(function (id) { if (id) delCfMap[id] = true; });

    var prevCfLen = (cache.cashflow || []).length;
    cache.cashflow = (cache.cashflow || []).filter(function (c) {
      return c && (!c.orderId || !deletedMap[c.orderId]) && (!c.id || !delCfMap[c.id]);
    });
    if (cache.cashflow.length !== prevCfLen) changed = true;

    var prevPartsLen = (cache.parts || []).length;
    cache.parts = (cache.parts || []).filter(function (p) {
      return p && !deletedMap[p.orderId] && (!p.id || !delPartMap[p.id]);
    });
    if (cache.parts.length !== prevPartsLen) changed = true;

    var prevPayLen = (cache.payments || []).length;
    cache.payments = (cache.payments || []).filter(function (p) {
      return p && !deletedMap[p.orderId] && (!p.id || !delPayMap[p.id]);
    });
    if (cache.payments.length !== prevPayLen) changed = true;

    var prevBankLen = (cache.bank || []).length;
    cache.bank = (cache.bank || []).filter(function (b) {
      return b && (!b.orderId || !deletedMap[b.orderId]) && (!b.id || !delBankMap[b.id]);
    });
    if (cache.bank.length !== prevBankLen) changed = true;

    return changed;
  }

  /*
     Bersihkan anomali pengembalian Dana Bank ganda pada pembatalan part:
     - Hapus duplikat ID mutasi bank.
     - Untuk tiap nota, total entri "Batal <part>" tidak boleh melebihi selisih
       (totalOut bank - total modal part aktif). Kelebihannya dibersihkan dari
       cache.bank maupun w.NavaBank agar saldo Dana Bank kembali akurat.
     - Tandai entri "Batal <part>" yang sah dengan isPartCancel = true supaya
       tidak mengurangi hitungan pelunasan part aktif di sumBankReturned/settleBankOnTaken.
  */
  function sanitizeBankAnomalies() {
    if (!cache || !Array.isArray(cache.bank)) return false;
    var changed = false;

    // 1. Deduplikasi ID mutasi bank & cashflow
    var seenBankIds = {};
    var dedupBank = [];
    cache.bank.forEach(function (b) {
      if (!b) { changed = true; return; }
      if (b.id) {
        if (seenBankIds[b.id]) { changed = true; return; }
        seenBankIds[b.id] = true;
      }
      dedupBank.push(b);
    });
    cache.bank = dedupBank;

    // 2. Per-order audit untuk "Batal <part>" yang ganda / tidak sinkron dengan parts aktif
    var activeCostByOrder = {};
    (cache.parts || []).forEach(function (p) {
      if (!p || !p.orderId) return;
      if (p.fundingSource === FUNDING_PART) {
        activeCostByOrder[p.orderId] = (activeCostByOrder[p.orderId] || 0) + (Number(p.capitalCost) || 0);
      }
    });

    var bankByOrder = {};
    cache.bank.forEach(function (b) {
      if (!b || !b.orderId || b.reversedAt) return;
      bankByOrder[b.orderId] = bankByOrder[b.orderId] || [];
      bankByOrder[b.orderId].push(b);
    });

    var toRemoveBankIds = {};
    Object.keys(bankByOrder).forEach(function (oid) {
      var list = bankByOrder[oid];
      var totalOut = 0;
      var cancelEntries = [];
      list.forEach(function (b) {
        if (b.moneyOut > 0) totalOut += (Number(b.moneyOut) || 0);
        if (b.moneyIn > 0 && isPartCancelEntry(b)) {
          if (!b.isPartCancel) {
            b.isPartCancel = true;
            changed = true;
          }
          cancelEntries.push(b);
        }
      });
      if (!cancelEntries.length) return;

      var activeCost = activeCostByOrder[oid] || 0;
      var maxCancelAllowed = Math.max(0, totalOut - activeCost);
      var cancelSum = cancelEntries.reduce(function (s, b) { return s + (Number(b.moneyIn) || 0); }, 0);

      if (cancelSum > maxCancelAllowed) {
        // Buang entri pembatalan berlebih dari yang terbaru
        var excess = cancelSum - maxCancelAllowed;
        cancelEntries.sort(function (a, b) {
          var aCan = String((a && a.id) || '').indexOf('bf-batal-part-') === 0 ? 1 : 0;
          var bCan = String((b && b.id) || '').indexOf('bf-batal-part-') === 0 ? 1 : 0;
          if (aCan !== bCan) return aCan - bCan;
          var ta = String(a.createdAt || a.entryDate || '');
          var tb = String(b.createdAt || b.entryDate || '');
          return tb.localeCompare(ta);
        });
        for (var i = 0; i < cancelEntries.length && excess > 0; i++) {
          var ce = cancelEntries[i];
          var val = Number(ce.moneyIn) || 0;
          if (val <= 0) continue;
          toRemoveBankIds[ce.id] = true;
          excess -= val;
          changed = true;
        }
      }
    });

    var removeKeys = Object.keys(toRemoveBankIds);
    if (removeKeys.length) {
      cache.bank = cache.bank.filter(function (b) { return !b || !toRemoveBankIds[b.id]; });
      removeKeys.forEach(function (bid) {
        recordDeletedId('deletedBankIds', bid);
        try {
          if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
            w.NavaBank.remove(bid);
          }
        } catch (eNb) {}
      });
    }

    return changed;
  }

  /*
     Migrasi data lama -> baru.

     Yang diubah:
       - status lama (Masuk/Proses/Menunggu Part/Selesai/Sudah Diambil/Batal)
         dipetakan ke 6 status baru. "Menunggu Part" tidak ada lagi, jadi
         ikut menjadi Progress (bisa diubah manual setelahnya).
       - jenis kunci layar "Pola" dihapus: tidak ada lagi di LOCK_TYPES, jadi
         nilainya tidak lagi bisa dipakai. Catatan yang tidak bisa dipetakan
         (mis. "Batal Diambil") menjadi Cancel — makna paling dekat.
       - status di luar daftar 6 (mis. hasil eksperimen sebelumnya) menjadi
         Nggandul supaya jelas perlu diperiksa, bukan hilang diam-diam.

     Mengembalikan true kalau ada yang berubah.
  */
  function migrate() {
    var changed = false;
    var orders = cache.orders || [];

    for (var i = 0; i < orders.length; i++) {
      var o = orders[i];

      // Status
      var s = o.serviceStatus;
      if (s && SERVICE_STATUSES.indexOf(s) < 0) {
        if (STATUS_MIGRATION[s]) o.serviceStatus = STATUS_MIGRATION[s];
        else if (s === 'Batal Diambil') o.serviceStatus = 'Cancel Diambil';
        else o.serviceStatus = NGGANDUL;
        changed = true;
      } else if (!s) {
        o.serviceStatus = INITIAL_STATUS;
        changed = true;
      }

      // Kunci pola: tidak berlaku lagi, dibuang supaya tidak menggantung.
      if (o.screenLockType && LOCK_TYPES.indexOf(o.screenLockType) < 0) {
        o.screenLockType = 'Tanpa Kunci';
        o.screenLockSecret = '';
        changed = true;
      }

      // Kolom baru (ditambahkan bertahap). Field lama TIDAK diubah — khusus
      // noteNumberRaw sengaja tidak disentuh supaya nomor nota yang sudah
      // terbit pada nota lama tetap sama seperti sebelumnya.
      if (o.intakeCondition == null) { o.intakeCondition = ''; changed = true; }
      // Nota lama bisa menyimpan teks "undefined"/"null" karena bug String()
      // di atas. Bereskan sekali di sini supaya tidak pernah ikut tercetak.
      if (o.intakeCondition === 'undefined' || o.intakeCondition === 'null') {
        o.intakeCondition = '';
        changed = true;
      }
      if (o.warrantyNote == null) { o.warrantyNote = null; changed = true; }
      // ID internal untuk dipakai pada catatan/journal supaya nota yang belum
      // punya nomor tetap punya pengenal. Hanya diisi kalau kosong; nota lama
      // yang sudah punya nomor tidak diberi ID tambahan agar tidak berubah.
      if (!o.internalRef && !o.noteNumberRaw) {
        o.internalRef = makeInternalRef();
        changed = true;
      }
    }
    return changed;
  }

  function save() {
    try { w.localStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) { /* penuh / diblokir */ }
    try {
      if (w.Sync && typeof w.Sync.schedulePush === 'function') {
        w.Sync.schedulePush();
      }
    } catch (eSync) {}
  }

  function uid(p) {
    return p + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function nowIso() { return new Date().toISOString(); }
  function pad4(n) { return String(n).padStart(4, '0'); }

  /* ------------------------------------------------------------
     Error (pola sama dengan server: punya .status supaya UI bisa
     membedakan pesan yang tampil vs. error server)
     ------------------------------------------------------------ */
  function LocalError(msg, status) {
    var e = new Error(msg);
    e.status = status || 400;
    e.local = true;
    return e;
  }
  function bad(msg) { return LocalError(msg, 400); }
  function notFound(msg) { return LocalError(msg || 'Data tidak ditemukan', 404); }

  /* ------------------------------------------------------------
     Hitungan turunan nota — salinan computeOrder() di server.
     ------------------------------------------------------------ */
  function computeOrder(o) {
    var parts = load().parts.filter(function (p) { return p.orderId === o.id; });
    var pays = load().payments.filter(function (p) { return p.orderId === o.id; });
    return computeWith(o, parts, pays);
  }

  function computeWith(o, parts, pays) {
    parts = Array.isArray(parts) ? parts : [];
    pays = Array.isArray(pays) ? pays : [];
    var totalPart = parts.reduce(function (s, p) { return s + (p.capitalCost || 0); }, 0);
    var paid = pays.reduce(function (s, p) { return s + (p.amount || 0); }, 0);
    var totalCost = o.totalCost || 0;

    // Rumus jasa: BIAYA dikurangi PART. Nilainya dipakai apa adanya (bisa
    // negatif bila modal part melebihi biaya) dan hanya diberi peringatan,
    // tanpa dijepit ke nol supaya angka di layar selalu sama dengan
    // pengurangan yang diminta.
    var serviceFee = totalCost - totalPart;
    var serviceFeeWarning = serviceFee < 0
      ? 'Total modal sparepart lebih besar dari total biaya — mohon periksa data' : null;

    var remaining = totalCost - paid;
    var overpaid = remaining < 0;

    // Status bayar diturunkan dari angka, tidak diisi bebas.
    var paymentStatus = 'Belum Bayar';
    if (paid > 0 && !overpaid) paymentStatus = (totalCost > 0 && paid < totalCost) ? 'DP' : 'Lunas';
    if (overpaid) paymentStatus = 'Lunas';

    var bankUsed = parts.filter(function (p) { return p.fundingSource === 'Dana Bank'; })
      .reduce(function (s, p) { return s + (p.capitalCost || 0); }, 0);
    var bankReturned = sumBankReturned(o.id);

    var wn = o.warrantyNote || null;
    // Nota LAMA (dari sebelum ada fitur nota garansi) sudah punya nomor di
    // kolom noteNumberRaw. Nomor itu dianggap sudah terbit supaya tidak
    // pernah berubah dan tidak pernah diterbitkan ulang.
    var nomor = wn && wn.number ? wn.number : (o.noteNumberRaw || null);
    var noteIssued = !!nomor;
    var issueBlock = null;
    if (!noteIssued) issueBlock = noteIssueBlockReasonRaw(o, remaining);

    var out = {
      id: o.id,
      // Nomor nota hanya ada setelah nota garansi diterbitkan. Sebelum itu
      // null — bukan "0000" — supaya tidak pernah terlihat seperti nomor
      // yang sudah terbit.
      noteNumber: noteIssued ? pad4(nomor) : null,
      noteNumberRaw: nomor,
      noteIssued: noteIssued,
      // ID internal selalu ada supaya nota bisa dirujuk sebelum ada nomor.
      internalRef: o.internalRef || null,
      // Alasan kenapa tombol "Terbitkan Nota Garansi" belum bisa dipakai.
      noteIssueBlock: issueBlock,
      canIssueNote: !noteIssued && !issueBlock,
      customerName: o.customerName,
      whatsapp: o.whatsapp,
      device: o.device,
      complaint: o.complaint,
      intakeCondition: o.intakeCondition || '',
      screenLockType: o.screenLockType,
      hasScreenLock: !!o.screenLockSecret,
      screenLockSecret: o.screenLockSecret || '',
      handling: o.handling,
      totalCost: totalCost,
      serviceStatus: o.serviceStatus,
      nggandulReason: o.nggandulReason || null,
      lastRevisionReason: o.lastRevisionReason || null,
      lastRevisionAt: o.lastRevisionAt || null,
      revisionHistory: Array.isArray(o.revisionHistory) ? o.revisionHistory.slice() : [],
      // Konfirmasi pelunasan (lihat confirmTaken). Berisi hanya setelah nota
      // ditutup jadi "Done Diambil"; dipakai untuk mengisi ulang form konfirmasi
      // supaya tidak perlu mengetik ulang.
      warranty: o.warranty || null,
      paymentMethod: o.paymentMethod || null,
      paymentStatus: paymentStatus,
      receivedAt: o.receivedAt,
      completedAt: o.completedAt,
      // Tanpa baris ini, computeOrder tidak pernah membawa tanggal
      // pengambilan ke objek nota, sehingga publicNoteFrom membaca
      // undefined dan halaman nota menulis "Belum diambil" untuk nota
      // yang sebenarnya sudah diambil.
      takenAt: o.takenAt || null,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      parts: parts.map(function (p) {
        return {
          id: p.id, partName: p.partName, capitalCost: p.capitalCost,
          fundingSource: p.fundingSource, createdAt: p.createdAt
        };
      }),
      payments: pays.map(function (p) {
        return {
          id: p.id, amount: p.amount, paymentType: p.paymentType,
          paidAt: p.paidAt, note: p.note,
          warranty: p.warranty || null,
          paymentMethod: p.paymentMethod || null,
          createdAt: p.createdAt
        };
      }),
      totalPart: totalPart,
      paid: paid,
      remaining: overpaid ? 0 : remaining,
      overpaidAmount: overpaid ? -remaining : 0,
      serviceFee: serviceFee,
      serviceFeeWarning: serviceFeeWarning,
      bankUsed: bankUsed,
      bankReturned: bankReturned
    };

    // Isi nota pelanggan disusun SETELAH objek selesai, dari objek itu
    // sendiri. Kalau publicNoteFrom() dipanggil dari dalam literal, ia akan
    // memanggil computeOrder() lagi dan keluarannya berputar tanpa henti.
    out.warrantyNote = noteIssued ? publicNoteFrom(out, wn) : null;
    return out;
  }

  /* ------------------------------------------------------------
     Nota servis
     ------------------------------------------------------------ */
  function nextNoteNumber() {
    var st = load().settings;
    st.noteCounter = (st.noteCounter || 0) + 1;
    return st.noteCounter;
  }

  /* ------------------------------------------------------------
     Nota garansi pelanggan
     ------------------------------------------------------------

     Alur nota dipisah menjadi dua tahap, supaya nota pelanggan tidak
     bocor ke publik sebelum pekerjaannya benar-benar selesai:

       1. Saat servis MASIH di meja (masuk / Progress) nota hanya punya
          ID INTERNAL. Belum ada nomor nota, belum ada link. Pelanggan
          tidak diberi apa-apa yang bisa disebarkan.
       2. Setelah pekerjaan Selesai dan pembayaran LUNAS, pemilik menekan
          "Terbitkan Nota Garansi". Barulah dibuat nomor nota urut,
          tanggal terbit, masa garansi, dan satu link nota.

     Catatan penting soal penomoran:
       - Nomor nota hanya dibuat saat nota diterbitkan. Nota lama yang
         sudah punya nomor TIDAK PERNAH diubah, jadi data sebelumnya tetap utuh.
       - Menerbitkan dua kali tidak menghasilkan dua nomor: nomor yang
         sudah terbit dipakai ulang. Ini yang membuat aman saat tombol
         ditekan berkali-kali atau saat koneksi terputus lalu diulang.

  */

  // ID internal untuk nota yang belum punya nomor nota. Sengaja memakai
  // awalan "TRK-" supaya jelas bedanya dari nomor nota pelanggan, dan
  // pakai huruf acak agar tidak meniru pola nomor nota.
  function makeInternalRef() {
    var ALPHABET = 'abcdefghjkmnpqrstvwxyz23456789';
    return 'TRK-' + randomChars(ALPHABET, 6).toUpperCase();
  }

  // Pengambil angka acak yang kuat (crypto bila ada, Math.random sebagai
  // cadangan). Dipakai untuk ID internal dan token link — keduanya yang
  // menentukan apakah nota bisa ditebak dari luar, jadi tidak boleh
  // bergantung pada satu sumber acak saja.
  function randomChars(alphabet, n) {
    var s = '';
    var i;
    try {
      if (w.crypto && w.crypto.getRandomValues) {
        var buf = new Uint32Array(n);
        w.crypto.getRandomValues(buf);
        for (i = 0; i < n; i++) s += alphabet[buf[i] % alphabet.length];
        return s;
      }
    } catch (e) { /* jatuh ke Math.random di bawah */ }
    for (i = 0; i < n; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
    return s;
  }

  function isUUID(str) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || '').trim());
  }

  // Token link nota pelanggan.
  // PENTING: Supabase tabel notas kolom token bertipe UUID (PostgreSQL uuid),
  // jadi token HARUS berupa format UUIDv4 valid agar tidak ditolak dengan
  // "invalid input syntax for type uuid" saat disimpan atau dibuka pelanggan.
  function makeNoteToken() {
    var h = '0123456789abcdef';
    var out = '';
    for (var i = 0; i < 36; i++) {
      if (i === 8 || i === 13 || i === 18 || i === 23) { out += '-'; continue; }
      if (i === 14) { out += '4'; continue; }
      if (i === 19) { out += h[(Math.floor(Math.random() * 4) + 8) % 16]; continue; }
      out += h.charAt(Math.floor(Math.random() * 16));
    }
    return out;
  }

  function addDaysIso(iso, days) {
    var d = new Date(iso);
    d.setDate(d.getDate() + days);
    return d.toISOString();
  }

  /*
     Urut stably untuk daftar nota.

     NoteNumberRaw bisa null (nota yang belum punya nomor garansi), jadi
     tidak bisa dihitung aritmetika. Urutan ditentukan dari tanggal masuk
     dulu, lalu nomor nota (yang sudah terbit lebih dulu di atas), lalu
     ID internal sebagai pemutus terakhir supaya urutannya tetap konsisten
     dan tidak berganti-ubah antar render.
  */
  function sortOrdersDesc(rows) {
    return rows.sort(function (a, b) {
      if (a.receivedAt < b.receivedAt) return 1;
      if (a.receivedAt > b.receivedAt) return -1;
      var an = a.noteNumberRaw == null ? Number.MAX_SAFE_INTEGER : a.noteNumberRaw;
      var bn = b.noteNumberRaw == null ? Number.MAX_SAFE_INTEGER : b.noteNumberRaw;
      if (an !== bn) return bn - an;
      return String(a.id) < String(b.id) ? 1 : String(a.id) > String(b.id) ? -1 : 0;
    });
  }

  // Referensi yang tampil di catatan internal (cashflow, Dana Bank, daftar).
  // Nomor nota kalau sudah terbit, kalau belum pakai ID internal supaya
  // baris jurnal tetap bisa dibaca. Menerima baris nota mentah maupun nota
  // yang sudah dihitung.
  function refOf(o) {
    if (!o) return '';
    if (o.noteNumberRaw) return pad4(o.noteNumberRaw);
    if (o.noteNumber) return o.noteNumber;
    return o.internalRef || o.id || '';
  }

  /*
     Syarat nota boleh diterbitkan: pekerjaan sudah Selesai (status Done /
     Done Diambil) DAN pembayaran sudah Lunas (sisa tagihan 0).

     Bentuk dua argumen supaya bisa dipakai baik dari baris nota mentah
     (untuk computeWith, sebelum `remaining` tersedia) maupun dari nota yang
     sudah dihitung.

     Dicek di mesin data, bukan hanya di layar, jadi tidak bisa dilewati
     dengan permintaan langsung ke API.
  */
  function noteIssueBlockReason(status, remaining) {
    if (!isDoneStatus(status)) {
      return 'Nota baru bisa diterbitkan setelah pekerjaan selesai (status Done). ' +
        'Status sekarang: ' + status + '.';
    }
    if (remaining > 0) {
      return 'Pembayaran belum lunas. Sisa tagihan: ' +
        remaining.toLocaleString('id-ID') + '.';
    }
    return null;
  }
  function noteIssueBlockReasonRaw(o, remaining) {
    return noteIssueBlockReason(o.serviceStatus, remaining);
  }

  /*
     Terbitkan nota garansi.

     Idempoten: kalau nota ini sudah punya nomor, nomor itu dikembalikan
     apa adanya. Tidak ada nomor kedua yang dibuat, tidak ada tanggal
     garansi yang digeser. Ini yang membuat aman terhadap penekanan
     tombol berkali-kali maupun pengulangan setelah koneksi terputus.

     Nomor nota diambil dari penghitung urut. Penghitung disimpan di
     localStorage bersama objek nota, jadi kalau aplikasi mati di tengah
     jalan nomor yang terlewat tidak akan dipakai ulang dan tidak akan ada
     dua nota dengan nomor sama.
  */
  function issueWarrantyNote(orderId, warranty) {
    var db = load();
    var row = db.orders.filter(function (x) { return x.id === orderId; })[0];
    if (!row) throw notFound('Nota tidak ditemukan');
    if (row.deletedAt) throw notFound('Nota sudah dihapus');

    // Sudah terbit? Pakai ulang, jangan buat baru. Nota lama yang sudah
    // punya nomor juga termasuk "sudah terbit" — nomornya tidak boleh
    // diganti dan tidak boleh dibuat nomor kedua.
    if (row.warrantyNote && row.warrantyNote.number) {
      if (warranty != null && warranty !== '') {
        var newDays = hariGaransi(warranty);
        var baseIssued = row.warrantyNote.issuedAt || nowIso();
        row.warrantyNote.warrantyDays = newDays;
        row.warrantyNote.warrantyUntil = newDays > 0 ? addDaysIso(baseIssued, newDays) : null;
        row.updatedAt = nowIso();
        save();
      }
      return { note: publicNote(row), reused: true };
    }
    if (row.noteNumberRaw) {
      // Nota lama: nomornya sudah ada sejak dulu, tapi nota garansi
      // (teranggal terbit + link) belum pernah dibuat untuknya. Ini bukan
      // kondisi "terbit ulang" — jawab apa adanya supaya tidak menyesatkan.
      throw bad('Nota ini sudah punya nomor (' + pad4(row.noteNumberRaw) +
        ') dari data sebelumnya, jadi tidak bisa diterbitkan ulang. ' +
        'Nomor nota lama tidak diubah.');
    }

    var order = computeOrder(row);
    var blocked = noteIssueBlockReason(order.serviceStatus, order.remaining);
    if (blocked) throw bad(blocked);

    var now = nowIso();
    var number = nextNoteNumber();

    row.warrantyNote = {
      number: number,
      issuedAt: now,
      // Garansi dibaca dari label yang dipilih, bukan angka tetap. Non garansi
      // berarti warrantyUntil null: nota dibuka selamanya, bukan kedaluwarsa.
      warrantyDays: hariGaransi(warranty),
      warrantyUntil: hariGaransi(warranty) > 0
        ? addDaysIso(now, hariGaransi(warranty)) : null,
      token: makeNoteToken(),
      revokedAt: null
    };
    // Nomor nota baru ikut tersimpan di kolom utama supaya pencarian dan
    // daftar tetap bisa memakai kolom yang sama seperti data lama.
    row.noteNumberRaw = number;
    row.updatedAt = now;
    save();

    return { note: publicNote(row), reused: false };
  }

  /*
     Cabut link nota garansi. Nota yang sudah terbit tidak dihapus dan
     nomornya tidak berubah — hanya link-nya yang tidak berlaku lagi,
     supaya pelanggan lama yang sudah menyimpan tautan tidak bisa membuka
     data yang tidak boleh dibuka.
  */
  function revokeWarrantyNote(orderId) {
    var row = load().orders.filter(function (x) { return x.id === orderId; })[0];
    if (!row) throw notFound('Nota tidak ditemukan');
    if (!row.warrantyNote || !row.warrantyNote.number) {
      throw bad('Nota garansi ini belum diterbitkan, jadi tidak ada link untuk dicabut.');
    }
    if (row.warrantyNote.revokedAt) {
      return { note: publicNote(row), alreadyRevoked: true };
    }
    row.warrantyNote.revokedAt = nowIso();
    row.updatedAt = row.warrantyNote.revokedAt;
    save();
    return { note: publicNote(row), alreadyRevoked: false };
  }

  /*
     Batalkan pencabutan. Nomor, tanggal terbit, dan masa garansi tidak
     disentuh — hanya tanda pencabutannya yang dihapus, jadi link yang
     sebelumnya tidak berlaku kembali bisa dibuka. Aman dipanggil berkali-
     kali: kalau nota tidak sedang dicabut, tidak terjadi apa-apa.
  */
  function unrevokeWarrantyNote(orderId) {
    var row = load().orders.filter(function (x) { return x.id === orderId; })[0];
    if (!row) throw notFound('Nota tidak ditemukan');
    if (!row.warrantyNote || !row.warrantyNote.number) {
      throw bad('Nota garansi ini belum diterbitkan.');
    }
    if (!row.warrantyNote.revokedAt) {
      return { note: publicNote(row), wasActive: true };
    }
    row.warrantyNote.revokedAt = null;
    row.updatedAt = nowIso();
    save();
    return { note: publicNote(row), wasActive: false };
  }

  /*
     Data nota yang dikirim ke publik.

     Ini satu-satunya tempat yang menyusun isi nota pelanggan, jadi
     alasan data mana yang boleh keluar bisa dijaga di satu titik.

     Yang SENGAJA tidak ikut: PIN/pola layar, nilai kunci, modal
     sparepart, sumber pendanaan, Dana Bank, catatan internal
     (nggandulReason), serta id internal. Pelanggan hanya perlu
     identitas, keluhan, penanganan, sparepart yang terpasang (namanya
     saja), total biaya, dan masa garansi.
  */
  /*
     Susun isi nota pelanggan.

     `order` adalah hasil computeOrder() dan `wn` adalah baris nota garansi
     mentahnya. Keduanya diberikan terpisah supaya fungsi ini tidak perlu
     memanggil computeOrder() lagi — computeWith() sudah memuat publicNote(),
     jadi memanggilnya dari dalam akan berputar tanpa henti.
  */
  function publicNoteFrom(order, wn) {
    if (!wn || !wn.number) return null;

    // Tanggal lunas = pembayaran terakhir yang membuat sisa tagihan 0.
    var pays = order.payments || [];
    var lastPay = null;
    for (var i = 0; i < pays.length; i++) {
      if (!lastPay || pays[i].paidAt > lastPay.paidAt) lastPay = pays[i];
    }
    var paidAt = order.remaining <= 0
      ? (lastPay ? lastPay.paidAt : order.updatedAt)
      : null;

    return {
      number: wn.number,
      numberLabel: pad4(wn.number),
      issuedAt: wn.issuedAt,
      warrantyDays: wn.warrantyDays,
      warrantyUntil: wn.warrantyUntil,
      takenAt: order.takenAt || null,
      // Metode pembayaran ikut ke nota sebagai bukti konkret untuk laporan
      // admin, bukan sekadar catatan di aplikasi.
      paymentMethod: order.paymentMethod || wn.paymentMethod || null,
      token: wn.token,
      revoked: !!wn.revokedAt,
      revokedAt: wn.revokedAt || null,
      // Identitas pelanggan & unit
      customerName: order.customerName,
      whatsapp: order.whatsapp,
      device: order.device,
      // Isi pekerjaan
      complaint: order.complaint,
      intakeCondition: order.intakeCondition || '',
      handling: order.handling || '',
      // Sparepart: NAMA SAJA. Modal dan sumber dananya tidak ikut.
      parts: (order.parts || []).map(function (p) { return p.partName; }),
      // Angka
      totalCost: order.totalCost,
      paidAt: paidAt,
      serviceStatus: order.serviceStatus,
      receivedAt: order.receivedAt
    };
  }

  // Bentuk yang menerima baris nota mentah (dipakai di luar computeWith).
  function publicNote(row) {
    return publicNoteFrom(computeOrder(row), row.warrantyNote);
  }

  /*
     Link nota mandiri (self-contained).

     Link-token hanya berlaku di perangkat tempat nota dibuat, karena
     isinya dibaca dari localStorage. Padahal nota garansi sering perlu
     dibuka dari HP lain, misalnya oleh pelanggan.

     Solusinya: data nota yang SUDAH disaring (lihat publicNoteFrom)
     dimasukkan ke dalam tautan itu sendiri, jadi halaman publik tidak
     perlu data dari perangkat mana pun. Yang masuk ke tautan persis
     field yang sudah diizinkan keluar - tidak ada PIN/pola layar,
     modal sparepart, Dana Bank, atau catatan internal, karena fungsi
     ini dibangun dari publicNote(), bukan dari baris nota mentah.

     Batasnya yang perlu diketahui: tautan mandiri tidak bisa dicabut,
     karena isinya ada di dalam tautan itu sendiri. Untuk kebutuhan
     pencabutan, link lokal (berbasis token) tetap disediakan.
  */
  var SN_V = 1;

  /* Versi tautan TANDA TERIMA (kuitansi penerimaan unit).
     Tanda terima terbit pada status Input — saat unit baru diterima dan
     belum dikerjakan. Nota garansi baru terbit pada status Done, jadi
     pelanggan butuh bukti penerimaan yang bisa dibuka lebih awal.

     Isinya sengaja dibuat terpisah dari nota garansi (kunci v = 'R1')
     supaya:
       1. Tautan lama (?s= dengan v = 1) tetap terbaca seperti biasa.
       2. Tanda terima tidak pernah membawa nomor garansi, masa garansi,
          atau status pembayaran — yang belum ada dan belum boleh keluar.
       3. Halaman nota bisa membedakan mana tanda terima dan mana nota,
          lalu menampilkan isi yang sesuai. */
  var RECEIPT_V = 'R1';

  /* Baca kembali tautan tanda terima. Kunci pendek dipakai supaya tautan
     tetap ringkas saat dikirim lewat WhatsApp. */
  function decodeReceipt(o) {
    function teks_(v) { return typeof v === 'string' ? v : (v == null ? '' : String(v)); }
    return {
      isReceipt: true,
      ref: teks_(o.r),
      customerName: teks_(o.c),
      whatsapp: teks_(o.p),
      device: teks_(o.d),
      complaint: teks_(o.k),
      intakeCondition: teks_(o.t),
      totalCost: Number(o.b) || 0,
      dp: Number(o.u) || 0,
      receivedAt: teks_(o.e),
      pusatTelp: teks_(o.x) || NOTA_TELP_PUSAT,
      usahaNama: teks_(o.y) || NOTA_NAMA_USAHA
    };
  }

  /* Susun tautan tanda terima dari nota. Tidak butuh nomor garansi, jadi
     bisa dipakai sejak status Input. Mengembalikan '' bila nota kosong. */
  function encodeReceipt(order) {
    if (!order || typeof order !== 'object') return '';
    var dpVal = Number(order.dp != null ? order.dp : order.paid) || 0;
    var ringkas = {
      v: RECEIPT_V,
      r: order.noteNumber ? ('#' + order.noteNumber) : (order.internalRef || ''),
      c: order.customerName || '',
      p: order.whatsapp || '',
      d: order.device || '',
      k: order.complaint || '',
      t: order.intakeCondition || '',
      b: Number(order.totalCost) || 0,
      u: dpVal,
      e: order.receivedAt || '',
      x: NOTA_TELP_PUSAT,
      y: NOTA_NAMA_USAHA
    };
    return b64urlEncode(JSON.stringify(ringkas));
  }

  /*
     Base64 tanpa bergantung pada btoa/atob.

     Halaman nota publik dipakai di browser (yang punya btoa), tapi mesin
     data ini juga dipakai di lingkungan uji yang tidak menyediakan fungsi
     global itu. Jadi implementasinya dibuat sendiri supaya hasil encode
     di satu tempat selalu bisa dibaca di tempat lain.
  */
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function utf8Bytes(str) {
    var bytes = [];
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) {
        bytes.push(c);
      } else if (c < 0x800) {
        bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        // Pasangan surrogate untuk karakter di luar BMP.
        var c2 = s.charCodeAt(i + 1);
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        i++;
        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
                   0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return bytes;
  }

  function bytesUtf8(bytes) {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var b0 = bytes[i++];
      var cp;
      if (b0 < 0x80) cp = b0;
      else if (b0 < 0xe0) cp = ((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f);
      else if (b0 < 0xf0) cp = ((b0 & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      else cp = ((b0 & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) |
               ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      if (cp > 0xffff) {
        cp -= 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      } else {
        out += String.fromCharCode(cp);
      }
    }
    return out;
  }

  function b64urlEncode(str) {
    var bytes = utf8Bytes(str);
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
      out += B64[b0 >> 2];
      out += B64[((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4)];
      out += b1 === undefined ? '=' : B64[((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6)];
      out += b2 === undefined ? '=' : B64[b2 & 63];
    }
    return out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64urlDecode(payload) {
    var s = String(payload || '').replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw bad('Tautan nota tidak terbaca');
    var bits = '';
    for (var i = 0; i < s.length; i++) {
      if (s.charAt(i) === '=') break;
      var v = B64.indexOf(s.charAt(i));
      if (v < 0) throw bad('Tautan nota tidak terbaca');
      bits += ('000000' + v.toString(2)).slice(-6);
    }
    var bytes = [];
    for (var j = 0; j + 8 <= bits.length; j += 8) {
      bytes.push(parseInt(bits.slice(j, j + 8), 2));
    }
    return bytesUtf8(bytes);
  }

  // Bentuk ringkas: kunci pendek supaya tautan tidak terlalu panjang saat
  // dikirim lewat WhatsApp. Daftar field di sini adalah satu-satunya data
  // yang boleh masuk tautan.
  function encodePublicNote(note) {
    if (!note || !note.number) return '';
    var ringkas = {
      v: SN_V,
      n: note.number,
      i: note.issuedAt,
      w: note.warrantyDays,
      u: note.warrantyUntil,
      c: note.customerName || '',
      p: note.whatsapp || '',
      d: note.device || '',
      k: note.complaint || '',
      t: note.intakeCondition || '',
      h: note.handling || '',
      s: (note.parts || []).slice(0, 40),
      b: note.totalCost || 0,
      a: note.paidAt || '',
      r: note.receivedAt || '',
      // g = tanggal pengambilan dan m = metode pembayaran. Dua kunci baru;
      // tautan lama yang tidak punya keduanya tetap terbaca, hanya kolomnya
      // yang kosong.
      g: note.takenAt || '',
      m: note.paymentMethod || '',
      // x = nomor pusat pengirim, y = nama usaha. Dua kunci baru supaya
      // pelanggan menghubungi nomor usaha yang tetap, bukan nomor admin
      // yang kebetulan mengirim tautan.
      x: NOTA_TELP_PUSAT,
      y: NOTA_NAMA_USAHA,
      // z = masa berlaku tautan. Tautan mengikuti masa garansi: lewat
      // tanggal ini halaman nota menolak dibuka. Non Garansi punya nilai
      // kosong sehingga tautan tidak pernah kedaluwarsa.
      z: note.warrantyUntil || ''
    };
    return b64urlEncode(JSON.stringify(ringkas));
  }

  function padEmpat(n) {
    var s = String(n);
    while (s.length < 4) s = '0' + s;
    return s;
  }

  // Baca kembali tautan mandiri. Field yang tidak dikenal diabaikan, dan
  // nilai yang bukan-teks dibuang supaya halaman publik tidak pernah
  // menampilkan objek mentah dari tautan.
  function decodePublicNote(payload) {
    var teks = b64urlDecode(payload);
    var o;
    try { o = JSON.parse(teks); } catch (e) { throw bad('Tautan nota tidak terbaca'); }
    if (!o || typeof o !== 'object') throw bad('Tautan nota tidak lengkap');

    // Tanda terima (status Input) dibaca dari tautan yang sama, hanya
    // beda kunci versi. Dipisahkan di sini supaya halaman nota tahu harus
    // menampilkan kuitansi penerimaan, bukan nota garansi.
    if (o.v === RECEIPT_V) return decodeReceipt(o);
    if (!o.n) throw bad('Tautan nota tidak lengkap');

    function teks_(v) { return typeof v === 'string' ? v : (v == null ? '' : String(v)); }
    var parts = Array.isArray(o.s)
      ? o.s.filter(function (x) { return typeof x === 'string'; }).slice(0, 40)
      : [];

    return {
      number: Number(o.n) || 0,
      numberLabel: padEmpat(Number(o.n) || 0),
      issuedAt: teks_(o.i),
      warrantyDays: Number(o.w) || 0,
      warrantyUntil: teks_(o.u),
      takenAt: teks_(o.g),
      // Kunci m = metode pembayaran. Tautan lama tidak punya kunci ini dan
      // tetap terbaca; kolomnya hanya kosong.
      paymentMethod: teks_(o.m),
      // x = nomor pusat, y = nama usaha, z = masa berlaku tautan.
      // Tautan lama tidak punya ketiganya. Nomor pusat memakai bawaan
      // supaya halaman lama tetap punya nomor untuk dihubungi.
      pusatTelp: teks_(o.x) || NOTA_TELP_PUSAT,
      usahaNama: teks_(o.y) || NOTA_NAMA_USAHA,
      linkUntil: teks_(o.z),
      // Tautan mandiri ikut menolak tampil setelah masa garansi habis.
      // CATATAN: ini hanya pagar di sisi perangkat. Nilainya ikut di dalam
      // tautan, jadi orang yang cerebro bisa mengubahnya. Penegakan
      // sesungguhnya ada di server: tautan bertoken dibaca dari Supabase
      // yang memeriksa expires_at dan tidak bisa direkayasa.
      expired: !!teks_(o.z) && new Date(teks_(o.z)).getTime() < Date.now(),
      // Tautan mandiri tidak punya token dan tidak bisa dicabut.
      token: '',
      revoked: false,
      revokedAt: null,
      customerName: teks_(o.c),
      whatsapp: teks_(o.p),
      device: teks_(o.d),
      complaint: teks_(o.k),
      intakeCondition: teks_(o.t),
      handling: teks_(o.h),
      parts: parts,
      totalCost: Number(o.b) || 0,
      paidAt: teks_(o.a),
      serviceStatus: 'Done Diambil',
      receivedAt: teks_(o.r)
    };
  }

  // Cari nota lewat token link-nya. Ini yang dipakai halaman nota publik.
  function getPublicNoteByToken(token) {
    var t = String(token || '').trim().toLowerCase();
    if (!t) throw notFound('Token nota tidak valid');
    var row = load().orders.filter(function (x) {
      if (!x.warrantyNote) return false;
      var tok = String(x.warrantyNote.token || '').toLowerCase();
      var leg = String(x.warrantyNote.legacyToken || '').toLowerCase();
      return tok === t || leg === t;
    })[0];
    if (!row) throw notFound('Nota tidak ditemukan. Link mungkin salah atau nota ini dibuat di perangkat lain.');
    return publicNote(row);
  }

  function migrateNonUuidTokens() {
    try {
      var db = load();
      var changed = false;
      (db.orders || []).forEach(function (o) {
        if (o.warrantyNote && o.warrantyNote.token && !isUUID(o.warrantyNote.token)) {
          o.warrantyNote.legacyToken = o.warrantyNote.token;
          o.warrantyNote.token = makeNoteToken();
          o.updatedAt = nowIso();
          changed = true;
          if (w.Supa && typeof w.Supa.antar === 'function') {
            try {
              w.Supa.antar('POST', '/api/mascim/services/' + o.id + '/confirm-taken', {}, { service: computeOrder(o) });
            } catch (eS) {}
          }
        }
      });
      if (changed) save();
    } catch (e) {
      console.warn('migrateNonUuidTokens warning:', e);
    }
  }

  function validateOrderInput(inp) {
    var name = String(inp.customer_name == null ? '' : inp.customer_name).trim();
    if (!name) throw bad('Nama pelanggan wajib diisi');
    if (name.length > 80) throw bad('Nama pelanggan terlalu panjang (maks 80)');

    var wa = String(inp.whatsapp == null ? '' : inp.whatsapp).trim().replace(/[\s-]/g, '');
    if (!wa) throw bad('Nomor WhatsApp wajib diisi');
    if (!/^(\+?62|0)\d{8,14}$/.test(wa)) throw bad('Nomor WhatsApp tidak valid (contoh: 081234567890)');

    var device = String(inp.device == null ? '' : inp.device).trim();
    if (!device) throw bad('Device wajib diisi');
    if (device.length > 60) throw bad('Device terlalu panjang (maks 60)');

    var complaint = String(inp.complaint == null ? '' : inp.complaint).trim();
    if (!complaint) throw bad('Kendala wajib diisi');
    if (complaint.length > 500) throw bad('Kendala terlalu panjang (maks 500)');

    // Kondisi & kelengkapan unit saat diterima. Boleh kosong (tidak wajib),
    // tapi kalau diisi tampil di nota pelanggan sebagai bukti serah terima.
    /* Dua-duanya bisa tidak dikirim klien. Tanpa cabang terakhir, String()
       mengubah undefined menjadi teks "undefined" dan kondisi unit di nota
       pelanggan berbunyi "undefined" — pernah terlihat di layar detail. */
    var intake = String(
      inp.intake_condition != null ? inp.intake_condition
        : (inp.intakeCondition != null ? inp.intakeCondition : '')
    ).trim();
    if (intake.length > 500) throw bad('Kondisi unit terlalu panjang (maks 500)');

    var lockType = LOCK_TYPES.indexOf(inp.screen_lock_type) >= 0 ? inp.screen_lock_type : 'Tanpa Kunci';
    var secret = '';
    if (lockType !== 'Tanpa Kunci') {
      secret = String(inp.screen_lock_secret == null ? '' : inp.screen_lock_secret).trim();
      if (!secret) throw bad('Kunci layar wajib diisi untuk jenis ' + lockType);
      if (lockType === 'Pola') {
        // Pola harus benar-benar hasil coretan, bukan teks bebas.
        if (!isPatternSecret(secret)) throw bad('Pola belum digambar. Ketuk area pola lalu tarik jarinya membentuk coretan.');
      } else if (lockType === 'PIN' && !/^\d{4,8}$/.test(secret)) {
        throw bad('PIN harus 4-8 angka');
      }
      if (secret.length > 400) throw bad('Kunci layar terlalu panjang');
    }

    var total = (inp.total_cost == null || inp.total_cost === '') ? 0 : Number(inp.total_cost);
    if (!Number.isInteger(total) || total < 0) throw bad('Total biaya harus angka bulat >= 0');

    // Status saat nota dibuat SELALU Progress, apa pun yang dikirim klien.
    // Status lain hanya boleh dipilih lewat perpindahan status setelah nota
    // tersimpan (setServiceStatus), jadi tidak bisa "dibuat jadi Done".
    var ss = INITIAL_STATUS;
    var ps = inp.payment_status || 'Belum Bayar';
    if (PAYMENT_STATUSES.indexOf(ps) < 0) throw bad('Status pembayaran tidak dikenal');

    var received = inp.received_at || nowIso();
    if (isNaN(Date.parse(received))) throw bad('Tanggal masuk tidak valid');

    return {
      customer_name: name,
      whatsapp: wa,
      device: device,
      complaint: complaint,
      intake_condition: intake,
      screen_lock_type: lockType,
      screen_lock_secret: secret,
      handling: String(inp.handling == null ? '' : inp.handling).trim().slice(0, 1000),
      total_cost: total,
      service_status: ss,
      payment_status: ps,
      received_at: new Date(received).toISOString()
    };
  }

  function createOrder(inp) {
    var db = load();
    var v = validateOrderInput(inp);

    if (inp.idem_key) {
      var dup = db.orders.filter(function (o) { return o.idemKey === inp.idem_key; })[0];
      if (dup) return computeOrder(dup);
    }

    var now = nowIso();
    var id = inp.id || uid('so');
    var o = {
      id: id,
      // Nomor nota sengaja KOSONG di sini. Nota pelanggan baru terbit
      // setelah pekerjaan selesai + lunas (lihat issueWarrantyNote).
      // Sampai saat itu nota hanya punya ID internal.
      noteNumberRaw: null,
      internalRef: makeInternalRef(),
      warrantyNote: null,
      intakeCondition: v.intake_condition,
      customerName: v.customer_name,
      whatsapp: v.whatsapp,
      device: v.device,
      complaint: v.complaint,
      screenLockType: v.screen_lock_type,
      // Kunci disimpan lokal (bukan dikirim apa adanya ke server) supaya
      // tetap ada nilainya di perangkat, tapi tidak pernah tampil lagi.
      screenLockSecret: v.screen_lock_secret,
      handling: v.handling,
      totalCost: v.total_cost,
      serviceStatus: v.service_status,
      receivedAt: v.received_at,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      idemKey: inp.idem_key || null
    };
    db.orders.push(o);
    save();

    if (Array.isArray(inp.parts)) {
      for (var i = 0; i < inp.parts.length; i++) {
        if (inp.parts[i] && inp.parts[i].part_name && Number(inp.parts[i].capital_cost) > 0) {
          addPart(id, inp.parts[i]);
        }
      }
    }

    if (inp.dp != null && Number(inp.dp) > 0) {
      var dpAmt = Number(inp.dp);
      o.dp = dpAmt;
      try {
        addPayment(id, {
          amount: dpAmt,
          payment_type: 'DP',
          payment_method: 'Cash',
          note: 'Uang Muka (DP)',
          idem_key: 'dp-init-' + id
        });
      } catch (eDp) {}
    }
    return computeOrder(o);
  }

  function getOrder(id) {
    var db = load();
    var o = db.orders.filter(function (x) { return x.id === id; })[0];
    var isDel = false;
    if (!o && db.deletedOrders) {
      o = db.deletedOrders.filter(function (x) { return x.id === id; })[0];
      if (o) isDel = true;
    }
    if (!o) throw notFound('Nota tidak ditemukan');
    if (o.deletedAt) isDel = true;
    var co = computeOrder(o);
    if (isDel) {
      co.isDeleted = true;
      co.serviceStatus = 'Terhapus';
      if (Array.isArray(o._parts) && (!co.parts || !co.parts.length)) {
        co.parts = o._parts.slice();
      }
      if (Array.isArray(o._payments) && (!co.payments || !co.payments.length)) {
        co.payments = o._payments.slice();
      }
    }
    return co;
  }

  function updateOrder(id, patch) {
    var db = load();
    var cur = db.orders.filter(function (x) { return x.id === id; })[0];
    if (!cur) throw notFound('Nota tidak ditemukan');
    if (cur.deletedAt) throw bad('Nota sudah dihapus');

    // Status tujuan: kalau klien mengirimkannya, pakai itu (harus sah);
    // kalau tidak, pertahankan status yang ada sekarang.
    var nextStatus = patch.service_status != null ? patch.service_status : cur.serviceStatus;
    if (SERVICE_STATUSES.indexOf(nextStatus) < 0) throw bad('Status servis tidak dikenal');

    // Gabungkan patch dengan data lama lalu validasi ulang supaya aturan
    // saat edit sama dengan saat membuat. Status TIDAK ikut divalidasi lewat
    // validateOrderInput (yang selalu memaksa Progress) karena di sini status
    // memang boleh diubah lewat form edit.
    var merged = validateOrderInput({
      customer_name: patch.customer_name != null ? patch.customer_name : cur.customerName,
      whatsapp: patch.whatsapp != null ? patch.whatsapp : cur.whatsapp,
      device: patch.device != null ? patch.device : cur.device,
      complaint: patch.complaint != null ? patch.complaint : cur.complaint,
      intake_condition: patch.intake_condition != null ? patch.intake_condition
        : (patch.intakeCondition != null ? patch.intakeCondition : cur.intakeCondition),
      screen_lock_type: patch.screen_lock_type != null ? patch.screen_lock_type : cur.screenLockType,
      // Kunci hanya berubah kalau klien memang mengirimkannya. Sebelumnya
      // kunci yang tidak disebut ikut menjadi string kosong, sehingga setiap
      // PATCH sebagian — misalnya hanya penanganan — menghapus kunci layar
      // yang sudah tersimpan lalu ditolak karena "kunci wajib diisi".
      screen_lock_secret: patch.screen_lock_secret != null ? patch.screen_lock_secret
        : (patch.screen_lock_type === 'Tanpa Kunci' ? '' : cur.screenLockSecret),
      handling: patch.handling != null ? patch.handling : cur.handling,
      total_cost: patch.total_cost != null ? patch.total_cost : cur.totalCost,
      // Status pembayaran lama harus bertahan kalau tidak dikirim ulang;
      // sebelumnya PATCH penanganan ikut mem resetting nota yang sudah lunas.
      payment_status: patch.payment_status != null ? patch.payment_status : cur.paymentStatus,
      received_at: patch.received_at != null ? patch.received_at : cur.receivedAt
    });

    // Kunci lama dibuang kalau jenisnya diubah ke "Tanpa Kunci".
    if (patch.screen_lock_type === 'Tanpa Kunci') cur.screenLockSecret = '';
    else cur.screenLockSecret = merged.screen_lock_secret;

    // Total biaya berubah = angka tagihan, sisa, dan jasa berubah, jadi status
    // lama tidak otomatis benar lagi -> tandai Nggandul supaya dikonfirmasi.
    var costChanged = merged.total_cost !== cur.totalCost;

    cur.customerName = merged.customer_name;
    cur.whatsapp = merged.whatsapp;
    cur.device = merged.device;
    cur.complaint = merged.complaint;
    cur.intakeCondition = merged.intake_condition;
    cur.screenLockType = merged.screen_lock_type;
    cur.handling = merged.handling;
    cur.totalCost = merged.total_cost;
    cur.receivedAt = merged.received_at;
    cur.updatedAt = nowIso();

    // Total biaya yang berubah membuat status lama meragukan — KECUALI
    // saat nota masih Progress. Di tahap itu status memang belum apa-apa,
    // dan koreksi biaya adalah hal yang wajar. Kalau ikut ditandai Nggandul,
    // setiap koreksi biaya saat teknisi masih menghitung akan merusak
    // alur status.
    var masihAwal = cur.serviceStatus === 'Progress';
    if (costChanged && patch.service_status == null && !masihAwal) {
      markNggandul(cur, 'Total biaya diubah menjadi ' + merged.total_cost.toLocaleString('id-ID') +
        ' — konfirmasi status');
    } else {
      cur.serviceStatus = nextStatus;
      cur.completedAt = isClosedStatus(nextStatus) ? (cur.completedAt || nowIso()) : null;
      if (nextStatus !== NGGANDUL) cur.nggandulReason = null;
    }

    if (Array.isArray(patch.parts) && patch.parts.length) {
      var existingParts = (db.parts || []).filter(function (p) { return p.orderId === id && !p.deletedAt; });
      if (!existingParts.length) {
        for (var pi = 0; pi < patch.parts.length; pi++) {
          if (patch.parts[pi] && patch.parts[pi].part_name && Number(patch.parts[pi].capital_cost) > 0) {
            addPart(id, patch.parts[pi]);
          }
        }
      }
    }

    if (patch.dp != null) {
      var newDp = Number(patch.dp) || 0;
      var curDpPayment = (db.payments || []).filter(function (x) {
        return x.orderId === id && x.paymentType === 'DP';
      })[0];
      if (curDpPayment) {
        if (newDp <= 0) {
          try { removePayment(curDpPayment.id); } catch (eRem) {}
        } else if (curDpPayment.amount !== newDp) {
          curDpPayment.amount = newDp;
          var cfDp = (db.cashflow || []).filter(function (x) {
            return x.orderId === id && x.entryType === 'DP';
          })[0];
          if (cfDp) cfDp.moneyIn = newDp;
        }
      } else if (newDp > 0) {
        try {
          addPayment(id, {
            amount: newDp,
            payment_type: 'DP',
            payment_method: 'Cash',
            note: 'Uang Muka (DP)',
            idem_key: 'dp-edit-' + id + '-' + newDp
          });
        } catch (eDp2) {}
      }
      cur.dp = newDp;
    }

    save();
    // Bila nota tetap berstatus Done setelah edit, jasanya bisa berubah —
    // catatannya di Project Nava ikut diperbarui (atau dibuang bila status
    // sudah tidak Done).
    syncJasaToNava(cur.id);
    return computeOrder(cur);
  }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function wibDateStr(raw) {
    if (!raw) return '';
    var s = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    var dt = new Date(s);
    if (isNaN(dt.getTime())) return s.slice(0, 10);
    // Konversi ke WIB (UTC+7) agar transaksi malam tidak bergeser tanggal
    var wib = new Date(dt.getTime() + 7 * 60 * 60 * 1000);
    return wib.getUTCFullYear() + '-' +
      String(wib.getUTCMonth() + 1).padStart(2, '0') + '-' +
      String(wib.getUTCDate()).padStart(2, '0');
  }

  function hasManualPartLossTx(txList, totalPart, txDate) {
    if (!Array.isArray(txList) || !(totalPart > 0) || !txDate) return false;
    for (var i = 0; i < txList.length; i++) {
      var t = txList[i];
      if (!t || t.deleted_at) continue;
      if (t.type !== 'out' || t.group !== 'Out Tak Terduga') continue;
      if (String(t.idem_key || '').indexOf('mascim-jasa:') === 0) continue;
      if (Math.round(Number(t.amount) || 0) !== totalPart) continue;
      if (String(t.transaction_date || '').slice(0, 10) !== txDate) continue;
      return true;
    }
    return false;
  }

  /*
     Catat jasa ke cashflow Project Nava secara otomatis.

     Jasa = Biaya - Part. Begitu garapan berstatus "Done Diambil"
     (pekerjaan selesai dan diserahkan ke pelanggan), jasanya otomatis masuk
     ke pencatatan arus kas Project Nava sebagai pemasukan kategori Income Ali > Service HP,
     dan otomatis memotong 10% Kas Wajib (5% Darurat + 5% Sedekah).

     PENTING: Status "Done" (pekerjaan selesai namun belum diambil pelanggan)
     BELUM boleh mencatat pemasukan ke Cashflow Alima dan BELUM boleh memotong 10% Kas Wajib.
     Pemasukan Cashflow Alima dan potongan 10% Kas Wajib HANYA boleh terjadi
     setelah status "Done Diambil".

     Aman diulang: transaksi dicari lewat idem_key yang diturunkan dari id nota.
     Jika status belum atau bukan "Done Diambil", transaksi lama (bila pernah ada)
     akan dibersihkan / dicabut agar cashflow dan kas wajib tetap akurat.
  */
  function syncJasaToNava(orderId) {
    var S = w.Store;
    if (!S || !S.Tx) return null; // Project Nava belum termuat

    // getOrder() sudah mengembalikan nota yang sudah dihitung.
    var order = getOrder(orderId);
    var idem = 'mascim-jasa:' + orderId;
    // Cari catatan jasa nota ini, termasuk yang pernah ditarik (soft delete).
    // Soft delete tidak hilang dari daftar, jadi harus dipulihkan kembali saat
    // jasanya tercatat lagi — kalau tidak, "create" akan mengira sudah ada
    // dan transaksinya tetap tersembunyi.
    var list = S.Tx.all();
    var lama = null, tercabut = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].idem_key === idem) {
        if (list[i].deleted_at) tercabut = list[i]; else lama = list[i];
        break;
      }
    }

    var jasa = Math.round(Number(order.serviceFee) || 0);
    var totalPart = Math.round(Number(order.totalPart) || 0);
    var totalCost = Math.round(Number(order.totalCost) || 0);
    var txDate = wibDateStr(order.takenAt || order.completedAt || order.paidAt) || todayStr();
    var coveredPartLoss = (jasa < 0 && totalCost > 0 && totalPart > 0 && hasManualPartLossTx(list, totalPart, txDate));

    // Belum selesai atau belum diambil pelanggan, atau selisih pas 0 (tanpa kompensasi rugi part):
    // jangan catat apa-apa, dan bersihkan catatan lama bila ada.
    // Pencatatan Cashflow Alima HANYA terjadi setelah status "Done Diambil".
    if (order.serviceStatus !== 'Done Diambil' || (jasa === 0 && !coveredPartLoss)) {
      var didRemove = false;
      if (lama) { S.Tx.remove(lama.id); didRemove = true; }
      else if (tercabut && !tercabut.deleted_at) { S.Tx.remove(tercabut.id); didRemove = true; }
      if (didRemove) {
        try {
          if (w.NavaBank && typeof w.NavaBank.syncAutoWajib === 'function') {
            w.NavaBank.syncAutoWajib(S.Tx.active());
          }
        } catch (eNb0) {}
        try {
          if (w.TxUI && typeof w.TxUI.render === 'function') w.TxUI.render();
        } catch (eRend0) {}
        try {
          if (w.Sync && typeof w.Sync.schedulePush === 'function') w.Sync.schedulePush();
        } catch (ePush0) {}
        return { removed: true, amount: 0 };
      }
      return null;
    }

    var payload;
    var recordedAmount;
    if (jasa > 0 || coveredPartLoss) {
      recordedAmount = coveredPartLoss ? totalCost : jasa;
      var posNote = 'Jasa Service HP — Nota ' + refOf(order) +
        (order.customerName ? ' — ' + order.customerName : '');
      payload = {
        type: 'in', group: 'Income Ali', sub: 'Service HP',
        amount: recordedAmount, date: txDate, note: posNote.slice(0, 200)
      };
    } else {
      // Minus pada pelunasan (modal sparepart melebihi total biaya) dan belum ada
      // pencatatan rugi sparepart manual di Out Tak Terduga pada tanggal yang sama:
      // catat ke Cashflow Alima sebagai pengeluaran "Out Tak Terduga".
      recordedAmount = jasa;
      var handlingTxt = String(order.handling || '').trim().replace(/\s+/g, ' ');
      var custTxt = String(order.customerName || '').trim().replace(/\s+/g, ' ');
      var minusNote = (handlingTxt || 'Minus Servis HP') +
        (custTxt ? ' — ' + custTxt : '') +
        ' (Nota ' + refOf(order) + ')';
      payload = {
        type: 'out', group: 'Out Tak Terduga', sub: null,
        amount: Math.abs(jasa), date: txDate, note: minusNote.slice(0, 200)
      };
    }

    var res = null;
    var didChange = false;
    if (lama) {
      if (lama.type === payload.type &&
          lama.amount === payload.amount &&
          lama.group === payload.group &&
          (lama.sub || null) === (payload.sub || null) &&
          lama.note === payload.note &&
          String(lama.transaction_date).slice(0, 10) === txDate) {
        res = { unchanged: true, amount: recordedAmount, id: lama.id };
      } else {
        S.Tx.update(lama.id, payload);
        didChange = true;
        res = { updated: true, amount: recordedAmount, id: lama.id };
      }
    } else if (tercabut) {
      S.Tx.restore(tercabut.id);
      S.Tx.update(tercabut.id, payload);
      didChange = true;
      res = { restored: true, amount: recordedAmount, id: tercabut.id };
    } else {
      var r = S.Tx.create(payload, idem);
      didChange = !r.duplicate;
      res = { created: !r.duplicate, duplicate: !!r.duplicate, amount: recordedAmount, id: r.tx && r.tx.id };
    }

    try {
      if (w.NavaBank && typeof w.NavaBank.syncAutoWajib === 'function') {
        w.NavaBank.syncAutoWajib(S.Tx.active());
      }
    } catch (eNb) {}
    try {
      if (w.TxUI && typeof w.TxUI.render === 'function') {
        w.TxUI.render();
      }
    } catch (eRend) {}
    if (didChange) {
      try {
        if (w.Sync && typeof w.Sync.schedulePush === 'function') w.Sync.schedulePush();
      } catch (ePush) {}
    }

    return res;
  }

  // Rekonsiliasi aman: pastikan setiap nota Done Diambil yang BELUM pernah punya
  // jejak mascim-jasa:* (aktif maupun soft-delete) tercatat di Cashflow Alima.
  // Tidak pernah menghidupkan ulang transaksi yang sengaja dihapus dan tidak
  // mengubah tanggal/nominal nota historis yang sudah tercatat.
  function reconcileMissingJasaToNava() {
    var S = w.Store;
    if (!S || !S.Tx || typeof S.Tx.all !== 'function') return 0;
    var db = load();
    if (!Array.isArray(db.orders) || !db.orders.length) return 0;
    var list = S.Tx.all();
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var k = list[i] && list[i].idem_key;
      if (k && String(k).indexOf('mascim-jasa:') === 0) seen[k] = true;
    }
    var fixed = 0;
    for (var j = 0; j < db.orders.length; j++) {
      var o = db.orders[j];
      if (!o || o.deletedAt || o.serviceStatus !== 'Done Diambil') continue;
      var idem = 'mascim-jasa:' + o.id;
      if (seen[idem]) continue;
      try {
        var r = syncJasaToNava(o.id);
        if (r && (r.created || r.updated || r.restored)) {
          seen[idem] = true;
          fixed++;
        }
      } catch (eRec) {}
    }
    return fixed;
  }

  /*
     Daftar status yang boleh dipilih dari status sekarang. Mengembalikan
     array baru supaya pemanggil tidak bisa mengubah daftar aslinya.
  */
  function nextStatuses(current) {
    return (STATUS_TRANS[current] || []).slice();
  }

  function setServiceStatus(id, status, meta) {
    if (SERVICE_STATUSES.indexOf(status) < 0) throw bad('Status servis tidak dikenal');
    meta = meta || {};
    var db = load();
    var o = db.orders.filter(function (x) { return x.id === id; })[0];
    if (!o) throw notFound('Nota tidak ditemukan');
    if (o.deletedAt) throw notFound('Nota sudah dihapus');
    // Hanya izinkan perpindahan status yang ada di tabel transisi, supaya
    // nota tidak bisa melompat (misal Progress langsung jadi "Done Diambil").
    // Memilih status yang sama bukan lompatan: itu diulang (idempoten),
    // jadi diperbolehkan tanpa efek samping.
    var prevStatus = o.serviceStatus;
    if (status !== prevStatus) {
      if (status === 'Return' && prevStatus !== 'Done Diambil') {
        throw bad('Status Return hanya dapat dipilih jika servis berstatus Done Diambil.');
      }
      var allowed = nextStatuses(prevStatus);
      if (allowed.indexOf(status) < 0) {
        throw bad(allowed.length
          ? 'Dari status "' + prevStatus + '" hanya bisa ke: ' + allowed.join(' atau ') + '.'
          : 'Status "' + prevStatus + '" sudah final dan tidak bisa diubah lagi.');
      }
    }

    // Pengembalian khusus dari Done Diambil -> Done untuk revisi nota:
    // wajib validasi PIN Owner (1234) dan alasan revisi yang wajib diisi.
    var isRevisionRevert = (prevStatus === 'Done Diambil' && status === 'Done');
    var revReason = '';
    if (isRevisionRevert) {
      if (!isLocalOwnerAuthorized(meta)) {
        throw bad('Verifikasi PIN Owner / sidik jari gagal untuk revisi nota.');
      }
      revReason = String(meta.reason != null ? meta.reason : '').trim();
      if (!revReason) {
        throw bad('Alasan revisi wajib diisi saat mengembalikan status ke Done.');
      }
    }

    var now = nowIso();
    // Status final (Done/Done Diambil/Cancel/Cancel Diambil) mengesahkan
    // waktu selesai; kembali ke Progress/Nggandul melepaskannya lagi.
    o.completedAt = isClosedStatus(status) ? (o.completedAt || now) : null;
    // Tanggal pengambilan dicatat saat status pertama kali jadi "Diambil".
    var diambil = status === 'Done Diambil' || status === 'Cancel Diambil';
    o.takenAt = diambil ? (o.takenAt || now) : null;
    o.serviceStatus = status;
    o.updatedAt = now;

    if (isRevisionRevert) {
      o.lastRevisionReason = revReason.slice(0, 300);
      o.lastRevisionAt = now;
      if (!Array.isArray(o.revisionHistory)) o.revisionHistory = [];
      o.revisionHistory.push({
        from: prevStatus,
        to: status,
        reason: o.lastRevisionReason,
        at: now
      });

      // 1. Batalkan pelunasan otomatis Dana Bank supaya modal kembali tertahan hingga revisi selesai.
      var autoSettled = db.bank.filter(function (b) {
        return b.orderId === id && !b.reversedAt && b.description && b.description.indexOf('Lunasi Dana Bank otomatis') >= 0;
      });
      autoSettled.forEach(function (b) {
        recordDeletedId('deletedBankIds', b.id);
        if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
          try { w.NavaBank.remove(b.id); } catch (eRem) {}
        }
      });
      db.bank = db.bank.filter(function (b) {
        return !(b.orderId === id && b.description && b.description.indexOf('Lunasi Dana Bank otomatis') >= 0);
      });

      // 2. Batalkan pembayaran pelunasan checkout (taken-lunas-*) beserta entri cashflow Mas Cim terkait
      //    agar nota dapat direvisi (nominal biaya, part, metode bayar, garansi) dan dilunasi ulang bersih.
      //    Pembayaran DP tetap dipertahankan bila ada.
      var removedPays = [];
      db.payments = db.payments.filter(function (p) {
        if (!p || p.orderId !== id) return true;
        var isCheckoutPay = !!(p.idemKey && String(p.idemKey).indexOf('taken-lunas-') === 0);
        if (!isCheckoutPay && p.paymentType !== 'DP' && o.takenAt == null) {
          // Legacy checkout without idemKey: hanya bila paymentType Pembayaran / Pelunasan
          if (p.paymentType === 'Pembayaran' || p.paymentType === 'Pembayaran Servis' || p.paymentType === 'Komisi' || p.paymentType === 'Pelunasan') {
            isCheckoutPay = true;
          }
        }
        if (isCheckoutPay) {
          removedPays.push(p);
          recordDeletedId('deletedPaymentIds', p.id);
          return false;
        }
        return true;
      });

      if (removedPays.length) {
        var removedPayIdSet = {};
        removedPays.forEach(function (rp) { if (rp.id) removedPayIdSet[rp.id] = true; });
        db.cashflow = db.cashflow.filter(function (c) {
          if (!c || c.orderId !== id) return true;
          if (c.paymentId && removedPayIdSet[c.paymentId]) {
            recordDeletedId('deletedCashflowIds', c.id);
            return false;
          }
          // Fallback untuk entri lama yang belum menyimpan paymentId
          var matchLegacyCf = removedPays.some(function (rp) {
            if ((c.entryType === 'Komisi' || c.entryType === 'Pembayaran Servis' || c.entryType === 'Pelunasan') && c.moneyIn === rp.amount) {
              var t1 = Date.parse(c.createdAt || c.entryDate || '');
              var t2 = Date.parse(rp.createdAt || rp.paidAt || '');
              return isFinite(t1) && isFinite(t2) && Math.abs(t1 - t2) < 15000;
            }
            return false;
          });
          if (matchLegacyCf) {
            recordDeletedId('deletedCashflowIds', c.id);
            return false;
          }
          return true;
        });
      }
    }

    // Barang yang sudah diambil = modal sparepart tidak lagi tertahan,
    // jadi sisa Dana Bank nota ini dilunasi otomatis.
    var settled = 0;
    if (status === 'Done Diambil') {
      settled = settleBankOnTaken(id);
    }
    save();
    // Jasa masuk ke cashflow Project Nava hanya saat Done Diambil; saat kembali ke
    // Done untuk revisi, syncJasaToNava otomatis mencabut jasa + 10% Kas Wajib sementara.
    var jasa = syncJasaToNava(id);
    var out = computeOrder(o);
    out.bankAutoSettled = settled;
    out.jasaToNava = jasa;
    return out;
  }

  /*
     Tandai nota sebagai Nggandul.

     Nggandul = gabungan Cancel, Progress, dan Done. Dipakai ketika data nota
     berubah sehingga status sebenarnya tidak lagi bisa dipastikan: misalnya
     modal part dihapus, pembayaran dibatalkan, atau total biaya diedit. Dana
     dan jasanya sudah berubah, jadi status lama bisa jadi tidak benar lagi;
     pemilik wajib memilih ulang statusnya.
  */
  function markNggandul(order, reason) {
    if (!order || order.deletedAt) return order;
    // Status final (Done/Cancel) tidak diubah diam-diam: kalau nota sudah
    // keluar dari meja, biarkan ownership-nya tetap jelas.
    if (isClosedStatus(order.serviceStatus)) return order;
    order.serviceStatus = NGGANDUL;
    order.completedAt = null;
    order.nggandulReason = reason || 'Data nota berubah, status perlu dikonfirmasi ulang';
    order.updatedAt = nowIso();
    return order;
  }

  function canDelete(id, opts) {
    opts = opts || {};
    var db = load();
    var o = getOrder(id); // pastikan ada
    if (o.serviceStatus !== 'Done Diambil' && o.serviceStatus !== 'Cancel Diambil') {
      return {
        allowed: false,
        reason: 'Hapus garapan hanya dapat dilakukan pada status Done Diambil atau Cancel Diambil.',
        payments: 0,
        bankEntries: 0,
        isFinalStatus: false
      };
    }
    var pays = db.payments.filter(function (p) { return p.orderId === id; }).length;
    var bank = db.bank.filter(function (b) { return b.orderId === id && !b.reversedAt; }).length;
    return {
      allowed: true,
      reason: null,
      payments: pays,
      bankEntries: bank,
      isFinalStatus: true
    };
  }

  /*
     Hapus nota dari tombol "Hapus" di dropdown status.
     Disimpan ke pool sementara "deletedOrders" agar bisa dipulihkan sewaktu-waktu.
  */
  function deleteOrder(id, opts) {
    opts = opts || {};
    var db = load();
    var o = db.orders.filter(function (x) { return x.id === id; })[0];
    if (!o) throw notFound('Nota tidak ditemukan');
    // Izinkan hapus jika status Done Diambil ATAU Cancel Diambil
    if (o.serviceStatus !== 'Done Diambil' && o.serviceStatus !== 'Cancel Diambil') {
      throw bad('Hapus garapan hanya diizinkan pada status Done Diambil atau Cancel Diambil.');
    }

    // Cabut nota garansi dulu supaya tautan pelanggan tidak hidup lagi saat terhapus
    if (o.warrantyNote && !o.warrantyNote.revokedAt) {
      o.warrantyNote.revokedAt = nowIso();
    }

    if (!Array.isArray(db.deletedOrders)) db.deletedOrders = [];

    // Kumpulkan relasi part, payment, bank, cashflow agar bisa dipulihkan kembali jika tidak sengaja terhapus
    var partsRel = db.parts.filter(function (p) { return p.orderId === id; });
    var paysRel = db.payments.filter(function (p) { return p.orderId === id; });
    var bankRel = db.bank.filter(function (b) { return b.orderId === id; });
    var cfRel = db.cashflow.filter(function (c) { return c.orderId === id; });

    var deletedSnapshot = Object.assign({}, o, {
      deletedAt: nowIso(),
      previousStatus: o.serviceStatus || 'Done Diambil',
      serviceStatus: 'Terhapus',
      _parts: partsRel,
      _payments: paysRel,
      _bank: bankRel,
      _cashflow: cfRel
    });

    // Masukkan ke pool sementara deletedOrders (hindari duplikat)
    db.deletedOrders = db.deletedOrders.filter(function (x) { return x.id !== id; });
    db.deletedOrders.push(deletedSnapshot);

    // Hapus dari orders aktif
    db.orders = db.orders.filter(function (x) { return x.id !== id; });
    db.payments = db.payments.filter(function (p) { return p.orderId !== id; });

    // Hapus mutasi bank terkait
    var toRemoveBank = db.bank.filter(function (b) { return b.orderId === id; });
    if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
      toRemoveBank.forEach(function (b) {
        try { w.NavaBank.remove(b.id); } catch (eRem) {}
      });
    }
    db.bank = db.bank.filter(function (b) { return b.orderId !== id; });
    db.parts = db.parts.filter(function (p) { return p.orderId !== id; });
    db.cashflow = db.cashflow.filter(function (c) { return c.orderId !== id; });

    // Hapus transaksi jasa di Cashflow Alima jika ada
    try {
      if (w.Store && w.Store.Tx && typeof w.Store.Tx.all === 'function') {
        var allTxs = w.Store.Tx.all();
        var syncTx = allTxs.find(function (t) { return t.idem_key === 'mascim-jasa:' + id; });
        if (syncTx && typeof w.Store.Tx.remove === 'function') {
          w.Store.Tx.remove(syncTx.id);
        }
      }
    } catch (eTx) {}

    // Catat ID nota yang dihapus agar tidak bentrok saat sinkronisasi cloud
    db.deletedOrderIds = db.deletedOrderIds || [];
    if (db.deletedOrderIds.indexOf(id) === -1) {
      db.deletedOrderIds.push(id);
    }
    if (!db.settings) db.settings = {};
    db.settings.seeded = true;

    save();
    if (w.Sync && typeof w.Sync.schedulePush === 'function') {
      w.Sync.schedulePush();
    }
    return { ok: true, hard: false, pooled: true };
  }

  /*
     Memulihkan nota dari pool sementara "Nota Terhapus".
     Mengembalikan nota ke daftar orders aktif beserta relasi part, payment, bank, dan cashflow.
  */
  function restoreOrder(id) {
    var db = load();
    if (!Array.isArray(db.deletedOrders)) db.deletedOrders = [];
    var o = db.deletedOrders.filter(function (x) { return x.id === id; })[0];
    if (!o) {
      o = db.orders.filter(function (x) { return x.id === id; })[0];
    }
    if (!o) throw notFound('Nota tidak ditemukan di pool terhapus');

    // Hapus status terhapus
    o.deletedAt = null;
    o.serviceStatus = o.previousStatus || 'Done Diambil';

    // Kembalikan parts jika ada
    if (Array.isArray(o._parts) && o._parts.length) {
      o._parts.forEach(function (p) {
        if (!db.parts.some(function (ep) { return ep.id === p.id; })) {
          db.parts.push(p);
        }
      });
    }
    // Kembalikan payments jika ada
    if (Array.isArray(o._payments) && o._payments.length) {
      o._payments.forEach(function (pay) {
        if (!db.payments.some(function (epay) { return epay.id === pay.id; })) {
          db.payments.push(pay);
        }
      });
    }
    // Kembalikan bank jika ada
    if (Array.isArray(o._bank) && o._bank.length) {
      o._bank.forEach(function (b) {
        if (!db.bank.some(function (eb) { return eb.id === b.id; })) {
          db.bank.push(b);
        }
      });
    }
    // Kembalikan cashflow jika ada
    if (Array.isArray(o._cashflow) && o._cashflow.length) {
      o._cashflow.forEach(function (cf) {
        if (!db.cashflow.some(function (ecf) { return ecf.id === cf.id; })) {
          db.cashflow.push(cf);
        }
      });
    }

    // Cabut pencabutan nota garansi jika ada
    if (o.warrantyNote && o.warrantyNote.revokedAt) {
      o.warrantyNote.revokedAt = null;
    }

    // Masukkan kembali ke db.orders
    db.orders = db.orders.filter(function (x) { return x.id !== id; });
    var cleanOrder = Object.assign({}, o);
    delete cleanOrder._parts;
    delete cleanOrder._payments;
    delete cleanOrder._bank;
    delete cleanOrder._cashflow;
    delete cleanOrder.previousStatus;
    db.orders.push(cleanOrder);

    // Hapus dari deletedOrders
    db.deletedOrders = db.deletedOrders.filter(function (x) { return x.id !== id; });

    // Hapus dari tombstone agar sinkronisasi cloud ikut memulihkannya
    db.deletedOrderIds = (db.deletedOrderIds || []).filter(function (x) { return x !== id; });
    if (Array.isArray(o._parts) && o._parts.length && Array.isArray(db.deletedPartIds)) {
      var rpSet = {}; o._parts.forEach(function (p) { if (p && p.id) rpSet[p.id] = true; });
      db.deletedPartIds = db.deletedPartIds.filter(function (x) { return !rpSet[x]; });
    }
    if (Array.isArray(o._payments) && o._payments.length && Array.isArray(db.deletedPaymentIds)) {
      var rpaySet = {}; o._payments.forEach(function (p) { if (p && p.id) rpaySet[p.id] = true; });
      db.deletedPaymentIds = db.deletedPaymentIds.filter(function (x) { return !rpaySet[x]; });
    }
    if (Array.isArray(o._bank) && o._bank.length && Array.isArray(db.deletedBankIds)) {
      var rbSet = {}; o._bank.forEach(function (b) { if (b && b.id) rbSet[b.id] = true; });
      db.deletedBankIds = db.deletedBankIds.filter(function (x) { return !rbSet[x]; });
    }
    if (Array.isArray(o._cashflow) && o._cashflow.length && Array.isArray(db.deletedCashflowIds)) {
      var rcfSet = {}; o._cashflow.forEach(function (c) { if (c && c.id) rcfSet[c.id] = true; });
      db.deletedCashflowIds = db.deletedCashflowIds.filter(function (x) { return !rcfSet[x]; });
    }

    save();

    // Pulihkan mutasi bank ke NavaBank jika ada
    try {
      syncExistingBankEntriesToNava();
    } catch (eBankSync) {}

    // Pulihkan setoran jasa ke Cashflow Alima & Kas Wajib jika status selesai/diambil
    try {
      if (cleanOrder.serviceStatus === 'Done Diambil' || isDoneStatus(cleanOrder.serviceStatus)) {
        syncJasaToNava(id);
      }
    } catch (eJasaSync) {}

    if (w.TxUI && typeof w.TxUI.render === 'function') {
      try { w.TxUI.render(); } catch (errTx) {}
    }

    if (w.Sync && typeof w.Sync.schedulePush === 'function') {
      w.Sync.schedulePush();
    }
    return computeOrder(cleanOrder);
  }

  /* ------------------------------------------------------------
     Sparepart
     ------------------------------------------------------------ */
  function addPart(orderId, p) {
    var db = load();
    var order = db.orders.filter(function (x) { return x.id === orderId; })[0];
    if (!order || order.deletedAt) throw notFound('Nota tidak ditemukan');

    var name = String(p.part_name == null ? '' : p.part_name).trim();
    if (!name) throw bad('Nama part wajib diisi');
    var cost = Number(p.capital_cost);
    if (!Number.isInteger(cost) || cost < 0) throw bad('Modal part harus angka bulat >= 0');
    // Sparepart SELALU memakai Dana Bank; kolom funding tidak lagi dipakai.
    var fund = FUNDING_PART;
    if (cost === 0) throw bad('Modal part harus lebih dari 0 karena sparepart memakai Dana Bank');

    var now = nowIso();
    var id = p.id || uid('sp');
    // TERAPAN BARU: status "Cancel Diambil" tidak menciptakan arus kas baru
    var isCancelDiambil = (order.serviceStatus === 'Cancel Diambil');
    db.parts.push({
      id: id, orderId: orderId, partName: name, capitalCost: cost,
      fundingSource: fund, createdAt: now
    });
    // Hanya buat entry cashflow bila status BUKAN Cancel Diambil
    if (!isCancelDiambil) {
      // Modal part otomatis jadi pengeluaran cashflow.
      addCashflowEntry({
        orderId: orderId, entryType: 'Sparepart',
        description: name + ' — nota ' + refOf(order),
        moneyIn: 0, moneyOut: cost, entryDate: now
      });
    }
    if (fund === 'Dana Bank' && cost > 0 && !isCancelDiambil) {
      addBankEntry({
        orderId: orderId, description: 'Beli ' + name + ' — nota ' + refOf(order),
        moneyIn: 0, moneyOut: cost, entryDate: now
      });
    }
    order.updatedAt = now;
    save();
    // Kalau nota sudah Done, jasa ikut turun karena modal part bertambah —
    // perbarui catatan jasanya di Project Nava.
    if (isDoneStatus(order.serviceStatus)) syncJasaToNava(orderId);
    return computeOrder(order);
  }

  function removePart(partId) {
    var db = load();
    var p = db.parts.filter(function (x) { return x.id === partId; })[0];
    if (!p) throw notFound('Part tidak ditemukan');
    var order = db.orders.filter(function (x) { return x.id === p.orderId; })[0];
    if (!order) throw notFound('Nota tidak ditemukan');

    // Larang hapus part jika nota sudah berstatus diambil final atau sudah punya
    // pelunasan non-DP. Jika hanya ada DP (atau masih Progress / Done / Return),
    // hapus part tetap aman karena tidak mengubah pembayaran pelanggan.
    if (order.serviceStatus === 'Done Diambil' || order.serviceStatus === 'Cancel Diambil' || order.serviceStatus === 'Return Diambil') {
      throw bad('Nota sudah berstatus "' + order.serviceStatus + '". Kembalikan ke Done (revisi nota) jika ingin mengubah sparepart.');
    }
    var nonDpPays = db.payments.filter(function (x) {
      return x.orderId === order.id && x.paymentType !== 'DP';
    }).length;
    if (nonDpPays > 0) throw bad('Nota sudah punya pembayaran pelunasan. Koreksi lewat reversal agar riwayat uang tetap benar.');

    var now = nowIso();
    db.parts = db.parts.filter(function (x) { return x.id !== partId; });
    recordDeletedId('deletedPartIds', partId);

    // Bersihkan sisa entri batal-part lama bila ada
    var cfBatalId = 'cf-batal-part-' + partId;
    var bfBatalId = 'bf-batal-part-' + partId;
    db.cashflow = db.cashflow.filter(function (c) {
      if (c && c.id === cfBatalId) {
        recordDeletedId('deletedCashflowIds', c.id);
        return false;
      }
      return true;
    });
    db.bank = db.bank.filter(function (b) {
      if (b && (b.id === bfBatalId || (b.partId && b.partId === partId))) {
        recordDeletedId('deletedBankIds', b.id);
        if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
          try { w.NavaBank.remove(b.id); } catch (eNbOld) {}
        }
        return false;
      }
      return true;
    });
    if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
      try { w.NavaBank.remove(bfBatalId); } catch (eNbOld2) {}
    }

    // Cabut langsung entri Sparepart di Mas Cim Cashflow (tanpa menciptakan entri Koreksi)
    if (p.capitalCost > 0) {
      var candCfs = db.cashflow.filter(function (c) {
        if (!c || c.orderId !== order.id || (c.entryType !== 'Sparepart' && c.entryType !== 'Modal Sparepart')) return false;
        if (c.moneyOut !== p.capitalCost) return false;
        if (p.partName && String(c.description || '').indexOf(p.partName) === 0) return true;
        return false;
      });
      if (!candCfs.length) {
        candCfs = db.cashflow.filter(function (c) {
          return c && c.orderId === order.id && (c.entryType === 'Sparepart' || c.entryType === 'Modal Sparepart') && c.moneyOut === p.capitalCost;
        });
      }
      var matchedCf = null;
      if (candCfs.length === 1) {
        matchedCf = candCfs[0];
      } else if (candCfs.length > 1) {
        var pTsCf = Date.parse(p.createdAt || '');
        if (isFinite(pTsCf)) {
          candCfs.sort(function (a, b) {
            return Math.abs(Date.parse(a.createdAt || a.entryDate || '') - pTsCf) -
                   Math.abs(Date.parse(b.createdAt || b.entryDate || '') - pTsCf);
          });
        }
        matchedCf = candCfs[0];
      }
      if (matchedCf) {
        db.cashflow = db.cashflow.filter(function (c) { return c && c.id !== matchedCf.id; });
        recordDeletedId('deletedCashflowIds', matchedCf.id);
      }
    }

    // Cabut langsung mutasi Beli Part di Dana Bank (tanpa memicu pengembalian ganda)
    if (p.fundingSource === 'Dana Bank' && p.capitalCost > 0) {
      var expBankDesc = 'Beli ' + p.partName + ' — nota ' + refOf(order);
      var candBanks = db.bank.filter(function (b) {
        if (!b || b.reversedAt || b.moneyOut !== p.capitalCost) return false;
        if (b.orderId !== order.id) return false;
        if (b.description === expBankDesc) return true;
        if (p.partName && String(b.description || '').indexOf(p.partName) >= 0) return true;
        return false;
      });
      if (!candBanks.length) {
        candBanks = db.bank.filter(function (b) {
          return b && !b.reversedAt && b.orderId === order.id && b.moneyOut === p.capitalCost;
        });
      }
      var matchedBank = null;
      if (candBanks.length === 1) {
        matchedBank = candBanks[0];
      } else if (candBanks.length > 1) {
        var pTsBk = Date.parse(p.createdAt || '');
        if (isFinite(pTsBk)) {
          candBanks.sort(function (a, b) {
            return Math.abs(Date.parse(a.createdAt || a.entryDate || '') - pTsBk) -
                   Math.abs(Date.parse(b.createdAt || b.entryDate || '') - pTsBk);
          });
        }
        matchedBank = candBanks[0];
      }
      if (matchedBank) {
        db.bank = db.bank.filter(function (b) { return b && b.id !== matchedBank.id; });
        recordDeletedId('deletedBankIds', matchedBank.id);
        if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
          try { w.NavaBank.remove(matchedBank.id); } catch (eNbRem) {}
        }
      }

      // Pastikan total pengembalian Dana Bank tidak melebihi sisa modal part aktif
      var remUsed = db.parts.filter(function (x) {
        return x && x.orderId === order.id && x.fundingSource === FUNDING_PART;
      }).reduce(function (s, x) { return s + (x.capitalCost || 0); }, 0);
      var curRet = db.bank.filter(function (b) {
        return b && b.orderId === order.id && !b.reversedAt && !isPartCancelEntry(b);
      }).reduce(function (s, b) { return s + (b.moneyIn || 0); }, 0);
      if (curRet > remUsed) {
        var exRet = curRet - remUsed;
        for (var bi = db.bank.length - 1; bi >= 0 && exRet > 0; bi--) {
          var br = db.bank[bi];
          if (!br || br.orderId !== order.id || br.reversedAt || isPartCancelEntry(br) || !(br.moneyIn > 0)) continue;
          if (br.moneyIn <= exRet) {
            exRet -= br.moneyIn;
            db.bank.splice(bi, 1);
            recordDeletedId('deletedBankIds', br.id);
            if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
              try { w.NavaBank.remove(br.id); } catch (eNbR2) {}
            }
          } else {
            br.moneyIn -= exRet;
            exRet = 0;
            if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
              try { w.NavaBank.remove(br.id); } catch (eNbR3) {}
            }
            if (w.NavaBank && typeof w.NavaBank.add === 'function' && br.moneyIn > 0) {
              try {
                w.NavaBank.add({
                  id: br.id,
                  description: br.description,
                  moneyIn: br.moneyIn,
                  moneyOut: 0,
                  date: String(br.entryDate || now).slice(0, 10),
                  fund: 'darurat',
                  kind: 'sparepart',
                  isReturn: true
                });
              } catch (eNbR4) {}
            }
          }
        }
      }
    }
    // Saat masih Progress atau Done (revisi nota), jasa memang sedang disesuaikan —
    // tidak perlu memaksa menjadi Nggandul.
    if (order.serviceStatus !== 'Progress' && order.serviceStatus !== 'Done' && order.serviceStatus !== 'Return') {
      markNggandul(order, 'Modal part "' + p.partName + '" dihapus, jasa berubah — konfirmasi status');
    } else {
      order.updatedAt = now;
    }
    save();
    syncJasaToNava(order.id);
    return computeOrder(order);
  }

  /* ------------------------------------------------------------
     Pembayaran
     ------------------------------------------------------------ */
  function addPayment(orderId, p) {
    var db = load();
    var order = getOrder(orderId); // sudah dihitung (paid/remaining valid)
    var isDp = p.payment_type === 'DP' || p.paymentType === 'DP';

    // Pembayaran selain DP hanya sah saat status "Done" (atau dari confirmTaken
    // untuk status Return / Nggandul yang menuju Done Diambil).
    var allowConfirmStatus = p._allowFromConfirm &&
      (order.serviceStatus === 'Done' || order.serviceStatus === 'Return' || order.serviceStatus === 'Nggandul');
    if (!isDp && !allowConfirmStatus && isPayLocked(order.serviceStatus)) {
      throw bad(order.serviceStatus === 'Done'
        ? 'Tidak bisa menambah pembayaran lagi.'
        : 'Pembayaran hanya bisa dicatat saat status Done. ' +
          'Status nota sekarang: ' + order.serviceStatus + '.');
    }

    if (p.idem_key) {
      var dup = db.payments.filter(function (x) { return x.idemKey === p.idem_key; })[0];
      if (dup) return order; // klik ganda = diam-diam
    }

    var amount = Number(p.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw bad('Nominal pembayaran harus angka bulat > 0');
    var totalCost = order.totalCost;
    if (totalCost > 0) {
      var after = order.paid + amount;
      if (after > totalCost && !p.allow_overpay) {
        throw bad('Pembayaran melebihi sisa tagihan. Sisa saat ini ' + order.remaining +
          '. Sisa setelah ini ' + (totalCost - after) + '. Set allow_overpay hanya bila memang refund/koreksi.');
      }
    }
    var type = isDp ? 'DP' : (order.paid > 0 ? 'Pelunasan' : 'Pembayaran Servis');
    var now = nowIso();
    var paidAt = p.paid_at ? new Date(p.paid_at).toISOString() : now;
    if (isNaN(Date.parse(paidAt))) throw bad('Tanggal bayar tidak valid');

    // Garansi & metode pembayaran. Terima kedua konvensi nama field
    // (warranty/payment_method dan paymentMethod) supaya tidak rapuh, tapi
    // nilainya tetap divalidasi terhadap daftar yang sah.
    var warranty = normOpt(p.warranty, WARRANTY_OPTIONS, 'Garansi');
    var payMethod = normOpt(p.payment_method != null ? p.payment_method : p.paymentMethod,
      PAYMENT_METHODS, 'Metode pembayaran');
    if (!payMethod && isDp) payMethod = 'Cash';

    var payId = p.id || uid('pay');
    db.payments.push({
      id: payId, orderId: orderId, amount: amount, paymentType: type,
      paidAt: paidAt, note: String(p.note == null ? '' : p.note).slice(0, 200),
      warranty: warranty,
      paymentMethod: payMethod,
      idemKey: p.idem_key || null, createdAt: now
    });
    addCashflowEntry({
      orderId: orderId, paymentId: payId, entryType: type === 'DP' ? 'DP' : 'Komisi',
      description: (type === 'DP' ? 'DP Nota ' : 'Nota ') + refOf(order) + ' — ' + order.customerName,
      moneyIn: amount, moneyOut: 0, entryDate: paidAt
    });
    var row = db.orders.filter(function (x) { return x.id === orderId; })[0];
    row.updatedAt = now;
    save();

    // Pelunasan penuh: modal sparepart (Dana Bank) tidak lagi tertahan, jadi
    // sisa Dana Bank nota ini dilunasi otomatis. Idempoten — kalau sisa 0
    // tidak terjadi apa-apa. Dipicu pembayaran penuh, bukan hanya "diambil".
    var afterPaid = order.paid + amount;
    var fullyPaid = order.totalCost > 0 && afterPaid >= order.totalCost;
    if (fullyPaid) settleBankOnTaken(orderId);

    // Catatan: pelunasan penuh TIDAK lagi otomatis menutup nota jadi
    // "Done Diambil". Sesuai permintaan, konfirmasi garansi & metode
    // pembayaran harus dilakukan lebih dulu — jadi pelunasan hanya membuat
    // nota siap dikonfirmasi (lihat confirmTaken).
    var out = computeOrder(row);
    if (fullyPaid) out.bankAutoSettled = true;
    return out;
  }

  /*
     Konfirmasi pelunasan: step terakhir sebelum nota jadi "Done Diambil".

     Urutannya disengaja — pelunasan dulu, baru konfirmasi garansi & metode
     pembayaran, baru baru status ditutup jadi "Done Diambil". Jadi garansi
     dan metode pembayaran tidak pernah dilewati begitu saja.

     Aturan ditegakkan di mesin data:
       - hanya dari status "Done"
       - hanya kalau sisa tagihan sudah 0 (lunas)
       - garansi & metode wajib diisi dan harus dari daftar yang sah
  */
  function confirmTaken(orderId, p) {
    var db = load();
    var order = getOrder(orderId);
    p = p || {};

    if (order.serviceStatus !== 'Done' && order.serviceStatus !== 'Return' && order.serviceStatus !== 'Nggandul') {
      throw bad('Konfirmasi hanya bisa saat status Done, Return, atau Nggandul. Status nota sekarang: ' +
        order.serviceStatus + '.');
    }
    if (!((order.handling || '') + '').trim()) {
      throw bad('Penanganan wajib diisi lebih dulu sebelum nota ditutup.');
    }

    var warranty = normOpt(p.warranty, WARRANTY_OPTIONS, 'Garansi');
    if (!warranty) throw bad('Pilih garansi lebih dulu (7 Hari, 30 Hari, 60 Hari, atau Non Garansi).');
    var payMethod = normOpt(
      p.payment_method != null ? p.payment_method : p.paymentMethod,
      PAYMENT_METHODS, 'Metode pembayaran');
    if (!payMethod) throw bad('Pilih metode pembayaran lebih dulu (Cash, QRIS, Transfer Bank, atau Cash + QRIS/TF).');

    var rowPre = db.orders.filter(function (x) { return x.id === orderId; })[0];
    var revNonce = (rowPre && Array.isArray(rowPre.revisionHistory)) ? rowPre.revisionHistory.length : 0;

    // Lunasi sisa tagihan dengan metode yang dipilih saat unit diambil.
    // Idempoten per siklus revisi agar revisi nota tidak terblokir oleh idem_key lama.
    if (order.remaining > 0) {
      try {
        if (payMethod === 'Cash + QRIS/TF' && p.cash_amount != null && p.qris_amount != null) {
          var cAmt = Number(p.cash_amount) || 0;
          var qAmt = Number(p.qris_amount) || 0;
          if (cAmt + qAmt !== order.remaining) {
            throw bad('Total Cash (' + cAmt.toLocaleString('id-ID') + ') + QRIS/TF (' + qAmt.toLocaleString('id-ID') + ') harus sama dengan sisa tagihan (' + order.remaining.toLocaleString('id-ID') + ')');
          }
          if (cAmt > 0) {
            addPayment(orderId, {
              amount: cAmt,
              payment_method: 'Cash',
              payment_type: 'Pelunasan',
              note: 'Kombinasi (Porsi Cash)',
              idem_key: 'taken-lunas-cash-' + orderId + '-r' + revNonce,
              allow_overpay: false,
              _allowFromConfirm: true
            });
          }
          if (qAmt > 0) {
            addPayment(orderId, {
              amount: qAmt,
              payment_method: 'QRIS',
              payment_type: 'Pelunasan',
              note: 'Kombinasi (Porsi QRIS/TF)',
              idem_key: 'taken-lunas-qris-' + orderId + '-r' + revNonce,
              allow_overpay: false,
              _allowFromConfirm: true
            });
          }
        } else {
          addPayment(orderId, {
            amount: order.remaining,
            payment_method: payMethod,
            payment_type: order.paid > 0 ? 'Pelunasan' : 'Pembayaran',
            idem_key: 'taken-lunas-' + orderId + '-r' + revNonce,
            allow_overpay: false,
            _allowFromConfirm: true
          });
        }
        order = getOrder(orderId);
      } catch (e) {
        throw bad('Gagal melunasi sisa tagihan ' + order.remaining.toLocaleString('id-ID') +
          ': ' + (e && e.message || e));
      }
    }

    var row = db.orders.filter(function (x) { return x.id === orderId; })[0];
    var now = nowIso();
    row.serviceStatus = 'Done Diambil';
    row.completedAt = now;
    row.takenAt = row.takenAt || now;
    row.warranty = warranty;
    row.paymentMethod = payMethod;
    row.nggandulReason = null;
    row.updatedAt = now;
    save();

    settleBankOnTaken(orderId);
    syncJasaToNava(orderId);

    var note = null;
    try { note = issueWarrantyNote(orderId, warranty).note; } catch (e) { note = null; }

    var hasil = computeOrder(row);
    hasil.note = note;
    return hasil;
  }

  function removePayment(paymentId) {
    var db = load();
    var row = db.payments.filter(function (x) { return x.id === paymentId; })[0];
    if (!row) throw notFound('Pembayaran tidak ditemukan');
    db.payments = db.payments.filter(function (x) { return x.id !== paymentId; });
    recordDeletedId('deletedPaymentIds', paymentId);
    // Cabut langsung entri pembayaran terkait di cashflow agar tidak meninggalkan entri Koreksi
    var matchedCfPay = db.cashflow.filter(function (c) {
      if (!c) return false;
      if (c.paymentId && c.paymentId === paymentId) return true;
      return c.orderId === row.orderId &&
        (c.entryType === 'DP' || c.entryType === 'Komisi' || c.entryType === 'Pembayaran Servis' || c.entryType === 'Pelunasan') &&
        c.moneyIn === row.amount;
    })[0];
    if (matchedCfPay) {
      db.cashflow = db.cashflow.filter(function (c) { return c && c.id !== matchedCfPay.id; });
      recordDeletedId('deletedCashflowIds', matchedCfPay.id);
    }
    var o = db.orders.filter(function (x) { return x.id === row.orderId; })[0];
    // Pembayaran dibatalkan -> sisa tagihan berubah -> status jadi tidak pasti.
    markNggandul(o, 'Pembayaran ' + row.amount.toLocaleString('id-ID') +
      ' dibatalkan, sisa tagihan berubah — konfirmasi status');
    save();
    return computeOrder(o);
  }

  /* ------------------------------------------------------------
     Cashflow
     ------------------------------------------------------------ */
  function getLocalOwnerPin() {
    var pin = '1234';
    try {
      var raw = w.localStorage ? w.localStorage.getItem('nava_ronce_data_v2') : null;
      if (raw) {
        var d = JSON.parse(raw);
        if (d && Array.isArray(d.users)) {
          var o = d.users.filter(function (u) { return u && u.role === 'owner'; })[0];
          if (o && o.pin) pin = String(o.pin).trim();
        }
      }
    } catch (ePin) {}
    return pin || '1234';
  }

  function isLocalOwnerAuthorized(obj) {
    obj = obj || {};
    if (w.AppLock && typeof w.AppLock.isEnabled === 'function' && w.AppLock.isEnabled()) {
      return !!(obj.owner_ticket && typeof w.AppLock.verifyOwnerTicket === 'function' && w.AppLock.verifyOwnerTicket(obj.owner_ticket));
    }
    var pinVal = String(obj.owner_pin != null ? obj.owner_pin : (obj.pin != null ? obj.pin : '')).trim();
    return !!(pinVal && pinVal === getLocalOwnerPin());
  }

  function addCashflowEntry(e) {
    var db = load();
    var mi = Number(e.money_in || (e.moneyIn || 0)) || 0;
    var mo = Number(e.money_out || (e.moneyOut || 0)) || 0;
    if (!Number.isInteger(mi) || !Number.isInteger(mo) || mi < 0 || mo < 0) throw bad('Nominal cashflow harus angka bulat >= 0');
    if (mi === 0 && mo === 0) throw bad('Minimal satu sisi nominal harus berisi');
    var eType = e.entry_type || e.entryType || 'Pengeluaran Lain';
    var orderIdVal = e.service_order_id || e.orderId || null;
    var rawReason = String(e.reason != null ? e.reason : (e.description != null ? e.description : '')).trim();
    if (!orderIdVal && (eType === 'Out/Modal/Tool' || eType === 'Out / Bon')) {
      if (!rawReason) throw bad('Alasan / keterangan wajib diisi.');
      if (!isLocalOwnerAuthorized(e)) {
        throw bad('Verifikasi PIN Owner / sidik jari gagal untuk transaksi Out/Modal/Tool.');
      }
    }
    var date = e.entry_date || e.entryDate || nowIso();
    date = new Date(date).toISOString();
    if (isNaN(Date.parse(date))) throw bad('Tanggal tidak valid');
    var id = e.id || uid('cf');
    if (Array.isArray(db.deletedCashflowIds)) {
      db.deletedCashflowIds = db.deletedCashflowIds.filter(function (x) { return x !== id; });
    }
    var existCf = db.cashflow.filter(function (x) { return x && x.id === id; })[0];
    if (existCf) return { id: existCf.id, moneyIn: existCf.moneyIn, moneyOut: existCf.moneyOut, entryDate: existCf.entryDate };
    db.cashflow.push({
      id: id, orderId: orderIdVal,
      paymentId: e.paymentId || null,
      entryType: eType,
      description: String(e.description == null ? rawReason : e.description).slice(0, 200),
      reason: rawReason.slice(0, 200),
      moneyIn: mi, moneyOut: mo, entryDate: date, createdAt: nowIso(), reversedAt: null
    });
    save();
    return { id: id, moneyIn: mi, moneyOut: mo, entryDate: date };
  }

  function listCashflow(f) {
    f = f || {};
    var db = load();
    // Daftar order status "Cancel Diambil" atau terhapus yang transaksinya dihilangkan dari cashflow
    var cancelOrderIds = {};
    (db.orders || []).forEach(function (o) {
      if (o && (o.serviceStatus === 'Cancel Diambil' || o.deletedAt || o.serviceStatus === 'Terhapus')) {
        cancelOrderIds[o.id] = true;
      }
    });

    var rows = db.cashflow.filter(function (r) {
      // Hapus jika tanggal luar range, ATAU jika order-nya status Cancel Diambil / terhapus
      if (!inRange(r.entryDate, f.from, f.to)) return false;
      if (r.orderId && cancelOrderIds[r.orderId]) return false;
      return true;
    });
    rows.sort(function (a, b) {
      return a.entryDate < b.entryDate ? 1 : a.entryDate > b.entryDate ? -1
        : (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);
    });
    // Saldo berjalan dihitung dari paling lama ke paling baru.
    var bal = 0, map = {};
    for (var i = rows.length - 1; i >= 0; i--) {
      bal += rows[i].moneyIn - rows[i].moneyOut;
      map[rows[i].id] = bal;
    }
    return rows.map(function (r) {
      return {
        id: r.id, serviceOrderId: r.orderId, entryType: r.entryType,
        description: r.description, moneyIn: r.moneyIn, moneyOut: r.moneyOut,
        entryDate: r.entryDate, running: map[r.id], reversedAt: r.reversedAt,
        lastEditReason: r.lastEditReason || null, updatedAt: r.updatedAt || null
      };
    });
  }

  function cashflowSummary(f) {
    f = f || {};
    var db = load();
    var list = listCashflow(f);
    var inSum = list.reduce(function (s, r) { return s + r.moneyIn; }, 0);
    var outSum = list.reduce(function (s, r) { return s + r.moneyOut; }, 0);
    var byType = {};
    list.forEach(function (r) {
      byType[r.entryType] = byType[r.entryType] || { in: 0, out: 0 };
      byType[r.entryType].in += r.moneyIn;
      byType[r.entryType].out += r.moneyOut;
    });
    function bt(t, side) { return (byType[t] && byType[t][side]) || 0; }

    // Hitung DP dari nota yang BELUM LUNAS
    var dpUnpaid = 0;
    var dpUnpaidOrders = [];
    var lunasOrderIds = {};

    (db.orders || []).forEach(function (o) {
      if (o.deletedAt || o.serviceStatus === 'Terhapus') return;
      var co = computeOrder(o);
      if (co.paymentStatus === 'Lunas') {
        lunasOrderIds[o.id] = true;
      } else if (co.paid > 0 && co.serviceStatus !== 'Cancel Diambil') {
        var dpAmount = (co.payments || []).filter(function (p) {
          return p.paymentType === 'DP';
        }).reduce(function (s, p) { return s + p.amount; }, 0);
        if (dpAmount <= 0 && co.paid > 0) dpAmount = co.paid;
        if (dpAmount > 0) {
          dpUnpaid += dpAmount;
          dpUnpaidOrders.push({
            id: o.id,
            ref: refOf(o),
            customerName: o.customerName,
            device: o.device,
            totalCost: co.totalCost,
            dp: dpAmount,
            remaining: co.remaining,
            status: co.serviceStatus
          });
        }
      }
    });

    // Hitung QRIS / TF pada rentang f (kecualikan nota Cancel Diambil / terhapus)
    var qrisTfSum = 0;
    var activeNonCancelIds = {};
    (db.orders || []).forEach(function (o) {
      if (o && !o.deletedAt && o.serviceStatus !== 'Terhapus' && o.serviceStatus !== 'Cancel Diambil') {
        activeNonCancelIds[o.id] = true;
      }
    });
    (db.payments || []).forEach(function (p) {
      if (!p || !activeNonCancelIds[p.orderId]) return;
      if (!inRange(p.paidAt, f.from, f.to)) return;
      var pm = (p.paymentMethod || '').toUpperCase();
      var amt = p.amount || 0;
      if (pm.indexOf('QRIS') >= 0 || pm.indexOf('TF') >= 0 || pm.indexOf('TRANSFER') >= 0) {
        qrisTfSum += amt;
      }
    });

    // Uang Masuk dari nota yang sudah lunas & transaksi pemasukan lainnya
    var pelunasanLunas = 0;
    list.forEach(function (r) {
      if (r.entryType === 'Komisi' || r.entryType === 'Pembayaran Servis' || r.entryType === 'Pelunasan') {
        pelunasanLunas += r.moneyIn;
      } else if (r.entryType === 'DP') {
        // Jika nota pemilik DP ini sudah lunas, DP tergabung ke pelunasan lunas
        if (r.serviceOrderId && lunasOrderIds[r.serviceOrderId]) {
          pelunasanLunas += r.moneyIn;
        }
      } else if (r.entryType === 'Koreksi') {
        pelunasanLunas += (r.moneyIn - r.moneyOut);
      } else if (r.entryType !== 'DP' && r.moneyIn > 0) {
        pelunasanLunas += r.moneyIn;
      }
    });

    // Sesuai aturan:
    // "Saat belum lunas, nilai DP tercantum di tombol DP dan menambah di Uang Masuk. Saat pelunasan nota, DP tergabung dengan sisa pelunasan, ditarik dari tombol DP serta Uang Masuk, lalu terjadi pelunasan seperti biasa (tombol DP hanya mencatat DP dari nota yang BELUM lunas)."
    var totalMoneyIn = pelunasanLunas + dpUnpaid;
    var partModal = bt('Sparepart', 'out') + bt('Modal Sparepart', 'out') - bt('Koreksi', 'in');
    var otherExpense = bt('Pengeluaran Lain', 'out') + bt('Out / Bon', 'out') + bt('Out/Modal/Tool', 'out');
    var netAfterPartOutBon = totalMoneyIn - partModal - otherExpense;

    return {
      moneyIn: totalMoneyIn,
      moneyOut: outSum,
      balance: totalMoneyIn - outSum,
      partModal: partModal,
      otherExpense: otherExpense,
      qrisTf: qrisTfSum,
      dpUnpaid: dpUnpaid,
      dpUnpaidOrders: dpUnpaidOrders,
      netAfterPartOutBon: netAfterPartOutBon,
      netServiceFee: netAfterPartOutBon,
      byType: byType,
      count: list.length
    };
  }

  function reverseCashflow(id) {
    var db = load();
    var r = db.cashflow.filter(function (x) { return x.id === id; })[0];
    if (!r) throw notFound('Entri tidak ditemukan');
    if (r.reversedAt) throw bad('Entri ini sudah pernah dibatalkan');
    r.reversedAt = nowIso();
    // Baris tersimpan memakai moneyIn/moneyOut (camelCase), jadi harus
    // dibaca sesuai nama field-nya — kalau tidak, nominal jadi undefined
    // dan pembatalan gagal.
    addCashflowEntry({
      orderId: r.orderId, entryType: 'Koreksi',
      description: 'Pembatalan: ' + r.description,
      money_in: r.moneyOut, money_out: r.moneyIn, entryDate: nowIso()
    });
    save();
    return { ok: true, reversedId: id };
  }

  function editKoreksiCashflow(id, body) {
    body = body || {};
    var db = load();
    var r = db.cashflow.filter(function (x) { return x && x.id === id; })[0];
    if (!r) throw notFound('Entri cashflow tidak ditemukan');
    if (r.entryType !== 'Koreksi') {
      throw bad('Hanya transaksi berstatus Koreksi yang dapat diedit.');
    }

    if (!isLocalOwnerAuthorized(body)) {
      throw bad('Verifikasi PIN Owner / sidik jari gagal untuk edit Koreksi.');
    }

    var reason = String(body.reason != null ? body.reason : '').trim();
    if (!reason) {
      throw bad('Alasan edit koreksi wajib diisi.');
    }

    var dir = String(body.direction || '').toLowerCase().trim();
    if (dir !== 'in' && dir !== 'out') {
      var mIn = Number(body.money_in != null ? body.money_in : (body.moneyIn || 0));
      var mOut = Number(body.money_out != null ? body.money_out : (body.moneyOut || 0));
      if (mIn > 0 && mOut === 0) dir = 'in';
      else if (mOut > 0 && mIn === 0) dir = 'out';
      else throw bad('Pilih jenis koreksi: Masuk (+) atau Keluar (-).');
    }

    var rawAmt = body.amount != null
      ? body.amount
      : (dir === 'in'
          ? (body.money_in != null ? body.money_in : body.moneyIn)
          : (body.money_out != null ? body.money_out : body.moneyOut));
    var amt = Number(rawAmt);
    if (!Number.isInteger(amt) || amt <= 0) {
      throw bad('Nominal koreksi harus angka bulat lebih dari 0.');
    }

    var desc = String(body.description != null ? body.description : (r.description || '')).trim();
    if (!desc) {
      throw bad('Keterangan transaksi koreksi wajib diisi.');
    }

    var now = nowIso();
    var prevIn = r.moneyIn || 0;
    var prevOut = r.moneyOut || 0;
    var prevDesc = r.description || '';

    r.moneyIn = dir === 'in' ? amt : 0;
    r.moneyOut = dir === 'out' ? amt : 0;
    r.description = desc.slice(0, 200);
    r.lastEditReason = reason.slice(0, 200);
    r.updatedAt = now;
    if (!Array.isArray(r.editHistory)) r.editHistory = [];
    r.editHistory.push({
      prevIn: prevIn,
      prevOut: prevOut,
      prevDesc: prevDesc,
      newIn: r.moneyIn,
      newOut: r.moneyOut,
      newDesc: r.description,
      reason: r.lastEditReason,
      at: now
    });

    save();
    return {
      id: r.id,
      serviceOrderId: r.orderId,
      entryType: r.entryType,
      description: r.description,
      moneyIn: r.moneyIn,
      moneyOut: r.moneyOut,
      entryDate: r.entryDate,
      lastEditReason: r.lastEditReason,
      updatedAt: r.updatedAt
    };
  }

  function deleteCashflowEntry(id, body) {
    body = body || {};
    var db = load();
    var r = db.cashflow.filter(function (x) { return x && x.id === id; })[0];
    if (!r) throw notFound('Entri cashflow tidak ditemukan');

    if (!isLocalOwnerAuthorized(body)) {
      throw bad('Verifikasi PIN Owner / sidik jari gagal untuk menghapus transaksi.');
    }

    var reason = String(body.reason != null ? body.reason : '').trim();
    if (!reason) {
      throw bad('Alasan / keterangan hapus wajib diisi.');
    }

    var now = nowIso();
    var removedBankIds = [];
    var removedAlimaTxIds = [];
    var isKoreksiEntry = (r.entryType === 'Koreksi');

    function removeBankById(bid) {
      if (!bid) return;
      recordDeletedId('deletedBankIds', bid);
      if (removedBankIds.indexOf(bid) < 0) removedBankIds.push(bid);
      if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
        try { w.NavaBank.remove(bid); } catch (eNb) {}
      }
    }

    function removeBankRow(b) {
      if (!b) return;
      removeBankById(b.id);
    }

    function revokeAlimaTxForOrder(orderId, extraTxId) {
      var S = w.Store;
      if (!S || !S.Tx || typeof S.Tx.all !== 'function') return;
      var idemNew = orderId ? ('mascim-jasa:' + orderId) : '';
      var idemOld = orderId ? ('mascim:' + orderId) : '';
      var allTxs = S.Tx.all() || [];
      allTxs.forEach(function (t) {
        if (!t || t.deleted_at) return;
        var matchOrder = orderId && (t.idem_key === idemNew || t.idem_key === idemOld);
        var matchExtra = extraTxId && t.id === extraTxId;
        if (matchOrder || matchExtra) {
          try {
            if (typeof S.Tx.remove === 'function') {
              S.Tx.remove(t.id);
              removedAlimaTxIds.push(t.id);
            }
          } catch (eRemTx) {}
        }
      });
      if (typeof S.Tx.active === 'function' && w.NavaBank && typeof w.NavaBank.syncAutoWajib === 'function') {
        try { w.NavaBank.syncAutoWajib(S.Tx.active()); } catch (eSyncW) {}
      }
    }

    // 1. Cabut entri cashflow utama
    db.cashflow = db.cashflow.filter(function (x) { return x && x.id !== id; });
    recordDeletedId('deletedCashflowIds', id);

    // 2. Cabut mutasi terkait di Pembayaran, Sparepart, Order, Cashflow Alima & Dana Bank
    if (r.entryType === 'Komisi' || r.entryType === 'Pembayaran Servis' || r.entryType === 'Pelunasan' || r.entryType === 'DP' || r.paymentId) {
      var matchedPay = null;
      if (r.paymentId) {
        matchedPay = db.payments.filter(function (p) { return p && p.id === r.paymentId; })[0] || null;
      }
      if (!matchedPay && r.orderId) {
        var rTs = Date.parse(r.createdAt || r.entryDate || '');
        var candPays = db.payments.filter(function (p) {
          if (!p || p.orderId !== r.orderId) return false;
          if (p.amount !== r.moneyIn) return false;
          if (r.entryType === 'DP' && p.paymentType !== 'DP') return false;
          return true;
        });
        if (candPays.length === 1) {
          matchedPay = candPays[0];
        } else if (candPays.length > 1 && isFinite(rTs)) {
          candPays.sort(function (a, b) {
            var ta = Math.abs(Date.parse(a.createdAt || a.paidAt || '') - rTs);
            var tb = Math.abs(Date.parse(b.createdAt || b.paidAt || '') - rTs);
            return ta - tb;
          });
          matchedPay = candPays[0];
        }
      }
      if (matchedPay) {
        db.payments = db.payments.filter(function (p) { return p && p.id !== matchedPay.id; });
        recordDeletedId('deletedPaymentIds', matchedPay.id);
      }

      if (r.orderId) {
        var ordPay = db.orders.filter(function (o) { return o && o.id === r.orderId; })[0];
        if (ordPay) {
          var compPay = computeOrder(ordPay);
          // Jika nota belum lunas lagi & belum diambil, cabut pelunasan otomatis Dana Bank
          if (compPay.serviceStatus !== 'Done Diambil' && compPay.remaining > 0) {
            var autoSettleBank = db.bank.filter(function (b) {
              return b && b.orderId === r.orderId && !b.reversedAt && b.moneyIn > 0 &&
                String(b.description || '').indexOf('Lunasi Dana Bank otomatis') === 0;
            });
            if (autoSettleBank.length) {
              var autoSet = {};
              autoSettleBank.forEach(function (b) { autoSet[b.id] = true; removeBankRow(b); });
              db.bank = db.bank.filter(function (b) { return !b || !autoSet[b.id]; });
            }
          }
          ordPay.updatedAt = now;
        }
      }
    } else if (r.entryType === 'Sparepart' || r.entryType === 'Modal Sparepart') {
      var ordSp = r.orderId ? db.orders.filter(function (o) { return o && o.id === r.orderId; })[0] : null;
      var refStr = ordSp ? refOf(ordSp) : '';
      var rPartTs = Date.parse(r.createdAt || r.entryDate || '');
      var matchedPart = null;

      if (r.orderId) {
        var candParts = db.parts.filter(function (p) {
          if (!p || p.orderId !== r.orderId) return false;
          if (p.capitalCost !== r.moneyOut) return false;
          if (r.description && p.partName && r.description.indexOf(p.partName) === 0) return true;
          return false;
        });
        if (!candParts.length) {
          candParts = db.parts.filter(function (p) {
            return p && p.orderId === r.orderId && p.capitalCost === r.moneyOut;
          });
        }
        if (candParts.length === 1) {
          matchedPart = candParts[0];
        } else if (candParts.length > 1 && isFinite(rPartTs)) {
          candParts.sort(function (a, b) {
            var ta = Math.abs(Date.parse(a.createdAt || '') - rPartTs);
            var tb = Math.abs(Date.parse(b.createdAt || '') - rPartTs);
            return ta - tb;
          });
          matchedPart = candParts[0];
        }
      }

      if (matchedPart) {
        db.parts = db.parts.filter(function (p) { return p && p.id !== matchedPart.id; });
        recordDeletedId('deletedPartIds', matchedPart.id);

        // Bersihkan entri batal-part jika pernah ada
        var cfBatalId = 'cf-batal-part-' + matchedPart.id;
        var bfBatalId = 'bf-batal-part-' + matchedPart.id;
        db.cashflow = db.cashflow.filter(function (c) {
          if (c && c.id === cfBatalId) { recordDeletedId('deletedCashflowIds', c.id); return false; }
          return true;
        });
        db.bank = db.bank.filter(function (b) {
          if (b && (b.id === bfBatalId || (b.partId && b.partId === matchedPart.id))) {
            removeBankRow(b);
            return false;
          }
          return true;
        });
      }

      // Cabut mutasi pembelian part di Dana Bank
      var partLabel = matchedPart ? matchedPart.partName : String(r.description || '').split(' — nota ')[0];
      var expectedBankDesc = partLabel && refStr ? ('Beli ' + partLabel + ' — nota ' + refStr) : '';
      var candBank = db.bank.filter(function (b) {
        if (!b || b.reversedAt || b.moneyOut !== r.moneyOut) return false;
        if (r.orderId && b.orderId !== r.orderId) return false;
        if (expectedBankDesc && b.description === expectedBankDesc) return true;
        if (partLabel && String(b.description || '').indexOf(partLabel) >= 0) return true;
        return false;
      });
      var targetBank = null;
      if (candBank.length === 1) targetBank = candBank[0];
      else if (candBank.length > 1 && isFinite(rPartTs)) {
        candBank.sort(function (a, b) {
          var ta = Math.abs(Date.parse(a.createdAt || a.entryDate || '') - rPartTs);
          var tb = Math.abs(Date.parse(b.createdAt || b.entryDate || '') - rPartTs);
          return ta - tb;
        });
        targetBank = candBank[0];
      }
      if (targetBank) {
        db.bank = db.bank.filter(function (b) { return b && b.id !== targetBank.id; });
        removeBankRow(targetBank);
      }

      // Seimbangkan pengembalian Dana Bank jika modal part nota tersebut melebihi sisa terpakai baru
      if (r.orderId) {
        var newUsed = db.parts.filter(function (p) {
          return p && p.orderId === r.orderId && p.fundingSource === FUNDING_PART;
        }).reduce(function (s, p) { return s + (p.capitalCost || 0); }, 0);
        var curReturned = db.bank.filter(function (b) {
          return b && b.orderId === r.orderId && !b.reversedAt && !isPartCancelEntry(b);
        }).reduce(function (s, b) { return s + (b.moneyIn || 0); }, 0);

        if (curReturned > newUsed) {
          var excess = curReturned - newUsed;
          // Cabut dari entri pengembalian terbaru terlebih dahulu
          for (var bi = db.bank.length - 1; bi >= 0 && excess > 0; bi--) {
            var br = db.bank[bi];
            if (!br || br.orderId !== r.orderId || br.reversedAt || isPartCancelEntry(br) || !(br.moneyIn > 0)) continue;
            if (br.moneyIn <= excess) {
              excess -= br.moneyIn;
              db.bank.splice(bi, 1);
              removeBankRow(br);
            } else {
              br.moneyIn -= excess;
              excess = 0;
              if (w.NavaBank && typeof w.NavaBank.remove === 'function') {
                try { w.NavaBank.remove(br.id); } catch (eNb1) {}
              }
              if (w.NavaBank && typeof w.NavaBank.add === 'function' && br.moneyIn > 0) {
                try {
                  w.NavaBank.add({
                    id: br.id,
                    description: br.description,
                    moneyIn: br.moneyIn,
                    moneyOut: 0,
                    date: String(br.entryDate || now).slice(0, 10),
                    fund: 'darurat',
                    kind: 'sparepart',
                    isReturn: true
                  });
                } catch (eNb2) {}
              }
            }
          }
        }
        if (ordSp) ordSp.updatedAt = now;
      }
    } else if (isKoreksiEntry) {
      // Transaksi Koreksi dihapus: cabut mutasi terkait di Dana Bank & transaksi terkait di Cashflow Alima
      var korRemoveSet = {};
      if (String(r.id || '').indexOf('cf-batal-part-') === 0) {
        var linkedPartId = String(r.id).slice('cf-batal-part-'.length);
        var linkedBankId = 'bf-batal-part-' + linkedPartId;
        db.bank.forEach(function (b) {
          if (b && (b.id === linkedBankId || (b.partId && b.partId === linkedPartId))) {
            korRemoveSet[b.id] = true;
            removeBankRow(b);
          }
        });
        removeBankById(linkedBankId);
      }

      if (r.bankId) {
        db.bank.forEach(function (b) {
          if (b && b.id === r.bankId) {
            korRemoveSet[b.id] = true;
            removeBankRow(b);
          }
        });
        removeBankById(r.bankId);
      }

      // Cari mutasi Dana Bank tambahan berdasarkan orderId & riwayat nilai/keterangan asli (bila sempat diedit)
      if (r.orderId && !Object.keys(korRemoveSet).length) {
        var histFirst = (Array.isArray(r.editHistory) && r.editHistory.length) ? r.editHistory[0] : null;
        var origDesc = histFirst && histFirst.prevDesc ? histFirst.prevDesc : (r.description || '');
        var origIn = (histFirst && histFirst.prevIn != null) ? histFirst.prevIn : (r.moneyIn || 0);
        var origOut = (histFirst && histFirst.prevOut != null) ? histFirst.prevOut : (r.moneyOut || 0);
        var extPartName = '';
        if (origDesc.indexOf('Batal modal ') === 0) {
          extPartName = origDesc.slice('Batal modal '.length).split(' — nota ')[0].trim();
        } else if (String(r.description || '').indexOf('Batal modal ') === 0) {
          extPartName = String(r.description).slice('Batal modal '.length).split(' — nota ')[0].trim();
        }
        var rKorTs = Date.parse(r.createdAt || r.entryDate || '');
        var candKorBank = db.bank.filter(function (b) {
          if (!b || b.reversedAt || b.orderId !== r.orderId) return false;
          if (b.isPartCancel) {
            if (origIn > 0 && b.moneyIn === origIn) return true;
            if (r.moneyIn > 0 && b.moneyIn === r.moneyIn) return true;
            if (extPartName && String(b.description || '').indexOf('Batal ' + extPartName) === 0) return true;
          }
          if ((b.description === r.description || b.description === origDesc) &&
              ((b.moneyIn === r.moneyIn && b.moneyOut === r.moneyOut) || (b.moneyIn === origIn && b.moneyOut === origOut))) {
            return true;
          }
          return false;
        });
        if (candKorBank.length > 1 && isFinite(rKorTs)) {
          candKorBank.sort(function (a, b) {
            return Math.abs(Date.parse(a.createdAt || a.entryDate || '') - rKorTs) -
                   Math.abs(Date.parse(b.createdAt || b.entryDate || '') - rKorTs);
          });
        }
        if (candKorBank.length) {
          korRemoveSet[candKorBank[0].id] = true;
          removeBankRow(candKorBank[0]);
        }
      }

      if (Object.keys(korRemoveSet).length) {
        db.bank = db.bank.filter(function (b) { return !b || !korRemoveSet[b.id]; });
      }

      // Cabut transaksi terkait di Cashflow Alima (Store.Tx) + 10% Kas Wajib di Dana Bank
      revokeAlimaTxForOrder(r.orderId, r.navaTxId);

      if (r.orderId) {
        var ordKor = db.orders.filter(function (o) { return o && o.id === r.orderId; })[0];
        if (ordKor) ordKor.updatedAt = now;
      }
    } else {
      // Transaksi manual / Out Bon / lainnya: cabut juga mutasi bank yang tertaut bila ada
      var matchedManualBank = db.bank.filter(function (b) {
        if (!b || b.reversedAt) return false;
        if (r.bankId && b.id === r.bankId) return true;
        if (r.orderId && b.orderId === r.orderId && b.moneyIn === r.moneyIn && b.moneyOut === r.moneyOut && b.description === r.description) return true;
        return false;
      });
      if (matchedManualBank.length) {
        var mbSet = {};
        matchedManualBank.forEach(function (b) { mbSet[b.id] = true; removeBankRow(b); });
        db.bank = db.bank.filter(function (b) { return !b || !mbSet[b.id]; });
      }
    }

    if (!Array.isArray(db.deletedCashflowAudit)) db.deletedCashflowAudit = [];
    db.deletedCashflowAudit.unshift({
      id: id,
      orderId: r.orderId || null,
      entryType: r.entryType,
      description: r.description || '',
      moneyIn: r.moneyIn || 0,
      moneyOut: r.moneyOut || 0,
      reason: reason.slice(0, 200),
      removedBankCount: removedBankIds.length,
      removedAlimaCount: removedAlimaTxIds.length,
      deletedAt: now
    });
    if (db.deletedCashflowAudit.length > 200) db.deletedCashflowAudit.length = 200;

    save();

    if (r.orderId && !isKoreksiEntry) {
      try { syncJasaToNava(r.orderId); } catch (eSyncJasa) {}
    }
    if (w.TxUI && typeof w.TxUI.render === 'function') {
      try { w.TxUI.render(); } catch (eTx) {}
    }
    if (w.BankUI && typeof w.BankUI.render === 'function') {
      try { w.BankUI.render(); } catch (eBankUi) {}
    }
    if (w.Sync && typeof w.Sync.schedulePush === 'function') {
      try { w.Sync.schedulePush(); } catch (ePush) {}
    }

    return {
      ok: true,
      deletedId: id,
      removedBankIds: removedBankIds,
      removedAlimaTxIds: removedAlimaTxIds,
      reason: reason.slice(0, 200)
    };
  }

  /* ------------------------------------------------------------
     Dana Bank
     ------------------------------------------------------------ */
  function addBankEntry(e) {
    var db = load();
    var mi = Number(e.money_in || (e.moneyIn || 0)) || 0;
    var mo = Number(e.money_out || (e.moneyOut || 0)) || 0;
    if (!Number.isInteger(mi) || !Number.isInteger(mo) || mi < 0 || mo < 0) throw bad('Nominal Dana Bank harus angka bulat >= 0');
    if (mi === 0 && mo === 0) throw bad('Minimal satu sisi nominal harus berisi');
    var desc = String(e.description == null ? '' : e.description).trim();
    var orderId = e.service_order_id || e.orderId || null;
    if (mo > 0 && !orderId && desc.length < 3) throw bad('Pakai Dana Bank wajib dicantumkan nomor nota atau keterangan');
    var date = e.entry_date || e.entryDate || nowIso();
    date = new Date(date).toISOString();
    if (isNaN(Date.parse(date))) throw bad('Tanggal tidak valid');
    var id = e.id || uid('bf');
    if (Array.isArray(db.deletedBankIds)) {
      db.deletedBankIds = db.deletedBankIds.filter(function (x) { return x !== id; });
    }
    var existBank = db.bank.filter(function (b) { return b && b.id === id && !b.reversedAt; })[0];
    if (existBank) {
      return { id: existBank.id, moneyIn: existBank.moneyIn, moneyOut: existBank.moneyOut, entryDate: existBank.entryDate };
    }

    // Sinkronisasi otomatis ke NavaBank (Kas Darurat)
    if (w.NavaBank && typeof w.NavaBank.add === 'function') {
      try {
        w.NavaBank.add({
          id: id,
          description: desc.slice(0, 120),
          moneyIn: mi,
          moneyOut: mo,
          date: date.slice(0, 10),
          fund: 'darurat',
          kind: 'sparepart',
          isReturn: (mi > 0)
        });
        if (w.TxUI && typeof w.TxUI.render === 'function') {
          try { w.TxUI.render(); } catch (errTx) {}
        }
      } catch (nbErr) {
        console.warn('Gagal sinkronisasi ke NavaBank:', nbErr);
      }
    }

    db.bank.push({
      id: id, orderId: orderId, partId: e.partId || null, isPartCancel: !!e.isPartCancel,
      description: desc.slice(0, 200),
      moneyIn: mi, moneyOut: mo, entryDate: date, createdAt: nowIso(), reversedAt: null
    });
    return { id: id, moneyIn: mi, moneyOut: mo, entryDate: date };
  }

  function syncExistingBankEntriesToNava() {
    if (!w.NavaBank || typeof w.NavaBank.add !== 'function' || typeof w.NavaBank.entries !== 'function') return;
    try {
      var db = load();
      if (!Array.isArray(db.bank) || !db.bank.length) return;
      var existingBank = w.NavaBank.entries();
      var existingMap = {};
      existingBank.forEach(function (x) {
        if (x.id) existingMap[x.id] = true;
        var key = (x.description || '') + '|' + (x.date || '') + '|' + (x.moneyIn || 0) + '|' + (x.moneyOut || 0);
        existingMap[key] = true;
      });

      var cancelOrDeletedOrderIds = {};
      (db.orders || []).forEach(function (o) {
        if (o && (o.deletedAt || o.serviceStatus === 'Cancel Diambil' || o.serviceStatus === 'Terhapus')) {
          cancelOrDeletedOrderIds[o.id] = true;
        }
      });
      (db.deletedOrderIds || []).forEach(function (did) {
        if (did) cancelOrDeletedOrderIds[did] = true;
      });

      var changed = false;
      db.bank.forEach(function (b) {
        if (!b || b.reversedAt) return;
        if (b.orderId && cancelOrDeletedOrderIds[b.orderId]) return;
        var mi = Math.max(0, Math.round(Number(b.moneyIn) || 0));
        var mo = Math.max(0, Math.round(Number(b.moneyOut) || 0));
        if (mi === 0 && mo === 0) return;

        var dt = String(b.entryDate || b.createdAt || nowIso()).slice(0, 10);
        var desc = String(b.description || 'Sparepart Mascim').slice(0, 120);
        var key = desc + '|' + dt + '|' + mi + '|' + mo;

        if (existingMap[b.id] || existingMap[key]) return;

        try {
          w.NavaBank.add({
            id: b.id,
            description: desc,
            moneyIn: mi,
            moneyOut: mo,
            date: dt,
            fund: 'darurat',
            kind: 'sparepart',
            isReturn: (mi > 0)
          });
          existingMap[b.id] = true;
          existingMap[key] = true;
          changed = true;
        } catch (eAdd) {
          console.warn('Sync existing bank entry warning:', eAdd);
        }
      });

      if (changed && w.TxUI && typeof w.TxUI.render === 'function') {
        try { w.TxUI.render(); } catch (eR) {}
      }
    } catch (e) {
      console.warn('syncExistingBankEntriesToNava warning:', e);
    }
  }

  function sumBankReturned(orderId) {
    return load().bank.filter(function (b) {
      return b && b.orderId === orderId && !b.reversedAt && !isPartCancelEntry(b);
    }).reduce(function (s, b) { return s + (b.moneyIn || 0); }, 0);
  }

  function bankSummary() {
    // Dana Bank Mas Cim terhubung langsung dengan Dana Bank Pusat (NavaBank)
    if (w.NavaBank && typeof w.NavaBank.available === 'function') {
      var navAvail = w.NavaBank.available();
      var bData = typeof w.NavaBank.get === 'function' ? w.NavaBank.get() : {};
      return {
        initial: bData.initial || 0,
        used: bData.totalOut || 0,
        returned: bData.totalReturned || 0,
        available: navAvail
      };
    }
    var st = load().settings;
    var rows = load().bank.filter(function (b) { return !b.reversedAt; });
    var used = rows.reduce(function (s, b) { return s + (b.moneyOut || 0); }, 0);
    var returned = rows.reduce(function (s, b) { return s + (b.moneyIn || 0); }, 0);
    return {
      initial: st.bankFundInitial || 0, used: used, returned: returned,
      available: (st.bankFundInitial || 0) + returned - used
    };
  }

  function listBankEntries(f) {
    f = f || {};
    var db = load();
    // Daftar order status "Cancel Diambil" atau terhapus yang transaksinya dihilangkan dari bank
    var cancelOrderIds = {};
    (db.orders || []).forEach(function (o) {
      if (o && (o.serviceStatus === 'Cancel Diambil' || o.deletedAt || o.serviceStatus === 'Terhapus')) {
        cancelOrderIds[o.id] = true;
      }
    });

    var rows = db.bank.filter(function (r) {
      // Hapus jika status dibatalkan (Cancel/Diambil) ATAU tanggal luar range
      if (r.reversedAt) return false;
      if (!inRange(r.entryDate, f.from, f.to)) return false;
      if (r.orderId && cancelOrderIds[r.orderId]) return false;
      return true;
    });
    rows.sort(function (a, b) {
      return a.entryDate < b.entryDate ? 1 : a.entryDate > b.entryDate ? -1
        : (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);
    });
    var perNote = {};
    rows.forEach(function (r) {
      if (!r.orderId) return;
      perNote[r.orderId] = perNote[r.orderId] || { out: 0, in: 0 };
      if (r.moneyOut) perNote[r.orderId].out += r.moneyOut;
      if (r.moneyIn) perNote[r.orderId].in += r.moneyIn;
    });
    return rows.map(function (r) {
      if (r.orderId) {
        var so = db.orders.filter(function (o) { return o.id === r.orderId; })[0];
        var used = db.parts.filter(function (p) { return p.orderId === r.orderId && p.fundingSource === 'Dana Bank'; })
          .reduce(function (s, p) { return s + (p.capitalCost || 0); }, 0);
        var back = sumBankReturned(r.orderId);
        var remain = Math.max(0, used - back);
        var status = used === 0 ? 'Dibatalkan' : back <= 0 ? 'Aktif' : (remain === 0 ? 'Lunas' : 'Sebagian Kembali');
        return {
          id: r.id, date: r.entryDate,
          noteNumber: so ? refOf(so) : null,
          description: r.description, moneyOut: r.moneyOut, moneyIn: r.moneyIn,
          remain: remain, status: status
        };
      }
      return {
        id: r.id, date: r.entryDate, noteNumber: null, description: r.description,
        moneyOut: r.moneyOut, moneyIn: r.moneyIn, remain: null, status: null
      };
    });
  }

  function reverseBankEntry(id) {
    var db = load();
    var r = db.bank.filter(function (x) { return x.id === id; })[0];
    if (!r) throw notFound('Entri tidak ditemukan');
    if (r.reversedAt) throw bad('Entri ini sudah pernah dibatalkan');
    r.reversedAt = nowIso();
    addBankEntry({
      orderId: r.orderId, description: 'Pembatalan: ' + r.description,
      money_in: r.moneyOut, money_out: r.moneyIn, entryDate: nowIso()
    });
    save();
    return { ok: true, reversedId: id };
  }

  function returnBankFund(orderId, amount) {
    var order = getOrder(orderId);
    var used = order.bankUsed;
    if (used <= 0) throw bad('Nota ini tidak memakai Dana Bank');
    var already = sumBankReturned(orderId);
    var remain = used - already;
    if (remain <= 0) throw bad('Dana Bank untuk nota ini sudah lunas dikembalikan');
    var amt = (amount == null || amount === '') ? remain : Number(amount);
    if (!Number.isInteger(amt) || amt <= 0) throw bad('Nominal pengembalian harus angka bulat > 0');
    if (amt > remain) throw bad('Pengembalian melebihi sisa Dana Bank pada nota ini (sisa ' + remain + ')');
    var now = nowIso();
    addBankEntry({
      orderId: orderId, description: 'Kembalikan Dana Bank — nota ' + refOf(order),
      moneyIn: amt, moneyOut: 0, entryDate: now
    });
    var o = load().orders.filter(function (x) { return x.id === orderId; })[0];
    o.updatedAt = now;
    save();
    return { ok: true, returned: amt, remain: remain - amt };
  }

  /*
     Melunasi sisa Dana Bank sebuah nota.

     Dipanggil otomatis saat nota berubah menjadi "Done Diambil": semua Dana
     Bank yang dipakai untuk sparepart nota tersebut dikembalikan penuh, karena
     barang sudah diambil dan tidak ada lagi modal yang tertahan.

     Aman dipanggil berkali-kali: kalau sisa sudah 0, tidak terjadi apa-apa.
     Tidak melempar error supaya tidak pernah menggagalkan penggantian status.
  */
  function settleBankOnTaken(orderId) {
    var db = load();
    var order = db.orders.filter(function (o) { return o.id === orderId; })[0];
    if (!order || order.deletedAt) return 0;
    var used = db.parts.filter(function (p) { return p.orderId === orderId && p.fundingSource === FUNDING_PART; })
      .reduce(function (s, p) { return s + (p.capitalCost || 0); }, 0);
    if (used <= 0) return 0;
    var remain = used - sumBankReturned(orderId);
    if (remain <= 0) return 0;
    var now = nowIso();
    addBankEntry({
      orderId: orderId,
      description: 'Lunasi Dana Bank otomatis — nota ' + refOf(order),
      moneyIn: remain, moneyOut: 0, entryDate: now
    });
    order.updatedAt = now;
    save();
    return remain;
  }

  /* ------------------------------------------------------------
     Daftar + dashboard
     ------------------------------------------------------------ */
  function listOrders(f) {
    f = f || {};
    var db = load();
    var rows;
    if (f.status === 'Nota Terhapus' || f.status === 'Terhapus') {
      rows = (db.deletedOrders || []).map(function (o) {
        var copy = Object.assign({}, o);
        copy.serviceStatus = 'Terhapus';
        copy.isDeleted = true;
        return copy;
      });
    } else {
      rows = db.orders.filter(function (o) { return !o.deletedAt; });
      if (f.from || f.to) {
        rows = rows.filter(function (o) { return inRange(o.receivedAt, f.from, f.to); });
      }
      if (f.status) {
        // "Nggandul" bukan status nota, melainkan kelompok status. Saring di
        // sini harus memakai predikat yang sama dengan angka di Beranda.
        if (f.status === NGGANDUL) {
          rows = rows.filter(function (o) { return isNggandulStatus(o.serviceStatus); });
        } else {
          rows = rows.filter(function (o) { return o.serviceStatus === f.status; });
        }
      }
      if (f.payment_status) {
        rows = rows.filter(function (o) { return computeOrder(o).paymentStatus === f.payment_status; });
      }
    }
    if (f.q) {
      var q = String(f.q).trim().toLowerCase();
      var num = String(f.q).replace(/^0+/, '') || '0';
      rows = rows.filter(function (o) {
        return (o.customerName || '').toLowerCase().indexOf(q) >= 0
          || (o.device || '').toLowerCase().indexOf(q) >= 0
          || String(o.whatsapp || '').indexOf(q) >= 0
          || String(o.noteNumberRaw) === num
          || String(o.internalRef || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    sortOrdersDesc(rows);
    return rows.map(function (o) { return computeOrder(o); });
  }

  function toWibYMD(raw) {
    var s = String(raw || '');
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    var ms = Date.parse(s);
    if (isNaN(ms)) return s.slice(0, 10);
    return new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
  }

  function dashboard(q) {
    q = q || {};
    var db = load();
    var today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    var currentYM = (q.ym && /^\d{4}-\d{2}$/.test(q.ym)) ? q.ym : today.slice(0, 7);
    var ymParts = currentYM.split('-');
    var lastDay = new Date(Date.UTC(parseInt(ymParts[0], 10), parseInt(ymParts[1], 10), 0)).getUTCDate();
    var monthStart = currentYM + '-01';
    var monthEnd = currentYM + '-' + String(lastDay).padStart(2, '0');

    var orders = db.orders.filter(function (o) {
      if (o.deletedAt || o.serviceStatus === 'Terhapus') return false;
      return toWibYMD(o.receivedAt || o.createdAt).slice(0, 7) === currentYM;
    });
    var masukHariIni = orders.filter(function (o) { return toWibYMD(o.receivedAt || o.createdAt) === today; }).length;
    var proses = orders.filter(function (o) { return o.serviceStatus === ACTIVE_STATUS; }).length;
    // Kartu "Done" hanya menghitung status 'Done' persis.
    var selesai = orders.filter(function (o) { return o.serviceStatus === 'Done'; }).length;
    // Kartu "Cancel" hanya status 'Cancel' persis, bukan 'Cancel Diambil'.
    var cancel = orders.filter(function (o) { return o.serviceStatus === 'Cancel'; }).length;
    var doneDiambil = orders.filter(function (o) { return o.serviceStatus === 'Done Diambil'; }).length;
    var cancelDiambil = orders.filter(function (o) { return o.serviceStatus === 'Cancel Diambil'; }).length;
    var returnCount = orders.filter(function (o) { return o.serviceStatus === 'Return'; }).length;
    var returnDiambilCount = orders.filter(function (o) { return o.serviceStatus === 'Return Diambil'; }).length;
    var nggandul = orders.filter(function (o) { return isNggandulStatus(o.serviceStatus); }).length;

    var cfMonth = cashflowSummary({ from: monthStart, to: monthEnd });
    var cfAll = cashflowSummary({ from: '2000-01-01' });
    var bank = bankSummary();

    // "5 Servis Terbaru" untuk garapan pada bulan terpilih yang masih di meja.
    var recent = orders.filter(function (o) {
      return o.serviceStatus !== 'Done Diambil' && o.serviceStatus !== 'Cancel Diambil';
    });
    sortOrdersDesc(recent);
    if (recent.length > 5) recent.length = 5;

    var nggantungNilai = orders.filter(function (o) {
      return isNggandulStatus(o.serviceStatus);
    }).length;

    return {
      ym: currentYM,
      masukHariIni: masukHariIni, proses: proses, selesai: selesai,
      cancel: cancel, nggandul: nggandul,
      totalGarapan: orders.length,
      doneDiambil: doneDiambil,
      cancelDiambil: cancelDiambil,
      returnCount: returnCount,
      returnDiambilCount: returnDiambilCount,
      nggantung: nggantungNilai,
      uangMasukBulanIni: cfMonth.moneyIn, pengeluaranBulanIni: cfMonth.moneyOut,
      saldoCashflow: cfMonth.balance,
      saldoCashflowBulanIni: cfMonth.balance,
      saldoCashflowTotal: cfAll.balance,
      saldoBank: bank.available, bank: bank,
      recent: recent.map(function (o) { return computeOrder(o); })
    };
  }

  /*
     Nomor pusat untuk pengirim nota. Dipakai di halaman nota publik
     supaya pelanggan punya satu nomor tetap untuk menghubungi usaha,
     bukan nomor admin yang kebetulan mengirim tautan.
  */
  var NOTA_TELP_PUSAT = '08976990006';
  var NOTA_NAMA_USAHA = 'Mas Cim Service HP';

  function getSettings() {
    var st = load().settings;
    return { bankFundInitial: st.bankFundInitial || 0, noteCounter: st.noteCounter || 0, updatedAt: st.updatedAt || null };
  }

  function updateSettings(patch) {
    var st = load().settings;
    var initial = patch.bankFundInitial != null ? Number(patch.bankFundInitial) : st.bankFundInitial;
    if (!Number.isInteger(initial) || initial < 0) throw bad('Saldo awal Dana Bank tidak valid');
    st.bankFundInitial = initial;
    st.updatedAt = nowIso();
    save();
    return getSettings();
  }

  function inRange(dateIso, from, to) {
    var d = toWibYMD(dateIso);
    if (from && d && d < from) return false;
    if (to && d && d > to) return false;
    return true;
  }

  /* ------------------------------------------------------------
     API publik — bentuknya sama dengan server agar mascim.js tidak
     perlu tahu dari mana datanya.
     ------------------------------------------------------------ */
  function handler(method, path, body) {
    body = body || {};
    var seg = path.split('?')[0].split('/').filter(Boolean); // ['api','mascim',...]
    if (seg[0] !== 'api' || seg[1] !== 'mascim') throw notFound('Endpoint tidak dikenal');
    var r = seg.slice(2);
    var len = r.length;
    var id = r[1] != null ? decodeURIComponent(r[1]) : null;
    var sub = r[2] != null ? r[2] : null;
    var out = function (o) { return Object.assign({ ok: true }, o); };

    // PENTING: setiap rute harus memeriksa JUMLAH segmen (len). Tanpa itu
    // rute umum menelan rute yang lebih panjang, misalnya POST /services
    // akan capturing POST /services/{id}/status, dan POST /cashflow akan
    // capturing POST /cashflow/{id}/reverse.
    if (len === 1 && r[0] === 'dashboard' && method === 'GET') {
      // Seed contoh sekali saja supaya layar pertama tidak kosong dan
      // semua tombol kelihatan bisa diklik. Data pelanggan fiktif.
      seed();
      var q = parseQuery(path);
      return out({ dashboard: dashboard(q) });
    }
    if (len === 1 && r[0] === 'settings') {
      if (method === 'GET') return out({ settings: getSettings() });
      if (method === 'PATCH' || method === 'POST') return out({ settings: updateSettings(body) });
    }
    if (len === 3 && r[0] === 'services' && sub === 'status' && method === 'POST') {
      return out({ service: setServiceStatus(id, body.service_status, body) });
    }
    if (len === 3 && r[0] === 'services' && sub === 'parts' && method === 'POST') {
      return out({ service: addPart(id, body) });
    }
    if (len === 3 && r[0] === 'services' && sub === 'payments' && method === 'POST') {
      return out({ service: addPayment(id, body) });
    }
    if (len === 3 && r[0] === 'services' && sub === 'confirm-taken' && method === 'POST') {
      return out({ service: confirmTaken(id, body) });
    }
    if (len === 3 && r[0] === 'services' && sub === 'return-bank' && method === 'POST') {
      return out({ result: returnBankFund(id, body.amount) });
    }
    if (len === 3 && r[0] === 'services' && sub === 'can-delete' && method === 'GET') {
      return out({ check: canDelete(id) });
    }
    if (len === 1 && r[0] === 'services') {
      if (method === 'GET') return out({ services: listOrders(parseQuery(path)) });
      if (method === 'POST') {
        var created = createOrder(body);
        // Nomor nota berikutnya tidak lagi dialingokasikan di sini:
        // nomor hanya terbit saat nota garansi diterbitkan.
        return out({ service: created });
      }
    }
    if (len === 2 && r[0] === 'services') {
      if (method === 'GET') return out({ service: getOrder(id) });
      if (method === 'PATCH' || method === 'PUT') return out({ service: updateOrder(id, body) });
      if (method === 'DELETE') return out({ deleted: deleteOrder(id, body) });
    }
    if (len === 3 && r[0] === 'services' && sub === 'restore' && method === 'POST') {
      return out({ service: restoreOrder(id) });
    }
    if (len === 3 && r[0] === 'services' && sub === 'issue-note' && method === 'POST') {
      var iss = issueWarrantyNote(id, body && body.warranty);
      return out({ note: iss.note, reused: !!iss.reused });
    }
    if (len === 3 && r[0] === 'services' && sub === 'revoke-note' && method === 'POST') {
      var rev = revokeWarrantyNote(id);
      return out({ note: rev.note, alreadyRevoked: !!rev.alreadyRevoked });
    }
    if (len === 3 && r[0] === 'services' && sub === 'unrevoke-note' && method === 'POST') {
      var un = unrevokeWarrantyNote(id);
      return out({ note: un.note, wasActive: !!un.wasActive });
    }
    // Nota publik dibaca lewat TOKEN link, bukan lewat id nota. Ini yang
    // membuat link tidak bisa ditebak dari data internal.
    if (len === 2 && r[0] === 'notes' && method === 'GET') {
      return out({ note: getPublicNoteByToken(id) });
    }
    if (len === 2 && r[0] === 'parts' && method === 'DELETE') {
      return out({ service: removePart(id) });
    }
    if (len === 2 && r[0] === 'payments' && method === 'DELETE') {
      return out({ service: removePayment(id) });
    }
    if (len === 1 && r[0] === 'cashflow') {
      if (method === 'GET') {
        var cf = parseQuery(path);
        return out({ entries: listCashflow(cf), summary: cashflowSummary(cf) });
      }
      if (method === 'POST') return out({ entry: addCashflowEntry(body) });
    }
    if (len === 3 && r[0] === 'cashflow' && sub === 'reverse' && method === 'POST') {
      return out({ reversed: reverseCashflow(id) });
    }
    if (len === 3 && r[0] === 'cashflow' && sub === 'koreksi' && (method === 'PATCH' || method === 'POST')) {
      return out({ entry: editKoreksiCashflow(id, body) });
    }
    if (len === 2 && r[0] === 'cashflow' && method === 'DELETE') {
      return out({ deleted: deleteCashflowEntry(id, body) });
    }
    if (len === 3 && r[0] === 'cashflow' && sub === 'delete' && (method === 'POST' || method === 'DELETE')) {
      return out({ deleted: deleteCashflowEntry(id, body) });
    }
    if (len === 1 && r[0] === 'bank-fund') {
      if (method === 'GET') {
        return out({ entries: listBankEntries(parseQuery(path)), summary: bankSummary() });
      }
      if (method === 'POST') return out({ entry: addBankEntry(body) });
    }
    if (len === 3 && r[0] === 'bank-fund' && sub === 'reverse' && method === 'POST') {
      return out({ reversed: reverseBankEntry(id) });
    }
    if (len === 3 && r[0] === 'bank-fund' && sub === 'return' && method === 'POST') {
      return out({ result: returnBankFund(id, body.amount) });
    }

    throw notFound('Endpoint tidak dikenal');
  }

  function parseQuery(path) {
    var out = {};
    var i = path.indexOf('?');
    if (i < 0) return out;
    path.slice(i + 1).split('&').forEach(function (kv) {
      if (!kv) return;
      var a = kv.split('=');
      out[decodeURIComponent(a[0])] = decodeURIComponent(a[1] == null ? '' : a[1]);
    });
    return out;
  }

  w.MascimLocal = {
    SERVICE_STATUSES: SERVICE_STATUSES,
    LOCK_TYPES: LOCK_TYPES,
    WARRANTY_OPTIONS: WARRANTY_OPTIONS,
    PAYMENT_METHODS: PAYMENT_METHODS,
    STATUS_TRANS: STATUS_TRANS,
    nextStatuses: nextStatuses,
    FUNDING_PART: FUNDING_PART,
    matchPattern: matchPattern,
    isPatternSecret: isPatternSecret,
    parsePattern: parsePattern,
    PATTERN_MIN_POINTS: PATTERN_MIN_POINTS,
    INITIAL_STATUS: INITIAL_STATUS,
    NGGANDUL: NGGANDUL,
    isDoneStatus: isDoneStatus,
    getOrder: getOrder,
    confirmTaken: confirmTaken,
    isCancelStatus: isCancelStatus,
    isReturnStatus: isReturnStatus,
    NGGANDUL: NGGANDUL,
    NGGANDUL_STATUSES: NGGANDUL_STATUSES,
    isNggandulStatus: isNggandulStatus,
    canDelete: canDelete,
    deleteOrder: deleteOrder,
    restoreOrder: restoreOrder,
    NOTA_TELP_PUSAT: NOTA_TELP_PUSAT,
    NOTA_NAMA_USAHA: NOTA_NAMA_USAHA,
    isClosedStatus: isClosedStatus,
    isPayLocked: isPayLocked,
    syncJasaToNava: syncJasaToNava,
    reconcileMissingJasaToNava: reconcileMissingJasaToNava,
    // Nota garansi pelanggan
    WARRANTY_NOTE_DAYS: WARRANTY_NOTE_DAYS,
    issueWarrantyNote: issueWarrantyNote,
    revokeWarrantyNote: revokeWarrantyNote,
    unrevokeWarrantyNote: unrevokeWarrantyNote,
    getPublicNoteByToken: getPublicNoteByToken,
    encodePublicNote: encodePublicNote,
    decodePublicNote: decodePublicNote,
    encodeReceipt: encodeReceipt,
    decodeReceipt: decodeReceipt,
    RECEIPT_V: RECEIPT_V,
    publicNote: publicNote,
    noteIssueBlockReason: noteIssueBlockReason,
    refOf: refOf,
    handle: function (method, path, body) {
      return new Promise(function (resolve, reject) {
        // Jalankan sinkron lalu bungkus, supaya pemanggil tetap memakai
        // Promise seperti versi server.
        var hasil;
        try { hasil = handler(method, path, body); }
        catch (e) { reject(e); return; }
        // Salinan ke Supabase. Sel asynchronous dan tidak pernah
        // menggagalkan hasil di atas: local tetap sumber kebenaran.
        try {
          if (w.Supa && w.Supa.antar) w.Supa.antar(method, path, body, hasil);
        } catch (e) { /* abaikan */ }
        resolve(hasil);
      });
    },
    isEmpty: function () {
      var db = load();
      return db.orders.length === 0 && db.cashflow.length === 0 && db.bank.length === 0;
    },
    seed: seed,
    reset: function () { cache = null; try { w.localStorage.removeItem(KEY); } catch (e) {} cache = blank(); },
    reloadCache: reloadCache,
    purgeLegacyOrders: function () { load(); return purgeLegacyOrders(true); },
    permanentDeleteOrders: permanentDeleteOrders,
    _db: load
  };

  /* ------------------------------------------------------------
     Data contoh (hanya dipanggil satu kali saat inisialisasi awal.
     Tidak boleh berjalan jika sudah ada data, atau jika sudah pernah di-seed/dihapus).
     ------------------------------------------------------------ */
  function seed() {
    var db = load();
    if (db.settings && db.settings.seeded) return;
    if (db.orders && db.orders.length) {
      if (!db.settings) db.settings = {};
      db.settings.seeded = true;
      save();
      return;
    }
    if (db.deletedOrderIds && db.deletedOrderIds.length > 0) {
      if (!db.settings) db.settings = {};
      db.settings.seeded = true;
      save();
      return;
    }
    // Tandai seeded agar saat pengguna menghapus semua nota, data contoh TIDAK muncul lagi saat refresh
    if (!db.settings) db.settings = {};
    db.settings.seeded = true;
    save();
  }

  try {
    if (typeof w.setTimeout === 'function') {
      w.setTimeout(function () {
        syncExistingBankEntriesToNava();
        migrateNonUuidTokens();
        // Sinkron jasa nota #0001 HANYA jika nota masih ada dan pemulihan
        // sekali-jalan sudah terjadi (mencegah "input lama masuk lagi").
        try {
          var db = load();
          if (db.settings && db.settings.realAhmadRecovered &&
              db.orders.some(function (o) { return o && o.id === 'so-mwqa4sl6-3210dr'; })) {
            syncJasaToNava('so-mwqa4sl6-3210dr');
          }
        } catch (eJ) {}
        // Rekonsiliasi semua nota Done Diambil yang belum tercatat di Cashflow Alima
        try { reconcileMissingJasaToNava(); } catch (eRecBoot) {}
      }, 300);
    }
  } catch (eSync) {}
})(window);
