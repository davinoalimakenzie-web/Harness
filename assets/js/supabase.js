/* ===================================================================
   supabase.js  Penyimpanan terpusat untuk Mas Cim Service HP.

   Dua tabel yang dipakai:

   1. notas   satu baris per nota. Dipakai supaya tautan nota publik
      bisa dibuka pelanggan dari HP mana pun lewat ?t=<token>.
   2. vault   satu baris per kunci data aplikasi (cadangan terpusat).

   SATU KESATUAN PIN (koreksi pemilik 27 Des 2026): tidak ada form
   email/password di mana pun. PIN AppLock yang dimasukkan pemilik
   diteruskan dari memori ke Edge Function pin-unlock server
   (verifikasi hash PIN + rate limit di server), yang menerbitkan
   sesi pemilik untuk vault & tulis nota. Sesi disimpan terenkripsi
   kunci turunan PIN (sesi-pin.js), hanya dibuka sesudah PIN benar.
   Di Ruang Muse localStorage tidak persisten antar masuk, jadi
   sesi diingat server-side oleh proxy ruang (bridge
   /api/alima-session/*, kontrak di docs/catatan-sinkron-ruang-
   2026-12-27.md): sesudah pin-unlock unlock sukses proxy menyimpan
   refresh token di DB ruang dan menyuntikkan Authorization untuk
   permintaan kelas pemilik berikutnya. Klien hanya tahu
   remembered/tidak; PIN hanya diminta lagi bila sesi diingat
   habis/dicabut. Di tgcloud/web biasa bridge ini tidak ada dan
   alur PIN + blob terenkripsi berjalan seperti sebelumnya.
   Pengecualian sempit: baca SATU nota publik via token (pelanggan,
   RPC ambil_nota; GET tabel lama hanya fallback transisi bila RPC
   belum diterapkan/404) dan kunci mitra calc_templates/ronce_data
   (alur mitra yang sudah ada; batasnya dicatat di gerbang-pin.js).
   Selama pin-unlock server belum diaktifkan Nava, vault berjalan
   transisi anon seperti sebelumnya sesudah PIN lokal (status
   'belum-aktif' terlihat di Supa.status()); begitu server aktif dan
   PIN ditolak/sesi dicabut, permintaan pemilik ditahan fail-closed,
   tidak diam-diam kembali ke anon. RLS diketatkan tahap berikutnya
   sesudah pin-unlock terbukti jalan (server/pin-unlock/README.md).

   Local tetap sumber kebenaran. Kalau jaringan mati, antrean ditahan
   di localStorage dan dikirim ulang nanti — kecuali payload vault
   basi/nyaris kosong yang dibuang agar tidak menimpa data server.

   Tidak memakai SDK. Hanya fetch, supaya tetap jalan di WebView lama.
   =================================================================== */
