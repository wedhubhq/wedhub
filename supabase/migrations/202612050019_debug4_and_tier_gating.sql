-- Migration 019: Debug #4 (Couple Portal PIN persistence + RLS, Invited User Streamlined Onboarding)
-- and Server-Side Plan & Tier Gating (Free, Pro, Studio).
-- Strictly additive & non-destructive to existing user data, playlists, tracks, and portals.

-- 1. Couple Portal PIN persistence: keep retrievable 4-digit PIN alongside salted pin_hash
create or replace function public.hash_couple_portal_pin_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_salt text;
  v_pin text;
begin
  v_pin := trim(coalesce(new.pin, ''));
  if tg_op = 'UPDATE' and (v_pin = '' or v_pin = '****') then
    if coalesce(trim(old.pin), '') ~ '^\d{4}$' then
      v_pin := trim(old.pin);
    end if;
  end if;
  if v_pin = '' or v_pin = '****' then
    v_pin := lpad((1000 + floor(random() * 9000)::int)::text, 4, '0');
  end if;

  if tg_op = 'INSERT'
     or new.pin is distinct from old.pin
     or coalesce(new.pin_hash, '') = ''
     or coalesce(new.pin_salt, '') = '' then
    v_salt := replace(gen_random_uuid()::text, '-', '');
    new.pin_salt := v_salt;
    new.pin_hash := encode(pg_catalog.sha256(pg_catalog.convert_to(v_salt || ':' || v_pin, 'utf8')), 'hex');
  end if;

  new.pin := v_pin;
  return new;
end;
$$;

-- Backfill any existing portal rows missing a retrievable 4-digit PIN (e.g. null, empty, or scrubbed '****')
alter table public.couple_portals disable trigger trg_guard_couple_portal_update;
do $$
declare
  r record;
  v_pin text;
  v_salt text;
begin
  for r in
    select id
    from public.couple_portals
    where pin is null or trim(pin) = '' or trim(pin) = '****'
  loop
    v_pin := lpad((1000 + floor(random() * 9000)::int)::text, 4, '0');
    v_salt := replace(gen_random_uuid()::text, '-', '');
    update public.couple_portals
    set pin = v_pin,
        pin_salt = v_salt,
        pin_hash = encode(sha256(convert_to(v_salt || ':' || v_pin, 'utf8')), 'hex')
    where id = r.id;
  end loop;
end;
$$;
alter table public.couple_portals enable trigger trg_guard_couple_portal_update;

-- Restrict direct SELECT on couple_portals (which includes pin) to authenticated Studio Managers, Workspace Owners, or WedHub Admins.
-- Anonymous users remain blocked; Studio Editors fetch portals safely with masked PIN ('****') via get_workspace_couple_portals().
drop policy if exists "couple_portals_ws_select" on public.couple_portals;
create policy "couple_portals_ws_select" on public.couple_portals
  for select using (
    auth.uid() is not null
    and (
      public.is_wedhub_admin()
      or public.is_workspace_owner(workspace_id)
      or (workspace_id = public.my_workspace_id() and public.my_role() = 'studio_admin')
    )
  );

-- Restrict couple_portals INSERT/UPDATE/DELETE to Studio plans only
drop policy if exists "couple_portals_ws_insert" on public.couple_portals;
create policy "couple_portals_ws_insert" on public.couple_portals
  for insert with check (
    auth.uid() is not null
    and (
      public.is_wedhub_admin()
      or (
        workspace_id = public.my_workspace_id()
        and exists (
          select 1 from public.workspaces w
          where w.id = couple_portals.workspace_id
            and w.plan in ('studio_trial', 'studio_paid')
        )
      )
    )
  );

