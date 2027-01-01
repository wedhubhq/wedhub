-- 202701010061_review_couple_portals_and_client_delete.sql
-- Review-only additive migration:
--   1. Dedicated public.review_couple_portals table (auto-created 1:1 per couple with slug + 4-digit PIN)
--      so Review never touches Phase 01 Music couple_portals.
--   2. get_workspace_review_couple_portals() RPC masking PINs unless authorized.
--   3. verify_couple_gallery_pin() updated to check public.review_couple_portals FIRST.
--   4. Idempotent backfill for every existing couple missing a review_couple_portals row.
--   5. Allow nullable project_id and 'client_deleted' event_type on public.review_activity_log.

create table if not exists public.review_couple_portals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  couple_id uuid not null unique references public.couples(id) on delete cascade,
  slug text not null unique,
  pin text not null check (pin ~ '^\d{4}$'),
  pin_salt text not null default '',
  pin_hash text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_review_couple_portals_ws on public.review_couple_portals(workspace_id);
create index if not exists idx_review_couple_portals_client on public.review_couple_portals(client_id);

alter table public.review_couple_portals enable row level security;
revoke all on public.review_couple_portals from anon;

drop policy if exists review_couple_portals_ws_select on public.review_couple_portals;
create policy review_couple_portals_ws_select
  on public.review_couple_portals
  for select
  to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  );

drop policy if exists review_couple_portals_ws_insert on public.review_couple_portals;
create policy review_couple_portals_ws_insert
  on public.review_couple_portals
  for insert
  to authenticated
  with check (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  );

drop policy if exists review_couple_portals_ws_update on public.review_couple_portals;
create policy review_couple_portals_ws_update
  on public.review_couple_portals
  for update
  to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  )
  with check (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  );

drop policy if exists review_couple_portals_ws_delete on public.review_couple_portals;
create policy review_couple_portals_ws_delete
  on public.review_couple_portals
  for delete
  to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  );

create or replace function public.hash_review_couple_portal_pin_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salt text;
  v_pin text;
begin
  v_pin := pg_catalog.btrim(coalesce(new.pin, ''));
  if tg_op = 'UPDATE' and (v_pin = '' or v_pin = '****') then
    if coalesce(pg_catalog.btrim(old.pin), '') ~ '^\d{4}$' then
      v_pin := pg_catalog.btrim(old.pin);
    end if;
  end if;
  if v_pin = '' or v_pin = '****' then
    v_pin := pg_catalog.lpad((1000 + floor(pg_catalog.random() * 9000)::int)::text, 4, '0');
  end if;

  if v_pin !~ '^\d{4}$' then
    raise exception 'Couple portal PIN must be exactly 4 digits.' using errcode = '22023';
  end if;

  if tg_op = 'INSERT'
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
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function public.hash_review_couple_portal_pin_fn() from public, anon, authenticated;

drop trigger if exists trg_hash_review_couple_portal_pin on public.review_couple_portals;
create trigger trg_hash_review_couple_portal_pin
  before insert or update on public.review_couple_portals
  for each row
  execute function public.hash_review_couple_portal_pin_fn();