(function (w) {
  'use strict';

  var URL = 'https://tpolunkalvyrrwodvdov.supabase.co';
  var KEY = 'sb_publishable_vduwEVS4aridpmkQiW6PnA_jRws3g2R';
  // Kunci publik (publishable). Ini aman ditaruh di frontend. Kunci
  // service_role TIDAK boleh pernah muncul di berkas ini.

  var ANTARE = 'mascim_sb_queue';
  var KUNCI_VAULT = 'mascim_sb_status';
  var OWNER_EMAIL = 'davinoalimakenzie@gmail.com';
  var OWNER_SESSION_KEY = 'alima-owner:v1:session-enc';
  // Kunci vault yang boleh diakses alur mitra tanpa sesi pemilik.
  var KUNCI_MITRA = { calc_templates: true, ronce_data: true };
  // Kunci vault yang push-nya wajib didahului pull berhasil pada sesi
  // ini dan tidak boleh nyaris kosong dibanding remote terakhir.
  var KUNCI_TERJAGA = {
    cashflow_data: true, fbposter_data: true, workflow_data: true
  };
  var SESI_GENERASI = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  var pullState = {};   // kunci -> {ok,found,at,count,ids} pull sukses terakhir sesi ini
  var KADAR_MS = 1200;           // jeda minimum antar pengiriman otomatis
  var BAWAAN = 20000;            // timeout permintaan biasa (20 detik)
  // Vault bisa besar (cashflow_data ~210KB, snapshot app:* ~1MB) dan di
  // Ruang Muse lewat proxy same-origin: 12 detik lama mudah timeout
  // sehingga pull gagal dan layar menampilkan data lokal sebagian.
  var BAWAAN_VAULT = 60000;      // timeout baca/tulis vault (60 detik)

  var antrean = null;
  var status = null;
  var terakhirKirim = 0;
  var berjalan = false;
  var berjalanPromise = null;
  var kerjaBerjalan = null;   // item antrean yang sedang dikirim
  var retryTimer = null;

  /* ------------------------------------------------------------------
     Pembantu kecil
     ------------------------------------------------------------------ */

  function baca() {
    if (antrean !== null) return antrean;
    try {
      var mentah = w.localStorage.getItem(ANTARE);
      antrean = mentah ? JSON.parse(mentah) : [];
    } catch (e) { antrean = []; }
    if (!Array.isArray(antrean)) antrean = [];
    return antrean;
  }

  function tulis() {
    try { w.localStorage.setItem(ANTARE, JSON.stringify(baca())); } catch (e) {}
  }

  function st(kunci, nilai) {
    try {
      var d = status ? status : (status = JSON.parse(w.localStorage.getItem(KUNCI_VAULT) || '{}'));
      if (nilai === undefined) return d[kunci];
      d[kunci] = nilai;
      w.localStorage.setItem(KUNCI_VAULT, JSON.stringify(d));
      return nilai;
    } catch (e) { return undefined; }
  }

  function isUUID(str) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || '').trim());
  }

  // Token nota harus berbentuk UUIDv4, bukan string acak sembarang.
  // Kolom token bertipe UUID di PostgreSQL, dan string acak akan ditolak
  // dengan "invalid input syntax for type uuid" sehingga tidak ada nota
  // yang tersimpan sama sekali.
  function tokenBaru() {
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

  /* ------------------------------------------------------------------
     Sesi pemilik via PIN server-side. Tidak ada email/password yang
     diketik pemilik: PIN AppLock (dari memori) diverifikasi Edge
     Function pin-unlock, server menerbitkan sesi akun pemilik.
     Sesi di memori + blob terenkripsi PIN di localStorage.
     statusSesiServer: belum-dicoba | aktif | belum-aktif (fungsi
     server belum diaktifkan Nava, transisi anon) | ditolak |
     jaringan.
     ------------------------------------------------------------------ */
  var sesiMemori = null;
  var statusSesiServer = 'belum-dicoba';
  /* Sesi diingat proxy ruang: true sesudah statusDiingat() menjawab
     remembered. Permintaan kelas pemilik boleh jalan tanpa
     sesiMemori (proxy menyuntikkan Authorization server-side);
     401 pada percobaan suntikan membersihkan tanda ini dan memicu
     perlu PIN. Hint localStorage hanya untuk UI awal (overlay
     netral), bukan bukti autentikasi — gerbang tetap memverifikasi
     statusDiingat() sebelum membuka aplikasi. */
  var sesiDiingat = false;
  var sesiDiingatExpiresAt = null;
  var cacheStatusDiingat = null;   // {at, hasil} jawaban status terakhir
  var janjiStatusDiingat = null;
  var HINT_DIINGAT_KEY = 'alima_sesi_diingat_hint_v1';
  var CACHE_STATUS_KUNCI_KEY = 'alima_lock_status_cache_v1';
  function adaProxyRuang() { return typeof w.__ALIMA_PROXY__ === 'function'; }
  function punyaAksesPemilik() {
    return !!sesiMemori || sesiDiingat || statusSesiServer === 'belum-aktif';
  }
  function tandaiDiingat(remembered, expiresAt) {
    sesiDiingat = !!remembered;
    sesiDiingatExpiresAt = remembered ? (expiresAt || null) : null;
    try {
      if (remembered) w.localStorage.setItem(HINT_DIINGAT_KEY, '1');
      else w.localStorage.removeItem(HINT_DIINGAT_KEY);
    } catch (e) {}
  }
  function pinMemori() {
    return (w.AppLock && typeof w.AppLock.pinMemori === 'function')
      ? w.AppLock.pinMemori() : '';
  }
  function bacaSesiPemilik() { return sesiMemori; }
  function simpanSesiPemilik(sesi) {
    if (sesi && adaProxyRuang() && sesi.refresh_token) {
      /* Di ruang refresh token milik simpanan server-side proxy:
         klien tidak ikut me-refresh token yang sama (rotasi token
         akan saling membatalkan). Access token tetap dipakai sampai
         kedaluwarsa, sesudah itu proxy menyuntikkan yang baru. */
      sesi = Object.assign({}, sesi, { refresh_token: null });
    }
    sesiMemori = sesi || null;
    if (!sesi) {
      if (w.SesiPin) w.SesiPin.hapus(OWNER_SESSION_KEY);
      return null;
    }
    var pin = pinMemori();
    if (pin && w.SesiPin) {
      w.SesiPin.simpan(OWNER_SESSION_KEY, sesi, pin);
    } else if (w.SesiPin) {
      // Refresh berotasi tanpa PIN di memori: blob lama basi, buang.
      // Cold start berikutnya PIN menerbitkan sesi baru via server.
      w.SesiPin.hapus(OWNER_SESSION_KEY);
    }
    return sesi;
  }
  function normalSesiPemilik(data) {
    if (!data || !data.access_token) return null;
    var email = data.user && data.user.email ? String(data.user.email).toLowerCase() : '';
    if (email && email !== OWNER_EMAIL) return null;
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token || null,
      expires_at: data.expires_at ||
        (data.expires_in ? Math.floor(Date.now() / 1000) + data.expires_in : null),
      user: data.user ? { id: data.user.id, email: data.user.email } : null
    };
  }
  function pesanErrorAuth(data, status) {
    var mentah = String((data && (data.msg || data.message || data.error_description || data.error)) || '');
    var rendah = mentah.toLowerCase();
    if (rendah.indexOf('rate limit') >= 0 || status === 429) {
      return 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.';
    }
    if (status === 401 || status === 403) return 'Sesi pemilik ditolak server.';
    return mentah || ('Server menjawab HTTP ' + status + '. Coba lagi sebentar.');
  }

  /* Satu permintaan mentah dengan Bearer eksplisit. Tidak pernah melempar.
     Semua endpoint di sini (REST/Auth/Edge Function) menjawab JSON atau
     kosong (204). Badan bukan-JSON pada status sukses berarti respons
     rusak/terpotong (mis. batas ukuran proxy ruang): itu ERROR, bukan
     data kosong — dulu teks mentah diteruskan dan vaultGet menganggapnya
     "baris tidak ada", sehingga pull dikira berhasil kosong lalu push
     lokal sebagian bisa menimpa cloud yang penuh. */
  function reqMentah(method, jalur, body, kirimBalik, bearer, timeoutMs) {
    return new Promise(function (res) {
      var kendali = null;
      var selesai = false;
      function tutup(hasil) {
        if (selesai) return;
        selesai = true;
        if (kendali) { try { clearTimeout(kendali); } catch (e) {} }
        res(hasil);
      }
      try {
        kendali = setTimeout(function () { tutup({ ok: false, err: 'timeout' }); },
          timeoutMs || BAWAAN);
      } catch (e) { kendali = null; }
      var opsi = {
        method: method,
        headers: {
          'apikey': KEY,
          'Authorization': 'Bearer ' + (bearer || KEY),
          'Content-Type': 'application/json'
        }
      };
      if (body !== undefined) opsi.body = JSON.stringify(body);
      if (kirimBalik === 'minimal') opsi.headers['Prefer'] = 'return=minimal,resolution=merge-duplicates';
      else if (kirimBalik) opsi.headers['Prefer'] = 'return=representation,resolution=merge-duplicates';
      if (typeof w.fetch !== 'function') { tutup({ ok: false, err: 'no-fetch' }); return; }
      w.fetch(URL + jalur, opsi).then(function (r) {
        return r.text().then(function (t) {
          var data = null;
          var rusak = false;
          if (t) {
            try { data = JSON.parse(t); }
            catch (e) { rusak = true; data = null; }
          }
          if (r.ok && rusak) {
            tutup({ ok: false, err: 'respons-rusak', code: r.status });
          } else if (r.ok) {
            tutup({ ok: true, data: data, code: r.status });
          } else {
            tutup({ ok: false, err: pesanErrorAuth(data, r.status), mentah: data, code: r.status });
          }
        });
      }).catch(function (e) {
        tutup({ ok: false, err: (e && e.message) ? e.message : 'jaringan' });
      });
    });
  }

  function segarkanSesiPemilik(paksa) {
    var sesi = bacaSesiPemilik();
    if (!sesi) return Promise.resolve({ ok: false, sesi: null, alasan: 'tidak-ada-sesi' });
    var sekarang = Math.floor(Date.now() / 1000);
    var masihBerlaku = sesi.expires_at && sesi.expires_at - sekarang >= 300;
    if (!paksa && masihBerlaku) return Promise.resolve({ ok: true, sesi: sesi });
    if (!sesi.refresh_token) {
      if (masihBerlaku && !paksa) return Promise.resolve({ ok: true, sesi: sesi });
      simpanSesiPemilik(null);
      return Promise.resolve({ ok: false, sesi: null, alasan: 'sesi-habis' });
    }
    return reqMentah('POST', '/auth/v1/token?grant_type=refresh_token',
      { refresh_token: sesi.refresh_token }, false, KEY).then(function (r) {
      if (r.ok) {
        var baru = normalSesiPemilik(r.data);
        if (!baru) { simpanSesiPemilik(null); return { ok: false, sesi: null, alasan: 'bukan-pemilik' }; }
        if (!baru.user && sesi.user) baru.user = sesi.user;
        return { ok: true, sesi: simpanSesiPemilik(baru) };
      }
      /* Sesi hanya dibuang bila server menolak refresh token.
         Gangguan jaringan/server sesaat: sesi tetap diingat dan
         pemanggil menampilkan coba-lagi, bukan form login. */
      if (r.code === 400 || r.code === 401 || r.code === 403) {
        simpanSesiPemilik(null);
        statusSesiServer = 'ditolak';
        return { ok: false, sesi: null, alasan: 'ditolak-server', err: r.err, code: r.code };
      }
      return { ok: false, sesi: sesi, alasan: 'jaringan', err: r.err, code: r.code };
    });
  }

  /* --- Bridge sesi diingat ruang (/api/alima-session/*) ---
     Hanya hidup bila __ALIMA_PROXY__ ada (Ruang Muse). Di tgcloud/
     web biasa semua fungsi ini menjawab tidak-diingat tanpa
     jaringan, alur PIN lama tidak berubah. Timeout pendek 3 detik:
     gerbang tidak boleh menggantung menunggu bridge. */
  function fetchBridge(jalur, method, body) {
    return new Promise(function (res) {
      var selesai = false;
      function tutup(hasil) { if (!selesai) { selesai = true; res(hasil); } }
      var kendali = null;
      try { kendali = setTimeout(function () { tutup({ ok: false, err: 'timeout' }); }, 3000); }
      catch (e) {}
      var opsi = { method: method, headers: { 'Accept': 'application/json' } };
      if (body !== undefined) {
        opsi.headers['Content-Type'] = 'application/json';
        opsi.body = JSON.stringify(body);
      }
      if (typeof w.fetch !== 'function') { tutup({ ok: false, err: 'no-fetch' }); return; }
      w.fetch(jalur, opsi).then(function (r) {
        return r.text().then(function (t) {
          if (kendali) { try { clearTimeout(kendali); } catch (e) {} }
          var data = null;
          if (t) { try { data = JSON.parse(t); } catch (e) { data = null; } }
          tutup({ ok: !!r.ok, code: r.status, data: data });
        });
      }).catch(function (e) {
        if (kendali) { try { clearTimeout(kendali); } catch (e2) {} }
        tutup({ ok: false, err: (e && e.message) || 'jaringan' });
      });
    });
  }
  /* {remembered, adminRemembered, expires_at, tersedia, err?}
     adminRemembered: sesi admin Daftar Pantau (proyek produk);
     server lama yang hanya menjawab remembered dianggap mengingat
     keduanya. Jawaban di-cache 15 detik supaya pastikanSesiPin()
     berulang tidak membanjiri bridge; paksa=true melewati cache. */
  function statusDiingat(paksa) {
    if (!adaProxyRuang()) {
      return Promise.resolve({ remembered: false, adminRemembered: false, tersedia: false });
    }
    if (janjiStatusDiingat) {
      /* Paksa (sesudah unlock) tidak boleh menerima jawaban lama
         dari pemeriksaan yang mulai sebelum unlock: tunggu lalu
         tanya ulang supaya tanda/hint jujur. */
      return paksa
        ? janjiStatusDiingat.then(function () { return statusDiingat(true); })
        : janjiStatusDiingat;
    }
    if (!paksa && cacheStatusDiingat && Date.now() - cacheStatusDiingat.at < 15000) {
      return Promise.resolve(cacheStatusDiingat.hasil);
    }
    janjiStatusDiingat = fetchBridge('/api/alima-session/status', 'GET').then(function (r) {
      janjiStatusDiingat = null;
      if (r.ok && r.data && typeof r.data.remembered === 'boolean') {
        var hasil = {
          remembered: r.data.remembered,
          adminRemembered: typeof r.data.admin_remembered === 'boolean'
            ? r.data.admin_remembered
            : (typeof r.data.adminRemembered === 'boolean'
              ? r.data.adminRemembered : r.data.remembered),
          expires_at: r.data.expires_at || null,
          tersedia: true
        };
        tandaiDiingat(hasil.remembered, hasil.expires_at);
        if (hasil.remembered) statusSesiServer = 'aktif';
        cacheStatusDiingat = { at: Date.now(), hasil: hasil };
        return hasil;
      }
      if (r.code === 404 || r.code === 501) {
        /* Builder ruang belum mengimplementasikan bridge: jangan
           pura-pura diingat, gerbang jatuh ke alur PIN biasa. */
        tandaiDiingat(false);
        var belum = { remembered: false, adminRemembered: false, tersedia: false, code: r.code };
        cacheStatusDiingat = { at: Date.now(), hasil: belum };
        return belum;
      }
      /* Gangguan sesaat: tanda lama tidak dibuang (suntikan proxy
         mungkin masih jalan), jawaban tidak di-cache. */
      return {
        remembered: sesiDiingat, adminRemembered: sesiDiingat,
        expires_at: sesiDiingatExpiresAt, tersedia: true,
        err: r.err || ('HTTP ' + r.code), code: r.code
      };
    });
    return janjiStatusDiingat;
  }
  /* Lupakan sesi diingat di server ruang. scope: 'pemilik' |
     'admin' | 'semua' (bawaan). Best-effort, tidak pernah melempar. */
  function lupakanDiingat(scope) {
    tandaiDiingat(false);
    cacheStatusDiingat = null;
    if (!adaProxyRuang()) return Promise.resolve(false);
    return fetchBridge('/api/alima-session/forget', 'POST',
      { scope: scope || 'semua' }).then(function (r) { return !!r.ok; });
  }

  function kunciVaultDari(method, jalur, body) {
    if (body && body.kunci) return String(body.kunci);
    var m = String(jalur).match(/[?&]kunci=eq\.([^&]+)/);
    if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
    return '';
  }
  /* Klasifikasi akses: 'pemilik' wajib sesi pemilik; 'anon' boleh
     tanpa sesi (nota publik satu token + kunci mitra); 'auth' endpoint
     Auth dengan apikey saja. */
  function klasifikasi(method, jalur, body, opsiReq) {
    if (opsiReq && opsiReq.auth) return opsiReq.auth;
    var path = String(jalur).split('?')[0];
    if (path.indexOf('/auth/v1/') === 0) {
      return (method === 'PUT' || path === '/auth/v1/logout') ? 'pemilik' : 'auth';
    }
    if (path === '/rest/v1/rpc/ambil_nota') return 'anon';
    if (path === '/rest/v1/notas') {
      if (method === 'GET' && /[?&]token=eq\./.test(jalur)) return 'anon';
      return 'pemilik';
    }
    if (path === '/rest/v1/vault') {
      var kunci = kunciVaultDari(method, jalur, body);
      if (method === 'GET' && kunci === 'app_lock_config') return 'anon';
      return KUNCI_MITRA[kunci] ? 'mitra' : 'pemilik';
    }
    return 'pemilik';
  }

  /* Satu permintaan ke Supabase. Bearer = access_token sesi pemilik
     bila ada; rute pemilik tanpa sesi ditolak lokal tanpa jaringan
     (tidak diam-diam memakai anon). Token ditolak server -> refresh
     sekali lalu ulangi sekali. Tidak pernah melempar ke pemanggil. */
  function req(method, jalur, body, kirimBalik, opsiReq) {
    var kelas = klasifikasi(method, jalur, body, opsiReq);
    var sesi = bacaSesiPemilik();
    if (kelas === 'pemilik' && !punyaAksesPemilik()) {
      return Promise.resolve({ ok: false, err: 'sesi-pin-belum-ada', code: 401, needOwner: true, perluPin: true });
    }
    // 'anon' eksplisit (nota publik satu token) selalu apikey saja,
    // walau sesi pemilik ada. 'mitra' memakai sesi bila ada; proxy
    // ruang dilarang menyuntikkan sesi pemilik untuk kunci mitra.
    // Kelas pemilik tanpa sesiMemori tetapi sesiDiingat: bearer
    // apikey saja, proxy ruang menggantinya dengan Authorization
    // hasil refresh server-side (kontrak bridge).
    var bearer = ((kelas === 'pemilik' || kelas === 'mitra') && sesi && sesi.access_token)
      ? sesi.access_token : KEY;
    var suntikan = kelas === 'pemilik' && !sesi && sesiDiingat;
    var timeoutMs = (opsiReq && opsiReq.timeout) ||
      (String(jalur).split('?')[0] === '/rest/v1/vault' ? BAWAAN_VAULT : BAWAAN);
    function gagalSuntikan(r) {
      /* 401 pada percobaan suntikan = sesi diingat habis/dicabut:
         bersihkan tanda dan picu perlu PIN, jangan diam-diam anon. */
      tandaiDiingat(false);
      /* Cache negatif singkat: statusDiingat() berikutnya (mis.
         pastikanSesiPin) tidak langsung percaya remembered lagi
         dan memicu perlu PIN, bukan berputar di suntikan 401. */
      cacheStatusDiingat = {
        at: Date.now(),
        hasil: { remembered: false, adminRemembered: false, tersedia: true, err: 'sesi-diingat-habis' }
      };
      statusSesiServer = 'ditolak';
      return { ok: false, err: 'sesi-diingat-habis', code: 401, needOwner: true, perluPin: true, mentah: r && r.mentah };
    }
    return reqMentah(method, jalur, body, kirimBalik, bearer, timeoutMs).then(function (r) {
      if (r.ok || kelas !== 'pemilik') return r;
      if (suntikan) return r.code === 401 ? gagalSuntikan(r) : r;
      if (!sesi) return r;
      if (r.code !== 401 && r.code !== 403) return r;
      if (sesiDiingat && r.code === 401) {
        /* Access token klien basi tetapi sesi diingat masih ada:
           ulangi sekali lewat suntikan proxy sebelum minta PIN. */
        return reqMentah(method, jalur, body, kirimBalik, KEY, timeoutMs).then(function (r2) {
          return (!r2.ok && r2.code === 401) ? gagalSuntikan(r2) : r2;
        });
      }
      return segarkanSesiPemilik(true).then(function (hasil) {
        if (!hasil.ok || !hasil.sesi) {
          return { ok: false, err: hasil.err || 'sesi-pin-habis', code: r.code, needOwner: true, perluPin: true };
        }
        return reqMentah(method, jalur, body, kirimBalik, hasil.sesi.access_token, timeoutMs);
      });
    });
  }

  /* Panggil Edge Function pin-unlock proyek ini. */
  function panggilPinUnlock(body, bearer, timeoutMs) {
    return reqMentah('POST', '/functions/v1/pin-unlock', body, false, bearer || KEY, timeoutMs);
  }
  /* Cache status kunci terakhir terverifikasi (enabled/pinLength/
     updatedAt). Gerbang memakainya supaya masuk berikutnya tidak
     menampilkan skeleton "Memeriksa Kunci" layar penuh: langsung
     pad PIN (atau buka bila nonaktif), verifikasi ulang di latar.
     Fail-closed penuh hanya bila cache belum pernah ada. */
  function simpanCacheStatusKunci(status) {
    try {
      w.localStorage.setItem(CACHE_STATUS_KUNCI_KEY, JSON.stringify({
        enabled: !!status.enabled,
        pinLength: Number(status.pinLength) === 6 ? 6 : 4,
        updatedAt: status.updatedAt || '',
        checkedAt: Date.now()
      }));
    } catch (e) {}
  }
  function cacheStatusKunci() {
    try {
      var o = JSON.parse(w.localStorage.getItem(CACHE_STATUS_KUNCI_KEY) || 'null');
      if (!o || typeof o.enabled !== 'boolean') return null;
      return {
        enabled: o.enabled,
        pinLength: Number(o.pinLength) === 6 ? 6 : 4,
        updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : '',
        checkedAt: typeof o.checkedAt === 'number' ? o.checkedAt : 0
      };
    } catch (e) { return null; }
  }
  function statusKunciServer() {
    /* Timeout 8 detik: gerbang origin baru tidak boleh menggantung
       20 detik di layar memeriksa; pesan timeout dibuat jelas oleh
       pemanggil dari err='timeout'. */
    return panggilPinUnlock({ action: 'status' }, KEY, 8000).then(function (r) {
      if (r.ok && r.data) {
        var status = {
          ok: true, enabled: !!r.data.enabled,
          pinLength: Number(r.data.pinLength) === 6 ? 6 : 4,
          updatedAt: r.data.updatedAt || r.data.updated_at || ''
        };
        simpanCacheStatusKunci(status);
        return status;
      }
      if (r.code === 404 || r.code === 501 || r.code === 409) {
        statusSesiServer = 'belum-aktif';
        return { ok: false, belumAktif: true, err: r.err, code: r.code };
      }
      return { ok: false, belumAktif: false, err: r.err, code: r.code };
    });
  }
  /* Terbitkan sesi pemilik dari PIN eksplisit lewat pin-unlock.
     Dipakai pad PIN server gerbang (config lokal tidak ada di
     origin ruang) dan pastikanSesiPin(). Di ruang, proxy mengingat
     sesi ini server-side; statusDiingat paksa di latar supaya
     tanda/hint klien jujur tanpa menahan pad PIN. */
  function unlockDenganPin(pin) {
    if (!pin) return Promise.resolve({ ok: false, status: statusSesiServer, perluPin: true });
    return panggilPinUnlock({ action: 'unlock', pin: String(pin) }).then(function (r) {
      if (r.ok && r.data) {
        var sesi = normalSesiPemilik(r.data.session || r.data);
        if (sesi) {
          simpanSesiPemilik(sesi);
          statusSesiServer = 'aktif';
          if (adaProxyRuang()) statusDiingat(true).catch(function () {});
          return { ok: true, status: 'aktif' };
        }
        statusSesiServer = 'ditolak';
        return { ok: false, status: 'ditolak', err: 'Sesi server bukan akun pemilik.' };
      }
      if (r.code === 404 || r.code === 501 || r.code === 409) {
        statusSesiServer = 'belum-aktif';
        return { ok: false, status: 'belum-aktif', belumAktif: true, err: r.err, code: r.code };
      }
      if (r.code === 401 || r.code === 403 || r.code === 429) {
        statusSesiServer = 'ditolak';
        return { ok: false, status: 'ditolak', err: r.err, code: r.code };
      }
      statusSesiServer = 'jaringan';
      return { ok: false, status: 'jaringan', err: r.err, code: r.code };
    });
  }
  /* Pastikan sesi pemilik ada: blob terenkripsi -> refresh -> PIN
     server. Tidak pernah menampilkan form; hasil {ok,status,...}. */
  function pastikanSesiPin() {
    function dariPin() {
      var pin = pinMemori();
      if (!pin) return Promise.resolve({ ok: false, status: statusSesiServer, perluPin: true });
      return unlockDenganPin(pin);
    }
    function inti() {
      if (sesiMemori) {
        return segarkanSesiPemilik(false).then(function (hasil) {
          if (hasil.ok) { statusSesiServer = 'aktif'; return { ok: true, status: 'aktif' }; }
          if (hasil.alasan === 'jaringan') {
            statusSesiServer = 'jaringan';
            return { ok: false, status: 'jaringan', err: hasil.err };
          }
          return dariPin();
        });
      }
      var pin = pinMemori();
      if (pin && w.SesiPin && w.SesiPin.ada(OWNER_SESSION_KEY)) {
        return w.SesiPin.baca(OWNER_SESSION_KEY, pin).then(function (sesi) {
          if (!sesi) return dariPin();
          sesiMemori = sesi;
          return inti();
        });
      }
      return dariPin();
    }
    /* Sesi diingat ruang dicek dulu sebelum minta PIN: remembered
       berarti proxy menyuntikkan Authorization, tidak ada PIN
       yang perlu dimasukkan pemilik. */
    return statusDiingat().then(function (diingat) {
      if (diingat && diingat.remembered) {
        return { ok: true, status: 'aktif', diingat: true };
      }
      return inti();
    });
  }
  function gantiPinServer(pinBaru, pinLama) {
    if (!sesiMemori && !pinLama) return Promise.resolve(false);
    return panggilPinUnlock(
      { action: 'ganti-pin', pin: String(pinLama || ''), pinBaru: String(pinBaru || '') },
      sesiMemori ? sesiMemori.access_token : KEY).then(function (r) {
      if (r.ok && sesiMemori && w.SesiPin) w.SesiPin.simpan(OWNER_SESSION_KEY, sesiMemori, String(pinBaru || ''));
      /* PIN berganti: sesi diingat ruang wajib dilupakan supaya
         PIN lama tidak membuka ruang lagi (server proxy juga wajib
         melupakan saat melihat ganti-pin sukses). */
      if (r.ok) lupakanDiingat('pemilik');
      return !!r.ok;
    }).catch(function () { return false; });
  }
  function cabutSesiPemilik() {
    var janji = sesiMemori
      ? reqMentah('POST', '/auth/v1/logout', {}, false, sesiMemori.access_token)
      : (sesiDiingat
        ? req('POST', '/auth/v1/logout', {})   // logout lewat suntikan proxy
        : Promise.resolve(null));
    return Promise.resolve(janji).then(function () {
      simpanSesiPemilik(null);
      return lupakanDiingat('semua');
    }).then(function () {
      pullState = {};
      statusSesiServer = 'belum-dicoba';
      return { ok: true };
    });
  }

  /* ------------------------------------------------------------------
     Bentuk baris nota. Hanya field yang benar-benar tampil di nota
     pelanggan; tidak ada harga part, modal, atau sparepart.
     ------------------------------------------------------------------ */
  var GARANSI_HARI = { '7 Hari': 7, '30 Hari': 30, '60 Hari': 60 };

  function nomorNota(o) {
    var sumber = [o && o.number, o && o.noteNumberRaw, o && o.noteNumber];
    for (var i = 0; i < sumber.length; i++) {
      if (sumber[i] === undefined || sumber[i] === null || sumber[i] === '') continue;
      var n = parseInt(sumber[i], 10);
      if (!isNaN(n) && n > 0) return n;
    }
    return 0;
  }

  function keNota(o, note) {
    note = note || {};
    var hari = GARANSI_HARI[o.warranty || note.warrantyLabel] || 0;
    var tanpaGaransi = !hari;
    var terbit = note.issuedAt || o.completedAt || o.updatedAt || new Date().toISOString();
    var sampai = tanpaGaransi ? null : new Date(new Date(terbit).getTime() + hari * 86400000).toISOString();
    return {
      local_id: o.id,
      // Nomor nota datang dalam beberapa bentuk: o.number dari nota
      // garansi, o.noteNumberRaw berupa angka, dan o.noteNumber berupa
      // teks yang sudah dipadding misalnya "0007". Semua harus
      // diturnipkan jadi angka supaya kolom integer di server tidak
      // menerima teks dan nomor nota tidak ikut menjadi nol.
      no_nota: nomorNota(o),
      token: (note.token && isUUID(note.token)) ? note.token : tokenBaru(),
      customer_name: o.customerName || o.customer_name || '',
      whatsapp: o.whatsapp || '',
      device: o.device || '',
      complaint: o.complaint || '',
      intake_condition: o.intakeCondition || o.intake_condition || '',
      handling: o.handling || '',
      total_cost: Number(o.totalCost || o.total_cost || 0),
      payment_method: o.paymentMethod || o.payment_method || '',
      // paid_at hanya diisi kalau benar-benar lunas.
      paid_at: o.paidAt || (Number(o.remaining || 0) === 0 ? o.updatedAt || null : null),
      service_status: o.serviceStatus || o.service_status || 'Progress',
      warranty: o.warranty || note.warrantyLabel || 'Non Garansi',
      warranty_days: hari,
      warranty_until: sampai,
      // Tanpa garansi berarti tanpa kedaluwarsa, bukan kedaluwarsa sekarang.
      expires_at: tanpaGaransi ? null : sampai,
      received_at: o.receivedAt || o.received_at || null,
      taken_at: o.takenAt || o.completedAt || null,
      dicabut: !!note.revoked,
      dibuat: o.createdAt || o.created_at || new Date().toISOString()
    };
  }

  /* ------------------------------------------------------------------
     Anti-timpa: ringkasan remote terakhir + penolakan push berbahaya.
     ------------------------------------------------------------------ */
  function hitungIsi(kunci, isi) {
    if (!isi || typeof isi !== 'object') return 0;
    if (kunci === 'cashflow_data') return Array.isArray(isi.txs) ? isi.txs.length : 0;
    if (kunci === 'fbposter_data') {
      return (Array.isArray(isi.posters) ? isi.posters.length : 0) +
             (Array.isArray(isi.accounts) ? isi.accounts.length : 0);
    }
    if (kunci === 'workflow_data') {
      return isi.months && typeof isi.months === 'object' ? Object.keys(isi.months).length : 0;
    }
    if (kunci === 'ronce_data') return Array.isArray(isi.tasks) ? isi.tasks.length : 0;
    if (kunci === 'calc_templates') return Array.isArray(isi.templates) ? isi.templates.length : 0;
    if (String(kunci).indexOf('app:') === 0) return Object.keys(isi).length;
    return 0;
  }
  function catatPullSukses(kunci, found, isi) {
    var ids = null;
    if (kunci === 'cashflow_data' && isi && Array.isArray(isi.txs)) {
      ids = {};
      isi.txs.forEach(function (t) { if (t && t.id) ids[t.id] = true; });
    }
    pullState[kunci] = {
      ok: true, found: !!found, at: Date.now(),
      count: found ? hitungIsi(kunci, isi) : 0, ids: ids
    };
    return pullState[kunci];
  }
  function pullOk(kunci) {
    var ps = pullState[kunci];
    return !!(ps && ps.ok);
  }
  /* Mengembalikan alasan penolakan, atau null bila push aman.
     Push kunci terjaga ditolak bila pull awal sesi belum berhasil,
     atau lokal nyaris kosong dibanding remote terakhir tanpa
     tombstone yang menutupi penghapusan itu. */
  function alasanTolakPush(kunci, isi) {
    var kunciBasis = String(kunci).indexOf('app:') === 0 ? 'cashflow_data' : kunci;
    if (!KUNCI_TERJAGA[kunciBasis]) return null;
    var ps = pullState[kunciBasis];
    if (!ps || !ps.ok) return 'pull-awal-belum-berhasil';
    var remote = ps.count || 0;
    var lokal = hitungIsi(kunci, isi);
    if (kunci === 'cashflow_data' && remote > 0) {
      var nyarisKosong = lokal === 0 ||
        (remote >= 20 && lokal < Math.max(2, remote * 0.1));
      if (nyarisKosong) {
        var tertutup = 0;
        if (ps.ids && isi && Array.isArray(isi.txs)) {
          isi.txs.forEach(function (t) {
            if (t && t.id && t.deleted_at && ps.ids[t.id]) tertutup++;
          });
        }
        if (tertutup < remote * 0.9) return 'lokal-nyaris-kosong';
      }
      /* Lebih ketat dari sekadar nyaris kosong: merge pull adalah union,
         jadi payload push yang sah selalu memuat (hampir) semua id
         remote terakhir — penghapusan sah berbentuk tombstone, id-nya
         tetap ada. Payload yang kehilangan banyak id remote berarti
         lokal sebagian/basi dan push-nya akan menghapus transaksi
         cloud. Ambang kecil memberi ruang purge manual sesekali. */
      if (ps.ids && isi && Array.isArray(isi.txs)) {
        var adaLokal = {};
        isi.txs.forEach(function (t) { if (t && t.id) adaLokal[t.id] = true; });
        var hilang = 0;
        Object.keys(ps.ids).forEach(function (id) { if (!adaLokal[id]) hilang++; });
        if (hilang > Math.max(3, remote * 0.1)) return 'lokal-kehilangan-transaksi';
      }
    }
    if (kunci === 'fbposter_data' && remote > 0) {
      if (lokal === 0 && remote >= 5) return 'lokal-nyaris-kosong';
      if (remote >= 20 && lokal < remote * 0.1) return 'lokal-nyaris-kosong';
    }
    if (kunci === 'workflow_data' && remote >= 3 && lokal === 0) {
      return 'lokal-nyaris-kosong';
    }
    return null;
  }

  /* ------------------------------------------------------------------
     Antrean: setiap pekerjaan disimpan penuh supaya bisa diulang.
     ------------------------------------------------------------------ */
  function taruh(kerja) {
    kerja.asa = Date.now();
    if (kerja && kerja.tipe === 'vault' && kerja.kunci) {
      // Cap basis pull + generasi sesi: antrean lama dari origin/sesi
      // lain tidak boleh terkirim menimpa tanpa validasi ulang.
      var kunciBasis = String(kerja.kunci).indexOf('app:') === 0 ? 'cashflow_data' : kerja.kunci;
      var ps = pullState[kunciBasis];
      kerja.basisPullAt = (ps && ps.ok) ? ps.at : 0;
      kerja.generasi = SESI_GENERASI;
    }
    var a = baca();
    if (kerja && kerja.tipe === 'vault' && kerja.kunci) {
      // Pertahankan item yang sedang dikirim, ganti antrean vault lama
      // dengan kunci sama (payload terbaru yang berlaku).
      for (var i = a.length - 1; i >= 0; i--) {
        if (a[i] && a[i] !== kerjaBerjalan && a[i].tipe === 'vault' &&
            a[i].kunci === kerja.kunci) {
          a.splice(i, 1);
        }
      }
    }
    a.push(kerja);
    // Batasi antrean supaya localStorage tidak membengkak.
    if (a.length > 300) a = a.slice(-300);
    antrean = a;
    tulis();
    st('nilai', baca().length);
  }

  /* ------------------------------------------------------------------
     Kirim satu pekerjaan. Mengembalikan Promise yang SELALU selesai
     (tidak pernah menolak) supaya antrean tidak macet.
     ------------------------------------------------------------------ */
  function kirim(kerja) {
    if (kerja.tipe === 'nota') {
      var kolom = [
        'local_id', 'no_nota', 'token', 'customer_name', 'whatsapp', 'device',
        'complaint', 'intake_condition', 'handling', 'total_cost',
        'payment_method', 'paid_at', 'service_status', 'warranty',
        'warranty_days', 'warranty_until', 'expires_at', 'received_at',
        'taken_at', 'dicabut', 'dibuat'
      ].join(',');
      return req('POST', '/rest/v1/notas', kerja.baris, true).then(function (r) {
        if (r.ok) return { ok: true };
        // Duplikat berdasarkan local_id: data itu sendiri sudah tersimpan.
        // Anggap sukses agar antrean tidak macet; tidak perlu kirim ulang.
        if (r.code === '23505' || String(r.err || '').toLowerCase().indexOf('duplicate key') >= 0) {
          return { ok: true, duplikat: true };
        }
        return { ok: false, err: r.err, code: r.code };
      });
    }
    if (kerja.tipe === 'nota-patch') {
      return req('PATCH', '/rest/v1/notas?local_id=eq.' + encodeURIComponent(kerja.id),
        kerja.baris, false).then(function (r) {
          return r.ok ? { ok: true } : { ok: false, err: r.err, code: r.code };
        });
    }
    if (kerja.tipe === 'vault') {
      return req('POST', '/rest/v1/vault', { kunci: kerja.kunci, isi: kerja.isi }, 'minimal')
        .then(function (r) {
          if (r.ok) return { ok: true };
          // Konflik: sudah ada, jadi perbarui.
          if (r.code === 409) {
            return req('PATCH', '/rest/v1/vault?kunci=eq.' + encodeURIComponent(kerja.kunci),
              { isi: kerja.isi }, false).then(function (r2) {
                return r2.ok ? { ok: true } : { ok: false, err: r2.err, code: r2.code };
              });
          }
          return { ok: false, err: r.err, code: r.code };
        });
    }
    return Promise.resolve({ ok: true });
  }

  /* ------------------------------------------------------------------
     Kirim antrean satu per satu. Berhenti saat gagal supaya urutan
     perubahan tetap terjaga.
     ------------------------------------------------------------------ */
  function kuras(paksa) {
    if (paksa && retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (berjalan && berjalanPromise) return berjalanPromise;
    if (typeof w.fetch !== 'function') {
      st('status', 'offline');
      return Promise.resolve({ ok: false, pending: baca().length, err: 'offline' });
    }
    var a = baca();
    if (!a.length) {
      st('status', 'selesai');
      st('nilai', 0);
      st('coba_lagi', 0);
      st('kesalahan', null);
      return Promise.resolve({ ok: true, pending: 0 });
    }
    if (!paksa && st('status') !== 'gagal' && Date.now() - terakhirKirim < KADAR_MS) {
      return Promise.resolve({ ok: false, pending: a.length, throttled: true });
    }
    if (paksa && st('status') === 'gagal') st('status', 'belum');

    berjalan = true;
    st('status', 'mengirim');
    terakhirKirim = Date.now();

    function langkah() {
      var a2 = baca();
      if (!a2.length) {
        berjalan = false;
        berjalanPromise = null;
        kerjaBerjalan = null;
        st('status', 'selesai');
        st('nilai', 0);
        st('coba_lagi', 0);
        st('kesalahan', null);
        if (w.SBFallback) { try { w.SBFallback(); } catch (e) {} }
        return Promise.resolve({ ok: true, pending: 0 });
      }
      /* Prioritas: snapshot cadangan app:* (~1MB, dibuat ulang tiap
         5 menit) TIDAK boleh memblokir push cashflow/workflow/nota di
         belakangnya bila proxy/server menolak ukurannya. Item kritis
         dikirim duluan; snapshot menyusul bila antrean kritis kosong. */
      var kerja = null;
      for (var pi = 0; pi < a2.length; pi++) {
        var kandidat = a2[pi];
        if (!(kandidat.tipe === 'vault' &&
              String(kandidat.kunci || '').indexOf('app:') === 0)) {
          kerja = kandidat;
          break;
        }
      }
      if (!kerja) kerja = a2[0];
      kerjaBerjalan = kerja;
      function lepasDariAntrean() {
        var b = baca();
        var idx = b.indexOf(kerja);
        if (idx >= 0) { b.splice(idx, 1); antrean = b; tulis(); }
        if (kerjaBerjalan === kerja) kerjaBerjalan = null;
        st('nilai', baca().length);
      }
      /* Validasi fail-closed sebelum mengirim antrean:
         - nota & vault pemilik tanpa sesi pemilik: TAHAN (jangan kirim
           sebagai anon, jangan buang).
         - vault terjaga tanpa pull sukses sesi ini: TAHAN sampai pull.
         - payload vault basi (antrean lama tanpa cap basis, atau kini
           nyaris kosong dibanding remote terakhir): BUANG. */
      function buangDanLanjut(alasan) {
        lepasDariAntrean();
        st('dibuang_basi', (st('dibuang_basi') || 0) + 1);
        try { console.warn('[Supa] Antrean basi dibuang:', kerja.kunci || kerja.tipe, alasan); } catch (e) {}
        return langkah();
      }
      function tahan(hasil) {
        berjalan = false;
        berjalanPromise = null;
        kerjaBerjalan = null;
        st('status', 'menunggu');
        st('nilai', baca().length);
        return hasil;
      }
      if ((kerja.tipe === 'nota' || kerja.tipe === 'nota-patch') && !punyaAksesPemilik()) {
        return Promise.resolve(tahan({ ok: false, pending: a2.length, menungguSesiPin: true }));
      }
      if (kerja.tipe === 'vault' && kerja.kunci) {
        var kunciBasis2 = String(kerja.kunci).indexOf('app:') === 0 ? 'cashflow_data' : kerja.kunci;
        if (!KUNCI_MITRA[kerja.kunci] && !punyaAksesPemilik()) {
          return Promise.resolve(tahan({ ok: false, pending: a2.length, menungguSesiPin: true }));
        }
        if (KUNCI_TERJAGA[kunciBasis2]) {
          if (!kerja.basisPullAt) return buangDanLanjut('antrean-lama-tanpa-basis-pull');
          if (!pullOk(kunciBasis2)) {
            return Promise.resolve(tahan({ ok: false, pending: a2.length, menungguPull: true }));
          }
          var alasanBasi = alasanTolakPush(kerja.kunci, kerja.isi);
          if (alasanBasi) return buangDanLanjut(alasanBasi);
        }
      }
      return kirim(kerja).then(function (r) {
        if (r && r.ok) {
          lepasDariAntrean();
          st('coba_lagi', 0);
          st('kesalahan', null);
          return langkah();
        }
        /* Gagal jaringan/server sesaat: tahan pekerjaan itu dan coba
           lagi (data vault tidak dibuang). Pengecualian anti-macet:
           - snapshot app:* yang ditolak permanen (mis. 413 batas proxy)
             atau gagal 2x: buang, snapshot berikutnya dibuat ulang;
           - payload vault yang ditolak permanen 400/413/422 sebanyak
             3x: buang antreannya saja — data lokal utuh dan push
             berikutnya mengantrekan payload segar;
           - nota ditolak permanen 4xx 3x: lepas seperti sebelumnya.
           Tanpa ini satu item macet memblokir semua push di belakangnya
           selamanya (tulis ruang tidak pernah sampai cloud). */
        var errMsg = r && r.err ? r.err : 'tidak diketahui';
        kerja.coba = (kerja.coba || 0) + 1;
        tulis();
        var tries = kerja.coba;
        st('status', 'gagal');
        st('kesalahan', errMsg);
        st('coba_lagi', tries);
        var kode = r && typeof r.code === 'number' ? r.code : 0;
        var tolakPermanen = kode >= 400 && kode < 500 && kode !== 408 && kode !== 429;
        var snapshotCadangan = kerja.tipe === 'vault' &&
          String(kerja.kunci || '').indexOf('app:') === 0;
        var buang = false;
        if (snapshotCadangan && (tolakPermanen || tries >= 2)) buang = true;
        else if (kerja.tipe === 'vault' && tries >= 3 &&
                 (kode === 400 || kode === 413 || kode === 422)) buang = true;
        else if (kerja.tipe !== 'vault' && tolakPermanen && tries >= 3) buang = true;
        if (buang) {
          try { console.warn('[Supa] Antrean macet dibuang:', kerja.kunci || kerja.tipe, errMsg); } catch (eW) {}
          lepasDariAntrean();
          st('coba_lagi', 0);
          return langkah();
        }
        berjalan = false;
        berjalanPromise = null;
        kerjaBerjalan = null;
        var waitMs = Math.min(30000, 2000 * Math.pow(2, Math.min(tries - 1, 4)));
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = w.setTimeout(function () { retryTimer = null; kuras(true); }, waitMs);
        return { ok: false, pending: baca().length, err: errMsg, code: kode || undefined };
      }).catch(function (e) {
        berjalan = false;
        berjalanPromise = null;
        kerjaBerjalan = null;
        st('status', 'gagal');
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = w.setTimeout(function () { retryTimer = null; kuras(true); }, 5000);
        return { ok: false, pending: baca().length, err: (e && e.message) || 'jaringan' };
      });
    }
    berjalanPromise = langkah();
    return berjalanPromise;
  }

  /* ------------------------------------------------------------------
     Dipanggil dari lapisan data setiap kali ada perubahan.
     Tidak pernah melempar ke pemanggil.
     ------------------------------------------------------------------ */
  function antar(ethod, path, body, hasil) {
    try {
      if (!URL || !KEY) return;
      var seg = String(path).split('?')[0].split('/').filter(Boolean);
      if (seg[0] !== 'api' || seg[1] !== 'mascim') return;
      var r = seg.slice(2);

      var svc = (hasil && hasil.service) ? hasil.service : null;

      if (r[0] === 'services' && (ethod === 'POST' || (ethod === 'PATCH' && r.length === 2))) {
        if (!svc) return;
        taruh({ tipe: 'nota', baris: keNota(svc, (svc.warrantyNote) || {}) });
        w.setTimeout(kuras, 30);
        return;
      }
      if (r[0] === 'services' && r[2] === 'confirm-taken' && svc) {
        // Nota baru terbit di sini: kirim ulang agar token dan masa
        // berlaku garansi ikut tersimpan di server.
        taruh({ tipe: 'nota', baris: keNota(svc, svc.warrantyNote || {}) });
        w.setTimeout(kuras, 30);
        return;
      }
      if (r[0] === 'services' && r[2] === 'status' && svc) {
        taruh({
          tipe: 'nota-patch', id: svc.id,
          baris: {
            service_status: svc.serviceStatus,
            taken_at: svc.takenAt || null,
            completed_at: svc.completedAt || null,
            warranty: svc.warranty || 'Non Garansi'
          }
        });
        w.setTimeout(kuras, 30);
      }
    } catch (e) { /* sinkronisasi tidak boleh mengganggu alur utama */ }
  }

  /* ------------------------------------------------------------------
     Cadangan terpusat: kirim seluruh isi localStorage aplikasi.
     Dipanggil berkala dan saat pengguna menekan tombol Sinkronkan.
     ------------------------------------------------------------------ */
  /* Kunci localStorage yang TIDAK boleh ikut snapshot app:*: sesi
     (pemilik + Daftar Pantau), config kunci, antrean, token push,
     dan snapshot lokal itu sendiri. */
  function kunciSensitif(k) {
    if (!k) return true;
    if (k === ANTARE || k === KUNCI_VAULT || k === OWNER_SESSION_KEY) return true;
    if (k === 'daftar-pantau:v1:session') return true;
    if (k === 'alima_lock_config_v1' || k === 'alima_lock_bio_v1') return true;
    if (k === CACHE_STATUS_KUNCI_KEY || k === HINT_DIINGAT_KEY) return true;
    if (k === 'alima_push_action_token' || k === 'alima_push_device_id') return true;
    if (k === 'nava_ronce_sesi_v3' || k === 'mascim_sb_pos') return true;
    if (k.indexOf('daftar-pantau:') === 0 || k.indexOf('alima-owner:') === 0) return true;
    if (k.indexOf('sb-') === 0 || k.indexOf('nava.autobackup') === 0) return true;
    if (/(^|:|_|-)(session|sesi|token|password|secret)(:|_|-|$)/i.test(k)) return true;
    return false;
  }

  function cadangan() {
    try {
      // Snapshot terpusat hanya sesudah sesi pemilik + pull awal
      // cashflow berhasil: origin baru/kosong tidak boleh menimpa
      // snapshot hari ini di server.
      if (!punyaAksesPemilik()) return null;
      if (!pullOk('cashflow_data')) return null;
      var rawP = w.localStorage.getItem('projectnava.v3');
      if (!rawP || rawP.length < 80) return null; // perlindungan: jangan snapshot jika data lokal belum siap/kosong
      /* Batasi total snapshot: dulu semua kunci <400KB ikut sehingga
         totalnya bisa >1MB dan mudah ditolak/terpotong proxy ruang.
         Kunci inti (dipakai fallback pull) masuk duluan; kunci lain
         hanya bila masih muat di bawah batas total. */
      var BATAS_TOTAL = 900000;
      var isi = {};
      var total = 0;
      var prioritas = ['projectnava.v3', 'nava.mascim.local.v1', 'nava.bank.v1'];
      function masukkan(k) {
        if (!k || kunciSensitif(k) || isi[k] !== undefined) return;
        var v = w.localStorage.getItem(k);
        if (!v || v.length >= 400000) return;
        if (total + v.length > BATAS_TOTAL && k !== 'projectnava.v3') return;
        isi[k] = v;
        total += v.length;
      }
      prioritas.forEach(masukkan);
      for (var i = 0; i < w.localStorage.length; i++) {
        masukkan(w.localStorage.key(i));
      }
      if (!isi['projectnava.v3']) return null;
      var kunci = 'app:' + new Date().toISOString().slice(0, 10);
      taruh({ tipe: 'vault', kunci: kunci, isi: isi });
      st('cadangan', kunci);
      w.setTimeout(kuras, 30);
      return kunci;
    } catch (e) { return null; }
  }

  /* ------------------------------------------------------------------
     Baca nota publik dari server. Dipakai nota.html.
     Jalur utama RPC ambil_nota(p_token) (server/pin-unlock/
     rls-ketat.sql tahap 1): POST /rest/v1/rpc/ambil_nota, anon,
     hasil satu objek nota atau null — bukan array, tanpa id/local_id.
     Sesudah RLS ketat tahap 2 anon tidak punya akses tabel notas
     sama sekali, jadi RPC ini satu-satunya jalur publik.
     Fallback GET tabel lama HANYA bila RPC menjawab 404 (tahap 1
     belum diterapkan) supaya nota tetap jalan masa transisi; error
     lain (jaringan/500/dsb) tidak fallback. Token tidak dicatat di
     log dan disaring dari pesan error yang diteruskan ke halaman.
     Mengembalikan Promise baris nota (objek kolom putih di bawah,
     bentuk yang sama seperti select lama untuk nota.html); menolak
     kalau tidak ditemukan/dicabut/kedaluwarsa.
     ------------------------------------------------------------------ */
  var KOLOM_NOTA_PUBLIK = [
    'no_nota', 'token', 'customer_name', 'whatsapp', 'device',
    'complaint', 'intake_condition', 'handling', 'total_cost',
    'payment_method', 'paid_at', 'service_status', 'warranty',
    'warranty_days', 'warranty_until', 'expires_at', 'received_at',
    'taken_at', 'dicabut'
  ];

  /* Saring ke kolom putih persis select lama: kolom lain yang ikut
     terkirim server (id/local_id/dibuat/kolom baru kelak) tidak
     diteruskan ke nota.html. Bukan objek polos = null. */
  function normalNotaPublik(b) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
    var out = {};
    KOLOM_NOTA_PUBLIK.forEach(function (k) {
      if (b[k] !== undefined) out[k] = b[k];
    });
    return out;
  }

  function errNota(r, token) {
    var pesan = String((r && r.err) || 'gagal');
    if (token && pesan.indexOf(token) >= 0) {
      pesan = pesan.split(token).join('[token]');
    }
    return new Error(pesan);
  }

  /* Satu objek mentah (RPC atau baris fallback) -> baris nota siap
     nota.html, atau lempar alasan penolakannya. RPC yang sudah
     diketatkan mengembalikan penanda {dicabut:true} /
     {kedaluwarsa:true} TANPA isi nota; bentuk lama yang masih
     membawa isi + dicabut/expires_at lewat juga ditolak di sini. */
  function hasilNota(b) {
    if (b === null || b === undefined) throw new Error('nota tidak ditemukan');
    var nota = normalNotaPublik(b);
    if (!nota) throw new Error('respons nota rusak');
    if (b.dicabut) throw new Error('nota dicabut');
    if (b.kedaluwarsa) throw new Error('nota kedaluwarsa');
    if (nota.expires_at) {
      var habis = new Date(nota.expires_at).getTime();
      if (!isNaN(habis) && habis < Date.now()) throw new Error('nota kedaluwarsa');
    }
    return nota;
  }

  function ambilNotaLama(token) {
    return req('GET', '/rest/v1/notas?token=eq.' + encodeURIComponent(token) +
      '&select=' + KOLOM_NOTA_PUBLIK.join(','), undefined, false, { auth: 'anon' })
      .then(function (r) {
        if (!r.ok) throw errNota(r, token);
        if (!Array.isArray(r.data) || !r.data.length) {
          throw new Error('nota tidak ditemukan');
        }
        return hasilNota(r.data[0]);
      });
  }

  function ambilNota(token) {
    if (!token) return Promise.reject(new Error('token kosong'));
    if (!isUUID(token)) return Promise.reject(new Error('Format token tidak valid'));
    return req('POST', '/rest/v1/rpc/ambil_nota', { p_token: token },
      false, { auth: 'anon' }).then(function (r) {
        if (r.ok) return hasilNota(r.data);
        if (r.code === 404) return ambilNotaLama(token);
        throw errNota(r, token);
      });
  }

  /* ------------------------------------------------------------------
     Bersihkan baris nota yang kedaluwarsa lebih dari 90 hari supaya
     tabel tidak menumpuk. Aman: hanya baris yang sudah lewat masa
     berlaku DAN lewat 90 hari.
     ------------------------------------------------------------------ */
  function bersihkan() {
    var batas = new Date(Date.now() - 90 * 86400000).toISOString();
    return req('DELETE', '/rest/v1/notas?expires_at=lt.' + encodeURIComponent(batas) +
      '&expires_at=not.is.null&taken_at=lt.' + encodeURIComponent(batas), undefined, false);
  }

  /* ------------------------------------------------------------------
     Lencana status. Ditambahkan sendiri oleh modul ini, tidak
    menyentuh elemen yang sudah ada, jadi tidak mungkin merusak tata
     letak layar yang sekarang.
     ------------------------------------------------------------------ */
  var lencana = null;
  var posI = 'mascim_sb_pos';

  function loadPosisi() {
    try { return JSON.parse(w.localStorage.getItem(posI) || 'null'); }
    catch (e) { return null; }
  }

  function simpanPosisi(x, y) {
    try { w.localStorage.setItem(posI, JSON.stringify({ x: x, y: y })); } catch (e) {}
  }

  function buatLencana() {
    if (lencana || !w.document || !w.document.body) return;

    // Bentuk kecil: cuma titik 26px yang tidak menutupi tombol lain.
    // Disentuh untuk membuka, dan bisa diseret ke mana saja. Posisi
    // terakhir diingat supaya tidak muncul di tempat yang sama tiap kali.
    var b = w.document.createElement('div');
    b.id = 'mascim-sb';

    var titik = w.document.createElement('span');
    titik.id = 'mascim-sb-titik';
    titik.style.cssText = 'width:9px;height:9px;border-radius:50%;background:#35d07f;' +
      'display:block;flex:0 0 auto';

    var teks = w.document.createElement('span');
    teks.id = 'mascim-sb-teks';
    teks.textContent = 'Tersambung';
    teks.style.cssText = 'display:none;white-space:nowrap';

    var tombol = w.document.createElement('button');
    tombol.textContent = 'Sinkron';
    tombol.style.cssText = 'display:none;border:0;border-radius:999px;padding:4px 10px;' +
      'cursor:pointer;font:700 11px/1.2 system-ui,sans-serif;background:#35d07f;color:#06240f';

    b.appendChild(titik); b.appendChild(teks); b.appendChild(tombol);
    b.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:9999;' +
      'display:flex;align-items:center;gap:7px;padding:8px;border-radius:999px;' +
      'font:600 11px/1.2 system-ui,sans-serif;color:#d7ffe4;background:#0d3b1c;' +
      'border:1px solid #1f6b39;opacity:.75;box-shadow:0 2px 8px rgba(0,0,0,.35);' +
      'touch-action:none;user-select:none;-webkit-user-select:none';

    // Pulihkan posisi tersimpan.
    var pos = loadPosisi();
    if (pos && typeof pos.x === 'number') {
      b.style.left = pos.x + 'px';
      b.style.top = pos.y + 'px';
      b.style.bottom = 'auto';
    }

    var buka = false;
    function setBuka(nilai) {
      buka = nilai;
      teks.style.display = nilai ? 'inline' : 'none';
      tombol.style.display = nilai ? 'inline-block' : 'none';
      b.style.opacity = nilai ? '1' : '.55';
    }

    // Seret: pakai Pointer Event, tersedia di WebView modern. Bila tidak
    // ada, lencana tetap bisa disentuh untuk membuka.
    var seret = null;
    function mulaiSeret(x, y) {
      var kotak = b.getBoundingClientRect ? b.getBoundingClientRect() : { left: 10, top: 10 };
      seret = { dx: x - (kotak.left || 0), dy: y - (kotak.top || 0), geser: false };
    }
    function jalanSeret(x, y) {
      if (!seret) return;
      var nx = x - seret.dx, ny = y - seret.dy;
      if (Math.abs(nx - (seret.x0 || nx)) > 3 || seret.geser) seret.geser = true;
      b.style.left = nx + 'px';
      b.style.top = ny + 'px';
      b.style.bottom = 'auto';
      b.style.right = 'auto';
    }
    function selesaiSeret() {
      if (!seret) return;
      var l = parseInt(b.style.left, 10), t = parseInt(b.style.top, 10);
      if (!isNaN(l) && !isNaN(t)) simpanPosisi(l, t);
      var cumaGeser = seret.geser;
      seret = null;
      // Lepas tanpa gerak berarti menyentuh: buka atau tutup.
      if (!cumaGeser) setBuka(!buka);
    }

    if (w.PointerEvent) {
      b.addEventListener('pointerdown', function (e) {
        if (e.target === tombol) return;
        mulaiSeret(e.clientX, e.clientY);
      });
      b.addEventListener('pointermove', function (e) {
        if (seret) { jalanSeret(e.clientX, e.clientY); e.preventDefault(); }
      });
      b.addEventListener('pointerup', selesaiSeret);
      b.addEventListener('pointercancel', selesaiSeret);
    } else {
      // Peramban lama: ketuk untuk buka atau tutup.
      b.addEventListener('click', function (e) {
        if (e.target === tombol) return;
        setBuka(!buka);
      });
    }

    tombol.addEventListener('click', function (e) {
      e.stopPropagation();
      teks.textContent = 'Mengirim...';
      if (w.Supa.cadangan) w.Supa.cadangan();
      w.Supa.kuras();
      w.setTimeout(tampilStatus, 900);
      setBuka(false);
    });

    w.document.body.appendChild(b);
    lencana = b;
    setBuka(false);
    tampilStatus();
  }

  function tampilStatus() {
    if (!lencana) return;
    var s2 = w.Supa.status();
    var t = w.document.getElementById('mascim-sb-teks');
    var dot = w.document.getElementById('mascim-sb-titik');
    if (!t || !dot) return;
    /* Indikator jujur: titik hijau hanya bila pull cashflow sesi ini
       sudah berhasil dan tidak ada error/antrean. Dulu lencana hijau
       "Tersambung" walau pull gagal total dan layar menampilkan data
       lokal sebagian seolah final. */
    var syncSt = (w.Sync && typeof w.Sync.getStatus === 'function')
      ? w.Sync.getStatus() : null;
    var label, warna;
    if (!s2.ada) { label = 'Tanpa server'; warna = '#8a8a8a'; }
    else if (syncSt && syncSt.isSyncing) { label = 'Menyinkronkan…'; warna = '#e0b400'; }
    else if (syncSt && (syncSt.lastError || !syncSt.pullAwalOk)) {
      label = 'Belum tersinkron'; warna = '#e05a5a';
    }
    else if (s2.antrean > 0) { label = 'Menunggu ' + s2.antrean; warna = '#e0b400'; }
    else if (s2.status === 'gagal') { label = 'Server belum bisa'; warna = '#e05a5a'; }
    else { label = 'Tersinkron'; warna = '#35d07f'; }
    t.textContent = label;
    dot.style.background = warna;
    // Kalau ada antrean, pancing supaya pengguna melihat.
    if (s2.antrean > 0 && lencana.style.opacity === '.55') lencana.style.opacity = '.8';
    w.setTimeout(tampilStatus, 6000);
  }

  if (w.document) {
    // Lencana sinkron hanya di aplikasi utama sesudah gerbang pemilik
    // terbuka — bukan di nota pelanggan / halaman kalkulator mitra.
    var jadwalLencana = function () {
      if (w.Gate && typeof w.Gate.whenReady === 'function') {
        w.Gate.whenReady().then(function () {
          if (w.Gate.mode() === 'pemilik') buatLencana();
        });
      }
    };
    if (w.document.readyState === 'loading') {
      w.document.addEventListener('DOMContentLoaded', jadwalLencana);
    } else {
      w.setTimeout(jadwalLencana, 900);
    }
  }

  /* ------------------------------------------------------------------
     Simpan/baca satu kunci di tabel vault (cadangan terpusat).
     Dipakai untuk sinkronisasi antar perangkat/tautan: harga tersimpan
     kalkulator service HP, dsb. Tulis lewat antrean (tidak pernah gagal
     aplikasi), baca langsung dengan fetch.
     ------------------------------------------------------------------ */
  function vaultPut(kunci, isi) {
    if (!URL || !KEY) return false;
    // Kunci pemilik tanpa sesi pemilik: tolak lokal, jangan antre
    // sebagai anon. (Antrean lama yang sudah terlanjur ada ditahan
    // kuras() sampai sesi pemilik masuk.)
    if (!KUNCI_MITRA[kunci] && !punyaAksesPemilik()) {
      st('push_ditolak', kunci + ':sesi-pin-belum-ada');
      return false;
    }
    var alasan = alasanTolakPush(kunci, isi);
    if (alasan) {
      try { console.warn('[Supa] Push ditolak:', kunci, alasan); } catch (e) {}
      st('push_ditolak', kunci + ':' + alasan);
      return false;
    }
    taruh({ tipe: 'vault', kunci: kunci, isi: isi });
    w.setTimeout(function () { kuras(true); }, 10);
    return true;
  }

  /* Hasil bertipe supaya pemanggil bisa membedakan ERROR dari KOSONG:
     {ok:true,  found:true,  isi}  baris ada
     {ok:true,  found:false, isi:null}  server menjawab, baris kosong
     {ok:false, found:false, isi:null, err, code}  gagal (jaringan/
     server/belum masuk pemilik) — JANGAN dianggap kosong. */
  function vaultGet(kunci, opsi) {
    if (!URL || !KEY) {
      return Promise.resolve({ ok: false, found: false, isi: null, err: 'tidak-terkonfigurasi' });
    }
    return req('GET', '/rest/v1/vault?kunci=eq.' + encodeURIComponent(kunci) + '&select=isi&limit=1',
      undefined, false, opsi && opsi.timeout ? { timeout: opsi.timeout } : undefined)
      .then(function (r) {
        if (!r || !r.ok) {
          return { ok: false, found: false, isi: null, err: (r && r.err) || 'gagal', code: r && r.code, needOwner: !!(r && r.needOwner) };
        }
        var baris = r.data;
        /* Bentuk tak terduga = respons rusak/terpotong, BUKAN kosong.
           Hanya array kosong dari server yang sah disebut found:false;
           selain itu pull harus gagal berlabel basi dan push ditahan,
           supaya lokal sebagian tidak menimpa cloud yang penuh. */
        if (!Array.isArray(baris)) {
          return { ok: false, found: false, isi: null, err: 'respons-rusak', code: r.code };
        }
        if (!baris.length) {
          catatPullSukses(kunci, false, null);
          return { ok: true, found: false, isi: null };
        }
        var isi = baris[0] ? baris[0].isi : null;
        if (!isi || typeof isi !== 'object') {
          return { ok: false, found: false, isi: null, err: 'isi-vault-rusak', code: r.code };
        }
        catatPullSukses(kunci, true, isi);
        return { ok: true, found: true, isi: isi };
      })
      .catch(function (e) {
        return { ok: false, found: false, isi: null, err: (e && e.message) || 'jaringan' };
      });
  }

  w.Supa = {
    url: URL,
    // Kunci publik ikut dikembalikan supaya halaman nota bisa memanggil
    // fungsi baca lewat modul yang sama.
    ambilNota: ambilNota,
    antar: antar,
    cadangan: cadangan,
    kuras: kuras,
    bersihkan: bersihkan,
    vaultPut: vaultPut,
    pushDitolak: function () { return st('push_ditolak') || null; },
    vaultGet: vaultGet,
    pullOk: pullOk,
    gantiPinServer: gantiPinServer,
    sesiPin: {
      email: OWNER_EMAIL,
      sessionKey: OWNER_SESSION_KEY,
      pastikan: pastikanSesiPin,
      statusKunci: statusKunciServer,
      statusDiingat: statusDiingat,
      lupakanDiingat: lupakanDiingat,
      unlockDenganPin: unlockDenganPin,
      cacheStatusKunci: cacheStatusKunci,
      simpanCacheStatusKunci: simpanCacheStatusKunci,
      diingat: function () { return sesiDiingat; },
      gantiPin: gantiPinServer,
      cabut: cabutSesiPemilik,
      status: function () { return statusSesiServer; },
      punyaSesi: function () { return !!bacaSesiPemilik(); },
      _setStatus: function (v) { statusSesiServer = v; },
      _simpanSesi: simpanSesiPemilik,
      _normalSesi: normalSesiPemilik
    },
    _test: {
      alasanTolakPush: alasanTolakPush,
      hitungIsi: hitungIsi,
      kunciSensitif: kunciSensitif,
      klasifikasi: klasifikasi,
      catatPullSukses: catatPullSukses,
      pullState: function () { return pullState; },
      req: req
    },
    status: function () {
      return {
        status: st('status') || 'belum',
        antrean: baca().length,
        cadangan: st('cadangan') || null,
        kesalahan: st('kesalahan') || null,
        sesiServer: statusSesiServer,
        sesiDiingat: sesiDiingat,
        coba_lagi: st('coba_lagi') || 0,
        ada: !!URL
      };
    },
    // Mengemptysetkan antrean setelah server dipastikan jalan. Dipakai
    // hanya dari halaman pengaturan setelah pengguna menekan tombol
    // "Tersambung".
    konfirmasi: function () {
      st('status', 'selesai');
      try { w.localStorage.removeItem(ANTARE); } catch (e) {}
      antrean = null;
    }
  };

})(window);