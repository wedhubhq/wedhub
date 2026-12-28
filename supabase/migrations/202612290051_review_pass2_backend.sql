-- =============================================================================
-- Migration 051: Phase 02 Pass 2 — Review Backend (Draft-XXvY, Collaborators,
-- Feedback Controls, End Timecode, and Master Couple Gallery PIN RPC)
--
-- Note: Migration 040 is already occupied by
--   202612230040_studio_editor_couple_portal_pin_access.sql
-- and migrations run through 202612290050, so 202612290051 is the next
-- sequential migration in supabase/migrations/.
--
-- STRICTLY ADDITIVE & LOCAL ONLY until explicitly approved for live push.
-- Zero ALTER / INSERT / UPDATE / DELETE on any Phase 01 table:
--   tracks, playlists, playlist_items, prebuilt_playlists, filter_sections,
--   discovery_queue, usage_history, clients, couples, couple_portals,
--   app_config, billing_events, workspaces, profiles.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. public.review_versions: Draft-XXvY & client-approved snapshot column
-- -----------------------------------------------------------------------------

alter table public.review_versions
  add column if not exists draft_number integer not null default 1,
  add column if not exists version_number integer not null default 1,
  add column if not exists approved_for_client_at timestamptz;

update public.review_versions
set draft_number = 1
where draft_number is null or draft_number <= 0;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.review_versions'::regclass
      and conname = 'review_versions_draft_number_check'
  ) then
    alter table public.review_versions
      add constraint review_versions_draft_number_check check (draft_number > 0);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.review_versions'::regclass
      and conname = 'review_versions_version_number_check'
  ) then
    alter table public.review_versions
      add constraint review_versions_version_number_check check (version_number > 0);
  end if;
end $$;

-- Replace unique (project_id, version_number) with unique (project_id, draft_number, version_number)
-- so Draft 01 v1 and Draft 02 v1 can coexist cleanly on the same deliverable.
do $$
declare
  v_old_uq text;
begin
  select c.conname into v_old_uq
  from pg_catalog.pg_constraint c
  where c.conrelid = 'public.review_versions'::regclass
    and c.contype = 'u'
    and pg_catalog.pg_get_constraintdef(c.oid) = 'UNIQUE (project_id, version_number)'
  limit 1;

  if v_old_uq is not null then
    execute pg_catalog.format('alter table public.review_versions drop constraint %I', v_old_uq);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint c
    where c.conrelid = 'public.review_versions'::regclass
      and c.conname = 'review_versions_project_draft_version_key'
  ) then
    alter table public.review_versions
      add constraint review_versions_project_draft_version_key
      unique (project_id, draft_number, version_number);
  end if;
end $$;

create index if not exists idx_review_versions_project_draft_version
  on public.review_versions (project_id, draft_number desc, version_number desc);

create index if not exists idx_review_versions_project_approved_draft
  on public.review_versions (project_id, draft_number desc, version_number desc)
  where approved_for_client_at is not null;

-- -----------------------------------------------------------------------------
-- 2. public.review_projects: feedback controls + updated workspace RPC
-- -----------------------------------------------------------------------------

alter table public.review_projects
  add column if not exists comments_enabled boolean not null default true,
  add column if not exists feedback_closed_at timestamptz;

drop function if exists public.get_workspace_review_projects();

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
  plan_tier text,
  expires_at timestamptz,
  max_voice_note_seconds integer,
  share_role text,
  comments_enabled boolean,
  feedback_closed_at timestamptz,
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
    rp.plan_tier,
    rp.expires_at,
    rp.max_voice_note_seconds,
    rp.share_role,
    rp.comments_enabled,
    rp.feedback_closed_at,
    rp.created_at,
    rp.updated_at
  from public.review_projects rp
  where rp.workspace_id = v_ws
  order by rp.updated_at desc, rp.created_at desc;
end;
$$;

