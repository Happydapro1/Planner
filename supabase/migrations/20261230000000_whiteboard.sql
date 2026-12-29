-- Whiteboard pages, shared access and stored image/PDF assets (2026-12-30).
-- Pages belong to one owner. Other signed-in users get access only through a share link
-- (tempo_whiteboard_join) or when the owner adds them. Every table has RLS on.

create table if not exists public.whiteboard_pages (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Untitled board',
  data jsonb not null default '{"v":1,"objects":[],"tomb":[]}'::jsonb,
  share_token text not null default replace(gen_random_uuid()::text, '-', ''),
  room_key text not null default replace(gen_random_uuid()::text, '-', ''),
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists whiteboard_pages_owner_idx on public.whiteboard_pages (owner_id);
create unique index if not exists whiteboard_pages_share_token_idx on public.whiteboard_pages (share_token);

create table if not exists public.whiteboard_collaborators (
  page_id uuid not null references public.whiteboard_pages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (page_id, user_id)
);

create index if not exists whiteboard_collaborators_user_idx on public.whiteboard_collaborators (user_id);

create table if not exists public.whiteboard_assets (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.whiteboard_pages(id) on delete cascade,
  owner_id uuid references auth.users(id) on delete set null,
  mime text not null default 'image/jpeg',
  data text not null,
  created_at timestamptz not null default now()
);

create index if not exists whiteboard_assets_page_idx on public.whiteboard_assets (page_id);

alter table public.whiteboard_pages enable row level security;
alter table public.whiteboard_collaborators enable row level security;
alter table public.whiteboard_assets enable row level security;

-- True when the signed-in user owns the board or joined it through a share link.
create or replace function public.tempo_wb_can_access(p_page uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.whiteboard_pages p where p.id = p_page and p.owner_id = auth.uid()
  ) or exists (
    select 1 from public.whiteboard_collaborators c where c.page_id = p_page and c.user_id = auth.uid()
  );
$$;

revoke all on function public.tempo_wb_can_access(uuid) from public, anon;
grant execute on function public.tempo_wb_can_access(uuid) to authenticated, service_role;

drop policy if exists whiteboard_pages_select on public.whiteboard_pages;
drop policy if exists whiteboard_pages_insert on public.whiteboard_pages;
drop policy if exists whiteboard_pages_update on public.whiteboard_pages;
drop policy if exists whiteboard_pages_delete on public.whiteboard_pages;

create policy whiteboard_pages_select on public.whiteboard_pages
  for select to authenticated using (public.tempo_wb_can_access(id));
create policy whiteboard_pages_insert on public.whiteboard_pages
  for insert to authenticated with check (owner_id = auth.uid());
create policy whiteboard_pages_update on public.whiteboard_pages
  for update to authenticated using (public.tempo_wb_can_access(id)) with check (public.tempo_wb_can_access(id));
create policy whiteboard_pages_delete on public.whiteboard_pages
  for delete to authenticated using (owner_id = auth.uid());

drop policy if exists whiteboard_collaborators_select on public.whiteboard_collaborators;
create policy whiteboard_collaborators_select on public.whiteboard_collaborators
  for select to authenticated using (user_id = auth.uid() or public.tempo_wb_can_access(page_id));

drop policy if exists whiteboard_assets_select on public.whiteboard_assets;
drop policy if exists whiteboard_assets_insert on public.whiteboard_assets;
drop policy if exists whiteboard_assets_delete on public.whiteboard_assets;
create policy whiteboard_assets_select on public.whiteboard_assets
  for select to authenticated using (public.tempo_wb_can_access(page_id));
create policy whiteboard_assets_insert on public.whiteboard_assets
  for insert to authenticated with check (public.tempo_wb_can_access(page_id));
create policy whiteboard_assets_delete on public.whiteboard_assets
  for delete to authenticated using (public.tempo_wb_can_access(page_id));

-- Table privileges: RLS still applies to every statement. Clients cannot change
-- owner_id, share_token or room_key; those columns have no update grant.
revoke all privileges on table public.whiteboard_pages, public.whiteboard_collaborators, public.whiteboard_assets from anon, authenticated;
revoke all privileges on table public.whiteboard_pages, public.whiteboard_collaborators, public.whiteboard_assets from public;

grant select on table public.whiteboard_pages to authenticated;
grant insert (owner_id, title, data) on table public.whiteboard_pages to authenticated;
grant update (title, data, updated_by, updated_at) on table public.whiteboard_pages to authenticated;
grant delete on table public.whiteboard_pages to authenticated;

grant select on table public.whiteboard_collaborators to authenticated;

grant select on table public.whiteboard_assets to authenticated;
grant insert (page_id, owner_id, mime, data) on table public.whiteboard_assets to authenticated;
grant delete on table public.whiteboard_assets to authenticated;

grant select, insert, update, delete on table public.whiteboard_pages, public.whiteboard_collaborators, public.whiteboard_assets to service_role;

-- Join a shared board with its link token. Returns the board row, or null for a bad token.
create or replace function public.tempo_whiteboard_join(p_page uuid, p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v_page public.whiteboard_pages;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select * into v_page
    from public.whiteboard_pages p
   where p.id = p_page and p.share_token = p_token;
  if not found then
    return null;
  end if;
  insert into public.whiteboard_collaborators (page_id, user_id)
  values (v_page.id, auth.uid())
  on conflict (page_id, user_id) do nothing;
  return jsonb_build_object(
    'id', v_page.id,
    'owner_id', v_page.owner_id,
    'title', v_page.title,
    'data', v_page.data,
    'share_token', v_page.share_token,
    'room_key', v_page.room_key,
    'updated_at', v_page.updated_at,
    'updated_by', v_page.updated_by
  );
end;
$$;

-- Owner only: make a new share link and remove all other collaborators.
create or replace function public.tempo_whiteboard_reset_share(p_page uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare v_token text;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  update public.whiteboard_pages
     set share_token = replace(gen_random_uuid()::text, '-', ''),
         updated_at = now()
   where id = p_page and owner_id = auth.uid()
   returning share_token into v_token;
  if v_token is null then
    return null;
  end if;
  delete from public.whiteboard_collaborators
   where page_id = p_page and user_id <> auth.uid();
  return v_token;
end;
$$;

revoke all on function public.tempo_whiteboard_join(uuid, text) from public, anon;
revoke all on function public.tempo_whiteboard_reset_share(uuid) from public, anon;
grant execute on function public.tempo_whiteboard_join(uuid, text) to authenticated, service_role;
grant execute on function public.tempo_whiteboard_reset_share(uuid) to authenticated, service_role;
