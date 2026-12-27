-- RPC privat untuk Edge Function pin-unlock (service_role saja).
-- Hash/verifikasi bcrypt pgcrypto di dalam database; PIN plaintext
-- hanya lewat memori request function -> RPC ini, tidak dicatat.
create or replace function public.alima_pin_set(p_pin text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  update public.alima_pin
     set pin_hash = crypt(p_pin, gen_salt('bf', 12)),
         enrolled_at = now(),
         updated_at = now()
   where id = 1;
end;
$$;

create or replace function public.alima_pin_verify(p_pin text)
returns boolean
language sql
security definer
set search_path = public, extensions
as $$
  select pin_hash is not null and pin_hash = crypt(p_pin, pin_hash)
    from public.alima_pin where id = 1;
$$;

revoke all on function public.alima_pin_set(text) from public, anon, authenticated;
revoke all on function public.alima_pin_verify(text) from public, anon, authenticated;
grant execute on function public.alima_pin_set(text) to service_role;
grant execute on function public.alima_pin_verify(text) to service_role;
