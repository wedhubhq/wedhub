-- Migration 010: Self-serve Delete Account RPC + sync_my_pending_invites + harden provision/handle_new_user

create or replace function public.provision_user_profile(p_user_id uuid, p_email text, p_meta jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_existing_id uuid;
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
begin
  select id into v_existing_id from public.profiles where id = p_user_id;
  if v_existing_id is not null then
    return v_existing_id;
  end if;

  v_email := lower(coalesce(p_email, ''));
  v_name := coalesce(nullif(p_meta->>'name', ''), split_part(v_email, '@', 1), 'User');

  select role, name into v_curator_role, v_curator_name
  from public.curator_team where lower(email) = v_email limit 1;

  if v_curator_role is null then
    select * into v_inv
    from public.invites
    where lower(invited_email) = v_email
      and accepted_at is null
      and expires_at > now()
    order by created_at desc
    limit 1;
  end if;

  if v_curator_role is null and v_inv.id is null then
    select role, workspace_id, name into v_studio_role, v_studio_ws, v_studio_name
    from public.studio_members where lower(email) = v_email limit 1;
  end if;

  if v_curator_role is not null then
    v_role := v_curator_role;
    v_plan := 'studio_paid';
    v_agency := 'WedHub Team';
    v_name := coalesce(nullif(v_curator_name, ''), v_name);
    insert into public.workspaces (name, kind, plan, owner_id, billing)
    values ('WedHub Editorial', 'studio', 'studio_paid', p_user_id, '{"status":"Active"}'::jsonb)
    returning id into v_ws_id;
  elsif v_inv.id is not null and v_inv.role in ('wedhub_admin', 'wedhub_team') then
    v_role := v_inv.role;
    v_plan := 'studio_paid';
    v_agency := 'WedHub Team';
    v_name := coalesce(nullif(v_inv.invited_name, ''), v_name);
    insert into public.workspaces (name, kind, plan, owner_id, billing)
    values ('WedHub Editorial', 'studio', 'studio_paid', p_user_id, '{"status":"Active"}'::jsonb)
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
  values (p_user_id, v_email, v_name, v_agency, v_role, v_plan, v_ws_id, (v_curator_role is null))
  on conflict (id) do nothing;

  return p_user_id;
end;
$$;

create or replace function public.ensure_my_profile()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user record;
begin
  if auth.uid() is null then return null; end if;
  select id, email, raw_user_meta_data into v_user from auth.users where id = auth.uid();
  if v_user.id is null then return null; end if;
  return public.provision_user_profile(v_user.id, v_user.email, v_user.raw_user_meta_data);
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.provision_user_profile(new.id, new.email, new.raw_user_meta_data);
  return new;
end;
$$;

create or replace function public.sync_my_pending_invites()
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
  v_target_role text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false);
  end if;

  select email into v_email from auth.users where id = v_uid;
  v_email := lower(coalesce(v_email, ''));
  if v_email = '' then
    return jsonb_build_object('ok', false);
  end if;

  select * into v_inv
  from public.invites
  where lower(invited_email) = v_email
    and accepted_at is null
    and expires_at > now()
  order by created_at desc
  limit 1;

  if v_inv.id is not null then
    return public.accept_invite(v_inv.token);
  end if;

  -- Fallback if curator_team or studio_members has an Invited row for this email
  perform set_config('wedhub.trusted_rpc', 'true', true);

  update public.curator_team set status = 'Active'
  where lower(email) = v_email and status = 'Invited';

  update public.studio_members set status = 'Active'
  where lower(email) = v_email and status = 'Invited';

  return jsonb_build_object('ok', true);
end;
$$;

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

  select lower(email), workspace_id, role into v_email, v_ws_id, v_role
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

  -- Check if caller owns any non-demo workspace that still has other members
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

  delete from public.liked_tracks where user_id = v_uid;
  delete from public.playlists where owner_id = v_uid and scope = 'personal';
  if v_email <> '' then
    delete from public.studio_members where lower(email) = v_email;
    delete from public.curator_team where lower(email) = v_email;
    delete from public.platform_admins where lower(email) = v_email;
    delete from public.invites where lower(invited_email) = v_email;
  end if;
  delete from public.invites where created_by = v_uid or accepted_by = v_uid;

  -- Delete solo workspaces owned by this user (never touching Demo Studio)
  delete from public.workspaces
  where owner_id = v_uid and id <> '11111111-1111-4111-8111-111111111101'::uuid;

  delete from public.profiles where id = v_uid;
  delete from auth.users where id = v_uid;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.provision_user_profile(uuid, text, jsonb) from anon, authenticated, public;
revoke all on function public.handle_new_user() from anon, authenticated, public;
revoke all on function public.ensure_my_profile() from anon, public;
grant execute on function public.ensure_my_profile() to authenticated;
revoke all on function public.sync_my_pending_invites() from anon, public;
grant execute on function public.sync_my_pending_invites() to authenticated;
revoke all on function public.delete_my_account(text) from anon, public;
grant execute on function public.delete_my_account(text) to authenticated;
