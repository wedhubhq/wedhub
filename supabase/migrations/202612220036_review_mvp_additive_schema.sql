-- =============================================================================
-- Migration 036: Phase 02 — review.wedhubhq.com additive schema
-- Strictly additive & LOCAL ONLY until explicitly approved for production push.
-- Zero ALTER / UPDATE / DROP statements on any Phase 01 (music.wedhubhq.com) tables:
--   tracks, playlists, playlist_items, prebuilt_playlists, filter_sections,
--   discovery_queue, usage_history, clients, couples, couple_portals, app_config.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tables
-- -----------------------------------------------------------------------------

-- 1a. Review Projects (1 project = 1 film deliverable under a workspace + client)
create table if not exists public.review_projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  couple_id uuid references public.couples(id) on delete set null,
  owner_id uuid references auth.users(id) on delete set null default auth.uid(),

  title text not null check (length(trim(title)) between 1 and 180),
  slug text not null unique check (length(trim(slug)) between 1 and 160),
  description text not null default '',
  status text not null default 'in_review'
    check (status in ('draft', 'in_review', 'changes_requested', 'approved', 'archived')),

  -- Optional PIN protection:
  --   'none'          -> link-only access (no PIN required)
  --   'custom'        -> standalone 4-digit PIN (hashed into pin_salt/pin_hash by trigger)
  --   'couple_portal' -> reuses linked couple_portals.pin_salt/pin_hash
  -- Note: (pin_mode <> 'couple_portal' or couple_portal_id is not null) is enforced in
  -- RLS WITH CHECK rather than a table CHECK so ON DELETE SET NULL on couple_portal_id
  -- cannot fail if a Phase 01 couple_portals row is deleted.
  pin_mode text not null default 'custom'
    check (pin_mode in ('none', 'custom', 'couple_portal')),
  couple_portal_id uuid references public.couple_portals(id) on delete set null,
  pin text not null default '',
  pin_salt text not null default '',
  pin_hash text not null default '',

  allow_downloads boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 1b. Review Versions (supports both external stream links and Cloudflare R2/Stream direct uploads)
create table if not exists public.review_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.review_projects(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  uploaded_by uuid references auth.users(id) on delete set null default auth.uid(),

  version_number integer not null default 1 check (version_number > 0),
  version_label text not null check (length(trim(version_label)) between 1 and 40),

  source_type text not null check (source_type in ('stream_link', 'direct_upload')),
  source_provider text not null default ''
    check (source_provider in ('', 'youtube', 'vimeo', 'google_drive', 'cloudflare_r2', 'cloudflare_stream', 'other')),
  source_url text not null default '',
  storage_key text not null default '',

  thumbnail_url text not null default '',
  duration_seconds numeric(10,3) check (duration_seconds is null or duration_seconds >= 0),
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes >= 0),
  mime_type text not null default '',

  status text not null default 'pending'
    check (status in ('pending', 'changes_requested', 'approved')),
  approved_at timestamptz,
  approved_by_name text not null default '',
  notes text not null default '',

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  unique (project_id, version_number),
  unique (project_id, version_label),
  constraint review_versions_source_payload_check check (
    (source_type = 'stream_link' and length(trim(source_url)) > 0)
    or (source_type = 'direct_upload' and length(trim(storage_key)) > 0)
  )
);

-- 1c. Timecoded & Threaded Review Comments
create table if not exists public.review_comments (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null references public.review_versions(id) on delete cascade,
  project_id uuid not null references public.review_projects(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  parent_id uuid references public.review_comments(id) on delete cascade,

  timecode_seconds numeric(10,3) check (timecode_seconds is null or timecode_seconds >= 0),
  author_user_id uuid references auth.users(id) on delete set null,
  author_name text not null check (length(trim(author_name)) between 1 and 120),
  author_role text not null default 'couple'
    check (author_role in ('studio_admin', 'studio_editor', 'couple', 'client', 'guest')),
  body text not null check (length(trim(body)) between 1 and 4000),

  resolved boolean not null default false,
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint review_comments_no_self_parent check (parent_id is null or parent_id <> id)
);

-- 1d. PIN Brute-Force Attempt Table (service_role only; mirrors couple_portal_attempts)
create table if not exists public.review_pin_attempts (
  id uuid primary key default gen_random_uuid(),
  project_slug text not null,
  ip_hash text not null,
  failed_count integer not null default 0,
  locked_until timestamptz,
  window_started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_slug, ip_hash)
);

