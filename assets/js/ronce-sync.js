/* ===================================================================
   ronce-sync.js — Sinkronisasi data Kalkulator Ronce antar perangkat.

   KENAPA PERLU: data Ronce (daftar mitra, tugas, komisi) dulu HANYA
   tersimpan di localStorage perangkat owner. Akibatnya link akses mitra
   (?m=ID) tidak mengenali ID mitra di HP mitra (perangkat baru) — mitra
   mendarat di beranda Project Nava, bukan di Kalkulator Garapan.

   TRANSPORT: tabel `vault` Supabase, kunci `ronce_data`
   (w.Supa.vaultPut / w.Supa.vaultGet). Satu dokumen berisi seluruh data
   Ronce + stempel `updatedAt` + tombstone `hapus` supaya penghapusan
   tidak "hidup lagi" saat digabung.

   ATURAN:
   - Data lokal tetap sumber kebenaran; kalau jaringan mati, aplikasi jalan
     seperti biasa dan tarikan berikutnya menyusul.
   - Gabung (merge) per-item berdasarkan id + stempel waktu item, jadi
     perubahan owner (tugas baru) dan mitra (lapor selesai, pengajuan
     pembayaran) TIDAK saling menimpa.
   - Tarik otomatis: saat mulai, tiap 15 detik, saat aplikasi kembali aktif
     (visibilitychange/focus), dan saat localStorage berubah (storage).
   =================================================================== */
