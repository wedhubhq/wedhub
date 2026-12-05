-- Migration 011: Account cleanup for wedhubhq@gmail.com, Curator Staff vs customer routing separation,
-- per-user & global beta testing caps for coupons, and self-serve account delete alias.

-- 1. Schema extensions for coupon labels and per-user / per-workspace redemption tracking
alter table public.coupons
  add column if not exists label text not null default '';

create table if not exists public.coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  coupon_id uuid not null references public.coupons(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  plan_unlocked text not null check (plan_unlocked in ('individual_paid', 'studio_paid')),
  redeemed_at timestamptz not null default now(),
  unique (coupon_id, user_id)
);

create unique index if not exists idx_coupon_redemptions_coupon_ws
  on public.coupon_redemptions (coupon_id, workspace_id)
  where workspace_id is not null;

create index if not exists idx_coupon_redemptions_coupon_id
  on public.coupon_redemptions (coupon_id);

create index if not exists idx_coupon_redemptions_user_id
  on public.coupon_redemptions (user_id);

create index if not exists idx_coupon_redemptions_plan
  on public.coupon_redemptions (plan_unlocked);

alter table public.coupon_redemptions enable row level security;

drop policy if exists "coupon_redemptions_admin_only" on public.coupon_redemptions;
create policy "coupon_redemptions_admin_only" on public.coupon_redemptions for all
  using (public.is_wedhub_admin())
  with check (public.is_wedhub_admin());

revoke all on table public.coupon_redemptions from anon;
grant select, insert, delete on public.coupon_redemptions to authenticated;

-- Ensure global site_config has default Beta Testing Caps without overwriting saved values
update public.app_config
set site_config = jsonb_set(
      jsonb_set(
        coalesce(site_config, '{}'::jsonb),
        '{maxBetaIndividualPro}',
        coalesce(site_config->'maxBetaIndividualPro', site_config->'max_beta_individual_pro', '25'::jsonb),
        true
      ),
      '{maxBetaStudioPro}',
      coalesce(site_config->'maxBetaStudioPro', site_config->'max_beta_studio_pro', '25'::jsonb),
      true
    ),
    updated_at = now()
where id = 'global';

-- 2. Clean up wedhubhq@gmail.com account: remove coupon billing, ensure full platform admin + no onboarding
do $$
declare
  v_admin_uid uuid;
  v_admin_ws uuid;
begin
  perform set_config('wedhub.trusted_rpc', 'true', true);

  insert into public.platform_admins (email, role)
  values ('wedhubhq@gmail.com', 'wedhub_admin')
  on conflict (email) do update set role = 'wedhub_admin';

  insert into public.curator_team (name, email, role, status)
  values ('Paritosh', 'wedhubhq@gmail.com', 'wedhub_admin', 'Active')
  on conflict (email) do update set role = 'wedhub_admin', status = 'Active';

  select id, workspace_id into v_admin_uid, v_admin_ws
  from public.profiles
  where lower(email) = 'wedhubhq@gmail.com'
  limit 1;

  if v_admin_uid is not null then
    update public.profiles
    set role = 'wedhub_admin',
        plan = 'studio_paid',
        needs_onboarding = false,
        updated_at = now()
    where id = v_admin_uid;

    if v_admin_ws is not null and v_admin_ws <> '11111111-1111-4111-8111-111111111101'::uuid then
      update public.workspaces
      set billing = '{"status":"Platform Admin"}'::jsonb,
          plan = 'studio_paid'
      where id = v_admin_ws;
    end if;

    delete from public.coupon_redemptions where user_id = v_admin_uid;
  end if;

  -- Also clear coupon VEDHASFNDS002 from any workspace & disable the legacy test code
  update public.workspaces
  set billing = '{"status":"Platform Admin"}'::jsonb
  where owner_id = v_admin_uid
    and id <> '11111111-1111-4111-8111-111111111101'::uuid;

  update public.coupons
  set active = false
  where upper(code) = 'VEDHASFNDS002';

  -- Ensure all Curator Staff profiles never get forced into customer studio onboarding
  update public.profiles
  set needs_onboarding = false,
      updated_at = now()
  where role in ('wedhub_admin', 'wedhub_team') and needs_onboarding = true;
