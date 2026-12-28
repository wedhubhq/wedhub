-- Email-Based Billing & Trial History Linking (Deleted & Re-Created Accounts)
-- and Custom Coupon Validity Duration (1..3650 days). Additive & idempotent.

-- 1. Preserve billing_events across account deletion via normalized user_email & original_user_id
alter table public.billing_events
  add column if not exists user_email text not null default '',
  add column if not exists original_user_id uuid;

alter table public.billing_events
  alter column user_id drop not null;

alter table public.billing_events
  drop constraint if exists billing_events_user_id_fkey;

alter table public.billing_events
  add constraint billing_events_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete set null;

-- Replace immutable trigger function BEFORE running the identity backfill so blank user_email / original_user_id can be stamped safely
create or replace function public.normalize_billing_event_identity_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(new.user_email, '')));
begin
  if new.original_user_id is null and new.user_id is not null then
    new.original_user_id := new.user_id;
  end if;

  if v_email = '' and new.user_id is not null then
    select lower(trim(coalesce(email, ''))) into v_email
    from public.profiles
    where id = new.user_id
    limit 1;
  end if;

  if v_email = '' and new.user_id is not null then
    select lower(trim(coalesce(email, ''))) into v_email
    from auth.users
    where id = new.user_id
    limit 1;
  end if;

  new.user_email := coalesce(v_email, '');
  return new;
end;
$$;

create or replace function public.prevent_billing_events_mutation_fn()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Never allow mutating any financial, event, or historical ledger columns
  if new.id is distinct from old.id
     or new.event_type is distinct from old.event_type
     or new.plan is distinct from old.plan
     or new.billing_cycle is distinct from old.billing_cycle
     or new.amount_inr is distinct from old.amount_inr
     or new.currency is distinct from old.currency
     or new.payment_method_type is distinct from old.payment_method_type
     or new.gateway_payment_id is distinct from old.gateway_payment_id
     or new.discount_code is distinct from old.discount_code
     or new.admin_note is distinct from old.admin_note
     or new.created_at is distinct from old.created_at then
    raise exception 'billing_events is append-only and cannot be updated.' using errcode = '42501';
  end if;

  -- Allow Postgres ON DELETE SET NULL FK cleanup (user_id / workspace_id -> NULL)
  if (new.user_id is null or new.user_id = old.user_id)
     and (new.workspace_id is null or new.workspace_id = old.workspace_id)
     and (
       new.user_email is not distinct from old.user_email
       and new.original_user_id is not distinct from old.original_user_id
     ) then
    return new;
  end if;

  -- Allow trusted RPC (delete_my_account) or migration backfill to stamp blank user_email / original_user_id
  if current_setting('wedhub.trusted_rpc', true) = 'true'
     and new.user_id is not distinct from old.user_id
     and new.workspace_id is not distinct from old.workspace_id
     and (coalesce(old.user_email, '') = '' or new.user_email = old.user_email)
     and (old.original_user_id is null or new.original_user_id = old.original_user_id) then
    return new;
  end if;

  raise exception 'billing_events is append-only and cannot be updated.' using errcode = '42501';
end;
$$;

drop trigger if exists trg_billing_events_immutable on public.billing_events;
create trigger trg_billing_events_immutable
  before update on public.billing_events
  for each row
  execute function public.prevent_billing_events_mutation_fn();

drop trigger if exists trg_billing_events_normalize_identity on public.billing_events;
create trigger trg_billing_events_normalize_identity
  before insert on public.billing_events
  for each row
  execute function public.normalize_billing_event_identity_fn();

