# Catatan sinkronisasi ruang — satu kesatuan PIN (27 Des 2026)

Untuk parent yang merevisi ruang lewat artifact tools sesudah kode
GitHub siap. Ruang dan Telegram harus sama persis dengan repo ini.

## Yang berubah (wajib ikut ke ruang)

- TIDAK ada form email/password di mana pun, termasuk Daftar
  Pantau. Hapus form Masuk Admin lama dari ruang.
- File baru: `public/assets/js/sesi-pin.js`,
  `public/assets/js/gerbang-pin.js` (dimuat sesudah `supabase.js`,
  sebelum `sync.js`/`app-lock.js`/`app.js`).
- Overlay gerbang sinkron di `public/index.html` (CSS + div +
  script kecil sesudah `<body>`): data tidak dirender sebelum PIN.
- File diubah: `supabase.js`, `app-lock.js`, `app.js`, `sync.js`,
  `fb-poster-sync.js`, `ronce-sync.js`, `calc-sync.js`,
  `daftar-pantau.js`, `index.html`, `nota.html`, `ronce.html`,
  `service.html` (versi cache `?v=20261227b`).
- Daftar Pantau: sesudah PIN dibuka langsung tampil. Panel tanpa
  form hanya untuk: perlu PIN sekali (sidik jari + blob sesi
  terenkripsi), sesi admin belum diaktifkan server, PIN server
  ditolak, atau jaringan gagal — semua dengan tombol PIN/Coba Lagi.
- Server: `server/pin-unlock/` (schema.sql, schema-rpc.sql,
  index.ts, README.md) diaktifkan Nava di kedua proyek Supabase.

## Diagnosis login Daftar Pantau gagal "email atau password salah"

Bukti kode: Daftar Pantau dan aplikasi pusat memakai proyek
Supabase, publishable key, dan endpoint Auth yang sama persis
(`umqkeugyafavgjcotlrd`, `/auth/v1/token?grant_type=password`),
dan pemilik berhasil masuk aplikasi pusat 21.13 WIB sesudah reset
password. Jadi password server bukan masalahnya. Perbedaan yang
tersisa ada di sisi form Daftar Pantau versi yang dibuka pemilik
(ruang/Telegram cache lama): form itu tidak mengisi email otomatis
dan bergantung pada ketikan manual email+password di WebView
(autocapitalize/autocorrect/cache versi lama mudah mengubah atau
salah email), sedangkan aplikasi pusat berhasil dengan kredensial
yang sama. Kesimpulan: kegagalan di lapisan form/cache, bukan akun.
Solusi final menghapus form itu sama sekali — sesi admin
diterbitkan server dari PIN yang sudah dimasukkan di AppLock.

## Langkah pemilik (persis, tanpa email/password)

1. Nava mengaktifkan pin-unlock server + membuka jendela
   enrollment 30 menit di kedua proyek.
2. Pemilik membuka Cashflow Alima versi baru, memasukkan PIN
   seperti biasa. PIN pertama itu mendaftarkan hash PIN server.
3. Buka Lainnya > Alat > Daftar Pantau: langsung tampil data
   teknisi, tanpa form apa pun.
4. Berikutnya cukup PIN/sidik jari seperti biasa. Bila membuka
   dengan sidik jari dan sesi terenkripsi belum terbuka, Daftar
   Pantau meminta PIN sekali lewat PIN pad yang sama.

## Perbaikan sinkronisasi data sebagian/basi (27 Des 2026 malam)

Gejala: sesudah enrollment PIN, ruang menampilkan sebagian data
(Des 2026 -139.000, 1 input hari ini) padahal cloud `cashflow_data`
364 transaksi. Diagnosis kode: render lokal jalan sebelum pull
selesai (label basi kecil), timeout vault 12 detik lewat proxy,
respons rusak/terpotong dianggap "baris kosong" (pull dikira
berhasil, push lokal sebagian bisa menimpa cloud), snapshot
`app:*` ~1MB bisa memblokir antrean push, dan indikator hijau
walau pull gagal.

