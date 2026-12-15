-- Additive coupon duration & post-redemption expiration support

alter table public.coupons
  add column if not exists duration_days integer;

alter table public.coupons
  drop constraint if exists coupons_duration_days_positive;

alter table public.coupons
  add constraint coupons_duration_days_positive check (duration_days is null or duration_days > 0);

alter table public.coupon_redemptions
  add column if not exists expires_at timestamptz;

alter table public.profiles
  add column if not exists plan_expires_at timestamptz;

alter table public.workspaces
  add column if not exists plan_expires_at timestamptz;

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
     or new.plan_expires_at is distinct from old.plan_expires_at
     or new.workspace_id is distinct from old.workspace_id
     or new.needs_onboarding is distinct from old.needs_onboarding then
    raise exception 'Direct modification of role, plan, or workspace is not allowed.' using errcode = '42501';
  end if;

  if old.role = 'studio_editor' and new.agency is distinct from old.agency then
    raise exception 'Only the Studio Owner can update the studio name.' using errcode = '42501';
  end if;

  return new;
end;
$$;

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
     or new.plan_expires_at is distinct from old.plan_expires_at
     or new.kind is distinct from old.kind
     or new.owner_id is distinct from old.owner_id
     or new.trial_ends_at is distinct from old.trial_ends_at
     or new.billing is distinct from old.billing then
    raise exception 'Direct modification of workspace plan or billing is not allowed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace function public.sync_my_plan_entitlement()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_prof record;
  v_ws record;
  v_downgraded boolean := false;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'Not authenticated.');
  end if;

  select id, role, plan, plan_expires_at, workspace_id
  into v_prof
  from public.profiles
  where id = v_uid;

  if v_prof.id is null or v_prof.role in ('wedhub_admin', 'wedhub_team') then
    return jsonb_build_object('ok', true, 'downgraded', false);
  end if;

  if v_prof.workspace_id is not null then
    select id, owner_id, plan, plan_expires_at
    into v_ws
    from public.workspaces
    where id = v_prof.workspace_id;
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  if v_ws.id is not null
     and v_ws.plan in ('individual_paid', 'studio_paid', 'studio_trial')
     and v_ws.plan_expires_at is not null
     and v_ws.plan_expires_at <= now() then
    if v_ws.owner_id = v_uid then
      update public.workspaces
      set plan = 'individual_free',
          plan_expires_at = null,
          billing = jsonb_build_object('status', 'Free Plan (Coupon Expired)')
      where id = v_ws.id;
    end if;

    update public.profiles
    set plan = 'individual_free',
        plan_expires_at = null,
        updated_at = now()
    where id = v_uid;

    v_downgraded := true;
  elsif v_prof.plan in ('individual_paid', 'studio_paid', 'studio_trial')
        and v_prof.plan_expires_at is not null
        and v_prof.plan_expires_at <= now() then
    update public.profiles
    set plan = 'individual_free',
        plan_expires_at = null,
        updated_at = now()
    where id = v_uid;

    if v_ws.id is not null and v_ws.owner_id = v_uid then
      update public.workspaces
      set plan = 'individual_free',
          plan_expires_at = null,
          billing = jsonb_build_object('status', 'Free Plan (Coupon Expired)')
      where id = v_ws.id;
    end if;

    v_downgraded := true;
  end if;

  return jsonb_build_object('ok', true, 'downgraded', v_downgraded);
end;
$$;

revoke all on function public.sync_my_plan_entitlement() from anon, public;
grant execute on function public.sync_my_plan_entitlement() to authenticated;

drop function if exists public.upsert_beta_coupon(text, text, integer, text, boolean);

create or replace function public.upsert_beta_coupon(
  p_code text,
  p_plan_unlocked text,
  p_max_uses integer default 25,
  p_label text default ''::text,
  p_active boolean default true,
  p_duration_days integer default 30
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
    return jsonb_build_object('error', 'Max redemptions must be at least 1.');
  end if;
  if p_duration_days is not null and p_duration_days < 1 then
    return jsonb_build_object('error', 'Access duration must be at least 1 day or Lifetime.');
  end if;

  insert into public.coupons (code, plan_unlocked, max_uses, label, active, duration_days)
  values (v_code, p_plan_unlocked, p_max_uses, trim(coalesce(p_label, '')), coalesce(p_active, true), p_duration_days)
  on conflict (code) do update
    set plan_unlocked = excluded.plan_unlocked,
        max_uses = excluded.max_uses,
        label = excluded.label,
        active = excluded.active,
        duration_days = excluded.duration_days
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'code', v_row.code,
    'duration_days', v_row.duration_days
  );
end;
$$;

revoke all on function public.upsert_beta_coupon(text, text, integer, text, boolean, integer) from anon, public;
grant execute on function public.upsert_beta_coupon(text, text, integer, text, boolean, integer) to authenticated;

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
      'duration_days', c.duration_days,
      'expires_at', c.expires_at,
      'created_at', c.created_at,
      'redemptions', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', r.id,
          'user_id', r.user_id,
          'user_email', coalesce(nullif(r.user_email, ''), p.email, ''),
          'redeemed_at', r.redeemed_at,
          'expires_at', r.expires_at
        ) order by r.redeemed_at desc)
        from public.coupon_redemptions r
        left join public.profiles p on p.id = r.user_id
        where r.coupon_id = c.id
      ), '[]'::jsonb)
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

