-- =============================================================================
-- Migration 037: Phase 02 — review_site_settings (dedicated Review Admin Control)
-- Strictly additive & LOCAL ONLY until explicitly approved for production push.
-- Zero ALTER / UPDATE / DROP statements on app_config or any Phase 01 tables.
-- =============================================================================

-- Ensure updated_at trigger helper exists if this migration is run standalone
create or replace function public.set_review_updated_at_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;

-- 1. Single-row settings table for review.wedhubhq.com
create table if not exists public.review_site_settings (
  id text primary key default 'global' check (id = 'global'),
  site_title text not null default 'WedHub Review',
  tagline text not null default 'Calm, timecoded wedding film review.',
  hero_heading text not null default 'Review wedding films without scattered feedback.',
  hero_subheading text not null default 'Share cuts via unlisted links or studio uploads, capture exact timecode notes, and track final approvals with couples.',
  nav_links jsonb not null default '[{"label":"Projects","href":"/","visible":true,"external":false},{"label":"WedHub Music","href":"https://music.wedhubhq.com","visible":true,"external":true}]'::jsonb,
  featured_sections jsonb not null default '[{"id":"awaiting_review","title":"Awaiting Review","visible":true},{"id":"recent","title":"Recent Cuts","visible":true},{"id":"approved","title":"Approved Finals","visible":true}]'::jsonb,
  visibility_toggles jsonb not null default '{"showLandingHero":true,"showRecentShelf":true,"showFeaturedShelf":true,"showStatusFilters":true,"showGuestApprovalButton":true,"showDirectUploadBadge":true}'::jsonb,
  feature_flags jsonb not null default '{"freeMaxProjects":3,"freeMaxVersionsPerProject":2,"paidDirectUploadEnabled":false,"paidCouplePortalPinReuse":true,"paidCustomBranding":true,"requirePinForGuests":false}'::jsonb,
  logo_url text not null default '',
  favicon_url text not null default '',
  og_image_url text not null default '',
  admin_allowlist_emails text[] not null default array['wedhubhq@gmail.com', 'paritosh@wedhub.in']::text[],
  manually_edited boolean not null default false,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.review_site_settings (id)
values ('global')
on conflict (id) do nothing;

create index if not exists idx_review_site_settings_updated_by
  on public.review_site_settings (updated_by)
  where updated_by is not null;

drop trigger if exists trg_review_site_settings_updated_at on public.review_site_settings;
create trigger trg_review_site_settings_updated_at
  before update on public.review_site_settings
  for each row execute function public.set_review_updated_at_fn();

-- 2. Strict admin helper: requires BOTH wedhub_admin role AND explicit allowlist email match
create or replace function public.is_review_site_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and public.is_wedhub_admin()
    and exists (
      select 1
      from auth.users u
      join public.review_site_settings s on s.id = 'global'
      where u.id = auth.uid()
        and lower(coalesce(u.email, '')) = any (
          select lower(btrim(e))
          from unnest(coalesce(s.admin_allowlist_emails, array[]::text[])) as e
          where btrim(e) <> ''
        )
    );
$$;

revoke all on function public.is_review_site_admin() from public, anon;
grant execute on function public.is_review_site_admin() to authenticated, service_role;

-- 3. Public non-sensitive settings RPC (NEVER exposes admin_allowlist_emails)
create or replace function public.get_public_review_site_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'site_title', s.site_title,
    'tagline', s.tagline,
    'hero_heading', s.hero_heading,
    'hero_subheading', s.hero_subheading,
    'nav_links', s.nav_links,
    'featured_sections', s.featured_sections,
    'visibility_toggles', s.visibility_toggles,
    'feature_flags', s.feature_flags,
    'logo_url', s.logo_url,
    'favicon_url', s.favicon_url,
    'og_image_url', s.og_image_url,
    'updated_at', s.updated_at
  )
  from public.review_site_settings s
  where s.id = 'global'
  limit 1;
$$;

revoke all on function public.get_public_review_site_settings() from public;
grant execute on function public.get_public_review_site_settings() to anon, authenticated, service_role;

-- 4. Row-Level Security & Grants
alter table public.review_site_settings enable row level security;

revoke all on public.review_site_settings from public, anon;
grant select, insert, update, delete on public.review_site_settings to authenticated;
grant all on public.review_site_settings to service_role;

create policy review_site_settings_admin_select on public.review_site_settings
  for select to authenticated
  using ((select public.is_review_site_admin()));

create policy review_site_settings_admin_insert on public.review_site_settings
  for insert to authenticated
  with check ((select public.is_review_site_admin()));

create policy review_site_settings_admin_update on public.review_site_settings
  for update to authenticated
  using ((select public.is_review_site_admin()))
  with check ((select public.is_review_site_admin()));

create policy review_site_settings_admin_delete on public.review_site_settings
  for delete to authenticated
  using ((select public.is_review_site_admin()));

-- 5. Storage bucket for review branding assets (safe guard when storage schema is absent in unit tests)
do $$
begin
  if exists (
    select 1 from pg_catalog.pg_tables
    where schemaname = 'storage' and tablename = 'buckets'
  ) then
    insert into storage.buckets (id, name, public)
    values ('review-assets', 'review-assets', true)
    on conflict (id) do nothing;

    if exists (
      select 1 from pg_catalog.pg_tables
      where schemaname = 'storage' and tablename = 'objects'
    ) then
      drop policy if exists "review_assets_public_read" on storage.objects;
      create policy "review_assets_public_read" on storage.objects
        for select using (bucket_id = 'review-assets');

      drop policy if exists "review_assets_admin_insert" on storage.objects;
      create policy "review_assets_admin_insert" on storage.objects
        for insert to authenticated
        with check (bucket_id = 'review-assets' and (select public.is_review_site_admin()));

      drop policy if exists "review_assets_admin_update" on storage.objects;
      create policy "review_assets_admin_update" on storage.objects
        for update to authenticated
        using (bucket_id = 'review-assets' and (select public.is_review_site_admin()))
        with check (bucket_id = 'review-assets' and (select public.is_review_site_admin()));

      drop policy if exists "review_assets_admin_delete" on storage.objects;
      create policy "review_assets_admin_delete" on storage.objects
        for delete to authenticated
        using (bucket_id = 'review-assets' and (select public.is_review_site_admin()));
    end if;
  end if;
end $$;
