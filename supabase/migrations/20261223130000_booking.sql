-- Two-sided booking links: host availability and confirmed reservations.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.booking_availability (
  host_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  slug text NOT NULL UNIQUE,
  timezone text NOT NULL DEFAULT 'UTC',
  weekdays int[] NOT NULL DEFAULT '{1,2,3,4,5}',
  start_min int NOT NULL DEFAULT 540,
  end_min int NOT NULL DEFAULT 1020,
  slot_minutes int NOT NULL DEFAULT 30,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (start_min >= 0 AND start_min < 1440),
  CHECK (end_min > start_min AND end_min <= 1440),
  CHECK (slot_minutes IN (15, 30, 45, 60, 90, 120))
);

CREATE TABLE IF NOT EXISTS public.booking_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  host_date date NOT NULL,
  start_min int NOT NULL,
  end_min int NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  host_timezone text NOT NULL DEFAULT 'UTC',
  client_timezone text NOT NULL DEFAULT 'UTC',
  status text NOT NULL DEFAULT 'confirmed',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (client_id <> host_id),
  CHECK (end_min > start_min)
);

ALTER TABLE public.booking_reservations DROP CONSTRAINT IF EXISTS booking_reservations_no_overlap;
ALTER TABLE public.booking_reservations
  ADD CONSTRAINT booking_reservations_no_overlap
  EXCLUDE USING gist (host_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
  WHERE (status = 'confirmed');

ALTER TABLE public.booking_reservations ADD COLUMN IF NOT EXISTS host_cleared boolean NOT NULL DEFAULT false;
ALTER TABLE public.booking_reservations ADD COLUMN IF NOT EXISTS client_cleared boolean NOT NULL DEFAULT false;
ALTER TABLE public.booking_reservations ADD COLUMN IF NOT EXISTS booking_ref text
  GENERATED ALWAYS AS ('BK-' || upper(substr(replace(id::text, '-', ''), 1, 8))) STORED;

CREATE INDEX IF NOT EXISTS booking_reservations_host_idx ON public.booking_reservations(host_id, host_date);
CREATE INDEX IF NOT EXISTS booking_reservations_client_idx ON public.booking_reservations(client_id, starts_at);
CREATE INDEX IF NOT EXISTS booking_reservations_booking_ref_idx ON public.booking_reservations(booking_ref);

ALTER TABLE public.booking_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_reservations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS booking_availability_select_own ON public.booking_availability;
CREATE POLICY booking_availability_select_own ON public.booking_availability
  FOR SELECT TO authenticated USING (auth.uid() = host_id);

DROP POLICY IF EXISTS booking_availability_insert_own ON public.booking_availability;
CREATE POLICY booking_availability_insert_own ON public.booking_availability
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = host_id);

DROP POLICY IF EXISTS booking_availability_update_own ON public.booking_availability;
CREATE POLICY booking_availability_update_own ON public.booking_availability
  FOR UPDATE TO authenticated USING (auth.uid() = host_id) WITH CHECK (auth.uid() = host_id);

DROP POLICY IF EXISTS booking_reservations_select_participant ON public.booking_reservations;
CREATE POLICY booking_reservations_select_participant ON public.booking_reservations
  FOR SELECT TO authenticated USING (auth.uid() = host_id OR auth.uid() = client_id);

-- Table privileges are required in addition to RLS policies and service-role bypass.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.booking_availability TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.booking_reservations TO service_role;
GRANT SELECT ON TABLE public.booking_reservations TO authenticated;
GRANT SELECT ON TABLE public.planner_data TO service_role;
GRANT SELECT ON TABLE public.profiles TO service_role;

