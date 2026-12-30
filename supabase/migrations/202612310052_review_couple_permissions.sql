-- =============================================================================
-- Migration 052: Review Couple Comment Permissions & guest_token Self-Edit/Delete
--
-- Strictly additive & idempotent. Review tables ONLY:
--   public.review_comments (column guest_token, guard trigger, DELETE RLS).
-- Zero changes to any Phase 01 table or RPC.
-- =============================================================================

-- 1. Nullable per-browser token for couple/guest self-edit/delete (never returned publicly)
alter table public.review_comments
  add column if not exists guest_token text;

-- 2. Harden UPDATE guard:
--    * Keep identity columns immutable, including guest_token.
--    * Block studio members (non-service callers) from editing body/timecode/range
--      on couple/guest comments (author_user_id IS NULL or author_type = 'guest'
--      or author_role in ('couple', 'client', 'guest')).
--    * Studio members can still toggle resolved / resolved_at / resolved_by.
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
  v_can_edit boolean := false;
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
     or new.voice_note_url is distinct from old.voice_note_url
     or new.guest_token is distinct from old.guest_token then
    raise exception 'Review comment identity columns cannot be modified.' using errcode = '42501';
  end if;

  if new.body is distinct from old.body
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

    v_can_edit := (
      (old.author_user_id is not null and v_uid is not null and old.author_user_id = v_uid)
      or public.is_workspace_owner(old.workspace_id)
      or (
        public.my_workspace_id() = old.workspace_id
        and public.my_role() in ('studio_admin', 'individual_editor')
      )
      or public.is_wedhub_admin()
    );

    if not v_can_edit then
      raise exception 'Only the comment author or a studio admin can edit comment text.' using errcode = '42501';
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

-- 3. Block studio members from deleting couple/guest comments via RLS.
--    Couple self-delete goes strictly through service_role API validating PIN + guest_token.
drop policy if exists review_comments_ws_delete on public.review_comments;
create policy review_comments_ws_delete on public.review_comments
  for delete to authenticated
  using (
    author_user_id is not null
    and coalesce(author_type, '') <> 'guest'
    and coalesce(author_role, '') not in ('couple', 'client', 'guest')
    and (
      (
        workspace_id = (select public.my_workspace_id())
        and (
          author_user_id = (select auth.uid())
          or (select public.is_workspace_owner(workspace_id))
          or (select public.my_role()) in ('studio_admin', 'individual_editor')
          or (select public.is_wedhub_admin())
        )
      )
      or (
        (select public.review_is_project_collaborator(project_id))
        and author_user_id = (select auth.uid())
      )
    )
  );