(function (w) {
  'use strict';

  var KEY = 'ronce_data';
  var PULL_MS = 30000;   // tarik tiap 30 detik
  var GAP = 1500;        // jeda minimum antar kiriman

  var timer = null, sedangKirim = false, sedangTarik = false, terakhirKirim = 0, terakhirTarik = 0;

  function R() { return w.Ronce; }
  function siap() {
    return !!(R() && typeof R()._doc === 'function' && typeof R()._gabung === 'function' &&
              w.Supa && typeof w.Supa.vaultGet === 'function' && typeof w.Supa.vaultPut === 'function');
  }

  var terakhirRemote = null;

  /* Tarik dokumen dari server lalu gabung ke data lokal.
     diam=true memakai jeda minimal 3 detik; false memaksa tarik sekarang. */
  function boleh() {
    // Alur mitra (?m=) tetap jalan tanpa sesi pemilik (batas dicatat
    // di gerbang-pin.js); mode pemilik menunggu gerbang terbuka.
    return !w.Gate || w.Gate.mode() === 'mitra' || w.Gate.isReady();
  }
  function tarik(diam) {
    if (!boleh()) return Promise.resolve({ ok: false, gated: true });
    if (!siap() || sedangTarik) return Promise.resolve(false);
    if (diam && (Date.now() - terakhirTarik) < 3000) return Promise.resolve(false);
    sedangTarik = true;
    terakhirTarik = Date.now();
    return w.Supa.vaultGet(KEY).then(function (hasil) {
      sedangTarik = false;
      if (!hasil || !hasil.ok) {
        return { ok: false, remote: terakhirRemote, changed: false, err: (hasil && hasil.err) || 'gagal' };
      }
      var jauh = hasil.found ? hasil.isi : null;
      if (!jauh) {
        terakhirRemote = null;
        return { ok: true, remote: null, changed: false };
      }
      if (typeof jauh === 'string') {
        try { jauh = JSON.parse(jauh); } catch (e) { return { ok: false, remote: null, changed: false }; }
      }
      terakhirRemote = jauh;
      var berubah = R()._gabung(jauh);
      if (berubah) R()._refresh();
      return { ok: true, remote: jauh, changed: berubah };
    }).catch(function () {
      sedangTarik = false;
      return { ok: false, remote: terakhirRemote, changed: false };
    });
  }

  function punyaDataRonce(d) {
    if (!d || typeof d !== 'object') return false;
    var tasksLen = Array.isArray(d.tasks) ? d.tasks.length : 0;
    var depSaldo = (d.deposit && Number(d.deposit.saldo)) || 0;
    var depHist = (d.deposit && Array.isArray(d.deposit.riwayat)) ? d.deposit.riwayat.length : 0;
    return tasksLen > 0 || depSaldo > 0 || depHist > 0;
  }

  function amanUntukKirim(lokal, remote) {
    if (!lokal || typeof lokal !== 'object') return false;
    if (!remote || typeof remote !== 'object') return true;
    var rTasks = Array.isArray(remote.tasks) ? remote.tasks.length : 0;
    var lTasks = Array.isArray(lokal.tasks) ? lokal.tasks.length : 0;
    // Jangan pernah menimpa server yang punya tasks dengan dokumen lokal kosong
    // (kecuali memang tercatat di tombstone hapus.tasks).
    if (rTasks > 0 && lTasks === 0) {
      var hapusIds = {};
      ((lokal.hapus && Array.isArray(lokal.hapus.tasks)) ? lokal.hapus.tasks : []).forEach(function (x) {
        hapusIds[String(x && x.id ? x.id : x)] = true;
      });
      var semuaTerhapus = remote.tasks.every(function (t) { return t && hapusIds[String(t.id)]; });
      if (!semuaTerhapus) return false;
    }
    var rDep = (remote.deposit && Number(remote.deposit.saldo)) || 0;
    var lDep = (lokal.deposit && Number(lokal.deposit.saldo)) || 0;
    var rDepH = (remote.deposit && Array.isArray(remote.deposit.riwayat)) ? remote.deposit.riwayat.length : 0;
    var lDepH = (lokal.deposit && Array.isArray(lokal.deposit.riwayat)) ? lokal.deposit.riwayat.length : 0;
    if ((rDep > 0 || rDepH > 0) && lDep === 0 && lDepH === 0) return false;
    return true;
  }

  /* Kirim data lokal ke server. Tarik+gabung paksa dulu supaya kiriman dari
     perangkat lain tidak tertimpa, dan blokir jika tarikan gagal. */
  function kirim() {
    if (!boleh() || !siap() || sedangKirim) return;
    var tunggu = GAP - (Date.now() - terakhirKirim);
    if (tunggu > 0) {
      w.clearTimeout(kirim._t);
      kirim._t = w.setTimeout(function () { sedangKirim = false; kirim(); }, tunggu + 50);
      return;
    }
    sedangKirim = true;
    terakhirKirim = Date.now();
    tarik(false).then(function (hasil) {
      if (!hasil || hasil.ok === false) {
        sedangKirim = false;
        return;
      }
      var lokal = R()._doc();
      lokal._vClean2026 = true;
      if (!amanUntukKirim(lokal, hasil.remote)) {
        console.warn('[RonceSync] Batal kirim: mencegah penimpaan data server dengan data lokal kosong.');
        sedangKirim = false;
        return;
      }
      var bersih = JSON.parse(JSON.stringify(lokal));
      (bersih.users || []).forEach(function (u) { delete u.pin; });
      return w.Supa.vaultPut(KEY, bersih);
    }).then(function () {
      sedangKirim = false;
    }).catch(function () { sedangKirim = false; });
  }

  function mulai() {
    if (!boleh()) {
      if (w.Gate && w.Gate.mode() === 'pemilik') {
        w.Gate.whenReady().then(function () { mulai(); });
      }
      return;
    }
    if (!siap()) return;
    /* Tarik dulu. Hanya kirim saat awal bila server kosong atau data lokal
       punya isi lebih baru/lengkap — browser baru yang kosong tidak lagi
       menimpa server. */
    tarik(false).then(function (hasil) {
      if (!hasil || hasil.ok === false) return;
      var lokal = R()._doc();
      if (!hasil.remote && punyaDataRonce(lokal)) {
        kirim();
      } else if (hasil.remote && amanUntukKirim(lokal, hasil.remote) &&
                 String(lokal.updatedAt || '') > String(hasil.remote.updatedAt || '')) {
        kirim();
      }
    });
    if (timer) w.clearInterval(timer);
    timer = w.setInterval(function () { if (!w.document.hidden) tarik(true); }, PULL_MS);
    w.document.addEventListener('visibilitychange', function () {
      if (!w.document.hidden) tarik(true);
    });
    w.addEventListener('focus', function () { tarik(true); });
    w.addEventListener('storage', function (e) {
      if (e && e.key && String(e.key).indexOf('nava_ronce') === 0) {
        try { R()._muat(); } catch (err) {}
        R()._refresh();
      }
    });
  }

  w.RonceSync = { mulai: mulai, tarik: tarik, kirim: kirim };
})(window);
