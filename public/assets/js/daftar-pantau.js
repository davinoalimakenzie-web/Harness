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
   AppLock ikut mengganti hash PIN server. */
(function (w) {
  'use strict';

  var URL_PUSAT = 'https://umqkeugyafavgjcotlrd.supabase.co';
  var PUBLISHABLE_KEY = 'sb_publishable_LOySmdlPVBpzFMQ8z5iyYQ_IIrcHrdG';
  var SESSION_KEY = 'daftar-pantau:v1:session-enc';
  var SESSION_KEY_LAMA = 'daftar-pantau:v1:session';   // plaintext lama: dimigrasi lalu dihapus
  var sesiMemori = null;
  var statusSesiAdmin = 'belum-dicoba'; // aktif|belum-aktif|ditolak|jaringan|perlu-pin
  var APP_PUSAT = 'https://aplikasi-pusat-teknisi.vercel.app';

  var state = {
    siap: false,
    memuat: false,
    admin: null,
    hariServer: null,
    teknisi: [],
    cari: '',
    filter: 'semua',
    detailId: null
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
  function pesanError(data, status) {
    var mentah = String((data && (data.msg || data.message || data.error_description || data.error)) || '');
    var rendah = mentah.toLowerCase();
    if (rendah.indexOf('invalid login credentials') >= 0) return 'Sesi admin ditolak server.';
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
    if (opts.auth !== false && sesi && sesi.access_token) {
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
          var err = new Error(pesanError(data, res.status));
          err.status = res.status;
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
  function sesiDariPin() {
    var pin = pinMemori();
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
      return !!res.ok;
    }).catch(function () { return false; });
  }
  function pastikanAdmin() {
    function cekProfil() {
      return profilSaya().then(function (profil) {
        if (!profil || !profil.is_admin) {
          simpanSesi(null);
          statusSesiAdmin = 'ditolak';
          throw new Error('Sesi server bukan admin pusat. Daftar Pantau khusus admin pusat.');
        }
        state.admin = profil;
        statusSesiAdmin = 'aktif';
        return profil;
      });
    }
    return segarkanSesi().then(function (sesi) {
      if (sesi) {
        return cekProfil().catch(function (err) {
          if (!err || (err.status !== 401 && err.status !== 403)) throw err;
          return segarkanSesi(true).then(function (baru) {
            if (baru) return cekProfil();
            return sesiDariPin().then(function (dariPin) {
              return dariPin ? cekProfil() : null;
            });
          });
        });
      }
      return sesiDariPin().then(function (dariPin) {
        return dariPin ? cekProfil() : null;
      });
    });
  }

  /* ---------- Data teknisi ---------- */
  function statusTeknisi(t) {
    var sub = t.subscription || {};
    if (t.verifikasi_status === 'menunggu' || sub.status === 'menunggu_verifikasi') {
      return { kode: 'menunggu', label: 'Menunggu verifikasi', kelas: 'menunggu' };
    }
    if (t.verifikasi_status === 'ditolak') {
      return { kode: 'terkunci', label: 'Ditolak', kelas: 'terkunci' };
    }
    var sisa = hariAntara(state.hariServer || hariIniWib(), tanggalSaja(sub.jatuh_tempo));
    if (sub.status === 'berhenti' || (sisa != null && sisa < -7)) {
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
    if (!sub.jatuh_tempo || statusTeknisi(t).kode === 'menunggu') return 'Trial belum jalan';
    var sisa = hariAntara(state.hariServer || hariIniWib(), tanggalSaja(sub.jatuh_tempo));
    if (sisa == null) return '-';
    if (sisa > 0) return sisa + ' hari lagi';
    if (sisa === 0) return 'Jatuh tempo hari ini';
    if (sisa >= -7) return 'Lewat ' + Math.abs(sisa) + ' hari, masa tenggang';
    return 'Lewat ' + Math.abs(sisa) + ' hari';
  }
  function muatData() {
    if (state.memuat) return Promise.resolve();
    state.memuat = true;
    render();
    return pastikanAdmin().then(function (admin) {
      if (!admin) { state.teknisi = []; return null; }
      return Promise.all([
        request('/rest/v1/shops?select=id,owner_id,nama_aplikasi,nama_teknisi,alamat_kota,whatsapp,verifikasi_status,urutan_pelanggan,hapus_diminta_pada,created_at&order=created_at.asc'),
        request('/rest/v1/subscriptions?select=shop_id,status,mulai_pada,jatuh_tempo,harga_bulanan,updated_at'),
        request('/rest/v1/payment_claims?select=id,shop_id,jumlah,status,created_at,confirmed_at&order=created_at.desc'),
        request('/rest/v1/subscription_payments?select=id,shop_id,jumlah,dibayar_pada,catatan&order=dibayar_pada.desc'),
        request('/rest/v1/rpc/server_today', { method: 'POST', body: {} }).catch(function () { return null; })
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
          if (!bayarPerToko[p.shop_id]) bayarPerToko[p.shop_id] = p;
        });
        state.hariServer = tanggalSaja(r[4]) || hariIniWib();
        state.teknisi = shops.map(function (shop) {
          var klaim = klaimPerToko[shop.id] || [];
          var pending = klaim.filter(function (k) { return k.status === 'pending'; })[0] || null;
          var terakhirKlaim = klaim[0] || null;
          var pembayaran = bayarPerToko[shop.id] || null;
          if (!pembayaran && terakhirKlaim && terakhirKlaim.status === 'confirmed') {
            pembayaran = {
              jumlah: terakhirKlaim.jumlah,
              dibayar_pada: terakhirKlaim.confirmed_at || terakhirKlaim.created_at
            };
          }
          return Object.assign({}, shop, {
            subscription: subs[shop.id] || null,
            klaimPending: pending,
            pembayaranTerakhir: pembayaran
          });
        }).sort(function (a, b) {
          var urut = { menunggu: 0, terkunci: 1, trial: 2, aktif: 3 };
          var sa = statusTeknisi(a).kode;
          var sb = statusTeknisi(b).kode;
          if ((a.klaimPending ? 0 : 1) !== (b.klaimPending ? 0 : 1)) {
            return (a.klaimPending ? 0 : 1) - (b.klaimPending ? 0 : 1);
          }
          if (urut[sa] !== urut[sb]) return urut[sa] - urut[sb];
          return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        });
      });
    }).catch(function (e) {
      state.admin = null;
      state.teknisi = [];
      state.error = (e && e.message) || 'Gagal memuat Daftar Pantau.';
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
    if (!w.Store || !w.Store.Tx || typeof w.Store.Tx.create !== 'function') return null;
    if (w.Store.Groups && w.Store.Groups.addGroup &&
        !(w.Store.Groups.of && w.Store.Groups.of('in', 'Jasa Sewa Aplikasi'))) {
      w.Store.Groups.addGroup('in', 'Jasa Sewa Aplikasi');
    }
    return w.Store.Tx.create({
      type: 'in',
      group: 'Jasa Sewa Aplikasi',
      amount: Number(hasil.jumlah) || 0,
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

  /* ---------- Tampilan ---------- */
  function ringkasan() {
    var n = { total: state.teknisi.length, menunggu: 0, trial: 0, aktif: 0, terkunci: 0, pending: 0 };
    state.teknisi.forEach(function (t) {
      var kode = statusTeknisi(t).kode;
      if (n[kode] != null) n[kode]++;
      if (t.klaimPending) n.pending++;
    });
    return n;
  }
  function tersaring() {
    var q = state.cari.trim().toLowerCase();
    return state.teknisi.filter(function (t) {
      if (state.filter === 'pending' && !t.klaimPending) return false;
      if (state.filter !== 'semua' && state.filter !== 'pending' &&
          statusTeknisi(t).kode !== state.filter) return false;
      if (!q) return true;
      return [t.nama_teknisi, t.nama_aplikasi, t.whatsapp, t.alamat_kota]
        .join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function badgeStatus(t) {
    var s = statusTeknisi(t);
    return '<span class="dp-badge dp-' + s.kelas + '">' + esc(s.label) + '</span>';
  }
  function kartuTeknisi(t) {
    var sub = t.subscription || {};
    return '<button type="button" class="dp-card" data-dp-detail="' + esc(t.id) + '">' +
      '<span class="dp-card-top"><span class="dp-nama">' + esc(t.nama_teknisi || '-') + '</span>' +
      badgeStatus(t) + '</span>' +
      '<span class="dp-konter">' + esc(t.nama_aplikasi || 'Konter') + '</span>' +
      '<span class="dp-meta">WA ' + esc(t.whatsapp || '-') +
      (t.urutan_pelanggan ? ' · pelanggan ke-' + esc(t.urutan_pelanggan) : '') + '</span>' +
      '<span class="dp-meta">' + esc(sisaTeks(t)) +
      (sub.jatuh_tempo && statusTeknisi(t).kode !== 'menunggu'
        ? ' · jatuh tempo ' + esc(formatTanggal(sub.jatuh_tempo)) : '') +
      ' · ' + esc(rp(sub.harga_bulanan || 49000)) + '/bulan</span>' +
      (t.klaimPending
        ? '<span class="dp-alert">Klaim bayar pending ' + esc(rp(t.klaimPending.jumlah)) + '</span>' : '') +
      (t.hapus_diminta_pada
        ? '<span class="dp-alert dp-alert-danger">Mengajukan hapus akun</span>' : '') +
      '</button>';
  }
  function detailTeknisi(t) {
    var sub = t.subscription || {};
    var bayar = t.pembayaranTerakhir;
    var status = statusTeknisi(t);
    var aksi = '';
    if (status.kode === 'menunggu') {
      aksi += '<button type="button" class="btn primary block" data-dp-verifikasi="' + esc(t.id) +
        '">Verifikasi &amp; Mulai Trial</button>' +
        '<button type="button" class="btn ghost block" data-dp-tolak="' + esc(t.id) +
        '">Tolak &amp; Hapus Pendaftaran</button>';
    }
    if (t.klaimPending) {
      aksi += '<button type="button" class="btn primary block" data-dp-konfirmasi="' +
        esc(t.klaimPending.id) + '">Konfirmasi Bayar ' + esc(rp(t.klaimPending.jumlah)) +
        ' &amp; Tambah 30 Hari</button>';
    }
    if (status.kode !== 'menunggu') {
      aksi += '<button type="button" class="btn ghost block" data-dp-reset-pin="' + esc(t.id) +
        '" data-wa="' + esc(t.whatsapp || '') + '">Reset PIN (setelah verifikasi WA manual)</button>' +
        '<button type="button" class="btn ghost block dp-danger-btn" data-dp-hapus="' + esc(t.id) +
        '">Hapus Akun &amp; Data Teknisi</button>';
    }
    return '<div class="card dp-detail">' +
      '<button type="button" class="dp-back" data-dp-kembali>‹ Kembali ke daftar</button>' +
      '<div class="dp-card-top"><h3>' + esc(t.nama_teknisi || '-') + '</h3>' + badgeStatus(t) + '</div>' +
      '<p class="dp-konter">' + esc(t.nama_aplikasi || 'Konter') + '</p>' +
      '<dl class="dp-dl">' +
      '<div><dt>Nomor WA</dt><dd>' + esc(t.whatsapp || '-') + '</dd></div>' +
      '<div><dt>Kota</dt><dd>' + esc(t.alamat_kota || '-') + '</dd></div>' +
      '<div><dt>Urutan promo</dt><dd>' + (t.urutan_pelanggan ? 'Pelanggan ke-' + esc(t.urutan_pelanggan) : 'Belum terverifikasi') + '</dd></div>' +
      '<div><dt>Harga bulanan</dt><dd>' + esc(rp(sub.harga_bulanan || 49000)) + '</dd></div>' +
      '<div><dt>Mulai</dt><dd>' + esc(formatTanggal(sub.mulai_pada)) + '</dd></div>' +
      '<div><dt>Jatuh tempo</dt><dd>' + esc(formatTanggal(sub.jatuh_tempo)) + ' · ' + esc(sisaTeks(t)) + '</dd></div>' +
      '<div><dt>Pembayaran terakhir</dt><dd>' + (bayar
        ? esc(rp(bayar.jumlah)) + ' · ' + esc(formatTanggal(bayar.dibayar_pada))
        : 'Belum ada') + '</dd></div>' +
      '<div><dt>Klaim pending</dt><dd>' + (t.klaimPending
        ? esc(rp(t.klaimPending.jumlah)) + ' · ' + esc(formatTanggal(t.klaimPending.created_at))
        : 'Tidak ada') + '</dd></div>' +
      '<div><dt>Daftar</dt><dd>' + esc(formatTanggal(t.created_at)) + '</dd></div>' +
      '</dl>' +
      (t.hapus_diminta_pada
        ? '<p class="dp-alert dp-alert-danger">Teknisi mengajukan hapus akun pada ' +
          esc(formatTanggal(t.hapus_diminta_pada)) + '.</p>' : '') +
      (t.whatsapp
        ? '<a class="btn ghost block dp-wa" target="_blank" rel="noopener noreferrer" href="https://wa.me/' +
          esc(t.whatsapp) + '">Chat WA Teknisi</a>' : '') +
      aksi +
      '<p class="hint">Aksi admin dijalankan server dengan sesi admin pusat. Verifikasi memulai trial 14 hari dan menentukan harga promo. Konfirmasi bayar mencatat pemasukan Jasa Sewa Aplikasi di Cashflow Alima ini tanpa dobel.</p>' +
      '</div>';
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
      judul = 'Buka dengan PIN';
      isi = 'Daftar Pantau memakai PIN Cashflow Alima yang sama, tanpa akun dan password tambahan. ' +
        'Ketuk tombol di bawah lalu masukkan PIN sekali untuk membuka sesi admin terenkripsi.';
      tombol = '<button type="button" class="btn primary block" id="dpPinBtn">Masukkan PIN</button>';
    } else if (statusSesiAdmin === 'belum-aktif') {
      judul = 'Sesi Admin Belum Diaktifkan Server';
      isi = 'Server belum mengaktifkan penerbitan sesi admin dari PIN (pin-unlock). ' +
        'Tidak ada yang perlu diisi di sini — Nava yang mengaktifkannya di server, ' +
        'sesudah itu Daftar Pantau langsung tampil sesudah PIN dibuka.';
      tombol = '<button type="button" class="btn primary block" id="dpRetryBtn">Coba Lagi</button>';
    } else if (statusSesiAdmin === 'ditolak') {
      judul = 'PIN Server Ditolak';
      isi = (pesan || state.error || 'Server menolak PIN untuk sesi admin.') +
        ' Sinkronisasi Daftar Pantau ditahan; Nava perlu menyamakan PIN server.';
      tombol = '<button type="button" class="btn primary block" id="dpRetryBtn">Coba Lagi</button>';
    } else {
      judul = 'Daftar Pantau';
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
      if (w.AppLock && typeof w.AppLock.verifyOwner === 'function') {
        w.AppLock.verifyOwner({
          title: 'PIN Daftar Pantau',
          subtitle: 'PIN yang sama dengan kunci Cashflow Alima'
        }).then(function (hasil) {
          if (hasil && hasil.ok) muatData();
        });
      }
    });
    var retryBtn = $('#dpRetryBtn');
    if (retryBtn) retryBtn.addEventListener('click', function () { muatData(); });
  }
  function render() {
    var panel = $('#daftarPantauPanel');
    if (!panel) return;
    if (state.memuat && !state.admin) {
      panel.innerHTML = '<div class="card"><p class="hint" style="margin-top:0">Membuka sesi admin dari PIN...</p></div>';
      return;
    }
    if (!state.admin) { renderGate(state.error || ''); return; }
    if (state.memuat) {
      panel.innerHTML = '<div class="card"><p class="hint" style="margin-top:0">Memuat daftar teknisi dari server pusat...</p></div>';
      return;
    }
    var detail = state.teknisi.filter(function (t) { return t.id === state.detailId; })[0];
    if (detail) {
      panel.innerHTML = detailTeknisi(detail);
      pasangAksi(panel);
      return;
    }
    var n = ringkasan();
    var daftar = tersaring();
    var filter = [
      ['semua', 'Semua ' + n.total],
      ['menunggu', 'Menunggu ' + n.menunggu],
      ['trial', 'Trial ' + n.trial],
      ['aktif', 'Aktif ' + n.aktif],
      ['terkunci', 'Terkunci ' + n.terkunci],
      ['pending', 'Klaim bayar ' + n.pending]
    ];
    panel.innerHTML =
      '<div class="dp-head">' +
      '<div><strong>' + n.total + ' teknisi terdaftar</strong>' +
      '<span>Tanggal server ' + esc(formatTanggal(state.hariServer || hariIniWib())) + '</span></div>' +
      '<button type="button" class="btn ghost" data-dp-refresh>↻ Muat ulang</button></div>' +
      '<div class="dp-summary">' +
      '<span><b>' + n.menunggu + '</b> menunggu</span>' +
      '<span><b>' + n.trial + '</b> trial</span>' +
      '<span><b>' + n.aktif + '</b> aktif</span>' +
      '<span><b>' + n.pending + '</b> klaim bayar</span></div>' +
      '<input id="dpCari" class="dp-input" type="search" placeholder="Cari nama teknisi, konter, atau WA" value="' +
      esc(state.cari) + '">' +
      '<div class="chips dp-filters">' + filter.map(function (f) {
        return '<button type="button" class="chip' + (state.filter === f[0] ? ' on' : '') +
          '" data-dp-filter="' + f[0] + '">' + esc(f[1]) + '</button>';
      }).join('') + '</div>' +
      (daftar.length
        ? '<div class="dp-list">' + daftar.map(kartuTeknisi).join('') + '</div>'
        : '<div class="card"><p class="hint" style="margin-top:0">' +
          (state.teknisi.length
            ? 'Tidak ada teknisi yang cocok dengan pencarian/filter ini.'
            : 'Belum ada teknisi terdaftar di server pusat.') + '</p></div>') +
      '<button type="button" class="btn ghost block" data-dp-logout>Cabut Sesi Admin di HP Ini</button>';
    var cari = $('#dpCari');
    cari.addEventListener('input', function () {
      state.cari = cari.value;
      var posisi = cari.selectionStart;
      render();
      var baru = $('#dpCari');
      if (baru) { baru.focus(); try { baru.setSelectionRange(posisi, posisi); } catch (e) {} }
    });
    pasangAksi(panel);
  }
  function pasangAksi(panel) {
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
      if (!w.confirm('Cabut sesi admin di HP ini? Daftar Pantau berikutnya dibuka lagi dengan PIN yang sama.')) return;
      request('/auth/v1/logout', { method: 'POST' }).catch(function () {}).then(function () {
        simpanSesi(null);
        statusSesiAdmin = 'perlu-pin';
        state.admin = null;
        state.teknisi = [];
        state.detailId = null;
        state.error = '';
        render();
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-verifikasi]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Sudah pastikan nomor WA ini benar milik teknisi? Verifikasi memulai trial 14 hari.')) return;
        jalankanAksi(btn, rpc('admin_verifikasi_toko', { p_shop: btn.dataset.dpVerifikasi }),
          function (h) {
            return 'Terverifikasi. Pelanggan ke-' + h.urutan_pelanggan + ', ' +
              rp(h.harga_bulanan) + '/bulan, trial sampai ' + formatTanggal(h.jatuh_tempo) + '.';
          });
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-tolak]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Tolak dan hapus pendaftaran ini? Nomor WA-nya bebas dipakai pemilik aslinya.')) return;
        jalankanAksi(btn, rpc('admin_hapus_akun', { p_shop: btn.dataset.dpTolak }),
          'Pendaftaran ditolak dan dihapus.');
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-konfirmasi]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Sudah cek pembayaran masuk? Konfirmasi menambah kuota 30 hari.')) return;
        jalankanAksi(btn, rpc('admin_confirm_payment', { p_claim: btn.dataset.dpKonfirmasi })
          .then(function (hasil) {
            var catat = catatPemasukanSewa(hasil);
            hasil._catat = catat;
            return hasil;
          }), function (h) {
            return h._catat && h._catat.duplicate
              ? 'Sudah terkonfirmasi sebelumnya, pemasukan tidak dobel.'
              : 'Terkonfirmasi. Pemasukan Jasa Sewa Aplikasi tercatat, Dana Kas 5%+5% masuk.';
          });
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-reset-pin]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Sudah verifikasi manual bahwa yang meminta reset adalah pemilik nomor WA ini?')) return;
        var pin = pinSementara();
        jalankanAksi(btn, passwordDariPin(btn.dataset.wa, pin).then(function (pw) {
          return rpc('admin_reset_pin', {
            p_shop: btn.dataset.dpResetPin,
            p_password_turunan: pw
          });
        }), function () {
          w.alert('PIN sementara teknisi: ' + pin +
            '\nSampaikan hanya ke nomor WA terdaftar. Teknisi wajib mengganti PIN saat masuk.');
          return 'PIN sementara dibuat.';
        });
      });
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-dp-hapus]'), function (btn) {
      btn.addEventListener('click', function () {
        if (!w.confirm('Hapus akun dan SEMUA data teknisi ini dari server? Tidak bisa dibatalkan.')) return;
        jalankanAksi(btn, rpc('admin_hapus_akun', { p_shop: btn.dataset.dpHapus }),
          'Akun dan data teknisi terhapus dari server.');
      });
    });
  }

  function onShow() {
    if (!state.siap) { state.siap = true; }
    muatData();
  }

  w.DaftarPantauUI = {
    init: function () {},
    onShow: onShow,
    gantiPinServer: gantiPinServer,
    _statusTeknisi: statusTeknisi,
    _test: {
      bacaSesi: bacaSesi, simpanSesi: simpanSesi, segarkanSesi: segarkanSesi,
      pastikanAdmin: pastikanAdmin, muatData: muatData, renderGate: renderGate,
      sesiDariPin: sesiDariPin, muatSesi: muatSesi,
      statusSesiAdmin: function () { return statusSesiAdmin; },
      SESSION_KEY: SESSION_KEY
    },
    _hariAntara: hariAntara,
    _state: state
  };
})(typeof window !== 'undefined' ? window : globalThis);
