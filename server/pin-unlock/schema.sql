-- pin-unlock: verifikasi PIN pemilik di server (satu kesatuan PIN).
-- Jalankan di KEDUA proyek Supabase:
--   1) prototipe Cashflow Alima (vault/notas)
--   2) produk aplikasi pusat (Daftar Pantau)
-- Tabel privat: RLS aktif tanpa policy = tidak bisa diakses anon/
-- authenticated lewat PostgREST. Hanya Edge Function pin-unlock
-- (service_role, di server) yang membacanya. PIN tidak pernah
-- disimpan plaintext: bcrypt pgcrypto.
create extension if not exists pgcrypto;

create table if not exists public.alima_pin (
  id int primary key check (id = 1),
  pin_hash text,
  enrolled_at timestamptz,
  enrollment_until timestamptz,
  failed_count int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.alima_pin enable row level security;
-- Sengaja TANPA policy: deny-all untuk anon & authenticated.
revoke all on public.alima_pin from anon, authenticated;

insert into public.alima_pin (id) values (1)
on conflict (id) do nothing;

-- AKTIVASI oleh Nava (sekali, saat pemilik akan membuka aplikasi):
-- membuka jendela enrollment 30 menit. PIN pertama yang dimasukkan
-- pemilik di AppLock pada jendela ini menjadi hash PIN server.
--   update public.alima_pin
--      set enrollment_until = now() + interval '30 minutes',
--          pin_hash = null, failed_count = 0, locked_until = null
--    where id = 1;
--
-- CABUT / GANTI sesi server-side oleh Nava: Auth Admin API
-- signOut(user_id, 'global') + bila PIN bocor, buka jendela
-- enrollment di atas agar PIN baru terdaftar. Token/password akun
-- pemilik tidak pernah dicatat di repo/log/laporan.
