-- =============================================================================
-- Migration 039: Phase 02 — review.wedhubhq.com V1 upgrade (additive)
-- LOCAL ONLY until explicitly approved for production push.
-- Zero ALTER / UPDATE / DROP statements on any Phase 01 (music.wedhubhq.com) tables:
--   tracks, playlists, playlist_items, prebuilt_playlists, filter_sections,
--   discovery_queue, usage_history, clients, couples, couple_portals, app_config.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. review_projects additions (lifecycle, voice cap, share_role, comment seq)
-- -----------------------------------------------------------------------------

alter table public.review_projects
  add column if not exists plan_tier text not null default 'free'
    check (plan_tier in ('free', 'pro', 'studio')),
  add column if not exists expires_at timestamptz default (now() + interval '60 days'),
  add column if not exists max_voice_note_seconds integer not null default 60
    check (max_voice_note_seconds between 10 and 300),
  add column if not exists share_role text not null default 'client_view'
    check (share_role in ('client_view', 'team_view')),
  add column if not exists next_comment_seq integer not null default 1
    check (next_comment_seq > 0);

create index if not exists idx_review_projects_expires_at
  on public.review_projects (expires_at)
  where expires_at is not null;

-- -----------------------------------------------------------------------------
-- 2. Upgrade PIN trigger to support 4-6 digit custom PINs (keep revoked!)
-- -----------------------------------------------------------------------------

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
    if old.pin_mode = 'custom' and coalesce(pg_catalog.btrim(old.pin), '') ~ '^\d{4,6}$' then
      v_pin := pg_catalog.btrim(old.pin);
    end if;
  end if;
  if v_pin = '' or v_pin = '****' then
    v_pin := pg_catalog.lpad((1000 + floor(pg_catalog.random() * 9000)::int)::text, 4, '0');
  end if;

  if v_pin !~ '^\d{4,6}$' then
    raise exception 'Custom PIN must be 4 to 6 digits.' using errcode = '22023';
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

revoke all on function public.hash_review_project_pin_fn() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Update verify_review_project_pin (expires_at rejection + share_role return)
-- -----------------------------------------------------------------------------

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

  select id, slug, pin_mode, couple_portal_id, pin_salt, pin_hash, expires_at, share_role
    into v_project
  from public.review_projects
  where slug = v_slug
  limit 1;

  if v_project.id is null then
    return jsonb_build_object('ok', false, 'error', 'Project not found');
  end if;

  if v_project.expires_at is not null and v_project.expires_at < v_now then
    return jsonb_build_object('ok', false, 'expired', true, 'error', 'This review link has expired.');
  end if;

  if v_project.pin_mode = 'none' then
    return jsonb_build_object(
      'ok', true,
      'project_id', v_project.id,
      'pin_mode', 'none',
      'share_role', v_project.share_role
    );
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
    return jsonb_build_object(
      'ok', true,
      'project_id', v_project.id,
      'pin_mode', v_project.pin_mode,
      'share_role', v_project.share_role
    );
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
-- 4. Update get_workspace_review_projects() with new V1 columns
-- -----------------------------------------------------------------------------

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
-- 5. review_versions additions (dropbox/direct_mp4, video_label, FPS, start TC)
-- -----------------------------------------------------------------------------

do $$
declare
  r record;
begin
  for r in
    select conname
    from pg_catalog.pg_constraint
    where conrelid = 'public.review_versions'::regclass
      and contype = 'c'
      and pg_catalog.pg_get_constraintdef(oid) ilike '%source_provider%'
  loop
    execute pg_catalog.format('alter table public.review_versions drop constraint if exists %I', r.conname);
  end loop;
end $$;

alter table public.review_versions
  add constraint review_versions_source_provider_check check (
    source_provider in ('', 'youtube', 'vimeo', 'google_drive', 'dropbox', 'direct_mp4', 'cloudflare_r2', 'cloudflare_stream', 'other')
  );

alter table public.review_versions
  add column if not exists video_label text not null default 'Highlight'
    check (length(trim(video_label)) between 1 and 80),
  add column if not exists default_fps numeric(6,3) not null default 23.976
    check (default_fps in (23.976, 24, 25, 29.97, 30, 50, 60)),
  add column if not exists timeline_start_tc text not null default '01:00:00:00'
    check (timeline_start_tc ~ '^\d{2}:\d{2}:\d{2}:\d{2}$');

-- -----------------------------------------------------------------------------
-- 6. review_comments additions (short_code, visibility, guest, voice, is_locked)
-- -----------------------------------------------------------------------------

alter table public.review_comments
  add column if not exists short_code text,
  add column if not exists visibility text not null default 'public'
    check (visibility in ('public', 'team_only')),
  add column if not exists author_type text not null default 'team'
    check (author_type in ('team', 'guest', 'editor_import')),
  add column if not exists guest_name text not null default '',
  add column if not exists guest_email text not null default '',
  add column if not exists voice_note_url text not null default '',
  add column if not exists voice_note_duration_sec numeric(6,2)
    check (voice_note_duration_sec is null or (voice_note_duration_sec > 0 and voice_note_duration_sec <= 300)),
  add column if not exists voice_note_transcript text not null default '',
  add column if not exists is_locked boolean not null default false;