end $$;

-- 3. Staff vs Customer routing check (boolean only, never leaks staff list)
create or replace function public.check_staff_login_route(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_is_staff boolean := false;
begin
  if v_email = '' then
    return jsonb_build_object('is_staff', false);
  end if;

  select (
    exists(select 1 from public.platform_admins where lower(email) = v_email)
    or exists(select 1 from public.curator_team where lower(email) = v_email)
    or exists(
      select 1 from public.invites
      where lower(invited_email) = v_email
        and role in ('wedhub_admin', 'wedhub_team')
        and accepted_at is null
        and expires_at > now()
    )
    or exists(
      select 1 from public.profiles
      where lower(email) = v_email
        and role in ('wedhub_admin', 'wedhub_team')
    )
  ) into v_is_staff;

  return jsonb_build_object('is_staff', coalesce(v_is_staff, false));
end;
$$;

revoke all on function public.check_staff_login_route(text) from public;
grant execute on function public.check_staff_login_route(text) to anon, authenticated;

-- 4. Update provision_user_profile so platform_admins & invited curator staff skip onboarding
create or replace function public.provision_user_profile(p_user_id uuid, p_email text, p_meta jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_existing_id uuid;
  v_admin_role text;
  v_curator_role text;
  v_curator_name text;
  v_inv record;
  v_studio_role text;
  v_studio_ws uuid;
  v_studio_name text;
  v_ws_id uuid;
  v_ws_name text;
  v_role text := 'individual_editor';
  v_plan text := 'individual_free';
  v_name text;
  v_agency text := '';
  v_is_staff boolean := false;
begin
  select id into v_existing_id from public.profiles where id = p_user_id;
  if v_existing_id is not null then
    return v_existing_id;
  end if;

  v_email := lower(trim(coalesce(p_email, '')));
  v_name := coalesce(nullif(p_meta->>'name', ''), split_part(v_email, '@', 1), 'User');

  select role into v_admin_role
  from public.platform_admins where lower(email) = v_email limit 1;

  select role, name into v_curator_role, v_curator_name
  from public.curator_team where lower(email) = v_email limit 1;

  if v_admin_role is null and v_curator_role is null then
    select * into v_inv
    from public.invites
    where lower(invited_email) = v_email
      and accepted_at is null
      and expires_at > now()
    order by created_at desc
    limit 1;
  end if;

  if v_admin_role is null and v_curator_role is null and v_inv.id is null then
    select role, workspace_id, name into v_studio_role, v_studio_ws, v_studio_name
    from public.studio_members where lower(email) = v_email limit 1;
  end if;

  if v_admin_role is not null or v_curator_role is not null then
    v_is_staff := true;
    v_role := coalesce(v_admin_role, v_curator_role, 'wedhub_team');
    v_plan := 'studio_paid';
    v_agency := 'WedHub Team';
    v_name := coalesce(nullif(v_curator_name, ''), v_name);
    insert into public.workspaces (name, kind, plan, owner_id, billing)
    values ('WedHub Editorial', 'studio', 'studio_paid', p_user_id,
      jsonb_build_object('status', case when v_role = 'wedhub_admin' then 'Platform Admin' else 'WedHub Team' end))
    returning id into v_ws_id;
  elsif v_inv.id is not null and v_inv.role in ('wedhub_admin', 'wedhub_team') then
    v_is_staff := true;
    v_role := v_inv.role;
    v_plan := 'studio_paid';
    v_agency := 'WedHub Team';
    v_name := coalesce(nullif(v_inv.invited_name, ''), v_name);
    insert into public.workspaces (name, kind, plan, owner_id, billing)
    values ('WedHub Editorial', 'studio', 'studio_paid', p_user_id,
      jsonb_build_object('status', case when v_role = 'wedhub_admin' then 'Platform Admin' else 'WedHub Team' end))
    returning id into v_ws_id;
  elsif v_inv.id is not null then
    v_role := case when v_inv.role = 'studio_admin' then 'studio_admin' else 'studio_editor' end;
    v_ws_id := v_inv.studio_id;
    select plan, name into v_plan, v_ws_name from public.workspaces where id = v_ws_id;
    v_plan := coalesce(v_plan, 'studio_trial');
    v_agency := coalesce(v_ws_name, 'Wedding Studio');
    v_name := coalesce(nullif(v_inv.invited_name, ''), v_name);
  elsif v_studio_role is not null then
    v_role := v_studio_role;
    v_ws_id := v_studio_ws;
    select plan, name into v_plan, v_ws_name from public.workspaces where id = v_ws_id;
    v_plan := coalesce(v_plan, 'studio_trial');
    v_agency := coalesce(v_ws_name, 'Wedding Studio');
    v_name := coalesce(nullif(v_studio_name, ''), v_name);
  else
    v_agency := v_name || ' Workspace';
    insert into public.workspaces (name, kind, plan, owner_id)
    values (v_agency, 'individual', 'individual_free', p_user_id)
    returning id into v_ws_id;
  end if;

  insert into public.profiles (id, email, name, agency, role, plan, workspace_id, needs_onboarding)
  values (p_user_id, v_email, v_name, v_agency, v_role, v_plan, v_ws_id, (not v_is_staff))
  on conflict (id) do nothing;

  return p_user_id;
end;
$$;

revoke all on function public.provision_user_profile(uuid, text, jsonb) from anon, authenticated, public;

-- 5. Update accept_invite so Curator Staff invites never require studio onboarding
create or replace function public.accept_invite(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_inv record;
  v_ws_plan text;
  v_ws_name text;
  v_cur_needs_ob boolean := true;
  v_target_role text;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Please sign in first.');
  end if;

  select email into v_email from auth.users where id = v_uid;
  select needs_onboarding into v_cur_needs_ob from public.profiles where id = v_uid;
  select * into v_inv from public.invites where token = trim(coalesce(p_token, '')) limit 1;

  if v_inv.id is null then
    return jsonb_build_object('error', 'Invite link not found.');
  end if;
  if v_inv.accepted_at is not null and v_inv.accepted_by <> v_uid then
    return jsonb_build_object('error', 'This invite link has already been claimed.');
  end if;
  if v_inv.expires_at < now() then
    return jsonb_build_object('error', 'This invite link has expired.');
  end if;
  if coalesce(v_inv.invited_email, '') <> '' and lower(v_inv.invited_email) <> lower(coalesce(v_email, '')) then
    return jsonb_build_object('error', 'This invite was issued for a different email address.');
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  if v_inv.role in ('wedhub_admin', 'wedhub_team') then
    insert into public.curator_team (name, email, role, status)
    values (coalesce(nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)), lower(v_email), v_inv.role, 'Active')
    on conflict (email) do update set role = excluded.role, status = 'Active';

    insert into public.platform_admins (email, role)
    values (lower(v_email), v_inv.role)
    on conflict (email) do update set role = excluded.role;

    update public.profiles
    set name = coalesce(nullif(name, ''), nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        role = v_inv.role,
        plan = 'studio_paid',
        agency = 'WedHub Team',
        needs_onboarding = false,
        updated_at = now()
    where id = v_uid;
  else
    v_target_role := case when v_inv.role = 'studio_admin' then 'studio_admin' else 'studio_editor' end;
    select plan, name into v_ws_plan, v_ws_name from public.workspaces where id = v_inv.studio_id;

    update public.profiles
    set name = coalesce(nullif(name, ''), nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        role = v_target_role,
        workspace_id = v_inv.studio_id,
        agency = coalesce(v_ws_name, agency),
        plan = coalesce(v_ws_plan, 'studio_trial'),
        needs_onboarding = coalesce(v_cur_needs_ob, true),
        updated_at = now()
    where id = v_uid;

    update public.studio_members
    set status = 'Active', role = v_target_role
    where workspace_id = v_inv.studio_id and lower(email) = lower(v_email);

    if not found then
      insert into public.studio_members (workspace_id, name, email, role, status)
      values (
        v_inv.studio_id,
        coalesce(nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        lower(v_email),
        v_target_role,
        'Active'
      );
    end if;
  end if;

  update public.invites
  set accepted_at = now(), accepted_by = v_uid
  where id = v_inv.id;

  return jsonb_build_object('ok', true, 'role', v_inv.role);
end;
$$;

revoke all on function public.accept_invite(text) from anon, public;
grant execute on function public.accept_invite(text) to authenticated;

-- 6. Block Curator Staff from customer studio onboarding
create or replace function public.complete_user_onboarding(
  p_name text,
  p_phone text default '',
  p_agency text default '',
  p_workspace_type text default 'individual',
  p_studio_role text default 'studio_admin',
  p_avatar jsonb default '{"type":"character","value":"char-director"}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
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
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select lower(email) into v_email from auth.users where id = v_uid;
  select workspace_id, role, plan into v_ws_id, v_cur_role, v_cur_plan
  from public.profiles where id = v_uid;

  select (
    v_cur_role in ('wedhub_admin', 'wedhub_team')
    or exists(select 1 from public.platform_admins where lower(email) = coalesce(v_email, ''))
    or exists(select 1 from public.curator_team where lower(email) = coalesce(v_email, ''))
  ) into v_is_staff;

  if v_is_staff then
    return jsonb_build_object('error', 'This email is registered as Wedhub Curator Staff. Please use the Staff Login portal.');
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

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
      needs_onboarding = false,
      updated_at = now()
  where id = v_uid;

  if v_ws_id is not null then
    update public.workspaces
    set name = v_agency,
        kind = v_kind,
        plan = v_plan,
        billing = v_billing,
        trial_ends_at = case when v_plan = 'studio_trial' then now() + interval '14 days' else null end
    where id = v_ws_id;
  end if;

  return jsonb_build_object('ok', true, 'role', v_role, 'plan', v_plan, 'invited', false);
end;
$$;

revoke all on function public.complete_user_onboarding(text, text, text, text, text, jsonb) from anon, public;
grant execute on function public.complete_user_onboarding(text, text, text, text, text, jsonb) to authenticated;

-- 7. Self-serve Account Deletion: cleanup coupon_redemptions + delete_own_account alias
create or replace function public.delete_my_account(p_confirm text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_ws_id uuid;
  v_role text;
  v_other_admins integer := 0;
  v_other_members integer := 0;
  v_owned_ws record;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Authentication required.');
  end if;
  if trim(coalesce(p_confirm, '')) <> 'DELETE' then
    return jsonb_build_object('error', 'Type DELETE to confirm account deletion.');
  end if;

  select workspace_id, role into v_ws_id, v_role
  from public.profiles where id = v_uid;

  select lower(email) into v_email from auth.users where id = v_uid;
  v_email := coalesce(v_email, '');

  if v_role = 'wedhub_admin' then
    select count(*) into v_other_admins
    from public.platform_admins
    where role = 'wedhub_admin' and lower(email) <> v_email;
    if v_other_admins = 0 then
      return jsonb_build_object('error', 'Cannot delete the last WedHub Admin account.');
    end if;
  end if;

  for v_owned_ws in
    select id from public.workspaces
    where owner_id = v_uid and id <> '11111111-1111-4111-8111-111111111101'::uuid
  loop
    select count(*) into v_other_members
    from public.profiles
    where workspace_id = v_owned_ws.id and id <> v_uid;

    if v_other_members > 0 then
      return jsonb_build_object('error', 'Remove all studio team members first before deleting the studio owner account.');
    end if;
  end loop;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  delete from public.coupon_redemptions where user_id = v_uid;
  delete from public.liked_tracks where user_id = v_uid;
  delete from public.playlists where owner_id = v_uid and scope = 'personal';
  if v_email <> '' then
    delete from public.studio_members where lower(email) = v_email;
    delete from public.curator_team where lower(email) = v_email;
    delete from public.platform_admins where lower(email) = v_email;
    delete from public.invites where lower(invited_email) = v_email;
  end if;
  delete from public.invites where created_by = v_uid or accepted_by = v_uid;

  delete from public.workspaces
  where owner_id = v_uid and id <> '11111111-1111-4111-8111-111111111101'::uuid;

  delete from public.profiles where id = v_uid;
  delete from auth.users where id = v_uid;

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.delete_own_account(p_confirm text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  return public.delete_my_account(p_confirm);
end;
$$;

revoke all on function public.delete_my_account(text) from anon, public;
grant execute on function public.delete_my_account(text) to authenticated;

revoke all on function public.delete_own_account(text) from anon, public;
grant execute on function public.delete_own_account(text) to authenticated;

-- 8. Hardened Beta Cap & Per-User/Per-Workspace Coupon Redemption RPC
create or replace function public.redeem_coupon_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws_id uuid;
  v_role text;
  v_coupon record;
  v_cfg jsonb;
  v_cap integer := 25;
  v_claimed integer := 0;
  v_next_role text;
  v_clean_code text := upper(trim(coalesce(p_code, '')));
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Please sign in first.');
  end if;

  if v_clean_code = '' then
    return jsonb_build_object('error', 'Enter a beta invite code.');
  end if;

  select workspace_id, role into v_ws_id, v_role
  from public.profiles
  where id = v_uid;

  if v_role in ('wedhub_admin', 'wedhub_team') then
    return jsonb_build_object('error', 'Curator Staff accounts already include full platform access.');
  end if;

  select * into v_coupon
  from public.coupons
  where upper(code) = v_clean_code
  for update;

  if v_coupon.id is null then
    return jsonb_build_object('error', 'Invalid beta invite code.');
  end if;

  if not v_coupon.active then
    return jsonb_build_object('error', 'This beta invite code is currently inactive.');
  end if;

  if v_coupon.expires_at is not null and v_coupon.expires_at <= now() then
    return jsonb_build_object('error', 'This beta invite code has expired.');
  end if;

  if v_coupon.used_count >= v_coupon.max_uses then
    return jsonb_build_object('error', 'This coupon code has reached its redemption limit.');
  end if;

  if exists (
    select 1 from public.coupon_redemptions
    where coupon_id = v_coupon.id
      and (user_id = v_uid or (v_ws_id is not null and workspace_id = v_ws_id))
  ) then
    return jsonb_build_object('error', 'You have already redeemed this coupon code.');
  end if;

  -- Enforce global Beta Testing Caps from app_config.site_config
  select site_config into v_cfg from public.app_config where id = 'global';
  if v_coupon.plan_unlocked = 'studio_paid' then
    v_cap := coalesce(
      nullif(v_cfg->>'maxBetaStudioPro', '')::integer,
      nullif(v_cfg->>'max_beta_studio_pro', '')::integer,
      25
    );
  else
    v_cap := coalesce(
      nullif(v_cfg->>'maxBetaIndividualPro', '')::integer,
      nullif(v_cfg->>'max_beta_individual_pro', '')::integer,
      25
    );
  end if;

  select count(*) into v_claimed
  from public.coupon_redemptions
  where plan_unlocked = v_coupon.plan_unlocked;

  if v_cap <= 0 or v_claimed >= v_cap then
    return jsonb_build_object('error', 'All beta spots for this plan tier have been claimed.');
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  v_next_role := case
    when v_coupon.plan_unlocked like 'studio%' and v_role = 'individual_editor' then 'studio_admin'
    else v_role
  end;

  insert into public.coupon_redemptions (coupon_id, user_id, workspace_id, plan_unlocked)
  values (v_coupon.id, v_uid, v_ws_id, v_coupon.plan_unlocked);

  update public.coupons
  set used_count = used_count + 1
  where id = v_coupon.id;

  update public.profiles
  set plan = v_coupon.plan_unlocked,
      role = v_next_role,
      updated_at = now()
  where id = v_uid;

  if v_ws_id is not null then
    update public.workspaces
    set plan = v_coupon.plan_unlocked,
        kind = case when v_coupon.plan_unlocked like 'studio%' then 'studio' else 'individual' end,
        billing = jsonb_build_object('status', 'Beta Pro (' || v_coupon.code || ')'),
        trial_ends_at = null
    where id = v_ws_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'plan', v_coupon.plan_unlocked,
    'role', v_next_role
  );
end;
$$;

revoke all on function public.redeem_coupon_code(text) from anon, public;
grant execute on function public.redeem_coupon_code(text) to authenticated;

-- 9. Admin-only Beta Caps & Coupon Management RPCs (Site Settings)
create or replace function public.get_beta_coupon_stats()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ind_claimed integer := 0;
  v_stu_claimed integer := 0;
  v_coupons jsonb := '[]'::jsonb;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;

  select count(*) into v_ind_claimed
  from public.coupon_redemptions where plan_unlocked = 'individual_paid';

  select count(*) into v_stu_claimed
  from public.coupon_redemptions where plan_unlocked = 'studio_paid';

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', c.id,
      'code', c.code,
      'plan_unlocked', c.plan_unlocked,
      'active', c.active,
      'max_uses', c.max_uses,
      'used_count', c.used_count,
      'label', c.label,
      'expires_at', c.expires_at,
      'created_at', c.created_at
    ) order by c.created_at desc
  ), '[]'::jsonb) into v_coupons
  from public.coupons c;

  return jsonb_build_object(
    'individualClaimed', v_ind_claimed,
    'studioClaimed', v_stu_claimed,
    'coupons', v_coupons
  );
end;
$$;

create or replace function public.upsert_beta_coupon(
  p_code text,
  p_plan_unlocked text,
  p_max_uses integer default 25,
  p_label text default '',
  p_active boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := upper(regexp_replace(trim(coalesce(p_code, '')), '\s+', '', 'g'));
  v_row public.coupons;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;
  if v_code = '' or length(v_code) < 3 then
    return jsonb_build_object('error', 'Code must be at least 3 characters.');
  end if;
  if p_plan_unlocked not in ('individual_paid', 'studio_paid') then
    return jsonb_build_object('error', 'Invalid plan target.');
  end if;
  if coalesce(p_max_uses, 0) < 1 then
    return jsonb_build_object('error', 'Max uses must be at least 1.');
  end if;

  insert into public.coupons (code, plan_unlocked, max_uses, label, active)
  values (v_code, p_plan_unlocked, p_max_uses, trim(coalesce(p_label, '')), coalesce(p_active, true))
  on conflict (code) do update
    set plan_unlocked = excluded.plan_unlocked,
        max_uses = excluded.max_uses,
        label = excluded.label,
        active = excluded.active
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id, 'code', v_row.code);
end;
$$;

create or replace function public.toggle_beta_coupon(p_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;
  update public.coupons set active = coalesce(p_active, false) where id = p_id;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.delete_beta_coupon(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;
  delete from public.coupons where id = p_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.get_beta_coupon_stats() from anon, public;
grant execute on function public.get_beta_coupon_stats() to authenticated;

revoke all on function public.upsert_beta_coupon(text, text, integer, text, boolean) from anon, public;
grant execute on function public.upsert_beta_coupon(text, text, integer, text, boolean) to authenticated;

revoke all on function public.toggle_beta_coupon(uuid, boolean) from anon, public;
grant execute on function public.toggle_beta_coupon(uuid, boolean) to authenticated;

revoke all on function public.delete_beta_coupon(uuid) from anon, public;
grant execute on function public.delete_beta_coupon(uuid) to authenticated;
