-- Migration 003: Hardened server RPCs (onboarding, invites, track history, coupons) + non-destructive Demo Studio seed

-- 1. Server-verified onboarding completion (cannot choose wedhub_admin or studio_paid)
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
  v_ws_id uuid;
  v_role text;
  v_plan text;
  v_kind text;
  v_agency text;
  v_billing jsonb;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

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

  select workspace_id into v_ws_id from public.profiles where id = v_uid;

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

  return jsonb_build_object('ok', true, 'role', v_role, 'plan', v_plan);
end;
$$;

-- 2. Accept random-token invite cleanly without exposing emails in URLs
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
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Please sign in first.');
  end if;

  select email into v_email from auth.users where id = v_uid;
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
    set role = v_inv.role, plan = 'studio_paid', needs_onboarding = false, updated_at = now()
    where id = v_uid;
  else
    select plan, name into v_ws_plan, v_ws_name from public.workspaces where id = v_inv.studio_id;
    update public.profiles
    set role = case when v_inv.role = 'studio_admin' then 'studio_admin' else 'studio_editor' end,
        workspace_id = v_inv.studio_id,
        agency = coalesce(v_ws_name, agency),
        plan = coalesce(v_ws_plan, 'studio_trial'),
        needs_onboarding = false,
        updated_at = now()
    where id = v_uid;

    insert into public.studio_members (workspace_id, name, email, role, status)
    values (
      v_inv.studio_id,
      coalesce(nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
      lower(v_email),
      case when v_inv.role = 'studio_admin' then 'studio_admin' else 'studio_editor' end,
      'Active'
    )
    on conflict do nothing;

    update public.studio_members set status = 'Active'
    where workspace_id = v_inv.studio_id and lower(email) = lower(v_email);
  end if;

  update public.invites
  set accepted_at = now(), accepted_by = v_uid
  where id = v_inv.id;

  return jsonb_build_object('ok', true, 'role', v_inv.role);
end;
$$;

-- 3. Server-side Track Repeat History (thresholds read from site_settings / app_config)
create or replace function public.get_track_history(p_track_id uuid, p_client_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws_id uuid;
  v_red_days integer := 30;
  v_amber_days integer := 90;
  v_cfg jsonb;
  v_rows jsonb;
  v_last_used date;
  v_days_ago integer;
  v_status text := 'green';
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select workspace_id into v_ws_id from public.profiles where id = v_uid;
  if v_ws_id is null then
    return jsonb_build_object('status', 'green', 'days_ago', null, 'usages', '[]'::jsonb);
  end if;

  select site_config into v_cfg from public.app_config where id = 'global';
  v_red_days := coalesce((v_cfg->>'repeatRedDays')::int, 30);
  v_amber_days := coalesce((v_cfg->>'repeatAmberDays')::int, 90);

  select
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id', u.id,
        'trackId', u.track_id,
        'clientId', u.client_id,
        'coupleId', u.couple_id,
        'coupleNames', coalesce(cp.names, ''),
        'event', u.event,
        'filmNote', u.film_note,
        'usedBy', u.logged_by,
        'usedAt', u.used_at
      )
      order by u.used_at desc, u.created_at desc
    ), '[]'::jsonb),
    max(u.used_at)
  into v_rows, v_last_used
  from public.usage_history u
  left join public.couples cp on cp.id = u.couple_id
  where u.workspace_id = v_ws_id
    and u.client_id = p_client_id
    and u.track_id = p_track_id;

  if v_last_used is not null then
    v_days_ago := greatest(0, (current_date - v_last_used));
    if v_days_ago < v_red_days then
      v_status := 'red';
    elsif v_days_ago < v_amber_days then
      v_status := 'amber';
    else
      v_status := 'green';
    end if;
  end if;

  return jsonb_build_object(
    'status', v_status,
    'days_ago', v_days_ago,
    'red_days', v_red_days,
    'amber_days', v_amber_days,
    'usages', v_rows
  );
end;
$$;

