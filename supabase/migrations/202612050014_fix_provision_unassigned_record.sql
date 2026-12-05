-- Migration 014: Fix PL/pgSQL unassigned record bug (SQLSTATE 55000) in provision_user_profile
-- when a user row is created before email confirmation or when admin/curator checks short-circuit.

create or replace function public.provision_user_profile(p_user_id uuid, p_email text, p_meta jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_confirmed timestamptz;
  v_existing_id uuid;
  v_admin_role text;
  v_curator_role text;
  v_curator_name text;
  v_inv_id uuid;
  v_inv_role text;
  v_inv_name text;
  v_ws_id uuid;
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
  select email_confirmed_at into v_confirmed from auth.users where id = p_user_id;
  v_name := coalesce(nullif(p_meta->>'full_name', ''), nullif(p_meta->>'name', ''), split_part(v_email, '@', 1), 'User');

  if v_confirmed is not null and v_email <> '' then
    select role into v_admin_role
    from public.platform_admins where lower(email) = v_email limit 1;

    select role, name into v_curator_role, v_curator_name
    from public.curator_team where lower(email) = v_email limit 1;

    if v_admin_role is null and v_curator_role is null then
      select id, role, invited_name into v_inv_id, v_inv_role, v_inv_name
      from public.invites
      where lower(invited_email) = v_email
        and role in ('wedhub_admin', 'wedhub_team')
        and accepted_at is null
        and expires_at > now()
      order by created_at desc
      limit 1;
    end if;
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
  elsif v_inv_id is not null then
    v_is_staff := true;
    v_role := v_inv_role;
    v_plan := 'studio_paid';
    v_agency := 'WedHub Team';
    v_name := coalesce(nullif(v_inv_name, ''), v_name);
    insert into public.workspaces (name, kind, plan, owner_id, billing)
    values ('WedHub Editorial', 'studio', 'studio_paid', p_user_id,
      jsonb_build_object('status', case when v_role = 'wedhub_admin' then 'Platform Admin' else 'WedHub Team' end))
    returning id into v_ws_id;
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