-- Backfill short_code for any existing rows deterministically per project_id
with numbered as (
  select
    rc.id,
    rc.project_id,
    coalesce((
      select max(substring(existing.short_code from '^c([0-9]+)$')::integer)
      from public.review_comments existing
      where existing.project_id = rc.project_id
        and existing.short_code ~ '^c[1-9][0-9]*$'
    ), 0) + row_number() over (partition by rc.project_id order by rc.created_at asc, rc.id asc) as seq_num
  from public.review_comments rc
  where rc.short_code is null
)
update public.review_comments rc
set short_code = 'c' || n.seq_num::text
from numbered n
where rc.id = n.id;

-- Advance next_comment_seq on every project past the highest assigned short_code
update public.review_projects rp
set next_comment_seq = greatest(rp.next_comment_seq, m.max_seq + 1)
from (
  select
    project_id,
    max(substring(short_code from '^c([0-9]+)$')::integer) as max_seq
  from public.review_comments
  where short_code ~ '^c[1-9][0-9]*$'
  group by project_id
) m
where rp.id = m.project_id;

alter table public.review_comments
  alter column short_code set not null;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.review_comments'::regclass
      and conname = 'review_comments_short_code_check'
  ) then
    alter table public.review_comments
      add constraint review_comments_short_code_check check (short_code ~ '^c[1-9][0-9]*$');
  end if;

  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.review_comments'::regclass
      and conname = 'review_comments_project_short_code_key'
  ) then
    alter table public.review_comments
      add constraint review_comments_project_short_code_key unique (project_id, short_code);
  end if;
end $$;

-- Drop old body check constraint and replace with body-or-voice check
do $$
declare
  r record;
begin
  for r in
    select conname
    from pg_catalog.pg_constraint
    where conrelid = 'public.review_comments'::regclass
      and contype = 'c'
      and conname <> 'review_comments_short_code_check'
      and pg_catalog.pg_get_constraintdef(oid) ilike '%body%'
  loop
    execute pg_catalog.format('alter table public.review_comments drop constraint if exists %I', r.conname);
  end loop;
end $$;

alter table public.review_comments
  add constraint review_comments_body_or_voice_check check (
    (length(trim(body)) > 0 or length(trim(voice_note_url)) > 0)
    and length(body) <= 4000
  );

-- Atomic per-project short_code assignment trigger (c1, c2, ...)
create or replace function public.assign_review_comment_short_code_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_seq integer;
begin
  update public.review_projects
  set next_comment_seq = next_comment_seq + 1
  where id = new.project_id
  returning next_comment_seq - 1 into v_seq;

  if v_seq is null then
    raise exception 'Review project not found for comment.' using errcode = '23503';
  end if;

  new.short_code := 'c' || v_seq::text;
  return new;
end;
$$;

revoke all on function public.assign_review_comment_short_code_fn() from public, anon, authenticated;

drop trigger if exists trg_assign_review_comment_short_code on public.review_comments;
create trigger trg_assign_review_comment_short_code
  before insert on public.review_comments
  for each row execute function public.assign_review_comment_short_code_fn();

create index if not exists idx_review_comments_version_vis
  on public.review_comments (version_id, visibility, timecode_seconds asc nulls last, created_at asc);

-- -----------------------------------------------------------------------------
-- 7. Private review-voice-notes Storage bucket + workspace-scoped RLS (guarded)
-- -----------------------------------------------------------------------------

do $$
begin
  if exists (
    select 1 from pg_catalog.pg_tables
    where schemaname = 'storage' and tablename = 'buckets'
  ) then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (
      'review-voice-notes',
      'review-voice-notes',
      false,
      5242880,
      array['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/x-m4a', 'audio/aac']
    )
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;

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
          and pg_catalog.split_part(name, '/', 1) = (select public.my_workspace_id())::text
        );

      drop policy if exists "review_voice_notes_ws_insert" on storage.objects;
      create policy "review_voice_notes_ws_insert" on storage.objects
        for insert to authenticated
        with check (
          bucket_id = 'review-voice-notes'
          and pg_catalog.strpos(name, '..') = 0
          and pg_catalog.split_part(name, '/', 1) = (select public.my_workspace_id())::text
        );

      drop policy if exists "review_voice_notes_ws_delete" on storage.objects;
      create policy "review_voice_notes_ws_delete" on storage.objects
        for delete to authenticated
        using (
          bucket_id = 'review-voice-notes'
          and pg_catalog.strpos(name, '..') = 0
          and pg_catalog.split_part(name, '/', 1) = (select public.my_workspace_id())::text
        );
    end if;
  end if;
end $$;