revoke all on function public.get_workspace_review_projects() from public, anon;
grant execute on function public.get_workspace_review_projects() to authenticated;

-- -----------------------------------------------------------------------------
-- 3. public.review_comments: end_time_seconds range column & constraint
-- -----------------------------------------------------------------------------

alter table public.review_comments
  add column if not exists end_time_seconds integer;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.review_comments'::regclass
      and conname = 'review_comments_end_time_range_check'
  ) then
    alter table public.review_comments
      add constraint review_comments_end_time_range_check check (
        end_time_seconds is null
        or (
          end_time_seconds >= 0
          and timecode_seconds is not null
          and end_time_seconds >= timecode_seconds
        )
      );
  end if;
end $$;

-- Harden UPDATE guard:
--   * Identity columns stay immutable for all non-service callers.
--   * Locked comments cannot have text or timecode changed.
--   * Comment text/timecode can be edited by the original author OR workspace
--     owner / studio_admin / individual_editor / wedhub_admin (studio_editor
--     and collaborators cannot edit other users' comment text).
--   * Workspace members can still toggle resolved / resolved_at / resolved_by.
create or replace function public.guard_review_comment_update_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_is_service boolean := (
    coalesce(
      nullif(current_setting('request.jwt.claim.role', true), ''),
      case
        when pg_catalog.left(pg_catalog.btrim(coalesce(current_setting('request.jwt.claims', true), '')), 1) = '{'
          then (current_setting('request.jwt.claims', true)::jsonb ->> 'role')
        else ''
      end,
      ''
    ) = 'service_role'
  );
  v_can_edit boolean := false;
begin
  if v_is_service then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.workspace_id is distinct from old.workspace_id
     or new.project_id is distinct from old.project_id
     or new.version_id is distinct from old.version_id
     or new.parent_id is distinct from old.parent_id
     or new.short_code is distinct from old.short_code
     or new.author_user_id is distinct from old.author_user_id
     or new.author_type is distinct from old.author_type
     or new.voice_note_url is distinct from old.voice_note_url then
    raise exception 'Review comment identity columns cannot be modified.' using errcode = '42501';
  end if;

  if new.body is distinct from old.body
     or new.timecode_seconds is distinct from old.timecode_seconds
     or new.end_time_seconds is distinct from old.end_time_seconds then
    if old.is_locked then
      raise exception 'Locked review comments cannot be edited.' using errcode = '42501';
    end if;

    v_can_edit := (
      (old.author_user_id is not null and v_uid is not null and old.author_user_id = v_uid)
      or public.is_workspace_owner(old.workspace_id)
      or (
        public.my_workspace_id() = old.workspace_id
        and public.my_role() in ('studio_admin', 'individual_editor')
      )
      or public.is_wedhub_admin()
    );

    if not v_can_edit then
      raise exception 'Only the comment author or a studio admin can edit comment text.' using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.guard_review_comment_update_fn() from public, anon, authenticated;

drop trigger if exists trg_guard_review_comment_update on public.review_comments;
create trigger trg_guard_review_comment_update
  before update on public.review_comments
  for each row execute function public.guard_review_comment_update_fn();

-- -----------------------------------------------------------------------------
-- 4. public.review_collaborators (strict single-project email-locked invites)
-- -----------------------------------------------------------------------------

create table if not exists public.review_collaborators (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.review_projects(id) on delete cascade,
  email text not null check (
    email = lower(trim(email))
    and length(trim(email)) between 3 and 254
    and position('@' in email) > 1
  ),
  role text not null check (role in ('freelancer', 'senior_reviewer')),
  invited_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create unique index if not exists idx_review_collaborators_project_email_uidx
  on public.review_collaborators (project_id, lower(email));
create index if not exists idx_review_collaborators_project_id
  on public.review_collaborators (project_id);
create index if not exists idx_review_collaborators_invited_by
  on public.review_collaborators (invited_by)
  where invited_by is not null;
create index if not exists idx_review_collaborators_email_lower
  on public.review_collaborators (lower(email));

create or replace function public.normalize_review_collaborator_email_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.email := pg_catalog.lower(pg_catalog.btrim(coalesce(new.email, '')));
  return new;
end;
$$;

revoke all on function public.normalize_review_collaborator_email_fn() from public, anon, authenticated;

drop trigger if exists trg_normalize_review_collaborator_email on public.review_collaborators;
create trigger trg_normalize_review_collaborator_email
  before insert or update on public.review_collaborators
  for each row execute function public.normalize_review_collaborator_email_fn();

-- Authoritative verified email of the signed-in user (never trusts user_metadata).
create or replace function public.review_my_verified_email()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when auth.uid() is null then ''
    else coalesce((
      select pg_catalog.lower(pg_catalog.btrim(coalesce(u.email, '')))
      from auth.users u
      where u.id = auth.uid()
        and u.email_confirmed_at is not null
    ), '')
  end;
$$;

revoke all on function public.review_my_verified_email() from public, anon;
grant execute on function public.review_my_verified_email() to authenticated, service_role;

create or replace function public.review_can_manage_project(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.review_projects rp
      where rp.id = p_project_id
        and (
          public.is_wedhub_admin()
          or (
            rp.workspace_id = public.my_workspace_id()
            and (
              public.is_workspace_owner(rp.workspace_id)
              or public.my_role() in ('studio_admin', 'individual_editor')
            )
          )
        )
    );
$$;

revoke all on function public.review_can_manage_project(uuid) from public, anon;
grant execute on function public.review_can_manage_project(uuid) to authenticated, service_role;

create or replace function public.review_is_project_collaborator(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and public.review_my_verified_email() <> ''
    and exists (
      select 1
      from public.review_collaborators rc
      where rc.project_id = p_project_id
        and pg_catalog.lower(rc.email) = public.review_my_verified_email()
    );
$$;

revoke all on function public.review_is_project_collaborator(uuid) from public, anon;
grant execute on function public.review_is_project_collaborator(uuid) to authenticated, service_role;

create or replace function public.review_collaborator_can_comment(
  p_version_id uuid,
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
    and public.review_is_project_collaborator(p_project_id)
    and exists (
      select 1
      from public.review_versions rv
      where rv.id = p_version_id
        and rv.project_id = p_project_id
        and rv.workspace_id = p_workspace_id
    );
$$;

revoke all on function public.review_collaborator_can_comment(uuid, uuid, uuid) from public, anon;
grant execute on function public.review_collaborator_can_comment(uuid, uuid, uuid) to authenticated, service_role;

create or replace function public.review_comment_in_version_for_project(
  p_parent_id uuid,
  p_version_id uuid,
  p_project_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and public.review_is_project_collaborator(p_project_id)
    and exists (
      select 1
      from public.review_comments pc
      where pc.id = p_parent_id
        and pc.version_id = p_version_id
        and pc.project_id = p_project_id
    );
$$;

revoke all on function public.review_comment_in_version_for_project(uuid, uuid, uuid) from public, anon;
grant execute on function public.review_comment_in_version_for_project(uuid, uuid, uuid) to authenticated, service_role;

-- Safe collaborator project metadata RPC (zero PINs, workspace_id, clients, couples, or billing exposure).
create or replace function public.get_my_collaborator_review_projects()
returns table (
  id uuid,
  title text,
  slug text,
  description text,
  status text,
  allow_downloads boolean,
  comments_enabled boolean,
  feedback_closed_at timestamptz,
  max_voice_note_seconds integer,
  collaborator_role text,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    rp.id,
    rp.title,
    rp.slug,
    rp.description,
    rp.status,
    rp.allow_downloads,
    rp.comments_enabled,
    rp.feedback_closed_at,
    rp.max_voice_note_seconds,
    rc.role as collaborator_role,
    rp.created_at,
    rp.updated_at
  from public.review_collaborators rc
  join public.review_projects rp on rp.id = rc.project_id
  where auth.uid() is not null
    and public.review_my_verified_email() <> ''
    and pg_catalog.lower(rc.email) = public.review_my_verified_email()
  order by rp.updated_at desc, rp.created_at desc;
$$;

revoke all on function public.get_my_collaborator_review_projects() from public, anon;
grant execute on function public.get_my_collaborator_review_projects() to authenticated;

-- Helper for storage.objects policy on review-voice-notes so collaborators only access their invited project folder.
create or replace function public.review_collaborator_storage_allowed(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and pg_catalog.strpos(coalesce(p_object_name, ''), '..') = 0
    and pg_catalog.split_part(coalesce(p_object_name, ''), '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and pg_catalog.split_part(coalesce(p_object_name, ''), '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and exists (
      select 1
      from public.review_projects rp
      where rp.id = pg_catalog.split_part(p_object_name, '/', 2)::uuid
        and rp.workspace_id = pg_catalog.split_part(p_object_name, '/', 1)::uuid
        and public.review_is_project_collaborator(rp.id)
    );
$$;

revoke all on function public.review_collaborator_storage_allowed(text) from public, anon;
grant execute on function public.review_collaborator_storage_allowed(text) to authenticated, service_role;

-- RLS & grants on review_collaborators
alter table public.review_collaborators enable row level security;

revoke all on public.review_collaborators from public, anon;
grant select, insert, update, delete on public.review_collaborators to authenticated;
grant all on public.review_collaborators to service_role;

drop policy if exists review_collaborators_select on public.review_collaborators;
create policy review_collaborators_select on public.review_collaborators
  for select to authenticated
  using (
    (select public.review_can_manage_project(project_id))
    or (
      (select public.review_my_verified_email()) <> ''
      and pg_catalog.lower(email) = (select public.review_my_verified_email())
    )
  );

drop policy if exists review_collaborators_insert on public.review_collaborators;
create policy review_collaborators_insert on public.review_collaborators
  for insert to authenticated
  with check (
    (select public.review_can_manage_project(project_id))
  );

drop policy if exists review_collaborators_update on public.review_collaborators;
create policy review_collaborators_update on public.review_collaborators
  for update to authenticated
  using ((select public.review_can_manage_project(project_id)))
  with check ((select public.review_can_manage_project(project_id)));

drop policy if exists review_collaborators_delete on public.review_collaborators;
create policy review_collaborators_delete on public.review_collaborators
  for delete to authenticated
  using ((select public.review_can_manage_project(project_id)));

-- Extend review_versions & review_comments RLS strictly to invited single-project collaborators
drop policy if exists review_versions_ws_select on public.review_versions;
create policy review_versions_ws_select on public.review_versions
  for select to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.review_is_project_collaborator(project_id))
  );

drop policy if exists review_comments_ws_select on public.review_comments;
create policy review_comments_ws_select on public.review_comments
  for select to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.review_is_project_collaborator(project_id))
  );

drop policy if exists review_comments_ws_insert on public.review_comments;
create policy review_comments_ws_insert on public.review_comments
  for insert to authenticated
  with check (
    (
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
    )
    or (
      (select public.review_collaborator_can_comment(version_id, project_id, workspace_id))
      and author_user_id = (select auth.uid())
      and (
        review_comments.parent_id is null
        or (select public.review_comment_in_version_for_project(parent_id, version_id, project_id))
      )
    )
  );

drop policy if exists review_comments_ws_update on public.review_comments;
create policy review_comments_ws_update on public.review_comments
  for update to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (
      (select public.review_is_project_collaborator(project_id))
      and author_user_id = (select auth.uid())
    )
  )
  with check (
    workspace_id = (select public.my_workspace_id())
    or (
      (select public.review_is_project_collaborator(project_id))
      and author_user_id = (select auth.uid())
    )
  );

drop policy if exists review_comments_ws_delete on public.review_comments;
create policy review_comments_ws_delete on public.review_comments
  for delete to authenticated
  using (
    (
      workspace_id = (select public.my_workspace_id())
      and (
        author_user_id = (select auth.uid())
        or (select public.is_workspace_owner(workspace_id))
        or (select public.my_role()) in ('studio_admin', 'individual_editor')
        or (select public.is_wedhub_admin())
      )
    )
    or (
      (select public.review_is_project_collaborator(project_id))
      and author_user_id = (select auth.uid())
    )
  );

-- Extend private review-voice-notes storage RLS strictly to collaborator's invited project path
do $$
begin
  if exists (
    select 1 from pg_catalog.pg_tables
    where schemaname = 'storage' and tablename = 'objects'
  ) then
    drop policy if exists "review_voice_notes_ws_select" on storage.objects;
    create policy "review_voice_notes_ws_select" on storage.objects
      for select to authenticated
      using (
        bucket_id = 'review-voice-notes'
        and pg_catalog.strpos(name, '..') = 0
        and (
          pg_catalog.split_part(name, '/', 1) = (select public.my_workspace_id())::text
          or (select public.review_collaborator_storage_allowed(name))
        )
      );

    drop policy if exists "review_voice_notes_ws_insert" on storage.objects;
    create policy "review_voice_notes_ws_insert" on storage.objects
      for insert to authenticated
      with check (
        bucket_id = 'review-voice-notes'
        and pg_catalog.strpos(name, '..') = 0
        and (
          pg_catalog.split_part(name, '/', 1) = (select public.my_workspace_id())::text
          or (select public.review_collaborator_storage_allowed(name))
        )
      );
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 5. verify_couple_gallery_pin (service_role only; Master Couple Gallery)
--    Reuses couple_portals PIN first if present, else the couple's first
--    Review deliverable custom PIN. Mirrors 5/15m visitor & 30/1h lockouts.
-- -----------------------------------------------------------------------------

create or replace function public.verify_couple_gallery_pin(
  p_couple_id uuid,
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
  c_gallery_max constant integer := 30;
  c_gallery_window constant interval := interval '1 hour';
  c_gallery_lock constant interval := interval '1 hour';
  c_gallery_key constant text := '__TOKEN_LOCK__';

  v_attempt_key text;
  v_visitor text := 'v:' || pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_visitor), ''), 'unknown'), 120);
  v_pin text := pg_catalog.btrim(coalesce(p_pin, ''));
  v_now timestamptz;
  v_source text := '';
  v_salt text := '';
  v_hash text := '';
  v_proj record;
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
  if p_couple_id is null then
    return jsonb_build_object('ok', false, 'error', 'Gallery not found');
  end if;

  v_attempt_key := 'gallery:' || p_couple_id::text;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('couple_gallery_pin:' || p_couple_id::text, 0));
  v_now := pg_catalog.clock_timestamp();

  -- 1) Prefer existing couple_portals PIN for this couple if present
  select cp.pin_salt, cp.pin_hash
    into v_salt, v_hash
  from public.couple_portals cp
  where cp.couple_id = p_couple_id
    and coalesce(cp.pin_hash, '') <> ''
  order by cp.created_at asc, cp.id asc
  limit 1;

  if coalesce(v_hash, '') <> '' then
    v_source := 'couple_portal';
  else
    -- 2) Otherwise inspect the couple's first Review deliverable
    select rp.pin_mode, rp.couple_portal_id, rp.pin_salt, rp.pin_hash
      into v_proj
    from public.review_projects rp
    where rp.couple_id = p_couple_id
    order by rp.created_at asc, rp.id asc
    limit 1;

    if v_proj.pin_mode = 'custom' and coalesce(v_proj.pin_hash, '') <> '' then
      v_salt := coalesce(v_proj.pin_salt, '');
      v_hash := coalesce(v_proj.pin_hash, '');
      v_source := 'review_project';
    elsif v_proj.pin_mode = 'couple_portal' and v_proj.couple_portal_id is not null then
      select cp.pin_salt, cp.pin_hash
        into v_salt, v_hash
      from public.couple_portals cp
      where cp.id = v_proj.couple_portal_id
        and coalesce(cp.pin_hash, '') <> ''
      limit 1;
      if coalesce(v_hash, '') <> '' then
        v_source := 'couple_portal';
      end if;
    end if;

    if coalesce(v_hash, '') = '' then
      select rp.pin_salt, rp.pin_hash
        into v_salt, v_hash
      from public.review_projects rp
      where rp.couple_id = p_couple_id
        and rp.pin_mode = 'custom'
        and coalesce(rp.pin_hash, '') <> ''
      order by rp.created_at asc, rp.id asc
      limit 1;
      if coalesce(v_hash, '') <> '' then
        v_source := 'review_project';
      end if;
    end if;
  end if;

  if coalesce(v_hash, '') = '' then
    return jsonb_build_object('ok', false, 'error', 'Gallery PIN is not configured.');
  end if;

  delete from public.review_pin_attempts
   where project_slug = v_attempt_key
     and updated_at < v_now - interval '2 days';

  select * into v_v from public.review_pin_attempts where project_slug = v_attempt_key and ip_hash = v_visitor;
  select * into v_g from public.review_pin_attempts where project_slug = v_attempt_key and ip_hash = c_gallery_key;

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
      'scope', 'gallery',
      'retry_after_seconds', ceil(extract(epoch from (v_g.locked_until - v_now)))::integer,
      'error', 'This gallery is temporarily paused after many incorrect PIN attempts. Please try again later.'
    );
  end if;

  v_computed := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(coalesce(v_salt, '') || ':' || v_pin, 'UTF8')),
    'hex'
  );

  if v_pin <> '' and v_computed = v_hash then
    delete from public.review_pin_attempts where project_slug = v_attempt_key and ip_hash = v_visitor;
    return jsonb_build_object('ok', true, 'couple_id', p_couple_id, 'pin_source', v_source);
  end if;

  -- Wrong PIN: count against visitor...
  if v_v.id is null or v_v.window_started_at < v_now - c_visitor_window then
    v_count := 1;
    v_start := v_now;
  else
    v_count := v_v.failed_count + 1;
    v_start := v_v.window_started_at;
  end if;
  v_locked := case when v_count >= c_visitor_max then v_now + c_visitor_lock else null end;

  insert into public.review_pin_attempts (project_slug, ip_hash, failed_count, locked_until, updated_at, window_started_at)
  values (v_attempt_key, v_visitor, v_count, v_locked, v_now, v_start)
  on conflict (project_slug, ip_hash) do update
    set failed_count = excluded.failed_count,
        locked_until = excluded.locked_until,
        updated_at = excluded.updated_at,
        window_started_at = excluded.window_started_at;

  -- ...and against whole gallery.
  if v_g.id is null or v_g.window_started_at < v_now - c_gallery_window then
    v_g_count := 1;
    v_g_start := v_now;
  else
    v_g_count := v_g.failed_count + 1;
    v_g_start := v_g.window_started_at;
  end if;
  v_g_locked := case when v_g_count >= c_gallery_max then v_now + c_gallery_lock else null end;

  insert into public.review_pin_attempts (project_slug, ip_hash, failed_count, locked_until, updated_at, window_started_at)
  values (v_attempt_key, c_gallery_key, v_g_count, v_g_locked, v_now, v_g_start)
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

revoke all on function public.verify_couple_gallery_pin(uuid, text, text) from public, anon, authenticated;
grant execute on function public.verify_couple_gallery_pin(uuid, text, text) to service_role;
