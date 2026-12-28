-- The tempo-account Edge Function uses the service role to list, save and remove trusted devices.
-- RLS stays on with no policies, so only the service role can read or write rows.
grant select, insert, update, delete on table public.trusted_devices to service_role;
