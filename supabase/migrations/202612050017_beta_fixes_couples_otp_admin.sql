-- Migration 017: Beta QA Fixes (OTP Auth Provider Guard, Admin RPCs, Couple Portal Owner/Admin RLS & Full Catalog)
-- Non-destructive, additive hardening on backup/antigravity.

-- 1. Rate-limit store for pre-OTP Google-account check Edge Function (service_role only via RLS)
create table if not exists public.auth_provider_check_attempts (
  key_hash text primary key,
  attempt_count integer not null default 0,
  window_started_at timestamptz not null default now(),
  blocked_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.auth_provider_check_attempts enable row level security;
revoke all on table public.auth_provider_check_attempts from anon, authenticated, public;
grant all on table public.auth_provider_check_attempts to service_role;

-- 2. Harden admin verification: caller MUST exist in public.platform_admins with confirmed email
create or replace function public.is_wedhub_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists(
    select 1
    from public.platform_admins pa
    join auth.users u on lower(u.email) = lower(pa.email)
    where u.id = auth.uid()
      and u.email_confirmed_at is not null
      and pa.role = 'wedhub_admin'
  );
$$;

revoke all on function public.is_wedhub_admin() from anon, public;
grant execute on function public.is_wedhub_admin() to authenticated;

create or replace function public.admin_list_users()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows jsonb := '[]'::jsonb;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'name', p.name,
    'email', p.email,
    'phone', p.phone,
    'agency', p.agency,
    'role', p.role,
    'plan', p.plan,
    'wedding_focus', p.wedding_focus,
    'coupon_code_used', p.coupon_code_used,
    'invoice_refs', p.invoice_refs,
    'pending_manual_refund', p.pending_manual_refund,
    'previous_plan', p.previous_plan,
    'cancelled_pro_at', p.cancelled_pro_at,
    'created_at', p.created_at
  ) order by p.created_at desc), '[]'::jsonb) into v_rows
  from public.profiles p;

  return v_rows;
end;
$$;

create or replace function public.admin_list_feedback()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows jsonb := '[]'::jsonb;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', f.id,
    'user_id', f.user_id,
    'user_name', f.user_name,
    'user_email', f.user_email,
    'plan', f.plan,
    'page_url', f.page_url,
    'comment', f.comment,
    'created_at', f.created_at
  ) order by f.created_at desc), '[]'::jsonb) into v_rows
  from public.feedback f;

  return v_rows;
end;
$$;

revoke all on function public.admin_list_users() from anon, public;
grant execute on function public.admin_list_users() to authenticated;

revoke all on function public.admin_list_feedback() from anon, public;
grant execute on function public.admin_list_feedback() to authenticated;

