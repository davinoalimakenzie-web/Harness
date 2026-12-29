-- =============================================================================
-- MIGRASI GABUNGAN DAFTAR PANTAU BAYAR (IDEMPOTEN — AMAN DIJALANKAN ULANG)
-- Proyek: Supabase Pusat (https://umqkeugyafavgjcotlrd.supabase.co)
-- Berisi:
--   1. Chat Dua Arah (pantau_chat_messages + lampiran privat + Realtime)
--   2. Program Referral Otomatis (+30 hari kelipatan saat topup pertama)
--   3. Maintenance Akun (catatan admin, status masalah & riwayat perbaikan)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. CHAT DUA ARAH (MAINTENANCE, KOMPLAIN & KONFIRMASI PEMBAYARAN)
-- -----------------------------------------------------------------------------
create table if not exists public.pantau_chat_messages (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  sender_role text not null check (sender_role in ('admin', 'teknisi')),
  sender_id uuid not null default auth.uid(),
  sender_name text not null default '',
  category text not null default 'umum'
    check (category in ('umum', 'maintenance', 'komplain', 'pembayaran')),
  body text not null default '' check (char_length(body) <= 2000),
  card_payload jsonb,
  attachment_path text,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint pantau_chat_not_empty check (
    char_length(btrim(body)) > 0
    or card_payload is not null
    or (attachment_path is not null and char_length(btrim(attachment_path)) > 0)
  )
);

comment on table public.pantau_chat_messages is
  'Pesan chat dua arah Daftar Pantau Bayar (maintenance, komplain, konfirmasi bayar) terisolasi per shop_id.';

create index if not exists idx_pantau_chat_shop_created
  on public.pantau_chat_messages (shop_id, created_at desc);

create index if not exists idx_pantau_chat_unread
  on public.pantau_chat_messages (shop_id, sender_role)
  where read_at is null;

alter table public.pantau_chat_messages enable row level security;
revoke all on public.pantau_chat_messages from anon;
revoke all on public.pantau_chat_messages from authenticated;
grant select, insert on public.pantau_chat_messages to authenticated;
grant all on public.pantau_chat_messages to service_role;

drop policy if exists pantau_chat_select on public.pantau_chat_messages;
create policy pantau_chat_select on public.pantau_chat_messages
  for select to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.shop_members sm
      where sm.shop_id = pantau_chat_messages.shop_id
        and sm.user_id = auth.uid()
    )
  );

drop policy if exists pantau_chat_insert_admin on public.pantau_chat_messages;
create policy pantau_chat_insert_admin on public.pantau_chat_messages
  for insert to authenticated
  with check (
    public.is_admin()
    and sender_role = 'admin'
    and sender_id = auth.uid()
    and (
      attachment_path is null
      or split_part(attachment_path, '/', 1) = shop_id::text
    )
  );

drop policy if exists pantau_chat_insert_teknisi on public.pantau_chat_messages;
create policy pantau_chat_insert_teknisi on public.pantau_chat_messages
  for insert to authenticated
  with check (
    sender_role = 'teknisi'
    and sender_id = auth.uid()
    and exists (
      select 1 from public.shop_members sm
      where sm.shop_id = pantau_chat_messages.shop_id
        and sm.user_id = auth.uid()
    )
    and (
      attachment_path is null
      or split_part(attachment_path, '/', 1) = shop_id::text
    )
  );

create or replace function public.pantau_mark_chat_read(p_shop uuid)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_is_admin boolean := coalesce(public.is_admin(), false);
  v_is_member boolean := false;
  v_target_role text;
  v_count integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Harus masuk terlebih dahulu.';
  end if;

  if v_is_admin then
    v_target_role := 'teknisi';
  else
    select exists (
      select 1 from public.shop_members sm
      where sm.shop_id = p_shop and sm.user_id = auth.uid()
    ) into v_is_member;

    if not v_is_member then
      raise exception 'Tidak memiliki akses ke ruang chat konter ini.';
    end if;
    v_target_role := 'admin';
  end if;

  update public.pantau_chat_messages
  set read_at = now()
  where shop_id = p_shop
    and sender_role = v_target_role
    and read_at is null;

  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

revoke all on function public.pantau_mark_chat_read(uuid) from public;
revoke all on function public.pantau_mark_chat_read(uuid) from anon;
grant execute on function public.pantau_mark_chat_read(uuid) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pantau-chat-attachments',
  'pantau-chat-attachments',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists pantau_chat_obj_select on storage.objects;
create policy pantau_chat_obj_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'pantau-chat-attachments'
    and (
      public.is_admin()
      or exists (
        select 1 from public.shop_members sm
        where sm.shop_id::text = (storage.foldername(name))[1]
          and sm.user_id = auth.uid()
      )
    )
  );

