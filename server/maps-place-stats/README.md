# Fungsi Cloud `maps-place-stats` (Google Maps Real-Time)

Fungsi ini menjaga agar tombol **Refresh** di **Workflow → Payroll → Maps** tetap bisa mengambil angka bintang dan jumlah ulasan secara *real-time* ketika aplikasi dibuka dari hosting statis seperti Telegram Cloud (`https://app8842237612.tgcloud.ai/`).

## Cara Aktivasi (Sekali Saja)
1. Set secret kunci Google Maps (Places API New) pada project Supabase `tpolunkalvyrrwodvdov`:
   ```bash
   supabase secrets set GOOGLE_MAPS_API_KEY=ISI_KUNCI_API_ANDA
   ```
2. Deploy fungsi dengan `--no-verify-jwt`:
   ```bash
   supabase functions deploy maps-place-stats --no-verify-jwt
   ```
3. Cek kesehatan endpoint:
   ```
   https://tpolunkalvyrrwodvdov.supabase.co/functions/v1/maps-place-stats?ping=1
   ```