-- 3. Studio Owner / Platform Admin enforcement for Couples & Couple Portals (Item 12)
create or replace function public.is_workspace_owner(p_ws_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists(
    select 1
    from public.workspaces w
    where w.id = p_ws_id
      and w.owner_id = auth.uid()
  );
$$;

revoke all on function public.is_workspace_owner(uuid) from anon, public;
grant execute on function public.is_workspace_owner(uuid) to authenticated;

drop policy if exists "couples_ws_all" on public.couples;
drop policy if exists "couples_ws_select" on public.couples;
drop policy if exists "couples_ws_insert" on public.couples;
drop policy if exists "couples_owner_admin_update" on public.couples;
drop policy if exists "couples_owner_admin_delete" on public.couples;

create policy "couples_ws_select" on public.couples
  for select using (workspace_id = public.my_workspace_id() or public.is_wedhub_admin());

create policy "couples_ws_insert" on public.couples
  for insert with check (workspace_id = public.my_workspace_id() or public.is_wedhub_admin());

create policy "couples_owner_admin_update" on public.couples
  for update
  using (public.is_wedhub_admin() or (workspace_id = public.my_workspace_id() and public.is_workspace_owner(workspace_id)))
  with check (public.is_wedhub_admin() or (workspace_id = public.my_workspace_id() and public.is_workspace_owner(workspace_id)));

create policy "couples_owner_admin_delete" on public.couples
  for delete
  using (public.is_wedhub_admin() or (workspace_id = public.my_workspace_id() and public.is_workspace_owner(workspace_id)));

drop policy if exists "couple_portals_ws_all" on public.couple_portals;
drop policy if exists "couple_portals_ws_select" on public.couple_portals;
drop policy if exists "couple_portals_ws_insert" on public.couple_portals;
drop policy if exists "couple_portals_ws_update" on public.couple_portals;
drop policy if exists "couple_portals_owner_admin_delete" on public.couple_portals;

create policy "couple_portals_ws_select" on public.couple_portals
  for select using (workspace_id = public.my_workspace_id() or public.is_wedhub_admin());

create policy "couple_portals_ws_insert" on public.couple_portals
  for insert with check (workspace_id = public.my_workspace_id() or public.is_wedhub_admin());

-- Allow workspace editors to propose tracks, while owner/admin can manage portal details
create policy "couple_portals_ws_update" on public.couple_portals
  for update
  using (workspace_id = public.my_workspace_id() or public.is_wedhub_admin())
  with check (workspace_id = public.my_workspace_id() or public.is_wedhub_admin());

create policy "couple_portals_owner_admin_delete" on public.couple_portals
  for delete
  using (public.is_wedhub_admin() or (workspace_id = public.my_workspace_id() and public.is_workspace_owner(workspace_id)));

create or replace function public.guard_couple_portal_update_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() = 'service_role' or public.is_wedhub_admin() or public.is_workspace_owner(old.workspace_id) then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.workspace_id is distinct from old.workspace_id
     or new.client_id is distinct from old.client_id
     or new.couple_id is distinct from old.couple_id
     or new.client_name is distinct from old.client_name
     or new.catalog_style is distinct from old.catalog_style
     or new.wedding_month is distinct from old.wedding_month
     or new.wedding_year is distinct from old.wedding_year
     or new.slug is distinct from old.slug
     or new.pin is distinct from old.pin
     or new.pin_salt is distinct from old.pin_salt
     or new.pin_hash is distinct from old.pin_hash
     or new.editor_message is distinct from old.editor_message then
    raise exception 'Only the studio owner or platform admin can edit portal settings.' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_couple_portal_update on public.couple_portals;
create trigger trg_guard_couple_portal_update
  before update on public.couple_portals
  for each row execute function public.guard_couple_portal_update_fn();

-- 4. Couple Portal RPCs: public non-sensitive header + complete catalog fields & taxonomies for rebuilt Explore UI
create or replace function public.get_public_couple_portal_header(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_portal record;
  v_cli_name text;
  v_cpl_names text;
begin
  select id, slug, client_id, couple_id, client_name, catalog_style, wedding_month, wedding_year, editor_message
  into v_portal
  from public.couple_portals
  where slug = trim(coalesce(p_slug, ''))
  limit 1;

  if v_portal.id is null then
    return jsonb_build_object('error', 'Portal not found');
  end if;

  select name into v_cli_name from public.clients where id = v_portal.client_id;
  select names into v_cpl_names from public.couples where id = v_portal.couple_id;

  return jsonb_build_object(
    'portal', jsonb_build_object(
      'id', v_portal.id,
      'slug', v_portal.slug,
      'clientName', coalesce(nullif(v_portal.client_name, ''), v_cli_name, 'Studio'),
      'coupleNames', coalesce(v_cpl_names, 'Couple'),
      'catalogStyle', coalesce(v_portal.catalog_style, 'western'),
      'weddingMonth', v_portal.wedding_month,
      'weddingYear', v_portal.wedding_year,
      'editorMessage', coalesce(v_portal.editor_message, '')
    )
  );
end;
$$;

revoke all on function public.get_public_couple_portal_header(text) from public;
grant execute on function public.get_public_couple_portal_header(text) to anon, authenticated;

create or replace function public.fetch_couple_portal_catalog(p_slug text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_portal record;
  v_attempt record;
  v_token_key text := '__TOKEN_LOCK__';
  v_computed text;
  v_tracks jsonb := '[]'::jsonb;
  v_taxonomies jsonb := '{}'::jsonb;
  v_events jsonb := '[]'::jsonb;
  v_feels jsonb := '[]'::jsonb;
  v_cli_name text;
  v_cpl_names text;
begin
  select * into v_portal
  from public.couple_portals
  where slug = trim(coalesce(p_slug, ''))
  limit 1;

  if v_portal.id is null then
    return jsonb_build_object('error', 'Portal not found');
  end if;

  select * into v_attempt
  from public.couple_portal_attempts
  where portal_slug = v_portal.slug and ip_hash = v_token_key;

  if v_attempt.locked_until is not null and v_attempt.locked_until > now() then
    return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many incorrect PIN attempts. Try again in 15 minutes.');
  end if;

  v_computed := encode(extensions.digest(convert_to(v_portal.pin_salt || ':' || trim(coalesce(p_pin, '')), 'UTF8'), 'sha256'), 'hex');
  if coalesce(v_portal.pin_hash, '') = '' or v_computed <> v_portal.pin_hash then
    insert into public.couple_portal_attempts (portal_slug, ip_hash, failed_count, locked_until, updated_at)
    values (v_portal.slug, v_token_key, 1, null, now())
    on conflict (portal_slug, ip_hash) do update
      set failed_count = public.couple_portal_attempts.failed_count + 1,
          locked_until = case when public.couple_portal_attempts.failed_count + 1 >= 5 then now() + interval '15 minutes' else null end,
          updated_at = now();
    return jsonb_build_object('ok', false, 'error', 'Incorrect PIN.');
  end if;

  delete from public.couple_portal_attempts where portal_slug = v_portal.slug and ip_hash = v_token_key;

  select name into v_cli_name from public.clients where id = v_portal.client_id;
  select names into v_cpl_names from public.couples where id = v_portal.couple_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'title', t.title, 'artist', t.artist, 'duration', t.duration,
    'length_bucket', t.length_bucket, 'source', t.source, 'url', t.url,
    'spotify_url', t.spotify_url, 'soundcloud_url', t.soundcloud_url, 'youtube_url', t.youtube_url,
    'events', t.events, 'feels', t.feels, 'genre', t.genre, 'culture', t.culture,
    'language', t.language, 'video_types', t.video_types, 'pace', t.pace, 'era', t.era,
    'vocal_type', t.vocal_type, 'notes', t.notes,
    'catalog_style', t.catalog_style, 'hidden_tags', t.hidden_tags
  ) order by t.created_at desc), '[]'::jsonb) into v_tracks
  from public.tracks t;

  select coalesce(taxonomies, '{}'::jsonb), coalesce(taxonomies->'events', '[]'::jsonb), coalesce(taxonomies->'feels', '[]'::jsonb)
  into v_taxonomies, v_events, v_feels
  from public.app_config where id = 'global';

  return jsonb_build_object(
    'ok', true,
    'portal', jsonb_build_object(
      'id', v_portal.id,
      'slug', v_portal.slug,
      'clientName', coalesce(nullif(v_portal.client_name, ''), v_cli_name, 'Studio'),
      'coupleNames', coalesce(v_cpl_names, 'Couple'),
      'catalogStyle', coalesce(v_portal.catalog_style, 'western'),
      'weddingMonth', v_portal.wedding_month,
      'weddingYear', v_portal.wedding_year,
      'editorMessage', v_portal.editor_message,
      'proposedTracks', v_portal.proposed_tracks,
      'wishlistTrackIds', v_portal.wishlist_track_ids,
      'customLinks', v_portal.custom_links
    ),
    'tracks', v_tracks,
    'taxonomies', v_taxonomies,
    'events', v_events,
    'feels', v_feels
  );
end;
$$;

revoke all on function public.fetch_couple_portal_catalog(text, text) from public;
grant execute on function public.fetch_couple_portal_catalog(text, text) to anon, authenticated;