-- Backfill normalized user_email and original_user_id from profiles / auth.users / deleted_accounts
do $$
begin
  perform set_config('wedhub.trusted_rpc', 'true', true);

  update public.billing_events be
  set original_user_id = coalesce(be.original_user_id, be.user_id)
  where be.original_user_id is null and be.user_id is not null;

  update public.billing_events be
  set user_email = lower(trim(p.email))
  from public.profiles p
  where be.user_id = p.id
    and coalesce(be.user_email, '') = ''
    and coalesce(trim(p.email), '') <> '';

  update public.billing_events be
  set user_email = lower(trim(u.email))
  from auth.users u
  where be.user_id = u.id
    and coalesce(be.user_email, '') = ''
    and coalesce(trim(u.email), '') <> '';

  if to_regclass('public.deleted_accounts') is not null then
    update public.billing_events be
    set user_email = lower(trim(d.email))
    from public.deleted_accounts d
    where be.original_user_id = d.original_user_id
      and coalesce(be.user_email, '') = ''
      and coalesce(trim(d.email), '') <> '';
  end if;

  update public.billing_events
  set user_email = lower(trim(user_email))
  where user_email <> lower(trim(user_email));
end;
$$;

create index if not exists idx_billing_events_user_email_created
  on public.billing_events (user_email, created_at desc)
  where user_email <> '';

-- Ensure RLS and strict write revokes stay intact on billing_events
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

-- 2. Preserve coupon_redemptions across account deletion via normalized user_email & original_user_id
alter table public.coupon_redemptions
  add column if not exists original_user_id uuid;

alter table public.coupon_redemptions
  alter column user_id drop not null;

alter table public.coupon_redemptions
  drop constraint if exists coupon_redemptions_user_id_fkey,
  drop constraint if exists coupon_redemptions_workspace_id_fkey;

alter table public.coupon_redemptions
  add constraint coupon_redemptions_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete set null,
  add constraint coupon_redemptions_workspace_id_fkey
    foreign key (workspace_id) references public.workspaces(id) on delete set null;

do $$
begin
  update public.coupon_redemptions r
  set original_user_id = coalesce(r.original_user_id, r.user_id)
  where r.original_user_id is null and r.user_id is not null;

  update public.coupon_redemptions r
  set user_email = lower(trim(p.email))
  from public.profiles p
  where r.user_id = p.id
    and coalesce(trim(r.user_email), '') = ''
    and coalesce(trim(p.email), '') <> '';

  update public.coupon_redemptions r
  set user_email = lower(trim(u.email))
  from auth.users u
  where r.user_id = u.id
    and coalesce(trim(r.user_email), '') = ''
    and coalesce(trim(u.email), '') <> '';

  update public.coupon_redemptions
  set user_email = lower(trim(coalesce(user_email, '')))
  where user_email is distinct from lower(trim(coalesce(user_email, '')));
end;
$$;

create index if not exists idx_coupon_redemptions_coupon_email
  on public.coupon_redemptions (coupon_id, lower(trim(user_email)))
  where user_email <> '';

-- 3. Coupon duration bounds (1..3650 days or NULL for Lifetime) & reuse flag
alter table public.coupons
  add column if not exists allow_email_reuse boolean not null default false;

alter table public.coupons
  drop constraint if exists coupons_duration_days_positive;

alter table public.coupons
  add constraint coupons_duration_days_positive
    check (duration_days is null or (duration_days >= 1 and duration_days <= 3650));

-- 4. Update upsert_beta_coupon to accept any integer 1..3650 days (or NULL for Lifetime)
create or replace function public.upsert_beta_coupon(
  p_code text,
  p_plan_unlocked text,
  p_max_uses integer default 25,
  p_label text default ''::text,
  p_active boolean default true,
  p_duration_days integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := upper(regexp_replace(trim(coalesce(p_code, '')), '\s+', '', 'g'));
  v_row public.coupons;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;
  if v_code = '' or length(v_code) < 3 then
    return jsonb_build_object('error', 'Code must be at least 3 characters.');
  end if;
  if p_plan_unlocked not in ('individual_paid', 'studio_paid') then
    return jsonb_build_object('error', 'Invalid plan target.');
  end if;
  if coalesce(p_max_uses, 0) < 1 then
    return jsonb_build_object('error', 'Max redemptions must be at least 1.');
  end if;
  if p_duration_days is not null and (p_duration_days < 1 or p_duration_days > 3650) then
    return jsonb_build_object('error', 'Access duration must be between 1 and 3650 days, or Lifetime.');
  end if;

  insert into public.coupons (code, plan_unlocked, max_uses, label, active, duration_days)
  values (v_code, p_plan_unlocked, p_max_uses, trim(coalesce(p_label, '')), coalesce(p_active, true), p_duration_days)
  on conflict (code) do update
    set plan_unlocked = excluded.plan_unlocked,
        max_uses = excluded.max_uses,
        label = excluded.label,
        active = excluded.active,
        duration_days = excluded.duration_days
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'code', v_row.code,
    'duration_days', v_row.duration_days
  );
