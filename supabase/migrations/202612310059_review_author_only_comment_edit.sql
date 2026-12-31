-- =============================================================================
-- Migration 059: Strict Author-Only Comment Editing
--
-- Strictly additive & idempotent. Review tables ONLY:
--   public.review_comments (guard trigger function).
-- Zero changes to any Phase 01 table or RPC.
--
-- Policy enforced at database level:
--   * Only the original author (old.author_user_id = auth.uid()) may edit
--     body, voice_note_transcript, transcript_en, timecode_seconds, or
--     end_time_seconds on a non-locked comment.
--   * Workspace owners, studio_admin, individual_editor, and wedhub_admin
--     cannot edit another user's comment text or transcripts.
--   * Couple/guest comments remain uneditable by studio members (edits go
--     strictly through service_role API validating PIN + guest_token).
--   * Authorized workspace members can still update resolved / resolved_at /
--     resolved_by on any comment in their workspace.
-- =============================================================================

create or replace function public.guard_review_comment_update_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_is_service boolean := (
    coalesce(
      nullif(current_setting('request.jwt.claim.role', true), ''),
      case
        when pg_catalog.left(pg_catalog.btrim(coalesce(current_setting('request.jwt.claims', true), '')), 1) = '{'
          then (current_setting('request.jwt.claims', true)::jsonb ->> 'role')
        else ''
      end,
      ''
    ) = 'service_role'
  );
  v_is_couple_comment boolean := false;
begin
  if v_is_service then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.workspace_id is distinct from old.workspace_id
     or new.project_id is distinct from old.project_id
     or new.version_id is distinct from old.version_id
     or new.parent_id is distinct from old.parent_id
     or new.short_code is distinct from old.short_code
     or new.author_user_id is distinct from old.author_user_id
     or new.author_type is distinct from old.author_type
     or new.author_name is distinct from old.author_name
     or new.guest_name is distinct from old.guest_name
     or new.guest_email is distinct from old.guest_email
     or new.voice_note_url is distinct from old.voice_note_url
     or new.guest_token is distinct from old.guest_token then
    raise exception 'Review comment identity columns cannot be modified.' using errcode = '42501';
  end if;

  if new.body is distinct from old.body
     or new.voice_note_transcript is distinct from old.voice_note_transcript
     or new.transcript_en is distinct from old.transcript_en
     or new.timecode_seconds is distinct from old.timecode_seconds
     or new.end_time_seconds is distinct from old.end_time_seconds then
    if old.is_locked then
      raise exception 'Locked review comments cannot be edited.' using errcode = '42501';
    end if;

    v_is_couple_comment := (
      old.author_user_id is null
      or coalesce(old.author_type, '') = 'guest'
      or coalesce(old.author_role, '') in ('couple', 'client', 'guest')
    );

    if v_is_couple_comment then
      raise exception 'Couple comments cannot be edited by studio members.' using errcode = '42501';
    end if;

    if v_uid is null or old.author_user_id is distinct from v_uid then
      raise exception 'Only the comment author can edit comment text.' using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.guard_review_comment_update_fn() from public, anon, authenticated;

drop trigger if exists trg_guard_review_comment_update on public.review_comments;
create trigger trg_guard_review_comment_update
  before update on public.review_comments
  for each row execute function public.guard_review_comment_update_fn();
