-- Allow authorized Studio Editors (same workspace) to view, copy, and edit couple portal PINs & settings,
-- while keeping anon/public visitors and other studios completely blocked and keeping DELETE owner/admin-only.

create or replace function public.get_workspace_couple_portals()
returns table (
  id uuid,
  workspace_id uuid,
  client_id uuid,
  couple_id uuid,
  client_name text,
  catalog_style text,
  wedding_month integer,
  wedding_year integer,
  slug text,
  pin text,
  editor_message text,
  proposed_tracks jsonb,
  wishlist_track_ids uuid[],
  custom_links jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws uuid;
  v_role text;
  v_is_admin boolean := false;
begin
  if v_uid is null then
    return;
  end if;

  select p.workspace_id, p.role into v_ws, v_role
  from public.profiles p where p.id = v_uid;

  select public.is_wedhub_admin() into v_is_admin;

  return query
  select
    cp.id,
    cp.workspace_id,
    cp.client_id,
    cp.couple_id,
    cp.client_name,
    cp.catalog_style,
    cp.wedding_month,
    cp.wedding_year,
    cp.slug,
    case
      when v_is_admin
        or public.is_workspace_owner(cp.workspace_id)
        or v_role in ('studio_admin', 'studio_editor')
      then cp.pin
      else '****'
    end as pin,
    cp.editor_message,
    cp.proposed_tracks,
    cp.wishlist_track_ids,
    cp.custom_links,
    cp.created_at
  from public.couple_portals cp
  where cp.workspace_id = v_ws
  order by cp.created_at desc;
end;
$$;

revoke all on function public.get_workspace_couple_portals() from anon, public;
grant execute on function public.get_workspace_couple_portals() to authenticated;

drop policy if exists couple_portals_ws_select on public.couple_portals;
create policy couple_portals_ws_select
  on public.couple_portals for select
  to authenticated
  using (
    (select auth.uid()) is not null
    and workspace_id = public.my_workspace_id()
    and (
      public.is_workspace_owner(workspace_id)
      or public.my_role() in ('studio_admin'::text, 'studio_editor'::text)
      or public.is_wedhub_admin()
    )
  );

create or replace function public.guard_couple_portal_update_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
  v_ws uuid;
begin
  if auth.role() = 'service_role' or public.is_wedhub_admin() or public.is_workspace_owner(old.workspace_id) then
    return new;
  end if;

  v_role := public.my_role();
  v_ws := public.my_workspace_id();

  if v_ws = old.workspace_id and v_role in ('studio_admin', 'studio_editor') then
    if new.id is distinct from old.id
       or new.workspace_id is distinct from old.workspace_id
       or new.client_id is distinct from old.client_id
       or new.couple_id is distinct from old.couple_id
       or new.client_name is distinct from old.client_name
       or new.slug is distinct from old.slug
       or new.pin_salt is distinct from old.pin_salt
       or new.pin_hash is distinct from old.pin_hash then
      raise exception 'Only the studio owner or platform admin can change portal identity fields.' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id
     or new.workspace_id is distinct from old.workspace_id
     or new.client_id is distinct from old.client_id
     or new.couple_id is distinct from old.couple_id
     or new.client_name is distinct from old.client_name
     or new.catalog_style is distinct from old.catalog_style
     or new.wedding_month is distinct from old.wedding_month
     or new.wedding_year is distinct from old.wedding_year
     or new.slug is distinct from old.slug
     or new.pin is distinct from old.pin
     or new.pin_salt is distinct from old.pin_salt
     or new.pin_hash is distinct from old.pin_hash
     or new.editor_message is distinct from old.editor_message then
    raise exception 'Only the studio owner or platform admin can edit portal settings.' using errcode = '42501';
  end if;

  return new;
end;
$$;