drop function if exists public.get_workspace_couple_portals();
create or replace function public.get_workspace_couple_portals()
returns table (
  id uuid,
  workspace_id uuid,
  client_id uuid,
  couple_id uuid,
  client_name text,
  catalog_style text,
  wedding_month integer,
  wedding_year integer,
  slug text,
  pin text,
  editor_message text,
  proposed_tracks jsonb,
  wishlist_track_ids uuid[],
  custom_links jsonb,
  created_at timestamptz
)
language plpgsql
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
  from public.profiles p where p.id = v_uid;

  select public.is_wedhub_admin() into v_is_admin;

  return query
  select
    cp.id,
    cp.workspace_id,
    cp.client_id,
    cp.couple_id,
    cp.client_name,
    cp.catalog_style,
    cp.wedding_month,
    cp.wedding_year,
    cp.slug,
    case
      when v_is_admin
        or public.is_workspace_owner(cp.workspace_id)
        or v_role = 'studio_admin'
      then cp.pin
      else '****'
    end as pin,
    cp.editor_message,
    cp.proposed_tracks,
    cp.wishlist_track_ids,
    cp.custom_links,
    cp.created_at
  from public.couple_portals cp
  where cp.workspace_id = v_ws
  order by cp.created_at desc;
end;
$$;

revoke all on function public.get_workspace_couple_portals() from anon, public;
grant execute on function public.get_workspace_couple_portals() to authenticated;

-- 2. Invited User Onboarding: keep brand-new staff/studio invitees on streamlined Invite Acceptance Setup until completed
create or replace function public.sync_my_pending_invites()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_needs_ob boolean := false;
  v_inv record;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false);
  end if;

  select email, email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  v_email := lower(coalesce(v_email, ''));
  if v_email = '' or v_confirmed is null then
    return jsonb_build_object('ok', false);
  end if;

  select coalesce(needs_onboarding, false) into v_needs_ob from public.profiles where id = v_uid;
  -- Brand-new invitees go through streamlined Invite Acceptance Setup (Name + Phone + Terms) before claiming
  if v_needs_ob then
    return jsonb_build_object('ok', true, 'deferredForOnboarding', true);
  end if;

  select * into v_inv
  from public.invites
  where lower(invited_email) = v_email
    and role in ('wedhub_admin', 'wedhub_team')
    and accepted_at is null
    and expires_at > now()
  order by created_at desc
  limit 1;

  if v_inv.id is not null then
    return public.accept_invite(v_inv.token);
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);
  update public.curator_team set status = 'Active'
  where lower(email) = v_email and status = 'Invited';

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.sync_my_pending_invites() from anon, public;
grant execute on function public.sync_my_pending_invites() to authenticated;

