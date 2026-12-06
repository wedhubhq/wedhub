-- Migration 022: Fix Studio Manager / Studio Editor account deletion deadlock,
-- preserve all shared Studio data (ON DELETE SET NULL), and safely detach orphaned accounts.
-- Strictly non-destructive to active user accounts, shared playlists, clients, couples, and couple portals.

-- 1. Ensure Shared Studio attribution / owner columns are nullable and use ON DELETE SET NULL
alter table public.clients alter column owner_id drop not null;
alter table public.clients drop constraint if exists clients_owner_id_fkey;
alter table public.clients
  add constraint clients_owner_id_fkey
  foreign key (owner_id) references auth.users(id) on delete set null;

alter table public.playlists alter column owner_id drop not null;
alter table public.playlists drop constraint if exists playlists_owner_id_fkey;
alter table public.playlists
  add constraint playlists_owner_id_fkey
  foreign key (owner_id) references auth.users(id) on delete set null;

alter table public.playlist_items alter column added_by drop not null;
alter table public.playlist_items drop constraint if exists playlist_items_added_by_fkey;
alter table public.playlist_items
  add constraint playlist_items_added_by_fkey
  foreign key (added_by) references auth.users(id) on delete set null;

alter table public.usage_history alter column logged_by drop not null;

-- 2. Shared helper to detach all members from a Studio workspace cleanly back to Individual (Free)
create or replace function public.detach_studio_members_from_workspace(
  p_ws_id uuid,
  p_exclude_uid uuid default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws_name text := '';
  v_member record;
  v_own_ws uuid;
  v_own_ws_name text;
  v_target_agency text;
  v_detached integer := 0;
begin
  if p_ws_id is null or p_ws_id = '11111111-1111-4111-8111-111111111101'::uuid then
    return 0;
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  select coalesce(name, '') into v_ws_name
  from public.workspaces
  where id = p_ws_id;

  for v_member in
    select id, email, agency
    from public.profiles
    where workspace_id = p_ws_id
      and (p_exclude_uid is null or id <> p_exclude_uid)
  loop
    v_own_ws := null;
    v_own_ws_name := '';

    select id, name into v_own_ws, v_own_ws_name
    from public.workspaces
    where owner_id = v_member.id and id <> p_ws_id
    order by created_at asc
    limit 1;

    if coalesce(nullif(trim(v_own_ws_name), ''), 'Wedding Studio') = 'Wedding Studio'
       or (v_ws_name <> '' and lower(trim(coalesce(v_own_ws_name, ''))) = lower(trim(v_ws_name))) then
      v_own_ws_name := 'Freelance Filmmaker';
    end if;

    if v_own_ws is null then
      insert into public.workspaces (name, kind, plan, owner_id, billing)
      values ('Freelance Filmmaker', 'individual', 'individual_free', v_member.id, '{"status":"Free Plan"}'::jsonb)
      returning id, name into v_own_ws, v_own_ws_name;
    else
      update public.workspaces
      set kind = 'individual',
          plan = 'individual_free',
          name = coalesce(nullif(trim(v_own_ws_name), ''), 'Freelance Filmmaker'),
          billing = '{"status":"Free Plan"}'::jsonb,
          trial_ends_at = null
      where id = v_own_ws;
    end if;

    v_target_agency := case
      when coalesce(nullif(trim(v_member.agency), ''), '') = ''
        or trim(v_member.agency) = 'Wedding Studio'
        or (v_ws_name <> '' and lower(trim(v_member.agency)) = lower(trim(v_ws_name)))
      then coalesce(nullif(trim(v_own_ws_name), ''), 'Freelance Filmmaker')
      else v_member.agency
    end;

    update public.profiles
    set workspace_id = v_own_ws,
        role = 'individual_editor',
        plan = 'individual_free',
        agency = v_target_agency,
        updated_at = now()
    where id = v_member.id;

    v_detached := v_detached + 1;
  end loop;

  delete from public.studio_members where workspace_id = p_ws_id;
  delete from public.invites where studio_id = p_ws_id;

  return v_detached;
end;
$$;

revoke all on function public.detach_studio_members_from_workspace(uuid, uuid) from anon, public, authenticated;

-- 3. Trigger cleanup: also detach remaining Studio Editors if a Studio Manager is deleted externally (e.g. Supabase Auth UI)
create or replace function public.on_profile_deleted_cleanup_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(old.email, '')));
begin
  perform set_config('wedhub.trusted_rpc', 'true', true);

  if coalesce(current_setting('wedhub.account_deleted_logged', true), '') <> 'true' then
    insert into public.deleted_accounts (
      original_user_id, name, email, phone, agency, role, plan,
      wedding_focus, coupon_code_used, invoice_refs, original_created_at, deleted_at
    ) values (
      old.id,
      coalesce(old.name, ''),
      coalesce(old.email, ''),
      coalesce(old.phone, ''),
      coalesce(old.agency, ''),
      coalesce(old.role, 'individual_editor'),
      coalesce(old.plan, 'individual_free'),
      coalesce(old.wedding_focus, 'western'),
      coalesce(old.coupon_code_used, ''),
      coalesce(old.invoice_refs, '{}'),
      old.created_at,
      now()
    );
  end if;

  if old.workspace_id is not null
     and old.workspace_id <> '11111111-1111-4111-8111-111111111101'::uuid
     and exists (
       select 1 from public.workspaces w
       where w.id = old.workspace_id
         and w.kind = 'studio'
         and (w.owner_id is null or w.owner_id = old.id)
     ) then
    perform public.detach_studio_members_from_workspace(old.workspace_id, old.id);
  end if;

  if v_email <> '' then
    delete from public.studio_members where lower(trim(email)) = v_email;
    delete from public.curator_team where lower(trim(email)) = v_email;
    delete from public.platform_admins where lower(trim(email)) = v_email;
    delete from public.invites where lower(trim(invited_email)) = v_email;
  end if;

  return old;
