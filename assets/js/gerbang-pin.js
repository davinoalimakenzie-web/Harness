/* ===================================================================
   gerbang-pin.js — Gerbang fail-closed satu kesatuan PIN.

   Koreksi pemilik 27 Des 2026: Cashflow Alima dari awal masuk sudah
   pakai PIN; tidak ada email/password tambahan di mana pun, termasuk
   Daftar Pantau. Urutan membuka aplikasi utama (index.html):
   1. Overlay "memeriksa kunci" tampil sinkron (inline di index.html)
      sebelum data dirender; #app disembunyikan.
   2. Sesi diingat ruang (bridge /api/alima-session/status,
      remembered) -> langsung buka tanpa layar memeriksa dan tanpa
      PIN; proxy menyuntikkan Authorization, sync jalan, config
      diverifikasi di latar. PIN hanya bila sesi diingat
      habis/dicabut/tidak ada.
      Config kunci lokal aktif -> PIN/sidik jari dulu (offline).
      Cache status kunci ada -> langsung pad PIN server (config
      lokal tidak ada) atau buka (kunci nonaktif), verifikasi latar;
      tanpa skeleton memeriksa layar penuh.
      Origin yang belum pernah terverifikasi sama sekali -> tanya
      status kunci ke server (pin-unlock action=status, timeout 8
      detik); fetch gagal = tetap terkunci + Coba Lagi (fail-closed).
      ?t= tidak membuka aplikasi utama; ?m= hanya mode mitra
      terkunci di view Ronce.
   3. Sesudah PIN benar, PIN dari memori diteruskan ke pin-unlock
      server untuk menerbitkan sesi pemilik vault (dan Daftar Pantau
      melakukan hal yang sama ke proyek produk). Sesi disimpan
      terenkripsi kunci turunan PIN. Pemilik tidak mengetik apa pun
      selain PIN yang memang sudah ada.
   4. Baru sesudah itu data dirender + sync jalan, berlabel data
      lokal mungkin basi sampai merge pertama (sync.js).

   Bila pin-unlock server belum diaktifkan Nava: aplikasi tetap
   terbuka sesudah PIN lokal dan vault berjalan transisi seperti
   sebelumnya (status terlihat), supaya pemilik tidak terkunci dari
   aplikasinya sendiri. Bila server aktif tetapi PIN ditolak/sesi
   dicabut: data lokal tetap terbuka sesudah PIN lokal, tetapi sync
   vault ditahan fail-closed sampai PIN server beres.

   BATAS ALUR MITRA (dicatat, diketatkan tahap RLS berikutnya):
   mitra ronce/calc masih memakai vault anon ronce_data &
   calc_templates dengan PIN mitra lokal, persis seperti sebelumnya,
   supaya link mitra yang beredar tidak rusak. Jangan taruh data
   keuangan pemilik di dua kunci itu.
   =================================================================== */