revoke all on function public.get_beta_coupon_stats() from anon, public;
grant execute on function public.get_beta_coupon_stats() to authenticated;

create or replace function public.redeem_coupon_code(
  p_code text,
  p_studio_name text default ''::text,
  p_wedding_focus text default ''::text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := '';
  v_confirmed timestamptz;
  v_ws_id uuid;
  v_role text;
  v_cur_plan text;
  v_coupon record;
  v_cfg jsonb;
  v_cap integer := 25;
  v_claimed integer := 0;
  v_next_role text;
  v_expires_at timestamptz := null;
  v_attempt record;
  v_clean_code text := upper(trim(coalesce(p_code, '')));
  v_studio_name text := trim(coalesce(p_studio_name, ''));
  v_focus text := case
    when p_wedding_focus in ('western', 'south_asian', 'both') then p_wedding_focus
    else 'both'
  end;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Please sign in first.');
  end if;

  select email, email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  if v_confirmed is null then
    return jsonb_build_object('error', 'Verify your email before redeeming a coupon code.');
  end if;

  -- Sync any previously expired coupon plan back to free before checking active plan
  perform public.sync_my_plan_entitlement();

  select * into v_attempt from public.coupon_redemption_attempts where user_id = v_uid for update;
  if v_attempt.locked_until is not null and v_attempt.locked_until > now() then
    return jsonb_build_object('error', 'Too many coupon attempts. Please wait a few minutes and try again.');
  end if;
  if v_attempt.user_id is null or v_attempt.window_started_at < now() - interval '15 minutes' then
    insert into public.coupon_redemption_attempts (user_id, attempt_count, window_started_at, locked_until)
    values (v_uid, 1, now(), null)
    on conflict (user_id) do update set attempt_count = 1, window_started_at = now(), locked_until = null;
  else
    update public.coupon_redemption_attempts
    set attempt_count = v_attempt.attempt_count + 1,
        locked_until = case when v_attempt.attempt_count + 1 >= 10 then now() + interval '15 minutes' else null end
    where user_id = v_uid;
  end if;

  if v_clean_code = '' then
    return jsonb_build_object('error', 'Enter a coupon code.');
  end if;

  select workspace_id, role, plan into v_ws_id, v_role, v_cur_plan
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
    return jsonb_build_object('error', 'Invalid coupon code.');
  end if;
  if not v_coupon.active then
    return jsonb_build_object('error', 'This coupon code is currently inactive.');
  end if;
  if v_coupon.expires_at is not null and v_coupon.expires_at <= now() then
    return jsonb_build_object('error', 'This coupon code has expired.');
  end if;
  if v_coupon.used_count >= v_coupon.max_uses then
    return jsonb_build_object('error', 'This coupon code has reached its maximum redemption limit.');
  end if;

  if v_cur_plan in ('studio_paid') then
    return jsonb_build_object('error', 'You already have an active Studio Pro plan.');
  end if;
  if v_cur_plan = 'studio_trial' and v_coupon.plan_unlocked <> 'studio_paid' then
    return jsonb_build_object('error', 'Studio Trial accounts cannot redeem an Individual Pro coupon.');
  end if;
  if v_cur_plan = 'individual_paid' and v_coupon.plan_unlocked <> 'studio_paid' then
    return jsonb_build_object('error', 'You already have an active Individual Pro plan. You can only redeem a Studio Pro upgrade coupon.');
  end if;

  if exists (
    select 1 from public.coupon_redemptions
    where coupon_id = v_coupon.id
      and (user_id = v_uid or (v_ws_id is not null and workspace_id = v_ws_id))
  ) then
    return jsonb_build_object('error', 'You have already redeemed this coupon code.');
  end if;

  select site_config into v_cfg from public.app_config where id = 'global';
  if v_coupon.plan_unlocked = 'studio_paid' then
    v_cap := coalesce(nullif(v_cfg->>'maxBetaStudioPro', '')::integer, 25);
  else
    v_cap := coalesce(nullif(v_cfg->>'maxBetaIndividualPro', '')::integer, 25);
  end if;

  select count(*) into v_claimed
  from public.coupon_redemptions
  where plan_unlocked = v_coupon.plan_unlocked;

  if v_cap <= 0 or v_claimed >= v_cap then
    return jsonb_build_object('error', 'All coupon spots for this plan tier have been claimed.');
  end if;

  if v_cur_plan in ('individual_free', 'individual_paid')
     and v_coupon.plan_unlocked = 'studio_paid'
     and v_studio_name = '' then
    return jsonb_build_object(
      'ok', false,
      'needsStudioSetup', true,
      'plan', v_coupon.plan_unlocked,
      'code', v_coupon.code
    );
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  v_next_role := case
    when v_coupon.plan_unlocked like 'studio%' and v_role = 'individual_editor' then 'studio_admin'
    else v_role
  end;

  v_expires_at := case
    when v_coupon.duration_days is not null and v_coupon.duration_days > 0
      then now() + make_interval(days => v_coupon.duration_days)
    else null
  end;

  insert into public.coupon_redemptions (coupon_id, user_id, user_email, workspace_id, plan_unlocked, expires_at)
  values (v_coupon.id, v_uid, lower(coalesce(v_email, '')), v_ws_id, v_coupon.plan_unlocked, v_expires_at);

  update public.coupons
  set used_count = used_count + 1
  where id = v_coupon.id;

  update public.profiles
  set plan = v_coupon.plan_unlocked,
      plan_expires_at = v_expires_at,
      role = v_next_role,
      agency = case when v_studio_name <> '' then v_studio_name else agency end,
      wedding_focus = case when p_wedding_focus <> '' then v_focus else wedding_focus end,
      coupon_code_used = v_coupon.code,
      invoice_refs = array_append(coalesce(invoice_refs, array[]::text[]), 'CPN-' || v_coupon.code || '-' || to_char(now(), 'YYYYMMDD')),
      updated_at = now()
  where id = v_uid;

  if v_ws_id is not null then
    update public.workspaces
    set plan = v_coupon.plan_unlocked,
        plan_expires_at = v_expires_at,
        kind = case when v_coupon.plan_unlocked like 'studio%' then 'studio' else 'individual' end,
        name = case when v_studio_name <> '' then v_studio_name else name end,
        wedding_focus = case when p_wedding_focus <> '' then v_focus else wedding_focus end,
        billing = jsonb_build_object('status', 'Coupon (' || v_coupon.code || ') Active', 'expiresAt', v_expires_at),
        trial_ends_at = null
    where id = v_ws_id;
  end if;

  delete from public.coupon_redemption_attempts where user_id = v_uid;

  return jsonb_build_object(
    'ok', true,
    'plan', v_coupon.plan_unlocked,
    'role', v_next_role,
    'duration_days', v_coupon.duration_days,
    'expires_at', v_expires_at
  );
end;
$$;

revoke all on function public.redeem_coupon_code(text, text, text) from anon, public;
grant execute on function public.redeem_coupon_code(text, text, text) to authenticated;

create or replace function public.admin_revoke_coupon_redemption(p_redemption_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_red record;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;

  select * into v_red from public.coupon_redemptions where id = p_redemption_id;
  if v_red.id is null then
    return jsonb_build_object('error', 'Redemption record not found.');
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  delete from public.coupon_redemptions where id = p_redemption_id;
  update public.coupons set used_count = greatest(0, used_count - 1) where id = v_red.coupon_id;

  update public.profiles
  set plan = 'individual_free',
      plan_expires_at = null,
      role = case when role = 'studio_admin' then 'individual_editor' else role end,
      coupon_code_used = '',
      updated_at = now()
  where id = v_red.user_id and role not in ('wedhub_admin', 'wedhub_team');

  if v_red.workspace_id is not null then
    update public.workspaces
    set plan = 'individual_free',
        plan_expires_at = null,
        kind = 'individual',
        billing = '{"status":"Coupon Revoked"}'::jsonb
    where id = v_red.workspace_id and owner_id = v_red.user_id;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.admin_revoke_coupon_redemption(uuid) from anon, public;
grant execute on function public.admin_revoke_coupon_redemption(uuid) to authenticated;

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

  select coalesce(jsonb_agg(row_obj order by sort_ts desc), '[]'::jsonb) into v_rows
  from (
    select
      coalesce(p.created_at, now()) as sort_ts,
      jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'email', p.email,
        'phone', p.phone,
        'agency', p.agency,
        'role', p.role,
        'plan', p.plan,
        'plan_expires_at', p.plan_expires_at,
        'wedding_focus', p.wedding_focus,
        'coupon_code_used', p.coupon_code_used,
        'invoice_refs', p.invoice_refs,
        'pending_manual_refund', p.pending_manual_refund,
        'previous_plan', p.previous_plan,
        'cancelled_pro_at', p.cancelled_pro_at,
        'created_at', p.created_at,
        'deleted_at', null,
        'account_status', 'Active'
      ) as row_obj
    from public.profiles p

    union all

    select
      coalesce(d.deleted_at, d.original_created_at, now()) as sort_ts,
      jsonb_build_object(
        'id', d.id,
        'name', d.name,
        'email', d.email,
        'phone', d.phone,
        'agency', d.agency,
        'role', d.role,
        'plan', d.plan,
        'plan_expires_at', null,
        'wedding_focus', d.wedding_focus,
        'coupon_code_used', d.coupon_code_used,
        'invoice_refs', d.invoice_refs,
        'pending_manual_refund', false,
        'previous_plan', '',
        'cancelled_pro_at', null,
        'created_at', coalesce(d.original_created_at, d.deleted_at),
        'deleted_at', d.deleted_at,
        'account_status', 'Deleted'
      ) as row_obj
    from public.deleted_accounts d
  ) combined;

  return v_rows;
end;
$$;

revoke all on function public.admin_list_users() from anon, public;
grant execute on function public.admin_list_users() to authenticated;