-- -----------------------------------------------------------------------------
-- 2. Indexes (all FK columns + common query / sort patterns)
-- -----------------------------------------------------------------------------

create index if not exists idx_review_projects_workspace_id
  on public.review_projects (workspace_id);
create index if not exists idx_review_projects_workspace_updated
  on public.review_projects (workspace_id, updated_at desc);
create index if not exists idx_review_projects_client_id
  on public.review_projects (client_id);
create index if not exists idx_review_projects_couple_id
  on public.review_projects (couple_id);
create index if not exists idx_review_projects_owner_id
  on public.review_projects (owner_id);
create index if not exists idx_review_projects_couple_portal_id
  on public.review_projects (couple_portal_id);

create index if not exists idx_review_versions_project_version
  on public.review_versions (project_id, version_number desc);
create index if not exists idx_review_versions_workspace_id
  on public.review_versions (workspace_id);
create index if not exists idx_review_versions_uploaded_by
  on public.review_versions (uploaded_by);

create index if not exists idx_review_comments_version_tc
  on public.review_comments (version_id, timecode_seconds asc nulls last, created_at asc);
create index if not exists idx_review_comments_project_id
  on public.review_comments (project_id);
create index if not exists idx_review_comments_workspace_id
  on public.review_comments (workspace_id);
create index if not exists idx_review_comments_parent_id
  on public.review_comments (parent_id)
  where parent_id is not null;
create index if not exists idx_review_comments_author_user_id
  on public.review_comments (author_user_id)
  where author_user_id is not null;
create index if not exists idx_review_comments_resolved_by
  on public.review_comments (resolved_by)
  where resolved_by is not null;

create index if not exists idx_review_pin_attempts_updated_at
  on public.review_pin_attempts (updated_at);

-- -----------------------------------------------------------------------------
-- 3. Triggers (updated_at + custom PIN hashing)
-- -----------------------------------------------------------------------------

create or replace function public.set_review_updated_at_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;

drop trigger if exists trg_review_projects_updated_at on public.review_projects;
create trigger trg_review_projects_updated_at
  before update on public.review_projects
  for each row execute function public.set_review_updated_at_fn();

drop trigger if exists trg_review_versions_updated_at on public.review_versions;
create trigger trg_review_versions_updated_at
  before update on public.review_versions
  for each row execute function public.set_review_updated_at_fn();

drop trigger if exists trg_review_comments_updated_at on public.review_comments;
create trigger trg_review_comments_updated_at
  before update on public.review_comments
  for each row execute function public.set_review_updated_at_fn();

-- Mirror couple_portals PIN hashing:
--   * When pin_mode is 'none' or 'couple_portal', clear pin, pin_salt, and pin_hash.
--   * When pin_mode is 'custom', preserve a valid existing 4-digit PIN on blank/'****' updates,
--     auto-generate a random 4-digit PIN if empty, and store sha256(pin_salt || ':' || pin).
create or replace function public.hash_review_project_pin_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salt text;
  v_pin text;
begin
  if new.pin_mode in ('none', 'couple_portal') then
    new.pin := '';
    new.pin_salt := '';
    new.pin_hash := '';
    return new;
  end if;

  v_pin := pg_catalog.btrim(coalesce(new.pin, ''));
  if tg_op = 'UPDATE' and (v_pin = '' or v_pin = '****') then
    if old.pin_mode = 'custom' and coalesce(pg_catalog.btrim(old.pin), '') ~ '^\d{4}$' then
      v_pin := pg_catalog.btrim(old.pin);
    end if;
  end if;
  if v_pin = '' or v_pin = '****' then
    v_pin := pg_catalog.lpad((1000 + floor(pg_catalog.random() * 9000)::int)::text, 4, '0');
  end if;

  if tg_op = 'INSERT'
     or new.pin_mode is distinct from old.pin_mode
     or v_pin is distinct from old.pin
     or coalesce(new.pin_hash, '') = ''
     or coalesce(new.pin_salt, '') = '' then
    v_salt := pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
    new.pin_salt := v_salt;
    new.pin_hash := pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_salt || ':' || v_pin, 'UTF8')),
      'hex'
    );
  end if;

  new.pin := v_pin;
  return new;
