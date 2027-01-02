/* Daftar Pantau admin pusat di Cashflow Alima pribadi.
   SATU KESATUAN PIN (koreksi pemilik 27 Des 2026): tidak ada form
   email/password admin di sini. Sesudah AppLock PIN/sidik jari
   dibuka, Daftar Pantau langsung tampil: sesi admin diterbitkan
   server oleh Edge Function pin-unlock proyek produk sesudah PIN
   dari memori terverifikasi (hash PIN + rate limit di server),
   disimpan TERENKRIPSI kunci turunan PIN (sesi-pin.js). Pemilik
   tidak mengetik email/password; akun admin di server dikelola
   Nava lewat Auth Admin API, password-nya tidak diketahui siapa pun
   dan tidak pernah ada di kode/file/log.
   Hanya publishable key (publik) di frontend; keamanan data dijaga
   RLS + RPC khusus admin di server. Jangan pernah menaruh
   service_role/secret key, password, atau PIN di file ini.
   Fitur ini khusus aplikasi pribadi pemilik dan tidak boleh ikut ke
   aplikasi teknisi. Sesi bisa dicabut di HP ini (tombol Cabut Sesi)
   atau server-side oleh Nava (Admin API signOut global); ganti PIN
   AppLock ikut mengganti hash PIN server.
   MODE DUKUNGAN (27 Des 2026): tombol "Akses Akun Teknisi" di detail
   teknisi. Pemilik memasukkan PIN yang diberikan teknisi itu sendiri;
   PIN tidak ditampilkan, tidak disimpan, tidak di-log. Login memakai
   jalur auth teknisi yang sama dengan aplikasi pusat (WA + PIN).
   Sesi dukungan TERPISAH TOTAL dari sesi admin: namespace sendiri
   (daftar-pantau:v1:dukungan-enc, terenkripsi kunci turunan PIN
   pemilik), tidak menimpa sesi admin maupun data pemilik, baca-saja,
   banner "Mode Dukungan" selalu tampil, keluar mengakhiri sesi
   teknisi di server. Masuk/keluar dicatat ke dukungan_audit
   (admin-only, tanpa PIN). Teknisi disarankan ganti PIN sesudah
   dibantu. */
