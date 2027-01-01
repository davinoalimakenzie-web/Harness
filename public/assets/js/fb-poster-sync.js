/* ===================================================================
   fb-poster-sync.js — Sinkronisasi FB Auto-Poster via tabel vault.

   Mengikuti pola ronce-sync.js:
   - Tarik dokumen konfigurasi `fbposter_data` tiap 15 detik +
     saat aplikasi aktif kembali + saat localStorage berubah.
   - Tarik status daemon `fbposter_status` bersamaan supaya panel
     menampilkan status server & log tanpa perlu refresh manual.
   - Kirim: tarik+gabung dulu supaya perubahan daemon (runNow
     dimatikan, indeks poster/caption maju, postedToday) TIDAK
     tertimpa kiriman lokal.
   =================================================================== */
(function (w) {
  'use strict';

  var KEY = 'fbposter_data';
  var KEY_STATUS = 'fbposter_status';
  var PULL_MS = 30000;
  var GAP = 1500;

  var timer = null, sedangKirim = false, sedangTarik = false, terakhirKirim = 0, terakhirTarik = 0;

  function UI() { return w.FbPosterUI; }
  function siap() {
    return !!(UI() && typeof UI()._doc === 'function' && typeof UI()._gabung === 'function' &&
              w.Supa && typeof w.Supa.vaultGet === 'function' && typeof w.Supa.vaultPut === 'function');
  }

  function boleh() {
    // FB Auto-Poster modul pemilik: hanya sesudah gerbang terbuka.
    return !w.Gate || (w.Gate.mode() === 'pemilik' && w.Gate.isReady());
  }
  function tarik(diam) {
    if (!boleh()) return Promise.resolve({ ok: false, gated: true });
    if (!siap() || sedangTarik) return Promise.resolve({ ok: false, skipped: true });
    if (diam && (Date.now() - terakhirTarik) < 3000) return Promise.resolve({ ok: true, skipped: true });
    sedangTarik = true;
    terakhirTarik = Date.now();
    return w.Supa.vaultGet(KEY).then(function (hasil) {
      sedangTarik = false;
      if (!hasil || !hasil.ok) return { ok: false, err: (hasil && hasil.err) || 'gagal' };
      var jauh = hasil.found ? hasil.isi : null;
      if (!jauh) return tarikStatus().then(function () { return { ok: true, found: false }; });
      if (typeof jauh === 'string') {
        try { jauh = JSON.parse(jauh); } catch (e) { return { ok: false, err: 'data-cloud-rusak' }; }
      }
      var berubah = UI()._gabung(jauh);
      if (berubah) UI()._refresh();
      return tarikStatus().then(function () { return { ok: true, found: true }; });
    }).catch(function () { sedangTarik = false; return { ok: false, err: 'jaringan' }; });
  }

  function tarikStatus() {
    return w.Supa.vaultGet(KEY_STATUS).then(function (hasil) {
      var st = (hasil && hasil.ok && hasil.found) ? hasil.isi : null;
      if (st && typeof st === 'string') {
        try { st = JSON.parse(st); } catch (e) { st = null; }
      }
      if (st && UI()) UI()._setStatus(st);
      return !!st;
    }).catch(function () { return false; });
  }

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
      // Pull gagal = jangan push: origin kosong tidak boleh menimpa
      // konfigurasi fbposter_data di server. Penjaga kedua di
      // Supa.vaultPut (pull awal + nyaris kosong).
      if (!hasil || !hasil.ok) return false;
      var dokumen = JSON.parse(JSON.stringify(UI()._doc() || {}));
      (dokumen.accounts || []).forEach(function (a) {
        delete a.cookieStr; delete a.cookie; delete a.pass;
        delete a.password; delete a.email;
      });
      delete dokumen.cookieStr; delete dokumen.pass; delete dokumen.password;
      return w.Supa.vaultPut(KEY, dokumen);
    }).then(function () {
      sedangKirim = false;
    }).catch(function () { sedangKirim = false; });
  }

  function mulai() {
    if (!siap()) return;
    if (!boleh()) {
      if (w.Gate && w.Gate.mode() === 'pemilik') {
        w.Gate.whenReady().then(function () { mulai(); });
      }
      return;
    }
    tarik(false).then(function (hasil) {
      if (hasil && hasil.ok) kirim();
    });
    if (timer) w.clearInterval(timer);
    timer = w.setInterval(function () {
      if (!w.document.hidden && w.App && w.App.view === 'fbpp') tarik(true);
    }, PULL_MS);
    w.document.addEventListener('visibilitychange', function () {
      if (!w.document.hidden && w.App && w.App.view === 'fbpp') tarik(true);
    });
    w.addEventListener('focus', function () {
      if (w.App && w.App.view === 'fbpp') tarik(true);
    });
    w.addEventListener('storage', function (e) {
      if (e && e.key === 'nava_fbposter_v1') UI()._refresh();
    });
  }

  w.FbPosterSync = { mulai: mulai, tarik: tarik, kirim: kirim };
})(window);