end;
$$;

revoke all on function public.upsert_beta_coupon(text, text, integer, text, boolean, integer) from anon, public;
grant execute on function public.upsert_beta_coupon(text, text, integer, text, boolean, integer) to authenticated;

-- 5. Update delete_my_account to preserve billing_events & coupon_redemptions by normalized email
create or replace function public.delete_my_account(p_confirm text default ''::text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_prof record;
  v_auth_email text;
  v_email text;
  v_other_admins integer := 0;
  v_owned_ws record;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Authentication required.');
  end if;
  if trim(coalesce(p_confirm, '')) <> 'DELETE' then
    return jsonb_build_object('error', 'Type DELETE to confirm account deletion.');
  end if;

  select * into v_prof from public.profiles where id = v_uid;
  select lower(trim(email)) into v_auth_email from auth.users where id = v_uid;
  v_email := lower(trim(coalesce(nullif(v_auth_email, ''), v_prof.email, '')));

  if coalesce(v_prof.role, '') = 'wedhub_admin' then
    select count(*) into v_other_admins
    from public.platform_admins
    where role = 'wedhub_admin' and lower(trim(email)) <> v_email;
    if v_other_admins = 0 then
      return jsonb_build_object('error', 'Cannot delete the last WedHub Admin account.');
    end if;
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);
  perform set_config('wedhub.account_deleted_logged', 'true', true);

  if v_prof.id is not null or v_email <> '' then
    insert into public.deleted_accounts (
      original_user_id, name, email, phone, agency, role, plan,
      wedding_focus, coupon_code_used, invoice_refs, original_created_at, deleted_at
    ) values (
      v_uid,
      coalesce(v_prof.name, ''),
      coalesce(nullif(v_email, ''), v_prof.email, ''),
      coalesce(v_prof.phone, ''),
      coalesce(v_prof.agency, ''),
      coalesce(v_prof.role, 'individual_editor'),
      coalesce(v_prof.plan, 'individual_free'),
      coalesce(v_prof.wedding_focus, 'western'),
      coalesce(v_prof.coupon_code_used, ''),
      coalesce(v_prof.invoice_refs, '{}'),
      v_prof.created_at,
      now()
    );
  end if;

  -- Preserve historical billing_events and coupon_redemptions by normalized email before removing auth.users.
  -- prevent_billing_events_mutation_fn() allows trusted RPCs to fill blank user_email / original_user_id only.
  if to_regclass('public.billing_events') is not null then
    update public.billing_events
    set user_email = coalesce(nullif(lower(trim(user_email)), ''), v_email),
        original_user_id = coalesce(original_user_id, v_uid)
    where user_id = v_uid;
  end if;

  if to_regclass('public.coupon_redemptions') is not null then
    update public.coupon_redemptions
    set user_email = coalesce(nullif(lower(trim(user_email)), ''), v_email),
        original_user_id = coalesce(original_user_id, v_uid)
    where user_id = v_uid;
  end if;

  -- Automatically detach any remaining Studio Editors back to Solo (Basic) before deleting owned workspaces
  for v_owned_ws in
    select id
    from public.workspaces
    where owner_id = v_uid and id <> '11111111-1111-4111-8111-111111111101'::uuid
  loop
    perform public.detach_studio_members_from_workspace(v_owned_ws.id, v_uid);
  end loop;

  -- Personal workspace data is still wiped cleanly
  delete from public.liked_tracks where user_id = v_uid;
  delete from public.playlists where owner_id = v_uid and scope = 'personal';

  if v_email <> '' then
    delete from public.studio_members where lower(trim(email)) = v_email;
    delete from public.curator_team where lower(trim(email)) = v_email;
    delete from public.platform_admins where lower(trim(email)) = v_email;
    delete from public.invites where lower(trim(invited_email)) = v_email;
  end if;
  if coalesce(lower(trim(v_prof.email)), '') <> '' and lower(trim(v_prof.email)) <> v_email then
    delete from public.studio_members where lower(trim(email)) = lower(trim(v_prof.email));
    delete from public.curator_team where lower(trim(email)) = lower(trim(v_prof.email));
    delete from public.platform_admins where lower(trim(email)) = lower(trim(v_prof.email));
    delete from public.invites where lower(trim(invited_email)) = lower(trim(v_prof.email));
  end if;
  delete from public.invites where created_by = v_uid or accepted_by = v_uid;

  delete from public.workspaces
  where owner_id = v_uid
    and id <> '11111111-1111-4111-8111-111111111101'::uuid
    and (coalesce(v_prof.role, '') <> 'studio_editor' or kind = 'individual');

  delete from public.profiles where id = v_uid;
  delete from auth.users where id = v_uid;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.delete_my_account(text) from anon, public;
