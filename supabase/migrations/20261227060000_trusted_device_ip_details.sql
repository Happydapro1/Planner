-- Store the IP address shown in Settings > My devices.
-- The hashed columns stay for rate limits and audit checks.
alter table public.trusted_devices
  add column if not exists ip_address text,
  add column if not exists last_ip_address text;
