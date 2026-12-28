-- Customer Plan History Schema, Append-Only Billing Ledger, Non-Destructive Downgrade Guards,
-- Beta-End Dismissal, and Admin Customer History RPCs (additive & idempotent).
-- Internal DB plan keys stay intact: individual_free, individual_paid, studio_trial, studio_paid.

-- 1. Account milestones & entitlement snapshot on public.profiles
alter table public.profiles
  add column if not exists joined_at timestamptz default now(),
  add column if not exists beta_started_at timestamptz,
  add column if not exists beta_ended_at timestamptz,
  add column if not exists beta_code_used text not null default '',
  add column if not exists beta_feedback_submitted boolean not null default false,
  add column if not exists beta_ended_modal_dismissed_at timestamptz,
  add column if not exists current_plan text not null default 'individual_free',
  add column if not exists billing_cycle text not null default 'free',
  add column if not exists plan_started_at timestamptz,
  add column if not exists plan_status text not null default 'active',
  add column if not exists extra_seats integer not null default 0,
  add column if not exists last_plan_name text,
  add column if not exists last_plan_ended_at timestamptz;

alter table public.profiles
  drop constraint if exists profiles_billing_cycle_check,
  drop constraint if exists profiles_plan_status_check,
  drop constraint if exists profiles_extra_seats_check;

alter table public.profiles
  add constraint profiles_billing_cycle_check
    check (billing_cycle in ('free', 'beta', 'monthly', 'annual')),
  add constraint profiles_plan_status_check
    check (plan_status in ('active', 'grace_period', 'expired', 'cancelled')),
  add constraint profiles_extra_seats_check
    check (extra_seats >= 0);

-- 2. Entitlement & grace-period snapshot on public.workspaces
alter table public.workspaces
  add column if not exists billing_cycle text not null default 'free',
  add column if not exists plan_started_at timestamptz,
  add column if not exists plan_status text not null default 'active',
  add column if not exists extra_seats integer not null default 0,
  add column if not exists last_plan_name text,
  add column if not exists last_plan_ended_at timestamptz,
  add column if not exists grace_period_ends_at timestamptz;

alter table public.workspaces
  drop constraint if exists workspaces_billing_cycle_check,
  drop constraint if exists workspaces_plan_status_check,
  drop constraint if exists workspaces_extra_seats_check;

alter table public.workspaces
  add constraint workspaces_billing_cycle_check
    check (billing_cycle in ('free', 'beta', 'monthly', 'annual')),
  add constraint workspaces_plan_status_check
    check (plan_status in ('active', 'grace_period', 'expired', 'cancelled')),
  add constraint workspaces_extra_seats_check
    check (extra_seats >= 0);

-- 3. Append-only billing & plan ledger
create table if not exists public.billing_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete set null,
  event_type text not null check (event_type in (
    'beta_started',
    'beta_ended',
    'code_redeemed',
    'payment_succeeded',
    'payment_failed',
    'refund',
    'manual_extension',
    'downgraded',
    'upgraded'
  )),
  plan text not null default 'individual_free',
  billing_cycle text not null default 'free' check (billing_cycle in ('free', 'beta', 'monthly', 'annual')),
  amount_inr numeric(12, 2),
  currency text not null default 'INR',
  payment_method_type text check (
    payment_method_type is null
    or payment_method_type in ('upi', 'card', 'netbanking', 'manual_transfer', 'coupon', 'beta', 'admin_grant')
  ),
  gateway_payment_id text,
  discount_code text,
  admin_note text,
  created_at timestamptz not null default now()
);

create index if not exists idx_billing_events_user_created
  on public.billing_events (user_id, created_at desc);

create index if not exists idx_billing_events_workspace_created
  on public.billing_events (workspace_id, created_at desc)
  where workspace_id is not null;

create index if not exists idx_billing_events_type_created
  on public.billing_events (event_type, created_at desc);

alter table public.billing_events enable row level security;

revoke all on table public.billing_events from public, anon;
revoke insert, update, delete, truncate on table public.billing_events from authenticated;
grant select on table public.billing_events to authenticated;
grant all on table public.billing_events to service_role;

drop policy if exists billing_events_own_or_admin_select on public.billing_events;
create policy billing_events_own_or_admin_select
  on public.billing_events
  for select
  to authenticated
  using (user_id = (select auth.uid()) or public.is_wedhub_admin());

create or replace function public.prevent_billing_events_mutation_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'billing_events is append-only and cannot be updated.' using errcode = '42501';
end;
$$;

drop trigger if exists trg_billing_events_immutable on public.billing_events;
create trigger trg_billing_events_immutable
  before update on public.billing_events
  for each row
  execute function public.prevent_billing_events_mutation_fn();

