-- =============================================================================
-- Migration 056: Phase 02 — Studio RBAC Roles, Member Assignments,
-- Approval Snapshot Columns & Immutable review_activity_log
-- Strictly additive & idempotent. Zero changes to Music/Phase 01 tables.
-- =============================================================================

-- 1. public.review_roles (Custom Studio Roles + 4 default presets)
create table if not exists public.review_roles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  slug text not null check (char_length(btrim(slug)) between 1 and 80),
  is_system_owner boolean not null default false,
  is_default boolean not null default false,
  project_scope text not null default 'all_studio' check (project_scope in ('all_studio', 'assigned_only')),
  permissions jsonb not null default '{"can_upload_cuts":true,"can_internal_notes":true,"can_approve_for_couple":false,"can_manage_links_pins":false,"can_manage_clients_deliverables":false,"can_delete_content":false,"can_manage_team_roles":false}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_review_roles_ws_name_lower
  on public.review_roles (workspace_id, lower(btrim(name)));

create index if not exists idx_review_roles_ws_slug
  on public.review_roles (workspace_id, slug);

drop trigger if exists trg_review_roles_updated_at on public.review_roles;
create trigger trg_review_roles_updated_at
  before update on public.review_roles
  for each row execute function public.set_review_updated_at_fn();

alter table public.review_roles enable row level security;

revoke all on table public.review_roles from public, anon;
grant select on table public.review_roles to authenticated;
grant all on table public.review_roles to service_role;

drop policy if exists review_roles_ws_select on public.review_roles;
create policy review_roles_ws_select
  on public.review_roles
  for select
  to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  );

-- 2. public.review_member_roles (Member -> Role Assignment)
create table if not exists public.review_member_roles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role_id uuid not null references public.review_roles(id) on delete restrict,
  assigned_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_review_member_roles_ws_user
  on public.review_member_roles (workspace_id, user_id);

create index if not exists idx_review_member_roles_user_id
  on public.review_member_roles (user_id);

create index if not exists idx_review_member_roles_role_id
  on public.review_member_roles (role_id);

create index if not exists idx_review_member_roles_assigned_by
  on public.review_member_roles (assigned_by)
  where assigned_by is not null;

drop trigger if exists trg_review_member_roles_updated_at on public.review_member_roles;
create trigger trg_review_member_roles_updated_at
  before update on public.review_member_roles
  for each row execute function public.set_review_updated_at_fn();

alter table public.review_member_roles enable row level security;

revoke all on table public.review_member_roles from public, anon;
grant select on table public.review_member_roles to authenticated;
grant all on table public.review_member_roles to service_role;

drop policy if exists review_member_roles_ws_select on public.review_member_roles;
create policy review_member_roles_ws_select
  on public.review_member_roles
  for select
  to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  );

-- 3. public.review_activity_log (Strictly Append-Only Audit Trail)
create table if not exists public.review_activity_log (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid not null references public.review_projects(id) on delete cascade,
  version_id uuid references public.review_versions(id) on delete set null,
  event_type text not null check (
    event_type in (
      'version_uploaded',
      'submitted_for_qc',
      'promoted_to_couple_draft',
      'couple_viewed',
      'couple_requested_changes',
      'couple_approved_cut',
      'feedback_closed',
      'feedback_reopened',
      'pin_changed',
      'role_changed'
    )
  ),
  actor_type text not null check (actor_type in ('studio_member', 'couple_guest', 'system')),
  actor_id uuid references auth.users(id) on delete set null,
  actor_name text not null check (char_length(btrim(actor_name)) between 1 and 160),
  actor_role text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_review_activity_log_project_created
  on public.review_activity_log (project_id, created_at desc);

create index if not exists idx_review_activity_log_ws_created
  on public.review_activity_log (workspace_id, created_at desc);

create index if not exists idx_review_activity_log_version_id
  on public.review_activity_log (version_id)
  where version_id is not null;

create index if not exists idx_review_activity_log_actor_id
  on public.review_activity_log (actor_id)
  where actor_id is not null;

alter table public.review_activity_log enable row level security;

revoke all on table public.review_activity_log from public, anon, authenticated;
grant select on table public.review_activity_log to authenticated;
grant all on table public.review_activity_log to service_role;

drop policy if exists review_activity_log_ws_select on public.review_activity_log;
create policy review_activity_log_ws_select
  on public.review_activity_log
  for select
  to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  );

