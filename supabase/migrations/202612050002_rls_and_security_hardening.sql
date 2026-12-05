-- Migration 002: Server-enforced RLS policies, self-upgrade prevention, free-plan limits, and SECURITY DEFINER hardening

-- 1. Harden helper functions with explicit empty search_path and schema qualification
create or replace function public.my_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.profiles where id = auth.uid();
$$;

create or replace function public.my_workspace_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select workspace_id from public.profiles where id = auth.uid();
$$;

create or replace function public.is_wedhub_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists(
    select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin'
  ) or exists(
    select 1 from public.platform_admins pa
    join auth.users u on lower(u.email) = lower(pa.email)
    where u.id = auth.uid() and pa.role = 'wedhub_admin'
  );
$$;

create or replace function public.is_wedhub_curator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists(
    select 1 from public.profiles where id = auth.uid() and role in ('wedhub_admin', 'wedhub_team')
  );
$$;

-- 2. Block direct API modifications of role, plan, workspace_id, or needs_onboarding
create or replace function public.guard_profile_sensitive_columns_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('wedhub.trusted_rpc', true) = 'true' or auth.uid() is null then
    return new;
  end if;

  if new.role is distinct from old.role
     or new.plan is distinct from old.plan
     or new.workspace_id is distinct from old.workspace_id
     or new.needs_onboarding is distinct from old.needs_onboarding then
    raise exception 'Direct modification of role, plan, or workspace is not allowed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_profile_sensitive_columns on public.profiles;
create trigger trg_guard_profile_sensitive_columns
  before update on public.profiles
  for each row execute function public.guard_profile_sensitive_columns_fn();

create or replace function public.guard_workspace_sensitive_columns_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('wedhub.trusted_rpc', true) = 'true' or auth.uid() is null then
    return new;
  end if;

  if new.plan is distinct from old.plan
     or new.kind is distinct from old.kind
     or new.owner_id is distinct from old.owner_id
     or new.trial_ends_at is distinct from old.trial_ends_at then
    raise exception 'Direct modification of workspace plan is not allowed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_workspace_sensitive_columns on public.workspaces;
create trigger trg_guard_workspace_sensitive_columns
  before update on public.workspaces
  for each row execute function public.guard_workspace_sensitive_columns_fn();

-- 3. Server-side Free-Plan Limit Enforcement Triggers (blocks direct API bypasses)
create or replace function public.enforce_free_plan_limits_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_ws_id uuid := nullif(v_row->>'workspace_id', '')::uuid;
  v_plan text;
  v_limits jsonb;
  v_max_clients integer;
  v_max_couples integer;
  v_max_playlists integer;
  v_count integer;
begin
  select plan into v_plan from public.workspaces where id = v_ws_id;
  if v_plan is null or v_plan <> 'individual_free' then
    -- Also disallow shared playlists unless on studio plan
    if tg_table_name = 'playlists' and coalesce(v_row->>'scope', '') = 'shared' and coalesce(v_plan, '') not in ('studio_trial', 'studio_paid') then
      raise exception 'Shared playlists require a Studio plan.' using errcode = '42501';
    end if;
    return new;
  end if;

  select site_config->'freeLimits' into v_limits from public.app_config where id = 'global';
  v_max_clients := coalesce((v_limits->>'maxClients')::int, 2);
  v_max_couples := coalesce((v_limits->>'maxCouplesPerClient')::int, 2);
  v_max_playlists := coalesce((v_limits->>'maxPlaylists')::int, 3);

  if tg_table_name = 'clients' then
    select count(*) into v_count from public.clients where workspace_id = v_ws_id;
    if v_count >= v_max_clients then
      raise exception 'Free plan limit reached (% clients max).', v_max_clients using errcode = '42501';
    end if;
  elsif tg_table_name = 'couples' then
    select count(*) into v_count from public.couples where client_id = nullif(v_row->>'client_id', '')::uuid;
    if v_count >= v_max_couples then
      raise exception 'Free plan limit reached (% couples per client max).', v_max_couples using errcode = '42501';
    end if;
  elsif tg_table_name = 'playlists' then
    if coalesce(v_row->>'scope', '') = 'shared' then
      raise exception 'Shared playlists require a Studio plan.' using errcode = '42501';
    end if;
    select count(*) into v_count from public.playlists where owner_id = nullif(v_row->>'owner_id', '')::uuid and scope = 'personal';
    if v_count >= v_max_playlists then
      raise exception 'Free plan limit reached (% personal playlists max).', v_max_playlists using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_client_limit on public.clients;
