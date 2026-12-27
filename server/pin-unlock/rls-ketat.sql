-- =====================================================================
-- rls-ketat.sql — Pengetatan RLS prototipe Cashflow Alima
-- Proyek: tpolunkalvyrrwodvdov (Harness / prototipe) SAJA.
-- JANGAN jalankan di produk umqkeugyafavgjcotlrd.
-- Disusun 27 Desember 2026 dari audit read-only (Tugas C).
-- File ini TIDAK dijalankan otomatis; penerapan manual per tahap.
--
-- Keadaan sebelum (hasil audit):
--   vault  : RLS on, policy vault_anon  ALL anon qual=true check=true
--   notas  : RLS on, policy notas_anon  ALL anon qual=true check=true
--   alima_pin: RLS on, 0 policy, anon/authenticated tanpa grant (aman)
--   Grant vault/notas: anon & authenticated arwdDxtm (termasuk
--   TRUNCATE/REFERENCES/TRIGGER/MAINTAIN).
--   Akun pemilik Auth satu-satunya: 94c8a21c-e420-4b41-8e0e-300dcc59b8a1
--   Sesi pin-unlock = sesi Auth akun itu -> auth.uid() = uid di atas.
--
-- Hasil akhir yang dituju:
--   * vault & notas: authenticated HANYA uid pemilik (semua operasi).
--   * anon vault: hanya kunci mitra ronce_data & calc_templates
--     (SELECT/INSERT/UPDATE, tanpa DELETE, isi maks 2 MB).
--     app_lock_config dan semua kunci lain tertutup untuk anon;
--     status kunci tetap dibaca pin-unlock via service_role.
--   * anon notas: TIDAK ada akses tabel langsung. Baca satu nota
--     hanya lewat RPC ambil_nota(p_token) (security definer),
--     kolom putih persis select lama (tanpa id/local_id/kolom
--     lain); nota dicabut/kedaluwarsa hanya penanda tanpa isi,
--     jadi pencabutan/kedaluwarsa ditegakkan server, bukan cuma
--     disembunyikan frontend.
--     Alasan: policy RLS tidak bisa melihat filter ?token=eq. pada
--     query PostgREST, jadi SELECT anon di tabel = anon bisa
--     me-list SEMUA nota (nama, WA, dsb). RPC adalah satu-satunya
--     cara "satu token saja" yang benar-benar ditegakkan server.
--   * service_role: tidak diubah (tetap bypass RLS, dipakai
--     pin-unlock untuk alima_pin + app_lock_config).
--   * alima_pin: tidak disentuh (sudah tertutup).
--
-- URUTAN PENERAPAN AMAN (jangan dibalik):
--   1. Backup DB prototipe (sudah ada menurut README; buat baru
--      tepat sebelum tahap 2).
--   2. Jalankan TAHAP 1 saja (RPC ambil_nota). Tidak mengubah
--      akses apa pun yang sedang berjalan.
--   3. Deploy frontend yang memanggil RPC (ambilNota di
--      public/assets/js/supabase.js: POST /rest/v1/rpc/ambil_nota
--      {p_token: token}, respons satu objek jsonb atau null, bukan
--      array; GET tabel lama hanya fallback bila RPC 404). Uji
--      tautan nota publik dari HP/browser lain (tanpa sesi) sampai
--      tampil benar, termasuk nota dicabut/kedaluwarsa. Tunggu
--      cache nota.html/supabase.js lama terganti di perangkat
--      pelanggan sebisanya; versi lama yang GET tabel langsung
--      akan berhenti sesudah tahap 2.
--   4. Pastikan sesi pemilik di HP pemilik aktif (buka aplikasi,
--      PIN, vault status aktif, Daftar Pantau tampil) dan antrean
--      sinkron kosong.
--   5. Jalankan TAHAP 2 (satu transaksi; gagal = rollback penuh).
--      Pagar anti-salah-jalan: blok tahap 2 menolak jalan kecuali
--      didahului persis sebelum bloknya, dalam query/sesi yang sama:
--        set alima.tahap2 = 'ya';
--      Jadi menjalankan SELURUH file sekaligus hanya menerapkan
--      tahap 1 lalu tahap 2 berhenti dengan error (tidak diam-diam
--      mengetatkan sebelum frontend RPC terbukti).
--   6. Uji anon/pemilik/nota/mitra (daftar uji di laporan audit),
--      lalu reset alima.tahap2; Bila ada yang terkunci: jalankan
--      rls-rollback.sql.
-- =====================================================================


