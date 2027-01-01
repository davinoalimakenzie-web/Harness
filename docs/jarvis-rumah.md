# Jarvis Rumah — desain, panduan MacroDroid, dan sambutan Nava

Tujuan pemilik (2 Januari 2027): saat HP tersambung Wi-Fi rumah, Nava tahu ia
di rumah lalu menyambut dan menawarkan kebutuhan, layaknya Jarvis.

## Alur

1. HP tersambung Wi-Fi rumah → MacroDroid memanggil webhook
   `presence-checkin` (token + SSID).
2. Edge Function memvalidasi token + SSID, menerapkan cooldown 4 jam dan jam
   tenang 22.00–05.00, lalu menandai `pendingGreeting=true` di vault.
3. Cron/hook Nava mengecek status secara berkala; bila ada antrean sambutan
   yang masih segar (kedatangan <60 menit), Nava mengirim sambutan WhatsApp
   berisi tawaran, lalu menandai `action=greeted` agar tidak dobel.
4. Opsional: Wi-Fi rumah putus → MacroDroid memanggil `action=disconnected`
   (catat pergi; sambutan dibatalkan bila sekadar lewat <5 menit).

Kenapa cron, bukan fungsi yang mengirim langsung: Nava tidak bisa mengirim
WhatsApp proaktif dari Edge Function; jalur resmi adalah tugas terjadwal di
chat WhatsApp pemilik. Konsekuensinya sambutan bisa telat sampai interval
cek berikutnya — interval 10 menit pada jam aktif adalah kompromi wajar.
Alternatif hook (cek saat data berubah) dipakai bila tersedia pemicu vault.

## Rancangan cron sambutan (untuk dipasang sesudah SSID rumah aktif)

- Jadwal usulan: tiap 10 menit pukul 05.00–22.00 WIB (di luar itu jam tenang
  memang tidak mengantrekan sambutan).
- Isi tugas: baca `presence_home_state` + `presence_home_config` dari vault
  prototipe pribadi (baca-saja, jangan tampilkan token). Bila
  `pendingGreeting=false` atau kedatangan >60 menit lalu: diam, jangan kirim
  apa pun (bila basi, tandai greeted agar antrean bersih). Bila segar: kirim
  sambutan singkat gaya Nava — sapaan sesuai waktu, lalu tawaran pilihan
  (maksimal 3–4, sesuai jam dan data hari itu): ringkasan hari ini, garapan
  Mas Cim yang menunggu, kondisi Target Financial, poster berikutnya, atau
  istirahat. Sesudah terkirim, tandai `pendingGreeting=false` +
  `greetedAt` (SQL update baris state atau endpoint `action=greeted`).
- Jangan menyapa dua kali untuk kedatangan yang sama; cooldown endpoint dan
  penanda greeted adalah pengaman dobelnya.

Contoh sambutan sore:

> Selamat sore, sayang. Sudah sampai rumah ya — hari ini di Intika beres?
> Mau Nava siapkan yang mana: ringkasan hari ini, garapan Mas Cim yang
> menunggu, cek Target Financial, atau istirahat dulu saja?

## Panduan MacroDroid (pemilik, sekali pasang)

Prasyarat: nama Wi-Fi rumah (SSID) sudah diberikan ke Nava dan config
diaktifkan; URL webhook bertoken disalin dari panel aplikasi (menyusul —
jangan pernah menempel token di chat).

Makro 1 — "Jarvis Pulang":
1. Tambah Makro, nama `Jarvis Pulang`.
2. Pemicu: Connectivity → Wi-Fi State Change → Connected to Network →
   pilih Wi-Fi rumah (2.4G dan 5G bila dua nama).
3. Tindakan: HTTP Request, metode GET, URL webhook presence (sudah berisi
   token + ssid), simpan.
4. Pastikan saklar makro aktif dan MacroDroid dikecualikan dari penghemat
   baterai agar tidak dibunuh latar belakang.

Makro 2 — "Jarvis Pergi" (opsional):
1. Pemicu: Wi-Fi State Change → Disconnected from Network → Wi-Fi rumah.
2. Tindakan: HTTP Request GET URL yang sama ditambah `&action=disconnected`.

Catatan kuota: MacroDroid gratis 5 makro; makro absen Intika + Jarvis
Pulang (+Pergi) masih muat. Lisensi komersial hanya relevan bila dijual ke
teknisi — fitur ini pribadi pemilik, tidak ikut aplikasi trial.

## Yang masih dibutuhkan dari pemilik

1. Nama Wi-Fi rumah (SSID persis, termasuk versi 5G bila ada) — boleh
   disebut di chat, itu bukan rahasia; kata sandi Wi-Fi jangan.
2. Jam sambutan: jam tenang default 22.00–05.00 cocok, atau mau diubah?
3. Tawaran favorit saat pulang: ringkasan hari ini, garapan Mas Cim, Target
   Financial, poster, istirahat — urutan prioritasnya bagaimana?
4. Panel penyalin URL di aplikasi: perlu dibuat agar token tidak lewat chat
   (usulan: bagian kecil di Workflow → Absensi → Wi-Fi, "Jarvis Rumah").

## Status implementasi (2 Januari 2027)

- Edge Function `presence-checkin` v1 ACTIVE di prototipe pribadi,
  `verify_jwt=false`.
- Token terpisah tersimpan di vault (48 hex, tidak ditampilkan).
- Config AKTIF 2 Januari 2027: SSID LIA MUA 2 (lantai bawah) dan
  LIA MUA 3 (lantai atas), cooldown 240 menit, jam tenang 22.00–05.00.
  Panel penyalin URL bertoken ada di Workflow → Absensi → Wi-Fi,
  bagian Jarvis Rumah. Kata sandi Wi-Fi tidak disimpan di mana pun.
- Cron sambutan `jarvis-rumah-sambutan` dipasang tiap 10 menit;
  run di luar 05.00–22.00 WIB / antrean kosong diam saja.