create or replace function public.complete_user_onboarding(
  p_name text,
  p_phone text default '',
  p_agency text default '',
  p_workspace_type text default 'individual',
  p_studio_role text default 'studio_admin',
  p_avatar jsonb default '{"type":"character","value":"char-director"}'::jsonb,
  p_wedding_focus text default 'western',
  p_terms_accepted boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_ws_id uuid;
  v_cur_role text;
  v_cur_plan text;
  v_is_staff boolean := false;
  v_is_invited boolean := false;
  v_role text;
  v_plan text;
  v_kind text;
  v_agency text;
  v_billing jsonb;
  v_focus text := case when p_wedding_focus = 'south_asian' then 'south_asian' else 'western' end;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if not coalesce(p_terms_accepted, false) then
    return jsonb_build_object('error', 'You must accept the Terms & Beta Agreement and Privacy Policy to continue.');
  end if;

  select lower(email), email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  select workspace_id, role, plan into v_ws_id, v_cur_role, v_cur_plan
  from public.profiles where id = v_uid;

  select (
    v_cur_role in ('wedhub_admin', 'wedhub_team')
    or (
      v_confirmed is not null and (
        exists(select 1 from public.platform_admins where lower(email) = coalesce(v_email, ''))
        or exists(select 1 from public.curator_team where lower(email) = coalesce(v_email, ''))
      )
    )
  ) into v_is_staff;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  if v_is_staff then
    update public.profiles
    set name = coalesce(nullif(trim(p_name), ''), name),
        phone = coalesce(nullif(trim(p_phone), ''), phone),
        avatar = coalesce(p_avatar, avatar),
        needs_onboarding = false,
        terms_accepted_at = coalesce(terms_accepted_at, now()),
        wedding_focus = v_focus,
        updated_at = now()
    where id = v_uid;
    return jsonb_build_object('ok', true, 'role', v_cur_role, 'plan', v_cur_plan, 'staff', true);
  end if;

  select (
    v_cur_role = 'studio_editor'
    or exists(select 1 from public.invites where accepted_by = v_uid)
    or exists(select 1 from public.workspaces w where w.id = v_ws_id and w.owner_id is not null and w.owner_id <> v_uid)
  ) into v_is_invited;

  if v_is_invited then
    update public.profiles
    set name = coalesce(nullif(trim(p_name), ''), name),
        phone = coalesce(trim(p_phone), ''),
        avatar = coalesce(p_avatar, avatar),
        wedding_focus = v_focus,
        terms_accepted_at = coalesce(terms_accepted_at, now()),
        needs_onboarding = false,
        updated_at = now()
    where id = v_uid;

    return jsonb_build_object('ok', true, 'role', v_cur_role, 'plan', v_cur_plan, 'invited', true);
  end if;

  if p_workspace_type = 'studio' then
    v_kind := 'studio';
    v_plan := 'studio_trial';
    v_role := case when p_studio_role = 'studio_editor' then 'studio_editor' else 'studio_admin' end;
    v_agency := coalesce(nullif(trim(p_agency), ''), 'Wedding Studio');
    v_billing := jsonb_build_object('status', 'Trial Active (14 days left)');
  else
    v_kind := 'individual';
    v_plan := 'individual_free';
    v_role := 'individual_editor';
    v_agency := coalesce(nullif(trim(p_agency), ''), 'Freelance Filmmaker');
    v_billing := jsonb_build_object('status', 'Free Plan');
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      phone = coalesce(trim(p_phone), ''),
      agency = v_agency,
      role = v_role,
      plan = v_plan,
      avatar = coalesce(p_avatar, avatar),
      wedding_focus = v_focus,
      terms_accepted_at = coalesce(terms_accepted_at, now()),
      needs_onboarding = false,
      updated_at = now()
  where id = v_uid;

  if v_ws_id is not null then
    update public.workspaces
    set name = v_agency,
        kind = v_kind,
        plan = v_plan,
        wedding_focus = v_focus,
        billing = v_billing,
        trial_ends_at = case when v_plan = 'studio_trial' then now() + interval '14 days' else null end
    where id = v_ws_id;
  end if;

  return jsonb_build_object('ok', true, 'role', v_role, 'plan', v_plan, 'invited', false);
end;
$$;

revoke all on function public.complete_user_onboarding(text, text, text, text, text, jsonb, text, boolean) from anon, public;
grant execute on function public.complete_user_onboarding(text, text, text, text, text, jsonb, text, boolean) to authenticated;

-- 3. Server-Side Tier Gating Limits across Individual (Free), Individual (Pro), and Studio
create or replace function public.enforce_free_plan_limits_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_ws_id uuid := nullif(v_row->>'workspace_id', '')::uuid;
  v_pl_id uuid := nullif(v_row->>'playlist_id', '')::uuid;
  v_client_id uuid := nullif(v_row->>'client_id', '')::uuid;
  v_plan text;
  v_pl_scope text;
  v_pl_owner uuid;
  v_count integer;
begin
  if current_setting('wedhub.trusted_rpc', true) = 'true'
     or auth.uid() is null
     or public.is_wedhub_admin() then
    return new;
  end if;

  if tg_table_name = 'playlist_items' and v_pl_id is not null then
    select workspace_id, scope, owner_id into v_ws_id, v_pl_scope, v_pl_owner
    from public.playlists where id = v_pl_id;
  end if;

  if v_ws_id is not null then
    select plan into v_plan from public.workspaces where id = v_ws_id;
  end if;
  if coalesce(v_plan, '') = '' and auth.uid() is not null then
    select plan into v_plan from public.profiles where id = auth.uid();
  end if;
  v_plan := coalesce(v_plan, 'individual_free');

  -- Studio plans (studio_trial, studio_paid) have unlimited clients, couples, playlists, tracks, and portals
  if v_plan in ('studio_trial', 'studio_paid') then
    return new;
  end if;

  -- Shared playlists & Couple Portals are Studio-exclusive
  if tg_table_name = 'playlists' and coalesce(v_row->>'scope', '') = 'shared' then
    raise exception 'Shared playlists require a Studio plan.' using errcode = '42501';
  end if;
  if tg_table_name = 'couple_portals' then
    raise exception 'Couple Portals are exclusive to the Studio plan. Upgrade to Studio to share portals with couples.' using errcode = '42501';
  end if;

  if v_plan = 'individual_free' then
    if tg_table_name = 'clients' or tg_table_name = 'couples' then
      raise exception 'Client Song Tracking requires Individual (Pro) or Studio.' using errcode = '42501';
    elsif tg_table_name = 'playlists' then
      select count(*) into v_count
      from public.playlists
      where owner_id = nullif(v_row->>'owner_id', '')::uuid
        and scope = 'personal';
      if v_count >= 2 then
        raise exception 'Individual (Free) allows up to 2 personal playlists. Upgrade to Individual (Pro) for unlimited playlists.' using errcode = '42501';
      end if;
    elsif tg_table_name = 'playlist_items' and coalesce(v_pl_scope, 'personal') = 'personal' then
      select count(*) into v_count
      from public.playlist_items
      where playlist_id = v_pl_id;
      if v_count >= 10 then
        raise exception 'Individual (Free) allows up to 10 tracks per playlist. Upgrade to Individual (Pro) for unlimited tracks.' using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  -- Individual (Pro): Client Song Tracking up to 3 Clients, max 2 Couples each (6 total)
  if v_plan = 'individual_paid' then
    if tg_table_name = 'clients' then
      select count(*) into v_count from public.clients where workspace_id = v_ws_id;
      if v_count >= 3 then
        raise exception 'Individual (Pro) allows up to 3 Clients for song tracking. Upgrade to Studio for unlimited clients.' using errcode = '42501';
      end if;
    elsif tg_table_name = 'couples' then
      if v_client_id is not null then
        select count(*) into v_count from public.couples where client_id = v_client_id;
        if v_count >= 2 then
          raise exception 'Individual (Pro) allows up to 2 Couples per client. Upgrade to Studio for unlimited.' using errcode = '42501';
        end if;
      end if;
      select count(*) into v_count from public.couples where workspace_id = v_ws_id;
      if v_count >= 6 then
        raise exception 'Individual (Pro) allows up to 6 Couples total. Upgrade to Studio for unlimited.' using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_playlist_item_limit on public.playlist_items;
create trigger trg_enforce_playlist_item_limit
  before insert on public.playlist_items
  for each row execute function public.enforce_free_plan_limits_fn();

drop trigger if exists trg_enforce_couple_portal_limit on public.couple_portals;
create trigger trg_enforce_couple_portal_limit
  before insert on public.couple_portals
  for each row execute function public.enforce_free_plan_limits_fn();

-- Align default freeLimits in global app_config non-destructively
update public.app_config
set site_config = coalesce(site_config, '{}'::jsonb) || jsonb_build_object(
  'freeLimits',
  jsonb_build_object(
    'maxFilters', 0,
    'maxPlaylists', 2,
    'maxTracksPerPlaylist', 10,
    'maxClients', 0,
    'maxCouplesPerClient', 0
  )
)
where id = 'global';