-- =============================================================================
-- Migration 060: Fix review_versions DELETE blocked by review_activity_log trigger
--
-- Root cause:
--   review_activity_log.review_activity_log_version_id_fkey is ON DELETE SET NULL.
--   trg_review_activity_log_immutable unconditionally blocked ALL UPDATEs, so
--   deleting a review_versions row with existing activity entries failed AFTER
--   R2 object deletion, leaving zombie version rows in Postgres.
--
-- Fix:
--   1. Allow UPDATE on review_activity_log STRICTLY when old.version_id is not
--      null, new.version_id is null, and every other column is unchanged
--      (ON DELETE SET NULL FK cascade only). All log fields stay immutable and
--      DELETE stays strictly blocked.
--   2. Add 'version_deleted' to review_activity_log_event_type_check.
--
-- Strictly additive & idempotent. Review tables ONLY. Zero Phase 01 changes.
-- =============================================================================

create or replace function public.prevent_review_activity_log_mutation_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and old.version_id is not null
     and new.version_id is null
     and new.id is not distinct from old.id
     and new.workspace_id is not distinct from old.workspace_id
     and new.project_id is not distinct from old.project_id
     and new.event_type is not distinct from old.event_type
     and new.actor_type is not distinct from old.actor_type
     and new.actor_id is not distinct from old.actor_id
     and new.actor_name is not distinct from old.actor_name
     and new.actor_role is not distinct from old.actor_role
     and new.metadata is not distinct from old.metadata
     and new.created_at is not distinct from old.created_at then
    return new;
  end if;

  raise exception 'review_activity_log is append-only; % is not permitted', tg_op;
end;
$$;

revoke all on function public.prevent_review_activity_log_mutation_fn() from public, anon, authenticated;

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
      'version_deleted',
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