grant execute on function public.delete_my_account(text) to authenticated;

-- 6. Update sync_my_plan_entitlement to also expire studio_trial via trial_ends_at & stamp user_email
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
  v_email text := '';
  v_downgraded boolean := false;
  v_prev_plan text;
  v_ended_at timestamptz;
  v_ws_exp timestamptz;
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

  v_email := lower(trim(coalesce(v_prof.email, '')));

  if v_prof.workspace_id is not null then
    select id, owner_id, plan, billing_cycle, plan_expires_at, trial_ends_at, plan_status,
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
    update public.workspaces set plan_status = 'expired' where id = v_ws.id;
    if v_ws.owner_id = v_uid then
      update public.profiles
      set plan_status = 'expired', updated_at = now()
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

  v_ws_exp := case
    when v_ws.id is not null and v_ws.plan = 'studio_trial'
      then coalesce(v_ws.plan_expires_at, v_ws.trial_ends_at)
    when v_ws.id is not null
      then v_ws.plan_expires_at
    else null
  end;

  -- Case B: Workspace plan or trial expired
  if v_ws.id is not null
     and v_ws.plan in ('individual_paid', 'studio_paid', 'studio_trial')
     and v_ws_exp is not null
     and v_ws_exp <= now() then
    v_prev_plan := v_ws.plan;
    v_ended_at := v_ws_exp;
    v_is_beta := (v_ws.billing_cycle = 'beta' or v_prof.billing_cycle = 'beta' or coalesce(v_prof.beta_code_used, '') <> '' or v_prev_plan = 'studio_trial');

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
          trial_ends_at = null,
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
      user_id, original_user_id, user_email, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, discount_code, admin_note, created_at
    )
    select
      v_uid, v_uid, v_email, v_ws.id,
      case when v_is_beta then 'beta_ended' else 'downgraded' end,
      v_prev_plan,
      case when v_is_beta then 'beta' else 'free' end,
      0, 'INR',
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
    v_is_beta := (v_prof.billing_cycle = 'beta' or coalesce(v_prof.beta_code_used, '') <> '' or v_prev_plan = 'studio_trial');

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
          trial_ends_at = null,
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
      user_id, original_user_id, user_email, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, discount_code, admin_note, created_at
    )
    select
      v_uid, v_uid, v_email, v_prof.workspace_id,
      case when v_is_beta then 'beta_ended' else 'downgraded' end,
      v_prev_plan,
      case when v_is_beta then 'beta' else 'free' end,
      0, 'INR',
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