(function (w) {
  'use strict';

  var URL_PUSAT = 'https://umqkeugyafavgjcotlrd.supabase.co';
  var PUBLISHABLE_KEY = 'sb_publishable_LOySmdlPVBpzFMQ8z5iyYQ_IIrcHrdG';
  var SESSION_KEY = 'daftar-pantau:v1:session-enc';
  var SESSION_KEY_LAMA = 'daftar-pantau:v1:session';   // plaintext lama: dimigrasi lalu dihapus
  var DUKUNGAN_KEY = 'daftar-pantau:v1:dukungan-enc';  // sesi teknisi mode dukungan, terpisah dari sesi admin
  var DUKUNGAN_GAGAL_KEY = 'daftar-pantau:v1:dukungan-gagal';
  var sesiMemori = null;
  var dukunganMemori = null; // {sesi, shopId, namaKonter, namaTeknisi, whatsapp, masukPada}
  var statusSesiAdmin = 'belum-dicoba'; // aktif|belum-aktif|ditolak|jaringan|perlu-pin
  /* Sesi admin diingat proxy ruang (bridge /api/alima-session/*):
     permintaan admin tanpa sesiMemori disuntikkan Authorization
     server-side. 401 membersihkan tanda ini. */
  var sesiDiingatAdmin = false;
  var APP_PUSAT = 'https://aplikasi-pusat-teknisi.vercel.app';

  var CHAT_BUCKET = 'pantau-chat-attachments';
  var CHAT_TABLE = 'pantau_chat_messages';
  var SQL_MIGRATION_PATH = 'assets/sql/daftar-pantau-pusat.sql?v=20261229c';
  var SQL_EDITOR_URL = 'https://supabase.com/dashboard/project/umqkeugyafavgjcotlrd/sql/new';
  var signedUrlCache = {}; // path -> { url, exp }
  var rtSocket = null;
  var rtHeartbeat = null;
  var rtReconnectTimer = null;
  var rtRetryMs = 2000;
  var rtRef = 1;
  var rtToken = '';

  var state = {
    siap: false,
    memuat: false,
    admin: null,
    hariServer: null,
    teknisi: [],
    cari: '',
    filter: 'semua',
    tab: 'ringkasan', // ringkasan | pesan | tempo | maintenance
    detailId: null,
    aksesId: null,
    dukunganData: null,
    dukunganMemuat: false,
    dukunganError: '',
    // State Chat Dua Arah
    chatTersedia: null, // null (belum dicek) | true | false (migrasi SQL belum aktif)
    chatError: '',
    chatCari: '',
    chatShopId: null,
    chatMessages: [], // semua pesan ringkas terbaru / thread aktif
    chatByShop: {},   // shopId -> array pesan terurut ascending
    chatUnread: {},   // shopId -> jumlah pesan teknisi belum dibaca
    chatLast: {},     // shopId -> pesan terakhir
    chatMemuat: false,
    chatMengirim: false,
    chatDraftText: '',
    chatDraftCat: 'umum',
    chatDraftCard: null,
    chatDraftImg: null, // { blob, dataUrl, name, mime }
    // State Aktivasi SQL Gabungan
    sqlText: '',
    sqlMemuat: false,
    sqlPreview: false,
    // State Referral (+30 hari kelipatan otomatis saat topup pertama)
    referralTersedia: null,
    referralCodes: {}, // shopId -> code
    referrals: [],     // [{ referred_shop_id, referrer_shop_id, source, bonus_days, rewarded_at, created_at }]
    // State Tab Maintenance
    maintTersedia: null,
    maintNotes: {},    // shopId -> { issue_status, admin_note, updated_at }
    maintLogs: [],     // [{ id, shop_id, action, summary, created_at }]
    maintCari: '',
    maintFilter: 'semua', // semua | bermasalah | menunggu | referral
    maintShopId: null,
    // Filter bulan pada kartu Omzet Sewa ('YYYY-MM', kosong = bulan server berjalan)
    omzetBulan: '',
    error: ''
  };

  function $(s) { return w.document.querySelector(s); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function rp(n) {
    return 'Rp' + Math.round(Number(n) || 0).toLocaleString('id-ID');
  }
  function toast(msg) { if (w.App && w.App.toast) w.App.toast(msg); }
  function tanggalSaja(v) { return v ? String(v).slice(0, 10) : ''; }
  function formatTanggal(v) {
    var t = tanggalSaja(v);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return '-';
    var p = t.split('-');
    var bulan = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    return Number(p[2]) + ' ' + bulan[Number(p[1]) - 1] + ' ' + p[0];
  }
  function hariAntara(dari, sampai) {
    if (!dari || !sampai) return null;
    var a = new Date(dari + 'T00:00:00Z').getTime();
    var b = new Date(sampai + 'T00:00:00Z').getTime();
    if (!isFinite(a) || !isFinite(b)) return null;
    return Math.round((b - a) / 86400000);
  }
  function hariIniWib() {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(new Date());
    } catch (e) {
      var d = new Date();
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
        '-' + String(d.getDate()).padStart(2, '0');
    }
  }

  /* ---------- Sesi admin ---------- */
  function pinMemori() {
    return (w.AppLock && typeof w.AppLock.pinMemori === 'function')
      ? w.AppLock.pinMemori() : '';
  }
  function bacaSesi() { return sesiMemori; }
  function simpanSesi(sesi) {
    if (sesi && typeof w.__ALIMA_PROXY__ === 'function' && sesi.refresh_token) {
      /* Refresh token milik simpanan server-side proxy ruang;
         klien tidak ikut me-refresh token yang sama (rotasi). */
      sesi = Object.assign({}, sesi, { refresh_token: null });
    }
    sesiMemori = sesi || null;
    try { w.localStorage.removeItem(SESSION_KEY_LAMA); } catch (e) {}
    if (!sesi) {
      if (w.SesiPin) w.SesiPin.hapus(SESSION_KEY);
      return null;
    }
    var pin = pinMemori();
    if (pin && w.SesiPin) w.SesiPin.simpan(SESSION_KEY, sesi, pin);
    else if (w.SesiPin) w.SesiPin.hapus(SESSION_KEY);   // blob lama basi sesudah rotasi
    return sesi;
  }
  /* Muat sesi: memori -> blob terenkripsi (butuh PIN) -> migrasi
     plaintext lama sekali lalu hapus plaintext-nya. */
  function muatSesi() {
    if (sesiMemori) return Promise.resolve(sesiMemori);
    var pin = pinMemori();
    if (pin && w.SesiPin && w.SesiPin.ada(SESSION_KEY)) {
      return w.SesiPin.baca(SESSION_KEY, pin).then(function (sesi) {
        if (sesi) sesiMemori = sesi;
        return sesiMemori;
      });
    }
    try {
      var rawLama = w.localStorage.getItem(SESSION_KEY_LAMA);
      if (rawLama) {
        var lama = JSON.parse(rawLama);
        w.localStorage.removeItem(SESSION_KEY_LAMA);
        if (lama && lama.access_token) {
          sesiMemori = lama;
          if (pin && w.SesiPin) w.SesiPin.simpan(SESSION_KEY, lama, pin);
          return Promise.resolve(sesiMemori);
        }
      }
    } catch (e) {}
    return Promise.resolve(null);
  }
  function normalSesi(data) {
    if (!data || !data.access_token) return null;
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token || null,
      expires_at: data.expires_at ||
        (data.expires_in ? Math.floor(Date.now() / 1000) + data.expires_in : null),
      user: data.user ? { id: data.user.id, email: data.user.email } : null
    };
  }
  function pesanError(data, status, opts) {
    var mentah = String((data && (data.msg || data.message || data.error_description || data.error)) || '');
    var rendah = mentah.toLowerCase();
    if (rendah.indexOf('invalid login credentials') >= 0) {
      return (opts && opts.salahPin)
        ? 'PIN teknisi salah. Minta PIN yang benar dari teknisi itu sendiri, lalu coba lagi.'
        : 'Sesi admin ditolak server.';
    }
    if (rendah.indexOf('rate limit') >= 0 || status === 429) {
      return 'Terlalu banyak percobaan PIN. Tunggu sebentar lalu coba lagi.';
    }
    if (status === 401 || status === 403) {
      return 'Sesi admin tidak valid atau akses ditolak server.';
    }
    return mentah || ('Server menjawab HTTP ' + status + '. Coba lagi sebentar.');
  }
  function request(path, opts) {
    opts = opts || {};
    var sesi = bacaSesi();
    var headers = { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' };
    if ('bearer' in opts) {
      /* Bearer eksplisit (sesi teknisi dukungan): JANGAN jatuh ke
         sesi admin, termasuk saat token kosong. */
      if (opts.bearer) headers.Authorization = 'Bearer ' + opts.bearer;
    } else if (opts.auth !== false && sesi && sesi.access_token) {
      headers.Authorization = 'Bearer ' + sesi.access_token;
    }
    return w.fetch(URL_PUSAT + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
        if (!res.ok) {
          if (res.status === 401 && sesiDiingatAdmin && !sesiMemori) {
            sesiDiingatAdmin = false;
          }
          var err = new Error(pesanError(data, res.status, opts));
          err.status = res.status;
          err.mentah = String((data && (data.msg || data.message || data.error)) || '');
          throw err;
        }
        return data;
      });
    }).catch(function (err) {
      if (err && err.status) throw err;
      throw new Error('Tidak bisa menghubungi server pusat. Cek koneksi internet.');
    });
  }
  function segarkanSesi(paksa) {
    return muatSesi().then(function () { return segarkanSesiInti(paksa); });
  }
  function segarkanSesiInti(paksa) {
    var sesi = bacaSesi();
    if (!sesi) return Promise.resolve(null);
    var sekarang = Math.floor(Date.now() / 1000);
    var masihBerlaku = sesi.expires_at && sesi.expires_at - sekarang >= 300;
    if (!paksa && masihBerlaku) return Promise.resolve(sesi);
    if (!sesi.refresh_token) {
      if (masihBerlaku && !paksa) return Promise.resolve(sesi);
      simpanSesi(null);
      return Promise.resolve(null);
    }
    return request('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', auth: false, body: { refresh_token: sesi.refresh_token }
    }).then(function (data) {
      var baru = normalSesi(data);
      if (!baru) { simpanSesi(null); return null; }
      if (!baru.user && sesi.user) baru.user = sesi.user;
      return simpanSesi(baru);
    }).catch(function (err) {
      /* Sesi hanya dibuang bila server menolak refresh token
         (kedaluwarsa/dicabut). Gangguan jaringan/server sesaat tidak
         boleh memaksa pemilik login ulang: sesi tetap diingat. */
      if (err && (err.status === 400 || err.status === 401 || err.status === 403)) {
        simpanSesi(null);
        return null;
      }
      throw err;
    });
  }
  function profilSaya() {
    var sesi = bacaSesi();
    if (!sesi || !sesi.user) return Promise.resolve(null);
    return request('/rest/v1/profiles?select=id,nama,whatsapp,is_admin&id=eq.' +
      encodeURIComponent(sesi.user.id) + '&limit=1')
      .then(function (rows) { return rows && rows[0] ? rows[0] : null; });
  }
  /* Terbitkan sesi admin dari PIN memori lewat pin-unlock produk.
     Hasil: sesi | null dengan statusSesiAdmin terisi. Tidak ada form. */
  function sesiDariPin() { return sesiDariPinDengan(pinMemori()); }
  function sesiDariPinDengan(pin) {
    if (!pin) {
      statusSesiAdmin = 'perlu-pin';
      return Promise.resolve(null);
    }
    return w.fetch(URL_PUSAT + '/functions/v1/pin-unlock', {
      method: 'POST',
      headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'unlock', pin: pin })
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
        if (res.ok && data) {
          var sesi = normalSesi(data.session || data);
          if (sesi) {
            statusSesiAdmin = 'aktif';
            if (w.Supa && w.Supa.sesiPin && w.Supa.sesiPin.statusDiingat) {
              w.Supa.sesiPin.statusDiingat(true).then(function (d) {
                sesiDiingatAdmin = !!(d && (d.adminRemembered || d.remembered));
              }).catch(function () {});
            }
            return simpanSesi(sesi);
          }
          statusSesiAdmin = 'ditolak';
          return null;
        }
        if (res.status === 404 || res.status === 501 || res.status === 409) {
          statusSesiAdmin = 'belum-aktif';
        } else if (res.status === 401 || res.status === 403 || res.status === 429) {
          statusSesiAdmin = 'ditolak';
          state.error = pesanError(data, res.status);
        } else {
          statusSesiAdmin = 'jaringan';
        }
        return null;
      });
    }).catch(function () {
      statusSesiAdmin = 'jaringan';
      return null;
    });
  }
  function gantiPinServer(pinBaru, pinLama) {
    if (!sesiMemori && !pinLama) return Promise.resolve(false);
    var headers = { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' };
    if (sesiMemori) headers.Authorization = 'Bearer ' + sesiMemori.access_token;
    return w.fetch(URL_PUSAT + '/functions/v1/pin-unlock', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        action: 'ganti-pin', pin: String(pinLama || ''),
        pinBaru: String(pinBaru || '')
      })
    }).then(function (res) {
      if (res.ok && sesiMemori && w.SesiPin) {
        w.SesiPin.simpan(SESSION_KEY, sesiMemori, String(pinBaru || ''));
      }
      if (res.ok && dukunganMemori && w.SesiPin) {
        w.SesiPin.simpan(DUKUNGAN_KEY, dukunganMemori, String(pinBaru || ''));
      }
      if (res.ok) {
        sesiDiingatAdmin = false;
        if (w.Supa && w.Supa.sesiPin && w.Supa.sesiPin.lupakanDiingat) {
          w.Supa.sesiPin.lupakanDiingat('admin');
        }
      }
      return !!res.ok;
    }).catch(function () { return false; });
  }
  /* Profil admin lewat sesi diingat ruang: /auth/v1/user dan query
     profiles disuntikkan Authorization oleh proxy. Hasil profil
     atau null (tidak diingat / 401 -> jatuh ke PIN). */
  function profilDiingat() {
    if (!w.Supa || !w.Supa.sesiPin || !w.Supa.sesiPin.statusDiingat) {
      return Promise.resolve(null);
    }
    return w.Supa.sesiPin.statusDiingat().then(function (d) {
      if (!d || !(d.adminRemembered || d.remembered)) return null;
      sesiDiingatAdmin = true;
      return request('/auth/v1/user', { auth: false }).then(function (user) {
        if (!user || !user.id) { sesiDiingatAdmin = false; return null; }
        return request('/rest/v1/profiles?select=id,nama,whatsapp,is_admin&id=eq.' +
          encodeURIComponent(user.id) + '&limit=1').then(function (rows) {
          var profil = rows && rows[0] ? rows[0] : null;
          if (!profil || !profil.is_admin) {
            sesiDiingatAdmin = false;
            statusSesiAdmin = 'ditolak';
            throw new Error('Sesi server bukan admin pusat. Daftar Pantau Bayar khusus admin pusat.');
          }
          state.admin = profil;
          statusSesiAdmin = 'aktif';
          return profil;
        });
      }).catch(function (err) {
        if (err && (err.status === 401 || err.status === 403)) {
          sesiDiingatAdmin = false;
          return null;
        }
        throw err;
      });
    });
  }
  function pastikanAdmin() {
    function cekProfil() {
      return profilSaya().then(function (profil) {
        if (!profil || !profil.is_admin) {
          simpanSesi(null);
          statusSesiAdmin = 'ditolak';
          throw new Error('Sesi server bukan admin pusat. Daftar Pantau Bayar khusus admin pusat.');
        }
        state.admin = profil;
        statusSesiAdmin = 'aktif';
        return profil;
      });
    }
    function dariDiingatAtauPin() {
      /* Sesi diingat dicek sebelum minta PIN. */
      return profilDiingat().then(function (profil) {
        if (profil) return profil;
        return sesiDariPin().then(function (dariPin) {
          return dariPin ? cekProfil() : null;
        });
      });
    }
    return segarkanSesi().then(function (sesi) {
      if (sesi) {
        return cekProfil().catch(function (err) {
          if (!err || (err.status !== 401 && err.status !== 403)) throw err;
          return segarkanSesi(true).then(function (baru) {
            if (baru) return cekProfil();
            return dariDiingatAtauPin();
          });
        });
      }
      return dariDiingatAtauPin();
    });
  }

  /* ---------- Data teknisi ---------- */
  function isInternal(t) { return !!(t && t.is_internal); }
  function teknisiAsli() { return (state.teknisi || []).filter(function (t) { return !isInternal(t); }); }
  function statusTeknisi(t) {
    var sub = t.subscription || {};
    if (t.verifikasi_status === 'menunggu' || sub.status === 'menunggu_verifikasi') {
      return { kode: 'menunggu', label: 'Menunggu verifikasi OTP', kelas: 'menunggu' };
    }
    if (t.verifikasi_status === 'ditolak') {
      return { kode: 'terkunci', label: 'Ditolak', kelas: 'terkunci' };
    }
    var sisa = hariAntara(state.hariServer || hariIniWib(), tanggalSaja(sub.jatuh_tempo));
    if (sub.status === 'berhenti' ||
        (sub.status === 'trial' && sisa != null && sisa < 0) ||
        (sisa != null && sisa < -7)) {
      return { kode: 'terkunci', label: 'Terkunci', kelas: 'terkunci' };
    }
    if (sub.status === 'trial') return { kode: 'trial', label: 'Trial', kelas: 'trial' };
    if (sub.status === 'masa_tenggang' || (sisa != null && sisa < 0)) {
      return { kode: 'aktif', label: 'Masa tenggang', kelas: 'tenggang' };
    }
    if (sub.status === 'aktif') return { kode: 'aktif', label: 'Aktif', kelas: 'aktif' };
    return { kode: 'terkunci', label: sub.status || 'Belum aktif', kelas: 'terkunci' };
  }
  function sisaTeks(t) {
    var sub = t.subscription || {};
    if (!sub.jatuh_tempo) return '-';
    var sisa = hariAntara(state.hariServer || hariIniWib(), tanggalSaja(sub.jatuh_tempo));
    if (sisa == null) return '-';
    if (sisa > 0) return sisa + ' hari lagi';
    if (sisa === 0) return 'Jatuh tempo hari ini';
    if (sub.status === 'trial') return 'Trial berakhir ' + Math.abs(sisa) + ' hari lalu';
    if (sisa >= -7) return 'Lewat ' + Math.abs(sisa) + ' hari, masa tenggang';
    return 'Lewat ' + Math.abs(sisa) + ' hari';
  }
  function isChatMissingError(err) {
    if (!err) return false;
    var s = err.status;
    var m = (String(err.code || '') + ' ' + String(err.mentah || err.message || '')).toLowerCase();
    return s === 404 || m.indexOf('pgrst205') >= 0 || m.indexOf('does not exist') >= 0 ||
      m.indexOf('could not find the table') >= 0 || m.indexOf('relation') >= 0;
  }
  function kodeReferralLokal(shop) {
    if (!shop) return '-';
    if (shop.id && state.referralCodes && state.referralCodes[shop.id]) {
      return state.referralCodes[shop.id];
    }
    var raw = String(shop.id || shop.nama_aplikasi || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (!raw) return '-';
    return 'RF-' + raw.slice(0, 6).padEnd(6, '0');
  }
  function salinTeks(teks, pesanOk) {
    var s = String(teks || '');
    if (!s) { toast('Tidak ada teks untuk disalin.'); return Promise.resolve(false); }
    var fallback = function () {
      try {
        var ta = w.document.createElement('textarea');
        ta.value = s;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        w.document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = false;
        try { ok = w.document.execCommand('copy'); } catch (e) {}
        ta.remove();
        if (ok) { toast(pesanOk || 'Berhasil disalin.'); return true; }
      } catch (e) {}
      toast('Gagal menyalin otomatis. Gunakan tombol Lihat Isi SQL untuk salin manual.');
      return false;
    };
    if (w.navigator && w.navigator.clipboard && typeof w.navigator.clipboard.writeText === 'function') {
      return w.navigator.clipboard.writeText(s).then(function () {
        toast(pesanOk || 'Berhasil disalin.');
        return true;
      }).catch(fallback);
    }
    return Promise.resolve(fallback());
  }
  function muatSqlGabungan() {
    if (state.sqlText) return Promise.resolve(state.sqlText);
    state.sqlMemuat = true;
    return w.fetch(SQL_MIGRATION_PATH, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('Gagal membaca file SQL migrasi.');
        return res.text();
      })
      .then(function (txt) {
        state.sqlText = txt;
        state.sqlMemuat = false;
        return txt;
      })
      .catch(function (err) {
        state.sqlMemuat = false;
        toast((err && err.message) || 'File SQL migrasi tidak tersedia.');
        return '';
      });
  }
  function validasiPinBaru(pin) {
    var p = String(pin || '').trim();
    if (!/^\d{6}$/.test(p)) return 'PIN teknisi harus tepat 6 digit angka.';
    if (/^(\d)\1{5}$/.test(p)) return 'PIN tidak boleh semua digit sama.';
    if (p === '123456' || p === '654321' || p === '012345') return 'PIN terlalu mudah ditebak.';
    return '';
  }
  function tampilkanModalPin(t, pin, modeLabel) {
    var lama = w.document.getElementById('dpPinModal');
    if (lama) lama.remove();
    var wa = normalWa(t.whatsapp_norm || t.whatsapp) || String(t.whatsapp_norm || t.whatsapp || '').replace(/\D/g, '');
    var msgWa = 'Halo ' + (t.nama_teknisi || 'Kak') + ' (' + (t.nama_aplikasi || 'Konter') + '), PIN akses aplikasi Anda telah direset oleh admin. PIN baru: ' + pin + '. Demi keamanan, segera ganti PIN Anda setelah berhasil masuk.';
    var waUrl = wa ? ('https://wa.me/' + encodeURIComponent(wa) + '?text=' + encodeURIComponent(msgWa)) : '';
    var d = w.document.createElement('div');
    d.id = 'dpPinModal';
    d.className = 'dp-popup-wrap';
    d.innerHTML =
      '<div class="dp-popup" style="border-color:#1fbf6b" role="dialog" aria-modal="true" aria-labelledby="dpPinModalTtl">' +
      '<h3 id="dpPinModalTtl" style="margin:0 0 6px">' + esc(modeLabel || 'PIN Teknisi Berhasil Direset') + '</h3>' +
      '<p style="margin:0 0 8px;font-size:13.5px;color:#b9cdc4">Sampaikan PIN ini hanya ke nomor WA terdaftar milik <b>' + esc(t.nama_aplikasi || t.nama_teknisi || 'teknisi') + '</b>. PIN tidak disimpan oleh sistem.</p>' +
      '<div class="dp-pin-result-box"><div class="dp-pin-result-val">' + esc(pin) + '</div></div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">' +
      '<button type="button" class="btn primary" id="dpPinModalCopy">Salin PIN</button>' +
      (waUrl ? '<a class="btn dp-btn-wa dp-wa" id="dpPinModalWa" target="_blank" rel="noopener noreferrer" href="' + esc(waUrl) + '">Kirim ke WA</a>'
        : '<button type="button" class="btn ghost" disabled>WA tidak ada</button>') +
      '</div>' +
      '<button type="button" class="btn ghost block" id="dpPinModalClose">Tutup</button>' +
      '</div>';
    w.document.body.appendChild(d);
    var btnCopy = d.querySelector('#dpPinModalCopy');
    if (btnCopy) btnCopy.addEventListener('click', function () {
      salinTeks(pin, 'PIN baru disalin.');
    });
    var btnClose = d.querySelector('#dpPinModalClose');
    if (btnClose) btnClose.addEventListener('click', function () { d.remove(); });
    d.addEventListener('click', function (ev) { if (ev.target === d) d.remove(); });
  }
  function infoReferral(shopId) {
    var code = kodeReferralLokal(state.teknisi.filter(function (x) { return x.id === shopId; })[0] || { id: shopId });
    var refs = state.referrals || [];
    var referrerRow = refs.filter(function (r) { return r.referred_shop_id === shopId; })[0] || null;
    var referrerShop = referrerRow
      ? (state.teknisi.filter(function (x) { return x.id === referrerRow.referrer_shop_id; })[0] || null)
      : null;
    var invited = refs.filter(function (r) { return r.referrer_shop_id === shopId; }).map(function (r) {
      var target = state.teknisi.filter(function (x) { return x.id === r.referred_shop_id; })[0] || null;
      return Object.assign({}, r, { target: target });
    });
    var rewardedCount = invited.filter(function (r) { return !!r.rewarded_at; }).length;
    var pendingCount = invited.length - rewardedCount;
    return {
      code: code,
      referrerRow: referrerRow,
      referrerShop: referrerShop,
      invited: invited,
      rewardedCount: rewardedCount,
      pendingCount: pendingCount,
      bonusDaysTotal: invited.reduce(function (sum, r) {
        return sum + (r.rewarded_at ? (Number(r.bonus_days) || 30) : 0);
      }, 0)
    };
  }
  function hitungIssueMaintenance() {
    var total = 0;
    teknisiAsli().forEach(function (t) {
      var st = statusTeknisi(t).kode;
      var note = state.maintNotes[t.id];
      var iss = note ? note.issue_status : 'normal';
      if (st === 'terkunci' || iss === 'kendala' || iss === 'pantau') total += 1;
    });
    return total;
  }
  function renderSqlActivationBox(judul, keterangan) {
    var previewHtml = state.sqlPreview
      ? '<pre class="dp-sql-preview" id="dpSqlPreview">' +
        esc(state.sqlText || (state.sqlMemuat ? 'Memuat isi SQL...' : 'Klik tombol Salin SQL Gabungan untuk memuat.')) +
        '</pre>'
      : '';
    return '<div class="dp-sql-box">' +
      '<h3>' + esc(judul) + '</h3>' +
      '<p class="hint" style="margin:0">' + esc(keterangan) + '</p>' +
      '<ol class="dp-sql-steps">' +
      '<li>Ketuk <b>Salin SQL Gabungan</b> di bawah (berisi Chat + Referral + Maintenance sekaligus).</li>' +
      '<li>Buka <b>SQL Editor Supabase Pusat</b>, tempel seluruh kode SQL, lalu klik <b>Run</b>.</li>' +
      '<li>Kembali ke sini dan ketuk <b>Periksa Ulang Koneksi</b>.</li>' +
      '</ol>' +
      '<div class="dp-sql-actions">' +
      '<button type="button" class="btn primary" data-dp-copy-sql>Salin SQL Gabungan</button>' +
      '<a class="btn dp-btn-sky dp-wa" target="_blank" rel="noopener noreferrer" href="' + esc(SQL_EDITOR_URL) + '">Buka SQL Editor</a>' +
      '</div>' +
      '<div class="dp-sql-actions">' +
      '<button type="button" class="btn ghost" data-dp-toggle-sql>' + (state.sqlPreview ? 'Sembunyikan Isi SQL' : 'Lihat Isi SQL') + '</button>' +
      '<button type="button" class="btn dp-btn-org" data-dp-sql-recheck>Periksa Ulang Koneksi</button>' +
      '</div>' +
      previewHtml +
      '</div>';
  }
  function buatUuid() {
    if (w.crypto && typeof w.crypto.randomUUID === 'function') {
      return w.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      var v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }
  function totalUnreadChat() {
    var total = 0;
    Object.keys(state.chatUnread || {}).forEach(function (k) {
      total += Number(state.chatUnread[k] || 0);
    });
    return total;
  }
  function totalPendingKlaim() {
    var total = 0;
    teknisiAsli().forEach(function (t) {
      if (t.klaimPending) total += 1;
    });
    return total;
  }
  function updateMenuBadge() {
    var el = $('#dpMenuBadge');
    if (!el) return;
    var n = totalPendingKlaim() + totalUnreadChat();
    if (n > 0) {
      el.textContent = n > 99 ? '99+' : String(n);
      el.classList.remove('hidden');
      el.setAttribute('aria-label', n + ' klaim atau pesan belum ditangani');
    } else {
      el.textContent = '0';
      el.classList.add('hidden');
    }
  }
  function prosesRingkasanChat(rows) {
    var unread = {};
    var last = {};
    var byShop = Object.assign({}, state.chatByShop);
    (rows || []).forEach(function (m) {
      if (!m || !m.shop_id) return;
      if (!last[m.shop_id] || String(m.created_at) > String(last[m.shop_id].created_at)) {
        last[m.shop_id] = m;
      }
      if (m.sender_role === 'teknisi' && !m.read_at) {
        unread[m.shop_id] = (unread[m.shop_id] || 0) + 1;
      }
    });
    state.chatUnread = unread;
    state.chatLast = last;
    state.chatByShop = byShop;
    updateMenuBadge();
  }
  function muatRingkasanChat() {
    if (!state.admin) return Promise.resolve();
    return request('/rest/v1/' + CHAT_TABLE +
      '?select=id,shop_id,sender_role,sender_name,category,body,card_payload,attachment_path,created_at,read_at' +
      '&order=created_at.desc&limit=400')
      .then(function (rows) {
        state.chatTersedia = true;
        state.chatError = '';
        prosesRingkasanChat(Array.isArray(rows) ? rows : []);
        sambungRealtimeChat();
      })
      .catch(function (err) {
        if (isChatMissingError(err)) {
          state.chatTersedia = false;
          state.chatError = '';
        } else {
          state.chatError = (err && err.message) || 'Gagal memuat pesan chat.';
        }
      });
  }
  function muatThreadChat(shopId) {
    if (!shopId || !state.admin) return Promise.resolve();
    state.chatMemuat = true;
    render();
    return request('/rest/v1/' + CHAT_TABLE +
      '?select=id,shop_id,sender_role,sender_name,category,body,card_payload,attachment_path,created_at,read_at' +
      '&shop_id=eq.' + encodeURIComponent(shopId) + '&order=created_at.asc&limit=250')
      .then(function (rows) {
        state.chatTersedia = true;
        state.chatError = '';
        var list = Array.isArray(rows) ? rows : [];
        state.chatByShop[shopId] = list;
        if (list.length) {
          state.chatLast[shopId] = list[list.length - 1];
        }
        return tandaiChatDibaca(shopId).then(function () {
          return muatSignedUrlsFor(list);
        });
      })
      .catch(function (err) {
        if (isChatMissingError(err)) {
          state.chatTersedia = false;
        } else {
          state.chatError = (err && err.message) || 'Gagal membuka percakapan.';
        }
      })
      .then(function () {
        state.chatMemuat = false;
        render();
        gulirChatKeBawah();
      });
  }
  function tandaiChatDibaca(shopId) {
    if (!shopId || state.chatTersedia === false) return Promise.resolve();
    var hasUnread = (state.chatUnread[shopId] || 0) > 0 ||
      (state.chatByShop[shopId] || []).some(function (m) {
        return m.sender_role === 'teknisi' && !m.read_at;
      });
    if (!hasUnread) return Promise.resolve();
    state.chatUnread[shopId] = 0;
    updateMenuBadge();
    var nowIso = new Date().toISOString();
    (state.chatByShop[shopId] || []).forEach(function (m) {
      if (m.sender_role === 'teknisi' && !m.read_at) m.read_at = nowIso;
    });
    return rpc('pantau_mark_chat_read', { p_shop: shopId }).catch(function () {});
  }
  function muatSignedUrlsFor(messages) {
    var sesi = bacaSesi();
    var needed = [];
    var nowSec = Math.floor(Date.now() / 1000);
    (messages || []).forEach(function (m) {
      if (!m || !m.attachment_path) return;
      var cached = signedUrlCache[m.attachment_path];
      if (!cached || cached.exp <= nowSec + 60) {
        if (needed.indexOf(m.attachment_path) < 0) needed.push(m.attachment_path);
      }
    });
    if (!needed.length) return Promise.resolve();
    var tasks = needed.map(function (objPath) {
      var encoded = objPath.split('/').map(encodeURIComponent).join('/');
      var headers = { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' };
      if (sesi && sesi.access_token) headers.Authorization = 'Bearer ' + sesi.access_token;
      return w.fetch(URL_PUSAT + '/storage/v1/object/sign/' + CHAT_BUCKET + '/' + encoded, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ expiresIn: 3600 })
      }).then(function (res) {
        if (!res.ok) return null;
        return res.json();
      }).then(function (d) {
        if (d && d.signedURL) {
          var full = d.signedURL.indexOf('http') === 0
            ? d.signedURL
            : (URL_PUSAT + '/storage/v1' + (d.signedURL.indexOf('/') === 0 ? '' : '/') + d.signedURL);
          signedUrlCache[objPath] = { url: full, exp: Math.floor(Date.now() / 1000) + 3500 };
        }
      }).catch(function () {});
    });
    return Promise.all(tasks);
  }
  function kompresGambar(file) {
    var allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (!file || allowed.indexOf(file.type) < 0) {
      return Promise.reject(new Error('Format gambar harus JPG, PNG, atau WEBP.'));
    }
    if (file.size > 10 * 1024 * 1024) {
      return Promise.reject(new Error('Ukuran gambar terlalu besar (maks 10 MB sebelum kompresi).'));
    }
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('Gagal membaca file gambar.')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('File bukan gambar valid.')); };
        img.onload = function () {
          var maxDim = 1280;
          var tw = img.width || 800;
          var th = img.height || 800;
          if (tw > maxDim || th > maxDim) {
            if (tw >= th) { th = Math.round(th * (maxDim / tw)); tw = maxDim; }
            else { tw = Math.round(tw * (maxDim / th)); th = maxDim; }
          }
          var canvas = w.document.createElement('canvas');
          canvas.width = tw;
          canvas.height = th;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, tw, th);
          var outMime = 'image/jpeg';
          canvas.toBlob(function (blob) {
            if (!blob) { reject(new Error('Gagal mengompres gambar.')); return; }
            var dataUrl = canvas.toDataURL(outMime, 0.82);
            resolve({
              blob: blob,
              dataUrl: dataUrl,
              mime: outMime,
              name: (file.name || 'bukti.jpg').replace(/\.[^.]+$/, '') + '.jpg'
            });
          }, outMime, 0.82);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  function unggahGambarChat(shopId, imgInfo) {
    var sesi = bacaSesi();
    var path = shopId + '/' + Date.now() + '-' + buatUuid().slice(0, 8) + '.jpg';
    var headers = {
      apikey: PUBLISHABLE_KEY,
      'Content-Type': imgInfo.mime || 'image/jpeg',
      'x-upsert': 'false'
    };
    if (sesi && sesi.access_token) headers.Authorization = 'Bearer ' + sesi.access_token;
    var encoded = path.split('/').map(encodeURIComponent).join('/');
    return w.fetch(URL_PUSAT + '/storage/v1/object/' + CHAT_BUCKET + '/' + encoded, {
      method: 'POST',
      headers: headers,
      body: imgInfo.blob
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (tx) {
          throw new Error('Upload gambar gagal (HTTP ' + res.status + '). ' + (tx ? tx.slice(0, 80) : ''));
        });
      }
      signedUrlCache[path] = {
        url: imgInfo.dataUrl,
        exp: Math.floor(Date.now() / 1000) + 1800
      };
      return path;
    });
  }
  function upsertsPesanLokal(msg) {
    if (!msg || !msg.shop_id) return;
    if (!state.chatByShop[msg.shop_id]) state.chatByShop[msg.shop_id] = [];
    var arr = state.chatByShop[msg.shop_id];
    var idx = -1;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].id === msg.id) { idx = i; break; }
    }
    if (idx >= 0) {
      arr[idx] = Object.assign({}, arr[idx], msg);
    } else {
      arr.push(msg);
      arr.sort(function (a, b) {
        return String(a.created_at || '').localeCompare(String(b.created_at || ''));
      });
    }
    if (!state.chatLast[msg.shop_id] || String(msg.created_at) >= String(state.chatLast[msg.shop_id].created_at)) {
      state.chatLast[msg.shop_id] = arr[arr.length - 1];
    }
  }
  function putusRealtimeChat() {
    if (rtReconnectTimer) { clearTimeout(rtReconnectTimer); rtReconnectTimer = null; }
    if (rtHeartbeat) { clearInterval(rtHeartbeat); rtHeartbeat = null; }
    if (rtSocket) {
      try { rtSocket.onclose = null; rtSocket.close(); } catch (e) {}
      rtSocket = null;
    }
    rtToken = '';
  }
  function sambungRealtimeChat() {
    if (typeof w.WebSocket !== 'function' || state.chatTersedia !== true) return;
    var sesi = bacaSesi();
    var token = sesi && sesi.access_token;
    if (!token) return;
    if (rtSocket && (rtSocket.readyState === 0 || rtSocket.readyState === 1) && rtToken === token) return;
    putusRealtimeChat();
    rtToken = token;
    var wsUrl = URL_PUSAT.replace(/^http/, 'ws') +
      '/realtime/v1/websocket?apikey=' + encodeURIComponent(PUBLISHABLE_KEY) + '&vsn=1.0.0';
    var topic = 'realtime:public:' + CHAT_TABLE;
    try {
      var ws = new w.WebSocket(wsUrl);
      rtSocket = ws;
      ws.onopen = function () {
        rtRetryMs = 2000;
        var joinRef = String(rtRef++);
        ws.send(JSON.stringify({
          topic: topic,
          event: 'phx_join',
          payload: {
            config: {
              broadcast: { ack: false, self: false },
              presence: { key: '' },
              postgres_changes: [
                { event: 'INSERT', schema: 'public', table: CHAT_TABLE },
                { event: 'UPDATE', schema: 'public', table: CHAT_TABLE }
              ]
            },
            access_token: token
          },
          ref: joinRef
        }));
        rtHeartbeat = setInterval(function () {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({
              topic: 'phoenix',
              event: 'heartbeat',
              payload: {},
              ref: String(rtRef++)
            }));
          }
        }, 25000);
      };
      ws.onmessage = function (ev) {
        var msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (!msg || msg.event !== 'postgres_changes' || !msg.payload) return;
        var data = msg.payload.data;
        if (!data || !data.record) return;
        var rec = data.record;
        var isNew = data.type === 'INSERT';
        upsertsPesanLokal(rec);
        if (rec.attachment_path) {
          muatSignedUrlsFor([rec]).then(function () {
            if (state.tab === 'pesan' && state.chatShopId === rec.shop_id) render();
          });
        }
        if (isNew && rec.sender_role === 'teknisi' && !rec.read_at) {
          if (state.tab === 'pesan' && state.chatShopId === rec.shop_id && w.document.visibilityState === 'visible') {
            tandaiChatDibaca(rec.shop_id);
          } else {
            state.chatUnread[rec.shop_id] = (state.chatUnread[rec.shop_id] || 0) + 1;
          }
        }
        updateMenuBadge();
        if (state.admin && (state.tab === 'pesan' || state.tab === 'ringkasan')) {
          render();
          if (state.tab === 'pesan' && state.chatShopId === rec.shop_id) gulirChatKeBawah();
        }
      };
      ws.onclose = function () {
        if (rtHeartbeat) { clearInterval(rtHeartbeat); rtHeartbeat = null; }
        rtSocket = null;
        if (state.admin && state.chatTersedia === true) {
          rtReconnectTimer = setTimeout(function () {
            rtRetryMs = Math.min(rtRetryMs * 1.6, 30000);
            sambungRealtimeChat();
          }, rtRetryMs);
        }
      };
      ws.onerror = function () {};
    } catch (e) {}
  }
  function kirimPesanChat(retryMsg) {
    var shopId = state.chatShopId;
    if (!shopId || !state.admin) return;
    if (state.chatTersedia === false) {
      toast('Tabel chat belum diaktifkan di Supabase pusat. Jalankan docs/daftar-pantau-chat.sql dulu.');
      return;
    }
    var body = retryMsg ? String(retryMsg.body || '') : String(state.chatDraftText || '').trim();
    var cat = retryMsg ? (retryMsg.category || 'umum') : (state.chatDraftCat || 'umum');
    var card = retryMsg ? (retryMsg.card_payload || null) : (state.chatDraftCard || null);
    var imgDraft = retryMsg ? (retryMsg._imgDraft || null) : state.chatDraftImg;
    var existingAtt = retryMsg ? (retryMsg.attachment_path || null) : null;

    if (!body && !card && !imgDraft && !existingAtt) return;
    if (state.chatMengirim) return;

    var msgId = retryMsg ? retryMsg.id : buatUuid();
    var optimistic = {
      id: msgId,
      shop_id: shopId,
      sender_role: 'admin',
      sender_id: (bacaSesi() && bacaSesi().user && bacaSesi().user.id) || (state.admin && state.admin.id) || '',
      sender_name: (state.admin && state.admin.nama) || 'Admin Pusat',
      category: cat,
      body: body,
      card_payload: card,
      attachment_path: existingAtt || null,
      created_at: (retryMsg && retryMsg.created_at) || new Date().toISOString(),
      read_at: null,
      _status: 'sending',
      _previewUrl: imgDraft ? imgDraft.dataUrl : (retryMsg && retryMsg._previewUrl) || null,
      _imgDraft: imgDraft || null
    };

    if (!retryMsg) {
      state.chatDraftText = '';
      state.chatDraftCat = 'umum';
      state.chatDraftCard = null;
      state.chatDraftImg = null;
    }
    state.chatMengirim = true;
    upsertsPesanLokal(optimistic);
    render();
    gulirChatKeBawah();

    var uploadJob = (imgDraft && !existingAtt)
      ? unggahGambarChat(shopId, imgDraft)
      : Promise.resolve(existingAtt);

    uploadJob.then(function (attPath) {
      var payload = {
        id: msgId,
        shop_id: shopId,
        sender_role: 'admin',
        sender_name: optimistic.sender_name,
        category: cat,
        body: body,
        card_payload: card,
        attachment_path: attPath || null
      };
      return request('/rest/v1/' + CHAT_TABLE, {
        method: 'POST',
        body: payload
      }).then(function () {
        upsertsPesanLokal(Object.assign({}, optimistic, {
          attachment_path: attPath || null,
          _status: 'sent',
          _imgDraft: null
        }));
      });
    }).catch(function (err) {
      if (isChatMissingError(err)) {
        state.chatTersedia = false;
      }
      upsertsPesanLokal(Object.assign({}, optimistic, {
        _status: 'failed',
        _error: (err && err.message) || 'Gagal mengirim pesan.'
      }));
      toast((err && err.message) || 'Gagal mengirim pesan.');
    }).then(function () {
      state.chatMengirim = false;
      render();
      gulirChatKeBawah();
    });
  }
  function gulirChatKeBawah() {
    setTimeout(function () {
      var el = $('#dpChatScroll');
      if (el) el.scrollTop = el.scrollHeight;
    }, 30);
  }
  function muatData() {
    if (state.memuat) return Promise.resolve();
    state.memuat = true;
    render();
    return pastikanAdmin().then(function (admin) {
      if (!admin) { state.teknisi = []; updateMenuBadge(); return null; }
      return Promise.all([
        request('/rest/v1/shops?select=id,owner_id,nama_aplikasi,nama_teknisi,alamat_kota,whatsapp,whatsapp_norm,verifikasi_status,verifikasi_jalur,is_internal,urutan_pelanggan,hapus_diminta_pada,created_at&order=created_at.asc'),
        request('/rest/v1/subscriptions?select=shop_id,status,mulai_pada,jatuh_tempo,harga_bulanan,updated_at'),
        request('/rest/v1/payment_claims?select=id,shop_id,jumlah,status,created_at,confirmed_at&order=created_at.desc'),
        request('/rest/v1/subscription_payments?select=id,shop_id,jumlah,dibayar_pada,catatan&order=dibayar_pada.desc'),
        request('/rest/v1/rpc/server_today', { method: 'POST', body: {} }).catch(function () { return null; }),
        request('/rest/v1/dukungan_audit?select=id,shop_id,kejadian,created_at&order=created_at.desc&limit=100')
          .catch(function () { return []; }),
        request('/rest/v1/shop_referral_codes?select=shop_id,code')
          .then(function (rows) { return { ok: true, rows: rows || [] }; })
          .catch(function (err) { return { ok: false, missing: isChatMissingError(err), rows: [] }; }),
        request('/rest/v1/referrals?select=id,referred_shop_id,referrer_shop_id,source,bonus_days,first_payment_id,rewarded_at,created_at&order=created_at.desc')
          .then(function (rows) { return { ok: true, rows: rows || [] }; })
          .catch(function (err) { return { ok: false, missing: isChatMissingError(err), rows: [] }; }),
        request('/rest/v1/shop_maintenance_notes?select=shop_id,issue_status,admin_note,updated_at')
          .then(function (rows) { return { ok: true, rows: rows || [] }; })
          .catch(function (err) { return { ok: false, missing: isChatMissingError(err), rows: [] }; }),
        request('/rest/v1/account_maintenance_logs?select=id,shop_id,action,summary,created_at&order=created_at.desc&limit=200')
          .then(function (rows) { return { ok: true, rows: rows || [] }; })
          .catch(function (err) { return { ok: false, missing: isChatMissingError(err), rows: [] }; })
      ]).then(function (r) {
        var shops = r[0] || [];
        var subs = {};
        (r[1] || []).forEach(function (s) { subs[s.shop_id] = s; });
        var klaimPerToko = {};
        (r[2] || []).forEach(function (k) {
          if (!klaimPerToko[k.shop_id]) klaimPerToko[k.shop_id] = [];
          klaimPerToko[k.shop_id].push(k);
        });
        var bayarPerToko = {};
        (r[3] || []).forEach(function (p) {
          if (!bayarPerToko[p.shop_id]) bayarPerToko[p.shop_id] = [];
          bayarPerToko[p.shop_id].push(p);
        });
        var refCodesRes = r[6] || { ok: false, rows: [] };
        var refRowsRes = r[7] || { ok: false, rows: [] };
        var maintNotesRes = r[8] || { ok: false, rows: [] };
        var maintLogsRes = r[9] || { ok: false, rows: [] };

        var refCodes = {};
        refCodesRes.rows.forEach(function (rc) { if (rc && rc.shop_id) refCodes[rc.shop_id] = rc.code; });
        state.referralCodes = refCodes;
        state.referrals = refRowsRes.rows || [];
        state.referralTersedia = refRowsRes.ok ? true : (refRowsRes.missing ? false : state.referralTersedia);

        var maintNotes = {};
        maintNotesRes.rows.forEach(function (mn) { if (mn && mn.shop_id) maintNotes[mn.shop_id] = mn; });
        state.maintNotes = maintNotes;
        state.maintLogs = maintLogsRes.rows || [];
        state.maintTersedia = maintNotesRes.ok ? true : (maintNotesRes.missing ? false : state.maintTersedia);

        state.hariServer = tanggalSaja(r[4]) || hariIniWib();
        /* Akun internal/uji (mis. Burgundi Cell) TETAP tampil berlabel
           INTERNAL agar pemilik bisa menguji, tetapi dikeluarkan dari
           hitungan konter asli, KPI, omzet, klaim, dan tempo di bawah.
           Promo aman di server: urutan_pelanggan internal tetap null. */
        state.teknisi = shops.map(function (shop) {
          var klaim = klaimPerToko[shop.id] || [];
          var pending = klaim.filter(function (k) { return k.status === 'pending'; })[0] || null;
          var terakhirKlaim = klaim[0] || null;
          var riwayatBayar = bayarPerToko[shop.id] || [];
          var pembayaran = riwayatBayar[0] || null;
          if (!pembayaran && terakhirKlaim && terakhirKlaim.status === 'confirmed') {
            pembayaran = {
              jumlah: terakhirKlaim.jumlah,
              dibayar_pada: terakhirKlaim.confirmed_at || terakhirKlaim.created_at
            };
          }
          return Object.assign({}, shop, {
            subscription: subs[shop.id] || null,
            klaimPending: pending,
            klaimList: klaim,
            pembayaranList: riwayatBayar,
            pembayaranTerakhir: pembayaran,
            auditDukungan: (r[5] || []).filter(function (a) {
              return a.shop_id === shop.id;
            }).slice(0, 10)
          });
        }).sort(function (a, b) {
          if (isInternal(a) !== isInternal(b)) return isInternal(a) ? 1 : -1;
          var urut = { menunggu: 0, terkunci: 1, trial: 2, aktif: 3 };
          var sa = statusTeknisi(a).kode;
          var sb = statusTeknisi(b).kode;
          if ((a.klaimPending ? 0 : 1) !== (b.klaimPending ? 0 : 1)) {
            return (a.klaimPending ? 0 : 1) - (b.klaimPending ? 0 : 1);
          }
          if (urut[sa] !== urut[sb]) return urut[sa] - urut[sb];
          return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        });
        updateMenuBadge();
        return muatRingkasanChat();
      });
    }).catch(function (e) {
      state.admin = null;
      state.teknisi = [];
      state.error = (e && e.message) || 'Gagal memuat Daftar Pantau Bayar.';
      updateMenuBadge();
    }).then(function () {
      state.memuat = false;
      render();
    });
  }

  /* ---------- Aksi admin ---------- */
  function rpc(nama, body) {
    return request('/rest/v1/rpc/' + nama, { method: 'POST', body: body || {} });
  }
  function catatPemasukanSewa(hasil) {
    if (!hasil) return { skipped: true, reason: 'kosong' };
    var nominal = Number(hasil.jumlah) || 0;
    var penanda = String((hasil.catatan || '') + ' ' + (hasil.jenis || '') + ' ' + (hasil.tipe || '')).toLowerCase();
    // Pengaman keuangan: bulan gratis referral / nominal <= 0 TIDAK masuk Cashflow & Dana Bank 5%+5%.
    if (nominal <= 0 || hasil.is_bonus === true ||
        penanda.indexOf('bonus') >= 0 || penanda.indexOf('referral') >= 0 || penanda.indexOf('gratis') >= 0) {
      return { skipped: true, reason: 'bonus_gratis' };
    }
    if (!w.Store || !w.Store.Tx || typeof w.Store.Tx.create !== 'function') return null;
    if (w.Store.Groups && w.Store.Groups.addGroup &&
        !(w.Store.Groups.of && w.Store.Groups.of('in', 'Jasa Sewa Aplikasi'))) {
      w.Store.Groups.addGroup('in', 'Jasa Sewa Aplikasi');
    }
    return w.Store.Tx.create({
      type: 'in',
      group: 'Jasa Sewa Aplikasi',
      amount: nominal,
      date: hariIniWib(),
      note: 'Sewa aplikasi ' + (hasil.nama_toko || 'teknisi') + ' · klaim ' + hasil.claim_id
    }, 'sewa-aplikasi-' + hasil.claim_id);
  }
  function pinSementara() {
    var pin = '';
    var buf = new Uint32Array(6);
    if (w.crypto && w.crypto.getRandomValues) w.crypto.getRandomValues(buf);
    else for (var i = 0; i < 6; i++) buf[i] = Math.floor(Math.random() * 1000000);
    for (var j = 0; j < 6; j++) pin += String(buf[j] % 10);
    if (/^(\d)\1+$/.test(pin) || pin === '123456') pin = pin.slice(0, 5) + '7';
    return pin;
  }
  function passwordDariPin(wa, pin) {
    var bahan = 'mascim-pusat-v1:' + wa + ':' + pin;
    if (!(w.crypto && w.crypto.subtle && w.TextEncoder)) {
      return Promise.reject(new Error('Perangkat tidak mendukung reset PIN aman.'));
    }
    return w.crypto.subtle.digest('SHA-256', new w.TextEncoder().encode(bahan))
      .then(function (buf) {
        var hex = Array.prototype.map.call(new Uint8Array(buf), function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('');
        return 'Mc!' + hex.slice(0, 40);
      });
  }
  function jalankanAksi(btn, janji, pesanSukses) {
    var teksLama = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Memproses...'; }
    return janji.then(function (hasil) {
      toast(typeof pesanSukses === 'function' ? pesanSukses(hasil) : pesanSukses);
      state.detailId = null;
      return muatData();
    }).catch(function (e) {
      if (btn) { btn.disabled = false; btn.textContent = teksLama; }
      toast((e && e.message) || 'Aksi gagal. Coba lagi.');
    });
  }

  /* ---------- Mode Dukungan: Akses Akun Teknisi ----------
     Login teknisi persis jalur aplikasi pusat: WA ternormalisasi ->
     email internal, password turunan SHA-256 WA+PIN (passwordDariPin
     di atas, rumus sama dengan pusat-gate.js). PIN hanya hidup di
     variabel lokal selama percobaan: tidak ditampilkan, tidak
     disimpan, tidak di-log. Sesi hasil login disimpan di namespace
     sendiri terenkripsi kunci turunan PIN pemilik; sesi admin dan
     data pemilik tidak disentuh. Mode ini BACA-SAJA: tidak ada jalur
     tulis ke data teknisi dari sini. */
  function normalWa(raw) {
    var d = String(raw || '').replace(/\D/g, '');
    if (d.indexOf('62') === 0) d = d;
    else if (d.indexOf('0') === 0) d = '62' + d.slice(1);
    else if (d.indexOf('8') === 0) d = '62' + d;
    return /^628\d{7,12}$/.test(d) ? d : null;
  }
  function bacaGagalDukungan(shopId) {
    try {
      return (JSON.parse(w.localStorage.getItem(DUKUNGAN_GAGAL_KEY) || '{}'))[shopId] || null;
    } catch (e) { return null; }
  }
  function catatGagalDukungan(shopId, kunciMenit) {
    try {
      var semua = JSON.parse(w.localStorage.getItem(DUKUNGAN_GAGAL_KEY) || '{}');
      var r = semua[shopId] || { n: 0, sampai: 0 };
      r.n += 1;
      if (kunciMenit) r.sampai = Date.now() + kunciMenit * 60000;
      else if (r.n >= 5) r.sampai = Date.now() + (r.n >= 10 ? 15 : 5) * 60000;
      semua[shopId] = r;
      w.localStorage.setItem(DUKUNGAN_GAGAL_KEY, JSON.stringify(semua));
      return r;
    } catch (e) { return null; }
  }
  function bersihGagalDukungan(shopId) {
    try {
      var semua = JSON.parse(w.localStorage.getItem(DUKUNGAN_GAGAL_KEY) || '{}');
      delete semua[shopId];
      w.localStorage.setItem(DUKUNGAN_GAGAL_KEY, JSON.stringify(semua));
    } catch (e) {}
  }
  function popupDukungan(judul, pesan) {
    var lama = w.document.getElementById('dpPopup');
    if (lama) lama.remove();
    var d = w.document.createElement('div');
    d.id = 'dpPopup';
    d.className = 'dp-popup-wrap';
    d.setAttribute('role', 'alertdialog');
    d.setAttribute('aria-modal', 'true');
    d.innerHTML = '<div class="dp-popup">' +
      '<div class="dp-popup-ico" aria-hidden="true">⚠️</div>' +
      '<h3>' + esc(judul) + '</h3>' +
      '<p>' + esc(pesan) + '</p>' +
      '<button type="button" class="btn primary block" id="dpPopupTutup">Mengerti</button>' +
      '</div>';
    w.document.body.appendChild(d);
    var tutup = d.querySelector('#dpPopupTutup');
    tutup.addEventListener('click', function () { d.remove(); });
    tutup.focus();
  }
  function simpanDukungan() {
    if (!dukunganMemori) {
      if (w.SesiPin) w.SesiPin.hapus(DUKUNGAN_KEY);
      return;
    }
    var pin = pinMemori();
    if (pin && w.SesiPin) w.SesiPin.simpan(DUKUNGAN_KEY, dukunganMemori, pin);
    else if (w.SesiPin) w.SesiPin.hapus(DUKUNGAN_KEY);
  }
  function muatDukungan() {
    if (dukunganMemori) return Promise.resolve(dukunganMemori);
    var pin = pinMemori();
    if (pin && w.SesiPin && w.SesiPin.ada(DUKUNGAN_KEY)) {
      return w.SesiPin.baca(DUKUNGAN_KEY, pin).then(function (d) {
        if (d && d.sesi && d.sesi.access_token && d.shopId) dukunganMemori = d;
        pasangBannerDukungan();
        return dukunganMemori;
      }).catch(function () { return null; });
    }
    return Promise.resolve(null);
  }
  function pasangBannerDukungan() {
    var banner = w.document.getElementById('dpDukunganBanner');
    if (!dukunganMemori) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = w.document.createElement('div');
      banner.id = 'dpDukunganBanner';
      banner.className = 'dp-dukungan-banner';
      w.document.body.appendChild(banner);
    }
    banner.innerHTML = '<span>🛟 Mode Dukungan: <b>' +
      esc(dukunganMemori.namaKonter || 'Konter Teknisi') + '</b> (baca-saja)</span>' +
      '<button type="button" id="dpBannerKeluar">Keluar Mode Dukungan</button>';
    banner.querySelector('#dpBannerKeluar')
      .addEventListener('click', function () { keluarDukungan(); });
  }
  function catatAuditDukungan(shopId, kejadian) {
    /* Dicatat dengan sesi ADMIN (bukan sesi teknisi). Gagal catat
       tidak menggagalkan bantuan, tapi dilaporkan ke pemilik. */
    return rpc('admin_catat_dukungan', { p_shop: shopId, p_kejadian: kejadian })
      .then(function () { return true; })
      .catch(function () { return false; });
  }
  function segarkanDukungan() {
    if (!dukunganMemori || !dukunganMemori.sesi) return Promise.resolve(null);
    var sesi = dukunganMemori.sesi;
    var sekarang = Math.floor(Date.now() / 1000);
    if (sesi.expires_at && sesi.expires_at - sekarang >= 300) {
      return Promise.resolve(sesi);
    }
    if (!sesi.refresh_token) return Promise.resolve(sesi);
    return request('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', auth: false, body: { refresh_token: sesi.refresh_token }
    }).then(function (data) {
      var baru = normalSesi(data);
      if (baru) {
        if (!baru.user && sesi.user) baru.user = sesi.user;
        dukunganMemori.sesi = baru;
        simpanDukungan();
        return baru;
      }
      return sesi;
    }).catch(function () { return sesi; });
  }
  function requestTeknisi(path) {
    return segarkanDukungan().then(function (sesi) {
      return request(path, { bearer: sesi && sesi.access_token });
    });
  }
  function masukDukungan(t, pinTeknisi) {
    var wa = normalWa(t.whatsapp);
    if (!wa) {
      popupDukungan('Gagal Masuk Mode Dukungan',
        'Nomor WA teknisi ini tidak valid di data Daftar Pantau.');
      return Promise.resolve(false);
    }
    if (!/^\d{4,8}$/.test(String(pinTeknisi || ''))) {
      popupDukungan('Gagal Masuk Mode Dukungan',
        'PIN teknisi harus 4-8 digit angka, sesuai PIN yang diberikan teknisi itu sendiri.');
      return Promise.resolve(false);
    }
    var gagal = bacaGagalDukungan(t.id);
    if (gagal && gagal.sampai > Date.now()) {
      var menit = Math.ceil((gagal.sampai - Date.now()) / 60000);
      popupDukungan('Terlalu Banyak Percobaan',
        'Akses dukungan ke konter ini dikunci sementara. Tunggu ' + menit +
        ' menit lalu coba lagi. Minta teknisi memastikan PIN-nya.');
      return Promise.resolve(false);
    }
    return passwordDariPin(wa, String(pinTeknisi)).then(function (password) {
      /* Header Authorization sesi admin ikut dikirim (diabaikan
         Supabase Auth) supaya proxy same-origin Ruang Muse bisa
         memverifikasi pemilik sebelum meneruskan login teknisi —
         tanpa itu jalur ini bisa dipakai anon untuk menebak PIN. */
      return request('/auth/v1/token?grant_type=password', {
        method: 'POST', auth: false, salahPin: true,
        bearer: sesiMemori && sesiMemori.access_token,
        body: { email: wa + '@teknisi.mascim.id', password: password }
      });
    }).then(function (data) {
      var sesi = normalSesi(data);
      if (!sesi || !sesi.user) throw new Error('Server tidak menerbitkan sesi teknisi.');
      /* Pastikan sesi ini benar milik toko yang dipilih. */
      return request('/rest/v1/shop_members?select=peran,shops(id,nama_aplikasi,nama_teknisi,alamat_kota,whatsapp,whatsapp_norm,verifikasi_status,verifikasi_jalur,is_internal,urutan_pelanggan,hapus_diminta_pada,created_at)' +
        '&user_id=eq.' + encodeURIComponent(sesi.user.id) + '&limit=1',
        { bearer: sesi.access_token })
        .then(function (rows) {
          var shop = rows && rows[0] ? rows[0].shops : null;
          if (!shop || shop.id !== t.id) {
            return request('/auth/v1/logout', { method: 'POST', bearer: sesi.access_token })
              .catch(function () {})
              .then(function () {
                throw new Error('Akun yang masuk bukan toko teknisi yang dipilih. Mode dukungan dibatalkan.');
              });
          }
          dukunganMemori = {
            sesi: sesi,
            shopId: shop.id,
            namaKonter: shop.nama_aplikasi || t.nama_aplikasi || 'Konter Teknisi',
            namaTeknisi: shop.nama_teknisi || t.nama_teknisi || '',
            whatsapp: shop.whatsapp || t.whatsapp || '',
            masukPada: new Date().toISOString()
          };
          simpanDukungan();
          bersihGagalDukungan(t.id);
          state.aksesId = null;
          state.dukunganData = null;
          state.dukunganError = '';
          pasangBannerDukungan();
          return catatAuditDukungan(t.id, 'masuk').then(function (tercatat) {
            if (!tercatat) {
              toast('Mode dukungan aktif, tapi audit masuk gagal dicatat server.');
            }
            return muatDataDukungan().then(function () {
              render();
              w.scrollTo(0, 0);
              return true;
            });
          });
        });
    }).catch(function (e) {
      var status = e && e.status;
      if (status === 429) {
        catatGagalDukungan(t.id, 5);
        popupDukungan('Terlalu Banyak Percobaan',
          'Server membatasi percobaan masuk. Tunggu 5 menit lalu coba lagi.');
      } else if (status === 400 || status === 401 || status === 403) {
        var r = catatGagalDukungan(t.id);
        var sisa = r && r.n < 5 ? ' Sisa percobaan sebelum dikunci: ' + (5 - r.n) + 'x.' : '';
        var kunci = r && r.sampai > Date.now()
          ? ' Akses dikunci sementara ' +
            Math.ceil((r.sampai - Date.now()) / 60000) + ' menit.' : '';
        popupDukungan('Gagal Masuk Mode Dukungan',
          ((e && e.message) || 'PIN teknisi salah.') + sisa + kunci);
      } else {
        popupDukungan('Gagal Masuk Mode Dukungan',
          (e && e.message) || 'Tidak bisa menghubungi server pusat. Cek koneksi internet.');
      }
      return false;
    });
  }
  function muatDataDukungan() {
    if (!dukunganMemori) return Promise.resolve();
    state.dukunganMemuat = true;
    render();
    var shopId = encodeURIComponent(dukunganMemori.shopId);
    return Promise.all([
      requestTeknisi('/rest/v1/subscriptions?select=status,mulai_pada,jatuh_tempo,harga_bulanan&shop_id=eq.' + shopId + '&limit=1')
        .catch(function () { return null; }),
      requestTeknisi('/rest/v1/tenant_vault?select=kunci,updated_at,isi&shop_id=eq.' + shopId + '&order=kunci.asc')
        .catch(function () { return null; }),
      requestTeknisi('/rest/v1/tenant_notas?select=id,service_status,created_at&shop_id=eq.' + shopId + '&order=created_at.desc&limit=501')
        .catch(function () { return null; }),
      requestTeknisi('/rest/v1/payment_claims?select=id,jumlah,status,created_at&shop_id=eq.' + shopId + '&order=created_at.desc&limit=5')
        .catch(function () { return null; })
    ]).then(function (r) {
      if (r[0] === null && r[1] === null && r[2] === null) {
        state.dukunganError = 'Data teknisi tidak terbaca dari server. ' +
          'Sesi dukungan mungkin kedaluwarsa — keluar lalu masuk lagi dengan PIN dari teknisi.';
      } else {
        state.dukunganError = '';
      }
      state.dukunganData = {
        subscription: r[0] && r[0][0] ? r[0][0] : null,
        vault: r[1] || [],
        notas: r[2] || [],
        klaim: r[3] || []
      };
    }).then(function () {
      state.dukunganMemuat = false;
      render();
    });
  }
  function keluarDukungan() {
    if (!dukunganMemori) return Promise.resolve();
    var shopId = dukunganMemori.shopId;
    var token = dukunganMemori.sesi && dukunganMemori.sesi.access_token;
    return catatAuditDukungan(shopId, 'keluar').then(function () {
      return request('/auth/v1/logout', { method: 'POST', bearer: token })
        .catch(function () {});
    }).then(function () {
      dukunganMemori = null;
      simpanDukungan();
      pasangBannerDukungan();
      state.dukunganData = null;
      state.dukunganError = '';
      state.aksesId = null;
      state.detailId = shopId;
      toast('Keluar Mode Dukungan. Sarankan teknisi mengganti PIN-nya sekarang.');
      return muatData();
    });
  }
  function labelKunciVault(kunci) {
    if (kunci === 'cashflow_data') return 'Data Cashflow & Servis';
    if (kunci === 'workflow_data') return 'Data Workflow';
    if (kunci === 'calc_templates') return 'Template Kalkulator';
    if (kunci === 'ronce_data') return 'Data Ronce';
    if (String(kunci).indexOf('app:') === 0) {
      return 'Cadangan ' + formatTanggal(String(kunci).slice(4));
    }
    return kunci;
  }
  function ringkasIsiVault(isi) {
    var label = {
      txs: 'transaksi', accounts: 'akun', notes: 'catatan',
      categories: 'kategori', noteCategories: 'kategori catatan',
      services: 'servis', jobs: 'servis', items: 'item', data: 'data'
    };
    var bagian = [];
    function hitung(obj, awalan) {
      if (!obj || typeof obj !== 'object') return;
      Object.keys(obj).forEach(function (k) {
        var v = obj[k];
        if (Array.isArray(v)) {
          bagian.push((awalan || '') + (label[k] || k) + ': ' + v.length);
        } else if (v && typeof v === 'object' && !awalan) {
          hitung(v, (label[k] || k) + ' ');
        }
      });
    }
    hitung(isi, '');
    return bagian.slice(0, 8).join(' · ') || 'tersimpan di server';
  }
  function formatWaktuWib(v) {
    if (!v) return '-';
    try {
      return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      }).format(new Date(v)) + ' WIB';
    } catch (e) { return formatTanggal(v); }
  }

  /* ---------- Tampilan Daftar Pantau Bayar (Gaya Mas Cim) ---------- */
  function inisialNama(t) {
    var src = String((t && (t.nama_aplikasi || t.nama_teknisi)) || 'K').trim();
    var parts = src.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return src.slice(0, 2).toUpperCase();
  }
  function kelasAvatar(t) {
    var k = statusTeknisi(t).kode;
    if (k === 'trial') return 'av-sky';
    if (k === 'menunggu') return 'av-org';
    if (k === 'terkunci') return 'av-red';
    return '';
  }
  function formatJamPendek(iso) {
    if (!iso) return '';
    try {
      return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit'
      }).format(new Date(iso));
    } catch (e) { return ''; }
  }
  function labelHariChat(iso) {
    var tgl = tanggalSaja(iso);
    var kini = state.hariServer || hariIniWib();
    var diff = hariAntara(tgl, kini);
    if (diff === 0) return 'Hari ini';
    if (diff === 1) return 'Kemarin';
    return formatTanggal(tgl);
  }
  function linkPengingatWa(t) {
    var wa = normalWa(t.whatsapp_norm || t.whatsapp) || String(t.whatsapp_norm || t.whatsapp || '').replace(/\D/g, '');
    if (!wa) return '';
    var sub = t.subscription || {};
    var nama = t.nama_teknisi || 'Kak';
    var konter = t.nama_aplikasi || 'konter Anda';
    var nominal = rp(sub.harga_bulanan || 49000);
    var tempo = sub.jatuh_tempo ? formatTanggal(sub.jatuh_tempo) : '-';
    var sisa = sisaTeks(t);
    var msg;
    if (t.klaimPending) {
      msg = 'Halo ' + nama + ' (' + konter + '), kami sudah menerima laporan pembayaran ' +
        rp(t.klaimPending.jumlah) + '. Sedang kami cek dan konfirmasi ya.';
    } else {
      msg = 'Halo ' + nama + ' (' + konter + '), sekadar mengingatkan langganan aplikasi servis Anda (' +
        nominal + '/bulan) — ' + sisa + ' (jatuh tempo ' + tempo +
        '). Jika sudah transfer silakan konfirmasi atau kirim bukti di chat ya. Terima kasih.';
    }
    return 'https://wa.me/' + encodeURIComponent(wa) + '?text=' + encodeURIComponent(msg);
  }
  function formatBulanLabel(ym) {
    if (!/^\d{4}-\d{2}$/.test(String(ym || ''))) return String(ym || '-');
    var p = String(ym).split('-');
    var nama = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    return nama[Number(p[1]) - 1] + ' ' + p[0];
  }
  function daftarBulanOmzet() {
    var hariIni = state.hariServer || hariIniWib();
    var set = {};
    var yr = Number(hariIni.slice(0, 4));
    var mo = Number(hariIni.slice(5, 7));
    for (var i = 0; i < 12; i++) {
      var d = new Date(Date.UTC(yr, mo - 1 - i, 1));
      var ym = d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2);
      set[ym] = true;
    }
    teknisiAsli().forEach(function (t) {
      (t.pembayaranList || []).forEach(function (p) {
        var b = tanggalSaja(p.dibayar_pada).slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(b)) set[b] = true;
      });
      if (t.pembayaranTerakhir) {
        var b2 = tanggalSaja(t.pembayaranTerakhir.dibayar_pada).slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(b2)) set[b2] = true;
      }
    });
    return Object.keys(set).sort(function (a, b) { return b.localeCompare(a); });
  }
  function hitungOmzetDanTempo(bulanOverride) {
    var hariIni = state.hariServer || hariIniWib();
    var bulanIni = hariIni.slice(0, 7);
    var bulanAktif = bulanOverride || state.omzetBulan || bulanIni;
    var omzetBulan = 0;
    var countBulan = 0;
    var omzetTotal = 0;
    var klaimPendingRp = 0;
    var overdue = [];
    var soon = [];

    teknisiAsli().forEach(function (t) {
      var bayarList = t.pembayaranList || [];
      if (bayarList.length) {
        bayarList.forEach(function (p) {
          var amt = Number(p.jumlah) || 0;
          omzetTotal += amt;
          if (tanggalSaja(p.dibayar_pada).slice(0, 7) === bulanAktif) {
            omzetBulan += amt;
            countBulan += 1;
          }
        });
      } else if (t.pembayaranTerakhir) {
        var amtFallback = Number(t.pembayaranTerakhir.jumlah) || 0;
        omzetTotal += amtFallback;
        if (tanggalSaja(t.pembayaranTerakhir.dibayar_pada).slice(0, 7) === bulanAktif) {
          omzetBulan += amtFallback;
          countBulan += 1;
        }
      }
      if (t.klaimPending) {
        klaimPendingRp += Number(t.klaimPending.jumlah) || 0;
      }
      var sub = t.subscription || {};
      if (sub.jatuh_tempo) {
        var sisa = hariAntara(hariIni, tanggalSaja(sub.jatuh_tempo));
        if (sisa != null && sisa < 0) overdue.push({ t: t, sisa: sisa });
        else if (sisa != null && sisa <= 7) soon.push({ t: t, sisa: sisa });
      }
    });
    overdue.sort(function (a, b) { return a.sisa - b.sisa; });
    soon.sort(function (a, b) { return a.sisa - b.sisa; });

    var refs = state.referrals || [];
    var referralCairTotal = refs.filter(function (r) { return !!r.rewarded_at; }).length;
    var referralCairBulan = refs.filter(function (r) {
      return r.rewarded_at && tanggalSaja(r.rewarded_at).slice(0, 7) === bulanAktif;
    }).length;
    var referralPending = refs.length - referralCairTotal;

    return {
      bulanIni: bulanIni,
      bulanAktif: bulanAktif,
      bulanOptions: daftarBulanOmzet(),
      omzetBulan: omzetBulan,
      countBulan: countBulan,
      omzetTotal: omzetTotal,
      klaimPendingRp: klaimPendingRp,
      overdue: overdue,
      soon: soon,
      referralCairTotal: referralCairTotal,
      referralCairBulan: referralCairBulan,
      referralPending: referralPending
    };
  }
  function ringkasan() {
    var n = { total: 0, internal: 0, menunggu: 0, trial: 0, aktif: 0, terkunci: 0, pending: 0 };
    state.teknisi.forEach(function (t) {
      if (isInternal(t)) { n.internal++; return; }
      n.total++;
      var kode = statusTeknisi(t).kode;
      if (n[kode] != null) n[kode]++;
      if (t.klaimPending) n.pending++;
    });
    return n;
  }
  function tersaring() {
    var q = state.cari.trim().toLowerCase();
    return state.teknisi.filter(function (t) {
      if (isInternal(t) && state.filter !== 'semua') return false;
      if (state.filter === 'pending' && !t.klaimPending) return false;
      if (state.filter !== 'semua' && state.filter !== 'pending' &&
          statusTeknisi(t).kode !== state.filter) return false;
      if (!q) return true;
      return [t.nama_teknisi, t.nama_aplikasi, t.whatsapp, t.alamat_kota, isInternal(t) ? 'internal uji' : '']
        .join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function badgeStatus(t) {
    var s = statusTeknisi(t);
    var internal = isInternal(t)
      ? '<span class="dp-status-txt" style="background:#3b2f00;color:#ffd54a;border:1px solid #ffd54a">INTERNAL</span> '
      : '';
    return internal + '<span class="dp-status-txt dp-' + s.kelas + '">' + esc(s.label) + '</span>';
  }
  function navTabsHtml(ot) {
    var unread = totalUnreadChat();
    var tempoCount = ot.overdue.length + ot.soon.length;
    var maintCount = hitungIssueMaintenance();
    return '<div class="dp-tabs" role="tablist" aria-label="Menu Daftar Pantau Bayar">' +
      '<button type="button" class="dp-tab-btn' + (state.tab === 'ringkasan' ? ' active' : '') +
      '" data-dp-tab="ringkasan">Ringkasan</button>' +
      '<button type="button" class="dp-tab-btn' + (state.tab === 'pesan' ? ' active' : '') +
      '" data-dp-tab="pesan">Pesan' +
      (unread > 0 ? '<span class="dp-tab-count">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
      '</button>' +
      '<button type="button" class="dp-tab-btn' + (state.tab === 'tempo' ? ' active' : '') +
      '" data-dp-tab="tempo">Tempo' +
      (tempoCount > 0 ? '<span class="dp-tab-count is-warn">' + tempoCount + '</span>' : '') +
      '</button>' +
      '<button type="button" class="dp-tab-btn' + (state.tab === 'maintenance' ? ' active' : '') +
      '" data-dp-tab="maintenance"><span class="dp-tab-lbl-full">Maintenance</span><span class="dp-tab-lbl-short">Maint.</span>' +
      (maintCount > 0 ? '<span class="dp-tab-count is-warn">' + maintCount + '</span>' : '') +
      '</button>' +
      '</div>';
  }
  function kartuTeknisi(t) {
    var sub = t.subscription || {};
    var unread = Number(state.chatUnread[t.id] || 0);
    var waUrl = linkPengingatWa(t);
    var ref = infoReferral(t.id);
    var cls = 'dp-card' + (t.klaimPending ? ' has-pending' : '') + (unread > 0 ? ' has-unread' : '');
    return '<div class="' + cls + '">' +
      '<button type="button" class="dp-card-main" data-dp-detail="' + esc(t.id) + '">' +
      '<span class="dp-card-top">' +
      '<span class="dp-nama-wrap">' +
      '<span class="dp-avatar ' + kelasAvatar(t) + '">' + esc(inisialNama(t)) + '</span>' +
      '<span class="dp-nama-col">' +
      '<span class="dp-nama">' + esc(t.nama_teknisi || '-') + '</span>' +
      '<span class="dp-konter">' + esc(t.nama_aplikasi || 'Konter') + '</span>' +
      '</span></span>' +
      badgeStatus(t) + '</span>' +
      '<span class="dp-meta dp-tabular">' + esc(sisaTeks(t)) +
      (sub.jatuh_tempo ? ' · Tempo ' + esc(formatTanggal(sub.jatuh_tempo)) : '') +
      ' · ' + esc(rp(sub.harga_bulanan || 49000)) + '/bln</span>' +
      '<span class="dp-meta dp-tabular">WA ' + esc(t.whatsapp_norm || t.whatsapp || '-') +
      ' · Ref ' + esc(ref.code) +
      (ref.rewardedCount > 0 ? ' (+' + ref.bonusDaysTotal + ' hr)' : (ref.invited.length ? ' (' + ref.invited.length + ' diajak)' : '')) +
      '</span>' +
      (isInternal(t)
        ? '<span class="dp-meta">Akun uji internal — tidak memakan promo &amp; tidak masuk omzet</span>'
        : (t.klaimPending
          ? '<span class="dp-alert dp-tabular">Klaim bayar pending ' + esc(rp(t.klaimPending.jumlah)) + '</span>' : '')) +
      (t.hapus_diminta_pada
        ? '<span class="dp-alert dp-alert-danger">Mengajukan hapus akun</span>' : '') +
      '</button>' +
      '<div class="dp-card-actions">' +
      '<button type="button" class="dp-card-btn is-chat" data-dp-open-chat="' + esc(t.id) + '">💬 Chat' +
      (unread > 0 ? '<span class="dp-mini-unread">' + unread + '</span>' : '') + '</button>' +
      (waUrl
        ? '<a class="dp-card-btn is-wa" target="_blank" rel="noopener noreferrer" href="' + esc(waUrl) + '">WA Ingatkan</a>'
        : '<span class="dp-card-btn" style="opacity:.45">WA -</span>') +
      '<button type="button" class="dp-card-btn" data-dp-detail="' + esc(t.id) + '">Detail ›</button>' +
      '</div></div>';
  }
  function detailTeknisi(t) {
    var sub = t.subscription || {};
    var bayar = t.pembayaranTerakhir;
    var status = statusTeknisi(t);
    var waUrl = linkPengingatWa(t);
    var unread = Number(state.chatUnread[t.id] || 0);
    var aksi = '';
    if (status.kode === 'menunggu') {
      aksi += '<label class="dp-label" for="dpOtpKode">Kode OTP dari WA teknisi</label>' +
        '<input id="dpOtpKode" class="dp-input dp-tabular" type="text" inputmode="numeric" maxlength="6" ' +
        'autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" ' +
        'placeholder="6 digit" style="text-align:center;letter-spacing:4px;font-size:18px">' +
        '<button type="button" class="btn primary block" data-dp-verifikasi-otp="' + esc(t.id) +
        '">Verifikasi Kode OTP</button>' +
        '<button type="button" class="btn ghost block" data-dp-verifikasi="' + esc(t.id) +
        '">Verifikasi Manual (cadangan)</button>' +
        '<button type="button" class="btn ghost block dp-danger-btn" data-dp-tolak="' + esc(t.id) +
        '">Tolak &amp; Hapus Pendaftaran</button>';
    }
    if (t.klaimPending && !isInternal(t)) {
      aksi += '<button type="button" class="btn primary block" data-dp-konfirmasi="' +
        esc(t.klaimPending.id) + '">Konfirmasi Bayar ' + esc(rp(t.klaimPending.jumlah)) +
        ' &amp; Tambah 30 Hari</button>';
    }
    if (t.whatsapp_norm || t.whatsapp) {
      aksi += '<button type="button" class="btn dp-btn-org block" data-dp-akses="' + esc(t.id) +
        '">🛟 Akses Akun Teknisi (Mode Dukungan)</button>';
    }
    if (status.kode !== 'menunggu') {
      aksi += '<button type="button" class="btn ghost block" data-dp-reset-pin="' + esc(t.id) +
        '" data-wa="' + esc(t.whatsapp_norm || t.whatsapp || '') + '">Reset PIN (verifikasi WA manual)</button>' +
        '<button type="button" class="btn ghost block dp-danger-btn" data-dp-hapus="' + esc(t.id) +
        '">Hapus Akun &amp; Data Teknisi</button>';
    }

    var historyRows = [];
    (t.klaimList || []).forEach(function (k) {
      var stCls = k.status === 'confirmed' ? 'is-ok' : (k.status === 'pending' ? 'is-pend' : 'is-rej');
      var stLbl = k.status === 'confirmed' ? 'Terkonfirmasi' : (k.status === 'pending' ? 'Menunggu cek' : String(k.status || 'Lainnya'));
      historyRows.push({
        tgl: k.confirmed_at || k.created_at,
        judul: 'Klaim Pembayaran · ' + stLbl,
        sub: formatWaktuWib(k.created_at),
        amt: rp(k.jumlah),
        cls: stCls
      });
    });
    (t.pembayaranList || []).forEach(function (p) {
      historyRows.push({
        tgl: p.dibayar_pada,
        judul: 'Pembayaran Sewa Tercatat',
        sub: p.catatan ? String(p.catatan) : formatTanggal(p.dibayar_pada),
        amt: rp(p.jumlah),
        cls: 'is-ok'
      });
    });
    historyRows.sort(function (a, b) {
      return String(b.tgl || '').localeCompare(String(a.tgl || ''));
    });

    var riwayatHtml = historyRows.length
      ? '<div class="dp-history-list">' + historyRows.slice(0, 15).map(function (r) {
          return '<div class="dp-history-row"><div><b>' + esc(r.judul) + '</b><span>' +
            esc(r.sub) + '</span></div><div class="dp-history-amt ' + r.cls + '">' + esc(r.amt) + '</div></div>';
        }).join('') + '</div>'
      : '<p class="hint" style="margin:0">Belum ada riwayat pembayaran atau klaim untuk konter ini.</p>';

    var auditHtml = (t.auditDukungan && t.auditDukungan.length)
      ? '<div class="dp-history-list">' + t.auditDukungan.map(function (a) {
          var isMasuk = a.kejadian === 'masuk';
          return '<div class="dp-history-row"><div><b>' + (isMasuk ? 'Masuk Mode Dukungan' : 'Keluar Mode Dukungan') +
            '</b><span>' + esc(formatWaktuWib(a.created_at)) + '</span></div>' +
            '<div class="dp-history-amt ' + (isMasuk ? 'is-pend' : 'is-ok') + '">' +
            (isMasuk ? 'Masuk' : 'Selesai') + '</div></div>';
        }).join('') + '</div>'
      : '<p class="hint" style="margin:0">Belum ada riwayat audit Mode Dukungan.</p>';

    var ref = infoReferral(t.id);
    var shareMsg = 'Halo, pakai aplikasi servis seperti ' + (t.nama_aplikasi || 'konter kami') +
      ' yuk! Gunakan kode referral ' + ref.code + ' saat mendaftar.';
    var refWaUrl = 'https://wa.me/?text=' + encodeURIComponent(shareMsg);
    var refBoxHtml = '<div class="dp-ref-box">' +
      '<div class="dp-ref-head">' +
      '<div><div style="font-size:11.5px;color:var(--dp-txt2)">Kode Referral (1 topup = +30 hr gratis · Rp0 Cashflow)</div>' +
      '<div class="dp-ref-code">' + esc(ref.code) + '</div></div>' +
      '<div class="dp-ref-btns">' +
      '<button type="button" data-dp-copy-ref="' + esc(ref.code) + '">Salin Kode</button>' +
      '<a class="is-wa" target="_blank" rel="noopener noreferrer" href="' + esc(refWaUrl) + '">Bagikan WA</a>' +
      '</div></div>' +
      '<div class="dp-ref-meta">' +
      'Pengajak: <b>' + esc(ref.referrerShop ? (ref.referrerShop.nama_aplikasi || ref.referrerShop.nama_teknisi) : 'Tidak ada') + '</b>' +
      (ref.referrerRow ? (ref.referrerRow.rewarded_at ? ' · Bonus +30 hr sudah cair' : ' · Menunggu topup pertama') : '') +
      '<br>Berhasil mengajak: <b>' + ref.invited.length + ' konter</b> · Bonus cair: <b>' + ref.rewardedCount + '× (+' + ref.bonusDaysTotal + ' hr)</b> · Tidak masuk Dana Bank 5%+5%' +
      '</div></div>';

    return '<div class="card dp-detail">' +
      '<button type="button" class="dp-back" data-dp-kembali>‹ Kembali ke daftar</button>' +
      '<div class="dp-card-top">' +
      '<span class="dp-nama-wrap">' +
      '<span class="dp-avatar ' + kelasAvatar(t) + '">' + esc(inisialNama(t)) + '</span>' +
      '<span class="dp-nama-col">' +
      '<h3>' + esc(t.nama_teknisi || '-') + '</h3>' +
      '<span class="dp-konter">' + esc(t.nama_aplikasi || 'Konter') + '</span>' +
      '</span></span>' +
      badgeStatus(t) + '</div>' +
      '<div class="dp-detail-actions" style="margin-top:14px">' +
      '<button type="button" class="btn primary" data-dp-open-chat="' + esc(t.id) + '">💬 Buka Chat' +
      (unread > 0 ? ' (' + unread + ')' : '') + '</button>' +
      (waUrl
        ? '<a class="btn dp-btn-wa dp-wa" target="_blank" rel="noopener noreferrer" href="' +
          esc(waUrl) + '">WA Pengingat 1-Klik</a>'
        : '<button type="button" class="btn ghost" disabled>WA tidak ada</button>') +
      '</div>' +
      refBoxHtml +
      '<dl class="dp-dl">' +
      '<div><dt>Nomor WA</dt><dd class="dp-tabular">' + esc(t.whatsapp_norm || t.whatsapp || '-') + '</dd></div>' +
      '<div><dt>Verifikasi</dt><dd>' + esc(t.verifikasi_status === 'terverifikasi'
        ? 'Terverifikasi' + (t.verifikasi_jalur ? ' via ' + t.verifikasi_jalur : '')
        : 'Menunggu OTP (trial jalan)') + '</dd></div>' +
      '<div><dt>Kota</dt><dd>' + esc(t.alamat_kota || '-') + '</dd></div>' +
      '<div><dt>Urutan promo</dt><dd>' + (isInternal(t) ? 'INTERNAL — tidak memakan promo' : (t.urutan_pelanggan ? 'Pelanggan ke-' + esc(t.urutan_pelanggan) : 'Belum terverifikasi')) + '</dd></div>' +
      '<div><dt>Harga bulanan</dt><dd class="dp-tabular">' + esc(rp(sub.harga_bulanan || 49000)) + '</dd></div>' +
      '<div><dt>Mulai</dt><dd>' + esc(formatTanggal(sub.mulai_pada)) + '</dd></div>' +
      '<div><dt>Jatuh tempo</dt><dd>' + esc(formatTanggal(sub.jatuh_tempo)) + ' · ' + esc(sisaTeks(t)) + '</dd></div>' +
      '<div><dt>Bayar terakhir</dt><dd class="dp-tabular">' + (bayar
        ? esc(rp(bayar.jumlah)) + ' · ' + esc(formatTanggal(bayar.dibayar_pada))
        : 'Belum ada') + '</dd></div>' +
      '<div><dt>Klaim pending</dt><dd class="dp-tabular">' + (t.klaimPending
        ? esc(rp(t.klaimPending.jumlah)) + ' · ' + esc(formatTanggal(t.klaimPending.created_at))
        : 'Tidak ada') + '</dd></div>' +
      '<div><dt>Terdaftar sejak</dt><dd>' + esc(formatTanggal(t.created_at)) + '</dd></div>' +
      '</dl>' +
      (t.hapus_diminta_pada
        ? '<p class="dp-alert dp-alert-danger" style="margin-bottom:10px">Teknisi mengajukan hapus akun pada ' +
          esc(formatTanggal(t.hapus_diminta_pada)) + '.</p>' : '') +
      '<div class="dp-action-stack">' +
      '<button type="button" class="btn dp-btn-sky block" data-dp-open-maint="' + esc(t.id) + '">Kelola Akun, Referral &amp; Reset PIN di Maintenance</button>' +
      aksi + '</div>' +
      '<h4 class="dp-section-ttl">Riwayat Pembayaran &amp; Klaim</h4>' +
      riwayatHtml +
      '<h4 class="dp-section-ttl">Audit Mode Dukungan</h4>' +
      auditHtml +
      '<p class="hint" style="margin-top:14px">Aksi admin dijalankan server dengan sesi admin pusat. Konfirmasi bayar otomatis mencatat pemasukan Jasa Sewa Aplikasi di Cashflow Alima dan memproses bonus referral +30 hari bila memenuhi syarat.</p>' +
      '</div>';
  }
  function renderTabTempo(ot) {
    var html = '';
    if (!ot.overdue.length && !ot.soon.length) {
      return '<div class="card"><p class="hint" style="margin:0">Semua konter aman. Tidak ada yang lewat atau jatuh tempo dalam 7 hari ke depan.</p></div>';
    }
    var buatKartu = function (item, isOver) {
      var t = item.t;
      var sub = t.subscription || {};
      var waUrl = linkPengingatWa(t);
      var lblHari = isOver
        ? 'Lewat ' + Math.abs(item.sisa) + ' hr'
        : (item.sisa === 0 ? 'Hari ini' : item.sisa + ' hr lagi');
      return '<div class="dp-due-card ' + (isOver ? 'is-overdue' : 'is-soon') + '">' +
        '<div class="dp-due-top">' +
        '<div class="dp-nama-wrap">' +
        '<span class="dp-avatar ' + kelasAvatar(t) + '">' + esc(inisialNama(t)) + '</span>' +
        '<div class="dp-nama-col">' +
        '<span class="dp-nama">' + esc(t.nama_aplikasi || 'Konter') + '</span>' +
        '<span class="dp-meta">' + esc(t.nama_teknisi || '-') + ' · ' + esc(rp(sub.harga_bulanan || 49000)) + ' · ' + esc(formatTanggal(sub.jatuh_tempo)) + '</span>' +
        '</div></div>' +
        '<span class="dp-due-days ' + (isOver ? 'is-overdue' : 'is-soon') + '">' + esc(lblHari) + '</span>' +
        '</div>' +
        (t.klaimPending
          ? '<span class="dp-alert dp-tabular">Sudah kirim klaim ' + esc(rp(t.klaimPending.jumlah)) + ' (perlu konfirmasi)</span>' : '') +
        '<div class="dp-due-actions">' +
        (waUrl
          ? '<a class="btn dp-btn-wa dp-wa" target="_blank" rel="noopener noreferrer" href="' + esc(waUrl) + '">WA Pengingat</a>'
          : '<button type="button" class="btn ghost" disabled>WA -</button>') +
        '<button type="button" class="btn dp-btn-sky" data-dp-open-chat="' + esc(t.id) + '">💬 Chat</button>' +
        '</div></div>';
    };
    if (ot.overdue.length) {
      html += '<h4 class="dp-due-group-ttl">Lewat Jatuh Tempo / Terkunci (' + ot.overdue.length + ')</h4>';
      html += ot.overdue.map(function (i) { return buatKartu(i, true); }).join('');
    }
    if (ot.soon.length) {
      html += '<h4 class="dp-due-group-ttl">Jatuh Tempo 7 Hari ke Depan (' + ot.soon.length + ')</h4>';
      html += ot.soon.map(function (i) { return buatKartu(i, false); }).join('');
    }
    return html;
  }
  function previewPesanTerakhir(msg) {
    if (!msg) return 'Belum ada percakapan';
    var prefix = msg.sender_role === 'admin' ? 'Anda: ' : '';
    if (msg.body) return prefix + String(msg.body).replace(/\s+/g, ' ');
    if (msg.attachment_path) return prefix + '📷 Bukti gambar';
    if (msg.card_payload) return prefix + '🧾 Kartu tagihan';
    return prefix + 'Pesan';
  }
  function renderCardBubble(card, shopId) {
    if (!card || typeof card !== 'object') return '';
    return '<div class="dp-chat-card">' +
      '<div class="dp-chat-card-kicker">' + esc(card.kicker || 'Info Langganan') + '</div>' +
      '<div class="dp-chat-card-title">' + esc(card.title || 'Tagihan Sewa Aplikasi') + '</div>' +
      (card.sub ? '<div class="dp-chat-card-sub">' + esc(card.sub) + '</div>' : '') +
      (card.amount != null ? '<div class="dp-chat-card-amt">' + esc(rp(card.amount)) + '</div>' : '') +
      '<button type="button" class="dp-chat-card-btn" data-dp-detail="' + esc(shopId) + '">Lihat / Konfirmasi</button>' +
      '</div>';
  }
  function renderChatComposerHtml(disableSend, placeholder) {
    return '<div class="dp-chat-composer">' +
      '<input type="file" id="dpChatFile" accept="image/jpeg,image/png,image/webp" class="hidden">' +
      '<button type="button" class="dp-comp-ico" data-dp-attach-card title="Lampirkan kartu tagihan/klaim" aria-label="Lampirkan kartu tagihan"' + (disableSend ? ' disabled' : '') + '>🧾</button>' +
      '<button type="button" class="dp-comp-ico" data-dp-attach-img title="Lampirkan gambar bukti transfer" aria-label="Lampirkan gambar"' + (disableSend ? ' disabled' : '') + '>📎</button>' +
      '<textarea id="dpChatInput" class="dp-comp-input" rows="1" placeholder="' + esc(placeholder || 'Ketik pesan...') + '">' + esc(state.chatDraftText) + '</textarea>' +
      '<button type="button" class="dp-comp-send" id="dpChatSend"' + ((disableSend || state.chatMengirim) ? ' disabled' : '') + ' aria-label="Kirim pesan">➤</button>' +
      '</div>';
  }
  function renderTabChat() {
    if (state.chatTersedia === false) {
      return renderSqlActivationBox(
        'Aktifkan Chat, Referral & Maintenance di Supabase Pusat',
        'Tabel chat belum ditemukan di proyek Supabase pusat. Jalankan 1 skrip SQL gabungan di bawah ini agar chat dua arah, centang dibaca (✓✓), lampiran gambar, bonus referral +30 hari, dan catatan maintenance langsung aktif.'
      ) +
      '<div class="dp-chat-dock">' +
      '<div class="dp-chat-dock-note"><span>Kolom pesan siap dipakai · aktifkan SQL di atas untuk mulai mengirim.</span></div>' +
      renderChatComposerHtml(true, 'Ketik pesan (aktif setelah SQL dijalankan)...') +
      '</div>';
    }
    var q = state.chatCari.trim().toLowerCase();
    var daftar = state.teknisi.slice().sort(function (a, b) {
      var ua = Number(state.chatUnread[a.id] || 0);
      var ub = Number(state.chatUnread[b.id] || 0);
      if ((ua > 0) !== (ub > 0)) return ua > 0 ? -1 : 1;
      var la = state.chatLast[a.id] ? String(state.chatLast[a.id].created_at || '') : '';
      var lb = state.chatLast[b.id] ? String(state.chatLast[b.id].created_at || '') : '';
      if (la !== lb) return lb.localeCompare(la);
      return String(a.nama_aplikasi || '').localeCompare(String(b.nama_aplikasi || ''));
    }).filter(function (t) {
      if (!q) return true;
      return [t.nama_teknisi, t.nama_aplikasi, t.whatsapp_norm || t.whatsapp].join(' ').toLowerCase().indexOf(q) >= 0;
    });

    var activeT = state.teknisi.filter(function (t) { return t.id === state.chatShopId; })[0] || null;
    var listHtml = daftar.length
      ? daftar.map(function (t) {
          var last = state.chatLast[t.id];
          var unread = Number(state.chatUnread[t.id] || 0);
          return '<button type="button" class="dp-thread-item' + (state.chatShopId === t.id ? ' active' : '') +
            '" data-dp-pick-thread="' + esc(t.id) + '">' +
            '<span class="dp-avatar ' + kelasAvatar(t) + '">' + esc(inisialNama(t)) + '</span>' +
            '<span class="dp-thread-body">' +
            '<span class="dp-thread-top">' +
            '<span class="dp-thread-name">' + esc(t.nama_aplikasi || t.nama_teknisi || 'Konter') + '</span>' +
            '<span class="dp-thread-time">' + esc(last ? formatJamPendek(last.created_at) : '') + '</span>' +
            '</span>' +
            '<span class="dp-thread-bottom">' +
            '<span class="dp-thread-preview">' + esc(previewPesanTerakhir(last)) + '</span>' +
            (unread > 0 ? '<span class="dp-thread-unread">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
            '</span></span></button>';
        }).join('')
      : '<p class="hint" style="padding:14px">Belum ada konter yang cocok dengan pencarian.</p>';

    var mainHtml = '';
    if (!activeT) {
      mainHtml = '<div class="dp-chat-scroll" style="align-items:center;justify-content:center;text-align:center">' +
        '<p class="hint" style="max-width:260px">Pilih salah satu konter teknisi untuk mulai chat maintenance, komplain, atau konfirmasi pembayaran.</p></div>';
    } else {
      var msgs = state.chatByShop[activeT.id] || [];
      var lastDate = '';
      var bodyMsgs = '';
      if (state.chatMemuat && !msgs.length) {
        bodyMsgs = '<p class="hint" style="text-align:center">Memuat riwayat pesan...</p>';
      } else if (!msgs.length) {
        bodyMsgs = '<div class="dp-chat-date">Mulai Percakapan</div>' +
          '<p class="hint" style="text-align:center;max-width:260px;margin:8px auto">Belum ada pesan dengan ' +
          esc(activeT.nama_aplikasi || activeT.nama_teknisi || 'teknisi ini') + '. Pilih template cepat atau ketik pesan di bawah.</p>';
      } else {
        msgs.forEach(function (m) {
          var dLbl = labelHariChat(m.created_at);
          if (dLbl !== lastDate) {
            lastDate = dLbl;
            bodyMsgs += '<div class="dp-chat-date">' + esc(dLbl) + '</div>';
          }
          var isOut = m.sender_role === 'admin';
          var isFail = m._status === 'failed';
          var imgUrl = m._previewUrl ||
            (m.attachment_path && signedUrlCache[m.attachment_path] ? signedUrlCache[m.attachment_path].url : '');
          var safeImg = (imgUrl && /^(https:|blob:|data:image\/)/i.test(imgUrl)) ? imgUrl : '';
          var catMap = { maintenance: 'Maintenance', komplain: 'Komplain', pembayaran: 'Pembayaran' };
          var catLbl = catMap[m.category] || '';
          var tickHtml = '';
          if (isOut) {
            if (m._status === 'sending') tickHtml = '<span class="dp-tick">🕒</span>';
            else if (isFail) tickHtml = '<button type="button" class="dp-retry-btn" data-dp-retry-msg="' + esc(m.id) + '">Gagal · Ulangi</button>';
            else if (m.read_at) tickHtml = '<span class="dp-tick is-read" title="Dibaca">✓✓</span>';
            else tickHtml = '<span class="dp-tick" title="Terkirim">✓</span>';
          }
          bodyMsgs += '<div class="dp-msg-row ' + (isOut ? 'is-out' : 'is-in') + '">' +
            '<div class="dp-bubble' + (isFail ? ' is-failed' : '') + '">' +
            (!isOut ? '<div class="dp-msg-sender">' + esc(m.sender_name || activeT.nama_teknisi || 'Teknisi') + '</div>' : '') +
            (catLbl ? '<div class="dp-msg-cat">' + esc(catLbl) + '</div>' : '') +
            (m.card_payload ? renderCardBubble(m.card_payload, activeT.id) : '') +
            (m.attachment_path || safeImg
              ? (safeImg
                ? '<button type="button" class="dp-msg-img-btn" data-dp-lightbox="' + esc(safeImg) + '">' +
                  '<img class="dp-msg-img" src="' + esc(safeImg) + '" alt="Lampiran bukti" referrerpolicy="no-referrer"></button>'
                : '<div class="dp-msg-img-ph">📷 Memuat lampiran gambar...</div>')
              : '') +
            (m.body ? '<div class="dp-msg-text">' + esc(m.body) + '</div>' : '') +
            '<div class="dp-msg-foot"><span>' + esc(formatJamPendek(m.created_at)) + '</span>' + tickHtml + '</div>' +
            '</div></div>';
        });
      }

      var draftAttachHtml = '';
      if (state.chatDraftCard || state.chatDraftImg) {
        draftAttachHtml = '<div class="dp-draft-attach">';
        if (state.chatDraftCard) {
          draftAttachHtml += '<div class="dp-draft-chip"><span>🧾 ' +
            esc(state.chatDraftCard.title) + ' (' + esc(rp(state.chatDraftCard.amount)) + ')</span>' +
            '<button type="button" class="dp-draft-x" data-dp-clear-card aria-label="Hapus kartu">×</button></div>';
        }
        if (state.chatDraftImg) {
          draftAttachHtml += '<div class="dp-draft-chip"><img src="' + esc(state.chatDraftImg.dataUrl) + '" alt="Pratinjau">' +
            '<span>' + esc(state.chatDraftImg.name || 'gambar.jpg') + '</span>' +
            '<button type="button" class="dp-draft-x" data-dp-clear-img aria-label="Hapus gambar">×</button></div>';
        }
        draftAttachHtml += '</div>';
      }

      mainHtml =
        '<div class="dp-chat-head">' +
        '<button type="button" class="dp-chat-back" data-dp-chat-back aria-label="Kembali ke daftar pesan">‹</button>' +
        '<span class="dp-avatar ' + kelasAvatar(activeT) + '">' + esc(inisialNama(activeT)) + '</span>' +
        '<div class="dp-chat-head-info">' +
        '<strong>' + esc(activeT.nama_aplikasi || 'Konter') + '</strong>' +
        '<span>' + esc(activeT.nama_teknisi || '-') + ' · ' + esc(statusTeknisi(activeT).label) + '</span>' +
        '</div>' +
        '<button type="button" class="dp-chat-head-act" data-dp-detail="' + esc(activeT.id) + '">Detail</button>' +
        '</div>' +
        '<div class="dp-chat-scroll" id="dpChatScroll">' + bodyMsgs + '</div>' +
        '<div class="dp-tpl-bar" aria-label="Template pesan cepat">' +
        '<button type="button" class="dp-tpl-btn" data-dp-tpl="konfirmasi">Konfirmasi Bayar</button>' +
        '<button type="button" class="dp-tpl-btn" data-dp-tpl="maintenance">Maintenance</button>' +
        '<button type="button" class="dp-tpl-btn" data-dp-tpl="komplain">Tindak Komplain</button>' +
        '<button type="button" class="dp-tpl-btn" data-dp-tpl="selesai">Selesai</button>' +
        '<button type="button" class="dp-tpl-btn" data-dp-tpl="tempo">Pengingat Tempo</button>' +
        '</div>' +
        draftAttachHtml +
        renderChatComposerHtml(false, 'Ketik pesan...');
    }

    var targetOpts = '<option value="">Pilih konter tujuan...</option>' +
      state.teknisi.map(function (x) {
        return '<option value="' + esc(x.id) + '"' + (state.chatShopId === x.id ? ' selected' : '') + '>' +
          esc(x.nama_aplikasi || x.nama_teknisi || 'Konter') + '</option>';
      }).join('');
    var dockLuar = !activeT
      ? '<div class="dp-chat-dock">' +
        '<div class="dp-chat-dock-note"><span>Tujuan:</span>' +
        '<select id="dpChatTarget" class="dp-chat-target" aria-label="Pilih konter tujuan">' + targetOpts + '</select>' +
        '</div>' +
        renderChatComposerHtml(false, 'Ketik pesan untuk teknisi...') +
        '</div>'
      : '';

    return '<div class="dp-chat-shell' + (activeT ? ' has-active' : '') + '">' +
      '<div class="dp-chat-sidebar">' +
      '<div class="dp-chat-sidebar-head">' +
      '<input id="dpChatCari" class="dp-input" type="search" placeholder="Cari percakapan..." value="' + esc(state.chatCari) + '">' +
      '</div>' +
      '<div class="dp-thread-list">' + listHtml + '</div>' +
      '</div>' +
      '<div class="dp-chat-main">' + mainHtml + '</div>' +
      '</div>' +
      dockLuar;
  }
  function tampilkanLightbox(url) {
    if (!url || !/^(https:|blob:|data:image\/)/i.test(url)) return;
    var lama = w.document.getElementById('dpLightbox');
    if (lama) lama.remove();
    var box = w.document.createElement('div');
    box.id = 'dpLightbox';
    box.className = 'dp-lightbox';
    var img = w.document.createElement('img');
    img.src = url;
    img.alt = 'Lampiran bukti';
    img.referrerPolicy = 'no-referrer';
    var btn = w.document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Tutup';
    btn.addEventListener('click', function () { box.remove(); });
    box.addEventListener('click', function (ev) { if (ev.target === box) box.remove(); });
    box.appendChild(img);
    box.appendChild(btn);
    w.document.body.appendChild(box);
  }
  function tampilanAkses(t) {
    var gagal = bacaGagalDukungan(t.id);
    var terkunci = gagal && gagal.sampai > Date.now();
    return '<div class="card dp-detail">' +
      '<button type="button" class="dp-back" data-dp-akses-batal>‹ Kembali ke detail teknisi</button>' +
      '<h3>🛟 Akses Akun Teknisi</h3>' +
      '<p class="dp-konter">' + esc(t.nama_aplikasi || 'Konter') + ' · ' +
      esc(t.nama_teknisi || '-') + '</p>' +
      '<p class="hint" style="margin-top:0">Masukkan PIN owner yang diberikan teknisi itu sendiri ' +
      '(mis. lewat chat WA) untuk membantunya. PIN tidak ditampilkan, tidak disimpan, dan tidak ' +
      'dicatat di mana pun. Mode dukungan bersifat baca-saja dan tercatat di audit. ' +
      'Sesudah selesai, sarankan teknisi mengganti PIN-nya.</p>' +
      (terkunci
        ? '<p class="dp-alert dp-alert-danger">Terlalu banyak PIN salah. Coba lagi dalam ' +
          Math.ceil((gagal.sampai - Date.now()) / 60000) + ' menit.</p>' : '') +
      '<label class="dp-label" for="dpPinTeknisi">PIN teknisi</label>' +
      '<div class="dp-pinrow">' +
      '<input id="dpPinTeknisi" class="dp-input dp-pin-input" type="password" inputmode="numeric" ' +
      'maxlength="8" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" ' +
      'placeholder="PIN dari teknisi">' +
      '<button type="button" class="dp-eye" id="dpPinMata" aria-label="Tampilkan/Sembunyikan PIN">👁</button>' +
      '</div>' +
      '<div class="dp-action-stack">' +
      '<button type="button" class="btn primary block" id="dpMasukDukungan"' +
      (terkunci ? ' disabled' : '') + '>Masuk Mode Dukungan</button>' +
      '<button type="button" class="btn ghost block" data-dp-akses-batal>Batal</button>' +
      '</div></div>';
  }
  function tampilanDukungan() {
    var d = dukunganMemori;
    var data = state.dukunganData;
    var t = state.teknisi.filter(function (x) { return x.id === d.shopId; })[0];
    var sub = (data && data.subscription) || (t && t.subscription) || {};
    var isi = '<div class="dp-dukungan-head">🛟 Mode Dukungan: <b>' +
      esc(d.namaKonter) + '</b></div>' +
      '<div class="card dp-detail">' +
      '<p class="hint" style="margin-top:0">Kamu sedang melihat akun teknisi ini sebagai dukungan ' +
      '(baca-saja, tidak mengubah data teknisi). Sesi admin dan data Cashflow Alima kamu utuh ' +
      'dan terpisah. Masuk sejak ' + esc(formatWaktuWib(d.masukPada)) + '.</p>' +
      '<dl class="dp-dl">' +
      '<div><dt>Teknisi</dt><dd>' + esc(d.namaTeknisi || '-') + '</dd></div>' +
      '<div><dt>Nomor WA</dt><dd>' + esc(d.whatsapp || '-') + '</dd></div>' +
      '<div><dt>Status langganan</dt><dd>' + esc(sub.status || '-') + '</dd></div>' +
      '<div><dt>Jatuh tempo</dt><dd>' + esc(formatTanggal(sub.jatuh_tempo)) +
      (t ? ' · ' + esc(sisaTeks(t)) : '') + '</dd></div>' +
      '<div><dt>Harga bulanan</dt><dd>' + esc(rp(sub.harga_bulanan || 49000)) + '</dd></div>' +
      '<div><dt>Mulai langganan</dt><dd>' + esc(formatTanggal(sub.mulai_pada)) + '</dd></div>' +
      '</dl>';
    if (state.dukunganMemuat && !data) {
      isi += '<p class="hint">Memuat data teknisi dari server...</p>';
    } else if (state.dukunganError) {
      isi += '<p class="dp-alert dp-alert-danger">' + esc(state.dukunganError) + '</p>';
    } else if (data) {
      var notaPerStatus = {};
      data.notas.forEach(function (n) {
        var s = n.service_status || 'tanpa status';
        notaPerStatus[s] = (notaPerStatus[s] || 0) + 1;
      });
      isi += '<h4 class="dp-subjudul">Data di server teknisi</h4>';
      if (data.vault.length) {
        isi += data.vault.map(function (v) {
          return '<div class="dp-vault-row"><b>' + esc(labelKunciVault(v.kunci)) + '</b>' +
            '<span>' + esc(ringkasIsiVault(v.isi)) + '</span>' +
            '<span>Terakhir sinkron ' + esc(formatWaktuWib(v.updated_at)) + '</span></div>';
        }).join('');
      } else {
        isi += '<p class="hint">Belum ada data aplikasi tersinkron ke server untuk toko ini.</p>';
      }
      isi += '<div class="dp-vault-row"><b>Nota servis</b><span>' +
        (data.notas.length > 500 ? '500+' : data.notas.length) + ' nota' +
        (Object.keys(notaPerStatus).length
          ? ' · ' + Object.keys(notaPerStatus).map(function (s) {
              return esc(s) + ': ' + notaPerStatus[s];
            }).join(' · ') : '') +
        '</span></div>';
      if (data.klaim.length) {
        isi += '<div class="dp-vault-row"><b>Klaim bayar terakhir</b><span>' +
          data.klaim.map(function (k) {
            return esc(rp(k.jumlah)) + ' (' + esc(k.status) + ', ' +
              esc(formatTanggal(k.created_at)) + ')';
          }).join(' · ') + '</span></div>';
      }
    }
    isi += '<p class="hint">Perlu tindakan perbaikan (verifikasi, konfirmasi bayar, reset PIN)? ' +
      'Keluar Mode Dukungan dulu, lalu pakai tombol admin di detail teknisi Daftar Pantau. ' +
      'Sesudah dibantu, sarankan teknisi mengganti PIN-nya di aplikasi mereka.</p>' +
      '<button type="button" class="btn ghost block" id="dpMuatUlangDukungan">↻ Muat Ulang Data Teknisi</button>' +
      '<button type="button" class="btn primary block" id="dpKeluarDukungan">Keluar Mode Dukungan</button>' +
      '</div>';
    return isi;
  }
  /* Panel tanpa form: sesi admin diterbitkan server dari PIN.
     - perlu-pin: sidik jari membuka aplikasi tetapi blob sesi
       terenkripsi butuh PIN sekali (tombol membuka PIN pad AppLock).
     - belum-aktif: pin-unlock server belum diaktifkan Nava.
     - ditolak/jaringan: pesan + coba lagi. */
  function renderGate(pesan) {
    var panel = $('#daftarPantauPanel');
    if (!panel) return;
    var judul, isi, tombol = '';
    if (statusSesiAdmin === 'perlu-pin') {
      judul = 'Buka Daftar Pantau Bayar';
      isi = 'Daftar Pantau Bayar memakai PIN Cashflow Alima yang sama, tanpa akun dan password tambahan. ' +
        'Ketuk tombol di bawah lalu masukkan PIN sekali untuk membuka sesi admin terenkripsi.';
      tombol = '<button type="button" class="btn primary block" id="dpPinBtn">Masukkan PIN</button>';
    } else if (statusSesiAdmin === 'belum-aktif') {
      judul = 'Sesi Admin Belum Diaktifkan Server';
      isi = 'Server belum mengaktifkan penerbitan sesi admin dari PIN (pin-unlock). ' +
        'Tidak ada yang perlu diisi di sini — Nava yang mengaktifkannya di server, ' +
        'sesudah itu Daftar Pantau Bayar langsung tampil sesudah PIN dibuka.';
      tombol = '<button type="button" class="btn primary block" id="dpRetryBtn">Coba Lagi</button>';
    } else if (statusSesiAdmin === 'ditolak') {
      judul = 'PIN Server Ditolak';
      isi = (pesan || state.error || 'Server menolak PIN untuk sesi admin.') +
        ' Sinkronisasi Daftar Pantau Bayar ditahan; Nava perlu menyamakan PIN server.';
      tombol = '<button type="button" class="btn primary block" id="dpRetryBtn">Coba Lagi</button>';
    } else {
      judul = 'Daftar Pantau Bayar';
      isi = pesan || state.error ||
        'Tidak bisa menghubungi server pusat. Cek koneksi internet, lalu coba lagi.';
      tombol = '<button type="button" class="btn primary block" id="dpRetryBtn">Coba Lagi</button>';
    }
    panel.innerHTML =
      '<div class="card dp-gate">' +
      '<h3>' + esc(judul) + '</h3>' +
      '<p class="hint" style="margin-top:0">' + esc(isi) + '</p>' +
      tombol +
      '</div>';
    var pinBtn = $('#dpPinBtn');
    if (pinBtn) pinBtn.addEventListener('click', function () {
      if (!w.AppLock) return;
      var cfgAktif = typeof w.AppLock.cfgLokalAktif === 'function' && w.AppLock.cfgLokalAktif();
      if (cfgAktif && typeof w.AppLock.verifyOwner === 'function') {
        w.AppLock.verifyOwner({
          title: 'PIN Daftar Pantau Bayar',
          subtitle: 'PIN yang sama dengan kunci Cashflow Alima',
          pinSaja: true
        }).then(function (hasil) {
          if (hasil && hasil.ok) muatData();
        });
      } else if (typeof w.AppLock.verifyOwnerServer === 'function') {
        /* Config lokal tidak ada (ruang): PIN diverifikasi server,
           tanpa password dan tanpa jalan buntu. */
        var cache = (w.Supa && w.Supa.sesiPin && w.Supa.sesiPin.cacheStatusKunci)
          ? w.Supa.sesiPin.cacheStatusKunci() : null;
        w.AppLock.verifyOwnerServer(function (pin) {
          return sesiDariPinDengan(pin).then(function (sesi) {
            if (sesi) return { ok: true };
            if (statusSesiAdmin === 'ditolak') {
              return { ok: false, tetapDiPad: true, err: state.error || 'PIN salah' };
            }
            if (statusSesiAdmin === 'belum-aktif') return { ok: false, belumAktif: true };
            return { ok: false, jaringan: true, err: 'jaringan' };
          });
        }, {
          title: 'PIN Daftar Pantau Bayar',
          subtitle: 'PIN yang sama dengan kunci Cashflow Alima',
          pinLength: cache && cache.pinLength, tanpaBatal: true
        }).then(function (hasil) {
          if (hasil && hasil.ok) muatData();
          else renderGate(state.error || '');
        });
      }
    });
    var retryBtn = $('#dpRetryBtn');
    if (retryBtn) retryBtn.addEventListener('click', function () { muatData(); });
  }
  function renderMaintEditor(t) {
    var sub = t.subscription || {};
    var note = state.maintNotes[t.id] || { issue_status: 'normal', admin_note: '' };
    var ref = infoReferral(t.id);
    var logs = (state.maintLogs || []).filter(function (l) { return l.shop_id === t.id; }).slice(0, 12);
    var wa = normalWa(t.whatsapp_norm || t.whatsapp) || String(t.whatsapp_norm || t.whatsapp || '').replace(/\D/g, '');
    var emailLogin = wa ? (wa + '@teknisi.mascim.local') : '-';
    var referrerOpts = '<option value="">— Tidak ada pengajak —</option>' +
      state.teknisi.filter(function (x) { return x.id !== t.id; }).map(function (x) {
        var sel = (ref.referrerRow && ref.referrerRow.referrer_shop_id === x.id) ? ' selected' : '';
        return '<option value="' + esc(x.id) + '"' + sel + '>' +
          esc((x.nama_aplikasi || x.nama_teknisi || 'Konter') + ' (' + kodeReferralLokal(x) + ')') + '</option>';
      }).join('');
    var invitedHtml = ref.invited.length
      ? '<div class="dp-history-list" style="margin-top:8px">' + ref.invited.map(function (r) {
          var nm = r.target ? (r.target.nama_aplikasi || r.target.nama_teknisi || 'Konter') : r.referred_shop_id;
          return '<div class="dp-history-row"><div><b>' + esc(nm) + '</b><span>' +
            (r.rewarded_at ? 'Cair ' + esc(formatTanggal(r.rewarded_at)) : 'Menunggu topup pertama') + ' · via ' + esc(r.source || 'manual') +
            '</span></div><div class="dp-history-amt ' + (r.rewarded_at ? 'is-ok' : 'is-pend') + '">' +
            (r.rewarded_at ? '+' + (Number(r.bonus_days) || 30) + ' hr' : 'Pending') + '</div></div>';
        }).join('') + '</div>'
      : '<p class="hint" style="margin:6px 0 0">Belum ada konter yang terdaftar lewat kode referral ini.</p>';
    var logsHtml = logs.length
      ? '<div class="dp-history-list">' + logs.map(function (l) {
          return '<div class="dp-history-row"><div><b>' + esc(l.summary || l.action) + '</b><span>' +
            esc(formatWaktuWib(l.created_at)) + '</span></div></div>';
        }).join('') + '</div>'
      : '<p class="hint" style="margin:0">Belum ada riwayat perbaikan untuk akun ini.</p>';

    var refLocked = !!(ref.referrerRow && ref.referrerRow.rewarded_at);
    var sqlWarn = (state.maintTersedia === false || state.referralTersedia === false)
      ? '<div class="dp-sql-mini"><span>Tabel catatan/referral belum aktif di Supabase pusat. Reset PIN tetap langsung bisa dipakai.</span>' +
        '<button type="button" data-dp-copy-sql>Salin SQL</button></div>'
      : '';

    return '<div class="card dp-detail">' +
      '<button type="button" class="dp-back" data-dp-maint-back>‹ Kembali ke tabel Maintenance</button>' +
      sqlWarn +
      '<div class="dp-card-top">' +
      '<span class="dp-nama-wrap">' +
      '<span class="dp-avatar ' + kelasAvatar(t) + '">' + esc(inisialNama(t)) + '</span>' +
      '<span class="dp-nama-col">' +
      '<h3>' + esc(t.nama_aplikasi || 'Konter') + '</h3>' +
      '<span class="dp-konter">' + esc(t.nama_teknisi || '-') + ' · WA ' + esc(t.whatsapp_norm || t.whatsapp || '-') + '</span>' +
      '</span></span>' +
      badgeStatus(t) + '</div>' +
      '<div class="dp-detail-actions" style="margin-top:12px">' +
      '<button type="button" class="btn dp-btn-sky" data-dp-open-chat="' + esc(t.id) + '">💬 Buka Chat</button>' +
      (t.whatsapp_norm || t.whatsapp
        ? '<button type="button" class="btn dp-btn-org" data-dp-akses="' + esc(t.id) + '">🛟 Mode Dukungan</button>'
        : '<button type="button" class="btn ghost" disabled>WA -</button>') +
      '</div>' +
      '<dl class="dp-dl">' +
      '<div><dt>ID Konter</dt><dd class="dp-tabular" style="font-size:12px">' + esc(t.id) + '</dd></div>' +
      '<div><dt>ID Pemilik</dt><dd class="dp-tabular" style="font-size:12px">' + esc(t.owner_id || '-') + '</dd></div>' +
      '<div><dt>Email Internal Login</dt><dd style="font-size:12px">' + esc(emailLogin) + '</dd></div>' +
      '<div><dt>Verifikasi</dt><dd>' + esc(t.verifikasi_status === 'terverifikasi' ? 'Terverifikasi' : 'Menunggu OTP') + '</dd></div>' +
      '</dl>' +

      '<div class="dp-maint-panel">' +
      '<h4>Edit Password / Reset PIN Login Teknisi</h4>' +
      '<p class="hint" style="margin:0 0 10px">PIN langsung di-hash aman sebelum dikirim ke server. Tidak pernah disimpan dalam teks biasa.</p>' +
      '<div class="dp-maint-grid">' +
      '<div><label class="dp-label" for="dpMaintPinNew" style="margin-top:0">PIN Baru (6 digit, opsional)</label>' +
      '<input id="dpMaintPinNew" class="dp-input dp-tabular" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" placeholder="Mis. 482913"></div>' +
      '<div><label class="dp-label" for="dpMaintPinConf" style="margin-top:0">Ulangi PIN Baru</label>' +
      '<input id="dpMaintPinConf" class="dp-input dp-tabular" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" placeholder="Ulangi 6 digit"></div>' +
      '</div>' +
      '<div class="dp-sql-actions">' +
      '<button type="button" class="btn primary" data-dp-maint-reset-custom="' + esc(t.id) + '" data-wa="' + esc(t.whatsapp_norm || t.whatsapp || '') + '">Simpan PIN Baru</button>' +
      '<button type="button" class="btn dp-btn-org" data-dp-maint-reset-rand="' + esc(t.id) + '" data-wa="' + esc(t.whatsapp_norm || t.whatsapp || '') + '">Buat PIN Acak</button>' +
      '</div></div>' +

      '<div class="dp-maint-panel">' +
      '<h4>Status Akun, Jatuh Tempo &amp; Catatan Admin</h4>' +
      '<div class="dp-maint-grid">' +
      '<div><label class="dp-label" for="dpMaintSubStatus" style="margin-top:0">Status Langganan</label>' +
      '<select id="dpMaintSubStatus" class="dp-input">' +
      [
        ['menunggu_verifikasi', 'Menunggu verifikasi'],
        ['trial', 'Trial'],
        ['aktif', 'Aktif'],
        ['masa_tenggang', 'Masa tenggang'],
        ['berhenti', 'Berhenti / terkunci']
      ].map(function (st) {
        return '<option value="' + st[0] + '"' + (sub.status === st[0] ? ' selected' : '') + '>' + st[1] + '</option>';
      }).join('') +
      '</select></div>' +
      '<div><label class="dp-label" for="dpMaintTempo" style="margin-top:0">Jatuh Tempo</label>' +
      '<input id="dpMaintTempo" class="dp-input dp-tabular" type="date" value="' + esc(tanggalSaja(sub.jatuh_tempo)) + '"></div>' +
      '</div>' +
      '<label class="dp-label" for="dpMaintIssue" style="margin-top:2px">Status Penanganan</label>' +
      '<select id="dpMaintIssue" class="dp-input">' +
      [['normal', 'Normal'], ['pantau', 'Perlu Dipantau'], ['kendala', 'Sedang Bermasalah'], ['selesai', 'Selesai Diperbaiki']].map(function (it) {
        return '<option value="' + it[0] + '"' + (note.issue_status === it[0] ? ' selected' : '') + '>' + it[1] + '</option>';
      }).join('') +
      '</select>' +
      '<label class="dp-label" for="dpMaintNote" style="margin-top:2px">Catatan Masalah / Tindakan</label>' +
      '<textarea id="dpMaintNote" class="dp-textarea" maxlength="2000" placeholder="Catat kendala akun, permintaan reset, atau hasil pengecekan...">' + esc(note.admin_note || '') + '</textarea>' +
      '<button type="button" class="btn primary block" data-dp-maint-save="' + esc(t.id) + '"' + (state.maintTersedia === false ? ' disabled' : '') + '>Simpan Perubahan Maintenance</button>' +
      '</div>' +

      '<div class="dp-maint-panel">' +
      '<h4>Referral Akun (+30 Hari Otomatis per Topup Pertama)</h4>' +
      '<div class="dp-ref-head" style="margin-bottom:8px">' +
      '<span class="dp-ref-code">' + esc(ref.code) + '</span>' +
      '<button type="button" class="dp-maint-btn" data-dp-copy-ref="' + esc(ref.code) + '">Salin Kode</button>' +
      '</div>' +
      '<label class="dp-label" for="dpRefSelect" style="margin-top:4px">Pengajak (Referrer) akun ini</label>' +
      '<select id="dpRefSelect" class="dp-input"' + (refLocked || state.referralTersedia === false ? ' disabled' : '') + '>' + referrerOpts + '</select>' +
      (refLocked
        ? '<p class="hint" style="margin:0 0 8px;color:#6ee7b7">Bonus +30 hari sudah cair ke pengajak sehingga relasi dikunci.</p>'
        : '<button type="button" class="btn dp-btn-wa block" data-dp-ref-save="' + esc(t.id) + '"' + (state.referralTersedia === false ? ' disabled' : '') + '>Simpan Relasi Pengajak</button>') +
      '<h4 style="margin:14px 0 4px;font-size:13px">Akun yang Diajak (' + ref.invited.length + ' · ' + ref.rewardedCount + ' bonus cair)</h4>' +
      invitedHtml +
      '</div>' +

      '<h4 class="dp-section-ttl">Riwayat Perbaikan &amp; Reset Akun</h4>' +
      logsHtml +
      '</div>';
  }
  function renderTabMaintenance() {
    if (state.maintShopId) {
      var target = state.teknisi.filter(function (x) { return x.id === state.maintShopId; })[0];
      if (target) return renderMaintEditor(target);
      state.maintShopId = null;
    }
    var issueCount = hitungIssueMaintenance();
    var totalBonusCair = (state.referrals || []).filter(function (r) { return !!r.rewarded_at; }).length;
    var q = state.maintCari.trim().toLowerCase();
    var list = state.teknisi.filter(function (t) {
      var st = statusTeknisi(t).kode;
      var note = state.maintNotes[t.id] || {};
      var ref = infoReferral(t.id);
      if (state.maintFilter === 'bermasalah' && !(st === 'terkunci' || note.issue_status === 'kendala' || note.issue_status === 'pantau')) return false;
      if (state.maintFilter === 'menunggu' && st !== 'menunggu') return false;
      if (state.maintFilter === 'referral' && !(ref.referrerRow || ref.invited.length)) return false;
      if (!q) return true;
      return [t.nama_aplikasi, t.nama_teknisi, t.whatsapp_norm || t.whatsapp, ref.code, note.admin_note || '']
        .join(' ').toLowerCase().indexOf(q) >= 0;
    });
    var sqlBanner = (state.maintTersedia === false || state.referralTersedia === false)
      ? '<div class="dp-sql-mini"><span>Aktifkan SQL gabungan agar catatan maintenance, log perbaikan &amp; bonus referral otomatis berjalan penuh.</span>' +
        '<button type="button" data-dp-copy-sql>Salin SQL</button></div>'
      : '';
    var issueLabelMap = { normal: 'Normal', pantau: 'Pantau', kendala: 'Kendala', selesai: 'Selesai' };
    var filters = [
      ['semua', 'Semua ' + state.teknisi.length],
      ['bermasalah', 'Bermasalah ' + issueCount],
      ['menunggu', 'Menunggu OTP'],
      ['referral', 'Punya Referral']
    ];
    var rowsHtml = list.length
      ? '<div class="dp-maint-wrap">' +
        '<div class="dp-maint-head"><span>Akun &amp; Teknisi</span><span>WA &amp; Status</span><span>Tempo &amp; Referral</span><span>Catatan Admin</span><span>Aksi</span></div>' +
        list.map(function (t) {
          var sub = t.subscription || {};
          var st = statusTeknisi(t);
          var note = state.maintNotes[t.id] || { issue_status: 'normal', admin_note: '' };
          var ref = infoReferral(t.id);
          var rowCls = 'dp-maint-row' +
            (st.kode === 'terkunci' ? ' is-locked' : ((note.issue_status === 'kendala' || note.issue_status === 'pantau') ? ' is-issue' : ''));
          return '<div class="' + rowCls + '">' +
            '<div class="dp-maint-col-main"><strong>' + esc(t.nama_aplikasi || 'Konter') + '</strong>' +
            '<span>' + esc(t.nama_teknisi || '-') + ' · ' + esc(issueLabelMap[note.issue_status] || 'Normal') + '</span></div>' +
            '<div class="dp-maint-col-meta">' + esc(t.whatsapp_norm || t.whatsapp || '-') + '<br>' +
            badgeStatus(t) + '</div>' +
            '<div class="dp-maint-col-meta">Tempo ' + esc(formatTanggal(sub.jatuh_tempo)) + '<br>' +
            'Ref ' + esc(ref.code) + (ref.rewardedCount ? ' · +' + ref.bonusDaysTotal + ' hr' : '') + '</div>' +
            '<div class="dp-maint-col-note">' + (note.admin_note ? esc(note.admin_note.slice(0, 90)) : '— Belum ada catatan —') + '</div>' +
            '<div class="dp-maint-col-act">' +
            '<button type="button" class="dp-maint-btn is-edit" data-dp-maint-open="' + esc(t.id) + '">Periksa / Edit PIN</button>' +
            '</div></div>';
        }).join('') + '</div>'
      : '<div class="card"><p class="hint" style="margin:0">Tidak ada akun yang cocok dengan filter maintenance ini.</p></div>';

    return sqlBanner +
      '<div class="dp-maint-stats">' +
      '<div class="dp-maint-stat"><b>' + teknisiAsli().length + '</b><span>Total akun asli</span></div>' +
      '<div class="dp-maint-stat"><b class="is-org">' + issueCount + '</b><span>Perlu dicek</span></div>' +
      '<div class="dp-maint-stat"><b class="is-grn">' + totalBonusCair + '</b><span>Bonus ref. cair</span></div>' +
      '</div>' +
      '<input id="dpMaintCari" class="dp-input" type="search" placeholder="Cari akun, WA, kode referral, atau catatan..." value="' + esc(state.maintCari) + '">' +
      '<div class="dp-filters">' + filters.map(function (f) {
        return '<button type="button" class="chip' + (state.maintFilter === f[0] ? ' on' : '') +
          '" data-dp-maint-filter="' + f[0] + '">' + esc(f[1]) + '</button>';
      }).join('') + '</div>' +
      rowsHtml;
  }
  function syncChatViewportClass(isChat) {
    var viewEl = w.document.getElementById('view-pantau');
    if (!viewEl) return;
    viewEl.classList.toggle('is-chat-tab', !!isChat);
    if (isChat) {
      var topbar = w.document.querySelector('.topbar');
      var topPx = topbar ? Math.max(0, Math.round(topbar.getBoundingClientRect().bottom)) : 62;
      viewEl.style.setProperty('--dp-chat-top', topPx + 'px');
    } else {
      viewEl.style.removeProperty('--dp-chat-top');
    }
  }
  function render() {
    var panel = $('#daftarPantauPanel');
    if (!panel) return;
    pasangBannerDukungan();
    if (dukunganMemori) {
      syncChatViewportClass(false);
      panel.innerHTML = tampilanDukungan();
      pasangAksi(panel);
      return;
    }
    if (state.memuat && !state.admin) {
      syncChatViewportClass(false);
      panel.innerHTML = '<div class="card"><p class="hint" style="margin-top:0">Membuka sesi admin dari PIN...</p></div>';
      return;
    }
    if (!state.admin) { syncChatViewportClass(false); renderGate(state.error || ''); return; }
    if (state.memuat && !state.teknisi.length) {
      syncChatViewportClass(false);
      panel.innerHTML = '<div class="card"><p class="hint" style="margin-top:0">Memuat data teknisi dari server pusat...</p></div>';
      return;
    }
    var akses = state.teknisi.filter(function (t) { return t.id === state.aksesId; })[0];
    if (akses) {
      syncChatViewportClass(false);
      panel.innerHTML = tampilanAkses(akses);
      pasangAksi(panel);
      var pinInput = $('#dpPinTeknisi');
      if (pinInput) pinInput.focus();
      return;
    }
    var detail = state.teknisi.filter(function (t) { return t.id === state.detailId; })[0];
    if (detail) {
      syncChatViewportClass(false);
      panel.innerHTML = detailTeknisi(detail);
      pasangAksi(panel);
      return;
    }

    var ot = hitungOmzetDanTempo();
    var bodyHtml = navTabsHtml(ot);

    if (state.tab === 'pesan') {
      syncChatViewportClass(true);
      bodyHtml += renderTabChat();
      panel.innerHTML = bodyHtml;
      pasangAksi(panel);
      var cs = w.document.getElementById('dpChatScroll');
      if (cs) cs.scrollTop = cs.scrollHeight;
      return;
    }
    syncChatViewportClass(false);

    if (state.tab === 'tempo') {
      bodyHtml += renderTabTempo(ot);
      panel.innerHTML = bodyHtml;
      pasangAksi(panel);
      return;
    }

    if (state.tab === 'maintenance') {
      bodyHtml += renderTabMaintenance();
      panel.innerHTML = bodyHtml;
      pasangAksi(panel);
      return;
    }

    var n = ringkasan();
    var daftar = tersaring();
    var filter = [
      ['semua', 'Semua ' + (n.total + n.internal)],
      ['menunggu', 'Menunggu ' + n.menunggu],
      ['trial', 'Trial ' + n.trial],
      ['aktif', 'Aktif ' + n.aktif],
      ['terkunci', 'Terkunci ' + n.terkunci],
      ['pending', 'Klaim Bayar ' + n.pending]
    ];
    var isBulanIni = ot.bulanAktif === ot.bulanIni;
    var judulOmzet = isBulanIni ? 'Omzet sewa bulan ini' : ('Omzet sewa ' + formatBulanLabel(ot.bulanAktif));
    var bulanOptsHtml = ot.bulanOptions.map(function (ym) {
      var lbl = ym === ot.bulanIni ? ('Bulan ini (' + formatBulanLabel(ym) + ')') : formatBulanLabel(ym);
      return '<option value="' + esc(ym) + '"' + (ym === ot.bulanAktif ? ' selected' : '') + '>' + esc(lbl) + '</option>';
    }).join('');
    bodyHtml +=
      '<div class="dp-hero">' +
      '<div class="dp-hero-top">' +
      '<div><div class="dp-hero-lbl">' + esc(judulOmzet) + '</div>' +
      '<div class="dp-hero-val">' + esc(rp(ot.omzetBulan)) + '</div>' +
      '<div class="dp-hero-sub">' + ot.countBulan + ' pembayaran · ' +
      n.total + ' konter terdaftar' + (n.internal ? ' + ' + n.internal + ' INTERNAL' : '') + '</div></div>' +
      '<div class="dp-hero-controls">' +
      '<select id="dpOmzetBulan" class="dp-month-select" aria-label="Pilih bulan omzet">' + bulanOptsHtml + '</select>' +
      '<button type="button" class="dp-hero-refresh" data-dp-refresh aria-label="Muat ulang data">↻</button>' +
      '</div></div>' +
      '<div class="dp-hero-stats">' +
      '<div class="dp-hero-stat"><span>Total omzet</span><b>' + esc(rp(ot.omzetTotal)) + '</b></div>' +
      '<div class="dp-hero-stat"><span>Klaim pending</span><b class="is-org">' + esc(rp(ot.klaimPendingRp)) + '</b></div>' +
      '<div class="dp-hero-stat"><span>Tempo ≤7 hr</span><b class="is-sky">' + (ot.overdue.length + ot.soon.length) + ' konter</b></div>' +
      '<button type="button" class="dp-hero-stat dp-hero-stat-btn" data-dp-goto-ref title="Lihat daftar referral"><span>Referral</span><b class="is-grn">' + ot.referralCairTotal + ' bonus</b></button>' +
      '</div></div>' +
      '<div class="dp-summary">' +
      '<button type="button" class="dp-kpi-btn k-org' + (state.filter === 'menunggu' ? ' active' : '') + '" data-dp-filter="menunggu"><b>' + n.menunggu + '</b>Menunggu</button>' +
      '<button type="button" class="dp-kpi-btn k-sky' + (state.filter === 'trial' ? ' active' : '') + '" data-dp-filter="trial"><b>' + n.trial + '</b>Trial</button>' +
      '<button type="button" class="dp-kpi-btn k-grn' + (state.filter === 'aktif' ? ' active' : '') + '" data-dp-filter="aktif"><b>' + n.aktif + '</b>Aktif</button>' +
      '<button type="button" class="dp-kpi-btn k-red' + (state.filter === 'pending' ? ' active' : '') + '" data-dp-filter="pending"><b>' + n.pending + '</b>Klaim</button>' +
      '</div>' +
      '<input id="dpCari" class="dp-input" type="search" placeholder="Cari nama teknisi, konter, atau WA..." value="' + esc(state.cari) + '">' +
      '<div class="dp-filters">' + filter.map(function (f) {
        return '<button type="button" class="chip' + (state.filter === f[0] ? ' on' : '') +
          '" data-dp-filter="' + f[0] + '">' + esc(f[1]) + '</button>';
      }).join('') + '</div>' +
      (daftar.length
        ? '<div class="dp-list">' + daftar.map(kartuTeknisi).join('') + '</div>'
        : '<div class="card"><p class="hint" style="margin:0">' +
          (state.teknisi.length
            ? 'Tidak ada teknisi yang cocok dengan pencarian/filter ini.'
            : 'Belum ada teknisi terdaftar di server pusat.') + '</p></div>');

    panel.innerHTML = bodyHtml;
    var cari = $('#dpCari');
    if (cari) cari.addEventListener('input', function () {
      state.cari = cari.value;
      var posisi = cari.selectionStart;
      render();
      var baru = $('#dpCari');
      if (baru) { baru.focus(); try { baru.setSelectionRange(posisi, posisi); } catch (e) {} }
    });
    pasangAksi(panel);
  }
  function pasangAksi(panel) {
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-tab]'), function (btn) {
      btn.addEventListener('click', function () {
        state.tab = btn.dataset.dpTab;
        state.detailId = null;
        state.aksesId = null;
        render();
        if (state.tab === 'pesan' && state.chatShopId) {
          muatThreadChat(state.chatShopId);
        } else if (state.tab === 'pesan' && state.chatTersedia === null) {
          muatRingkasanChat().then(render);
        }
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-open-chat]'), function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.dataset.dpOpenChat;
        state.detailId = null;
        state.aksesId = null;
        state.tab = 'pesan';
        state.chatShopId = id;
        render();
        muatThreadChat(id);
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-pick-thread]'), function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.dataset.dpPickThread;
        state.chatShopId = id;
        state.chatDraftCard = null;
        state.chatDraftImg = null;
        render();
        muatThreadChat(id);
      });
    });
    var chatBack = panel.querySelector('[data-dp-chat-back]');
    if (chatBack) chatBack.addEventListener('click', function () {
      state.chatShopId = null;
      render();
    });
    var chatCari = panel.querySelector('#dpChatCari');
    if (chatCari) chatCari.addEventListener('input', function () {
      state.chatCari = chatCari.value;
      var pos = chatCari.selectionStart;
      render();
      var baru = panel.querySelector('#dpChatCari');
      if (baru) { baru.focus(); try { baru.setSelectionRange(pos, pos); } catch (e) {} }
    });
    var chatRetry = panel.querySelector('[data-dp-chat-retry]');
    if (chatRetry) chatRetry.addEventListener('click', function () {
      state.chatTersedia = null;
      muatRingkasanChat().then(function () {
        if (state.chatTersedia) toast('Chat dua arah sudah terhubung.');
        else toast('Tabel chat masih belum ditemukan di Supabase pusat.');
        render();
      });
    });
    var omzetBulanSel = panel.querySelector('#dpOmzetBulan');
    if (omzetBulanSel) omzetBulanSel.addEventListener('change', function () {
      state.omzetBulan = omzetBulanSel.value;
      render();
    });
    var gotoRef = panel.querySelector('[data-dp-goto-ref]');
    if (gotoRef) gotoRef.addEventListener('click', function () {
      state.tab = 'maintenance';
      state.maintShopId = null;
      state.maintFilter = 'referral';
      render();
    });
    var chatTarget = panel.querySelector('#dpChatTarget');
    if (chatTarget) chatTarget.addEventListener('change', function () {
      var id = chatTarget.value;
      if (!id) return;
      state.chatShopId = id;
      render();
      muatThreadChat(id);
    });
    var chatInput = panel.querySelector('#dpChatInput');
    if (chatInput) {
      chatInput.addEventListener('input', function () {
        state.chatDraftText = chatInput.value;
      });
      chatInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          if (state.chatTersedia === false) { toast('Aktifkan SQL chat terlebih dahulu.'); return; }
          if (!state.chatShopId) { toast('Pilih konter tujuan dulu di atas kolom pesan.'); return; }
          kirimPesanChat();
        }
      });
    }
    var chatSend = panel.querySelector('#dpChatSend');
    if (chatSend) chatSend.addEventListener('click', function () {
      if (state.chatTersedia === false) { toast('Aktifkan SQL chat terlebih dahulu.'); return; }
      if (!state.chatShopId) { toast('Pilih konter tujuan dulu di atas kolom pesan.'); return; }
      kirimPesanChat();
    });

    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-tpl]'), function (btn) {
      btn.addEventListener('click', function () {
        var t = state.teknisi.filter(function (x) { return x.id === state.chatShopId; })[0];
        if (!t) return;
        var sub = t.subscription || {};
        var nm = t.nama_teknisi || 'Kak';
        var knt = t.nama_aplikasi || 'konter Anda';
        var kind = btn.dataset.dpTpl;
        if (kind === 'konfirmasi') {
          state.chatDraftCat = 'pembayaran';
          state.chatDraftText = 'Terima kasih ' + nm + ', pembayaran sewa untuk ' + knt + ' sudah kami terima dan kuota aktif sudah diperpanjang.';
        } else if (kind === 'maintenance') {
          state.chatDraftCat = 'maintenance';
          state.chatDraftText = 'Halo ' + nm + ', ada pemeliharaan/update aplikasi sebentar ya. Jika ada kendala setelah refresh silakan balas di sini.';
        } else if (kind === 'komplain') {
          state.chatDraftCat = 'komplain';
          state.chatDraftText = 'Halo ' + nm + ', laporan kendala Anda sedang kami cek. Boleh kirim screenshot tampilan error atau ceritakan langkah terakhirnya?';
        } else if (kind === 'selesai') {
          state.chatDraftCat = 'maintenance';
          state.chatDraftText = 'Halo ' + nm + ', perbaikan sudah selesai ya. Silakan tutup dan buka ulang aplikasi ' + knt + ', kabari kalau masih ada kendala.';
        } else if (kind === 'tempo') {
          state.chatDraftCat = 'pembayaran';
          state.chatDraftText = 'Halo ' + nm + ', mengingatkan langganan ' + knt + ' (' + rp(sub.harga_bulanan || 49000) + '/bln) jatuh tempo ' + formatTanggal(sub.jatuh_tempo) + '. Jika sudah transfer silakan kirim bukti di sini ya.';
        }
        render();
        var inp = panel.querySelector('#dpChatInput');
        if (inp) { inp.focus(); }
      });
    });
    var btnAttachCard = panel.querySelector('[data-dp-attach-card]');
    if (btnAttachCard) btnAttachCard.addEventListener('click', function () {
      var t = state.teknisi.filter(function (x) { return x.id === state.chatShopId; })[0];
      if (!t) return;
      var sub = t.subscription || {};
      if (t.klaimPending) {
        state.chatDraftCard = {
          kicker: 'Klaim Bayar Pending',
          title: t.nama_aplikasi || 'Langganan Aplikasi',
          sub: 'Diajukan ' + formatTanggal(t.klaimPending.created_at),
          amount: Number(t.klaimPending.jumlah) || 0,
          claim_id: t.klaimPending.id
        };
      } else {
        state.chatDraftCard = {
          kicker: 'Info Langganan',
          title: t.nama_aplikasi || 'Langganan Aplikasi',
          sub: statusTeknisi(t).label + ' · Tempo ' + formatTanggal(sub.jatuh_tempo),
          amount: Number(sub.harga_bulanan || 49000)
        };
      }
      state.chatDraftCat = 'pembayaran';
      render();
    });
    var btnClearCard = panel.querySelector('[data-dp-clear-card]');
    if (btnClearCard) btnClearCard.addEventListener('click', function () {
      state.chatDraftCard = null;
      render();
    });
    var btnAttachImg = panel.querySelector('[data-dp-attach-img]');
    var fileInput = panel.querySelector('#dpChatFile');
    if (btnAttachImg && fileInput) {
      btnAttachImg.addEventListener('click', function () { fileInput.click(); });
      fileInput.addEventListener('change', function () {
        var f = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (!f) return;
        kompresGambar(f).then(function (info) {
          state.chatDraftImg = info;
          render();
        }).catch(function (err) {
          toast((err && err.message) || 'Gambar tidak valid.');
        });
      });
    }
    var btnClearImg = panel.querySelector('[data-dp-clear-img]');
    if (btnClearImg) btnClearImg.addEventListener('click', function () {
      state.chatDraftImg = null;
      render();
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-lightbox]'), function (btn) {
      btn.addEventListener('click', function () {
        tampilkanLightbox(btn.dataset.dpLightbox);
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-retry-msg]'), function (btn) {
      btn.addEventListener('click', function () {
        var list = state.chatByShop[state.chatShopId] || [];
        var found = list.filter(function (m) { return m.id === btn.dataset.dpRetryMsg; })[0];
        if (found) kirimPesanChat(found);
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-detail]'), function (btn) {
      btn.addEventListener('click', function () {
        state.detailId = btn.dataset.dpDetail;
        render();
        w.scrollTo(0, 0);
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-filter]'), function (btn) {
      btn.addEventListener('click', function () {
        state.filter = btn.dataset.dpFilter;
        state.tab = 'ringkasan';
        render();
      });
    });
    var kembali = panel.querySelector('[data-dp-kembali]');
    if (kembali) kembali.addEventListener('click', function () {
      state.detailId = null;
      render();
    });
    var refresh = panel.querySelector('[data-dp-refresh]');
    if (refresh) refresh.addEventListener('click', function () { muatData(); });
    var logout = panel.querySelector('[data-dp-logout]');
    if (logout) logout.addEventListener('click', function () {
      if (!w.confirm('Cabut sesi admin di HP ini? Daftar Pantau Bayar berikutnya dibuka lagi dengan PIN yang sama.')) return;
      putusRealtimeChat();
      request('/auth/v1/logout', { method: 'POST' }).catch(function () {}).then(function () {
        simpanSesi(null);
        sesiDiingatAdmin = false;
        if (w.Supa && w.Supa.sesiPin && w.Supa.sesiPin.lupakanDiingat) {
          w.Supa.sesiPin.lupakanDiingat('admin');
        }
        statusSesiAdmin = 'perlu-pin';
        state.admin = null;
        state.teknisi = [];
        state.detailId = null;
        state.chatShopId = null;
        state.chatUnread = {};
        state.chatLast = {};
        state.chatByShop = {};
        state.error = '';
        updateMenuBadge();
        render();
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-copy-sql]'), function (btn) {
      btn.addEventListener('click', function () {
        btn.disabled = true;
        muatSqlGabungan().then(function (txt) {
          btn.disabled = false;
          if (txt) return salinTeks(txt, 'SQL gabungan disalin! Tempel & klik Run di SQL Editor Supabase pusat.');
        });
      });
    });
    var toggleSql = panel.querySelector('[data-dp-toggle-sql]');
    if (toggleSql) toggleSql.addEventListener('click', function () {
      state.sqlPreview = !state.sqlPreview;
      if (state.sqlPreview && !state.sqlText) {
        muatSqlGabungan().then(render);
      } else {
        render();
      }
    });
    var sqlRecheck = panel.querySelector('[data-dp-sql-recheck]');
    if (sqlRecheck) sqlRecheck.addEventListener('click', function () {
      state.chatTersedia = null;
      state.referralTersedia = null;
      state.maintTersedia = null;
      muatData().then(function () {
        if (state.chatTersedia && state.maintTersedia && state.referralTersedia) {
          toast('Chat, Referral & Maintenance sudah aktif sempurna!');
        } else if (state.chatTersedia) {
          toast('Chat sudah aktif! Sebagian tabel tambahan belum terdeteksi.');
        } else {
          toast('Tabel chat belum ditemukan di Supabase pusat. Pastikan SQL sudah di-Run.');
        }
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-copy-ref]'), function (btn) {
      btn.addEventListener('click', function () {
        salinTeks(btn.dataset.dpCopyRef, 'Kode referral ' + btn.dataset.dpCopyRef + ' disalin.');
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-open-maint]'), function (btn) {
      btn.addEventListener('click', function () {
        state.detailId = null;
        state.aksesId = null;
        state.tab = 'maintenance';
        state.maintShopId = btn.dataset.dpOpenMaint;
        render();
        w.scrollTo(0, 0);
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-maint-open]'), function (btn) {
      btn.addEventListener('click', function () {
        state.maintShopId = btn.dataset.dpMaintOpen;
        render();
        w.scrollTo(0, 0);
      });
    });
    var maintBack = panel.querySelector('[data-dp-maint-back]');
    if (maintBack) maintBack.addEventListener('click', function () {
      state.maintShopId = null;
      render();
    });
    var maintCari = panel.querySelector('#dpMaintCari');
    if (maintCari) maintCari.addEventListener('input', function () {
      state.maintCari = maintCari.value;
      var pos = maintCari.selectionStart;
      render();
      var baru = panel.querySelector('#dpMaintCari');
      if (baru) { baru.focus(); try { baru.setSelectionRange(pos, pos); } catch (e) {} }
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-maint-filter]'), function (btn) {
      btn.addEventListener('click', function () {
        state.maintFilter = btn.dataset.dpMaintFilter;
        render();
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-maint-save]'), function (btn) {
      btn.addEventListener('click', function () {
        var shopId = btn.dataset.dpMaintSave;
        var st = panel.querySelector('#dpMaintSubStatus');
        var tempo = panel.querySelector('#dpMaintTempo');
        var issue = panel.querySelector('#dpMaintIssue');
        var note = panel.querySelector('#dpMaintNote');
        btn.disabled = true;
        btn.textContent = 'Menyimpan...';
        rpc('admin_maintenance_update_account', {
          p_shop: shopId,
          p_status: st ? st.value : null,
          p_jatuh_tempo: (tempo && tempo.value) ? tempo.value : null,
          p_note: note ? note.value : '',
          p_issue_status: issue ? issue.value : 'normal'
        }).then(function () {
          toast('Perubahan maintenance tersimpan.');
          return muatData();
        }).catch(function (e) {
          btn.disabled = false;
          btn.textContent = 'Simpan Perubahan Maintenance';
          toast((e && e.message) || 'Gagal menyimpan maintenance.');
        });
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-ref-save]'), function (btn) {
      btn.addEventListener('click', function () {
        var shopId = btn.dataset.dpRefSave;
        var sel = panel.querySelector('#dpRefSelect');
        var referrerId = (sel && sel.value) ? sel.value : null;
        btn.disabled = true;
        btn.textContent = 'Menyimpan...';
        rpc('admin_set_referral', {
          p_referred_shop: shopId,
          p_referrer_shop: referrerId,
          p_source: 'manual'
        }).then(function () {
          toast(referrerId ? 'Relasi pengajak referral disimpan.' : 'Relasi pengajak referral dilepas.');
          return muatData();
        }).catch(function (e) {
          btn.disabled = false;
          btn.textContent = 'Simpan Relasi Pengajak';
          toast((e && e.message) || 'Gagal menyimpan referral.');
        });
      });
    });
    var jalankanResetPin = function (btn, shopId, wa, pin, label) {
      var t = state.teknisi.filter(function (x) { return x.id === shopId; })[0] || { id: shopId, whatsapp: wa };
      var normWa = normalWa(wa) || wa;
      if (!normWa) { toast('Nomor WA teknisi tidak valid.'); return; }
      var teksLama = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Memproses...';
      passwordDariPin(normWa, pin).then(function (pw) {
        return rpc('admin_reset_pin', { p_shop: shopId, p_password_turunan: pw });
      }).then(function () {
        if (state.maintTersedia !== false) {
          rpc('admin_log_maintenance_event', {
            p_shop: shopId,
            p_action: 'reset_pin',
            p_summary: label + ' oleh admin'
          }).catch(function () {});
        }
        toast('PIN teknisi berhasil diperbarui.');
        tampilkanModalPin(t, pin, label);
        return muatData();
      }).catch(function (e) {
        btn.disabled = false;
        btn.textContent = teksLama;
        toast((e && e.message) || 'Gagal mereset PIN teknisi.');
      });
    };
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-maint-reset-custom]'), function (btn) {
      btn.addEventListener('click', function () {
        var p1 = panel.querySelector('#dpMaintPinNew');
        var p2 = panel.querySelector('#dpMaintPinConf');
        var v1 = p1 ? String(p1.value || '').trim() : '';
        var v2 = p2 ? String(p2.value || '').trim() : '';
        var err = validasiPinBaru(v1);
        if (err) { toast(err); if (p1) p1.focus(); return; }
        if (v1 !== v2) { toast('Konfirmasi PIN baru tidak cocok.'); if (p2) p2.focus(); return; }
        if (!w.confirm('Ubah PIN login teknisi sesuai permintaan yang sudah diverifikasi lewat WA?')) return;
        if (p1) p1.value = '';
        if (p2) p2.value = '';
        jalankanResetPin(btn, btn.dataset.dpMaintResetCustom, btn.dataset.wa, v1, 'PIN Baru Teknisi Disimpan');
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-maint-reset-rand]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Buat PIN sementara acak 6 digit untuk teknisi ini?')) return;
        jalankanResetPin(btn, btn.dataset.dpMaintResetRand, btn.dataset.wa, pinSementara(), 'PIN Sementara Dibuat');
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-verifikasi-otp]'), function (btn) {
      btn.addEventListener('click', function () {
        var input = panel.querySelector('#dpOtpKode');
        var kode = input ? String(input.value || '').replace(/\D/g, '') : '';
        if (kode.length !== 6) {
          toast('Masukkan kode 6 digit dari WA teknisi dulu.');
          if (input) input.focus();
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Memproses...';
        rpc('admin_verifikasi_otp', { p_shop: btn.dataset.dpVerifikasiOtp, p_kode: kode })
          .then(function (h) {
            if (h && h.ok) {
              toast('Terverifikasi via OTP. Pelanggan ke-' + h.urutan_pelanggan + ', ' +
                rp(h.harga_bulanan) + '/bulan, jatuh tempo ' + formatTanggal(h.jatuh_tempo) + '.');
              state.detailId = null;
              return muatData();
            }
            btn.disabled = false;
            btn.textContent = 'Verifikasi Kode OTP';
            toast((h && h.pesan) || 'Kode tidak cocok.');
          }).catch(function (e) {
            btn.disabled = false;
            btn.textContent = 'Verifikasi Kode OTP';
            toast((e && e.message) || 'Gagal verifikasi OTP.');
          });
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-verifikasi]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Verifikasi manual tanpa kode OTP. Sudah pastikan nomor WA ini benar milik teknisi (mis. datang langsung)?')) return;
        jalankanAksi(btn, rpc('admin_verifikasi_toko', { p_shop: btn.dataset.dpVerifikasi }),
          function (h) {
            return 'Terverifikasi manual. Pelanggan ke-' + h.urutan_pelanggan + ', ' +
              rp(h.harga_bulanan) + '/bulan, jatuh tempo ' + formatTanggal(h.jatuh_tempo) + '.';
          });
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-tolak]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Tolak dan hapus pendaftaran ini? Akun terhapus, tetapi riwayat trial nomor WA ini tetap tercatat (tidak dapat trial baru).')) return;
        jalankanAksi(btn, rpc('admin_hapus_akun', { p_shop: btn.dataset.dpTolak }),
          'Pendaftaran ditolak dan dihapus.');
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-konfirmasi]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Sudah cek pembayaran masuk? Konfirmasi menambah kuota 30 hari & memproses bonus referral bila memenuhi syarat.')) return;
        var shopCtx = state.teknisi.filter(function (x) {
          return x.klaimPending && x.klaimPending.id === btn.dataset.dpKonfirmasi;
        })[0] || null;
        jalankanAksi(btn, rpc('admin_confirm_payment', { p_claim: btn.dataset.dpKonfirmasi })
          .then(function (hasil) {
            var catat = catatPemasukanSewa(hasil);
            hasil._catat = catat;
            if (state.referralTersedia === true && shopCtx) {
              return rpc('admin_process_referral_bonus', {
                p_shop: shopCtx.id,
                p_payment_id: (hasil && hasil.payment_id) || null
              }).then(function (refRes) {
                hasil._referral = refRes;
                return hasil;
              }).catch(function () { return hasil; });
            }
            return hasil;
          }), function (h) {
            var base;
            if (h._catat && h._catat.skipped && h._catat.reason === 'bonus_gratis') {
              base = 'Terkonfirmasi sebagai bonus gratis Rp0 (tidak masuk Cashflow & Dana Bank 5%+5%).';
            } else if (h._catat && h._catat.duplicate) {
              base = 'Sudah terkonfirmasi sebelumnya, pemasukan tidak dobel.';
            } else {
              base = 'Terkonfirmasi. Pemasukan Jasa Sewa Aplikasi tercatat, Dana Kas 5%+5% masuk.';
            }
            if (h._referral && h._referral.rewarded) {
              base += ' Bonus referral +' + (h._referral.bonus_days || 30) + ' hr gratis cair untuk ' + (h._referral.referrer_name || 'pengajak') + ' (Rp0 Cashflow).';
            }
            return base;
          });
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-reset-pin]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Sudah verifikasi manual bahwa yang meminta reset adalah pemilik nomor WA ini?')) return;
        jalankanResetPin(btn, btn.dataset.dpResetPin, btn.dataset.wa, pinSementara(), 'PIN Sementara Dibuat');
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-hapus]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Hapus akun dan SEMUA data teknisi ini dari server? Tidak bisa dibatalkan.')) return;
        jalankanAksi(btn, rpc('admin_hapus_akun', { p_shop: btn.dataset.dpHapus }),
          'Akun dan data teknisi terhapus dari server.');
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-akses]'), function (btn) {
      btn.addEventListener('click', function () {
        state.aksesId = btn.dataset.dpAkses;
        render();
        w.scrollTo(0, 0);
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-akses-batal]'), function (btn) {
      btn.addEventListener('click', function () {
        state.aksesId = null;
        render();
      });
    });
    var mata = panel.querySelector('#dpPinMata');
    if (mata) mata.addEventListener('click', function () {
      var i = panel.querySelector('#dpPinTeknisi');
      if (!i) return;
      i.type = i.type === 'password' ? 'text' : 'password';
      mata.textContent = i.type === 'password' ? '👁' : '🙈';
      i.focus();
    });
    var masukBtn = panel.querySelector('#dpMasukDukungan');
    if (masukBtn) {
      var cobaMasuk = function () {
        var t = state.teknisi.filter(function (x) { return x.id === state.aksesId; })[0];
        var i = panel.querySelector('#dpPinTeknisi');
        if (!t || !i) return;
        var pin = i.value;
        i.value = '';
        masukBtn.disabled = true;
        masukBtn.textContent = 'Memproses...';
        masukDukungan(t, pin).then(function (berhasil) {
          pin = '';
          if (!berhasil) render();
        });
      };
      masukBtn.addEventListener('click', cobaMasuk);
      var pinField = panel.querySelector('#dpPinTeknisi');
      if (pinField) pinField.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') cobaMasuk();
      });
    }
    var keluarBtn = panel.querySelector('#dpKeluarDukungan');
    if (keluarBtn) keluarBtn.addEventListener('click', function () {
      keluarBtn.disabled = true;
      keluarBtn.textContent = 'Keluar...';
      keluarDukungan();
    });
    var muatUlangBtn = panel.querySelector('#dpMuatUlangDukungan');
    if (muatUlangBtn) muatUlangBtn.addEventListener('click', function () {
      muatDataDukungan();
    });
  }

  function refreshBadge() {
    updateMenuBadge();
    if (!state.admin) return;
    if (state.chatTersedia === false) return;
    muatRingkasanChat().then(updateMenuBadge);
  }
  function onShow() {
    if (!state.siap) { state.siap = true; }
    muatDukungan().then(function (d) {
      if (d && !state.dukunganData) muatDataDukungan();
      return muatData();
    });
  }
  function init() {
    if (w.addEventListener) {
      w.addEventListener('focus', function () {
        if (state.admin && state.chatTersedia === true) {
          muatRingkasanChat().then(function () {
            if (state.tab === 'pesan' && state.chatShopId) muatThreadChat(state.chatShopId);
          });
        }
      });
      w.addEventListener('online', function () {
        if (state.admin && state.chatTersedia === true) sambungRealtimeChat();
      });
    }
  }

  w.DaftarPantauUI = {
    init: init,
    onShow: onShow,
    refreshBadge: refreshBadge,
    gantiPinServer: gantiPinServer,
    _statusTeknisi: statusTeknisi,
    _test: {
      bacaSesi: bacaSesi, simpanSesi: simpanSesi, segarkanSesi: segarkanSesi,
      pastikanAdmin: pastikanAdmin, muatData: muatData, renderGate: renderGate,
      sesiDariPin: sesiDariPin, muatSesi: muatSesi,
      masukDukungan: masukDukungan, keluarDukungan: keluarDukungan,
      muatDukungan: muatDukungan, render: render,
      dukungan: function () { return dukunganMemori; },
      statusSesiAdmin: function () { return statusSesiAdmin; },
      sesiDiingatAdmin: function () { return sesiDiingatAdmin; },
      profilDiingat: profilDiingat,
      SESSION_KEY: SESSION_KEY, DUKUNGAN_KEY: DUKUNGAN_KEY,
      hitungOmzetDanTempo: hitungOmzetDanTempo,
      ringkasan: ringkasan, tersaring: tersaring, badgeStatus: badgeStatus, isInternal: isInternal,
      linkPengingatWa: linkPengingatWa,
      previewPesanTerakhir: previewPesanTerakhir,
      updateMenuBadge: updateMenuBadge,
      isChatMissingError: isChatMissingError,
      kodeReferralLokal: kodeReferralLokal,
      validasiPinBaru: validasiPinBaru,
      infoReferral: infoReferral,
      hitungIssueMaintenance: hitungIssueMaintenance,
      catatPemasukanSewa: catatPemasukanSewa,
      daftarBulanOmzet: daftarBulanOmzet,
      formatBulanLabel: formatBulanLabel
    },
    _hariAntara: hariAntara,
    _state: state
  };
})(typeof window !== 'undefined' ? window : globalThis);
