-- =============================================================================
-- Migration 057: Phase 02 — RBAC Lockdown, Recall from Couple & Full Lifecycle
-- Activity Log Events.
-- Strictly additive & idempotent. Zero changes to Music/Phase 01 tables.
-- =============================================================================

-- 1. Expand review_activity_log.event_type check constraint to include
--    deliverable_created and recalled_from_couple.
do $$
declare
  v_conname text;
begin
  for v_conname in
    select conname
    from pg_constraint
    where conrelid = 'public.review_activity_log'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%event_type%'
  loop
    execute format('alter table public.review_activity_log drop constraint if exists %I', v_conname);
  end loop;
end;
$$;

alter table public.review_activity_log
  add constraint review_activity_log_event_type_check
  check (
    event_type in (
      'deliverable_created',
      'version_uploaded',
      'submitted_for_qc',
      'promoted_to_couple_draft',
      'recalled_from_couple',
      'couple_viewed',
      'couple_requested_changes',
      'couple_approved_cut',
      'feedback_closed',
      'feedback_reopened',
      'pin_changed',
      'role_changed'
    )
  );

-- 2. Block direct client-side (role = authenticated) UPDATEs to approval &
--    status columns on public.review_versions so RBAC cannot be bypassed.
--    service_role (used by server API routes) continues to update freely.
create or replace function public.guard_review_versions_approval_columns_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if new.status is distinct from old.status
      or new.approved_at is distinct from old.approved_at
      or new.approved_by_name is distinct from old.approved_by_name
      or new.approved_for_client_at is distinct from old.approved_for_client_at
      or new.approved_for_couple_by is distinct from old.approved_for_couple_by
      or new.approved_for_couple_by_name is distinct from old.approved_for_couple_by_name
      or new.approved_for_couple_by_role is distinct from old.approved_for_couple_by_role
      or new.approved_for_couple_at is distinct from old.approved_for_couple_at
      or new.couple_signed_off_by_name is distinct from old.couple_signed_off_by_name
      or new.couple_signed_off_at is distinct from old.couple_signed_off_at
    then
      raise exception 'Approval and status changes must go through the server API';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_review_versions_approval_columns_fn() from public, anon, authenticated;

drop trigger if exists trg_guard_review_versions_approval_columns on public.review_versions;
create trigger trg_guard_review_versions_approval_columns
  before update on public.review_versions
  for each row execute function public.guard_review_versions_approval_columns_fn();