-- ============================ TAHAP 1 ================================
-- RPC baca satu nota publik berdasarkan token. Aman dijalankan
-- kapan pun; belum menutup akses lama.

begin;

-- Kolom putih ditulis eksplisit (BUKAN to_jsonb(n) minus id):
-- kolom baru di notas kelak tidak otomatis ikut terkirim ke anon.
-- Dicabut/kedaluwarsa: penanda saja, isi nota tidak keluar.
create or replace function public.ambil_nota(p_token uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when coalesce(n.dicabut, false)
      then jsonb_build_object('dicabut', true)
    when n.expires_at is not null
         and n.expires_at::timestamptz < now()
      then jsonb_build_object('kedaluwarsa', true)
    else jsonb_build_object(
      'no_nota', n.no_nota,
      'token', n.token,
      'customer_name', n.customer_name,
      'whatsapp', n.whatsapp,
      'device', n.device,
      'complaint', n.complaint,
      'intake_condition', n.intake_condition,
      'handling', n.handling,
      'total_cost', n.total_cost,
      'payment_method', n.payment_method,
      'paid_at', n.paid_at,
      'service_status', n.service_status,
      'warranty', n.warranty,
      'warranty_days', n.warranty_days,
      'warranty_until', n.warranty_until,
      'expires_at', n.expires_at,
      'received_at', n.received_at,
      'taken_at', n.taken_at,
      'dicabut', coalesce(n.dicabut, false)
    )
  end
  from public.notas n
  where n.token = p_token
  limit 1
$$;

revoke all on function public.ambil_nota(uuid) from public;
grant execute on function public.ambil_nota(uuid) to anon, authenticated, service_role;
notify pgrst, 'reload schema';

commit;


-- ============================ TAHAP 2 ================================
-- Pengetatan policy + grant. Jalankan HANYA sesudah langkah 3-4
-- di kepala file terbukti. Satu transaksi penuh.

begin;

-- Pagar pengaman: berhenti bila prasyarat tidak terpenuhi.
do $$
begin
  if coalesce(current_setting('alima.tahap2', true), '') <> 'ya' then
    raise exception 'TAHAP 2 belum diizinkan: jalankan set alima.tahap2 = ''ya''; persis sebelum blok tahap 2 sesudah frontend RPC terbukti';
  end if;
  if not exists (select 1 from auth.users
                 where id = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1') then
    raise exception 'Akun pemilik tidak ditemukan; pengetatan dibatalkan';
  end if;
  if not exists (select 1 from public.alima_pin
                 where id = 1 and pin_hash is not null) then
    raise exception 'PIN server belum enrolled; pengetatan dibatalkan';
  end if;
  if to_regprocedure('public.ambil_nota(uuid)') is null then
    raise exception 'RPC ambil_nota belum ada; jalankan TAHAP 1 dulu';
  end if;
  if not (select prosecdef from pg_proc
          where oid = 'public.ambil_nota(uuid)'::regprocedure) then
    raise exception 'RPC ambil_nota bukan security definer; pengetatan dibatalkan';
  end if;
  if not has_function_privilege('anon', 'public.ambil_nota(uuid)', 'execute') then
    raise exception 'anon belum bisa execute ambil_nota; pengetatan dibatalkan';
  end if;
  -- Jangan mengunci mitra diam-diam: isi mitra yang sudah ada harus
  -- muat batas 2 MB policy di bawah sebelum policy itu dipasang.
  if exists (select 1 from public.vault
             where kunci in ('ronce_data', 'calc_templates')
               and pg_column_size(isi) > 2097152) then
    raise exception 'Isi vault mitra melebihi 2 MB; naikkan batas policy dulu';
  end if;
end $$;

-- --- vault -----------------------------------------------------------
drop policy if exists vault_anon on public.vault;
drop policy if exists vault_pemilik on public.vault;
drop policy if exists vault_mitra_baca on public.vault;
drop policy if exists vault_mitra_tambah on public.vault;
drop policy if exists vault_mitra_ubah on public.vault;

-- Pemilik terautentikasi (sesi pin-unlock): semua kunci, semua operasi.
create policy vault_pemilik on public.vault
  for all to authenticated
  using (auth.uid() = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1'::uuid)
  with check (auth.uid() = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1'::uuid);

-- Mitra ronce/calc tanpa sesi: hanya dua kunci itu, tanpa DELETE,
-- tidak bisa mengganti nama kunci ke kunci pemilik (with check),
-- dan isi dibatasi 2 MB supaya kunci mitra tidak dipakai menimbun data.
create policy vault_mitra_baca on public.vault
  for select to anon
  using (kunci in ('ronce_data', 'calc_templates'));

create policy vault_mitra_tambah on public.vault
  for insert to anon
  with check (kunci in ('ronce_data', 'calc_templates')
              and pg_column_size(isi) <= 2097152);

create policy vault_mitra_ubah on public.vault
  for update to anon
  using (kunci in ('ronce_data', 'calc_templates'))
  with check (kunci in ('ronce_data', 'calc_templates')
              and pg_column_size(isi) <= 2097152);

-- --- notas -----------------------------------------------------------
drop policy if exists notas_anon on public.notas;
drop policy if exists notas_pemilik on public.notas;

-- Tulis/baca/hapus nota hanya pemilik. Anon tidak punya policy
-- notas sama sekali; jalur publiknya RPC ambil_nota (tahap 1).
create policy notas_pemilik on public.notas
  for all to authenticated
  using (auth.uid() = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1'::uuid)
  with check (auth.uid() = '94c8a21c-e420-4b41-8e0e-300dcc59b8a1'::uuid);

-- --- grant: cabut yang berlebihan, beri yang persis dipakai ---------
-- (Mencabut TRUNCATE/REFERENCES/TRIGGER/MAINTAIN dari anon &
-- authenticated; service_role tidak disentuh.)
revoke all on public.vault from public, anon, authenticated;
revoke all on public.notas from public, anon, authenticated;

grant select, insert, update on public.vault to anon;
grant select, insert, update, delete on public.vault to authenticated;
grant select, insert, update, delete on public.notas to authenticated;
-- anon pada notas: sengaja tanpa grant apa pun.

-- RLS tetap menyala (sudah on; ditegaskan ulang, tanpa FORCE supaya
-- service_role/postgres tetap bisa bekerja seperti sekarang).
alter table public.vault enable row level security;
alter table public.notas enable row level security;
alter table public.alima_pin enable row level security;

-- --- default privileges: tabel/fungsi BARU di public tidak lagi
-- otomatis terbuka untuk anon/authenticated/PUBLIC (keadaan audit:
-- default postgres & supabase_admin memberi arwdDxtm ke anon;
-- fungsi baru juga bawaan Postgres execute untuk PUBLIC). Ini hanya
-- memengaruhi objek yang dibuat sesudahnya.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from public, anon, authenticated;
-- (supabase_admin: best-effort, role penerap mungkin tidak berhak;
--  verifikasi pg_default_acl sesudahnya)
do $$
begin
  alter default privileges for role supabase_admin in schema public
    revoke all on tables from anon, authenticated;
  alter default privileges for role supabase_admin in schema public
    revoke all on sequences from anon, authenticated;
  alter default privileges for role supabase_admin in schema public
    revoke all on functions from public, anon, authenticated;
exception when insufficient_privilege then
  raise notice 'default privileges supabase_admin tidak diubah (hak kurang)';
end $$;

commit;

-- Verifikasi sesudah tahap 2 (baca saja, hasil yang diharapkan:
-- vault: vault_pemilik + 3 policy mitra; notas: notas_pemilik saja):
-- select tablename, policyname, cmd, roles, qual, with_check
-- from pg_policies where schemaname = 'public'
-- order by tablename, policyname;
