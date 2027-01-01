/* ===================================================================
   app-lock.js — Kunci PIN (4/6 digit) & Finger on Display Biometrik
   Tema: Hijau Emerald Cyber Modern di atas kanvas obsidian.

   Fitur:
   - Biometrik asli: Telegram BiometricManager (Bot API 7.2+) &
     Browser WebAuthn Platform Authenticator (Passkey / sidik jari HP).
   - Fallback PIN 4 atau 6 digit tersimpan sebagai hash SHA-256 + salt
     (tidak pernah menyimpan PIN teks polos).
   - Auto-lock saat aplikasi dibuka, kembali dari background, & idle.
   - Sinkronisasi konfigurasi hash PIN via Supabase vault `app_lock_config`
     (terpisah dari cashflow_data); status biometrik per perangkat.
   - Bypass sempit: hanya link mitra (?m=/start_param mitra_) yang
     terkunci di view Ronce. ?t= hanya nota.html; index.html?t= tidak
     membuka aplikasi utama. Gerbang fail-closed di gerbang-pin.js.
   =================================================================== */
(function (w) {
  'use strict';

  var CFG_KEY = 'alima_lock_config_v1';
  var BIO_KEY = 'alima_lock_bio_v1';
  var VAULT_KEY = 'app_lock_config';
  var MAX_ATTEMPTS = 5;
  var BASE_COOLDOWN_SEC = 30;

  var DEFAULT_CFG = {
    enabled: false,
    pinLength: 4,
    pinSalt: '',
    pinHash: '',
    idleTimeoutSec: 120,
    updatedAt: ''
  };

  var cfg = loadCfg();
  var bio = loadBio();

  var state = {
    isLocked: false,
    sessionUnlocked: false,
    bypassed: checkBypass(),
    overlayMode: 'unlock', // unlock | setup-len | setup-new | setup-confirm | verify-action
    entered: '',
    pendingLen: 4,
    pendingPin: '',
    pendingAction: null,
    attemptsLeft: MAX_ATTEMPTS,
    cooldownRound: 0,
    cooldownUntil: 0,
    cooldownTimer: null,
    bioBusy: false,
    bioSupport: { kind: 'none', available: false, label: 'Memeriksa sensor…' },
    lastActiveAt: Date.now(),
    hiddenAt: 0,
    idleTimer: null,
    tgBioInited: false,
    verifyTitle: '',
    verifySub: '',
    verifyPinSaja: false,
    verifyTanpaBatal: false,
    /* Pad PIN server (config lokal tidak ada, mis. origin ruang):
       PIN diverifikasi pin-unlock server, bukan hash lokal. */
    verifyServerFn: null,
    verifyPinLength: 0,
    verifyBusy: false
  };

  var _tickets = Object.create(null);
  /* PIN yang baru dimasukkan pemilik, HANYA di memori (tidak pernah
     ke localStorage/log). Dipakai membuka sesi server terenkripsi dan
     verifikasi PIN server-side (pin-unlock) tanpa form tambahan.
     Dihapus setiap layar dikunci lagi. */
  var _pinMemori = '';

  function issueOwnerTicket() {
    var arr = new Uint8Array(16);
    if (w.crypto && typeof w.crypto.getRandomValues === 'function') {
      w.crypto.getRandomValues(arr);
    } else {
      for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    var tok = 'tk_' + bytesToHex(arr);
    var now = Date.now();
    // Bersihkan tiket kadaluwarsa
    for (var k in _tickets) {
      if (_tickets[k] <= now) delete _tickets[k];
    }
    _tickets[tok] = now + 60000;
    return tok;
  }

  function verifyOwnerTicket(token) {
    if (!token || typeof token !== 'string') return false;
    var exp = _tickets[token];
    if (!exp) return false;
    delete _tickets[token]; // single-use
    return exp >= Date.now();
  }

  var overlayEl = null;
  var dom = {};

  /* ---------------- Bypass untuk link eksternal ---------------- */
  function checkBypass() {
    try {
      // Halaman nota publik tidak memuat modul ini, tetapi jaga-jaga:
      // ?t= hanya berlaku di nota.html, tidak pernah di aplikasi utama.
      var path = String(w.location.pathname || '');
      if (/\/nota\.html$/.test(path)) return true;
      var sp = (w.TG && w.TG.wa && w.TG.wa.initDataUnsafe) ? w.TG.wa.initDataUnsafe.start_param : '';
      if (sp && /^mitra_/i.test(String(sp))) return true;
      var qs = new URLSearchParams(w.location.search || '');
      if (qs.get('m')) return true;
    } catch (e) {}
    return false;
  }

  /* ---------------- Storage ---------------- */
  function loadCfg() {
    try {
      var raw = w.localStorage.getItem(CFG_KEY);
      if (raw) {
        var o = JSON.parse(raw);
        if (o && typeof o === 'object') {
          return {
            enabled: !!o.enabled,
            pinLength: Number(o.pinLength) === 6 ? 6 : 4,
            pinSalt: typeof o.pinSalt === 'string' ? o.pinSalt : '',
            pinHash: typeof o.pinHash === 'string' ? o.pinHash : '',
            idleTimeoutSec: typeof o.idleTimeoutSec === 'number' && o.idleTimeoutSec >= 0 ? o.idleTimeoutSec : 120,
            updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : ''
          };
        }
      }
    } catch (e) {}
    return Object.assign({}, DEFAULT_CFG);
  }

  function saveCfgLocal() {
    try { w.localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
    /* Cache status kunci untuk gerbang: masuk berikutnya langsung
       pad PIN / buka tanpa skeleton memeriksa, verifikasi di latar. */
    if (w.Supa && w.Supa.sesiPin && typeof w.Supa.sesiPin.simpanCacheStatusKunci === 'function') {
      w.Supa.sesiPin.simpanCacheStatusKunci({
        enabled: !!cfg.enabled, pinLength: cfg.pinLength, updatedAt: cfg.updatedAt
      });
    } else {
      try {
        w.localStorage.setItem('alima_lock_status_cache_v1', JSON.stringify({
          enabled: !!cfg.enabled,
          pinLength: Number(cfg.pinLength) === 6 ? 6 : 4,
          updatedAt: cfg.updatedAt || '', checkedAt: Date.now()
        }));
      } catch (e) {}
    }
  }

  function loadBio() {
    try {
      var raw = w.localStorage.getItem(BIO_KEY);
      if (raw) {
        var o = JSON.parse(raw);
        if (o && typeof o === 'object') {
          return {
            tgBioEnabled: !!o.tgBioEnabled,
            webAuthnCredId: typeof o.webAuthnCredId === 'string' ? o.webAuthnCredId : '',
            enrolledAt: typeof o.enrolledAt === 'string' ? o.enrolledAt : ''
          };
        }
      }
    } catch (e) {}
    return { tgBioEnabled: false, webAuthnCredId: '', enrolledAt: '' };
  }

  function saveBioLocal() {
    try { w.localStorage.setItem(BIO_KEY, JSON.stringify(bio)); } catch (e) {}
  }

  /* ---------------- Cloud Vault Sync ---------------- */
  function pushCfgToCloud() {
    if (!w.Supa || typeof w.Supa.vaultPut !== 'function') return Promise.resolve(false);
    var payload = {
      enabled: !!cfg.enabled,
      pinLength: cfg.pinLength,
      pinSalt: cfg.pinSalt,
      pinHash: cfg.pinHash,
      idleTimeoutSec: cfg.idleTimeoutSec,
      updatedAt: cfg.updatedAt
    };
    try { return Promise.resolve(!!w.Supa.vaultPut(VAULT_KEY, payload)); }
    catch (e) { return Promise.resolve(false); }
  }

  /* Tarik config kunci dari cloud. Hasil bertipe:
     {ok:false, err}            fetch gagal — pemanggil fail-closed
     {ok:true, found, perluPin} server menjawab; perluPin=true bila
     config aktif yang berlaku (cloud lebih baru / lokal aktif)
     belum dibuka pada sesi ini. */
  function pullCfgFromCloud(opsi) {
    if (!w.Supa || typeof w.Supa.vaultGet !== 'function') {
      return Promise.resolve({ ok: false, found: false, err: 'modul-server-belum-siap' });
    }
    return w.Supa.vaultGet(VAULT_KEY, opsi).then(function (hasil) {
      if (!hasil || !hasil.ok) {
        return { ok: false, found: false, err: (hasil && hasil.err) || 'gagal', code: hasil && hasil.code };
      }
      if (!hasil.found) {
        // Cloud kosong: config lokal (bila ada) yang berlaku; dorong
        // ke cloud supaya origin berikutnya mengenal kunci ini.
        if (cfg.updatedAt) pushCfgToCloud();
        return { ok: true, found: false, perluPin: cfg.enabled && !state.sessionUnlocked };
      }
      var remote = hasil.isi;
      if (typeof remote === 'string') {
        try { remote = JSON.parse(remote); } catch (e) { return { ok: false, found: true, err: 'config-cloud-rusak' }; }
      }
      if (!remote || typeof remote !== 'object') {
        return { ok: false, found: true, err: 'config-cloud-rusak' };
      }
      if (String(remote.updatedAt || '') > String(cfg.updatedAt || '')) {
        var hashBerubah = String(remote.pinHash || '') !== String(cfg.pinHash || '');
        /* Berubah DARI hash lama yang ada = PIN diganti di tempat
           lain. Berubah dari kosong = config baru pertama kali
           terbaca di origin ini (ruang), bukan ganti PIN. */
        var hashBerubahDariLama = !!cfg.pinHash && hashBerubah;
        cfg = {
          enabled: !!remote.enabled && !!(remote.pinHash && remote.pinSalt),
          pinLength: Number(remote.pinLength) === 6 ? 6 : 4,
          pinSalt: typeof remote.pinSalt === 'string' ? remote.pinSalt : '',
          pinHash: typeof remote.pinHash === 'string' ? remote.pinHash : '',
          idleTimeoutSec: typeof remote.idleTimeoutSec === 'number' && remote.idleTimeoutSec >= 0 ? remote.idleTimeoutSec : 120,
          updatedAt: String(remote.updatedAt || '')
        };
        saveCfgLocal();
        renderSettingsCard();
        if (cfg.enabled && hashBerubahDariLama) state.sessionUnlocked = false;
        return { ok: true, found: true, hashBerubahDariLama: hashBerubahDariLama,
          perluPin: cfg.enabled && !state.sessionUnlocked && !state.bypassed };
      }
      if (String(cfg.updatedAt || '') > String(remote.updatedAt || '')) {
        pushCfgToCloud();
      }
      return { ok: true, found: true, perluPin: cfg.enabled && !state.sessionUnlocked && !state.bypassed };
    }).catch(function (e) {
      return { ok: false, found: false, err: (e && e.message) || 'jaringan' };
    });
  }

  var _penungguBuka = [];
  function selesaikanPenungguBuka() {
    var daftar = _penungguBuka;
    _penungguBuka = [];
    daftar.forEach(function (resolve) { resolve(true); });
  }
  /* Kunci layar sekarang (bila config aktif) dan tunggu PIN/biometrik
     benar. Dipakai gerbang gerbang PIN sebelum data dirender. */
  function tungguBuka() {
    if (state.bypassed || !cfg.enabled || !cfg.pinHash || !cfg.pinSalt) {
      return Promise.resolve(true);
    }
    if (state.sessionUnlocked && !state.isLocked) return Promise.resolve(true);
    return new Promise(function (resolve) {
      _penungguBuka.push(resolve);
      lockNow('unlock');
    });
  }

  /* ---------------- Crypto: Salted SHA-256 ---------------- */
  function bytesToHex(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      out += ('0' + (bytes[i] & 0xff).toString(16)).slice(-2);
    }
    return out;
  }

  function randomSaltHex() {
    var arr = new Uint8Array(16);
    if (w.crypto && typeof w.crypto.getRandomValues === 'function') {
      w.crypto.getRandomValues(arr);
    } else {
      for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return bytesToHex(arr);
  }

  // Fallback ringan bila crypto.subtle tidak tersedia (mis. HTTP lokal non-TLS)
  function fallbackHash(str) {
    var h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 0x01000193);
      h2 ^= (c + i); h2 = Math.imul(h2, 0x85ebca6b);
    }
    return 'fb:' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  var PBKDF2_ITER = 310000;
  function hashPinLama(salt, pin) {
    var input = String(salt) + '::alima-lock::' + String(pin);
    if (w.crypto && w.crypto.subtle && typeof w.TextEncoder === 'function') {
      var data = new w.TextEncoder().encode(input);
      return w.crypto.subtle.digest('SHA-256', data).then(function (buf) {
        return 's256:' + bytesToHex(new Uint8Array(buf));
      }).catch(function () { return fallbackHash(input); });
    }
    return Promise.resolve(fallbackHash(input));
  }
  /* Hash PIN baru: PBKDF2-HMAC-SHA256 310.000 iterasi, salt acak.
     Tanpa crypto.subtle (konteks tidak aman) MENOLAK membuat hash
     lemah baru — lebih baik gagal jelas daripada PIN mudah ditebak. */
  function hashPin(salt, pin) {
    if (!(w.crypto && w.crypto.subtle && typeof w.TextEncoder === 'function')) {
      return Promise.reject(new Error('crypto-tidak-tersedia'));
    }
    return w.crypto.subtle.importKey('raw',
      new w.TextEncoder().encode('alima-lock::' + String(pin)),
      'PBKDF2', false, ['deriveBits']).then(function (key) {
      return w.crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: new w.TextEncoder().encode(String(salt)),
          iterations: PBKDF2_ITER, hash: 'SHA-256' }, key, 256);
    }).then(function (buf) {
      return 'pbkdf2:' + PBKDF2_ITER + ':' + bytesToHex(new Uint8Array(buf));
    });
  }

  function constantEqual(a, b) {
    var sa = String(a || ''), sb = String(b || '');
    if (sa.length !== sb.length) return false;
    var diff = 0;
    for (var i = 0; i < sa.length; i++) diff |= (sa.charCodeAt(i) ^ sb.charCodeAt(i));
    return diff === 0;
  }

  function verifyPin(pin) {
    if (!cfg.pinSalt || !cfg.pinHash) return Promise.resolve(false);
    if (String(cfg.pinHash).indexOf('pbkdf2:') === 0) {
      return hashPin(cfg.pinSalt, pin).then(function (h) {
        return constantEqual(h, cfg.pinHash);
      }).catch(function () { return false; });
    }
    /* Hash lama (SHA-256 satu putaran): verifikasi, lalu UPGRADE
       ke PBKDF2 dengan salt baru dan dorong ke cloud. PIN salah
       tidak mengubah apa pun. */
    return hashPinLama(cfg.pinSalt, pin).then(function (h) {
      if (!constantEqual(h, cfg.pinHash)) return false;
      var saltBaru = randomSaltHex();
      return hashPin(saltBaru, pin).then(function (hBaru) {
        cfg.pinSalt = saltBaru; cfg.pinHash = hBaru;
        cfg.updatedAt = new Date().toISOString();
        saveCfgLocal(); pushCfgToCloud();
        return true;
      }).catch(function () { return true; });
    });
  }

  /* ---------------- Base64URL helpers untuk WebAuthn ---------------- */
  function bufToB64Url(buf) {
    var bytes = new Uint8Array(buf);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return w.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function b64UrlToBuf(b64u) {
    var s = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = w.atob(s);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }

  function randomChallenge(len) {
    var arr = new Uint8Array(len || 32);
    w.crypto.getRandomValues(arr);
    return arr;
  }

  /* ---------------- Biometric Adapter (TG + WebAuthn) ---------------- */
  function getTgBioManager() {
    try {
      if (w.TG && w.TG.isTelegram && w.TG.wa && w.TG.wa.BiometricManager) {
        return w.TG.wa.BiometricManager;
      }
    } catch (e) {}
    return null;
  }

  function detectBiometrics() {
    var bm = getTgBioManager();
    if (bm) {
      return new Promise(function (resolve) {
        var settled = false;
        var finish = function () {
          if (settled) return;
          settled = true;
          state.tgBioInited = true;
          var avail = !!bm.isBiometricAvailable;
          state.bioSupport = {
            kind: avail ? 'telegram' : 'none',
            available: avail,
            label: avail ? 'Biometrik Telegram siap' : 'Sidik jari tidak tersedia di tampilan ini'
          };
          renderSettingsCard();
          updateFingerButtonUI();
          resolve(state.bioSupport);
        };
        if (bm.isInited || state.tgBioInited) { finish(); return; }
        try {
          bm.init(finish);
          w.setTimeout(finish, 1500);
        } catch (e) { finish(); }
      });
    }

    if (w.PublicKeyCredential && typeof w.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return w.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().then(function (ok) {
        state.bioSupport = {
          kind: ok ? 'webauthn' : 'none',
          available: !!ok,
          label: ok ? 'Sidik jari / biometrik browser siap' : 'Sidik jari tidak tersedia di tampilan ini'
        };
        renderSettingsCard();
        updateFingerButtonUI();
        return state.bioSupport;
      }).catch(function () {
        state.bioSupport = { kind: 'none', available: false, label: 'Sidik jari tidak tersedia di tampilan ini' };
        renderSettingsCard();
        updateFingerButtonUI();
        return state.bioSupport;
      });
    }

    state.bioSupport = { kind: 'none', available: false, label: 'Sidik jari tidak tersedia di tampilan ini' };
    renderSettingsCard();
    updateFingerButtonUI();
    return Promise.resolve(state.bioSupport);
  }

  function isBioEnrolledHere() {
    if (state.bioSupport.kind === 'telegram') return !!bio.tgBioEnabled;
    if (state.bioSupport.kind === 'webauthn') return !!bio.webAuthnCredId;
    return false;
  }

  function enrollBiometric() {
    return detectBiometrics().then(function (sup) {
      if (!sup.available) {
        toast('Sidik jari tidak tersedia di tampilan ini. Gunakan PIN.');
        return false;
      }

      if (sup.kind === 'telegram') {
        var bm = getTgBioManager();
        return new Promise(function (resolve) {
          var doAuth = function () {
            try {
              bm.authenticate({ reason: 'Aktifkan sidik jari untuk Cashflow Alima' }, function (ok) {
                if (ok) {
                  bio.tgBioEnabled = true;
                  bio.enrolledAt = new Date().toISOString();
                  saveBioLocal();
                  toast('Sidik jari Telegram aktif di perangkat ini', 'ok');
                  renderSettingsCard();
                  updateFingerButtonUI();
                  resolve(true);
                } else {
                  toast('Aktivasi sidik jari dibatalkan');
                  resolve(false);
                }
              });
            } catch (e) {
              toast('Gagal membuka biometrik Telegram');
              resolve(false);
            }
          };

          if (bm.isAccessGranted) {
            doAuth();
            return;
          }
          if (bm.isAccessRequested && !bm.isAccessGranted) {
            toast('Izin biometrik ditolak. Membuka pengaturan izin…');
            try { bm.openSettings(); } catch (e) {}
            resolve(false);
            return;
          }
          try {
            bm.requestAccess({ reason: 'Gunakan sidik jari untuk membuka kunci Cashflow Alima' }, function (granted) {
              if (granted) doAuth();
              else {
                toast('Izin biometrik tidak diberikan');
                resolve(false);
              }
            });
          } catch (e) {
            toast('Tidak dapat meminta izin biometrik');
            resolve(false);
          }
        });
      }

      if (sup.kind === 'webauthn') {
        var userId = randomChallenge(16);
        return w.navigator.credentials.create({
          publicKey: {
            challenge: randomChallenge(32),
            rp: { name: 'Cashflow Alima' },
            user: { id: userId, name: 'owner@cashflow-alima', displayName: 'Pemilik Cashflow Alima' },
            pubKeyCredParams: [
              { alg: -7, type: 'public-key' },
              { alg: -257, type: 'public-key' }
            ],
            authenticatorSelection: {
              authenticatorAttachment: 'platform',
              userVerification: 'required',
              residentKey: 'preferred'
            },
            timeout: 60000
          }
        }).then(function (cred) {
          if (!cred || !cred.rawId) {
            toast('Gagal mendaftarkan sidik jari');
            return false;
          }
          bio.webAuthnCredId = bufToB64Url(cred.rawId);
          bio.enrolledAt = new Date().toISOString();
          saveBioLocal();
          toast('Sidik jari browser aktif di perangkat ini', 'ok');
          renderSettingsCard();
          updateFingerButtonUI();
          return true;
        }).catch(function (err) {
          if (err && err.name === 'NotAllowedError') toast('Aktivasi sidik jari dibatalkan atau tidak diizinkan');
          else toast('Biometrik browser gagal diaktifkan');
          return false;
        });
      }

      return false;
    });
  }

  function disableBiometricHere() {
    bio.tgBioEnabled = false;
    bio.webAuthnCredId = '';
    bio.enrolledAt = '';
    saveBioLocal();
    renderSettingsCard();
    updateFingerButtonUI();
    toast('Sidik jari dinonaktifkan di perangkat ini');
  }

  function authenticateBiometric() {
    if (state.bioBusy) return Promise.resolve({ ok: false, busy: true });
    if (!state.bioSupport.available || !isBioEnrolledHere()) {
      /* Bukan kesalahan pemilik: pesan netral, tidak ditampilkan
         merah di pad PIN (tombolnya pun disembunyikan). */
      return Promise.resolve({ ok: false, tidakTersedia: true, msg: 'Masukkan PIN untuk membuka aplikasi' });
    }

    state.bioBusy = true;
    setFingerVisual('scanning');
    setStatus('Memindai sidik jari…', 'emerald');
    haptic('light');

    var done = function (res) {
      state.bioBusy = false;
      return res;
    };

    if (state.bioSupport.kind === 'telegram') {
      var bm = getTgBioManager();
      if (!bm || !bm.isAccessGranted) {
        setFingerVisual('error');
        return Promise.resolve(done({ ok: false, msg: 'Izin biometrik belum aktif · gunakan PIN' }));
      }
      return new Promise(function (resolve) {
        try {
          bm.authenticate({ reason: 'Buka kunci Cashflow Alima' }, function (ok) {
            if (ok) resolve(done({ ok: true }));
            else resolve(done({ ok: false, msg: 'Pemindaian dibatalkan · silakan coba lagi atau pakai PIN' }));
          });
        } catch (e) {
          resolve(done({ ok: false, msg: 'Gagal memindai · gunakan PIN' }));
        }
      });
    }

    if (state.bioSupport.kind === 'webauthn') {
      var allowCreds = [];
      try {
        allowCreds.push({ id: b64UrlToBuf(bio.webAuthnCredId), type: 'public-key' });
      } catch (e) {
        return Promise.resolve(done({ ok: false, msg: 'Data sidik jari tidak valid · daftarkan ulang di Lainnya' }));
      }
      return w.navigator.credentials.get({
        publicKey: {
          challenge: randomChallenge(32),
          allowCredentials: allowCreds,
          userVerification: 'required',
          timeout: 60000
        }
      }).then(function (assertion) {
        if (assertion) return done({ ok: true });
        return done({ ok: false, msg: 'Sidik jari tidak cocok · coba lagi atau pakai PIN' });
      }).catch(function (err) {
        if (err && err.name === 'NotAllowedError') {
          return done({ ok: false, msg: 'Pemindaian dibatalkan · gunakan PIN' });
        }
        return done({ ok: false, msg: 'Sensor gagal merespons · gunakan PIN' });
      });
    }

    return Promise.resolve(done({ ok: false, msg: 'Gunakan PIN untuk membuka kunci' }));
  }

  /* ---------------- Haptic & Toast Helpers ---------------- */
  function haptic(type) {
    try {
      if (w.TG && typeof w.TG.haptic === 'function') w.TG.haptic(type);
    } catch (e) {}
  }

  function toast(msg, kind) {
    try {
      if (w.App && typeof w.App.toast === 'function') w.App.toast(msg, 2600, kind);
    } catch (e) {}
  }

  /* ---------------- Build Fullscreen Cyber Emerald Lock Overlay ---------------- */
  function fingerprintSvgMarkup() {
    return '' +
      '<svg class="alock-fp-svg" viewBox="0 0 64 64" fill="none" aria-hidden="true">' +
        '<path d="M18 33c0-8.2 6.3-14.8 14-14.8s14 6.6 14 14.8c0 5.6-1.4 10.7-3.8 15" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" opacity="0.55"/>' +
        '<path d="M22.5 34.5c0-5.8 4.2-10.5 9.5-10.5s9.5 4.7 9.5 10.5c0 6.2-1.8 11.4-4.7 15.5" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" opacity="0.8"/>' +
        '<path d="M27.2 35.2c0-3 2.1-5.4 4.8-5.4s4.8 2.4 4.8 5.4c0 6.6-2 12-5.4 16.3" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' +
        '<path d="M32 35.5c0 5.2-1.5 10.4-4.5 14.6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' +
        '<path d="M13.5 29.5c1.1-9.6 8.9-17 18.5-17s17.4 7.4 18.5 17" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" opacity="0.4"/>' +
        '<path d="M15.8 42.8c1.4-2.8 2.2-6 2.2-9.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.5"/>' +
        '<path d="M22.4 49.3c2.4-3.7 4-8.4 4.5-13.6" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.72"/>' +
        '<path d="M48.4 39.2c-.3 3.2-1.1 6.2-2.2 9" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.42"/>' +
      '</svg>';
  }

  function shieldSvgMarkup() {
    return '' +
      '<svg viewBox="0 0 48 48" width="42" height="42" fill="none" aria-hidden="true">' +
        '<path d="M24 5L9 11v12.2c0 9.6 6.4 17.8 15 20.3 8.6-2.5 15-10.7 15-20.3V11L24 5z" stroke="#34d399" stroke-width="2" stroke-linejoin="round" fill="rgba(16,185,129,0.1)"/>' +
        '<rect x="18" y="21.5" width="12" height="10" rx="2.5" stroke="#eef7f3" stroke-width="2"/>' +
        '<path d="M20.5 21.5v-2.8a3.5 3.5 0 0 1 7 0v2.8" stroke="#34d399" stroke-width="2" stroke-linecap="round"/>' +
        '<circle cx="24" cy="26.5" r="1.4" fill="#34d399"/>' +
      '</svg>';
  }

  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    var el = w.document.createElement('div');
    el.id = 'alimaLockOverlay';
    el.className = 'alock-overlay hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Kunci Keamanan Cashflow Alima');

    el.innerHTML = '' +
      '<div class="alock-ambient" aria-hidden="true"></div>' +
      '<div class="alock-ambient-corner" aria-hidden="true"></div>' +
      '<div class="alock-shell">' +
        '<button type="button" class="alock-cancel hidden" id="alockCancelBtn" aria-label="Batal">✕</button>' +

        '<div class="alock-brand">' +
          '<div class="alock-shield">' + shieldSvgMarkup() + '</div>' +
          '<h2 class="alock-title" id="alockTitle">Cashflow Alima</h2>' +
          '<p class="alock-sub" id="alockSub">Masukkan PIN atau sentuh sidik jari</p>' +
        '</div>' +

        '<div class="alock-len-pick hidden" id="alockLenPick">' +
          '<button type="button" class="alock-len-btn" data-len="4">' +
            '<strong>4 Digit</strong>' +
            '<span>Cepat &amp; ringkas</span>' +
          '</button>' +
          '<button type="button" class="alock-len-btn" data-len="6">' +
            '<strong>6 Digit</strong>' +
            '<span>Perlindungan ekstra</span>' +
          '</button>' +
        '</div>' +

        '<div class="alock-pin-zone" id="alockPinZone">' +
          '<div class="alock-dots" id="alockDots" aria-live="polite"></div>' +
          '<p class="alock-status" id="alockStatus">Siap dibuka</p>' +

          '<div class="alock-pad" id="alockPad">' +
            '<button type="button" class="alock-key" data-k="1">1</button>' +
            '<button type="button" class="alock-key" data-k="2">2</button>' +
            '<button type="button" class="alock-key" data-k="3">3</button>' +
            '<button type="button" class="alock-key" data-k="4">4</button>' +
            '<button type="button" class="alock-key" data-k="5">5</button>' +
            '<button type="button" class="alock-key" data-k="6">6</button>' +
            '<button type="button" class="alock-key" data-k="7">7</button>' +
            '<button type="button" class="alock-key" data-k="8">8</button>' +
            '<button type="button" class="alock-key" data-k="9">9</button>' +
            '<button type="button" class="alock-key alock-key-fn" data-k="del" aria-label="Hapus digit">' +
              '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"></path>' +
                '<line x1="18" y1="9" x2="12" y2="15"></line>' +
                '<line x1="12" y1="9" x2="18" y2="15"></line>' +
              '</svg>' +
            '</button>' +
            '<button type="button" class="alock-key" data-k="0">0</button>' +
            '<button type="button" class="alock-finger-dock" id="alockFingerBtn" aria-label="Buka dengan sidik jari" title="Sentuh sidik jari">' +
              '<span class="alock-fp-ring r1" aria-hidden="true"></span>' +
              '<span class="alock-fp-ring r2" aria-hidden="true"></span>' +
              '<span class="alock-fp-ripple" aria-hidden="true"></span>' +
              '<span class="alock-fp-core">' +
                fingerprintSvgMarkup() +
                '<span class="alock-fp-beam" aria-hidden="true"></span>' +
              '</span>' +
              '<span class="alock-fp-lbl" id="alockFingerLbl">Sidik jari</span>' +
            '</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    w.document.body.appendChild(el);
    overlayEl = el;
    dom = {
      title: el.querySelector('#alockTitle'),
      sub: el.querySelector('#alockSub'),
      cancel: el.querySelector('#alockCancelBtn'),
      lenPick: el.querySelector('#alockLenPick'),
      pinZone: el.querySelector('#alockPinZone'),
      dots: el.querySelector('#alockDots'),
      status: el.querySelector('#alockStatus'),
      pad: el.querySelector('#alockPad'),
      fingerBtn: el.querySelector('#alockFingerBtn'),
      fingerLbl: el.querySelector('#alockFingerLbl')
    };

    bindOverlayEvents();
    return el;
  }

  function bindOverlayEvents() {
    dom.cancel.addEventListener('click', function () {
      if (state.overlayMode === 'unlock') return;
      haptic('light');
      closeModalFlow();
    });

    dom.lenPick.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-len]');
      if (!btn) return;
      haptic('select');
      state.pendingLen = Number(btn.dataset.len) === 6 ? 6 : 4;
      state.entered = '';
      state.pendingPin = '';
      state.overlayMode = 'setup-new';
      renderOverlay();
    });

    dom.pad.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-k]');
      if (!btn) return;
      var k = btn.dataset.k;
      if (k === 'del') onBackspace();
      else onDigit(k);
    });

    dom.fingerBtn.addEventListener('click', function () {
      if (state.overlayMode !== 'unlock' && state.overlayMode !== 'verify-action') return;
      // Mode PIN-saja (sinkronisasi): sidik jari tidak mengisi PIN di
      // memori, jadi sesi server terenkripsi tidak akan terbuka.
      if (state.overlayMode === 'verify-action' && state.verifyPinSaja) return;
      if (isInCooldown()) {
        haptic('warning');
        return;
      }
      authenticateBiometric().then(function (res) {
        if (res.busy) return;
        if (res.ok) {
          setFingerVisual('success');
          haptic('success');
          setStatus('Terverifikasi', 'emerald');
          if (state.overlayMode === 'verify-action') {
            var fn = state.pendingAction;
            var tk = issueOwnerTicket();
            state.pendingAction = null;
            w.setTimeout(function () {
              closeModalFlow(true);
              if (typeof fn === 'function') fn({ ok: true, method: 'bio', ticket: tk });
            }, 340);
          } else {
            w.setTimeout(unlockSuccess, 360);
          }
        } else if (res.tidakTersedia) {
          setFingerVisual('idle');
          setStatus('Masukkan PIN untuk membuka aplikasi', '');
        } else {
          setFingerVisual('error');
          haptic('error');
          setStatus(res.msg || 'Sidik jari gagal · gunakan PIN', 'danger');
          w.setTimeout(function () { setFingerVisual('idle'); }, 650);
        }
      });
    });

    w.addEventListener('keydown', function (e) {
      if (!overlayEl || overlayEl.classList.contains('hidden')) return;
      if (state.overlayMode === 'setup-len') {
        if (e.key === 'Escape') closeModalFlow();
        return;
      }
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        onDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        onBackspace();
      } else if (e.key === 'Escape' && state.overlayMode !== 'unlock' &&
          !(state.overlayMode === 'verify-action' && state.verifyTanpaBatal)) {
        e.preventDefault();
        closeModalFlow();
      }
    });
  }

  /* ---------------- UI Helpers ---------------- */
  function targetLen() {
    if (state.overlayMode === 'setup-new' || state.overlayMode === 'setup-confirm') return state.pendingLen;
    if (state.verifyServerFn && state.verifyPinLength) return state.verifyPinLength === 6 ? 6 : 4;
    return cfg.pinLength === 6 ? 6 : 4;
  }
  function bioSiapDipakai() {
    return !!(state.bioSupport.available && isBioEnrolledHere());
  }

  function renderDots(err) {
    if (!dom.dots) return;
    var n = targetLen();
    var html = '';
    for (var i = 0; i < n; i++) {
      html += '<span class="alock-dot' + (i < state.entered.length ? ' filled' : '') + '"></span>';
    }
    dom.dots.innerHTML = html;
    dom.dots.classList.remove('shake');
    if (err) {
      void dom.dots.offsetWidth;
      dom.dots.classList.add('shake');
    }
  }

  function setStatus(text, tone) {
    if (!dom.status) return;
    dom.status.textContent = text || '';
    dom.status.className = 'alock-status' + (tone ? ' is-' + tone : '');
  }

  function setFingerVisual(mode) {
    if (!dom.fingerBtn) return;
    dom.fingerBtn.classList.remove('is-scanning', 'is-success', 'is-error');
    if (mode === 'scanning') dom.fingerBtn.classList.add('is-scanning');
    else if (mode === 'success') dom.fingerBtn.classList.add('is-success');
    else if (mode === 'error') dom.fingerBtn.classList.add('is-error');
  }

  function updateFingerButtonUI() {
    if (!dom.fingerBtn) return;
    /* Tombol sidik jari hanya tampil bila biometrik tersedia DAN
       terdaftar di origin ini. Bila tidak (mis. webview ruang tanpa
       WebAuthn), slotnya disembunyikan (visibility, layout pad
       tetap rapi) dan tidak ada pesan merah soal biometrik. */
    var modeBoleh = (state.overlayMode === 'unlock' ||
      (state.overlayMode === 'verify-action' && !state.verifyPinSaja));
    var showFinger = modeBoleh && bioSiapDipakai();
    dom.fingerBtn.classList.toggle('is-slot-hidden', !showFinger);
    dom.fingerBtn.classList.remove('hidden');
    dom.fingerBtn.classList.toggle('is-ready', showFinger);
    dom.fingerBtn.classList.toggle('is-dim', !showFinger);
    dom.fingerBtn.setAttribute('aria-label', 'Buka dengan sidik jari');
    dom.fingerBtn.setAttribute('title', 'Sentuh sidik jari');
    if (dom.fingerLbl) dom.fingerLbl.textContent = 'Sidik jari';
    if (dom.sub && state.overlayMode === 'unlock') {
      dom.sub.textContent = showFinger
        ? 'Masukkan PIN atau sentuh sidik jari'
        : 'Masukkan PIN untuk membuka aplikasi';
    }
  }

  function renderOverlay() {
    ensureOverlay();
    var m = state.overlayMode;
    var isUnlock = (m === 'unlock');
    dom.cancel.classList.toggle('hidden', isUnlock ||
      (m === 'verify-action' && state.verifyTanpaBatal));
    dom.lenPick.classList.toggle('hidden', m !== 'setup-len');
    dom.pinZone.classList.toggle('hidden', m === 'setup-len');

    if (m === 'unlock') {
      dom.title.textContent = 'Cashflow Alima';
      dom.sub.textContent = bioSiapDipakai()
        ? 'Masukkan PIN atau sentuh sidik jari'
        : 'Masukkan PIN untuk membuka aplikasi';
      setStatus(isInCooldown() ? cooldownMessage() : ('Sisa ' + state.attemptsLeft + ' percobaan'), isInCooldown() ? 'danger' : '');
    } else if (m === 'verify-action') {
      dom.title.textContent = state.verifyTitle || 'Verifikasi Pemilik';
      dom.sub.textContent = state.verifySub || 'Masukkan PIN saat ini atau sidik jari';
      setStatus(isInCooldown() ? cooldownMessage() : 'Konfirmasi keamanan owner', isInCooldown() ? 'danger' : '');
    } else if (m === 'setup-len') {
      dom.title.textContent = 'Pilih Panjang PIN';
      dom.sub.textContent = 'PIN bisa diubah kapan saja di menu Lainnya';
    } else if (m === 'setup-new') {
      dom.title.textContent = 'Buat PIN Baru';
      dom.sub.textContent = 'Ketik ' + state.pendingLen + ' digit angka';
      setStatus('Jangan gunakan kombinasi mudah ditebak', '');
    } else if (m === 'setup-confirm') {
      dom.title.textContent = 'Konfirmasi PIN';
      dom.sub.textContent = 'Ulangi ' + state.pendingLen + ' digit PIN yang sama';
      setStatus('Pastikan PIN cocok', '');
    }

    renderDots(false);
    setFingerVisual('idle');
    updateFingerButtonUI();
    updatePadDisabled();
  }

  function isInCooldown() {
    return state.cooldownUntil > Date.now();
  }

  function cooldownRemainingSec() {
    return Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000));
  }

  function cooldownMessage() {
    return 'Terlalu banyak salah · tunggu ' + cooldownRemainingSec() + ' detik';
  }

  function updatePadDisabled() {
    if (!dom.pad) return;
    var dis = (state.overlayMode === 'unlock' || state.overlayMode === 'verify-action') && isInCooldown();
    var btns = dom.pad.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = dis;
  }

  function startCooldown() {
    state.cooldownRound++;
    var sec = BASE_COOLDOWN_SEC * Math.min(state.cooldownRound, 4);
    state.cooldownUntil = Date.now() + sec * 1000;
    updatePadDisabled();
    setStatus(cooldownMessage(), 'danger');
    if (state.cooldownTimer) w.clearInterval(state.cooldownTimer);
    state.cooldownTimer = w.setInterval(function () {
      if (!isInCooldown()) {
        w.clearInterval(state.cooldownTimer);
        state.cooldownTimer = null;
        state.attemptsLeft = MAX_ATTEMPTS;
        updatePadDisabled();
        setStatus('Silakan coba lagi', '');
      } else {
        setStatus(cooldownMessage(), 'danger');
      }
    }, 1000);
  }

  /* ---------------- Input Handlers ---------------- */
  function onDigit(d) {
    if (state.verifyBusy) return;
    if (isInCooldown() && (state.overlayMode === 'unlock' || state.overlayMode === 'verify-action')) {
      haptic('warning');
      return;
    }
    var n = targetLen();
    if (state.entered.length >= n) return;
    state.entered += String(d);
    haptic('light');
    renderDots(false);
    if (state.entered.length === n) {
      w.setTimeout(submitEnteredPin, 90);
    }
  }

  function onBackspace() {
    if (!state.entered.length) return;
    state.entered = state.entered.slice(0, -1);
    haptic('light');
    renderDots(false);
  }

  function submitEnteredPin() {
    var pin = state.entered;
    var m = state.overlayMode;

    if (m === 'setup-new') {
      state.pendingPin = pin;
      state.entered = '';
      state.overlayMode = 'setup-confirm';
      renderOverlay();
      return;
    }

    if (m === 'setup-confirm') {
      if (pin !== state.pendingPin) {
        haptic('error');
        state.entered = '';
        renderDots(true);
        setStatus('PIN tidak sama · ulangi dari awal', 'danger');
        w.setTimeout(function () {
          state.pendingPin = '';
          state.overlayMode = 'setup-new';
          renderOverlay();
        }, 700);
        return;
      }
      var newSalt = randomSaltHex();
      hashPin(newSalt, pin).catch(function () { setStatus('Perangkat tidak mendukung enkripsi aman', 'danger'); return null; }).then(function (newHash) { if (!newHash) return;
        var wasEnabled = cfg.enabled;
        cfg.enabled = true;
        cfg.pinLength = state.pendingLen;
        cfg.pinSalt = newSalt;
        cfg.pinHash = newHash;
        cfg.updatedAt = new Date().toISOString();
        saveCfgLocal();
        pushCfgToCloud();
        var pinLama = _pinMemori;
        _pinMemori = pin;
        // Samakan hash PIN server di kedua proyek (bukti PIN lama
        // atau sesi pemilik) supaya pin-unlock berikutnya memakai
        // PIN baru ini, walau sesi Daftar Pantau belum termuat.
        if (w.Supa && typeof w.Supa.gantiPinServer === 'function') {
          w.Supa.gantiPinServer(pin, pinLama).catch(function () {});
        }
        if (w.DaftarPantauUI && typeof w.DaftarPantauUI.gantiPinServer === 'function') {
          w.DaftarPantauUI.gantiPinServer(pin, pinLama).catch(function () {});
        }
        state.sessionUnlocked = true;
        state.attemptsLeft = MAX_ATTEMPTS;
        state.cooldownRound = 0;
        state.cooldownUntil = 0;
        haptic('success');
        closeModalFlow();
        renderSettingsCard();
        toast(wasEnabled ? 'PIN berhasil diperbarui' : 'Kunci aplikasi aktif', 'ok');
        // Tawarkan aktivasi sidik jari langsung setelah setup pertama kali
        if (!wasEnabled && state.bioSupport.available && !isBioEnrolledHere()) {
          w.setTimeout(function () {
            if (w.TG && typeof w.TG.confirm === 'function') {
              w.TG.confirm('Aktifkan sidik jari (Finger on Display) di perangkat ini sekarang?', function (ok) {
                if (ok) enrollBiometric();
              });
            }
          }, 350);
        }
      });
      return;
    }

    // Pad PIN server: verifikasi ke pin-unlock, bukan hash lokal.
    if (m === 'verify-action' && state.verifyServerFn) {
      var fnServer = state.verifyServerFn;
      state.verifyBusy = true;
      setStatus('Memeriksa PIN…', 'emerald');
      Promise.resolve().then(function () { return fnServer(pin); }).then(function (hasil) {
        state.verifyBusy = false;
        if (hasil && hasil.ok) {
          _pinMemori = pin;
          state.attemptsLeft = MAX_ATTEMPTS;
          state.cooldownRound = 0;
          state.cooldownUntil = 0;
          state.sessionUnlocked = true;
          haptic('success');
          setStatus('Akses dibuka', 'emerald');
          var fnOk = state.pendingAction;
          var tkServer = issueOwnerTicket();
          state.pendingAction = null;
          state.verifyServerFn = null;
          state.verifyPinLength = 0;
          w.setTimeout(function () {
            closeModalFlow(true);
            if (typeof fnOk === 'function') fnOk({ ok: true, method: 'pin-server', ticket: tkServer });
          }, 260);
          return;
        }
        if (hasil && hasil.tetapDiPad) {
          haptic('error');
          state.entered = '';
          state.attemptsLeft = Math.max(0, state.attemptsLeft - 1);
          renderDots(true);
          if (state.attemptsLeft <= 0) startCooldown();
          else setStatus((hasil.err || 'PIN salah') + ' · sisa ' + state.attemptsLeft + ' percobaan', 'danger');
          return;
        }
        /* Jaringan/belum-aktif: keluar pad, gerbang menampilkan
           layar gagal fail-closed dengan Coba Lagi. */
        var fnGagal = state.pendingAction;
        state.pendingAction = null;
        state.verifyServerFn = null;
        state.verifyPinLength = 0;
        state.entered = '';
        if (overlayEl) overlayEl.classList.add('hidden');
        if (typeof fnGagal === 'function') {
          fnGagal(Object.assign({ ok: false, method: 'pin-server' }, hasil || {}));
        }
      }).catch(function (e) {
        state.verifyBusy = false;
        var fnErr = state.pendingAction;
        state.pendingAction = null;
        state.verifyServerFn = null;
        state.verifyPinLength = 0;
        state.entered = '';
        if (overlayEl) overlayEl.classList.add('hidden');
        if (typeof fnErr === 'function') {
          fnErr({ ok: false, method: 'pin-server', jaringan: true, err: (e && e.message) || 'jaringan' });
        }
      });
      return;
    }

    // unlock or verify-action
    verifyPin(pin).then(function (ok) {
      if (ok) {
        _pinMemori = pin;
        state.attemptsLeft = MAX_ATTEMPTS;
        state.cooldownRound = 0;
        state.cooldownUntil = 0;
        haptic('success');
        setFingerVisual('success');
        setStatus('Akses dibuka', 'emerald');
        if (m === 'verify-action') {
          var fn = state.pendingAction;
          var tkPin = issueOwnerTicket();
          state.pendingAction = null;
          w.setTimeout(function () {
            closeModalFlow(true);
            if (typeof fn === 'function') fn({ ok: true, method: 'pin', ticket: tkPin });
          }, 260);
        } else {
          w.setTimeout(unlockSuccess, 260);
        }
      } else {
        haptic('error');
        state.entered = '';
        state.attemptsLeft = Math.max(0, state.attemptsLeft - 1);
        renderDots(true);
        setFingerVisual('error');
        w.setTimeout(function () { setFingerVisual('idle'); }, 480);
        if (state.attemptsLeft <= 0) {
          startCooldown();
        } else {
          setStatus('PIN salah · sisa ' + state.attemptsLeft + ' percobaan', 'danger');
        }
      }
    });
  }

  /* ---------------- Show / Hide / Lock / Unlock ---------------- */
  function lockNow(mode) {
    if (state.bypassed) return;
    if ((mode || 'unlock') === 'unlock' && !cfg.enabled) return;
    ensureOverlay();
    state.overlayMode = mode || 'unlock';
    state.entered = '';
    if (state.overlayMode === 'unlock') {
      _pinMemori = '';
      state.dibukaDariDiingat = false;
      state.isLocked = true;
      /* Auto-lock menimpa prompt verify-action (mis. PIN sinkronisasi):
         pendingAction WAJIB dibatalkan, kalau tidak promise
         verifyOwner menggantung selamanya dan ketuk badge berikutnya
         tidak memunculkan prompt apa pun (kejadian 28 Des 2026). */
      if (typeof state.pendingAction === 'function') {
        var batalFn = state.pendingAction;
        state.pendingAction = null;
        state.verifyTitle = '';
        state.verifySub = '';
        state.verifyPinSaja = false;
        state.verifyTanpaBatal = false;
        state.verifyServerFn = null;
        state.verifyPinLength = 0;
        state.verifyBusy = false;
        batalFn({ ok: false, method: 'cancel' });
      }
      w.document.body.classList.add('app-locked');
      if (w.Gate && w.Gate.setLocked) w.Gate.setLocked(true);
    }
    overlayEl.classList.remove('alock-closing');
    overlayEl.classList.remove('hidden');
    renderOverlay();
  }

  function unlockSuccess() {
    state.isLocked = false;
    state.sessionUnlocked = true;
    selesaikanPenungguBuka();
    if (w.Gate && w.Gate.setLocked) w.Gate.setLocked(false);
    try { w.dispatchEvent(new w.CustomEvent('alima:pin-unlocked')); } catch (e) {}
    state.entered = '';
    state.lastActiveAt = Date.now();
    w.document.body.classList.remove('app-locked');
    if (overlayEl) {
      overlayEl.classList.add('alock-closing');
      w.setTimeout(function () {
        if (overlayEl && !state.isLocked) {
          overlayEl.classList.add('hidden');
          overlayEl.classList.remove('alock-closing');
        }
      }, 240);
    }
  }

  function closeModalFlow(skipCancelCallback) {
    var cancelFn = (!skipCancelCallback && state.overlayMode === 'verify-action') ? state.pendingAction : null;
    state.entered = '';
    state.pendingPin = '';
    state.pendingAction = null;
    state.verifyTitle = '';
    state.verifySub = '';
    state.verifyServerFn = null;
    state.verifyPinLength = 0;
    state.verifyBusy = false;
    if (state.isLocked) {
      state.overlayMode = 'unlock';
      renderOverlay();
      if (typeof cancelFn === 'function') cancelFn({ ok: false, method: 'cancel' });
      return;
    }
    if (overlayEl) overlayEl.classList.add('hidden');
    if (typeof cancelFn === 'function') cancelFn({ ok: false, method: 'cancel' });
  }

  function startSetupFlow() {
    state.pendingAction = null;
    state.pendingPin = '';
    state.entered = '';
    state.verifyTitle = '';
    state.verifySub = '';
    state.verifyPinSaja = false;
    state.verifyTanpaBatal = false;
    lockNow('setup-len');
  }

  function startVerifiedAction(cb, opts) {
    if (!cfg.enabled) { if (typeof cb === 'function') cb({ ok: true, method: 'disabled', ticket: '' }); return; }
    opts = opts || {};
    // Batalkan pending sebelumnya bila ada
    if (typeof state.pendingAction === 'function') {
      var prev = state.pendingAction;
      state.pendingAction = null;
      prev({ ok: false, method: 'cancel' });
    }
    state.pendingAction = cb;
    state.verifyTitle = opts.title ? String(opts.title) : '';
    state.verifySub = opts.subtitle ? String(opts.subtitle) : '';
    state.verifyPinSaja = !!opts.pinSaja;
    state.verifyTanpaBatal = !!opts.tanpaBatal;
    state.verifyServerFn = null;
    state.verifyPinLength = 0;
    state.verifyBusy = false;
    state.entered = '';
    lockNow('verify-action');
  }

  function verifyOwner(opts) {
    return new Promise(function (resolve) {
      if (!cfg.enabled || !cfg.pinHash || !cfg.pinSalt) {
        resolve({ ok: false, method: 'disabled' });
        return;
      }
      if (state.bypassed) {
        resolve({ ok: false, method: 'bypass' });
        return;
      }
      startVerifiedAction(function (res) {
        resolve(res && res.ok ? res : { ok: false, method: 'cancel' });
      }, opts);
    });
  }

  /* Pad PIN yang diverifikasi server (pin-unlock), untuk origin
     tanpa config kunci lokal (ruang: localStorage tidak persisten).
     verifikasi(pin) -> Promise<{ok} | {ok:false,tetapDiPad,err} |
     {ok:false, jaringan|belumAktif, err, code}>. PIN benar mengisi
     PIN memori sama seperti pad lokal. */
  function verifyOwnerServer(verifikasi, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      if (state.bypassed || typeof verifikasi !== 'function') {
        resolve({ ok: false, method: 'bypass' });
        return;
      }
      if (typeof state.pendingAction === 'function') {
        var prev = state.pendingAction;
        state.pendingAction = null;
        prev({ ok: false, method: 'cancel' });
      }
      state.pendingAction = resolve;
      state.verifyTitle = opts.title ? String(opts.title) : 'Cashflow Alima';
      state.verifySub = opts.subtitle ? String(opts.subtitle) : 'Masukkan PIN untuk membuka aplikasi';
      state.verifyPinSaja = true;
      state.verifyTanpaBatal = !!opts.tanpaBatal;
      state.verifyServerFn = verifikasi;
      state.verifyPinLength = Number(opts.pinLength) === 6 ? 6 : 4;
      state.verifyBusy = false;
      state.entered = '';
      lockNow('verify-action');
    });
  }

  /* Sesi diingat ruang terverifikasi bridge: aplikasi dibuka tanpa
     PIN (proxy menyuntikkan Authorization). Idle auto-lock tetap
     berlaku sesudah config terbaca di latar. Tidak mengisi PIN
     memori dan tidak memancarkan alima:pin-unlocked (gerbang yang
     mengatur urutan buka + sync). */
  function bukaDariSesiDiingat() {
    if (state.bypassed) return false;
    if (typeof state.pendingAction === 'function') {
      var batal = state.pendingAction;
      state.pendingAction = null;
      batal({ ok: false, method: 'cancel' });
    }
    state.verifyServerFn = null;
    state.verifyPinLength = 0;
    state.verifyBusy = false;
    state.entered = '';
    state.isLocked = false;
    state.sessionUnlocked = true;
    state.dibukaDariDiingat = true;
    state.lastActiveAt = Date.now();
    selesaikanPenungguBuka();
    if (w.Gate && w.Gate.setLocked) w.Gate.setLocked(false);
    w.document.body.classList.remove('app-locked');
    if (overlayEl) {
      overlayEl.classList.add('hidden');
      overlayEl.classList.remove('alock-closing');
    }
    return true;
  }

  /* ---------------- Idle & Background Auto-Lock ---------------- */
  function touchActivity() {
    var now = Date.now();
    if (now - state.lastActiveAt > 4000) state.lastActiveAt = now;
  }

  function checkIdleLock() {
    if (state.bypassed || !cfg.enabled || state.isLocked || state.bioBusy) return;
    if (state.overlayMode !== 'unlock') return; // prompt verify/setup jangan ditimpa auto-lock
    var timeoutMs = (Number(cfg.idleTimeoutSec) || 0) * 1000;
    if (timeoutMs <= 0) return;
    if (Date.now() - state.lastActiveAt >= timeoutMs) {
      lockNow('unlock');
    }
  }

  function bindIdleWatchers() {
    ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach(function (evt) {
      w.document.addEventListener(evt, touchActivity, { passive: true });
    });

    w.document.addEventListener('visibilitychange', function () {
      if (w.document.hidden) {
        state.hiddenAt = Date.now();
        return;
      }
      if (!w.Gate || w.Gate.isReady()) pullCfgFromCloud();
      if (state.bypassed || !cfg.enabled || state.isLocked || state.bioBusy) return;
      if (state.overlayMode !== 'unlock') return;
      var timeoutMs = (Number(cfg.idleTimeoutSec) || 0) * 1000;
      if (timeoutMs === 0) {
        lockNow('unlock');
      } else if (state.hiddenAt && (Date.now() - state.hiddenAt >= timeoutMs)) {
        lockNow('unlock');
      } else {
        checkIdleLock();
      }
    });

    w.addEventListener('focus', function () {
      if (!w.Gate || w.Gate.isReady()) pullCfgFromCloud();
      if (!state.bioBusy && state.overlayMode === 'unlock') checkIdleLock();
    });

    if (state.idleTimer) w.clearInterval(state.idleTimer);
    state.idleTimer = w.setInterval(checkIdleLock, 15000);
  }

  /* ---------------- Settings Card di Tab Lainnya ---------------- */
  function idleLabel(sec) {
    if (sec === 0) return 'Langsung saat ditutup';
    if (sec < 60) return sec + ' detik';
    return Math.round(sec / 60) + ' menit';
  }

  function renderSettingsCard() {
    var box = w.document.getElementById('alockSettingsCard');
    if (!box) return;
    var bioReady = state.bioSupport.available;
    var bioOn = isBioEnrolledHere();

    var statusParts = [cfg.enabled ? 'Aktif' : 'Nonaktif'];
    if (cfg.enabled) {
      statusParts.push('PIN ' + cfg.pinLength + ' digit');
      statusParts.push(bioOn ? 'Sidik jari aktif'
        : (bioReady ? 'Sidik jari mati' : 'PIN saja'));
    } else {
      statusParts.push('Belum diatur');
    }

    var opts = [
      { v: 0, l: 'Langsung' },
      { v: 60, l: '1 menit' },
      { v: 120, l: '2 menit' },
      { v: 300, l: '5 menit' },
      { v: 600, l: '10 menit' }
    ];

    box.innerHTML = '' +
      '<div class="alock-set-head">' +
        '<div class="alock-set-ico" aria-hidden="true">' +
          '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>' +
          '</svg>' +
        '</div>' +
        '<div class="grow">' +
          '<strong class="alock-set-title">Kunci Aplikasi &amp; Sidik Jari</strong>' +
          '<div class="alock-set-meta">' + statusParts.join(' · ') + '</div>' +
        '</div>' +
      '</div>' +

      (cfg.enabled
        ? '<div class="alock-set-row">' +
            '<label class="alock-set-lbl" for="alockIdleSelect">Kunci otomatis</label>' +
            '<select id="alockIdleSelect" class="alock-set-select">' +
              opts.map(function (o) {
                return '<option value="' + o.v + '"' + (cfg.idleTimeoutSec === o.v ? ' selected' : '') + '>' + o.l + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<div class="alock-set-grid">' +
            '<button type="button" class="btn alock-btn-emerald" id="alockBtnLockNow">Kunci Sekarang</button>' +
            '<button type="button" class="btn" id="alockBtnChangePin">Ubah PIN</button>' +
            (bioReady
              ? '<button type="button" class="btn" id="alockBtnToggleBio">' +
                (bioOn ? 'Matikan Sidik Jari' : 'Aktifkan Sidik Jari') + '</button>'
              : '') +
            '<button type="button" class="btn danger ghost" id="alockBtnDisable">Matikan Kunci</button>' +
          '</div>' +
          '<p class="hint alock-set-hint">' +
            (bioReady
              ? (bioOn ? 'Finger on Display aktif di pojok kanan bawah layar kunci.' : 'Ketuk Aktifkan Sidik Jari agar bisa membuka dengan sensor HP ini.')
              : 'Sidik jari tidak tersedia di tampilan ini — gunakan PIN.') +
          '</p>'
        : '<div class="alock-set-grid single">' +
            '<button type="button" class="btn alock-btn-emerald" id="alockBtnSetup">Aktifkan Kunci PIN &amp; Sidik Jari</button>' +
          '</div>' +
          '<p class="hint alock-set-hint">Melindungi seluruh tampilan aplikasi saat dibuka &amp; setelah idle (' + idleLabel(cfg.idleTimeoutSec) + '). Link nota pelanggan (nota.html) &amp; link mitra Ronce (terkunci di view mitra) tetap dapat diakses tanpa kunci pemilik.</p>');

    var btnSetup = box.querySelector('#alockBtnSetup');
    if (btnSetup) btnSetup.addEventListener('click', startSetupFlow);

    var btnLock = box.querySelector('#alockBtnLockNow');
    if (btnLock) btnLock.addEventListener('click', function () {
      state.sessionUnlocked = false;
      lockNow('unlock');
    });

    var btnChg = box.querySelector('#alockBtnChangePin');
    if (btnChg) btnChg.addEventListener('click', function () {
      startVerifiedAction(startSetupFlow);
    });

    var btnBio = box.querySelector('#alockBtnToggleBio');
    if (btnBio) btnBio.addEventListener('click', function () {
      if (isBioEnrolledHere()) {
        startVerifiedAction(disableBiometricHere);
      } else {
        startVerifiedAction(enrollBiometric);
      }
    });

    var btnDis = box.querySelector('#alockBtnDisable');
    if (btnDis) btnDis.addEventListener('click', function () {
      startVerifiedAction(function () {
        cfg.enabled = false;
        cfg.pinSalt = '';
        cfg.pinHash = '';
        cfg.updatedAt = new Date().toISOString();
        saveCfgLocal();
        pushCfgToCloud();
        disableBiometricHere();
        state.isLocked = false;
        state.sessionUnlocked = true;
        selesaikanPenungguBuka();
        if (w.Gate && w.Gate.setLocked) w.Gate.setLocked(false);
        w.document.body.classList.remove('app-locked');
        renderSettingsCard();
        toast('Kunci aplikasi dinonaktifkan');
      });
    });

    var selIdle = box.querySelector('#alockIdleSelect');
    if (selIdle) selIdle.addEventListener('change', function () {
      var val = Math.max(0, parseInt(selIdle.value, 10) || 0);
      cfg.idleTimeoutSec = val;
      cfg.updatedAt = new Date().toISOString();
      saveCfgLocal();
      pushCfgToCloud();
      renderSettingsCard();
      toast('Auto-lock: ' + idleLabel(val), 'ok');
    });
  }

  /* ---------------- Init ---------------- */
  var _inited = false;
  function init() {
    if (_inited) return;
    _inited = true;
    ensureOverlay();
    if (cfg.updatedAt) saveCfgLocal();
    renderSettingsCard();
    detectBiometrics();
    bindIdleWatchers();

    if (w.Gate && w.Gate.mode() === 'pemilik') {
      // Gerbang gerbang PIN yang mengatur urutan: PIN lokal / sesi
      // pemilik / fetch config cloud fail-closed, sebelum render.
      // Di sini cukup kunci sinkron bila config lokal aktif supaya
      // tidak ada celah tampil sebelum gerbang berjalan.
      if (!state.bypassed && !state.dibukaDariDiingat && cfg.enabled && cfg.pinHash && cfg.pinSalt) {
        lockNow('unlock');
      }
    } else if (!state.bypassed && !state.dibukaDariDiingat && cfg.enabled && cfg.pinHash && cfg.pinSalt) {
      lockNow('unlock');
      w.setTimeout(pullCfgFromCloud, 600);
    }
  }

  if (w.document.readyState === 'loading') {
    w.document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  w.AppLock = {
    init: init,
    lockNow: function () { lockNow('unlock'); },
    openSetup: startSetupFlow,
    renderSettings: renderSettingsCard,
    pullConfig: pullCfgFromCloud,
    tarikConfigCloud: pullCfgFromCloud,
    tungguBuka: tungguBuka,
    cfgLokalAktif: function () { return !!(cfg.enabled && cfg.pinHash && cfg.pinSalt); },
    pinMemori: function () { return _pinMemori; },
    hapusPinMemori: function () { _pinMemori = ''; },
    _checkBypass: checkBypass,
    verifyOwner: verifyOwner,
    verifyOwnerServer: verifyOwnerServer,
    bukaDariSesiDiingat: bukaDariSesiDiingat,
    bioSiapDipakai: bioSiapDipakai,
    verifyOwnerTicket: verifyOwnerTicket,
    isEnabled: function () { return !!(cfg.enabled && cfg.pinHash && cfg.pinSalt); },
    isLocked: function () { return !!state.isLocked; },
    _hashPin: hashPin,
    _verifyPin: verifyPin
  };
})(window);
