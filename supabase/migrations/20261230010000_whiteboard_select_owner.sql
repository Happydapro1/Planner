-- Fix: creating a board with RETURNING (Prefer: return=representation) failed RLS,
-- because tempo_wb_can_access() is STABLE and cannot see the row inserted in the
-- same statement. Owners can always select their own rows directly.
drop policy if exists whiteboard_pages_select on public.whiteboard_pages;

create policy whiteboard_pages_select on public.whiteboard_pages
  for select to authenticated using (owner_id = auth.uid() or public.tempo_wb_can_access(id));
