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
