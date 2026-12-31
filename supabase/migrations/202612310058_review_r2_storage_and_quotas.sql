-- =============================================================================
-- Migration 058: Phase 02 — Cloudflare R2 Direct Uploads, R2 Voice Notes &
-- Per-Workspace Storage Quotas / Retention
-- Strictly additive & idempotent. Zero changes to Music/Phase 01 tables.
-- =============================================================================

-- 1. public.review_storage_objects (per-workspace R2 object & quota ledger)
create table if not exists public.review_storage_objects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid references public.review_projects(id) on delete set null,
  version_id uuid references public.review_versions(id) on delete set null,
  comment_id uuid references public.review_comments(id) on delete set null,
  object_key text not null unique,
  asset_kind text not null check (asset_kind in ('video', 'voice_note')),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  status text not null default 'uploading' check (status in ('uploading', 'ready', 'deleted')),
  expires_at timestamptz,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_review_storage_objects_ws_status
  on public.review_storage_objects (workspace_id, status);

create index if not exists idx_review_storage_objects_expires_ready
  on public.review_storage_objects (expires_at)
  where status = 'ready' and expires_at is not null;

create index if not exists idx_review_storage_objects_project_id
  on public.review_storage_objects (project_id)
  where project_id is not null;

create index if not exists idx_review_storage_objects_version_id
  on public.review_storage_objects (version_id)
  where version_id is not null;

create index if not exists idx_review_storage_objects_comment_id
  on public.review_storage_objects (comment_id)
  where comment_id is not null;

alter table public.review_storage_objects enable row level security;

revoke all on table public.review_storage_objects from public, anon, authenticated;
grant select on table public.review_storage_objects to authenticated;
grant all on table public.review_storage_objects to service_role;

drop policy if exists review_storage_objects_ws_select on public.review_storage_objects;
create policy review_storage_objects_ws_select
  on public.review_storage_objects
  for select
  to authenticated
  using (
    workspace_id = (select public.my_workspace_id())
    or (select public.is_workspace_owner(workspace_id))
    or (select public.is_wedhub_admin())
  );

-- 2. Additive R2 metadata columns on public.review_versions
alter table public.review_versions
  add column if not exists storage_provider text
    check (storage_provider is null or storage_provider in ('r2', 'external_link')),
  add column if not exists r2_object_key text,
  add column if not exists file_size_bytes bigint
    check (file_size_bytes is null or file_size_bytes >= 0),
  add column if not exists expires_at timestamptz;

-- 3. Additive R2 voice-note metadata columns on public.review_comments
alter table public.review_comments
  add column if not exists voice_r2_key text,
  add column if not exists voice_size_bytes bigint
    check (voice_size_bytes is null or voice_size_bytes >= 0);