-- 7. Update redeem_coupon_code to block re-claiming by normalized email across deleted accounts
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

  select lower(trim(coalesce(email, ''))), email_confirmed_at into v_email, v_confirmed
  from auth.users where id = v_uid;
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

  -- Check both current account/workspace AND prior deleted accounts sharing this normalized email
  if not coalesce(v_coupon.allow_email_reuse, false) then
    if exists (
      select 1 from public.coupon_redemptions r
      where r.coupon_id = v_coupon.id
        and (
          r.user_id = v_uid
          or r.original_user_id = v_uid
          or (v_ws_id is not null and r.workspace_id = v_ws_id)
          or (v_email <> '' and lower(trim(coalesce(r.user_email, ''))) = v_email)
        )
    ) or (
      v_email <> '' and exists (
        select 1 from public.billing_events be
        where be.event_type = 'code_redeemed'
          and upper(coalesce(be.discount_code, '')) = upper(v_coupon.code)
          and be.user_email = v_email
      )
    ) then
      return jsonb_build_object('error', 'This email address has already redeemed this coupon code.');
    end if;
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

  insert into public.coupon_redemptions (coupon_id, user_id, original_user_id, user_email, workspace_id, plan_unlocked, expires_at)
  values (v_coupon.id, v_uid, v_uid, v_email, v_ws_id, v_coupon.plan_unlocked, v_expires_at);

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
    user_id, original_user_id, user_email, workspace_id, event_type, plan, billing_cycle,
    amount_inr, currency, payment_method_type, discount_code, admin_note
  )
  values (
    v_uid, v_uid, v_email, v_ws_id, 'code_redeemed', v_coupon.plan_unlocked, 'beta',
    0, 'INR', 'coupon', v_coupon.code,
    case
      when v_coupon.duration_days is not null
        then 'Coupon redeemed (' || v_coupon.duration_days || ' ' || case when v_coupon.duration_days = 1 then 'day' else 'days' end || ')'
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

-- 8. Block repeat free Studio Pro trial across deleted & re-created accounts (both onboarding overloads)
create or replace function public._email_has_prior_trial(p_email text, p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce(lower(trim(p_email)), '') <> ''
    and (
      exists (
        select 1 from public.billing_events be
        where be.user_email = lower(trim(p_email))
          and (be.plan = 'studio_trial' or be.event_type in ('beta_started', 'code_redeemed'))
      )
      or exists (
        select 1 from public.coupon_redemptions r
        where lower(trim(coalesce(r.user_email, ''))) = lower(trim(p_email))
      )
      or (
        to_regclass('public.deleted_accounts') is not null
        and exists (
          select 1 from public.deleted_accounts d
          where lower(trim(coalesce(d.email, ''))) = lower(trim(p_email))
            and d.plan in ('studio_trial', 'studio_paid')
        )
      )
    );
$$;

revoke all on function public._email_has_prior_trial(text, uuid) from public, anon, authenticated;

create or replace function public.complete_user_onboarding(
  p_name text,
  p_phone text default ''::text,
  p_agency text default ''::text,
  p_workspace_type text default 'individual'::text,
  p_studio_role text default 'studio_admin'::text,
  p_avatar jsonb default '{"type": "character", "value": "char-director"}'::jsonb,
  p_wedding_focus text default 'both'::text,
  p_terms_accepted boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_ws_id uuid;
  v_cur_role text;
  v_cur_plan text;
  v_is_staff boolean := false;
  v_is_invited boolean := false;
  v_trial_blocked boolean := false;
  v_role text;
  v_plan text;
  v_kind text;
  v_agency text;
  v_billing jsonb;
  v_cycle text := 'free';
  v_started timestamptz := null;
  v_expires timestamptz := null;
  v_focus text := case
    when p_wedding_focus in ('western', 'south_asian', 'both') then p_wedding_focus
    else 'both'
  end;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if not coalesce(p_terms_accepted, false) then
    return jsonb_build_object('error', 'You must accept the Terms & Beta Agreement and Privacy Policy to continue.');
  end if;

  select lower(trim(coalesce(email, ''))), email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  select workspace_id, role, plan into v_ws_id, v_cur_role, v_cur_plan
  from public.profiles where id = v_uid;

  select (
    v_cur_role in ('wedhub_admin', 'wedhub_team')
    or (
      v_confirmed is not null and (
        exists(select 1 from public.platform_admins where lower(trim(email)) = v_email)
        or exists(select 1 from public.curator_team where lower(trim(email)) = v_email)
      )
    )
  ) into v_is_staff;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  if v_is_staff then
    update public.profiles
    set name = coalesce(nullif(trim(p_name), ''), name),
        phone = coalesce(nullif(trim(p_phone), ''), phone),
        avatar = coalesce(p_avatar, avatar),
        needs_onboarding = false,
        terms_accepted_at = coalesce(terms_accepted_at, now()),
        wedding_focus = v_focus,
        updated_at = now()
    where id = v_uid;
    return jsonb_build_object('ok', true, 'role', v_cur_role, 'plan', v_cur_plan, 'staff', true);
  end if;

  select (
    v_cur_role = 'studio_editor'
    or exists(select 1 from public.invites where accepted_by = v_uid)
    or exists(select 1 from public.workspaces w where w.id = v_ws_id and w.owner_id is not null and w.owner_id <> v_uid)
  ) into v_is_invited;

  if v_is_invited then
    update public.profiles
    set name = coalesce(nullif(trim(p_name), ''), name),
        phone = coalesce(trim(p_phone), ''),
        avatar = coalesce(p_avatar, avatar),
        wedding_focus = v_focus,
        terms_accepted_at = coalesce(terms_accepted_at, now()),
        needs_onboarding = false,
        updated_at = now()
    where id = v_uid;

    return jsonb_build_object('ok', true, 'role', v_cur_role, 'plan', v_cur_plan, 'invited', true);
  end if;

  if p_workspace_type = 'studio' then
    v_trial_blocked := public._email_has_prior_trial(v_email, v_uid);
    if v_trial_blocked then
      v_kind := 'individual';
      v_plan := 'individual_free';
      v_role := 'individual_editor';
      v_agency := coalesce(nullif(trim(p_agency), ''), 'Freelance Filmmaker');
      v_billing := jsonb_build_object('status', 'Solo (Basic) · Prior Trial Used');
    else
      v_kind := 'studio';
      v_plan := 'studio_trial';
      v_cycle := 'beta';
      v_started := now();
      v_expires := now() + interval '14 days';
      v_role := case when p_studio_role = 'studio_editor' then 'studio_editor' else 'studio_admin' end;
      v_agency := coalesce(nullif(trim(p_agency), ''), 'Wedding Studio');
      v_billing := jsonb_build_object('status', 'Trial Active (14 days left)');
    end if;
  else
    v_kind := 'individual';
    v_plan := 'individual_free';
    v_role := 'individual_editor';
    v_agency := coalesce(nullif(trim(p_agency), ''), 'Freelance Filmmaker');
    v_billing := jsonb_build_object('status', 'Solo (Basic)');
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      phone = coalesce(trim(p_phone), ''),
      agency = v_agency,
      role = v_role,
      plan = v_plan,
      current_plan = v_plan,
      billing_cycle = v_cycle,
      plan_started_at = coalesce(v_started, plan_started_at),
      plan_expires_at = v_expires,
      plan_status = 'active',
      beta_started_at = case when v_plan = 'studio_trial' then coalesce(beta_started_at, now()) else beta_started_at end,
      avatar = coalesce(p_avatar, avatar),
      wedding_focus = v_focus,
      terms_accepted_at = coalesce(terms_accepted_at, now()),
      needs_onboarding = false,
      updated_at = now()
  where id = v_uid;

  if v_ws_id is not null then
    update public.workspaces
    set name = v_agency,
        kind = v_kind,
        plan = v_plan,
        billing_cycle = v_cycle,
        plan_started_at = coalesce(v_started, plan_started_at),
        plan_expires_at = v_expires,
        plan_status = 'active',
        wedding_focus = v_focus,
        billing = v_billing,
        trial_ends_at = v_expires
    where id = v_ws_id;
  end if;

  if v_plan = 'studio_trial' then
    insert into public.billing_events (
      user_id, original_user_id, user_email, workspace_id, event_type, plan, billing_cycle,
      amount_inr, currency, payment_method_type, admin_note
    )
    values (
      v_uid, v_uid, v_email, v_ws_id, 'beta_started', 'studio_trial', 'beta',
      0, 'INR', 'beta', '14-day Studio Pro trial started'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'role', v_role,
    'plan', v_plan,
    'invited', false,
    'trialBlocked', v_trial_blocked
  );
end;
$$;

create or replace function public.complete_user_onboarding(
  p_name text,
  p_phone text default ''::text,
  p_agency text default ''::text,
  p_workspace_type text default 'individual'::text,
  p_studio_role text default 'studio_admin'::text,
  p_avatar jsonb default '{"type": "character", "value": "char-director"}'::jsonb
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.complete_user_onboarding(
    p_name, p_phone, p_agency, p_workspace_type, p_studio_role, p_avatar, 'both', true
  );
$$;

-- 9. Update get_my_plan_history: link verified-email payment/redemption history, hide admin_note
create or replace function public.get_my_plan_history()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_auth_email text := '';
  v_confirmed timestamptz;
  v_prof record;
  v_ws record;
  v_events jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  perform public.sync_my_plan_entitlement();

  select lower(trim(coalesce(email, ''))), email_confirmed_at
  into v_auth_email, v_confirmed
  from auth.users where id = v_uid;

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
    'is_previous_account', (be.user_id is distinct from v_uid),
    'created_at', be.created_at
  ) order by be.created_at desc), '[]'::jsonb)
  into v_events
  from public.billing_events be
  where be.user_id = v_uid
     or (
       v_confirmed is not null
       and v_auth_email <> ''
       and be.user_email = v_auth_email
       and be.user_id is distinct from v_uid
       and be.event_type in ('payment_succeeded', 'payment_failed', 'refund', 'code_redeemed')
     );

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

-- 10. Update admin_list_customer_histories: link events across deleted & re-created accounts by email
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
        'previous_accounts_count', (
          select count(*)::integer
          from public.deleted_accounts d
          where lower(trim(coalesce(d.email, ''))) = lower(trim(coalesce(p.email, '')))
            and lower(trim(coalesce(p.email, ''))) <> ''
        ),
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
             or (lower(trim(coalesce(p.email, ''))) <> '' and be.user_email = lower(trim(coalesce(p.email, ''))))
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
            'is_previous_account', (be.user_id is distinct from p.id),
            'created_at', be.created_at
          ) order by be.created_at desc)
          from public.billing_events be
          where be.user_id = p.id
             or (lower(trim(coalesce(p.email, ''))) <> '' and be.user_email = lower(trim(coalesce(p.email, ''))))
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
        'previous_accounts_count', 0,
        'total_paid_inr', coalesce((
          select sum(
            case
              when be.event_type = 'payment_succeeded' then coalesce(be.amount_inr, 0)
              when be.event_type = 'refund' then -abs(coalesce(be.amount_inr, 0))
              else 0
            end
          )
          from public.billing_events be
          where lower(trim(coalesce(d.email, ''))) <> ''
            and be.user_email = lower(trim(coalesce(d.email, '')))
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
            'is_previous_account', true,
            'created_at', be.created_at
          ) order by be.created_at desc)
          from public.billing_events be
          where lower(trim(coalesce(d.email, ''))) <> ''
            and be.user_email = lower(trim(coalesce(d.email, '')))
        ), '[]'::jsonb)
      ) as row_obj
    from public.deleted_accounts d
    where not exists (
      select 1 from public.profiles p
      where lower(trim(coalesce(p.email, ''))) = lower(trim(coalesce(d.email, '')))
        and lower(trim(coalesce(d.email, ''))) <> ''
    )
  ) combined;

  return v_rows;
end;
$$;

revoke all on function public.admin_list_customer_histories() from anon, public;
grant execute on function public.admin_list_customer_histories() to authenticated;
