-- =============================================================================
-- Migration 054: Phase 02 — Independent Review Site Settings tables
-- Tables: public.review_feedback, public.review_coupons, public.review_coupon_redemptions
-- Strictly additive & idempotent. Zero changes to Music/Phase 01 tables.
-- =============================================================================

-- 1. public.review_feedback
create table if not exists public.review_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  user_name text,
  user_email text,
  plan_label text,
  page_route text,
  message text not null check (char_length(btrim(message)) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index if not exists idx_review_feedback_created_at
  on public.review_feedback (created_at desc);

create index if not exists idx_review_feedback_user_id
  on public.review_feedback (user_id)
  where user_id is not null;

alter table public.review_feedback enable row level security;

revoke all on table public.review_feedback from public, anon;
grant select, insert, delete on table public.review_feedback to authenticated;
grant all on table public.review_feedback to service_role;

drop policy if exists review_feedback_insert_own on public.review_feedback;
create policy review_feedback_insert_own
  on public.review_feedback
  for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists review_feedback_admin_select on public.review_feedback;
create policy review_feedback_admin_select
  on public.review_feedback
  for select
  to authenticated
  using ((select public.is_review_site_admin()));

drop policy if exists review_feedback_admin_delete on public.review_feedback;
create policy review_feedback_admin_delete
  on public.review_feedback
  for delete
  to authenticated
  using ((select public.is_review_site_admin()));

-- 2. public.review_coupons
create table if not exists public.review_coupons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code = upper(btrim(code)) and code ~ '^[A-Z0-9_-]{3,40}$'),
  plan_key text not null check (plan_key in ('freelancer_pro', 'studio_pro')),
  max_redemptions integer not null default 1 check (max_redemptions > 0 and max_redemptions <= 10000),
  redeemed_count integer not null default 0 check (redeemed_count >= 0),
  duration_days integer not null default 30 check (duration_days > 0 and duration_days <= 3650),
  note text,
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_review_coupons_created_at
  on public.review_coupons (created_at desc);

create index if not exists idx_review_coupons_created_by
  on public.review_coupons (created_by)
  where created_by is not null;

alter table public.review_coupons enable row level security;

revoke all on table public.review_coupons from public, anon;
grant select, insert, update, delete on table public.review_coupons to authenticated;
grant all on table public.review_coupons to service_role;

drop policy if exists review_coupons_admin_all on public.review_coupons;
create policy review_coupons_admin_all
  on public.review_coupons
  for all
  to authenticated
  using ((select public.is_review_site_admin()))
  with check ((select public.is_review_site_admin()));

-- 3. public.review_coupon_redemptions
create table if not exists public.review_coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  coupon_id uuid not null references public.review_coupons(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  user_name text,
  user_email text,
  redeemed_at timestamptz not null default now(),
  expires_at timestamptz
);

create index if not exists idx_review_coupon_redemptions_coupon_redeemed
  on public.review_coupon_redemptions (coupon_id, redeemed_at desc);

create index if not exists idx_review_coupon_redemptions_user_id
  on public.review_coupon_redemptions (user_id)
  where user_id is not null;

alter table public.review_coupon_redemptions enable row level security;

revoke all on table public.review_coupon_redemptions from public, anon;
grant select, insert, update, delete on table public.review_coupon_redemptions to authenticated;
grant all on table public.review_coupon_redemptions to service_role;

drop policy if exists review_coupon_redemptions_admin_all on public.review_coupon_redemptions;
create policy review_coupon_redemptions_admin_all
  on public.review_coupon_redemptions
  for all
  to authenticated
  using ((select public.is_review_site_admin()))
  with check ((select public.is_review_site_admin()));
