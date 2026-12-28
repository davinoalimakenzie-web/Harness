# Base URL Cashflow Alima pribadi — Telegram Cloud (28 Des 2026)

Keputusan pemilik 28 Desember 2026: base URL aplikasi pribadi
memakai Telegram Cloud, tidak memakai Vercel sebagai jalur utama.

- Base URL kanonis: https://app8842237612.tgcloud.ai/
  (`public/assets/js/base-url.js`, `window.ALIMA_BASE_URL`).
- Tautan yang dibagikan (workflow/absensi, mitra Ronce, nota
  pelanggan, vCard) selalu menunjuk ke base URL itu, termasuk
  bila aplikasi dibuka dari Ruang Muse.
- Deploy: push ke `main` menjalankan workflow GitHub
  "Deploy to gh-pages & Telegram Cloud (tgcloud)"; job tgcloud
  mendorong `public/` ke Telegram Cloud memakai secret
  `TGCLOUD_TOKEN` (token CLI Access @BotFather).
- Ruang Muse `cashflow-alima-2` memuat frontend yang sama plek
  dari repo ini; panggilan keluar lewat server action proxy
  ruang (CSP ruang memblokir iframe/fetch langsung ke tgcloud),
  jadi ruang bukan iframe tgcloud.
- Data/sinkronisasi tetap lewat Supabase dengan gerbang PIN;
  anon ditolak RLS, Daftar Pantau tanpa password sesudah PIN.
- Aplikasi pusat teknisi `aplikasi-pusat-teknisi.vercel.app`
  adalah produk terpisah dan tidak diubah oleh keputusan ini.