-- 4. Server-side Coupon Redemption RPC (for when coupons are added later; 0 active right now)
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
  v_next_role text;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Not authenticated.');
  end if;

  select * into v_coupon from public.coupons
  where upper(code) = upper(trim(coalesce(p_code, '')))
    and active = true
    and (expires_at is null or expires_at > now())
    and used_count < max_uses
  limit 1;

  if v_coupon.id is null then
    return jsonb_build_object('error', 'Invalid or inactive coupon code.');
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);
  select workspace_id, role into v_ws_id, v_role from public.profiles where id = v_uid;

  v_next_role := case
    when v_coupon.plan_unlocked like 'studio%' and v_role = 'individual_editor' then 'studio_admin'
    else v_role
  end;

  update public.profiles
  set plan = v_coupon.plan_unlocked,
      role = v_next_role,
      updated_at = now()
  where id = v_uid;

  if v_ws_id is not null then
    update public.workspaces
    set plan = v_coupon.plan_unlocked,
        kind = case when v_coupon.plan_unlocked like 'studio%' then 'studio' else 'individual' end,
        billing = jsonb_build_object('status', 'Coupon (' || v_coupon.code || ') Active')
    where id = v_ws_id;
  end if;

  update public.coupons set used_count = used_count + 1 where id = v_coupon.id;

  return jsonb_build_object('ok', true, 'plan', v_coupon.plan_unlocked, 'role', v_next_role);
end;
$$;

-- Explicit EXECUTE grants: authenticated only, never anon/public
revoke all on function public.complete_user_onboarding(text, text, text, text, text, jsonb) from anon, public;
grant execute on function public.complete_user_onboarding(text, text, text, text, text, jsonb) to authenticated;

revoke all on function public.accept_invite(text) from anon, public;
grant execute on function public.accept_invite(text) to authenticated;

revoke all on function public.get_track_history(uuid, uuid) from anon, public;
grant execute on function public.get_track_history(uuid, uuid) to authenticated;

revoke all on function public.redeem_coupon_code(text) from anon, public;
grant execute on function public.redeem_coupon_code(text) to authenticated;

revoke all on function public.apply_invite_for_email(text) from anon, public;
revoke all on function public.handle_invite_inserted() from anon, public;
revoke all on function public.provision_user_profile(uuid, text, jsonb) from anon, public;
revoke all on function public.hash_couple_portal_pin_fn() from anon, public;
revoke all on function public.guard_profile_sensitive_columns_fn() from anon, public;
revoke all on function public.guard_workspace_sensitive_columns_fn() from anon, public;
revoke all on function public.enforce_free_plan_limits_fn() from anon, public;

-- 5. Non-destructive Demo Studio (2 clients, 3 couples) without touching existing tracks or Upbeat playlist
do $$
declare
  v_demo_ws uuid := '11111111-1111-4111-8111-111111111101';
  v_owner uuid;
  v_c1 uuid := '11111111-1111-4111-8111-111111111201';
  v_c2 uuid := '11111111-1111-4111-8111-111111111202';
  v_cp1 uuid := '11111111-1111-4111-8111-111111111301';
  v_cp2 uuid := '11111111-1111-4111-8111-111111111302';
  v_cp3 uuid := '11111111-1111-4111-8111-111111111303';
begin
  select id into v_owner from auth.users order by created_at asc limit 1;
  if v_owner is null then
    return;
  end if;

  insert into public.workspaces (id, name, kind, plan, owner_id, billing)
  values (v_demo_ws, 'Demo Studio (Test)', 'studio', 'studio_trial', v_owner, '{"status":"Demo Workspace"}'::jsonb)
  on conflict (id) do nothing;

  insert into public.clients (id, workspace_id, owner_id, name, contact_email)
  values
    (v_c1, v_demo_ws, v_owner, 'Rohan & Meera Studio', 'rohan@demo-photo.in'),
    (v_c2, v_demo_ws, v_owner, 'Karan Kapoor Films', 'karan@demo-films.in')
  on conflict (id) do nothing;

  insert into public.couples (id, client_id, workspace_id, names, wedding_date)
  values
    (v_cp1, v_c1, v_demo_ws, 'Aarav & Kiara', 'Dec 2026'),
    (v_cp2, v_c1, v_demo_ws, 'Vikram & Ananya', 'Jan 2027'),
    (v_cp3, v_c2, v_demo_ws, 'Kabir & Rhea', 'Feb 2027')
  on conflict (id) do nothing;
end;
$$;
