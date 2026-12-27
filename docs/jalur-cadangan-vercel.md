# Jalur cadangan Vercel — Cashflow Alima pribadi (27 Des 2026)

Proyek Vercel `cashflow-alima-pribadi` (team
davinoalimakenzie-7892s-projects) terhubung Git ke repo ini,
branch produksi `main`. Setiap push ke `main` otomatis deploy
produksi; tidak perlu AI Studio/tgcloud untuk revisi.

- Yang dideploy hanya frontend statis `public/` (`vercel.json`:
  framework null, tanpa build/install, output `public`, header
  keamanan + CSP mengizinkan Supabase & Telegram WebView).
- `.vercelignore` menahan `public/assets/aistudio/` (screenshot,
  tidak dirujuk aplikasi), `server.js`, dan file server lain agar
  tidak terpublikasi.
- `/api/*` server Telegram (push, reminders, alerts, quote, vcard)
  tidak ada di jalur statis ini; `/api/market` jatuh ke fallback
  `data/market.json`. Data/sync tetap lewat Supabase seperti biasa.
- Masuk tetap PIN/sidik jari (gerbang fail-closed); tidak ada
  form email/password. URL produksi jangan disebar: gerbang PIN
  dan RLS yang belum diketatkan adalah batas keamanannya.
- URL Telegram lama dan proyek aplikasi-pusat-teknisi tidak diubah
  oleh jalur ini.
