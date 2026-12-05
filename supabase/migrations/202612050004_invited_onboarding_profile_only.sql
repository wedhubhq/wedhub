-- Migration 004: Option B invited-user onboarding (profile name/phone/avatar only; workspace & role stay locked to invite)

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
        needs_onboarding = coalesce(v_cur_needs_ob, true),
        updated_at = now()
    where id = v_uid;
  else
    select plan, name into v_ws_plan, v_ws_name from public.workspaces where id = v_inv.studio_id;
    update public.profiles
    set name = coalesce(nullif(name, ''), nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        role = case when v_inv.role = 'studio_admin' then 'studio_admin' else 'studio_editor' end,
        workspace_id = v_inv.studio_id,
        agency = coalesce(v_ws_name, agency),
        plan = coalesce(v_ws_plan, 'studio_trial'),
        needs_onboarding = coalesce(v_cur_needs_ob, true),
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
  v_cur_role text;
  v_cur_plan text;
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

  perform set_config('wedhub.trusted_rpc', 'true', true);

  select workspace_id, role, plan into v_ws_id, v_cur_role, v_cur_plan
  from public.profiles where id = v_uid;

  select (
    v_cur_role in ('studio_editor', 'wedhub_admin', 'wedhub_team')
    or exists(select 1 from public.invites where accepted_by = v_uid)
    or exists(select 1 from public.workspaces w where w.id = v_ws_id and w.owner_id is not null and w.owner_id <> v_uid)
  ) into v_is_invited;

  if v_is_invited then
    -- Preserve invited role, studio workspace, and plan; only update name, phone & avatar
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

revoke all on function public.accept_invite(text) from anon, public;
grant execute on function public.accept_invite(text) to authenticated;

revoke all on function public.complete_user_onboarding(text, text, text, text, text, jsonb) from anon, public;
grant execute on function public.complete_user_onboarding(text, text, text, text, text, jsonb) to authenticated;
