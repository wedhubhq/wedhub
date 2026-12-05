-- Migration 007: Server-side member removal RPC (deletes studio_members, revokes pending invites, and detaches joined user access)

create or replace function public.remove_studio_member(p_member_id uuid default null, p_email text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws_id uuid;
  v_caller_role text;
  v_is_admin boolean := false;
  v_target_email text;
  v_target_ws uuid;
  v_target_uid uuid;
  v_own_ws uuid;
  v_ws_owner uuid;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Authentication required.');
  end if;

  select workspace_id, role into v_ws_id, v_caller_role
  from public.profiles where id = v_uid;

  select public.is_wedhub_admin() into v_is_admin;

  if v_caller_role <> 'studio_admin' and not coalesce(v_is_admin, false) then
    return jsonb_build_object('error', 'Only Studio Admins can remove team members.');
  end if;

  if p_member_id is not null then
    select email, workspace_id into v_target_email, v_target_ws
    from public.studio_members
    where id = p_member_id
      and (workspace_id = v_ws_id or coalesce(v_is_admin, false));
  end if;

  if v_target_email is null and coalesce(trim(p_email), '') <> '' then
    select email, workspace_id into v_target_email, v_target_ws
    from public.studio_members
    where workspace_id = v_ws_id and lower(email) = lower(trim(p_email))
    limit 1;
  end if;

  v_target_ws := coalesce(v_target_ws, v_ws_id);
  v_target_email := lower(coalesce(v_target_email, trim(p_email), ''));

  if v_target_ws is null then
    return jsonb_build_object('error', 'Workspace not found.');
  end if;

  -- Delete from studio_members
  if p_member_id is not null then
    delete from public.studio_members
    where id = p_member_id and workspace_id = v_target_ws;
  end if;
  if v_target_email <> '' then
    delete from public.studio_members
    where workspace_id = v_target_ws and lower(email) = v_target_email;

    -- Revoke any pending or claimed invites for this email in this studio
    delete from public.invites
    where studio_id = v_target_ws and lower(invited_email) = v_target_email;

    -- If this user already joined the studio, detach their workspace & studio role (never detaching the owner)
    select owner_id into v_ws_owner from public.workspaces where id = v_target_ws;
    select id into v_target_uid from public.profiles
    where lower(email) = v_target_email and workspace_id = v_target_ws
    limit 1;

    if v_target_uid is not null and v_target_uid <> v_uid and v_target_uid is distinct from v_ws_owner then
      perform set_config('wedhub.trusted_rpc', 'true', true);

      select id into v_own_ws from public.workspaces
      where owner_id = v_target_uid and id <> v_target_ws
      limit 1;

      if v_own_ws is null then
        insert into public.workspaces (name, kind, plan, owner_id, billing)
        values ('Freelance Filmmaker', 'individual', 'individual_free', v_target_uid, '{"status":"Free Plan"}'::jsonb)
        returning id into v_own_ws;
      end if;

      update public.profiles
      set workspace_id = v_own_ws,
          role = 'individual_editor',
          plan = 'individual_free',
          agency = 'Freelance Filmmaker',
          updated_at = now()
      where id = v_target_uid;
    end if;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.remove_studio_member(uuid, text) from anon, public;
grant execute on function public.remove_studio_member(uuid, text) to authenticated;
