-- 202701010063_review_project_delete_activity_fk_fix.sql
-- Review-only additive migration:
--   Fix deliverable/couple/client deletion failing with "review_activity_log is append-only; DELETE is not permitted"
--   by switching review_activity_log_project_id_fkey to ON DELETE SET NULL, allowing ONLY NULL-ing FK cascades
--   for project_id / version_id in prevent_review_activity_log_mutation_fn(), and adding 'deliverable_deleted'.

alter table public.review_activity_log
  drop constraint if exists review_activity_log_project_id_fkey;

alter table public.review_activity_log
  add constraint review_activity_log_project_id_fkey
  foreign key (project_id)
  references public.review_projects(id)
  on delete set null;

create or replace function public.prevent_review_activity_log_mutation_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and ((old.version_id is not null and new.version_id is null) or (old.project_id is not null and new.project_id is null))
     and (new.version_id is null or new.version_id is not distinct from old.version_id)
     and (new.project_id is null or new.project_id is not distinct from old.project_id)
     and new.id is not distinct from old.id
     and new.workspace_id is not distinct from old.workspace_id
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

alter table public.review_activity_log
  drop constraint if exists review_activity_log_event_type_check;

alter table public.review_activity_log
  add constraint review_activity_log_event_type_check
  check (
    event_type = any (
      array[
        'deliverable_created'::text,
        'deliverable_deleted'::text,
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