end;
$$;

drop trigger if exists trg_hash_review_project_pin on public.review_projects;
create trigger trg_hash_review_project_pin
  before insert or update on public.review_projects
  for each row execute function public.hash_review_project_pin_fn();

-- -----------------------------------------------------------------------------
-- 4. Helper & RPC Functions
-- -----------------------------------------------------------------------------

-- Allows authenticated studio_editor users (who lack direct SELECT on review_projects
-- to protect raw custom PINs) to pass RLS checks when inserting/updating review_versions.
create or replace function public.review_project_in_workspace(
  p_project_id uuid,
  p_workspace_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and p_workspace_id = public.my_workspace_id()
    and exists (
      select 1
      from public.review_projects rp
      where rp.id = p_project_id
        and rp.workspace_id = p_workspace_id
    );
$$;

revoke all on function public.review_project_in_workspace(uuid, uuid) from public, anon;
grant execute on function public.review_project_in_workspace(uuid, uuid) to authenticated;

-- Avoids self-referencing RLS recursion (42P17) when validating threaded comment parent_id on INSERT.
create or replace function public.review_comment_in_version(
  p_parent_id uuid,
  p_version_id uuid,
  p_workspace_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and p_workspace_id = public.my_workspace_id()
    and exists (
      select 1
      from public.review_comments pc
      where pc.id = p_parent_id
        and pc.version_id = p_version_id
        and pc.workspace_id = p_workspace_id
    );
$$;

revoke all on function public.review_comment_in_version(uuid, uuid, uuid) from public, anon;
grant execute on function public.review_comment_in_version(uuid, uuid, uuid) to authenticated;

-- Mirrors get_workspace_couple_portals(): returns workspace review projects without pin_salt/pin_hash,
-- masking custom PINs as '****' for studio_editor users while exposing them to owners/admins.
create or replace function public.get_workspace_review_projects()
returns table (
  id uuid,
  workspace_id uuid,
  client_id uuid,
  couple_id uuid,
  owner_id uuid,
  title text,
  slug text,
  description text,
  status text,
  pin_mode text,
  couple_portal_id uuid,
  pin text,
  allow_downloads boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws uuid;
  v_role text;
  v_is_admin boolean := false;
begin
  if v_uid is null then
    return;
  end if;

  select p.workspace_id, p.role into v_ws, v_role
  from public.profiles p
  where p.id = v_uid;

  select public.is_wedhub_admin() into v_is_admin;

  return query
  select
    rp.id,
    rp.workspace_id,
    rp.client_id,
    rp.couple_id,
    rp.owner_id,
    rp.title,
    rp.slug,
    rp.description,
    rp.status,
    rp.pin_mode,
    rp.couple_portal_id,
    case
      when rp.pin_mode <> 'custom' then ''
      when v_is_admin
        or public.is_workspace_owner(rp.workspace_id)
        or v_role = 'studio_admin'
      then rp.pin
      else '****'
    end as pin,
    rp.allow_downloads,
    rp.created_at,
    rp.updated_at
  from public.review_projects rp
  where rp.workspace_id = v_ws
  order by rp.updated_at desc, rp.created_at desc;
end;
$$;

revoke all on function public.get_workspace_review_projects() from public, anon;
grant execute on function public.get_workspace_review_projects() to authenticated;

-- Safe review-project PIN verification (service_role only; mirrors verify_couple_portal_pin):
--   * Serializes checks per project slug via pg_advisory_xact_lock.
--   * Supports pin_mode: 'none', 'custom', and 'couple_portal'.
--   * Enforces 5 wrong PINs / 15 min per visitor (15 min pause) and
--     30 wrong PINs / 1 hr project-wide across all visitors (1 hr pause).
create or replace function public.verify_review_project_pin(
  p_slug text,
  p_pin text,
  p_visitor text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_visitor_max constant integer := 5;
  c_visitor_window constant interval := interval '15 minutes';
  c_visitor_lock constant interval := interval '15 minutes';
  c_project_max constant integer := 30;
  c_project_window constant interval := interval '1 hour';
  c_project_lock constant interval := interval '1 hour';
  c_project_key constant text := '__TOKEN_LOCK__';

  v_slug text := pg_catalog.btrim(coalesce(p_slug, ''));
  v_visitor text := 'v:' || pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_visitor), ''), 'unknown'), 120);
  v_now timestamptz;
  v_project record;
  v_salt text := '';
  v_hash text := '';
  v_v record;
  v_g record;
  v_computed text;
  v_count integer;
  v_start timestamptz;
  v_locked timestamptz;
  v_g_count integer;
  v_g_start timestamptz;
  v_g_locked timestamptz;