drop policy if exists pantau_chat_obj_insert on storage.objects;
create policy pantau_chat_obj_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'pantau-chat-attachments'
    and (
      public.is_admin()
      or exists (
        select 1 from public.shop_members sm
        where sm.shop_id::text = (storage.foldername(name))[1]
          and sm.user_id = auth.uid()
      )
    )
  );

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'pantau_chat_messages'
    ) then
      alter publication supabase_realtime add table public.pantau_chat_messages;
    end if;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2. MAINTENANCE AKUN (CATATAN, STATUS MASALAH & RIWAYAT PERBAIKAN)
--    Catatan: TIDAK PERNAH menyimpan PIN atau password asli.
-- -----------------------------------------------------------------------------
create table if not exists public.shop_maintenance_notes (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  issue_status text not null default 'normal'
    check (issue_status in ('normal', 'pantau', 'kendala', 'selesai')),
  admin_note text not null default '' check (char_length(admin_note) <= 2000),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);

comment on table public.shop_maintenance_notes is
  'Catatan internal masalah akun & status tindak lanjut admin pada tab Maintenance.';

create table if not exists public.account_maintenance_logs (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  action text not null check (char_length(action) <= 60),
  summary text not null default '' check (char_length(summary) <= 500),
  admin_id uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists idx_maint_logs_shop_created
  on public.account_maintenance_logs (shop_id, created_at desc);

alter table public.shop_maintenance_notes enable row level security;
revoke all on public.shop_maintenance_notes from anon;
revoke all on public.shop_maintenance_notes from authenticated;
grant select on public.shop_maintenance_notes to authenticated;
grant all on public.shop_maintenance_notes to service_role;

drop policy if exists maint_notes_admin_select on public.shop_maintenance_notes;
create policy maint_notes_admin_select on public.shop_maintenance_notes
  for select to authenticated
  using (public.is_admin());

alter table public.account_maintenance_logs enable row level security;
revoke all on public.account_maintenance_logs from anon;
revoke all on public.account_maintenance_logs from authenticated;
grant select on public.account_maintenance_logs to authenticated;
grant all on public.account_maintenance_logs to service_role;

drop policy if exists maint_logs_admin_select on public.account_maintenance_logs;
create policy maint_logs_admin_select on public.account_maintenance_logs
  for select to authenticated
  using (public.is_admin());

create or replace function public.admin_maintenance_update_account(
  p_shop uuid,
  p_status text default null,
  p_jatuh_tempo date default null,
  p_note text default '',
  p_issue_status text default 'normal'
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_parts text[] := array[]::text[];
  v_clean_note text := left(coalesce(p_note, ''), 2000);
  v_issue text := coalesce(nullif(p_issue_status, ''), 'normal');
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Hanya admin pusat yang dapat memperbarui maintenance akun.';
  end if;
  if not exists (select 1 from public.shops where id = p_shop) then
    raise exception 'Akun konter tidak ditemukan.';
  end if;
  if v_issue not in ('normal', 'pantau', 'kendala', 'selesai') then
    raise exception 'Status masalah tidak valid.';
  end if;
  if v_status is not null and v_status not in ('menunggu_verifikasi', 'trial', 'aktif', 'masa_tenggang', 'berhenti') then
    raise exception 'Status langganan tidak valid.';
  end if;

  insert into public.shop_maintenance_notes (shop_id, issue_status, admin_note, updated_by, updated_at)
  values (p_shop, v_issue, v_clean_note, auth.uid(), now())
  on conflict (shop_id) do update
    set issue_status = excluded.issue_status,
        admin_note = excluded.admin_note,
        updated_by = auth.uid(),
        updated_at = now();
  v_parts := array_append(v_parts, 'status masalah: ' || v_issue);

  if v_status is not null or p_jatuh_tempo is not null then
    update public.subscriptions
    set status = coalesce(v_status, status),
        jatuh_tempo = coalesce(p_jatuh_tempo, jatuh_tempo),
        updated_at = now()
    where shop_id = p_shop;
    if v_status is not null then
      v_parts := array_append(v_parts, 'langganan: ' || v_status);
    end if;
    if p_jatuh_tempo is not null then
      v_parts := array_append(v_parts, 'tempo: ' || p_jatuh_tempo::text);
    end if;
  end if;

  insert into public.account_maintenance_logs (shop_id, action, summary, admin_id)
  values (p_shop, 'update_account', left(array_to_string(v_parts, ' · '), 500), auth.uid());

  return jsonb_build_object('ok', true, 'shop_id', p_shop, 'issue_status', v_issue);
end;
$function$;

revoke all on function public.admin_maintenance_update_account(uuid, text, date, text, text) from public;
revoke all on function public.admin_maintenance_update_account(uuid, text, date, text, text) from anon;
grant execute on function public.admin_maintenance_update_account(uuid, text, date, text, text) to authenticated;

create or replace function public.admin_log_maintenance_event(
  p_shop uuid,
  p_action text,
  p_summary text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Hanya admin pusat yang dapat mencatat log maintenance.';
  end if;
  if not exists (select 1 from public.shops where id = p_shop) then
    raise exception 'Akun konter tidak ditemukan.';
  end if;
  insert into public.account_maintenance_logs (shop_id, action, summary, admin_id)
  values (p_shop, left(coalesce(nullif(p_action, ''), 'note'), 60), left(coalesce(p_summary, ''), 500), auth.uid())
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$function$;

revoke all on function public.admin_log_maintenance_event(uuid, text, text) from public;
revoke all on function public.admin_log_maintenance_event(uuid, text, text) from anon;
grant execute on function public.admin_log_maintenance_event(uuid, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. PROGRAM REFERRAL OTOMATIS (+30 HARI KELIPATAN SAAT TOPUP PERTAMA)
-- -----------------------------------------------------------------------------
create table if not exists public.shop_referral_codes (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  code text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  referred_shop_id uuid not null unique references public.shops(id) on delete cascade,
  referrer_shop_id uuid not null references public.shops(id) on delete cascade,
  source text not null default 'manual' check (source in ('kode', 'manual')),
  bonus_days integer not null default 30 check (bonus_days between 1 and 365),
  first_payment_id uuid,
  rewarded_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  constraint referrals_no_self check (referred_shop_id <> referrer_shop_id)
);

create index if not exists idx_referrals_referrer
  on public.referrals (referrer_shop_id, created_at desc);

alter table public.shop_referral_codes enable row level security;
revoke all on public.shop_referral_codes from anon;
revoke all on public.shop_referral_codes from authenticated;
grant select on public.shop_referral_codes to authenticated;
grant all on public.shop_referral_codes to service_role;

drop policy if exists referral_codes_select on public.shop_referral_codes;
create policy referral_codes_select on public.shop_referral_codes
  for select to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.shop_members sm
      where sm.shop_id = shop_referral_codes.shop_id
        and sm.user_id = auth.uid()
    )
  );

alter table public.referrals enable row level security;
revoke all on public.referrals from anon;
revoke all on public.referrals from authenticated;
grant select on public.referrals to authenticated;
grant all on public.referrals to service_role;

drop policy if exists referrals_select on public.referrals;
create policy referrals_select on public.referrals
  for select to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.shop_members sm
      where (sm.shop_id = referrals.referrer_shop_id or sm.shop_id = referrals.referred_shop_id)
        and sm.user_id = auth.uid()
    )
  );