(function (w) {
  'use strict';

  var mode = 'pemilik';
  var siap = false;
  var terkunciLagi = false;
  var janjiSiap = null;
  var penyelesaiSiap = null;
  var sudahJalan = false;

  function deteksiMitra() {
    try {
      var sp = (w.TG && w.TG.wa && w.TG.wa.initDataUnsafe)
        ? w.TG.wa.initDataUnsafe.start_param : '';
      if (sp && /^mitra_/i.test(String(sp))) return true;
      var qs = new URLSearchParams(w.location.search || '');
      if (qs.get('m')) return true;
    } catch (e) {}
    return false;
  }
  mode = deteksiMitra() ? 'mitra' : 'pemilik';

  function overlay() { return w.document.getElementById('gateOverlay'); }
  function sembunyikanOverlay() {
    var el = overlay();
    if (el) el.style.display = 'none';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function tampilkan(judul, pesan, tombol) {
    var el = overlay();
    if (!el) {
      el = w.document.createElement('div');
      el.id = 'gateOverlay';
      w.document.body.appendChild(el);
    }
    el.style.display = 'flex';
    el.innerHTML = '<div class="gate-card">' +
      '<div class="gate-brand">Cashflow Alima</div>' +
      '<h2 class="gate-title">' + esc(judul) + '</h2>' +
      '<p class="gate-sub">' + esc(pesan) + '</p>' +
      (tombol
        ? '<button type="button" class="gate-btn" id="gateRetryBtn">' + esc(tombol) + '</button>'
        : '<div class="gate-skeleton" aria-hidden="true"><span></span><span></span><span></span></div>') +
      '</div>';
    return el;
  }
  function tampilMemeriksa(pesan) {
    tampilkan('Memeriksa Kunci…',
      pesan || 'Memeriksa kunci aplikasi. Data belum ditampilkan.', null);
  }
  function tampilGagal(judul, pesan) {
    return new Promise(function (resolve) {
      var el = tampilkan(judul, pesan +
        ' Aplikasi tetap terkunci; data tidak ditampilkan dan tidak disinkronkan sampai pemeriksaan berhasil.',
        'Coba Lagi');
      var btn = el.querySelector('#gateRetryBtn');
      if (btn) btn.addEventListener('click', function () { resolve(); });
    });
  }
  function tampilPeringatan(judul, pesan) {
    return new Promise(function (resolve) {
      var el = tampilkan(judul, pesan, 'Lanjut — Data Lokal Saja');
      var btn = el.querySelector('#gateRetryBtn');
      if (btn) btn.addEventListener('click', function () { resolve(); });
    });
  }

  /* Coba sesi server dari PIN memori. Tidak mengunci pemilik dari
     data lokalnya: hasil ditolak/jaringan hanya menahan sync. */
  var janjiMintaPin = null;
  /* Sidik jari membuka aplikasi tetapi tidak mengisi PIN di memori,
     sehingga blob sesi server terenkripsi tidak bisa dibuka dan pull
     ditolak lokal selamanya berlabel basi (kejadian 28 Des 2026).
     Minta PIN sekali khusus sinkronisasi; batal = data lokal saja,
     badge basi bisa diketuk untuk meminta lagi. */
  function mintaPinSinkron() {
    if (janjiMintaPin) return janjiMintaPin;
    if (!w.AppLock) {
      return Promise.resolve({ ok: false, perluPin: true });
    }
    sembunyikanOverlay();
    var janjiPad;
    if (typeof w.AppLock.cfgLokalAktif === 'function' && w.AppLock.cfgLokalAktif() &&
        typeof w.AppLock.verifyOwner === 'function') {
      janjiPad = w.AppLock.verifyOwner({
        title: 'PIN untuk Sinkronisasi',
        subtitle: 'Masukkan PIN sekali agar data terbaru bisa ditarik dari server.',
        pinSaja: true,
        tanpaBatal: true
      }).then(function (hasil) {
        if (!hasil || !hasil.ok) return { ok: false, perluPin: true, dibatalkan: true };
        return w.Supa.sesiPin.pastikan();
      });
    } else if (typeof w.AppLock.verifyOwnerServer === 'function') {
      /* Config lokal tidak ada (ruang): PIN diverifikasi server. */
      var cache = (w.Supa.sesiPin.cacheStatusKunci && w.Supa.sesiPin.cacheStatusKunci()) || {};
      janjiPad = w.AppLock.verifyOwnerServer(function (pin) {
        return w.Supa.sesiPin.unlockDenganPin(pin).then(petakanHasilUnlock);
      }, {
        title: 'PIN untuk Sinkronisasi',
        subtitle: 'Masukkan PIN sekali agar data terbaru bisa ditarik dari server.',
        pinLength: cache.pinLength, tanpaBatal: true
      }).then(function (hasil) {
        if (hasil && hasil.ok) return { ok: true, status: 'aktif' };
        return { ok: false, perluPin: true, err: hasil && hasil.err, code: hasil && hasil.code };
      });
    } else {
      return Promise.resolve({ ok: false, perluPin: true });
    }
    janjiMintaPin = janjiPad.then(function (hasil) {
      janjiMintaPin = null;
      return hasil;
    }).catch(function (e) {
      janjiMintaPin = null;
      return { ok: false, perluPin: true, err: (e && e.message) || 'gagal-minta-pin' };
    });
    return janjiMintaPin;
  }
  /* Hasil unlockDenganPin -> keputusan pad PIN server: PIN salah/
     rate-limit tetap di pad; jaringan/belum-aktif keluar pad ke
     layar gagal fail-closed. */
  function petakanHasilUnlock(hasil) {
    if (hasil && hasil.ok) return { ok: true };
    if (hasil && (hasil.code === 401 || hasil.code === 403 || hasil.code === 429)) {
      return { ok: false, tetapDiPad: true, err: hasil.err || 'PIN salah', code: hasil.code };
    }
    if (hasil && hasil.belumAktif) {
      return { ok: false, belumAktif: true, err: hasil.err, code: hasil.code };
    }
    return { ok: false, jaringan: true, err: (hasil && hasil.err) || 'jaringan', code: hasil && hasil.code };
  }
  function cobaSesiServer(diam) {
    if (!w.Supa || !w.Supa.sesiPin) return Promise.resolve({ ok: false, status: 'belum-aktif' });
    if (!diam) tampilMemeriksa('Membuka sesi server dengan PIN…');
    return w.Supa.sesiPin.pastikan().then(function (hasil) {
      if (hasil.perluPin) return mintaPinSinkron();
      if (hasil.ok || hasil.status === 'belum-aktif') return hasil;
      if (hasil.status === 'ditolak') {
        return tampilPeringatan('PIN Server Ditolak',
          'PIN lokal benar, tetapi server menolak PIN untuk sesi sinkronisasi (' +
          (hasil.err || 'ditolak') + '). Data lokal tetap bisa dibuka; ' +
          'sinkronisasi vault ditahan sampai Nava menyamakan PIN server.')
          .then(function () { return hasil; });
      }
      if (hasil.status === 'jaringan') {
        return tampilPeringatan('Sinkronisasi Gagal Terhubung',
          'Sesi server tidak bisa dibuat (' + (hasil.err || 'jaringan') +
          (hasil.code ? ', HTTP ' + hasil.code : '') +
          '). Data lokal tetap bisa dibuka; ketuk badge kuning untuk coba lagi.')
          .then(function () { return hasil; });
      }
      return hasil;
    });
  }

  /* Config kunci cloud sesudah PIN/sesi: fetch gagal sesudah PIN
     lokal benar tidak mengunci data lokal, tetapi config yang lebih
     baru dan aktif wajib PIN-nya. Origin baru ditangani terpisah
     fail-closed di periksaOriginBaru(). */
  function periksaKunciCloud() {
    if (!w.AppLock || typeof w.AppLock.tarikConfigCloud !== 'function') {
      return Promise.resolve(true);
    }
    return w.AppLock.tarikConfigCloud().then(function (hasil) {
      if (hasil && hasil.ok && hasil.perluPin) {
        sembunyikanOverlay();
        return w.AppLock.tungguBuka().then(cobaSesiServer).then(function () { return true; });
      }
      return true;
    });
  }

  /* Verifikasi config di latar sesudah gerbang terbuka dari sesi
     diingat / cache nonaktif: aplikasi sudah tampil, sync jalan.
     Hanya PIN yang diganti di tempat lain (hash berubah dari hash
     lama yang ada) yang mengunci lagi; config pertama kali terbaca
     di origin ruang tidak mengunci pemilik yang sesinya diingat. */
  function verifikasiLatar(dariDiingat) {
    if (!w.Supa || !w.Supa.sesiPin) return;
    w.Supa.sesiPin.statusKunci().catch(function () { return null; });
    if (!w.AppLock || typeof w.AppLock.tarikConfigCloud !== 'function') return;
    w.AppLock.tarikConfigCloud().then(function (hasil) {
      if (!hasil || !hasil.ok || !hasil.perluPin) return null;
      if (dariDiingat && !hasil.hashBerubahDariLama) return null;
      sembunyikanOverlay();
      return w.AppLock.tungguBuka().then(function () { return cobaSesiServer(true); });
    }).catch(function () {});
  }

  function pesanGagalPeriksa(err) {
    if (err === 'timeout') {
      return 'Server tidak menjawab dalam 8 detik saat memeriksa kunci. ' +
        'Cek koneksi lalu coba lagi.';
    }
    return 'Server tidak bisa dihubungi untuk memeriksa kunci (' +
      (err || 'jaringan') + ').';
  }

  /* Pad PIN server langsung (tanpa skeleton memeriksa): PIN
     diverifikasi pin-unlock, sesi diterbitkan dan di ruang
     diingat proxy untuk masuk berikutnya. */
  function padPinServer(pinLength) {
    sembunyikanOverlay();
    return w.AppLock.verifyOwnerServer(function (pin) {
      return w.Supa.sesiPin.unlockDenganPin(pin).then(petakanHasilUnlock);
    }, {
      title: 'Cashflow Alima',
      subtitle: 'Masukkan PIN untuk membuka aplikasi',
      pinLength: pinLength, tanpaBatal: true
    }).then(function (hasil) {
      if (hasil && hasil.ok) {
        /* Config kunci dibaca di latar untuk idle-lock/pengaturan;
           data tidak menunggu fetch itu. */
        verifikasiLatar(true);
        return true;
      }
      if (hasil && hasil.belumAktif) return periksaOriginBaru();
      return tampilGagal('Tidak Bisa Memeriksa PIN',
        pesanGagalPeriksa(hasil && hasil.err))
        .then(function () { return padPinServer(pinLength); });
    });
  }

  /* Origin baru: status kunci wajib diketahui sebelum data tampil. */
  function periksaOriginBaru() {
    tampilMemeriksa('Memeriksa konfigurasi kunci di server…');
    if (!w.Supa || !w.Supa.sesiPin) {
      return tampilGagal('Server Belum Siap', 'Modul server belum termuat.')
        .then(periksaOriginBaru);
    }
    return w.Supa.sesiPin.statusKunci().then(function (status) {
      if (status.ok) {
        if (!status.enabled) {
          // Pemilik memilih kunci nonaktif: tidak ada PIN untuk
          // sesi server, sync berjalan transisi seperti sebelumnya.
          if (w.Supa.sesiPin._setStatus) w.Supa.sesiPin._setStatus('belum-aktif');
          return true;
        }
        // Kunci aktif di server: ambil config lalu PIN pad. Config
        // gagal dibaca bukan jalan buntu: PIN tetap bisa
        // diverifikasi server langsung lewat pad PIN server.
        return w.AppLock.tarikConfigCloud({ timeout: 15000 }).then(function (hasil) {
          if (!hasil || !hasil.ok) return padPinServer(status.pinLength);
          sembunyikanOverlay();
          return w.AppLock.tungguBuka().then(cobaSesiServer);
        });
      }
      if (status.belumAktif) {
        // pin-unlock belum diaktifkan: config dibaca jalur transisi,
        // tetap fail-closed bila bacaan itu gagal.
        return w.AppLock.tarikConfigCloud({ timeout: 15000 }).then(function (hasil) {
          if (!hasil || !hasil.ok) {
            return tampilGagal('Tidak Bisa Memeriksa Kunci',
              pesanGagalPeriksa(hasil && hasil.err))
              .then(periksaOriginBaru);
          }
          if (hasil.perluPin) {
            sembunyikanOverlay();
            return w.AppLock.tungguBuka().then(cobaSesiServer);
          }
          return cobaSesiServer();
        });
      }
      return tampilGagal('Tidak Bisa Memeriksa Kunci',
        pesanGagalPeriksa(status.err))
        .then(periksaOriginBaru);
    });
  }

  function bukaGerbang() {
    siap = true;
    terkunciLagi = false;
    sembunyikanOverlay();
    if (w.document.body) w.document.body.classList.remove('gate-locked');
    try {
      w.dispatchEvent(new w.CustomEvent('alima:gate-ready', { detail: { mode: mode } }));
    } catch (e) {}
    if (penyelesaiSiap) penyelesaiSiap({ mode: mode });
    return { mode: mode };
  }

  function alurTanpaDiingat() {
    var kunciLokalAktif = !!(w.AppLock &&
      typeof w.AppLock.cfgLokalAktif === 'function' && w.AppLock.cfgLokalAktif());
    if (kunciLokalAktif) {
      sembunyikanOverlay();
      return w.AppLock.tungguBuka()
        .then(cobaSesiServer)
        .then(periksaKunciCloud);
    }
    var cache = (w.Supa && w.Supa.sesiPin &&
      typeof w.Supa.sesiPin.cacheStatusKunci === 'function')
      ? w.Supa.sesiPin.cacheStatusKunci() : null;
    if (cache && !cache.enabled) {
      /* Kunci nonaktif terverifikasi sebelumnya: buka langsung,
         verifikasi ulang di latar (mengunci lagi bila ternyata
         kunci kini aktif). */
      sembunyikanOverlay();
      if (w.Supa.sesiPin._setStatus) w.Supa.sesiPin._setStatus('belum-aktif');
      verifikasiLatar(false);
      return Promise.resolve(true);
    }
    if (cache && cache.enabled &&
        w.AppLock && typeof w.AppLock.verifyOwnerServer === 'function') {
      /* Langsung pad PIN, tanpa skeleton memeriksa layar penuh. */
      return padPinServer(cache.pinLength);
    }
    /* Belum pernah terverifikasi sama sekali: fail-closed. */
    return periksaOriginBaru();
  }

  function jalankan() {
    if (sudahJalan) return janjiSiap;
    sudahJalan = true;
    janjiSiap = new Promise(function (resolve) { penyelesaiSiap = resolve; });

    if (mode === 'mitra') {
      return Promise.resolve().then(bukaGerbang).then(function () { return janjiSiap; });
    }

    /* Sesi diingat ruang dicek paling dulu (timeout bridge 3 detik,
       tanpa jaringan di tgcloud/web): remembered -> langsung buka
       tanpa layar memeriksa konfigurasi dan tanpa PIN, sync jalan
       berlabel memuat, config diverifikasi di latar. */
    var cekDiingat = (w.Supa && w.Supa.sesiPin &&
      typeof w.Supa.sesiPin.statusDiingat === 'function')
      ? w.Supa.sesiPin.statusDiingat()
      : Promise.resolve({ remembered: false });
    var alur = Promise.resolve(cekDiingat).then(function (diingat) {
      if (diingat && diingat.remembered) {
        if (w.AppLock && typeof w.AppLock.bukaDariSesiDiingat === 'function') {
          w.AppLock.bukaDariSesiDiingat();
        }
        sembunyikanOverlay();
        verifikasiLatar(true);
        return true;
      }
      return alurTanpaDiingat();
    }).catch(function () {
      return alurTanpaDiingat();
    });
    return alur.then(bukaGerbang).then(function () { return janjiSiap; });
  }

  /* Sesudah relock dibuka lagi dengan PIN: segarkan sesi server lalu
     beri tahu sync untuk jalan lagi. */
  w.addEventListener('alima:pin-unlocked', function () {
    if (!siap || mode !== 'pemilik') return;
    cobaSesiServer(true).then(function () {
      sembunyikanOverlay();
      try { w.dispatchEvent(new w.CustomEvent('alima:gate-ready', { detail: { mode: mode } })); } catch (e) {}
    });
  });

  w.Gate = {
    mode: function () { return mode; },
    isReady: function () { return siap && !terkunciLagi; },
    isOpen: function () { return siap; },
    whenReady: function () {
      if (siap) return Promise.resolve({ mode: mode });
      return jalankan();
    },
    setLocked: function (locked) {
      if (!siap) return;
      terkunciLagi = !!locked;
    },
    mintaPinSinkron: function () {
      return mintaPinSinkron().then(function (hasil) {
        if (hasil && hasil.ok) {
          try { w.dispatchEvent(new w.CustomEvent('alima:gate-ready', { detail: { mode: mode } })); } catch (e) {}
        }
        return hasil;
      });
    },
    mulai: jalankan,
    _deteksiMitra: deteksiMitra
  };
})(window);