create or replace function public.get_workspace_review_couple_portals()
returns table(
  id uuid,
  workspace_id uuid,
  client_id uuid,
  couple_id uuid,
  slug text,
  pin text,
  created_at timestamptz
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
  v_has_custom_role boolean := false;
  v_can_manage_pins boolean := false;
begin
  if v_uid is null then
    return;
  end if;

  select p.workspace_id, p.role into v_ws, v_role
  from public.profiles p
  where p.id = v_uid;

  select public.is_wedhub_admin() into v_is_admin;

  select true, coalesce((rr.permissions->>'can_manage_links_pins')::boolean, false)
    into v_has_custom_role, v_can_manage_pins
  from public.review_member_roles rmr
  join public.review_roles rr on rr.id = rmr.role_id
  where rmr.user_id = v_uid
    and rmr.workspace_id = v_ws
  limit 1;

  v_has_custom_role := coalesce(v_has_custom_role, false);
  v_can_manage_pins := coalesce(v_can_manage_pins, false);

  return query
  select
    rcp.id,
    rcp.workspace_id,
    rcp.client_id,
    rcp.couple_id,
    rcp.slug,
    case
      when v_is_admin
        or public.is_workspace_owner(rcp.workspace_id)
        or (v_has_custom_role and v_can_manage_pins)
        or (not v_has_custom_role and v_role in ('studio_admin', 'individual_editor'))
      then rcp.pin
      else '****'
    end as pin,
    rcp.created_at
  from public.review_couple_portals rcp
  where rcp.workspace_id = v_ws
  order by rcp.created_at desc;
end;
$$;

revoke all on function public.get_workspace_review_couple_portals() from public, anon;
grant execute on function public.get_workspace_review_couple_portals() to authenticated;

create or replace function public.verify_couple_gallery_pin(p_couple_id uuid, p_pin text, p_visitor text)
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

  -- 1. Check Review's auto-created couple portal first
  select rcp.pin_salt, rcp.pin_hash
    into v_salt, v_hash
  from public.review_couple_portals rcp
  where rcp.couple_id = p_couple_id
    and coalesce(rcp.pin_hash, '') <> ''
  limit 1;

  if coalesce(v_hash, '') <> '' then
    v_source := 'review_couple_portal';
  else
    -- 2. Fallback to Music couple_portals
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
      -- 3. Fallback to earliest review_projects PIN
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

-- Backfill review_couple_portals for all existing couples missing one
do $$
declare
  r record;
  v_client_slug text;
  v_couple_slug text;
  v_base_slug text;
  v_slug text;
  v_suffix integer;
  v_pin text;
begin
  for r in
    select c.id as couple_id, c.workspace_id, c.client_id, c.names as couple_names, cl.name as client_name
    from public.couples c
    join public.clients cl on cl.id = c.client_id
    left join public.review_couple_portals rcp on rcp.couple_id = c.id
    where rcp.id is null
    order by c.created_at asc, c.id asc
  loop
    v_client_slug := trim(both '-' from regexp_replace(lower(coalesce(r.client_name, '')), '[^a-z0-9]+', '-', 'g'));
    if v_client_slug = '' then
      v_client_slug := 'client';
    end if;
    v_couple_slug := trim(both '-' from regexp_replace(lower(coalesce(r.couple_names, '')), '[^a-z0-9]+', '-', 'g'));
    if v_couple_slug = '' then
      v_couple_slug := 'couple';
    end if;

    v_base_slug := v_client_slug || '/' || v_couple_slug;
    v_slug := v_base_slug;
    v_suffix := 2;
    while exists (select 1 from public.review_couple_portals where slug = v_slug) loop
      v_slug := v_base_slug || '-' || v_suffix::text;
      v_suffix := v_suffix + 1;
    end loop;

    select rp.pin into v_pin
    from public.review_projects rp
    where rp.couple_id = r.couple_id
      and rp.pin_mode = 'custom'
      and rp.pin ~ '^\d{4}$'
    order by rp.created_at asc, rp.id asc
    limit 1;

    if v_pin is null or v_pin !~ '^\d{4}$' then
      v_pin := lpad((1000 + floor(random() * 9000)::int)::text, 4, '0');
    end if;

    insert into public.review_couple_portals (workspace_id, client_id, couple_id, slug, pin)
    values (r.workspace_id, r.client_id, r.couple_id, v_slug, v_pin)
    on conflict (couple_id) do nothing;
  end loop;
end;
$$;

-- Allow client_deleted events in review_activity_log (with nullable project_id)
alter table public.review_activity_log
  alter column project_id drop not null;

alter table public.review_activity_log
  drop constraint if exists review_activity_log_event_type_check;

alter table public.review_activity_log
  add constraint review_activity_log_event_type_check
  check (
    event_type = any (
      array[
        'deliverable_created'::text,
        'version_uploaded'::text,
        'version_deleted'::text,
        'client_deleted'::text,
        'submitted_for_qc'::text,
        'promoted_to_couple_draft'::text,
        'recalled_from_couple'::text,
        'couple_viewed'::text,
        'couple_requested_changes'::text,
        'couple_approved_cut'::text,
        'feedback_closed'::text,
        'feedback_reopened'::text,
        'pin_changed'::text,
        'role_changed'::text
      ]
    )
  );