-- 4. Private display-label helper
create or replace function public._plan_display_label(p_plan text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_plan in ('studio_paid', 'studio_trial') then 'Studio Pro'
    when p_plan = 'individual_paid' then 'Solo (Pro)'
    else 'Solo (Basic)'
  end;
$$;

revoke all on function public._plan_display_label(text) from public, anon, authenticated;

-- 5. Harden column-guard triggers on profiles & workspaces
create or replace function public.guard_profile_sensitive_columns_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('wedhub.trusted_rpc', true) = 'true' or auth.uid() is null then
    return new;
  end if;

  if new.role is distinct from old.role
     or new.plan is distinct from old.plan
     or new.current_plan is distinct from old.current_plan
     or new.billing_cycle is distinct from old.billing_cycle
     or new.plan_started_at is distinct from old.plan_started_at
     or new.plan_expires_at is distinct from old.plan_expires_at
     or new.plan_status is distinct from old.plan_status
     or new.extra_seats is distinct from old.extra_seats
     or new.last_plan_name is distinct from old.last_plan_name
     or new.last_plan_ended_at is distinct from old.last_plan_ended_at
     or new.joined_at is distinct from old.joined_at
     or new.beta_started_at is distinct from old.beta_started_at
     or new.beta_ended_at is distinct from old.beta_ended_at
     or new.beta_code_used is distinct from old.beta_code_used
     or new.beta_feedback_submitted is distinct from old.beta_feedback_submitted
     or new.beta_ended_modal_dismissed_at is distinct from old.beta_ended_modal_dismissed_at
     or new.coupon_code_used is distinct from old.coupon_code_used
     or new.previous_plan is distinct from old.previous_plan
     or new.cancelled_pro_at is distinct from old.cancelled_pro_at
     or new.pending_manual_refund is distinct from old.pending_manual_refund
     or new.invoice_refs is distinct from old.invoice_refs
     or new.workspace_id is distinct from old.workspace_id
     or new.needs_onboarding is distinct from old.needs_onboarding then
    raise exception 'Direct modification of role, plan, billing, or workspace is not allowed.' using errcode = '42501';
  end if;

  if old.role = 'studio_editor' and new.agency is distinct from old.agency then
    raise exception 'Only the Studio Owner can update the studio name.' using errcode = '42501';
  end if;

  return new;
end;
$$;

create or replace function public.guard_workspace_sensitive_columns_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('wedhub.trusted_rpc', true) = 'true' or auth.uid() is null then
    return new;
  end if;

  if new.plan is distinct from old.plan
     or new.billing_cycle is distinct from old.billing_cycle
     or new.plan_started_at is distinct from old.plan_started_at
     or new.plan_expires_at is distinct from old.plan_expires_at
     or new.plan_status is distinct from old.plan_status
     or new.extra_seats is distinct from old.extra_seats
     or new.last_plan_name is distinct from old.last_plan_name
     or new.last_plan_ended_at is distinct from old.last_plan_ended_at
     or new.grace_period_ends_at is distinct from old.grace_period_ends_at
     or new.kind is distinct from old.kind
     or new.owner_id is distinct from old.owner_id
     or new.trial_ends_at is distinct from old.trial_ends_at
     or new.billing is distinct from old.billing then
    raise exception 'Direct modification of workspace plan or billing is not allowed.' using errcode = '42501';
  end if;

  return new;
end;
$$;

-- Mark profiles.beta_feedback_submitted = true whenever a user submits feedback
create or replace function public.mark_beta_feedback_submitted_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prev text := current_setting('wedhub.trusted_rpc', true);
begin
  if new.user_id is not null then
    perform set_config('wedhub.trusted_rpc', 'true', true);
    begin
      update public.profiles
      set beta_feedback_submitted = true
      where id = new.user_id
        and beta_feedback_submitted is distinct from true;
    exception when others then
      perform set_config('wedhub.trusted_rpc', coalesce(v_prev, ''), true);
      raise;
    end;
    perform set_config('wedhub.trusted_rpc', coalesce(v_prev, ''), true);
  end if;
  return new;
end;
$$;

do $$
begin
  if to_regclass('public.feedback') is not null then
    drop trigger if exists trg_mark_beta_feedback_submitted on public.feedback;
    create trigger trg_mark_beta_feedback_submitted
      after insert on public.feedback
      for each row
      execute function public.mark_beta_feedback_submitted_fn();
  end if;
end;
$$;

-- 6. Harden non-destructive downgrade triggers
create or replace function public.enforce_free_plan_limits_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_ws_id uuid := nullif(v_row->>'workspace_id', '')::uuid;
  v_pl_id uuid := nullif(v_row->>'playlist_id', '')::uuid;
  v_client_id uuid := nullif(v_row->>'client_id', '')::uuid;
  v_plan text;
  v_plan_exp timestamptz;
  v_pl_scope text;
  v_pl_owner uuid;
  v_count integer;
begin
  if current_setting('wedhub.trusted_rpc', true) = 'true'
     or auth.uid() is null
     or public.is_wedhub_admin() then
    return new;
  end if;

  if tg_table_name = 'playlist_items' and v_pl_id is not null then
    select workspace_id, scope, owner_id into v_ws_id, v_pl_scope, v_pl_owner
    from public.playlists where id = v_pl_id;
  end if;

  if v_ws_id is not null then
    select plan, plan_expires_at into v_plan, v_plan_exp
    from public.workspaces where id = v_ws_id;
  end if;
  if coalesce(v_plan, '') = '' and auth.uid() is not null then
    select plan, plan_expires_at into v_plan, v_plan_exp
    from public.profiles where id = auth.uid();
  end if;

  -- Treat expired paid/trial plans as Solo (Basic) immediately
  if v_plan in ('individual_paid', 'studio_trial', 'studio_paid')
     and v_plan_exp is not null
     and v_plan_exp <= now() then
    v_plan := 'individual_free';
  end if;
  v_plan := coalesce(v_plan, 'individual_free');

  -- Active Studio plans have unlimited clients, couples, playlists, tracks, usage logs, and portals
  if v_plan in ('studio_trial', 'studio_paid') then
    return new;
  end if;

  -- Team playlists & Couple Portals are Studio Pro exclusive
  if tg_table_name = 'playlists' and coalesce(v_row->>'scope', '') = 'shared' then
    raise exception 'Team playlists require a Studio Pro plan.' using errcode = '42501';
  end if;
  if tg_table_name = 'couple_portals' then
    raise exception 'Couple Music Portals are exclusive to Studio Pro. Upgrade to Studio Pro to create or manage portals.' using errcode = '42501';
  end if;

  if v_plan = 'individual_free' then
    if tg_table_name in ('clients', 'couples', 'usage_history') then
      raise exception 'Client song tracking requires Solo (Pro) or Studio Pro.' using errcode = '42501';
    elsif tg_table_name = 'playlists' then
      select count(*) into v_count
      from public.playlists
      where owner_id = nullif(v_row->>'owner_id', '')::uuid
        and scope = 'personal';
      if v_count >= 2 then
        raise exception 'Solo (Basic) allows up to 2 personal playlists. Upgrade to Solo (Pro) for unlimited playlists.' using errcode = '42501';
      end if;
    elsif tg_table_name = 'playlist_items' then
      if coalesce(v_pl_scope, 'personal') = 'shared' then
        raise exception 'Team playlists require a Studio Pro plan.' using errcode = '42501';
      end if;
      select count(*) into v_count
      from public.playlist_items
      where playlist_id = v_pl_id;
      if v_count >= 10 then
        raise exception 'Solo (Basic) allows up to 10 tracks per playlist. Upgrade to Solo (Pro) for unlimited tracks.' using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  -- Solo (Pro): Client Song Tracking up to 3 Clients, max 2 Couples each (6 total)
  if v_plan = 'individual_paid' then
    if tg_table_name = 'clients' then
      select count(*) into v_count from public.clients where workspace_id = v_ws_id;
      if v_count >= 3 then
        raise exception 'Solo (Pro) allows up to 3 Clients for song tracking. Upgrade to Studio Pro for unlimited clients.' using errcode = '42501';
      end if;
    elsif tg_table_name = 'couples' then
      if v_client_id is not null then
        select count(*) into v_count from public.couples where client_id = v_client_id;
        if v_count >= 2 then
          raise exception 'Solo (Pro) allows up to 2 Couples per client. Upgrade to Studio Pro for unlimited.' using errcode = '42501';
        end if;
      end if;
      select count(*) into v_count from public.couples where workspace_id = v_ws_id;
      if v_count >= 6 then
        raise exception 'Solo (Pro) allows up to 6 Couples total. Upgrade to Studio Pro for unlimited.' using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_usage_history_limit on public.usage_history;
create trigger trg_enforce_usage_history_limit
  before insert on public.usage_history
  for each row
  execute function public.enforce_free_plan_limits_fn();

create or replace function public.guard_couple_portal_update_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
  v_ws uuid;
  v_ws_plan text;
  v_ws_exp timestamptz;
begin
  if auth.role() = 'service_role' or public.is_wedhub_admin() then
    return new;
  end if;

  -- Non-destructive downgrade: block non-admin edits when workspace is no longer on active Studio Pro
  select plan, plan_expires_at into v_ws_plan, v_ws_exp
  from public.workspaces
  where id = old.workspace_id;

  if coalesce(v_ws_plan, 'individual_free') not in ('studio_trial', 'studio_paid')
     or (v_ws_exp is not null and v_ws_exp <= now()) then
    raise exception 'This Couple Music Portal is read-only until your Studio Pro plan is reactivated.' using errcode = '42501';
  end if;

  if public.is_workspace_owner(old.workspace_id) then
    return new;
  end if;

  v_role := public.my_role();
  v_ws := public.my_workspace_id();

  if v_ws = old.workspace_id and v_role in ('studio_admin', 'studio_editor') then
    if new.id is distinct from old.id
       or new.workspace_id is distinct from old.workspace_id
       or new.client_id is distinct from old.client_id
       or new.couple_id is distinct from old.couple_id
       or new.client_name is distinct from old.client_name
       or new.slug is distinct from old.slug
       or new.pin_salt is distinct from old.pin_salt
       or new.pin_hash is distinct from old.pin_hash then
      raise exception 'Only the studio owner or platform admin can change portal identity fields.' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id
     or new.workspace_id is distinct from old.workspace_id
     or new.client_id is distinct from old.client_id
     or new.couple_id is distinct from old.couple_id
     or new.client_name is distinct from old.client_name
     or new.catalog_style is distinct from old.catalog_style
     or new.wedding_month is distinct from old.wedding_month
     or new.wedding_year is distinct from old.wedding_year
     or new.slug is distinct from old.slug
     or new.pin is distinct from old.pin
     or new.pin_salt is distinct from old.pin_salt
     or new.pin_hash is distinct from old.pin_hash
     or new.editor_message is distinct from old.editor_message then
    raise exception 'Only the studio owner or platform admin can edit portal settings.' using errcode = '42501';
  end if;

  return new;
end;
$$;

-- 7. Idempotent backfill from existing profiles, workspaces, coupon_redemptions & feedback
do $$
begin
  perform set_config('wedhub.trusted_rpc', 'true', true);

  update public.profiles p
  set joined_at = coalesce(p.joined_at, p.created_at, now()),
      current_plan = coalesce(nullif(p.plan, ''), 'individual_free'),
      beta_code_used = case
        when coalesce(p.beta_code_used, '') = '' and coalesce(p.coupon_code_used, '') <> '' then p.coupon_code_used
        else p.beta_code_used
      end,
      billing_cycle = case
        when p.billing_cycle <> 'free' then p.billing_cycle
        when coalesce(p.coupon_code_used, '') <> '' and p.plan in ('individual_paid', 'studio_paid', 'studio_trial') then 'beta'
        when p.plan = 'studio_trial' then 'beta'
        else 'free'
      end,
      plan_started_at = coalesce(
        p.plan_started_at,
        case when p.plan in ('individual_paid', 'studio_paid', 'studio_trial') then p.created_at else null end
      ),
      last_plan_name = coalesce(
        p.last_plan_name,
        case when coalesce(p.previous_plan, '') <> '' then public._plan_display_label(p.previous_plan) else null end
      ),
      last_plan_ended_at = coalesce(p.last_plan_ended_at, p.cancelled_pro_at);

  update public.workspaces w
  set billing_cycle = case
        when w.billing_cycle <> 'free' then w.billing_cycle
        when w.plan = 'studio_trial' then 'beta'
        else 'free'
      end,
      plan_started_at = coalesce(
        w.plan_started_at,
        case when w.plan in ('individual_paid', 'studio_paid', 'studio_trial') then w.created_at else null end
      );

  -- Backfill beta feedback flag if public.feedback exists
  if to_regclass('public.feedback') is not null then
    update public.profiles p
    set beta_feedback_submitted = true
    where p.beta_feedback_submitted is distinct from true
      and exists (select 1 from public.feedback f where f.user_id = p.id);
  end if;

  -- Backfill coupon redemption dates & ledger rows if coupon_redemptions exists
  if to_regclass('public.coupon_redemptions') is not null and to_regclass('public.coupons') is not null then
    with latest_red as (
      select distinct on (r.user_id)
        r.user_id,
        r.workspace_id,
        r.plan_unlocked,
        r.redeemed_at,
        r.expires_at,
        c.code
      from public.coupon_redemptions r
      join public.coupons c on c.id = r.coupon_id
      order by r.user_id, r.redeemed_at desc
    )
    update public.profiles p
    set beta_started_at = coalesce(p.beta_started_at, lr.redeemed_at),
        beta_code_used = case when coalesce(p.beta_code_used, '') = '' then lr.code else p.beta_code_used end,
        beta_ended_at = case
          when p.beta_ended_at is not null then p.beta_ended_at
          when lr.expires_at is not null and lr.expires_at <= now() then lr.expires_at
          else null
        end,
        last_plan_name = case
          when p.last_plan_name is not null then p.last_plan_name
          when lr.expires_at is not null and lr.expires_at <= now() then public._plan_display_label(lr.plan_unlocked)
          else null
        end,
        last_plan_ended_at = case
          when p.last_plan_ended_at is not null then p.last_plan_ended_at
          when lr.expires_at is not null and lr.expires_at <= now() then lr.expires_at
          else null
        end
    from latest_red lr
    where p.id = lr.user_id;

    insert into public.billing_events (
      user_id, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, discount_code, admin_note, created_at
    )
    select
      r.user_id,
      r.workspace_id,
      'code_redeemed',
      r.plan_unlocked,
      'beta',
      0,
      'INR',
      'coupon',
      c.code,
      'Backfilled from coupon_redemptions',
      r.redeemed_at
    from public.coupon_redemptions r
    join public.coupons c on c.id = r.coupon_id
    where not exists (
      select 1 from public.billing_events be
      where be.user_id = r.user_id
        and be.event_type = 'code_redeemed'
        and be.discount_code = c.code
        and be.created_at = r.redeemed_at
    );

    insert into public.billing_events (
      user_id, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, discount_code, admin_note, created_at
    )
    select
      r.user_id,
      r.workspace_id,
      'beta_ended',
      r.plan_unlocked,
      'beta',
      0,
      'INR',
      'beta',
      c.code,
      'Backfilled expired beta access window',
      r.expires_at
    from public.coupon_redemptions r
    join public.coupons c on c.id = r.coupon_id
    where r.expires_at is not null
      and r.expires_at <= now()
      and not exists (
        select 1 from public.billing_events be
        where be.user_id = r.user_id
          and be.event_type = 'beta_ended'
          and be.discount_code = c.code
          and be.created_at = r.expires_at
      );
  end if;
end;
$$;

-- 8. Private helper: detach non-owner studio editors back to their own Solo (Basic) workspace
create or replace function public._detach_studio_editors_on_downgrade(
  p_ws_id uuid,
  p_owner_id uuid,
  p_prev_plan text,
  p_ended_at timestamptz
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mem record;
  v_own_ws uuid;
  v_own_ws_name text;
  v_detached integer := 0;
begin
  if p_ws_id is null then
    return 0;
  end if;

  for v_mem in
    select p.id as uid, p.email, p.billing_cycle, p.beta_code_used
    from public.profiles p
    where p.workspace_id = p_ws_id
      and p.id is distinct from p_owner_id
      and p.role not in ('wedhub_admin', 'wedhub_team')
  loop
    select id, name into v_own_ws, v_own_ws_name
    from public.workspaces
    where owner_id = v_mem.uid and id <> p_ws_id
    order by created_at asc
    limit 1;

    if v_own_ws is null then
      insert into public.workspaces (name, kind, plan, billing_cycle, plan_status, owner_id, billing)
      values ('Freelance Filmmaker', 'individual', 'individual_free', 'free', 'active', v_mem.uid, '{"status":"Solo (Basic)"}'::jsonb)
      returning id, name into v_own_ws, v_own_ws_name;
    else
      if coalesce(nullif(trim(v_own_ws_name), ''), 'Wedding Studio') = 'Wedding Studio' then
        v_own_ws_name := 'Freelance Filmmaker';
      end if;
      update public.workspaces
      set kind = 'individual',
          plan = 'individual_free',
          billing_cycle = 'free',
          plan_status = 'expired',
          plan_expires_at = null,
          last_plan_name = coalesce(last_plan_name, public._plan_display_label(p_prev_plan)),
          last_plan_ended_at = coalesce(last_plan_ended_at, p_ended_at),
          name = v_own_ws_name,
          billing = '{"status":"Solo (Basic)"}'::jsonb
      where id = v_own_ws;
    end if;

    update public.profiles
    set workspace_id = v_own_ws,
        role = 'individual_editor',
        plan = 'individual_free',
        current_plan = 'individual_free',
        billing_cycle = 'free',
        plan_status = 'expired',
        plan_expires_at = null,
        last_plan_name = public._plan_display_label(p_prev_plan),
        last_plan_ended_at = p_ended_at,
        beta_ended_at = case
          when v_mem.billing_cycle = 'beta' or coalesce(v_mem.beta_code_used, '') <> ''
            then coalesce(beta_ended_at, p_ended_at)
          else beta_ended_at
        end,
        agency = coalesce(nullif(trim(v_own_ws_name), ''), 'Freelance Filmmaker'),
        updated_at = now()
    where id = v_mem.uid;

    insert into public.billing_events (
      user_id, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, admin_note, created_at
    )
    select
      v_mem.uid, p_ws_id, 'downgraded', p_prev_plan, 'free',
      0, 'INR', null, 'Reverted to Solo (Basic) after Studio Pro plan ended', p_ended_at
    where not exists (
      select 1 from public.billing_events be
      where be.user_id = v_mem.uid
        and be.event_type = 'downgraded'
        and be.created_at = p_ended_at
    );

    v_detached := v_detached + 1;
  end loop;

  if to_regclass('public.studio_members') is not null then
    update public.studio_members
    set status = 'Paused (Plan Downgraded)'
    where workspace_id = p_ws_id
      and lower(trim(email)) not in (
        select lower(trim(email)) from public.profiles where id = p_owner_id
      )
      and status = 'Active';
  end if;

  return v_detached;
end;
$$;

revoke all on function public._detach_studio_editors_on_downgrade(uuid, uuid, text, timestamptz) from public, anon, authenticated;

-- 9. Updated lifecycle RPC: sync_my_plan_entitlement()
create or replace function public.sync_my_plan_entitlement()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_prof record;
  v_ws record;
  v_downgraded boolean := false;
  v_prev_plan text;
  v_ended_at timestamptz;
  v_is_beta boolean := false;
  v_has_portals boolean := false;
  v_next_ws_status text := 'expired';
  v_grace_end timestamptz := null;
  v_own_ws uuid;
  v_own_ws_name text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'Not authenticated.');
  end if;

  select id, email, role, plan, current_plan, billing_cycle, plan_expires_at,
         beta_code_used, beta_ended_at, workspace_id
  into v_prof
  from public.profiles
  where id = v_uid;

  if v_prof.id is null or v_prof.role in ('wedhub_admin', 'wedhub_team') then
    return jsonb_build_object('ok', true, 'downgraded', false);
  end if;

  if v_prof.workspace_id is not null then
    select id, owner_id, plan, billing_cycle, plan_expires_at, plan_status,
           grace_period_ends_at, last_plan_name, last_plan_ended_at
    into v_ws
    from public.workspaces
    where id = v_prof.workspace_id;
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  -- Transition expired grace period -> expired
  if v_ws.id is not null
     and v_ws.plan_status = 'grace_period'
     and v_ws.grace_period_ends_at is not null
     and v_ws.grace_period_ends_at <= now() then
    update public.workspaces
    set plan_status = 'expired'
    where id = v_ws.id;

    if v_ws.owner_id = v_uid then
      update public.profiles
      set plan_status = 'expired',
          updated_at = now()
      where id = v_uid and plan_status = 'grace_period';
    end if;
  end if;

  -- Case A: Invited non-owner member whose Studio workspace already downgraded
  if v_ws.id is not null
     and v_ws.owner_id is not null
     and v_ws.owner_id <> v_uid
     and v_ws.plan = 'individual_free'
     and v_prof.role in ('studio_admin', 'studio_editor') then
    v_prev_plan := coalesce(nullif(v_prof.plan, ''), 'studio_paid');
    v_ended_at := coalesce(v_ws.last_plan_ended_at, now());
    select id, name into v_own_ws, v_own_ws_name
    from public.workspaces
    where owner_id = v_uid and id <> v_ws.id
    order by created_at asc
    limit 1;
    if v_own_ws is null then
      insert into public.workspaces (name, kind, plan, billing_cycle, plan_status, owner_id, billing)
      values ('Freelance Filmmaker', 'individual', 'individual_free', 'free', 'active', v_uid, '{"status":"Solo (Basic)"}'::jsonb)
      returning id, name into v_own_ws, v_own_ws_name;
    end if;
    update public.profiles
    set workspace_id = v_own_ws,
        role = 'individual_editor',
        plan = 'individual_free',
        current_plan = 'individual_free',
        billing_cycle = 'free',
        plan_status = 'expired',
        plan_expires_at = null,
        last_plan_name = coalesce(v_ws.last_plan_name, public._plan_display_label(v_prev_plan)),
        last_plan_ended_at = v_ended_at,
        agency = coalesce(nullif(trim(v_own_ws_name), ''), 'Freelance Filmmaker'),
        updated_at = now()
    where id = v_uid;
    return jsonb_build_object('ok', true, 'downgraded', true);
  end if;

  -- Case B: Workspace plan expired
  if v_ws.id is not null
     and v_ws.plan in ('individual_paid', 'studio_paid', 'studio_trial')
     and v_ws.plan_expires_at is not null
     and v_ws.plan_expires_at <= now() then
    v_prev_plan := v_ws.plan;
    v_ended_at := v_ws.plan_expires_at;
    v_is_beta := (v_ws.billing_cycle = 'beta' or v_prof.billing_cycle = 'beta' or coalesce(v_prof.beta_code_used, '') <> '');

    if v_prev_plan in ('studio_paid', 'studio_trial') then
      select exists (
        select 1 from public.couple_portals where workspace_id = v_ws.id
      ) into v_has_portals;
      if v_has_portals then
        v_grace_end := v_ended_at + interval '30 days';
        v_next_ws_status := case when v_grace_end > now() then 'grace_period' else 'expired' end;
      end if;
    end if;

    if v_ws.owner_id = v_uid or v_ws.owner_id is null then
      update public.workspaces
      set plan = 'individual_free',
          billing_cycle = 'free',
          plan_expires_at = null,
          plan_status = v_next_ws_status,
          last_plan_name = public._plan_display_label(v_prev_plan),
          last_plan_ended_at = v_ended_at,
          grace_period_ends_at = v_grace_end,
          billing = jsonb_build_object('status', case when v_next_ws_status = 'grace_period' then 'Solo (Basic) · Portal Grace Period' else 'Solo (Basic) (Plan Ended)' end)
      where id = v_ws.id;

      if v_prev_plan in ('studio_paid', 'studio_trial') then
        perform public._detach_studio_editors_on_downgrade(v_ws.id, v_uid, v_prev_plan, v_ended_at);
      end if;
    end if;

    update public.profiles
    set plan = 'individual_free',
        current_plan = 'individual_free',
        billing_cycle = 'free',
        plan_expires_at = null,
        plan_status = case when v_ws.owner_id = v_uid then v_next_ws_status else 'expired' end,
        last_plan_name = public._plan_display_label(v_prev_plan),
        last_plan_ended_at = v_ended_at,
        beta_ended_at = case when v_is_beta then coalesce(beta_ended_at, v_ended_at) else beta_ended_at end,
        updated_at = now()
    where id = v_uid;

    insert into public.billing_events (
      user_id, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, discount_code, admin_note, created_at
    )
    select
      v_uid,
      v_ws.id,
      case when v_is_beta then 'beta_ended' else 'downgraded' end,
      v_prev_plan,
      case when v_is_beta then 'beta' else 'free' end,
      0,
      'INR',
      case when v_is_beta then 'beta' else null end,
      nullif(v_prof.beta_code_used, ''),
      case when v_is_beta then 'Beta access window ended' else 'Plan expired and downgraded to Solo (Basic)' end,
      v_ended_at
    where not exists (
      select 1 from public.billing_events be
      where be.user_id = v_uid
        and be.event_type = case when v_is_beta then 'beta_ended' else 'downgraded' end
        and be.created_at = v_ended_at
    );

    v_downgraded := true;

  -- Case C: Profile plan expired independently of workspace
  elsif v_prof.plan in ('individual_paid', 'studio_paid', 'studio_trial')
        and v_prof.plan_expires_at is not null
        and v_prof.plan_expires_at <= now() then
    v_prev_plan := v_prof.plan;
    v_ended_at := v_prof.plan_expires_at;
    v_is_beta := (v_prof.billing_cycle = 'beta' or coalesce(v_prof.beta_code_used, '') <> '');

    if v_ws.id is not null and v_ws.owner_id = v_uid then
      if v_prev_plan in ('studio_paid', 'studio_trial') then
        select exists (
          select 1 from public.couple_portals where workspace_id = v_ws.id
        ) into v_has_portals;
        if v_has_portals then
          v_grace_end := v_ended_at + interval '30 days';
          v_next_ws_status := case when v_grace_end > now() then 'grace_period' else 'expired' end;
        end if;
        perform public._detach_studio_editors_on_downgrade(v_ws.id, v_uid, v_prev_plan, v_ended_at);
      end if;

      update public.workspaces
      set plan = 'individual_free',
          billing_cycle = 'free',
          plan_expires_at = null,
          plan_status = v_next_ws_status,
          last_plan_name = public._plan_display_label(v_prev_plan),
          last_plan_ended_at = v_ended_at,
          grace_period_ends_at = v_grace_end,
          billing = jsonb_build_object('status', case when v_next_ws_status = 'grace_period' then 'Solo (Basic) · Portal Grace Period' else 'Solo (Basic) (Plan Ended)' end)
      where id = v_ws.id;
    end if;

    update public.profiles
    set plan = 'individual_free',
        current_plan = 'individual_free',
        billing_cycle = 'free',
        plan_expires_at = null,
        plan_status = v_next_ws_status,
        last_plan_name = public._plan_display_label(v_prev_plan),
        last_plan_ended_at = v_ended_at,
        beta_ended_at = case when v_is_beta then coalesce(beta_ended_at, v_ended_at) else beta_ended_at end,
        updated_at = now()
    where id = v_uid;

    insert into public.billing_events (
      user_id, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, discount_code, admin_note, created_at
    )
    select
      v_uid,
      v_prof.workspace_id,
      case when v_is_beta then 'beta_ended' else 'downgraded' end,
      v_prev_plan,
      case when v_is_beta then 'beta' else 'free' end,
      0,
      'INR',
      case when v_is_beta then 'beta' else null end,
      nullif(v_prof.beta_code_used, ''),
      case when v_is_beta then 'Beta access window ended' else 'Plan expired and downgraded to Solo (Basic)' end,
      v_ended_at
    where not exists (
      select 1 from public.billing_events be
      where be.user_id = v_uid
        and be.event_type = case when v_is_beta then 'beta_ended' else 'downgraded' end
        and be.created_at = v_ended_at
    );

    v_downgraded := true;
  end if;

  return jsonb_build_object('ok', true, 'downgraded', v_downgraded);
end;
$$;

revoke all on function public.sync_my_plan_entitlement() from anon, public;
grant execute on function public.sync_my_plan_entitlement() to authenticated;

-- 10. Update redeem_coupon_code to maintain milestones & billing_events ledger
create or replace function public.redeem_coupon_code(
  p_code text,
  p_studio_name text default ''::text,
  p_wedding_focus text default ''::text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := '';
  v_confirmed timestamptz;
  v_ws_id uuid;
  v_role text;
  v_cur_plan text;
  v_coupon record;
  v_cfg jsonb;
  v_cap integer := 25;
  v_claimed integer := 0;
  v_next_role text;
  v_expires_at timestamptz := null;
  v_attempt record;
  v_clean_code text := upper(trim(coalesce(p_code, '')));
  v_studio_name text := trim(coalesce(p_studio_name, ''));
  v_focus text := case
    when p_wedding_focus in ('western', 'south_asian', 'both') then p_wedding_focus
    else 'both'
  end;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Please sign in first.');
  end if;

  select email, email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  if v_confirmed is null then
    return jsonb_build_object('error', 'Verify your email before redeeming a coupon code.');
  end if;

  perform public.sync_my_plan_entitlement();

  select * into v_attempt from public.coupon_redemption_attempts where user_id = v_uid for update;
  if v_attempt.locked_until is not null and v_attempt.locked_until > now() then
    return jsonb_build_object('error', 'Too many coupon attempts. Please wait a few minutes and try again.');
  end if;
  if v_attempt.user_id is null or v_attempt.window_started_at < now() - interval '15 minutes' then
    insert into public.coupon_redemption_attempts (user_id, attempt_count, window_started_at, locked_until)
    values (v_uid, 1, now(), null)
    on conflict (user_id) do update set attempt_count = 1, window_started_at = now(), locked_until = null;
  else
    update public.coupon_redemption_attempts
    set attempt_count = v_attempt.attempt_count + 1,
        locked_until = case when v_attempt.attempt_count + 1 >= 10 then now() + interval '15 minutes' else null end
    where user_id = v_uid;
  end if;

  if v_clean_code = '' then
    return jsonb_build_object('error', 'Enter a coupon code.');
  end if;

  select workspace_id, role, plan into v_ws_id, v_role, v_cur_plan
  from public.profiles
  where id = v_uid;

  if v_role in ('wedhub_admin', 'wedhub_team') then
    return jsonb_build_object('error', 'Curator Staff accounts already include full platform access.');
  end if;

  select * into v_coupon
  from public.coupons
  where upper(code) = v_clean_code
  for update;

  if v_coupon.id is null then
    return jsonb_build_object('error', 'Invalid coupon code.');
  end if;
  if not v_coupon.active then
    return jsonb_build_object('error', 'This coupon code is currently inactive.');
  end if;
  if v_coupon.expires_at is not null and v_coupon.expires_at <= now() then
    return jsonb_build_object('error', 'This coupon code has expired.');
  end if;
  if v_coupon.used_count >= v_coupon.max_uses then
    return jsonb_build_object('error', 'This coupon code has reached its maximum redemption limit.');
  end if;

  if v_cur_plan in ('studio_paid') then
    return jsonb_build_object('error', 'You already have an active Studio Pro plan.');
  end if;
  if v_cur_plan = 'studio_trial' and v_coupon.plan_unlocked <> 'studio_paid' then
    return jsonb_build_object('error', 'Studio Trial accounts cannot redeem a Solo (Pro) coupon.');
  end if;
  if v_cur_plan = 'individual_paid' and v_coupon.plan_unlocked <> 'studio_paid' then
    return jsonb_build_object('error', 'You already have an active Solo (Pro) plan. You can only redeem a Studio Pro upgrade coupon.');
  end if;

  if exists (
    select 1 from public.coupon_redemptions
    where coupon_id = v_coupon.id
      and (user_id = v_uid or (v_ws_id is not null and workspace_id = v_ws_id))
  ) then
    return jsonb_build_object('error', 'You have already redeemed this coupon code.');
  end if;

  select site_config into v_cfg from public.app_config where id = 'global';
  if v_coupon.plan_unlocked = 'studio_paid' then
    v_cap := coalesce(nullif(v_cfg->>'maxBetaStudioPro', '')::integer, 25);
  else
    v_cap := coalesce(nullif(v_cfg->>'maxBetaIndividualPro', '')::integer, 25);
  end if;

  select count(*) into v_claimed
  from public.coupon_redemptions
  where plan_unlocked = v_coupon.plan_unlocked;

  if v_cap <= 0 or v_claimed >= v_cap then
    return jsonb_build_object('error', 'All coupon spots for this plan tier have been claimed.');
  end if;

  if v_cur_plan in ('individual_free', 'individual_paid')
     and v_coupon.plan_unlocked = 'studio_paid'
     and v_studio_name = '' then
    return jsonb_build_object(
      'ok', false,
      'needsStudioSetup', true,
      'plan', v_coupon.plan_unlocked,
      'code', v_coupon.code
    );
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  v_next_role := case
    when v_coupon.plan_unlocked like 'studio%' and v_role = 'individual_editor' then 'studio_admin'
    else v_role
  end;

  v_expires_at := case
    when v_coupon.duration_days is not null and v_coupon.duration_days > 0
      then now() + make_interval(days => v_coupon.duration_days)
    else null
  end;

  insert into public.coupon_redemptions (coupon_id, user_id, user_email, workspace_id, plan_unlocked, expires_at)
  values (v_coupon.id, v_uid, lower(coalesce(v_email, '')), v_ws_id, v_coupon.plan_unlocked, v_expires_at);

  update public.coupons
  set used_count = used_count + 1
  where id = v_coupon.id;

  update public.profiles
  set plan = v_coupon.plan_unlocked,
      current_plan = v_coupon.plan_unlocked,
      billing_cycle = 'beta',
      plan_started_at = now(),
      plan_expires_at = v_expires_at,
      plan_status = 'active',
      beta_started_at = coalesce(beta_started_at, now()),
      beta_ended_at = null,
      beta_code_used = v_coupon.code,
      beta_ended_modal_dismissed_at = null,
      role = v_next_role,
      agency = case when v_studio_name <> '' then v_studio_name else agency end,
      wedding_focus = case when p_wedding_focus <> '' then v_focus else wedding_focus end,
      coupon_code_used = v_coupon.code,
      invoice_refs = array_append(coalesce(invoice_refs, array[]::text[]), 'CPN-' || v_coupon.code || '-' || to_char(now(), 'YYYYMMDD')),
      updated_at = now()
  where id = v_uid;

  if v_ws_id is not null then
    update public.workspaces
    set plan = v_coupon.plan_unlocked,
        billing_cycle = 'beta',
        plan_started_at = now(),
        plan_expires_at = v_expires_at,
        plan_status = 'active',
        grace_period_ends_at = null,
        kind = case when v_coupon.plan_unlocked like 'studio%' then 'studio' else 'individual' end,
        name = case when v_studio_name <> '' then v_studio_name else name end,
        wedding_focus = case when p_wedding_focus <> '' then v_focus else wedding_focus end,
        billing = jsonb_build_object('status', 'Coupon (' || v_coupon.code || ') Active', 'expiresAt', v_expires_at),
        trial_ends_at = null
    where id = v_ws_id;
  end if;

  insert into public.billing_events (
    user_id, workspace_id, event_type, plan, billing_cycle,
    amount_inr, currency, payment_method_type, discount_code, admin_note
  )
  values (
    v_uid, v_ws_id, 'code_redeemed', v_coupon.plan_unlocked, 'beta',
    0, 'INR', 'coupon', v_coupon.code,
    case
      when v_coupon.duration_days is not null then 'Coupon redeemed (' || v_coupon.duration_days || ' days)'
      else 'Coupon redeemed (Lifetime)'
    end
  );

  delete from public.coupon_redemption_attempts where user_id = v_uid;

  return jsonb_build_object(
    'ok', true,
    'plan', v_coupon.plan_unlocked,
    'role', v_next_role,
    'duration_days', v_coupon.duration_days,
    'expires_at', v_expires_at
  );
end;
$$;

revoke all on function public.redeem_coupon_code(text, text, text) from anon, public;
grant execute on function public.redeem_coupon_code(text, text, text) to authenticated;

-- 11. Update admin_revoke_coupon_redemption to preserve history & apply grace period
create or replace function public.admin_revoke_coupon_redemption(p_redemption_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_red record;
  v_has_portals boolean := false;
  v_next_status text := 'cancelled';
  v_grace_end timestamptz := null;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;

  select * into v_red from public.coupon_redemptions where id = p_redemption_id;
  if v_red.id is null then
    return jsonb_build_object('error', 'Redemption record not found.');
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  delete from public.coupon_redemptions where id = p_redemption_id;
  update public.coupons set used_count = greatest(0, used_count - 1) where id = v_red.coupon_id;

  if v_red.workspace_id is not null and v_red.plan_unlocked in ('studio_paid', 'studio_trial') then
    select exists (
      select 1 from public.couple_portals where workspace_id = v_red.workspace_id
    ) into v_has_portals;
    if v_has_portals then
      v_next_status := 'grace_period';
      v_grace_end := now() + interval '30 days';
    end if;
    perform public._detach_studio_editors_on_downgrade(v_red.workspace_id, v_red.user_id, v_red.plan_unlocked, now());
  end if;

  update public.profiles
  set plan = 'individual_free',
      current_plan = 'individual_free',
      billing_cycle = 'free',
      plan_expires_at = null,
      plan_status = v_next_status,
      last_plan_name = public._plan_display_label(v_red.plan_unlocked),
      last_plan_ended_at = now(),
      beta_ended_at = now(),
      role = case when role = 'studio_admin' then 'individual_editor' else role end,
      updated_at = now()
  where id = v_red.user_id and role not in ('wedhub_admin', 'wedhub_team');

  if v_red.workspace_id is not null then
    update public.workspaces
    set plan = 'individual_free',
        billing_cycle = 'free',
        plan_expires_at = null,
        plan_status = v_next_status,
        last_plan_name = public._plan_display_label(v_red.plan_unlocked),
        last_plan_ended_at = now(),
        grace_period_ends_at = v_grace_end,
        billing = jsonb_build_object('status', case when v_next_status = 'grace_period' then 'Coupon Revoked · Portal Grace Period' else 'Coupon Revoked' end)
    where id = v_red.workspace_id and owner_id = v_red.user_id;
  end if;

  insert into public.billing_events (
    user_id, workspace_id, event_type, plan, billing_cycle,
    amount_inr, currency, payment_method_type, admin_note
  )
  values (
    v_red.user_id, v_red.workspace_id, 'downgraded', v_red.plan_unlocked, 'free',
    0, 'INR', 'admin_grant', 'Coupon access revoked by admin'
  );

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.admin_revoke_coupon_redemption(uuid) from anon, public;
grant execute on function public.admin_revoke_coupon_redemption(uuid) to authenticated;

-- 12. Dismiss Beta-End pop-up RPC
create or replace function public.dismiss_beta_ended_modal()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  update public.profiles
  set beta_ended_modal_dismissed_at = coalesce(beta_ended_modal_dismissed_at, now()),
      updated_at = now()
  where id = v_uid;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.dismiss_beta_ended_modal() from anon, public;
grant execute on function public.dismiss_beta_ended_modal() to authenticated;

-- 13. User-facing Plan & Billing History RPC (caller's own rows only)
create or replace function public.get_my_plan_history()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_prof record;
  v_ws record;
  v_events jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  perform public.sync_my_plan_entitlement();

  select * into v_prof from public.profiles where id = v_uid;
  if v_prof.id is null then
    return jsonb_build_object('ok', false, 'error', 'Profile not found.');
  end if;

  if v_prof.workspace_id is not null then
    select * into v_ws from public.workspaces where id = v_prof.workspace_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', be.id,
    'event_type', be.event_type,
    'plan', be.plan,
    'plan_label', public._plan_display_label(be.plan),
    'billing_cycle', be.billing_cycle,
    'amount_inr', be.amount_inr,
    'currency', be.currency,
    'payment_method_type', be.payment_method_type,
    'gateway_payment_id', be.gateway_payment_id,
    'discount_code', be.discount_code,
    'admin_note', be.admin_note,
    'created_at', be.created_at
  ) order by be.created_at desc), '[]'::jsonb)
  into v_events
  from public.billing_events be
  where be.user_id = v_uid;

  return jsonb_build_object(
    'ok', true,
    'snapshot', jsonb_build_object(
      'joined_at', coalesce(v_prof.joined_at, v_prof.created_at),
      'beta_started_at', v_prof.beta_started_at,
      'beta_ended_at', v_prof.beta_ended_at,
      'beta_code_used', nullif(coalesce(v_prof.beta_code_used, v_prof.coupon_code_used, ''), ''),
      'beta_feedback_submitted', coalesce(v_prof.beta_feedback_submitted, false),
      'beta_ended_modal_dismissed_at', v_prof.beta_ended_modal_dismissed_at,
      'current_plan', coalesce(nullif(v_ws.plan, ''), v_prof.current_plan, v_prof.plan, 'individual_free'),
      'billing_cycle', coalesce(nullif(v_ws.billing_cycle, ''), v_prof.billing_cycle, 'free'),
      'plan_started_at', coalesce(v_ws.plan_started_at, v_prof.plan_started_at),
      'plan_expires_at', coalesce(v_ws.plan_expires_at, v_prof.plan_expires_at),
      'plan_status', coalesce(nullif(v_ws.plan_status, ''), v_prof.plan_status, 'active'),
      'extra_seats', coalesce(v_ws.extra_seats, v_prof.extra_seats, 0),
      'last_plan_name', coalesce(v_ws.last_plan_name, v_prof.last_plan_name),
      'last_plan_ended_at', coalesce(v_ws.last_plan_ended_at, v_prof.last_plan_ended_at),
      'grace_period_ends_at', v_ws.grace_period_ends_at
    ),
    'events', v_events
  );
end;
$$;

revoke all on function public.get_my_plan_history() from anon, public;
grant execute on function public.get_my_plan_history() to authenticated;

-- 14. Admin Customer History listing RPC
create or replace function public.admin_list_customer_histories()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows jsonb := '[]'::jsonb;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(row_obj order by sort_ts desc), '[]'::jsonb)
  into v_rows
  from (
    select
      coalesce(p.joined_at, p.created_at, now()) as sort_ts,
      jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'email', p.email,
        'phone', p.phone,
        'agency', p.agency,
        'workspace_id', p.workspace_id,
        'workspace_name', coalesce(w.name, p.agency, ''),
        'role', p.role,
        'plan', coalesce(nullif(w.plan, ''), p.plan, 'individual_free'),
        'current_plan', coalesce(nullif(w.plan, ''), p.current_plan, p.plan, 'individual_free'),
        'billing_cycle', coalesce(nullif(w.billing_cycle, ''), p.billing_cycle, 'free'),
        'plan_status', coalesce(nullif(w.plan_status, ''), p.plan_status, 'active'),
        'plan_started_at', coalesce(w.plan_started_at, p.plan_started_at),
        'plan_expires_at', coalesce(w.plan_expires_at, p.plan_expires_at),
        'grace_period_ends_at', w.grace_period_ends_at,
        'extra_seats', coalesce(w.extra_seats, p.extra_seats, 0),
        'last_plan_name', coalesce(w.last_plan_name, p.last_plan_name),
        'last_plan_ended_at', coalesce(w.last_plan_ended_at, p.last_plan_ended_at),
        'joined_at', coalesce(p.joined_at, p.created_at),
        'beta_started_at', p.beta_started_at,
        'beta_ended_at', p.beta_ended_at,
        'beta_code_used', nullif(coalesce(p.beta_code_used, p.coupon_code_used, ''), ''),
        'beta_feedback_submitted', coalesce(p.beta_feedback_submitted, false),
        'coupon_code_used', p.coupon_code_used,
        'invoice_refs', p.invoice_refs,
        'pending_manual_refund', p.pending_manual_refund,
        'account_status', 'Active',
        'deleted_at', null,
        'total_paid_inr', coalesce((
          select sum(
            case
              when be.event_type = 'payment_succeeded' then coalesce(be.amount_inr, 0)
              when be.event_type = 'refund' then -abs(coalesce(be.amount_inr, 0))
              else 0
            end
          )
          from public.billing_events be
          where be.user_id = p.id
        ), 0),
        'billing_events', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', be.id,
            'event_type', be.event_type,
            'plan', be.plan,
            'plan_label', public._plan_display_label(be.plan),
            'billing_cycle', be.billing_cycle,
            'amount_inr', be.amount_inr,
            'currency', be.currency,
            'payment_method_type', be.payment_method_type,
            'gateway_payment_id', be.gateway_payment_id,
            'discount_code', be.discount_code,
            'admin_note', be.admin_note,
            'created_at', be.created_at
          ) order by be.created_at desc)
          from public.billing_events be
          where be.user_id = p.id
        ), '[]'::jsonb)
      ) as row_obj
    from public.profiles p
    left join public.workspaces w on w.id = p.workspace_id

    union all

    select
      coalesce(d.deleted_at, d.original_created_at, now()) as sort_ts,
      jsonb_build_object(
        'id', d.id,
        'name', d.name,
        'email', d.email,
        'phone', d.phone,
        'agency', d.agency,
        'workspace_id', null,
        'workspace_name', coalesce(d.agency, ''),
        'role', d.role,
        'plan', coalesce(d.plan, 'individual_free'),
        'current_plan', coalesce(d.plan, 'individual_free'),
        'billing_cycle', 'free',
        'plan_status', 'cancelled',
        'plan_started_at', null,
        'plan_expires_at', null,
        'grace_period_ends_at', null,
        'extra_seats', 0,
        'last_plan_name', null,
        'last_plan_ended_at', d.deleted_at,
        'joined_at', coalesce(d.original_created_at, d.deleted_at),
        'beta_started_at', null,
        'beta_ended_at', null,
        'beta_code_used', nullif(coalesce(d.coupon_code_used, ''), ''),
        'beta_feedback_submitted', false,
        'coupon_code_used', d.coupon_code_used,
        'invoice_refs', d.invoice_refs,
        'pending_manual_refund', false,
        'account_status', 'Deleted',
        'deleted_at', d.deleted_at,
        'total_paid_inr', 0,
        'billing_events', '[]'::jsonb
      ) as row_obj
    from public.deleted_accounts d
  ) combined;

  return v_rows;