end;
$$;

revoke all on function public.on_profile_deleted_cleanup_fn() from anon, public, authenticated;

-- 4. Update delete_my_account so both Studio Managers (detaching editors to Individual Free)
--    and Studio Editors (leaving Studio shared playlists, clients, couples, portals intact) can self-delete cleanly.
create or replace function public.delete_my_account(p_confirm text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_prof record;
  v_auth_email text;
  v_email text;
  v_other_admins integer := 0;
  v_owned_ws record;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Authentication required.');
  end if;
  if trim(coalesce(p_confirm, '')) <> 'DELETE' then
    return jsonb_build_object('error', 'Type DELETE to confirm account deletion.');
  end if;

  select * into v_prof from public.profiles where id = v_uid;
  select lower(trim(email)) into v_auth_email from auth.users where id = v_uid;
  v_email := lower(trim(coalesce(nullif(v_auth_email, ''), v_prof.email, '')));

  if coalesce(v_prof.role, '') = 'wedhub_admin' then
    select count(*) into v_other_admins
    from public.platform_admins
    where role = 'wedhub_admin' and lower(trim(email)) <> v_email;
    if v_other_admins = 0 then
      return jsonb_build_object('error', 'Cannot delete the last WedHub Admin account.');
    end if;
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);
  perform set_config('wedhub.account_deleted_logged', 'true', true);

  if v_prof.id is not null or v_email <> '' then
    insert into public.deleted_accounts (
      original_user_id, name, email, phone, agency, role, plan,
      wedding_focus, coupon_code_used, invoice_refs, original_created_at, deleted_at
    ) values (
      v_uid,
      coalesce(v_prof.name, ''),
      coalesce(nullif(v_prof.email, ''), v_email),
      coalesce(v_prof.phone, ''),
      coalesce(v_prof.agency, ''),
      coalesce(v_prof.role, 'individual_editor'),
      coalesce(v_prof.plan, 'individual_free'),
      coalesce(v_prof.wedding_focus, 'western'),
      coalesce(v_prof.coupon_code_used, ''),
      coalesce(v_prof.invoice_refs, '{}'),
      v_prof.created_at,
      now()
    );
  end if;

  -- Automatically detach any remaining Studio Editors back to Individual (Free) before deleting owned workspaces
  for v_owned_ws in
    select id
    from public.workspaces
    where owner_id = v_uid and id <> '11111111-1111-4111-8111-111111111101'::uuid
  loop
    perform public.detach_studio_members_from_workspace(v_owned_ws.id, v_uid);
  end loop;

  delete from public.coupon_redemptions where user_id = v_uid;
  delete from public.liked_tracks where user_id = v_uid;
  delete from public.playlists where owner_id = v_uid and scope = 'personal';

  if v_email <> '' then
    delete from public.studio_members where lower(trim(email)) = v_email;
    delete from public.curator_team where lower(trim(email)) = v_email;
    delete from public.platform_admins where lower(trim(email)) = v_email;
    delete from public.invites where lower(trim(invited_email)) = v_email;
  end if;
  if coalesce(lower(trim(v_prof.email)), '') <> '' and lower(trim(v_prof.email)) <> v_email then
    delete from public.studio_members where lower(trim(email)) = lower(trim(v_prof.email));
    delete from public.curator_team where lower(trim(email)) = lower(trim(v_prof.email));
    delete from public.platform_admins where lower(trim(email)) = lower(trim(v_prof.email));
    delete from public.invites where lower(trim(invited_email)) = lower(trim(v_prof.email));
  end if;
  delete from public.invites where created_by = v_uid or accepted_by = v_uid;

  delete from public.workspaces
  where owner_id = v_uid
    and id <> '11111111-1111-4111-8111-111111111101'::uuid
    and (coalesce(v_prof.role, '') <> 'studio_editor' or kind = 'individual');

  delete from public.profiles where id = v_uid;
  delete from auth.users where id = v_uid;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.delete_my_account(text) from anon, public;
