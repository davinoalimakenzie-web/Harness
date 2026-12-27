# pin-unlock — satu kesatuan PIN (tanpa email/password pemilik)

Desain final koreksi pemilik 27 Desember 2026. Pemilik hanya memakai
PIN AppLock yang sudah ada. Tidak ada form email/password di
Cashflow Alima maupun Daftar Pantau.

## Alur

1. Aplikasi dibuka → overlay memeriksa kunci tampil sinkron, data
   belum dirender. Config kunci lokal aktif → PIN/sidik jari dulu.
   Origin baru → `pin-unlock {action:status}` (hanya
   enabled/pinLength); gagal = tetap terkunci + Coba Lagi.
2. PIN benar → PIN dari memori (tidak disimpan) dikirim ke
   `pin-unlock {action:unlock}` di masing-masing proyek:
   prototipe untuk vault/notas, produk untuk Daftar Pantau.
3. Server memverifikasi hash bcrypt PIN di tabel privat
   `alima_pin` (rate limit: 5× salah kunci 5 menit, 10× kunci
   30 menit), lalu menerbitkan sesi akun pemilik via Auth Admin
   API (magic link ditukar server-side; pemilik tidak melihat
   email/password apa pun).
4. Sesi disimpan di perangkat terenkripsi AES-GCM kunci turunan
   PBKDF2 PIN (`public/assets/js/sesi-pin.js`), hanya dibuka
   sesudah PIN dimasukkan. Refresh berotasi; blob diperbarui.
5. Ganti PIN di AppLock → `action:ganti-pin` dengan sesi pemilik
   menyamakan hash server + blob terenkripsi.
6. Cabut sesi: tombol Cabut Sesi di Daftar Pantau (HP ini), atau
   Nava server-side Auth Admin `signOut(user, global)` /
   `action:cabut`. PIN bocor → buka jendela enrollment ulang.

## Aktivasi oleh Nava (sekali, kedua proyek)

1. Jalankan `schema.sql` lalu `schema-rpc.sql`.
2. Pastikan akun pemilik ada (Auth Admin API; password acak,
   tidak dicatat di mana pun). Di produk, profilnya `is_admin`.
3. Deploy `index.ts` sebagai Edge Function `pin-unlock`,
   `verify_jwt=false`, env: `ALIMA_OWNER_EMAIL`,
   `ALIMA_OWNER_USER_ID` (service role dari platform).
4. Buka jendela enrollment 30 menit (SQL di `schema.sql`) saat
   pemilik akan membuka aplikasi; PIN AppLock pertama yang ia
   masukkan menjadi hash PIN server di kedua proyek.
5. Verifikasi: buka aplikasi → PIN → Daftar Pantau langsung tampil
   tanpa form; vault memakai Bearer sesi (status `aktif`).

Selama langkah ini belum jalan, aplikasi tetap terbuka sesudah PIN
lokal dan vault berjalan transisi seperti sebelumnya; Daftar Pantau
menampilkan panel "Sesi Admin Belum Diaktifkan Server" tanpa form.

## Batas keamanan (jujur)

- PIN 4 digit pendek. Online dilindungi rate limit + lockout +
  bcrypt. Offline: blob sesi terenkripsi PBKDF2 310.000 iterasi
  membuat tebakan mahal, tetapi ciphertext yang bocor dari
  perangkat tetap bisa ditebak PIN-nya dengan usaha terbatas.
  Mitigasi: PIN 6 digit, kunci layar HP, cabut sesi server,
  refresh token berotasi.
- Sidik jari membuka aplikasi; membuka blob sesi terenkripsi tetap
  butuh PIN sekali bila sesi belum ada di memori. Sesudah itu sesi
  di memori dipakai selama aplikasi hidup.
- Alur mitra ronce/calc masih vault anon `ronce_data` /
  `calc_templates` + PIN mitra lokal (link mitra tidak rusak).
  Jangan taruh data keuangan pemilik di dua kunci itu.

## Tahap berikutnya (sesudah pin-unlock terbukti jalan)

Ketatkan RLS prototipe: vault & tulis notas hanya
`authenticated` akun pemilik; anon hanya baca satu nota via token
dan kunci mitra di atas. Jangan ketatkan sebelum enrollment +
sesi PIN terbukti di HP pemilik, supaya aplikasi Telegram lama
tidak terkunci. Backup DB sudah ada sebelum tahap ini.