begin
  if v_slug = '' then
    return jsonb_build_object('ok', false, 'error', 'Project not found');
  end if;

  -- Serialize concurrent attempts per project slug so parallel guesses cannot beat limits.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('review_project_pin:' || v_slug, 0));
  v_now := pg_catalog.clock_timestamp();

  select id, slug, pin_mode, couple_portal_id, pin_salt, pin_hash
    into v_project
  from public.review_projects
  where slug = v_slug
  limit 1;

  if v_project.id is null then
    return jsonb_build_object('ok', false, 'error', 'Project not found');
  end if;

  if v_project.pin_mode = 'none' then
    return jsonb_build_object('ok', true, 'project_id', v_project.id, 'pin_mode', 'none');
  end if;

  delete from public.review_pin_attempts
   where project_slug = v_slug
     and updated_at < v_now - interval '2 days';

  select * into v_v from public.review_pin_attempts where project_slug = v_slug and ip_hash = v_visitor;
  select * into v_g from public.review_pin_attempts where project_slug = v_slug and ip_hash = c_project_key;

  if v_v.locked_until is not null and v_v.locked_until > v_now then
    return jsonb_build_object(
      'ok', false,
      'locked', true,
      'scope', 'visitor',
      'retry_after_seconds', ceil(extract(epoch from (v_v.locked_until - v_now)))::integer,
      'error', 'Too many incorrect PIN attempts. Try again in 15 minutes.'
    );
  end if;

  if v_g.locked_until is not null and v_g.locked_until > v_now then
    return jsonb_build_object(
      'ok', false,
      'locked', true,
      'scope', 'project',
      'retry_after_seconds', ceil(extract(epoch from (v_g.locked_until - v_now)))::integer,
      'error', 'This review link is temporarily paused after many incorrect PIN attempts. Please try again later.'
    );
  end if;

  if v_project.pin_mode = 'custom' then
    v_salt := coalesce(v_project.pin_salt, '');
    v_hash := coalesce(v_project.pin_hash, '');
  elsif v_project.pin_mode = 'couple_portal' then
    if v_project.couple_portal_id is null then
      return jsonb_build_object('ok', false, 'error', 'Linked Couple Portal PIN is unavailable.');
    end if;
    select cp.pin_salt, cp.pin_hash
      into v_salt, v_hash
    from public.couple_portals cp
    where cp.id = v_project.couple_portal_id
    limit 1;
    if coalesce(v_hash, '') = '' then
      return jsonb_build_object('ok', false, 'error', 'Linked Couple Portal PIN is unavailable.');
    end if;
  else
    return jsonb_build_object('ok', false, 'error', 'PIN configuration unavailable.');
  end if;

  v_computed := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(coalesce(v_salt, '') || ':' || pg_catalog.btrim(coalesce(p_pin, '')), 'UTF8')),
    'hex'
  );

  if coalesce(v_hash, '') <> '' and pg_catalog.btrim(coalesce(p_pin, '')) <> '' and v_computed = v_hash then
    delete from public.review_pin_attempts where project_slug = v_slug and ip_hash = v_visitor;
    return jsonb_build_object('ok', true, 'project_id', v_project.id, 'pin_mode', v_project.pin_mode);
  end if;

  -- Wrong PIN: count against this visitor...
  if v_v.id is null or v_v.window_started_at < v_now - c_visitor_window then
    v_count := 1;
    v_start := v_now;
  else
    v_count := v_v.failed_count + 1;
    v_start := v_v.window_started_at;
  end if;
  v_locked := case when v_count >= c_visitor_max then v_now + c_visitor_lock else null end;

  insert into public.review_pin_attempts (project_slug, ip_hash, failed_count, locked_until, updated_at, window_started_at)
  values (v_slug, v_visitor, v_count, v_locked, v_now, v_start)
  on conflict (project_slug, ip_hash) do update
    set failed_count = excluded.failed_count,
        locked_until = excluded.locked_until,
        updated_at = excluded.updated_at,
        window_started_at = excluded.window_started_at;

  -- ...and against the whole project.
  if v_g.id is null or v_g.window_started_at < v_now - c_project_window then
    v_g_count := 1;
    v_g_start := v_now;
  else
    v_g_count := v_g.failed_count + 1;
    v_g_start := v_g.window_started_at;
  end if;
  v_g_locked := case when v_g_count >= c_project_max then v_now + c_project_lock else null end;

  insert into public.review_pin_attempts (project_slug, ip_hash, failed_count, locked_until, updated_at, window_started_at)
  values (v_slug, c_project_key, v_g_count, v_g_locked, v_now, v_g_start)
  on conflict (project_slug, ip_hash) do update
    set failed_count = excluded.failed_count,
        locked_until = excluded.locked_until,
        updated_at = excluded.updated_at,
        window_started_at = excluded.window_started_at;

  if v_locked is not null then
    return jsonb_build_object(
      'ok', false,
      'locked', true,
      'scope', 'visitor',
      'retry_after_seconds', ceil(extract(epoch from (v_locked - v_now)))::integer,
      'error', 'Too many incorrect PIN attempts. Try again in 15 minutes.'
    );
  end if;

  return jsonb_build_object(
    'ok', false,
    'error', 'Incorrect PIN.',
    'attempts_left', greatest(0, c_visitor_max - v_count)
  );
