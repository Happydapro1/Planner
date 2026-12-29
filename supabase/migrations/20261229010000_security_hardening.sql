-- Security hardening (2026-12-29).
-- 1) Tables in public: remove privileges that skip RLS (TRUNCATE, TRIGGER, REFERENCES)
--    and unused grants, then grant only what the app needs. RLS stays on for every table.
-- 2) Profiles: the auth.users trigger owns the email column; signed-in users cannot change it.
-- 3) 2FA login codes: count each try atomically so parallel guesses cannot skip the 5-try limit.

revoke all privileges on table
  public.profiles,
  public.planner_data,
  public.planner_backups,
  public.booking_availability,
  public.booking_reservations,
  public.login_challenges,
  public.trusted_devices,
  public.user_security,
  public.password_reset_tokens,
  public.password_reset_codes
from anon, authenticated;

revoke all privileges on table
  public.profiles,
  public.planner_data,
  public.planner_backups,
  public.booking_availability,
  public.booking_reservations,
  public.login_challenges,
  public.trusted_devices,
  public.user_security,
  public.password_reset_tokens,
  public.password_reset_codes
from public;

-- Signed-in users: own rows only (RLS policies still apply for every statement).
grant select, insert, update, delete on table public.planner_data to authenticated;
grant select, insert, update, delete on table public.planner_backups to authenticated;
grant select, insert, update, delete on table public.booking_availability to authenticated;
grant select on table public.booking_reservations to authenticated;

-- Profiles: read own row; insert/update only non-sensitive columns.
grant select on table public.profiles to authenticated;
grant insert (id, display_name, avatar_url, updated_at) on table public.profiles to authenticated;
grant update (id, display_name, avatar_url, updated_at) on table public.profiles to authenticated;

-- The signup trigger helper only runs from auth.users inserts; block direct calls.
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Atomic 2FA attempt counter (service role only; called by the tempo-account Edge Function).
create or replace function public.tempo_consume_login_attempt(p_id uuid, p_max integer)
returns integer
language sql
security definer
set search_path = ''
as $$
  update public.login_challenges
     set attempts = attempts + 1
   where id = p_id
     and attempts < p_max
  returning attempts;
$$;

revoke all on function public.tempo_consume_login_attempt(uuid, integer) from public, anon, authenticated;
grant execute on function public.tempo_consume_login_attempt(uuid, integer) to service_role;