end;
$$;

revoke all on function public.admin_list_customer_histories() from anon, public;
grant execute on function public.admin_list_customer_histories() to authenticated;

-- 15. Admin RPC to record manual extensions, payments, refunds, or plan changes
create or replace function public.admin_record_manual_plan_event(
  p_user_id uuid,
  p_event_type text,
  p_plan text default null,
  p_billing_cycle text default null,
  p_duration_days integer default null,
  p_amount_inr numeric default null,
  p_payment_method_type text default null,
  p_gateway_payment_id text default null,
  p_discount_code text default null,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prof record;
  v_ws record;
  v_event_id uuid;
  v_target_plan text;
  v_target_cycle text;
  v_next_exp timestamptz;
  v_prev_plan text;
  v_has_portals boolean := false;
  v_next_status text;
  v_grace_end timestamptz := null;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;

  if p_user_id is null then
    return jsonb_build_object('ok', false, 'error', 'User ID is required.');
  end if;

  if p_event_type not in (
    'beta_started', 'beta_ended', 'code_redeemed', 'payment_succeeded',
    'payment_failed', 'refund', 'manual_extension', 'downgraded', 'upgraded'
  ) then
    return jsonb_build_object('ok', false, 'error', 'Invalid billing event type.');
  end if;

  if p_plan is not null and p_plan not in ('individual_free', 'individual_paid', 'studio_trial', 'studio_paid') then
    return jsonb_build_object('ok', false, 'error', 'Invalid plan key.');
  end if;

  if p_billing_cycle is not null and p_billing_cycle not in ('free', 'beta', 'monthly', 'annual') then
    return jsonb_build_object('ok', false, 'error', 'Invalid billing cycle.');
  end if;

  if p_payment_method_type is not null
     and p_payment_method_type not in ('upi', 'card', 'netbanking', 'manual_transfer', 'coupon', 'beta', 'admin_grant') then
    return jsonb_build_object('ok', false, 'error', 'Invalid payment method type.');
  end if;

  select * into v_prof from public.profiles where id = p_user_id;
  if v_prof.id is null then
    return jsonb_build_object('ok', false, 'error', 'User profile not found.');
  end if;

  if v_prof.workspace_id is not null then
    select * into v_ws from public.workspaces where id = v_prof.workspace_id;
  end if;

  v_prev_plan := coalesce(nullif(v_ws.plan, ''), v_prof.plan, 'individual_free');
  v_target_plan := coalesce(p_plan, v_prev_plan);
  v_target_cycle := coalesce(
    p_billing_cycle,
    case
      when p_event_type in ('beta_started', 'beta_ended', 'code_redeemed') then 'beta'
      when v_target_plan = 'individual_free' then 'free'
      else coalesce(nullif(v_ws.billing_cycle, ''), v_prof.billing_cycle, 'monthly')
    end
  );

  perform set_config('wedhub.trusted_rpc', 'true', true);

  insert into public.billing_events (
    user_id, workspace_id, event_type, plan, billing_cycle,
    amount_inr, currency, payment_method_type, gateway_payment_id, discount_code, admin_note
  )
  values (
    p_user_id,
    v_prof.workspace_id,
    p_event_type,
    v_target_plan,
    v_target_cycle,
    p_amount_inr,
    'INR',
    p_payment_method_type,
    nullif(trim(coalesce(p_gateway_payment_id, '')), ''),
    nullif(upper(trim(coalesce(p_discount_code, ''))), ''),
    nullif(trim(coalesce(p_admin_note, '')), '')
  )
  returning id into v_event_id;

  if p_event_type in ('manual_extension', 'upgraded', 'beta_started', 'payment_succeeded') then
    v_next_exp := case
      when p_duration_days is not null and p_duration_days > 0 then
        greatest(coalesce(v_ws.plan_expires_at, v_prof.plan_expires_at, now()), now()) + make_interval(days => p_duration_days)
      else coalesce(v_ws.plan_expires_at, v_prof.plan_expires_at)
    end;

    update public.profiles
    set plan = v_target_plan,
        current_plan = v_target_plan,
        billing_cycle = v_target_cycle,
        plan_started_at = coalesce(plan_started_at, now()),
        plan_expires_at = v_next_exp,
        plan_status = 'active',
        beta_started_at = case when p_event_type = 'beta_started' then coalesce(beta_started_at, now()) else beta_started_at end,
        beta_ended_at = case when p_event_type in ('beta_started', 'upgraded', 'manual_extension') then null else beta_ended_at end,
        beta_code_used = case when nullif(trim(coalesce(p_discount_code, '')), '') is not null and p_event_type = 'beta_started' then upper(trim(p_discount_code)) else beta_code_used end,
        updated_at = now()
    where id = p_user_id;

    if v_ws.id is not null then
      update public.workspaces
      set plan = v_target_plan,
          billing_cycle = v_target_cycle,
          plan_started_at = coalesce(plan_started_at, now()),
          plan_expires_at = v_next_exp,
          plan_status = 'active',
          grace_period_ends_at = null,
          kind = case when v_target_plan in ('studio_paid', 'studio_trial') then 'studio' else 'individual' end,
          billing = jsonb_build_object('status', public._plan_display_label(v_target_plan) || ' Active', 'expiresAt', v_next_exp)
      where id = v_ws.id;
    end if;

  elsif p_event_type in ('beta_ended', 'downgraded') then
    v_next_status := 'expired';
    if v_ws.id is not null and v_prev_plan in ('studio_paid', 'studio_trial') then
      select exists (
        select 1 from public.couple_portals where workspace_id = v_ws.id
      ) into v_has_portals;
      if v_has_portals then
        v_next_status := 'grace_period';
        v_grace_end := now() + interval '30 days';
      end if;
      perform public._detach_studio_editors_on_downgrade(v_ws.id, coalesce(v_ws.owner_id, p_user_id), v_prev_plan, now());
    end if;

    update public.profiles
    set plan = 'individual_free',
        current_plan = 'individual_free',
        billing_cycle = 'free',
        plan_expires_at = null,
        plan_status = v_next_status,
        last_plan_name = public._plan_display_label(v_prev_plan),
        last_plan_ended_at = now(),
        beta_ended_at = case when p_event_type = 'beta_ended' then now() else beta_ended_at end,
        beta_ended_modal_dismissed_at = case when p_event_type = 'beta_ended' then null else beta_ended_modal_dismissed_at end,
        updated_at = now()
    where id = p_user_id;

    if v_ws.id is not null then
      update public.workspaces
      set plan = 'individual_free',
          billing_cycle = 'free',
          plan_expires_at = null,
          plan_status = v_next_status,
          last_plan_name = public._plan_display_label(v_prev_plan),
          last_plan_ended_at = now(),
          grace_period_ends_at = v_grace_end,
          billing = jsonb_build_object('status', case when v_next_status = 'grace_period' then 'Solo (Basic) · Portal Grace Period' else 'Solo (Basic)' end)
      where id = v_ws.id;
    end if;
  end if;

  return jsonb_build_object('ok', true, 'event_id', v_event_id);
end;
$$;

revoke all on function public.admin_record_manual_plan_event(uuid, text, text, text, integer, numeric, text, text, text, text) from anon, public;
grant execute on function public.admin_record_manual_plan_event(uuid, text, text, text, integer, numeric, text, text, text, text) to authenticated;