-- Buat kode unik RF-XXXXXX untuk semua konter yang sudah ada dan konter baru.
insert into public.shop_referral_codes (shop_id, code)
select s.id, 'RF-' || upper(substr(replace(s.id::text, '-', ''), 1, 6))
from public.shops s
where not exists (
  select 1 from public.shop_referral_codes rc where rc.shop_id = s.id
)
on conflict do nothing;

create or replace function public.trg_create_shop_referral_code()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  insert into public.shop_referral_codes (shop_id, code)
  values (new.id, 'RF-' || upper(substr(replace(new.id::text, '-', ''), 1, 6)))
  on conflict do nothing;
  return new;
end;
$function$;

drop trigger if exists trg_shops_referral_code on public.shops;
create trigger trg_shops_referral_code
  after insert on public.shops
  for each row execute function public.trg_create_shop_referral_code();

-- Fungsi internal pemberian bonus +30 hari (anti-dobel per referred_shop_id).
create or replace function public.grant_referral_bonus_internal(
  p_referred_shop uuid,
  p_payment_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ref public.referrals%rowtype;
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_new_due date;
  v_referrer_name text;
  v_referred_name text;
begin
  select * into v_ref
  from public.referrals
  where referred_shop_id = p_referred_shop
  for update;

  if not found then
    return jsonb_build_object('rewarded', false, 'reason', 'no_referral');
  end if;

  if v_ref.rewarded_at is not null then
    return jsonb_build_object(
      'rewarded', false,
      'reason', 'already_rewarded',
      'rewarded_at', v_ref.rewarded_at,
      'referrer_shop_id', v_ref.referrer_shop_id
    );
  end if;

  update public.subscriptions
  set jatuh_tempo = greatest(v_today, coalesce(jatuh_tempo::date, v_today)) + v_ref.bonus_days,
      status = case when status in ('berhenti', 'masa_tenggang', 'trial') then 'aktif' else status end,
      updated_at = now()
  where shop_id = v_ref.referrer_shop_id
  returning jatuh_tempo::date into v_new_due;

  update public.referrals
  set rewarded_at = now(),
      first_payment_id = coalesce(p_payment_id, first_payment_id)
  where id = v_ref.id;

  select nama_aplikasi into v_referrer_name from public.shops where id = v_ref.referrer_shop_id;
  select nama_aplikasi into v_referred_name from public.shops where id = p_referred_shop;

  insert into public.account_maintenance_logs (shop_id, action, summary, admin_id)
  values (
    v_ref.referrer_shop_id,
    'referral_bonus',
    'Bonus referral +' || v_ref.bonus_days || ' hari cair dari topup pertama ' || coalesce(v_referred_name, 'konter'),
    auth.uid()
  );

  return jsonb_build_object(
    'rewarded', true,
    'bonus_days', v_ref.bonus_days,
    'referrer_shop_id', v_ref.referrer_shop_id,
    'referrer_name', coalesce(v_referrer_name, 'Pengajak'),
    'jatuh_tempo_baru', v_new_due
  );
end;
$function$;

revoke all on function public.grant_referral_bonus_internal(uuid, uuid) from public;
revoke all on function public.grant_referral_bonus_internal(uuid, uuid) from anon;
revoke all on function public.grant_referral_bonus_internal(uuid, uuid) from authenticated;

-- Trigger otomatis saat pembayaran baru masuk ke subscription_payments.
create or replace function public.trg_subscription_payment_referral()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.grant_referral_bonus_internal(new.shop_id, new.id);
  return new;
end;
$function$;

drop trigger if exists trg_payments_referral_bonus on public.subscription_payments;
create trigger trg_payments_referral_bonus
  after insert on public.subscription_payments
  for each row execute function public.trg_subscription_payment_referral();

-- RPC admin untuk menetapkan / mengoreksi relasi referral secara manual.
create or replace function public.admin_set_referral(
  p_referred_shop uuid,
  p_referrer_shop uuid default null,
  p_source text default 'manual'
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing public.referrals%rowtype;
  v_source text := case when p_source in ('kode', 'manual') then p_source else 'manual' end;
  v_referrer_name text;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Hanya admin pusat yang dapat mengatur referral.';
  end if;
  if not exists (select 1 from public.shops where id = p_referred_shop) then
    raise exception 'Akun yang diajak tidak ditemukan.';
  end if;

  select * into v_existing from public.referrals where referred_shop_id = p_referred_shop;

  if p_referrer_shop is null then
    if found and v_existing.rewarded_at is not null then
      raise exception 'Relasi referral tidak bisa dihapus karena bonus +30 hari sudah cair.';
    end if;
    delete from public.referrals where referred_shop_id = p_referred_shop;
    insert into public.account_maintenance_logs (shop_id, action, summary, admin_id)
    values (p_referred_shop, 'referral_set', 'Relasi pengajak referral dilepas oleh admin.', auth.uid());
    return jsonb_build_object('ok', true, 'cleared', true);
  end if;

  if p_referred_shop = p_referrer_shop then
    raise exception 'Akun tidak boleh mereferensikan dirinya sendiri.';
  end if;
  select nama_aplikasi into v_referrer_name from public.shops where id = p_referrer_shop;
  if v_referrer_name is null then
    raise exception 'Akun pengajak tidak ditemukan.';
  end if;
  if found and v_existing.rewarded_at is not null then
    raise exception 'Relasi referral tidak bisa diubah karena bonus +30 hari sudah cair.';
  end if;

  insert into public.referrals (referred_shop_id, referrer_shop_id, source, bonus_days, created_by)
  values (p_referred_shop, p_referrer_shop, v_source, 30, auth.uid())
  on conflict (referred_shop_id) do update
    set referrer_shop_id = excluded.referrer_shop_id,
        source = excluded.source,
        created_by = auth.uid();

  insert into public.account_maintenance_logs (shop_id, action, summary, admin_id)
  values (p_referred_shop, 'referral_set', 'Pengajak referral diatur ke ' || v_referrer_name, auth.uid());

  return jsonb_build_object('ok', true, 'referred_shop_id', p_referred_shop, 'referrer_shop_id', p_referrer_shop);
end;
$function$;

revoke all on function public.admin_set_referral(uuid, uuid, text) from public;
revoke all on function public.admin_set_referral(uuid, uuid, text) from anon;
grant execute on function public.admin_set_referral(uuid, uuid, text) to authenticated;

-- RPC admin untuk memeriksa/mencairkan bonus referral setelah konfirmasi pembayaran.
create or replace function public.admin_process_referral_bonus(
  p_shop uuid,
  p_payment_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Hanya admin pusat yang dapat memproses bonus referral.';
  end if;
  return public.grant_referral_bonus_internal(p_shop, p_payment_id);
end;
$function$;

revoke all on function public.admin_process_referral_bonus(uuid, uuid) from public;
revoke all on function public.admin_process_referral_bonus(uuid, uuid) from anon;
grant execute on function public.admin_process_referral_bonus(uuid, uuid) to authenticated;