grant execute on function public.delete_my_account(text) to authenticated;

-- 5. One-time safe orphan cleanup: detach any stuck profiles/studio_members whose studio manager/workspace no longer exists
--    Does NOT delete any active user accounts.
do $$
declare
  v_orphan record;
  v_own_ws uuid;
  v_own_ws_name text;
begin
  perform set_config('wedhub.trusted_rpc', 'true', true);

  -- Clean orphaned studio_members rows whose studio workspace or manager is missing
  delete from public.studio_members sm
  where not exists (
    select 1
    from public.workspaces w
    join public.profiles p_own on p_own.id = w.owner_id
    where w.id = sm.workspace_id
  );

  -- Detach any orphaned profiles pointing to a missing workspace or ownerless studio workspace
  for v_orphan in
    select p.id, p.workspace_id
    from public.profiles p
    left join public.workspaces w on w.id = p.workspace_id
    left join public.profiles p_own on p_own.id = w.owner_id
    where p.role <> 'wedhub_admin'
      and p.role <> 'wedhub_team'
      and (
        p.workspace_id is null
        or w.id is null
        or (
          w.kind = 'studio'
          and w.id <> '11111111-1111-4111-8111-111111111101'::uuid
          and (w.owner_id is null or p_own.id is null)
        )
      )
  loop
    v_own_ws := null;
    v_own_ws_name := '';

    select id, name into v_own_ws, v_own_ws_name
    from public.workspaces
    where owner_id = v_orphan.id
      and kind = 'individual'
    order by created_at asc
    limit 1;

    if v_own_ws is null then
      insert into public.workspaces (name, kind, plan, owner_id, billing)
      values ('Freelance Filmmaker', 'individual', 'individual_free', v_orphan.id, '{"status":"Free Plan"}'::jsonb)
      returning id, name into v_own_ws, v_own_ws_name;
    end if;

    update public.profiles
    set workspace_id = v_own_ws,
        role = 'individual_editor',
        plan = 'individual_free',
        agency = coalesce(nullif(nullif(trim(v_own_ws_name), ''), 'Wedding Studio'), 'Freelance Filmmaker'),
        updated_at = now()
    where id = v_orphan.id;
  end loop;
end;
$$;
