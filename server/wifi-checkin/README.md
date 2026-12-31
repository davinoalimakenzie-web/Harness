# wifi-checkin — Webhook Permanen Auto-Absen Wi-Fi Kantor (Supabase)

Edge Function ini menyediakan tautan HTTPS permanen agar MacroDroid, Tasker, atau iOS Shortcuts dapat mencatat absensi otomatis saat HP tersambung ke **`INTIKA PHONEPART`** atau **`INTIKA PHONEPART_5G`**, lalu langsung memperbarui `vault.workflow_data` di Supabase.

Catatan keamanan: kata sandi Wi-Fi tidak pernah disimpan atau dipakai oleh fungsi ini. Keamanan dijaga oleh token rahasia perangkat (`wifiAuto.token`) dan daftar putih SSID kantor.

## Cara Deploy (1x saja)

1. Deploy `server/wifi-checkin/index.ts` ke proyek Supabase `tpolunkalvyrrwodvdov` sebagai Edge Function bernama **`wifi-checkin`** dengan **`verify_jwt = false`**:
   - Lewat Supabase CLI:
     ```bash
     supabase functions deploy wifi-checkin --no-verify-jwt
     ```
   - Atau lewat Dashboard Supabase → **Edge Functions** → **New Function** (`wifi-checkin`) → tempel isi `index.ts` → matikan **Verify JWT**.
2. **(Opsional)** Agar notifikasi konfirmasi juga terkirim ke Bot Telegram, tambahkan secret di **Edge Functions → Secrets**:
   - `TELEGRAM_BOT_TOKEN` — token bot Telegram Anda.
   - `TELEGRAM_CHAT_ID` — chat ID Telegram penerima konfirmasi.
3. Buka aplikasi Alima → **Workflow → Absensi → Wi-Fi** → tekan **Cek Koneksi Webhook**. Jika status berubah menjadi **Aktif**, salin URL **Webhook Permanen** dan pasang di MacroDroid, Tasker, atau iOS Shortcuts.

## Format Endpoint

- Uji koneksi (tanpa mencatat absen):
  `GET /functions/v1/wifi-checkin?ping=1`
- Check-in otomatis:
  `GET /functions/v1/wifi-checkin?token=<wifiToken>&ssid=INTIKA%20PHONEPART_5G`
  (Juga mendukung `POST` JSON `{ "token": "...", "ssid": "..." }` atau header `X-Wifi-Token` / `X-Wifi-SSID`.)

## Aturan Waktu & Anti-Duplikasi

- Tersambung **≤ 09:00 WIB** → tercatat **`masuk`** (`09:00`, tidak telat).
- Tersambung **> 09:00 WIB** → tercatat **`terlambat`** mengikuti jam aktual WIB beserta durasi keterlambatan.
- Jika tanggal hari ini sudah memiliki catatan `masuk`, `terlambat`, atau `libur`, permintaan baru diabaikan (`skipped: true`) sehingga pindah sinyal 2.4G ↔ 5G tidak menimpa jam masuk maupun mengirim notifikasi ulang.
