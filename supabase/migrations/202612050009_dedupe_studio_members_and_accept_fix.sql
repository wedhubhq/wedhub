-- Migration 009: Deduplicate studio_members per workspace + email, enforce unique index, and prevent duplicates in accept_invite

-- 1. Remove any duplicate studio_members rows (keeping the earliest created row)
delete from public.studio_members sm
using (
  select id,
         row_number() over (partition by workspace_id, lower(email) order by created_at asc, id asc) as rn
  from public.studio_members
) dup
where sm.id = dup.id and dup.rn > 1;

-- 2. Prevent duplicate rows for the same email in the same studio
create unique index if not exists idx_studio_members_ws_email_uniq
  on public.studio_members (workspace_id, lower(email));

-- 3. Update accept_invite to update-or-insert without creating duplicate studio_members rows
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
        needs_onboarding = coalesce(v_cur_needs_ob, true),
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
