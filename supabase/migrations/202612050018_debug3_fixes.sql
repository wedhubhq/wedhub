-- Migration 018: Debug #3 Fixes (Account Deletion Cleanup, Active/Deleted Users Audit, Studio Removal Sync, Image Bucket Limits)
-- Strictly additive & non-destructive to all existing production accounts, tracks, playlists, and portals.

-- 1. Deleted accounts audit table (for Site Settings -> Users Active vs Deleted status without keeping ghost profiles)
create table if not exists public.deleted_accounts (
  id uuid primary key default gen_random_uuid(),
  original_user_id uuid,
  name text not null default '',
  email text not null default '',
  phone text not null default '',
  agency text not null default '',
  role text not null default 'individual_editor',
  plan text not null default 'individual_free',
  wedding_focus text not null default 'western',
  coupon_code_used text not null default '',
  invoice_refs text[] not null default '{}',
  original_created_at timestamptz,
  deleted_at timestamptz not null default now()
);

alter table public.deleted_accounts enable row level security;
revoke all on table public.deleted_accounts from anon, authenticated, public;
grant all on table public.deleted_accounts to service_role;

-- 2. Trigger to automatically clean team/studio seats & record deletion if a profile or auth user is deleted
create or replace function public.on_profile_deleted_cleanup_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(old.email, '')));
begin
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

  if v_email <> '' then
    delete from public.studio_members where lower(trim(email)) = v_email;
    delete from public.curator_team where lower(trim(email)) = v_email;
    delete from public.platform_admins where lower(trim(email)) = v_email;
    delete from public.invites where lower(trim(invited_email)) = v_email;
  end if;

  return old;
end;
$$;

drop trigger if exists trg_on_profile_deleted_cleanup on public.profiles;
create trigger trg_on_profile_deleted_cleanup
  after delete on public.profiles
  for each row execute function public.on_profile_deleted_cleanup_fn();

-- 3. Hardened delete_my_account: removes studio/team seats cleanly & records Deleted status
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
  v_other_members integer := 0;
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
  where owner_id = v_uid and id <> '11111111-1111-4111-8111-111111111101'::uuid;

  delete from public.profiles where id = v_uid;
  delete from auth.users where id = v_uid;

  return jsonb_build_object('ok', true);
end;
$$;

-- 4. Harden remove_studio_member so downgraded user's personal agency/role never shows stale studio details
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
  v_own_ws_name text;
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
    where workspace_id = v_ws_id and lower(trim(email)) = lower(trim(p_email))
    limit 1;
  end if;

  v_target_ws := coalesce(v_target_ws, v_ws_id);
  v_target_email := lower(trim(coalesce(v_target_email, p_email, '')));

  if v_target_ws is null then
    return jsonb_build_object('error', 'Workspace not found.');
  end if;

  if p_member_id is not null then
    delete from public.studio_members
    where id = p_member_id and workspace_id = v_target_ws;
  end if;
  if v_target_email <> '' then
    delete from public.studio_members
    where workspace_id = v_target_ws and lower(trim(email)) = v_target_email;

    delete from public.invites
    where studio_id = v_target_ws and lower(trim(invited_email)) = v_target_email;

    select owner_id into v_ws_owner from public.workspaces where id = v_target_ws;
    select id into v_target_uid from public.profiles
    where lower(trim(email)) = v_target_email and workspace_id = v_target_ws
    limit 1;

    if v_target_uid is not null and v_target_uid <> v_uid and v_target_uid is distinct from v_ws_owner then
      perform set_config('wedhub.trusted_rpc', 'true', true);

      select id, name into v_own_ws, v_own_ws_name from public.workspaces
      where owner_id = v_target_uid and id <> v_target_ws
      order by created_at asc
      limit 1;

      if v_own_ws is null then
        insert into public.workspaces (name, kind, plan, owner_id, billing)
        values ('Freelance Filmmaker', 'individual', 'individual_free', v_target_uid, '{"status":"Free Plan"}'::jsonb)
        returning id, name into v_own_ws, v_own_ws_name;
      else
        if coalesce(nullif(trim(v_own_ws_name), ''), 'Wedding Studio') = 'Wedding Studio' then
          v_own_ws_name := 'Freelance Filmmaker';
        end if;
        update public.workspaces
        set kind = 'individual',
            plan = case when plan = 'individual_paid' then 'individual_paid' else 'individual_free' end,
            name = v_own_ws_name,
            billing = '{"status":"Free Plan"}'::jsonb
        where id = v_own_ws;
      end if;

      update public.profiles
      set workspace_id = v_own_ws,
          role = 'individual_editor',
          plan = 'individual_free',
          agency = coalesce(nullif(trim(v_own_ws_name), ''), 'Freelance Filmmaker'),
          updated_at = now()
      where id = v_target_uid;
    end if;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

-- 5. Update admin_list_users() to include account status ('Active' vs 'Deleted') + deleted_at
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

-- 6. Enforce sensible Storage bucket guardrails on thumbnails bucket (2 MB cap + image MIME types)
update storage.buckets
set file_size_limit = 2097152,
    allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png', 'image/gif']
where id = 'thumbnails';
