# presence-checkin — Jarvis Rumah (deteksi pulang via Wi-Fi rumah)

Edge Function ini menerima panggilan MacroDroid saat HP pemilik tersambung
ke Wi-Fi rumah, lalu mencatat kedatangan ke vault Supabase prototipe pribadi.
Fungsi ini **tidak mengirim pesan**; sambutan WhatsApp dikirim cron/hook Nava
yang mengecek `pendingGreeting`.

## Privasi & keamanan

- Opt-in: tidak mencatat apa pun sebelum `presence_home_config.enabled=true`
  dan SSID rumah diisi pemilik.
- Hanya nama SSID rumah yang dicocokkan. Tanpa GPS, tanpa kata sandi Wi-Fi,
  tanpa pelacakan lokasi lain. Riwayat kedatangan dibatasi 30 entri terakhir.
- Token acak 48 hex di baris vault terpisah `presence_home_token` (tidak
  tertimpa sinkronisasi aplikasi), perbandingan timing-safe.
- Jam tenang (default 22.00–05.00 WIB): kedatangan tetap tercatat, sambutan
  tidak diantrekan.
- Cooldown (default 240 menit): sambung-putus Wi-Fi rumah tidak menyapa
  berulang. Sambutan yang belum terkirim juga menahan antrean baru.
- Ping tanpa token tidak membocorkan nama SSID rumah.

## Baris vault

| Kunci | Isi |
|---|---|
| `presence_home_token` | `{ token }` |
| `presence_home_config` | `{ enabled, ssids[], cooldownMinutes, quietStart, quietEnd }` |
| `presence_home_state` | `{ lastArrivedAt, lastLeftAt, pendingGreeting, greetedAt, history[] }` |

## Endpoint

Basis: `https://tpolunkalvyrrwodvdov.supabase.co/functions/v1/presence-checkin`

- Uji hidup: `GET ?ping=1` → `{ ok, service, configured, nowWib }`
- Tiba di rumah: `GET ?token=<token>&ssid=<SSID rumah>`
  → `recorded: "arrived_home"` + `pendingGreeting`, atau `skipped` dengan
  alasan `cooldown` / `greeting_pending`, atau `409 not_configured`.
- Pergi (opsional): `GET ?token=<token>&ssid=<SSID rumah>&action=disconnected`
  → catat `lastLeftAt`; sambutan belum terkirim dibatalkan bila baru tiba
  <5 menit (sekadar lewat).
- Status (cron): `GET ?token=<token>&action=status`
- Sambutan terkirim (cron): `GET ?token=<token>&action=greeted`

Token juga bisa lewat header `X-Presence-Token`, SSID lewat `X-Presence-SSID`,
atau POST JSON. URL bertoken jangan dikirim lewat chat; pemilik menyalinnya
dari panel aplikasi (menyusul) langsung ke MacroDroid.

## Deploy

Sudah terdeploy v1 ACTIVE, `verify_jwt=false`, hanya proyek prototipe pribadi
`tpolunkalvyrrwodvdov`. Deploy ulang dari file ini lewat Management API
`POST /v1/projects/<ref>/functions/deploy?slug=presence-checkin` (multipart
metadata + file) atau Supabase CLI `supabase functions deploy presence-checkin
--no-verify-jwt`.