end;
$$;

revoke all on function public.verify_review_project_pin(text, text, text) from public, anon, authenticated;
grant execute on function public.verify_review_project_pin(text, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 5. Row-Level Security & Grants
-- -----------------------------------------------------------------------------

alter table public.review_projects enable row level security;
alter table public.review_versions enable row level security;
alter table public.review_comments enable row level security;
alter table public.review_pin_attempts enable row level security;

revoke all on public.review_projects, public.review_versions, public.review_comments, public.review_pin_attempts from public, anon;
revoke all on public.review_pin_attempts from authenticated;
grant select, insert, update, delete on public.review_projects, public.review_versions, public.review_comments to authenticated;
grant all on public.review_projects, public.review_versions, public.review_comments, public.review_pin_attempts to service_role;

-- review_projects
-- Direct SELECT restricted to owners/studio_admin/wedhub_admin to protect raw custom PINs.
-- studio_editor reads masked project records via get_workspace_review_projects().
create policy review_projects_ws_select on public.review_projects
  for select to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    and (
      (select public.is_workspace_owner(workspace_id))
      or (select public.my_role()) = 'studio_admin'
      or (select public.is_wedhub_admin())
    )
  );

create policy review_projects_ws_insert on public.review_projects
  for insert to authenticated
  with check (
    workspace_id = (select public.my_workspace_id())
    and (
      (select public.is_workspace_owner(workspace_id))
      or (select public.my_role()) in ('studio_admin', 'individual_editor')
      or (select public.is_wedhub_admin())
    )
    and coalesce(owner_id, (select auth.uid())) = (select auth.uid())
    and exists (
      select 1 from public.clients c
      where c.id = review_projects.client_id
        and c.workspace_id = review_projects.workspace_id
    )
    and (
      review_projects.couple_id is null
      or exists (
        select 1 from public.couples cp
        where cp.id = review_projects.couple_id
          and cp.client_id = review_projects.client_id
          and cp.workspace_id = review_projects.workspace_id
      )
    )
    and (
      review_projects.pin_mode <> 'couple_portal'
      or review_projects.couple_portal_id is not null
    )
    and (
      review_projects.couple_portal_id is null
      or exists (
        select 1 from public.couple_portals p
        where p.id = review_projects.couple_portal_id
          and p.workspace_id = review_projects.workspace_id
      )
    )
  );

