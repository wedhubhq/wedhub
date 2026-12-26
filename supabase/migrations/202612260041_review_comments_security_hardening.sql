-- =============================================================================
-- Migration 041: Review comments security hardening (REV-01, REV-02, REV-04)
-- Strictly additive.
--   * REV-01: Enforce voice_note_url workspace_id/project_id prefix CHECK constraint.
--   * REV-04: Lock review_comments identity columns, prevent body edits on locked
--             comments, and restrict body edits to the original author while still
--             allowing workspace members to toggle resolved / resolved_at / resolved_by.
--   * REV-02: Drop music.wedhubhq.com from review_site_settings.nav_links default
--             and clean up the default global row when manually_edited = false.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. REV-01: Scope voice_note_url strictly to workspace_id/project_id/
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.review_comments'::regclass
      and conname = 'review_comments_voice_note_url_scope_check'
  ) then
    alter table public.review_comments
      add constraint review_comments_voice_note_url_scope_check check (
        voice_note_url = ''
        or (
          pg_catalog.strpos(voice_note_url, '..') = 0
          and pg_catalog.split_part(voice_note_url, '/', 1) = workspace_id::text
          and pg_catalog.split_part(voice_note_url, '/', 2) = project_id::text
        )
      );
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2. REV-04: Guard review_comments updates
-- -----------------------------------------------------------------------------

create or replace function public.guard_review_comment_update_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if new.id is distinct from old.id
     or new.workspace_id is distinct from old.workspace_id
     or new.project_id is distinct from old.project_id
     or new.version_id is distinct from old.version_id
     or new.parent_id is distinct from old.parent_id
     or new.short_code is distinct from old.short_code
     or new.author_user_id is distinct from old.author_user_id
     or new.author_type is distinct from old.author_type
     or new.voice_note_url is distinct from old.voice_note_url then
    raise exception 'Review comment identity columns cannot be modified.' using errcode = '42501';
  end if;

  if new.body is distinct from old.body then
    if old.is_locked then
      raise exception 'Locked review comments cannot be edited.' using errcode = '42501';
    end if;
    if old.author_user_id is null or v_uid is null or old.author_user_id <> v_uid then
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

-- -----------------------------------------------------------------------------
-- 3. REV-02: Remove music.wedhubhq.com from review_site_settings.nav_links default
-- -----------------------------------------------------------------------------

do $$
begin
  if to_regclass('public.review_site_settings') is not null then
    alter table public.review_site_settings
      alter column nav_links set default '[{"label":"Projects","href":"/","visible":true,"external":false}]'::jsonb;

    update public.review_site_settings
    set nav_links = coalesce(
      (
        select jsonb_agg(item)
        from jsonb_array_elements(nav_links) as item
        where lower(coalesce(item->>'href', '')) not like '%music.wedhubhq.com%'
      ),
      '[{"label":"Projects","href":"/","visible":true,"external":false}]'::jsonb
    )
    where id = 'global'
      and manually_edited = false
      and nav_links::text ilike '%music.wedhubhq.com%';
  end if;
end $$;
