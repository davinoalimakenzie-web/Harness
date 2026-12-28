# Deploy Telegram Cloud

Deploy aplikasi Cashflow Alima ke Telegram Cloud berjalan otomatis lewat workflow GitHub Actions "Deploy to gh-pages & Telegram Cloud (tgcloud)" setiap push ke main. Secret yang dipakai: TGCLOUD_TOKEN, token CLI Access dari @BotFather (bot -> Serverless -> CLI Access), berformat app<id>:<secret>. Token bot biasa tidak diterima.

Catatan 28 Desember 2026: secret TGCLOUD_TOKEN diperbarui pemilik, commit ini memicu deploy ulang agar aplikasi Telegram ikut kode terbaru.
