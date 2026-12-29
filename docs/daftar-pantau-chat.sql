-- Migrasi SQL Chat Dua Arah: Daftar Pantau Bayar (idempoten, aman dijalankan ulang).
-- Jalankan di SQL Editor proyek Supabase pusat (aplikasi teknisi & admin pusat).
-- Tujuan: komunikasi maintenance, komplain, dan konfirmasi pembayaran antar admin pusat & teknisi.
-- Keamanan: RLS ketat per shop_id; admin pusat memakai public.is_admin(), teknisi memakai shop_members.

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

-- RPC tandai dibaca: hanya menandai pesan dari pihak lawan pada shop_id yang diizinkan.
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

-- Bucket Storage privat untuk lampiran gambar / screenshot bukti transfer.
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

-- Aktifkan Realtime pada tabel pesan (aman bila sudah ditambahkan).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'pantau_chat_messages'
    ) then
      alter publication supabase_realtime add table public.pantau_chat_messages;
    end if;
  end if;
end $$;
