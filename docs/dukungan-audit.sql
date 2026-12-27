-- Audit Mode Dukungan Daftar Pantau (27 Des 2026).
-- Dicatat saat pemilik masuk/keluar "Akses Akun Teknisi".
-- TIDAK PERNAH mencatat PIN/password teknisi.
-- Hanya admin pusat yang bisa menulis (lewat RPC) dan membaca (RLS).
create table if not exists public.dukungan_audit (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid references public.shops(id) on delete set null,
  nama_konter text,
  admin_id uuid,
  kejadian text not null check (kejadian in ('masuk', 'keluar')),
  created_at timestamptz not null default now()
);
comment on table public.dukungan_audit is
  'Audit masuk/keluar Mode Dukungan Daftar Pantau. Tanpa PIN/password.';

alter table public.dukungan_audit enable row level security;
revoke all on public.dukungan_audit from anon;
revoke all on public.dukungan_audit from authenticated;
grant select on public.dukungan_audit to authenticated;
grant all on public.dukungan_audit to service_role;

drop policy if exists dukungan_audit_admin_select on public.dukungan_audit;
create policy dukungan_audit_admin_select on public.dukungan_audit
  for select to authenticated
  using (public.is_admin());

create or replace function public.admin_catat_dukungan(p_shop uuid, p_kejadian text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_nama text;
  v_id uuid;
begin
  if not public.is_admin() then
    raise exception 'Hanya admin pusat yang bisa mencatat audit dukungan.';
  end if;
  if p_kejadian not in ('masuk', 'keluar') then
    raise exception 'Kejadian audit tidak valid.';
  end if;
  select nama_aplikasi into v_nama from public.shops where id = p_shop;
  if v_nama is null then
    raise exception 'Toko teknisi tidak ditemukan.';
  end if;
  insert into public.dukungan_audit (shop_id, nama_konter, admin_id, kejadian)
  values (p_shop, v_nama, auth.uid(), p_kejadian)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'shop_id', p_shop, 'kejadian', p_kejadian);
end;
$function$;

revoke all on function public.admin_catat_dukungan(uuid, text) from public;
revoke all on function public.admin_catat_dukungan(uuid, text) from anon;
grant execute on function public.admin_catat_dukungan(uuid, text) to authenticated;