-- Defense-in-depth trigger blocking UPDATE and DELETE even if grants ever change
create or replace function public.prevent_review_activity_log_mutation_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'review_activity_log is append-only; % is not permitted', tg_op;
end;
$$;

revoke all on function public.prevent_review_activity_log_mutation_fn() from public, anon, authenticated;

drop trigger if exists trg_review_activity_log_immutable on public.review_activity_log;
create trigger trg_review_activity_log_immutable
  before update or delete on public.review_activity_log
  for each row execute function public.prevent_review_activity_log_mutation_fn();

-- 4. Additive approval snapshot & couple sign-off columns on public.review_versions
alter table public.review_versions
  add column if not exists approved_for_couple_by uuid references auth.users(id) on delete set null,
  add column if not exists approved_for_couple_by_name text,
  add column if not exists approved_for_couple_by_role text,
  add column if not exists approved_for_couple_at timestamptz,
  add column if not exists couple_signed_off_by_name text,
  add column if not exists couple_signed_off_at timestamptz;

-- 5. Idempotent default role seeder (service_role only)
create or replace function public.seed_default_review_roles(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_role_id uuid;
  v_ws_owner_id uuid;
begin
  if p_workspace_id is null then
    return;
  end if;

  insert into public.review_roles (workspace_id, name, slug, is_system_owner, is_default, project_scope, permissions)
  values
    (
      p_workspace_id,
      'Studio Owner',
      'owner',
      true,
      true,
      'all_studio',
      '{"can_upload_cuts":true,"can_internal_notes":true,"can_approve_for_couple":true,"can_manage_links_pins":true,"can_manage_clients_deliverables":true,"can_delete_content":true,"can_manage_team_roles":true}'::jsonb
    ),
    (
      p_workspace_id,
      'Creative Director / Senior Editor',
      'creative_director',
      false,
      true,
      'all_studio',
      '{"can_upload_cuts":true,"can_internal_notes":true,"can_approve_for_couple":true,"can_manage_links_pins":true,"can_manage_clients_deliverables":true,"can_delete_content":false,"can_manage_team_roles":false}'::jsonb
    ),
    (
      p_workspace_id,
      'Project Manager',
      'project_manager',
      false,
      true,
      'all_studio',
      '{"can_upload_cuts":true,"can_internal_notes":true,"can_approve_for_couple":true,"can_manage_links_pins":true,"can_manage_clients_deliverables":true,"can_delete_content":false,"can_manage_team_roles":false}'::jsonb
    ),
    (
      p_workspace_id,
      'Editor',
      'editor',
      false,
      true,
      'all_studio',
      '{"can_upload_cuts":true,"can_internal_notes":true,"can_approve_for_couple":false,"can_manage_links_pins":false,"can_manage_clients_deliverables":false,"can_delete_content":false,"can_manage_team_roles":false}'::jsonb
    )
  on conflict (workspace_id, (lower(btrim(name)))) do nothing;

  select id into v_owner_role_id
  from public.review_roles
  where workspace_id = p_workspace_id and is_system_owner = true
  limit 1;

  select owner_id into v_ws_owner_id
  from public.workspaces
  where id = p_workspace_id;

  if v_owner_role_id is not null and v_ws_owner_id is not null then
    insert into public.review_member_roles (workspace_id, user_id, role_id, assigned_by)
    values (p_workspace_id, v_ws_owner_id, v_owner_role_id, v_ws_owner_id)
    on conflict (workspace_id, user_id) do nothing;
  end if;
end;
$$;

revoke all on function public.seed_default_review_roles(uuid) from public, anon, authenticated;
grant execute on function public.seed_default_review_roles(uuid) to service_role;

-- 6. Backfill default presets for existing workspaces with Review projects or Review customers
do $$
declare
  v_ws uuid;
begin
  for v_ws in
    select distinct rp.workspace_id from public.review_projects rp where rp.workspace_id is not null
    union
    select distinct p.workspace_id
    from public.review_customers rc
    join public.profiles p on p.id = rc.user_id
    where p.workspace_id is not null
  loop
    perform public.seed_default_review_roles(v_ws);
  end loop;
end;
$$;
