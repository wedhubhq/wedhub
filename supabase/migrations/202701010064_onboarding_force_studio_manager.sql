-- Migration 064: Force Studio Manager (studio_admin) when creating a new studio workspace without an invite
-- Additive, idempotent replacement of both complete_user_onboarding overloads (8-arg and 6-arg).
-- Invited users (v_is_invited = true) still keep their invited role untouched.

create or replace function public.complete_user_onboarding(
  p_name text,
  p_phone text default ''::text,
  p_agency text default ''::text,
  p_workspace_type text default 'individual'::text,
  p_studio_role text default 'studio_admin'::text,
  p_avatar jsonb default '{"type": "character", "value": "char-director"}'::jsonb,
  p_wedding_focus text default 'both'::text,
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
  v_trial_blocked boolean := false;
  v_role text;
  v_plan text;
  v_kind text;
  v_agency text;
  v_billing jsonb;
  v_cycle text := 'free';
  v_started timestamptz := null;
  v_expires timestamptz := null;
  v_focus text := case
    when p_wedding_focus in ('western', 'south_asian', 'both') then p_wedding_focus
    else 'both'
  end;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if not coalesce(p_terms_accepted, false) then
    return jsonb_build_object('error', 'You must accept the Terms & Beta Agreement and Privacy Policy to continue.');
  end if;

  select lower(trim(coalesce(email, ''))), email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  select workspace_id, role, plan into v_ws_id, v_cur_role, v_cur_plan
  from public.profiles where id = v_uid;

  select (
    v_cur_role in ('wedhub_admin', 'wedhub_team')
    or (
      v_confirmed is not null and (
        exists(select 1 from public.platform_admins where lower(trim(email)) = v_email)
        or exists(select 1 from public.curator_team where lower(trim(email)) = v_email)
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
    v_trial_blocked := public._email_has_prior_trial(v_email, v_uid);
    if v_trial_blocked then
      v_kind := 'individual';
      v_plan := 'individual_free';
      v_role := 'individual_editor';
      v_agency := coalesce(nullif(trim(p_agency), ''), 'Freelance Filmmaker');
      v_billing := jsonb_build_object('status', 'Solo (Basic) · Prior Trial Used');
    else
      v_kind := 'studio';
      v_plan := 'studio_trial';
      v_cycle := 'beta';
      v_started := now();
      v_expires := now() + interval '14 days';
      -- Force workspace creator to Studio Manager regardless of client-supplied p_studio_role.
      v_role := 'studio_admin';
      v_agency := coalesce(nullif(trim(p_agency), ''), 'Wedding Studio');
      v_billing := jsonb_build_object('status', 'Trial Active (14 days left)');
    end if;
  else
    v_kind := 'individual';
    v_plan := 'individual_free';
    v_role := 'individual_editor';
    v_agency := coalesce(nullif(trim(p_agency), ''), 'Freelance Filmmaker');
    v_billing := jsonb_build_object('status', 'Solo (Basic)');
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      phone = coalesce(trim(p_phone), ''),
      agency = v_agency,
      role = v_role,
      plan = v_plan,
      current_plan = v_plan,
      billing_cycle = v_cycle,
      plan_started_at = coalesce(v_started, plan_started_at),
      plan_expires_at = v_expires,
      plan_status = 'active',
      beta_started_at = case when v_plan = 'studio_trial' then coalesce(beta_started_at, now()) else beta_started_at end,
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
        billing_cycle = v_cycle,
        plan_started_at = coalesce(v_started, plan_started_at),
        plan_expires_at = v_expires,
        plan_status = 'active',
        wedding_focus = v_focus,
        billing = v_billing,
        trial_ends_at = v_expires
    where id = v_ws_id;
  end if;

  if v_plan = 'studio_trial' then
    insert into public.billing_events (
      user_id, original_user_id, user_email, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, admin_note
    )
    values (
      v_uid, v_uid, v_email, v_ws_id, 'beta_started', 'studio_trial', 'beta',
      0, 'INR', 'beta', '14-day Studio Pro trial started'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'role', v_role,
    'plan', v_plan,
    'invited', false,
    'trialBlocked', v_trial_blocked
  );
end;
$$;

revoke all on function public.complete_user_onboarding(text, text, text, text, text, jsonb, text, boolean) from anon, public;
grant execute on function public.complete_user_onboarding(text, text, text, text, text, jsonb, text, boolean) to authenticated;

create or replace function public.complete_user_onboarding(
  p_name text,
  p_phone text default ''::text,
  p_agency text default ''::text,
  p_workspace_type text default 'individual'::text,
  p_studio_role text default 'studio_admin'::text,
  p_avatar jsonb default '{"type": "character", "value": "char-director"}'::jsonb
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.complete_user_onboarding(
    p_name, p_phone, p_agency, p_workspace_type, p_studio_role, p_avatar, 'both', true
  );
$$;

revoke all on function public.complete_user_onboarding(text, text, text, text, text, jsonb) from anon, public;
grant execute on function public.complete_user_onboarding(text, text, text, text, text, jsonb) to authenticated;
