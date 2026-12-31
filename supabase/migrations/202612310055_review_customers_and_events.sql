-- =============================================================================
-- Migration 055: Phase 02 — Review-only Customers & Customer Events tables
-- Tables: public.review_customers, public.review_customer_events
-- Strictly additive & idempotent. Zero changes to Music/Phase 01 tables.
-- =============================================================================

-- 1. public.review_customers
create table if not exists public.review_customers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete set null,
  email text not null,
  display_name text,
  workspace_name text,
  status text not null default 'active' check (status in ('active', 'deleted')),
  plan_key text not null default 'freelancer_basic' check (plan_key in ('freelancer_basic', 'freelancer_pro', 'studio_pro')),
  billing_cycle text not null default 'Free' check (billing_cycle in ('Free', 'Monthly', 'Yearly', 'Beta')),
  first_registered_site text not null default 'review' check (first_registered_site in ('music', 'review')),
  first_review_login_at timestamptz not null default now(),
  last_review_login_at timestamptz not null default now(),
  beta_start_at timestamptz,
  beta_end_at timestamptz,
  coupon_code text,
  last_plan_label text,
  last_plan_ended_at timestamptz,
  total_paid_inr numeric not null default 0 check (total_paid_inr >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_review_customers_last_login
  on public.review_customers (last_review_login_at desc);

create index if not exists idx_review_customers_email_lower
  on public.review_customers (lower(email));

create index if not exists idx_review_customers_status
  on public.review_customers (status);

create index if not exists idx_review_customers_plan_key
  on public.review_customers (plan_key);

create index if not exists idx_review_customers_origin
  on public.review_customers (first_registered_site);

drop trigger if exists trg_review_customers_updated_at on public.review_customers;
create trigger trg_review_customers_updated_at
  before update on public.review_customers
  for each row execute function public.set_review_updated_at_fn();

alter table public.review_customers enable row level security;

revoke all on table public.review_customers from public, anon;
grant select, insert, update, delete on table public.review_customers to authenticated;
grant all on table public.review_customers to service_role;

drop policy if exists review_customers_admin_all on public.review_customers;
create policy review_customers_admin_all
  on public.review_customers
  for all
  to authenticated
  using ((select public.is_review_site_admin()))
  with check ((select public.is_review_site_admin()));

-- 2. public.review_customer_events
create table if not exists public.review_customer_events (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.review_customers(id) on delete cascade,
  event_type text not null check (event_type in ('payment', 'plan_change', 'beta_grant', 'coupon_redeemed', 'note', 'account_deleted')),
  title text not null check (char_length(btrim(title)) between 1 and 180),
  amount_inr numeric not null default 0,
  plan_label text,
  note text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_review_customer_events_customer_created
  on public.review_customer_events (customer_id, created_at desc);

create index if not exists idx_review_customer_events_created_by
  on public.review_customer_events (created_by)
  where created_by is not null;

alter table public.review_customer_events enable row level security;

revoke all on table public.review_customer_events from public, anon;
grant select, insert, update, delete on table public.review_customer_events to authenticated;
grant all on table public.review_customer_events to service_role;

drop policy if exists review_customer_events_admin_all on public.review_customer_events;
create policy review_customer_events_admin_all
  on public.review_customer_events
  for all
  to authenticated
  using ((select public.is_review_site_admin()))
  with check ((select public.is_review_site_admin()));

-- 3. Smart Backfill: ONLY users with actual Review activity or in Review admin allowlist.
--    Music-only users are NEVER backfilled.
with activity as (
  select owner_id as user_id, min(created_at) as first_at, max(created_at) as last_at
  from public.review_projects
  where owner_id is not null
  group by owner_id

  union all

  select uploaded_by as user_id, min(created_at) as first_at, max(created_at) as last_at
  from public.review_versions
  where uploaded_by is not null
  group by uploaded_by

  union all

  select author_user_id as user_id, min(created_at) as first_at, max(created_at) as last_at
  from public.review_comments
  where author_user_id is not null
  group by author_user_id

  union all

  select user_id, min(created_at) as first_at, max(created_at) as last_at
  from public.review_feedback
  where user_id is not null
  group by user_id

  union all

  select u.id as user_id, now() as first_at, now() as last_at
  from auth.users u
  join public.review_site_settings s on s.id = 'global'
  where lower(coalesce(u.email, '')) = any (
    select lower(btrim(e))
    from unnest(coalesce(s.admin_allowlist_emails, array[]::text[])) as e
    where btrim(e) <> ''
  )
),
review_users as (
  select
    user_id,
    min(first_at) as first_review_at,
    max(last_at) as last_review_at
  from activity
  group by user_id
)
insert into public.review_customers (
  user_id,
  email,
  display_name,
  workspace_name,
  status,
  plan_key,
  billing_cycle,
  first_registered_site,
  first_review_login_at,
  last_review_login_at
)
select
  u.id,
  lower(u.email),
  nullif(btrim(coalesce(p.name, '')), ''),
  nullif(btrim(coalesce(w.name, '')), ''),
  'active',
  case
    when lower(coalesce(w.plan, p.plan, '')) in ('studio_paid', 'studio_pro', 'studio_trial') then 'studio_pro'
    when lower(coalesce(w.plan, p.plan, '')) in ('individual_paid', 'individual_pro', 'freelancer_pro') then 'freelancer_pro'
    else 'freelancer_basic'
  end,
  case
    when lower(coalesce(w.billing_cycle, p.billing_cycle, '')) in ('annual', 'yearly') then 'Yearly'
    when lower(coalesce(w.billing_cycle, p.billing_cycle, '')) = 'monthly' then 'Monthly'
    when lower(coalesce(w.billing_cycle, p.billing_cycle, '')) = 'beta' then 'Beta'
    else 'Free'
  end,
  case
    when u.created_at < ru.first_review_at - interval '2 minutes' then 'music'
    else 'review'
  end,
  ru.first_review_at,
  ru.last_review_at
from review_users ru
join auth.users u on u.id = ru.user_id
left join public.profiles p on p.id = u.id
left join public.workspaces w on w.id = p.workspace_id
on conflict (user_id) do nothing;