File wajib disalin ke ruang (versi cache `?v=20261227d`):
`public/assets/js/sync.js`, `supabase.js`, `ruang-proxy.js`,
`app.js`, serta `public/index.html`, `nota.html`, `ronce.html`,
`service.html` (hanya bump versi cache di 4 HTML itu).

Syarat server action proxy ruang (di luar repo): GET/POST/PATCH/
DELETE + query string apa adanya; badan respons/push utuh tanpa
pemotongan (cashflow ~210KB, snapshot s.d. ~900KB); bila batas
ukuran terlampaui jawab error/413 atau `{truncated:true}`, jangan
memotong `bodyText` diam-diam.

Uji: `node tests/sync-ruang.test.cjs` (9 skenario mock: local
kosong/stale/baru, pull gagal/terpotong, respons >1MB via proxy,
anti-timpa, antrean snapshot 413, fallback snapshot kemarin).

## Sesi diingat ruang + sidik jari jujur (28 Des 2026 malam, v20261228f)

Gejala pemilik 19.26 WIB: tiap masuk ruang muncul layar
"Memeriksa Kunci… Memeriksa konfigurasi kunci di server…", lalu pad
PIN dengan pesan merah "Perangkat tidak mendukung biometrik ·
gunakan PIN", tombol sidik jari tidak berfungsi di ruang. Web
tgcloud lancar. Akar: localStorage origin ruang tidak persisten
antar masuk (config kunci + blob sesi terenkripsi PIN hilang tiap
masuk), sehingga gerbang selalu jalur origin-baru fail-closed, dan
WebAuthn tidak tersedia di webview ruang tetapi tombol sidik jari
tetap tampil. Perbaikan klien sudah di repo (v20261228f); yang
masih wajib diimplementasikan builder ruang adalah kontrak server
di bawah ini. Tanpa kontrak itu klien jatuh aman ke pad PIN server
langsung (tanpa skeleton memeriksa, tanpa pesan merah biometrik),
dan PIN benar sekali tetap membuka aplikasi.

### Kontrak server action proxy ruang (wajib, persis)

1. `window.__ALIMA_PROXY__` tetap ada dan disuntikkan SEBELUM skrip
   aplikasi dimuat, idealnya sebelum skrip gerbang inline di
   `index.html` (supaya overlay awal bisa netral dari hint sesi
   diingat). `ruang-proxy.js` mengalihkan endpoint lokal
   `/api/alima-session/status` dan `/api/alima-session/forget` ke
   proxy sama seperti `/api/market` dkk.
2. `GET /api/alima-session/status` ->
   `{remembered:boolean, expires_at?:string, admin_remembered?:boolean}`.
   `remembered` = sesi pemilik vault (host
   `tpolunkalvyrrwodvdov.supabase.co`) tersimpan dan masih bisa
   di-refresh; `admin_remembered` = sesi admin Daftar Pantau (host
   `umqkeugyafavgjcotlrd.supabase.co`). Bila access token tersimpan
   kedaluwarsa, coba refresh sekali di server; refresh gagal/ditolak
   = hapus simpanan itu dan jawab `false` untuknya. Refresh token
   TIDAK PERNAH dikembalikan ke klien. Endpoint ini hanya untuk
   pemilik ruang yang terautentikasi di platform ruang; jangan
   jawab remembered untuk pengunjung lain.
3. `POST /api/alima-session/forget` dengan badan
   `{scope:'pemilik'|'admin'|'semua'}` (bawaan `semua`): hapus
   simpanan sesi sesuai scope, jawab `{ok:true}`. Klien memanggilnya
   saat cabut sesi, logout Daftar Pantau, dan ganti PIN sukses.
4. Mengingat sesi: saat permintaan `POST /functions/v1/pin-unlock`
   dengan badan `{action:'unlock', pin}` ke salah satu dari dua host
   Supabase di atas menjawab sukses berisi sesi
   (`session.refresh_token` atau `refresh_token`), simpan refresh
   token (+ access token + expires_at) di DB ruang server-side,
   terenkripsi at-rest, terpisah per host (pemilik vs admin, jangan
   pernah tertukar antar host). Respons diteruskan ke klien apa
   adanya (klien menyimpan salinannya terenkripsi PIN seperti
   sekarang, tanpa refresh token di ruang).
