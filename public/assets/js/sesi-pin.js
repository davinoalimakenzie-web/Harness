/* ===================================================================
   sesi-pin.js — Penyimpanan sesi server TERENKRIPSI kunci turunan PIN.

   Sesi admin pusat (Daftar Pantau) dan sesi vault pemilik disediakan
   server lewat Edge Function pin-unlock sesudah PIN AppLock benar
   (lihat server/pin-unlock/). Pemilik tidak pernah mengetik
   email/password. Refresh token tidak disimpan plaintext:
   AES-GCM-256 dengan kunci PBKDF2-SHA256(PIN, salt acak, 310.000
   iterasi). Blob hanya bisa dibuka sesudah PIN dimasukkan lagi.

   Batas jujur: PIN 4 digit tetap pendek. Bila ciphertext bocor dari
   perangkat, penyerang bisa menebak PIN offline (PBKDF2 membuat tiap
   tebakan mahal, tetapi 10.000 kombinasi tetap terbatas). Mitigasi:
   PIN 6 digit disarankan, kunci layar HP, rate limit + hash bcrypt
   PIN di server, refresh token berotasi, dan sesi bisa dicabut
   server (Admin API) / diganti dengan ganti PIN. Sidik jari membuka
   aplikasi, tetapi membuka blob sesi tetap butuh PIN sekali bila
   sesi belum ada di memori — itu harga enkripsi-ke-PIN yang murni.
   =================================================================== */
(function (w) {
  'use strict';

  var ITERASI = 310000;

  function b64(buf) {
    var bytes = new Uint8Array(buf);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return w.btoa(bin);
  }
  function unb64(s) {
    var bin = w.atob(String(s || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bisaCrypto() {
    return !!(w.crypto && w.crypto.subtle && typeof w.TextEncoder === 'function');
  }
  function kunciDariPin(pin, salt) {
    return w.crypto.subtle.importKey(
      'raw', new w.TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveKey']
    ).then(function (bahan) {
      return w.crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: salt, iterations: ITERASI, hash: 'SHA-256' },
        bahan, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    });
  }

  function simpan(kunciStorage, sesi, pin) {
    if (!sesi || !pin || !bisaCrypto()) return Promise.resolve(false);
    var salt = w.crypto.getRandomValues(new Uint8Array(16));
    var iv = w.crypto.getRandomValues(new Uint8Array(12));
    return kunciDariPin(pin, salt).then(function (kunci) {
      return w.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv }, kunci,
        new w.TextEncoder().encode(JSON.stringify(sesi)));
    }).then(function (cipher) {
      w.localStorage.setItem(kunciStorage, JSON.stringify({
        v: 1, salt: b64(salt), iv: b64(iv), data: b64(cipher)
      }));
      return true;
    }).catch(function () { return false; });
  }

  function baca(kunciStorage, pin) {
    if (!pin || !bisaCrypto()) return Promise.resolve(null);
    var blob = null;
    try { blob = JSON.parse(w.localStorage.getItem(kunciStorage) || 'null'); } catch (e) {}
    if (!blob || blob.v !== 1 || !blob.data) return Promise.resolve(null);
    return kunciDariPin(pin, unb64(blob.salt)).then(function (kunci) {
      return w.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: unb64(blob.iv) }, kunci, unb64(blob.data));
    }).then(function (plain) {
      return JSON.parse(new w.TextDecoder().decode(plain));
    }).catch(function () { return null; });   // PIN salah / blob rusak
  }

  function ada(kunciStorage) {
    try {
      var raw = w.localStorage.getItem(kunciStorage);
      if (!raw) return false;
      var blob = JSON.parse(raw);
      return !!(blob && blob.v === 1 && blob.data);
    } catch (e) { return false; }
  }
  function hapus(kunciStorage) {
    try { w.localStorage.removeItem(kunciStorage); } catch (e) {}
  }

  w.SesiPin = {
    simpan: simpan, baca: baca, ada: ada, hapus: hapus,
    bisaCrypto: bisaCrypto, ITERASI: ITERASI
  };
})(window);