create policy review_projects_ws_update on public.review_projects
  for update to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    and (
      (select public.is_workspace_owner(workspace_id))
      or (select public.my_role()) in ('studio_admin', 'individual_editor')
      or (select public.is_wedhub_admin())
    )
  )
  with check (
    workspace_id = (select public.my_workspace_id())
    and (
      (select public.is_workspace_owner(workspace_id))
      or (select public.my_role()) in ('studio_admin', 'individual_editor')
      or (select public.is_wedhub_admin())
    )
    and exists (
      select 1 from public.clients c
      where c.id = review_projects.client_id
        and c.workspace_id = review_projects.workspace_id
    )
    and (
      review_projects.couple_id is null
      or exists (
        select 1 from public.couples cp
        where cp.id = review_projects.couple_id
          and cp.client_id = review_projects.client_id
          and cp.workspace_id = review_projects.workspace_id
      )
    )
    and (
      review_projects.pin_mode <> 'couple_portal'
      or review_projects.couple_portal_id is not null
    )
    and (
      review_projects.couple_portal_id is null
      or exists (
        select 1 from public.couple_portals p
        where p.id = review_projects.couple_portal_id
          and p.workspace_id = review_projects.workspace_id
      )
    )
  );

create policy review_projects_owner_admin_delete on public.review_projects
  for delete to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    and (
      (select public.is_workspace_owner(workspace_id))
      or (select public.my_role()) in ('studio_admin', 'individual_editor')
      or (select public.is_wedhub_admin())
    )
  );

-- review_versions
create policy review_versions_ws_select on public.review_versions
  for select to authenticated
  using (workspace_id = (select public.my_workspace_id()));

create policy review_versions_ws_insert on public.review_versions
  for insert to authenticated
  with check (
    workspace_id = (select public.my_workspace_id())
    and (select public.review_project_in_workspace(project_id, workspace_id))
  );

create policy review_versions_ws_update on public.review_versions
  for update to authenticated
  using (workspace_id = (select public.my_workspace_id()))
  with check (
    workspace_id = (select public.my_workspace_id())
    and (select public.review_project_in_workspace(project_id, workspace_id))
  );

create policy review_versions_owner_admin_delete on public.review_versions
  for delete to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    and (
      (select public.is_workspace_owner(workspace_id))
      or (select public.my_role()) in ('studio_admin', 'individual_editor')
      or (select public.is_wedhub_admin())
    )
  );

-- review_comments
create policy review_comments_ws_select on public.review_comments
  for select to authenticated
  using (workspace_id = (select public.my_workspace_id()));

create policy review_comments_ws_insert on public.review_comments
  for insert to authenticated
  with check (
    workspace_id = (select public.my_workspace_id())
    and exists (
      select 1 from public.review_versions rv
      where rv.id = review_comments.version_id
        and rv.project_id = review_comments.project_id
        and rv.workspace_id = review_comments.workspace_id
    )
    and (
      review_comments.parent_id is null
      or (select public.review_comment_in_version(parent_id, version_id, workspace_id))
    )
  );

create policy review_comments_ws_update on public.review_comments
  for update to authenticated
  using (workspace_id = (select public.my_workspace_id()))
  with check (workspace_id = (select public.my_workspace_id()));

create policy review_comments_ws_delete on public.review_comments
  for delete to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    and (
      author_user_id = (select auth.uid())
      or (select public.is_workspace_owner(workspace_id))
      or (select public.my_role()) in ('studio_admin', 'individual_editor')
      or (select public.is_wedhub_admin())
    )
  );