create trigger trg_enforce_client_limit
  before insert on public.clients
  for each row execute function public.enforce_free_plan_limits_fn();

drop trigger if exists trg_enforce_couple_limit on public.couples;
create trigger trg_enforce_couple_limit
  before insert on public.couples
  for each row execute function public.enforce_free_plan_limits_fn();

drop trigger if exists trg_enforce_playlist_limit on public.playlists;
create trigger trg_enforce_playlist_limit
  before insert on public.playlists
  for each row execute function public.enforce_free_plan_limits_fn();

-- 4. Tighten RLS policies for playlists, platform_admins, coupons, invites, couple_portals
drop policy if exists "playlists_ws_all" on public.playlists;
create policy "playlists_ws_all" on public.playlists for all
  using ((scope = 'personal' and owner_id = auth.uid()) or (scope = 'shared' and workspace_id = public.my_workspace_id()))
  with check (owner_id = auth.uid() and (workspace_id is null or workspace_id = public.my_workspace_id()));

drop policy if exists "platform_admins_read" on public.platform_admins;
create policy "platform_admins_read" on public.platform_admins for select using (public.is_wedhub_curator());

drop policy if exists "platform_admins_write" on public.platform_admins;
create policy "platform_admins_write" on public.platform_admins for all
  using (public.is_wedhub_admin()) with check (public.is_wedhub_admin());

drop policy if exists "coupons_admin_only" on public.coupons;
create policy "coupons_admin_only" on public.coupons for all
  using (public.is_wedhub_admin()) with check (public.is_wedhub_admin());

drop policy if exists "invites_ws_read" on public.invites;
create policy "invites_ws_read" on public.invites for select
  using (studio_id = public.my_workspace_id() or public.is_wedhub_admin());

drop policy if exists "invites_owner_write" on public.invites;
create policy "invites_owner_write" on public.invites for all
  using (
    (studio_id = public.my_workspace_id() and public.my_role() = 'studio_admin')
    or public.is_wedhub_admin()
  )
  with check (
    (studio_id = public.my_workspace_id() and public.my_role() = 'studio_admin')
    or public.is_wedhub_admin()
  );

-- Owners manage clients/portals deletions; editors can read & propose/browse
drop policy if exists "clients_ws_read" on public.clients;
drop policy if exists "clients_ws_all" on public.clients;
create policy "clients_ws_read" on public.clients for select using (workspace_id = public.my_workspace_id());
create policy "clients_owner_write" on public.clients for all
  using (workspace_id = public.my_workspace_id() and (public.my_role() in ('studio_admin', 'individual_editor') or public.is_wedhub_admin()))
  with check (workspace_id = public.my_workspace_id() and (public.my_role() in ('studio_admin', 'individual_editor') or public.is_wedhub_admin()));

-- 5. Revoke anonymous/public access to Couple Portal SQL RPCs (must use couple-portal Edge Function)
revoke all on function public.get_couple_portal_header(text) from anon, public;
revoke all on function public.unlock_couple_portal(text, text) from anon, public;
revoke all on function public.couple_portal_mutate(text, text, text, jsonb) from anon, public;
revoke all on table public.coupons from anon;
revoke all on table public.invites from anon;
revoke all on table public.couple_portal_attempts from anon;
revoke all on table public.platform_admins from anon;
grant select, insert, update, delete on public.invites, public.coupons, public.platform_admins to authenticated;
