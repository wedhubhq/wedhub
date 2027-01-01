-- 202701010062_review_couple_deleted_activity.sql
-- Review-only additive migration: allow 'couple_deleted' event_type in public.review_activity_log.

alter table public.review_activity_log
  drop constraint if exists review_activity_log_event_type_check;

alter table public.review_activity_log
  add constraint review_activity_log_event_type_check
  check (
    event_type = any (
      array[
        'deliverable_created'::text,
        'version_uploaded'::text,
        'version_deleted'::text,
        'client_deleted'::text,
        'couple_deleted'::text,
        'submitted_for_qc'::text,
        'promoted_to_couple_draft'::text,
        'recalled_from_couple'::text,
        'couple_viewed'::text,
        'couple_requested_changes'::text,
        'couple_approved_cut'::text,
        'feedback_closed'::text,
        'feedback_reopened'::text,
        'pin_changed'::text,
        'role_changed'::text
      ]
    )
  );
