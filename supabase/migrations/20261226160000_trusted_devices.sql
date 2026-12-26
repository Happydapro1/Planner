-- Trusted devices: a device that passed two-factor login can skip the email code
-- until the user removes it or all devices are revoked after suspicious activity.
create table if not exists public.trusted_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  token_hash text not null,
  label text not null default '',
  user_agent text not null default '',
  ip_hash text,
  created_at timestamp with time zone not null default now(),
  last_used_at timestamp with time zone not null default now(),
  last_ip_hash text,
  revoked_at timestamp with time zone,
  revoked_reason text,
  unique (user_id, device_id)
);

create index if not exists trusted_devices_user_idx on public.trusted_devices (user_id);

alter table public.trusted_devices enable row level security;
-- No RLS policies: only the tempo-account Edge Function (service role) can read or write rows.