5. Menyuntikkan Authorization: untuk permintaan berikutnya ke dua
   host itu yang kelasnya pemilik/admin, bila klien tidak punya sesi
   sah — header Authorization tidak ada, atau `Bearer` sama dengan
   publishable/anon key proyek itu — ganti/tambah
   `Authorization: Bearer <access token hasil refresh server-side>`
   (refresh dulu bila kedaluwarsa, simpan rotasi refresh token
   barunya). Bila klien membawa access token pengguna sendiri,
   teruskan apa adanya, jangan ditimpa. Bila refresh gagal: hapus
   simpanan dan teruskan permintaan tanpa suntikan (server tujuan
   menjawab 401; klien membersihkan tanda diingat dan meminta PIN).
6. Jangan pernah menyuntikkan sesi pemilik/admin untuk permintaan
   publik/anon/mitra: `POST /rest/v1/rpc/ambil_nota`, GET nota
   publik `?token=eq.`, GET vault kunci `app_lock_config`,
   `calc_templates`, `ronce_data`, dan pin-unlock
   `action:'status'|'unlock'` (unlock adalah pembuktian PIN itu
   sendiri). Klasifikasi kelas pemilik persis seperti
   `klasifikasi()` di `public/assets/js/supabase.js`; Daftar Pantau
   admin = semua permintaan ke host produk selain pin-unlock
   status/unlock dan sesi dukungan teknisi (bearer eksplisit teknisi
   tidak boleh ditimpa).
7. Ganti PIN: permintaan pin-unlock `{action:'ganti-pin'}` yang
   sukses wajib melupakan simpanan sesi host itu (klien juga
   memanggil forget). Logout (`POST /auth/v1/logout`) yang sukses
   lewat suntikan wajib melupakan simpanan host itu.
8. PIN, refresh token, dan access token tidak boleh dicatat di log
   server action. Badan respons/push tetap utuh tanpa pemotongan
   seperti syarat proxy sebelumnya.

### Perilaku klien v20261228f

- Gerbang: `Supa.sesiPin.statusDiingat()` (timeout 3 detik, hanya
  bila `__ALIMA_PROXY__` ada) dicek paling dulu. Remembered ->
  langsung buka tanpa layar memeriksa konfigurasi dan tanpa PIN,
  sync jalan berlabel memuat, config kunci diverifikasi di latar
  (hanya PIN yang diganti di tempat lain yang mengunci lagi).
- `req()` kelas pemilik boleh jalan tanpa sesi memori bila sesi
  diingat (proxy menyuntik); 401 pada suntikan membersihkan tanda
  dan memicu perlu PIN. `pastikanSesiPin()` mengecek status diingat
  sebelum minta PIN. Daftar Pantau memakai bridge yang sama
  (`admin_remembered`, profil lewat `/auth/v1/user` tersuntik),
  tetap tanpa password.
- Cache status kunci terakhir (enabled/pinLength/updatedAt) di
  localStorage: cache ada -> langsung pad PIN server (PIN
  diverifikasi pin-unlock) atau buka bila kunci nonaktif, verifikasi
  latar; skeleton memeriksa layar penuh hanya bila belum pernah
  terverifikasi sama sekali. `statusKunci` timeout 8 detik dengan
  pesan jelas.
- Sidik jari jujur: tombol sidik jari hanya tampil bila biometrik
  tersedia DAN terdaftar di origin ini; bila tidak, slotnya
  disembunyikan (layout pad tetap rapi), subjudul "Masukkan PIN
  untuk membuka aplikasi", tidak ada pesan merah biometrik, hint
  pengaturan netral. Bila WebAuthn tersedia, alur daftar sekali
  yang sudah ada tetap jalan.
- Base URL tetap tgcloud, anon tetap ditolak, data cloud tidak
  disentuh perbaikan ini.

Uji: `node tests/sync-ruang.test.cjs` termasuk skenario sesi
diingat (status remembered -> permintaan pemilik jalan tanpa PIN,
401 membersihkan tanda) dan cache config.
