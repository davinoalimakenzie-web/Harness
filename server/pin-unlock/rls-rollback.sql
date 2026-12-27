-- =====================================================================
-- rls-rollback.sql — Kembalikan RLS prototipe ke keadaan sebelum
-- rls-ketat.sql (audit 27 Desember 2026).
-- Proyek: tpolunkalvyrrwodvdov (Harness / prototipe) SAJA.
-- JANGAN jalankan di produk umqkeugyafavgjcotlrd.
--
-- Pakai bila sesudah pengetatan ada yang terkunci (vault pemilik
-- gagal, nota publik mati, mitra ronce/calc berhenti). Satu
-- transaksi; tidak mengubah data, hanya policy/grant/default.
-- RPC ambil_nota sengaja DIBIARKAN ada supaya frontend baru yang
-- sudah memanggil RPC tetap jalan sesudah rollback. Pengecualian:
-- bila justru RPC-nya yang rusak, hapus fungsi itu manual (baris
-- di akhir file) SESUDAH rollback ini; frontend lalu fallback ke
-- GET tabel lama karena RPC menjawab 404 dan anon notas terbuka
-- lagi oleh rollback ini.
-- Satu beda sengaja dari keadaan sebelum pengetatan: policy
-- pemilik authenticated (uid di bawah) DIPERTAHANKAN/dibuat.
-- Keadaan lama hanya punya policy anon, jadi mengembalikan persis
-- keadaan lama akan mengunci sesi PIN pemilik (authenticated)
-- yang kini sudah aktif. Anon sudah terbuka penuh oleh rollback
-- ini, jadi policy pemilik tidak menambah paparan apa pun.
-- Grant tabel untuk PUBLIC sengaja tidak dikembalikan (frontend
-- memakai role anon eksplisit). alima_pin dan service_role tidak
-- disentuh di kedua arah.
-- =====================================================================

begin;

-- --- vault: buang policy mitra ketat, kembalikan anon + pemilik ------
drop policy if exists vault_pemilik on public.vault;
drop policy if exists vault_mitra_baca on public.vault;
drop policy if exists vault_mitra_tambah on public.vault;
drop policy if exists vault_mitra_ubah on public.vault;
drop policy if exists vault_anon on public.vault;

create policy vault_anon on public.vault
  for all to anon
  using (true)
  with check (true);

create policy vault_pemilik on public.vault
  for all to authenticated
  using (auth.uid() = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1'::uuid)
  with check (auth.uid() = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1'::uuid);

-- --- notas: kembalikan anon + pemilik ---------------------------------
drop policy if exists notas_pemilik on public.notas;
drop policy if exists notas_anon on public.notas;

create policy notas_anon on public.notas
  for all to anon
  using (true)
  with check (true);

create policy notas_pemilik on public.notas
  for all to authenticated
  using (auth.uid() = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1'::uuid)
  with check (auth.uid() = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1'::uuid);

-- --- grant: kembalikan persis keadaan audit (arwdDxtm) ---------------
grant all on public.vault to anon, authenticated;
grant all on public.notas to anon, authenticated;

alter table public.vault enable row level security;
alter table public.notas enable row level security;
alter table public.alima_pin enable row level security;

-- --- default privileges: kembalikan default lama ---------------------
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated;
alter default privileges for role postgres in schema public
  grant all on sequences to anon, authenticated;
alter default privileges for role postgres in schema public
  grant all on functions to anon, authenticated;
alter default privileges for role postgres in schema public
  grant execute on functions to public;
-- (supabase_admin: best-effort, role penerap mungkin tidak berhak;
--  verifikasi pg_default_acl sesudahnya)
do $$
begin
  alter default privileges for role supabase_admin in schema public
    grant all on tables to anon, authenticated;
  alter default privileges for role supabase_admin in schema public
    grant all on sequences to anon, authenticated;
  alter default privileges for role supabase_admin in schema public
    grant all on functions to anon, authenticated;
  alter default privileges for role supabase_admin in schema public
    grant execute on functions to public;
exception when insufficient_privilege then
  raise notice 'default privileges supabase_admin tidak diubah (hak kurang)';
end $$;

commit;

-- Catatan: grant default sequences/functions di atas mengembalikan
-- hak anon/authenticated (+ execute PUBLIC untuk fungsi) bagi objek
-- baru (keadaan bawaan Supabase/Postgres saat audit). RPC
-- ambil_nota tetap ada dan tetap bisa dipanggil anon/authenticated;
-- hapus manual hanya bila RPC itu sendiri yang rusak, supaya
-- frontend fallback GET lama (lihat kepala file):
-- drop function if exists public.ambil_nota(uuid);
-- notify pgrst, 'reload schema';
