-- Migration 012 (Phase 1): Additive Beta QA & Refinement Schema, Granular RLS,
-- Atomic Rate-Limited Coupons, Feedback Table, Playlist Attribution, and Verified-Email Auth Guards.

-- 1. Extend tracks (songs), prebuilt_playlists, playlists, profiles, workspaces, and couple_portals
alter table public.tracks
  add column if not exists catalog_style text not null default 'both'
    check (catalog_style in ('western', 'south_asian', 'both')),
  add column if not exists hidden_tags text[] not null default array[]::text[];

alter table public.prebuilt_playlists
  add column if not exists catalog_style text not null default 'both'
    check (catalog_style in ('western', 'south_asian', 'both'));

alter table public.playlists
  add column if not exists catalog_style text not null default 'both'
    check (catalog_style in ('western', 'south_asian', 'both'));

alter table public.profiles
  add column if not exists wedding_focus text not null default 'western'
    check (wedding_focus in ('western', 'south_asian')),
  add column if not exists terms_accepted_at timestamptz,
  add column if not exists pending_manual_refund boolean not null default false,
  add column if not exists previous_plan text not null default '',
  add column if not exists cancelled_pro_at timestamptz,
  add column if not exists coupon_code_used text not null default '',
  add column if not exists invoice_refs text[] not null default array[]::text[];

alter table public.workspaces
  add column if not exists wedding_focus text not null default 'western'
    check (wedding_focus in ('western', 'south_asian'));

alter table public.couple_portals
  add column if not exists catalog_style text not null default 'western'
    check (catalog_style in ('western', 'south_asian', 'both')),
  add column if not exists client_name text not null default '',
  add column if not exists wedding_month integer,
  add column if not exists wedding_year integer;

-- Backfill couple_portals metadata from existing clients & couples where empty
do $$
begin
  update public.couple_portals cp
  set client_name = coalesce(nullif(cp.client_name, ''), cl.name, ''),
      wedding_month = coalesce(
        cp.wedding_month,
        case lower(split_part(coalesce(c.wedding_date, ''), ' ', 1))
          when 'jan' then 1 when 'feb' then 2 when 'mar' then 3 when 'apr' then 4
          when 'may' then 5 when 'jun' then 6 when 'jul' then 7 when 'aug' then 8
          when 'sep' then 9 when 'oct' then 10 when 'nov' then 11 when 'dec' then 12
          else 12
        end
      ),
      wedding_year = coalesce(
        cp.wedding_year,
        nullif(regexp_replace(split_part(coalesce(c.wedding_date, ''), ' ', 2), '[^0-9]', '', 'g'), '')::integer,
        2026
      )
  from public.clients cl
  left join public.couples c on c.client_id = cl.id
  where cp.client_id = cl.id and (cp.couple_id = c.id or c.id is null);
end $$;

create index if not exists idx_tracks_catalog_style on public.tracks(catalog_style);
create index if not exists idx_tracks_created_at_desc on public.tracks(created_at desc);
create index if not exists idx_playlists_created_at_asc on public.playlists(created_at asc);

-- 2. Playlist Item Attribution Table + Sync Trigger + Strict RLS
create table if not exists public.playlist_items (
  id uuid primary key default gen_random_uuid(),
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  track_id uuid not null references public.tracks(id) on delete cascade,
  added_by uuid references auth.users(id) on delete set null,
  position integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists idx_playlist_items_playlist_id on public.playlist_items(playlist_id);
create index if not exists idx_playlist_items_added_by on public.playlist_items(added_by);
create index if not exists idx_playlist_items_track_id on public.playlist_items(track_id);

-- Backfill existing playlists.track_ids into playlist_items only if a playlist has no items yet
insert into public.playlist_items (playlist_id, track_id, added_by, position)
select p.id, t.tid, p.owner_id, (t.ord - 1)::integer
from public.playlists p
cross join lateral unnest(p.track_ids) with ordinality as t(tid, ord)
join public.tracks tr on tr.id = t.tid
where not exists (select 1 from public.playlist_items pi where pi.playlist_id = p.id);

create or replace function public.sync_playlist_track_ids_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pl_id uuid := coalesce(new.playlist_id, old.playlist_id);
  v_ids uuid[];
begin
  perform set_config('wedhub.trusted_rpc', 'true', true);
  select coalesce(array_agg(track_id order by position asc, created_at asc, id asc), array[]::uuid[])
  into v_ids
  from public.playlist_items
  where playlist_id = v_pl_id;

  update public.playlists
  set track_ids = coalesce(v_ids, array[]::uuid[])
  where id = v_pl_id;
  return null;
end;
$$;

drop trigger if exists trg_sync_playlist_items on public.playlist_items;
create trigger trg_sync_playlist_items
  after insert or update or delete on public.playlist_items
  for each row execute function public.sync_playlist_track_ids_fn();

-- Guard shared playlist track_ids against direct client updates bypassing playlist_items
create or replace function public.guard_shared_playlist_update_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('wedhub.trusted_rpc', true) = 'true' or auth.uid() is null then
    return new;
  end if;
  if old.scope = 'shared' and public.my_role() not in ('studio_admin', 'wedhub_admin', 'wedhub_team') then
    raise exception 'Only Studio Managers can modify shared playlists directly.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_shared_playlist_update on public.playlists;
create trigger trg_guard_shared_playlist_update
  before update on public.playlists
  for each row execute function public.guard_shared_playlist_update_fn();

alter table public.playlist_items enable row level security;

drop policy if exists "playlists_ws_all" on public.playlists;
drop policy if exists "playlists_select" on public.playlists;
drop policy if exists "playlists_insert" on public.playlists;
drop policy if exists "playlists_update" on public.playlists;
drop policy if exists "playlists_delete" on public.playlists;

create policy "playlists_select" on public.playlists for select
  using (
    (scope = 'personal' and owner_id = auth.uid())
    or (scope = 'shared' and workspace_id = public.my_workspace_id())
  );

create policy "playlists_insert" on public.playlists for insert
  with check (
    owner_id = auth.uid()
    and (workspace_id is null or workspace_id = public.my_workspace_id())
    and (
      scope = 'personal'
      or (scope = 'shared' and public.my_role() in ('studio_admin', 'wedhub_admin', 'wedhub_team'))
    )
  );

create policy "playlists_update" on public.playlists for update
  using (
    (scope = 'personal' and owner_id = auth.uid())
    or (scope = 'shared' and workspace_id = public.my_workspace_id() and public.my_role() in ('studio_admin', 'wedhub_admin', 'wedhub_team'))
  )
  with check (
    (scope = 'personal' and owner_id = auth.uid())
    or (scope = 'shared' and workspace_id = public.my_workspace_id() and public.my_role() in ('studio_admin', 'wedhub_admin', 'wedhub_team'))
  );

create policy "playlists_delete" on public.playlists for delete
  using (
    (scope = 'personal' and owner_id = auth.uid())
    or (scope = 'shared' and workspace_id = public.my_workspace_id() and public.my_role() in ('studio_admin', 'wedhub_admin', 'wedhub_team'))
  );

drop policy if exists "playlist_items_select" on public.playlist_items;
drop policy if exists "playlist_items_insert" on public.playlist_items;
drop policy if exists "playlist_items_delete" on public.playlist_items;

create policy "playlist_items_select" on public.playlist_items for select
  using (
    exists (
      select 1 from public.playlists p
      where p.id = playlist_id
        and ((p.scope = 'personal' and p.owner_id = auth.uid()) or (p.scope = 'shared' and p.workspace_id = public.my_workspace_id()))
    )
  );

create policy "playlist_items_insert" on public.playlist_items for insert
  with check (
    added_by = auth.uid()
    and exists (
      select 1 from public.playlists p
      left join public.workspaces w on w.id = p.workspace_id
      where p.id = playlist_id
        and (
          (p.scope = 'personal' and p.owner_id = auth.uid())
          or (p.scope = 'shared' and p.workspace_id = public.my_workspace_id() and coalesce(w.plan, '') in ('studio_trial', 'studio_paid'))
        )
    )
  );

create policy "playlist_items_delete" on public.playlist_items for delete
  using (
    exists (
      select 1 from public.playlists p
      where p.id = playlist_id
        and (
          (p.scope = 'personal' and p.owner_id = auth.uid())
          or (
            p.scope = 'shared'
            and p.workspace_id = public.my_workspace_id()
            and (
              added_by = auth.uid()
              or public.my_role() in ('studio_admin', 'wedhub_admin', 'wedhub_team')
            )
          )
        )
    )
  );

revoke all on table public.playlist_items from anon;
grant select, insert, delete on public.playlist_items to authenticated;

-- Allow Studio Editors to add Clients cleanly (still protecting deletes/team to Studio Managers)
drop policy if exists "clients_owner_write" on public.clients;
create policy "clients_owner_write" on public.clients for insert
  with check (workspace_id = public.my_workspace_id() and owner_id = auth.uid());

drop policy if exists "clients_manager_update_delete" on public.clients;
create policy "clients_manager_update_delete" on public.clients for update
  using (workspace_id = public.my_workspace_id() and (public.my_role() in ('studio_admin', 'individual_editor') or public.is_wedhub_admin()))
  with check (workspace_id = public.my_workspace_id() and (public.my_role() in ('studio_admin', 'individual_editor') or public.is_wedhub_admin()));

drop policy if exists "clients_manager_delete" on public.clients;
create policy "clients_manager_delete" on public.clients for delete
  using (workspace_id = public.my_workspace_id() and (public.my_role() in ('studio_admin', 'individual_editor') or public.is_wedhub_admin()));

-- 3. Verified-Email Admin Helper & Sensitive Column Guard Extensions
create or replace function public.is_wedhub_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists(
    select 1 from public.profiles p
    join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.role = 'wedhub_admin' and u.email_confirmed_at is not null
  ) or exists(
    select 1 from public.platform_admins pa
    join auth.users u on lower(u.email) = lower(pa.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null and pa.role = 'wedhub_admin'
  );
$$;

create or replace function public.is_wedhub_curator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists(
    select 1 from public.profiles p
    join auth.users u on u.id = p.id
    where p.id = auth.uid()
      and p.role in ('wedhub_admin', 'wedhub_team')
      and u.email_confirmed_at is not null
  );
$$;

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
     or new.workspace_id is distinct from old.workspace_id
     or new.needs_onboarding is distinct from old.needs_onboarding
     or new.pending_manual_refund is distinct from old.pending_manual_refund
     or new.previous_plan is distinct from old.previous_plan
     or new.cancelled_pro_at is distinct from old.cancelled_pro_at
     or new.coupon_code_used is distinct from old.coupon_code_used
     or new.invoice_refs is distinct from old.invoice_refs then
    raise exception 'Direct modification of role, plan, billing, or workspace is not allowed.' using errcode = '42501';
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
     or new.kind is distinct from old.kind
     or new.owner_id is distinct from old.owner_id
     or new.trial_ends_at is distinct from old.trial_ends_at
     or new.billing is distinct from old.billing then
    raise exception 'Direct modification of workspace plan or billing is not allowed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- 4. Feedback Table + Tamper-Proof Trigger + Strict RLS
create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  user_name text not null default '',
  user_email text not null default '',
  plan text not null default '',
  page_url text not null default '',
  comment text not null check (length(trim(comment)) > 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_feedback_created_at on public.feedback(created_at desc);
create index if not exists idx_feedback_user_id on public.feedback(user_id);

alter table public.feedback enable row level security;

create or replace function public.populate_feedback_author_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_prof record;
  v_email text;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  select name, email, plan into v_prof from public.profiles where id = v_uid;
  select email into v_email from auth.users where id = v_uid;
  new.user_id := v_uid;
  new.user_name := coalesce(nullif(v_prof.name, ''), split_part(coalesce(v_email, ''), '@', 1), 'User');
  new.user_email := coalesce(nullif(v_prof.email, ''), v_email, '');
  new.plan := coalesce(v_prof.plan, 'individual_free');
  new.page_url := left(coalesce(new.page_url, ''), 260);
  new.comment := left(trim(coalesce(new.comment, '')), 2000);
  return new;
end;
$$;

drop trigger if exists trg_populate_feedback_author on public.feedback;
create trigger trg_populate_feedback_author
  before insert on public.feedback
  for each row execute function public.populate_feedback_author_fn();

drop policy if exists "feedback_insert_auth" on public.feedback;
create policy "feedback_insert_auth" on public.feedback for insert
  with check (auth.uid() is not null and user_id = auth.uid());

drop policy if exists "feedback_admin_select" on public.feedback;
create policy "feedback_admin_select" on public.feedback for select
  using (public.is_wedhub_admin());

revoke all on table public.feedback from anon;
grant select, insert on public.feedback to authenticated;

-- 5. Coupon Redemptions Extensions + Rate Limiting Table + Atomic Rule-Enforced Redemption
alter table public.coupon_redemptions
  add column if not exists user_email text not null default '';

update public.coupon_redemptions cr
set user_email = coalesce(nullif(cr.user_email, ''), p.email, '')
from public.profiles p
where cr.user_id = p.id;

create table if not exists public.coupon_redemption_attempts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  attempt_count integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz
);

alter table public.coupon_redemption_attempts enable row level security;
revoke all on table public.coupon_redemption_attempts from anon, authenticated;

create or replace function public.redeem_coupon_code(
  p_code text,
  p_studio_name text default '',
  p_wedding_focus text default ''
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
  v_attempt record;
  v_clean_code text := upper(trim(coalesce(p_code, '')));
  v_studio_name text := trim(coalesce(p_studio_name, ''));
  v_focus text := case when p_wedding_focus = 'south_asian' then 'south_asian' else 'western' end;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Please sign in first.');
  end if;

  select email, email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  if v_confirmed is null then
    return jsonb_build_object('error', 'Verify your email before redeeming a code.');
  end if;

  -- Rate limit: max 10 coupon attempts per 15 minutes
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
    return jsonb_build_object('error', 'Enter a promo or beta code.');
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
    return jsonb_build_object('error', 'Invalid promo or beta code.');
  end if;
  if not v_coupon.active then
    return jsonb_build_object('error', 'This promo code is currently inactive.');
  end if;
  if v_coupon.expires_at is not null and v_coupon.expires_at <= now() then
    return jsonb_build_object('error', 'This promo code has expired.');
  end if;
  if v_coupon.used_count >= v_coupon.max_uses then
    return jsonb_build_object('error', 'This coupon code has reached its maximum user limit.');
  end if;

  -- Active plan guard (Section 6.3):
  -- Users already on an active paid/beta plan cannot redeem another code until current plan ends,
  -- EXCEPT Individual (Free or Pro) users redeeming a Studio Pro code.
  if v_cur_plan in ('studio_paid') then
    return jsonb_build_object('error', 'You already have an active Studio Pro plan.');
  end if;
  if v_cur_plan = 'studio_trial' and v_coupon.plan_unlocked <> 'studio_paid' then
    return jsonb_build_object('error', 'Studio Trial accounts cannot redeem an Individual Pro code.');
  end if;
  if v_cur_plan = 'individual_paid' and v_coupon.plan_unlocked <> 'studio_paid' then
    return jsonb_build_object('error', 'You already have an active Individual Pro plan. You can only redeem a Studio Pro upgrade code.');
  end if;

  if exists (
    select 1 from public.coupon_redemptions
    where coupon_id = v_coupon.id
      and (user_id = v_uid or (v_ws_id is not null and workspace_id = v_ws_id))
  ) then
    return jsonb_build_object('error', 'You have already redeemed this coupon code.');
  end if;

  -- Global beta testing cap check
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
    return jsonb_build_object('error', 'All beta spots for this plan tier have been claimed.');
  end if;

  -- If Individual user is upgrading via Studio Pro code, collect Studio Name & Primary Wedding Focus first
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

  insert into public.coupon_redemptions (coupon_id, user_id, user_email, workspace_id, plan_unlocked)
  values (v_coupon.id, v_uid, lower(coalesce(v_email, '')), v_ws_id, v_coupon.plan_unlocked);

  update public.coupons
  set used_count = used_count + 1
  where id = v_coupon.id;

  update public.profiles
  set plan = v_coupon.plan_unlocked,
      role = v_next_role,
      agency = case when v_studio_name <> '' then v_studio_name else agency end,
      wedding_focus = case when p_wedding_focus <> '' then v_focus else wedding_focus end,
      coupon_code_used = v_coupon.code,
      invoice_refs = array_append(coalesce(invoice_refs, array[]::text[]), 'BETA-' || v_coupon.code || '-' || to_char(now(), 'YYYYMMDD')),
      updated_at = now()
  where id = v_uid;

  if v_ws_id is not null then
    update public.workspaces
    set plan = v_coupon.plan_unlocked,
        kind = case when v_coupon.plan_unlocked like 'studio%' then 'studio' else 'individual' end,
        name = case when v_studio_name <> '' then v_studio_name else name end,
        wedding_focus = case when p_wedding_focus <> '' then v_focus else wedding_focus end,
        billing = jsonb_build_object('status', 'Beta Pro (' || v_coupon.code || ')'),
        trial_ends_at = null
    where id = v_ws_id;
  end if;

  -- Reset attempt counter on successful redemption
  delete from public.coupon_redemption_attempts where user_id = v_uid;

  return jsonb_build_object(
    'ok', true,
    'plan', v_coupon.plan_unlocked,
    'role', v_next_role
  );
end;
$$;

-- Convenience alias matching spec wording
create or replace function public.redeem_coupon(code_input text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  return public.redeem_coupon_code(code_input, '', '');
end;
$$;

revoke all on function public.redeem_coupon_code(text, text, text) from anon, public;
grant execute on function public.redeem_coupon_code(text, text, text) to authenticated;

revoke all on function public.redeem_coupon(text) from anon, public;
grant execute on function public.redeem_coupon(text) to authenticated;

-- 6. Explicit Invite Acceptance, Pending Manual Refund Flag & Verified-Email Provisioning
create or replace function public.provision_user_profile(p_user_id uuid, p_email text, p_meta jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_confirmed timestamptz;
  v_existing_id uuid;
  v_admin_role text;
  v_curator_role text;
  v_curator_name text;
  v_inv record;
  v_ws_id uuid;
  v_role text := 'individual_editor';
  v_plan text := 'individual_free';
  v_name text;
  v_agency text := '';
  v_is_staff boolean := false;
begin
  select id into v_existing_id from public.profiles where id = p_user_id;
  if v_existing_id is not null then
    return v_existing_id;
  end if;

  v_email := lower(trim(coalesce(p_email, '')));
  select email_confirmed_at into v_confirmed from auth.users where id = p_user_id;
  v_name := coalesce(nullif(p_meta->>'full_name', ''), nullif(p_meta->>'name', ''), split_part(v_email, '@', 1), 'User');

  if v_confirmed is not null and v_email <> '' then
    select role into v_admin_role
    from public.platform_admins where lower(email) = v_email limit 1;

    select role, name into v_curator_role, v_curator_name
    from public.curator_team where lower(email) = v_email limit 1;

    if v_admin_role is null and v_curator_role is null then
      select * into v_inv
      from public.invites
      where lower(invited_email) = v_email
        and role in ('wedhub_admin', 'wedhub_team')
        and accepted_at is null
        and expires_at > now()
      order by created_at desc
      limit 1;
    end if;
  end if;

  if v_admin_role is not null or v_curator_role is not null then
    v_is_staff := true;
    v_role := coalesce(v_admin_role, v_curator_role, 'wedhub_team');
    v_plan := 'studio_paid';
    v_agency := 'WedHub Team';
    v_name := coalesce(nullif(v_curator_name, ''), v_name);
    insert into public.workspaces (name, kind, plan, owner_id, billing)
    values ('WedHub Editorial', 'studio', 'studio_paid', p_user_id,
      jsonb_build_object('status', case when v_role = 'wedhub_admin' then 'Platform Admin' else 'WedHub Team' end))
    returning id into v_ws_id;
  elsif v_inv.id is not null then
    v_is_staff := true;
    v_role := v_inv.role;
    v_plan := 'studio_paid';
    v_agency := 'WedHub Team';
    v_name := coalesce(nullif(v_inv.invited_name, ''), v_name);
    insert into public.workspaces (name, kind, plan, owner_id, billing)
    values ('WedHub Editorial', 'studio', 'studio_paid', p_user_id,
      jsonb_build_object('status', case when v_role = 'wedhub_admin' then 'Platform Admin' else 'WedHub Team' end))
    returning id into v_ws_id;
  else
    -- Notice: Studio invites are NOT auto-accepted on signup anymore; user must explicitly confirm in-app
    v_agency := v_name || ' Workspace';
    insert into public.workspaces (name, kind, plan, owner_id)
    values (v_agency, 'individual', 'individual_free', p_user_id)
    returning id into v_ws_id;
  end if;

  insert into public.profiles (id, email, name, agency, role, plan, workspace_id, needs_onboarding)
  values (p_user_id, v_email, v_name, v_agency, v_role, v_plan, v_ws_id, (not v_is_staff))
  on conflict (id) do nothing;

  return p_user_id;
end;
$$;

revoke all on function public.provision_user_profile(uuid, text, jsonb) from anon, authenticated, public;

create or replace function public.get_pending_invite_details(p_token text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_plan text;
  v_inv record;
  v_ws_name text;
begin
  if v_uid is null then
    return jsonb_build_object('pending', null);
  end if;
  select lower(email), email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  if v_confirmed is null then
    return jsonb_build_object('pending', null);
  end if;
  select plan into v_plan from public.profiles where id = v_uid;

  if trim(coalesce(p_token, '')) <> '' then
    select * into v_inv
    from public.invites
    where token = trim(p_token)
      and accepted_at is null
      and expires_at > now()
    limit 1;
  else
    select * into v_inv
    from public.invites
    where lower(invited_email) = v_email
      and accepted_at is null
      and expires_at > now()
    order by created_at desc
    limit 1;
  end if;

  if v_inv.id is null then
    return jsonb_build_object('pending', null);
  end if;

  if coalesce(v_inv.invited_email, '') <> '' and lower(v_inv.invited_email) <> v_email then
    return jsonb_build_object('pending', null, 'mismatchError', 'This invite was issued for a different email address.');
  end if;

  select name into v_ws_name from public.workspaces where id = v_inv.studio_id;

  return jsonb_build_object(
    'pending', jsonb_build_object(
      'token', v_inv.token,
      'role', v_inv.role,
      'studioName', coalesce(v_ws_name, 'Wedding Studio'),
      'invitedEmail', v_inv.invited_email,
      'wouldCancelIndividualPro', (v_inv.role in ('studio_editor', 'studio_admin') and coalesce(v_plan, '') = 'individual_paid')
    )
  );
end;
$$;

revoke all on function public.get_pending_invite_details(text) from anon, public;
grant execute on function public.get_pending_invite_details(text) to authenticated;

create or replace function public.accept_invite(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_inv record;
  v_ws_plan text;
  v_ws_name text;
  v_cur_needs_ob boolean := true;
  v_old_plan text;
  v_old_ws uuid;
  v_target_role text;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Please sign in first.');
  end if;

  select email, email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  if v_confirmed is null then
    return jsonb_build_object('error', 'Verify your email address before accepting an invite.');
  end if;

  select needs_onboarding, plan, workspace_id into v_cur_needs_ob, v_old_plan, v_old_ws
  from public.profiles where id = v_uid;

  select * into v_inv from public.invites where token = trim(coalesce(p_token, '')) limit 1;

  if v_inv.id is null then
    return jsonb_build_object('error', 'Invite link not found.');
  end if;
  if v_inv.accepted_at is not null and v_inv.accepted_by <> v_uid then
    return jsonb_build_object('error', 'This invite link has already been claimed.');
  end if;
  if v_inv.expires_at < now() then
    return jsonb_build_object('error', 'This invite link has expired.');
  end if;
  if coalesce(v_inv.invited_email, '') <> '' and lower(v_inv.invited_email) <> lower(coalesce(v_email, '')) then
    return jsonb_build_object('error', 'This invite was issued for a different email address.');
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  if v_inv.role in ('wedhub_admin', 'wedhub_team') then
    insert into public.curator_team (name, email, role, status)
    values (coalesce(nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)), lower(v_email), v_inv.role, 'Active')
    on conflict (email) do update set role = excluded.role, status = 'Active';

    insert into public.platform_admins (email, role)
    values (lower(v_email), v_inv.role)
    on conflict (email) do update set role = excluded.role;

    update public.profiles
    set name = coalesce(nullif(name, ''), nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        role = v_inv.role,
        plan = 'studio_paid',
        agency = 'WedHub Team',
        needs_onboarding = false,
        updated_at = now()
    where id = v_uid;
  else
    v_target_role := case when v_inv.role = 'studio_admin' then 'studio_admin' else 'studio_editor' end;
    select plan, name into v_ws_plan, v_ws_name from public.workspaces where id = v_inv.studio_id;

    -- Record pending manual refund when an Individual (Pro) user accepts a Studio invite
    if coalesce(v_old_plan, '') = 'individual_paid' then
      update public.profiles
      set previous_plan = 'individual_paid',
          pending_manual_refund = true,
          cancelled_pro_at = now()
      where id = v_uid;

      if v_old_ws is not null and v_old_ws <> v_inv.studio_id then
        update public.workspaces
        set plan = 'individual_free',
            billing = jsonb_build_object('status', 'Cancelled (Pending Manual Refund)')
        where id = v_old_ws and owner_id = v_uid;
      end if;
    end if;

    update public.profiles
    set name = coalesce(nullif(name, ''), nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        role = v_target_role,
        workspace_id = v_inv.studio_id,
        agency = coalesce(v_ws_name, agency),
        plan = coalesce(v_ws_plan, 'studio_trial'),
        needs_onboarding = coalesce(v_cur_needs_ob, false),
        updated_at = now()
    where id = v_uid;

    update public.studio_members
    set status = 'Active', role = v_target_role
    where workspace_id = v_inv.studio_id and lower(email) = lower(v_email);

    if not found then
      insert into public.studio_members (workspace_id, name, email, role, status)
      values (
        v_inv.studio_id,
        coalesce(nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        lower(v_email),
        v_target_role,
        'Active'
      );
    end if;
  end if;

  update public.invites
  set accepted_at = now(), accepted_by = v_uid
  where id = v_inv.id;

  return jsonb_build_object(
    'ok', true,
    'role', v_inv.role,
    'studioName', coalesce(v_ws_name, 'Studio'),
    'cancelledPro', (coalesce(v_old_plan, '') = 'individual_paid' and v_inv.role in ('studio_editor', 'studio_admin'))
  );
end;
$$;

revoke all on function public.accept_invite(text) from anon, public;
grant execute on function public.accept_invite(text) to authenticated;

-- Keep sync_my_pending_invites strictly for Curator staff auto-join only; never auto-cancel customer plans
create or replace function public.sync_my_pending_invites()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_inv record;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false);
  end if;

  select email, email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  v_email := lower(coalesce(v_email, ''));
  if v_email = '' or v_confirmed is null then
    return jsonb_build_object('ok', false);
  end if;

  select * into v_inv
  from public.invites
  where lower(invited_email) = v_email
    and role in ('wedhub_admin', 'wedhub_team')
    and accepted_at is null
    and expires_at > now()
  order by created_at desc
  limit 1;

  if v_inv.id is not null then
    return public.accept_invite(v_inv.token);
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);
  update public.curator_team set status = 'Active'
  where lower(email) = v_email and status = 'Invited';

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.sync_my_pending_invites() from anon, public;
grant execute on function public.sync_my_pending_invites() to authenticated;

-- 7. Onboarding RPC supporting wedding_focus + mandatory terms acceptance + Curator bypass
create or replace function public.complete_user_onboarding(
  p_name text,
  p_phone text default '',
  p_agency text default '',
  p_workspace_type text default 'individual',
  p_studio_role text default 'studio_admin',
  p_avatar jsonb default '{"type":"character","value":"char-director"}'::jsonb,
  p_wedding_focus text default 'western',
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
  v_role text;
  v_plan text;
  v_kind text;
  v_agency text;
  v_billing jsonb;
  v_focus text := case when p_wedding_focus = 'south_asian' then 'south_asian' else 'western' end;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if not coalesce(p_terms_accepted, false) then
    return jsonb_build_object('error', 'You must accept the Terms & Beta Agreement and Privacy Policy to continue.');
  end if;

  select lower(email), email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  select workspace_id, role, plan into v_ws_id, v_cur_role, v_cur_plan
  from public.profiles where id = v_uid;

  select (
    v_cur_role in ('wedhub_admin', 'wedhub_team')
    or (
      v_confirmed is not null and (
        exists(select 1 from public.platform_admins where lower(email) = coalesce(v_email, ''))
        or exists(select 1 from public.curator_team where lower(email) = coalesce(v_email, ''))
      )
    )
  ) into v_is_staff;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  if v_is_staff then
    update public.profiles
    set needs_onboarding = false,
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
    v_kind := 'studio';
    v_plan := 'studio_trial';
    v_role := case when p_studio_role = 'studio_editor' then 'studio_editor' else 'studio_admin' end;
    v_agency := coalesce(nullif(trim(p_agency), ''), 'Wedding Studio');
    v_billing := jsonb_build_object('status', 'Trial Active (14 days left)');
  else
    v_kind := 'individual';
    v_plan := 'individual_free';
    v_role := 'individual_editor';
    v_agency := coalesce(nullif(trim(p_agency), ''), 'Freelance Filmmaker');
    v_billing := jsonb_build_object('status', 'Free Plan');
  end if;

  update public.profiles
  set name = coalesce(nullif(trim(p_name), ''), name),
      phone = coalesce(trim(p_phone), ''),
      agency = v_agency,
      role = v_role,
      plan = v_plan,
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
        wedding_focus = v_focus,
        billing = v_billing,
        trial_ends_at = case when v_plan = 'studio_trial' then now() + interval '14 days' else null end
    where id = v_ws_id;
  end if;

  return jsonb_build_object('ok', true, 'role', v_role, 'plan', v_plan, 'invited', false);
end;
$$;

revoke all on function public.complete_user_onboarding(text, text, text, text, text, jsonb, text, boolean) from anon, public;
grant execute on function public.complete_user_onboarding(text, text, text, text, text, jsonb, text, boolean) to authenticated;

-- 8. Rate-limited Public Couple Portal Catalog RPC (PIN-verified fallback / supplement)
create or replace function public.fetch_couple_portal_catalog(p_slug text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_portal record;
  v_attempt record;
  v_token_key text := '__TOKEN_LOCK__';
  v_computed text;
  v_tracks jsonb := '[]'::jsonb;
  v_events jsonb := '[]'::jsonb;
  v_feels jsonb := '[]'::jsonb;
  v_cli_name text;
  v_cpl_names text;
begin
  select * into v_portal
  from public.couple_portals
  where slug = trim(coalesce(p_slug, ''))
  limit 1;

  if v_portal.id is null then
    return jsonb_build_object('error', 'Portal not found');
  end if;

  select * into v_attempt
  from public.couple_portal_attempts
  where portal_slug = v_portal.slug and ip_hash = v_token_key;

  if v_attempt.locked_until is not null and v_attempt.locked_until > now() then
    return jsonb_build_object('ok', false, 'locked', true, 'error', 'Too many incorrect PIN attempts. Try again in 15 minutes.');
  end if;

  v_computed := encode(extensions.digest(convert_to(v_portal.pin_salt || ':' || trim(coalesce(p_pin, '')), 'UTF8'), 'sha256'), 'hex');
  if coalesce(v_portal.pin_hash, '') = '' or v_computed <> v_portal.pin_hash then
    insert into public.couple_portal_attempts (portal_slug, ip_hash, failed_count, locked_until, updated_at)
    values (v_portal.slug, v_token_key, 1, null, now())
    on conflict (portal_slug, ip_hash) do update
      set failed_count = public.couple_portal_attempts.failed_count + 1,
          locked_until = case when public.couple_portal_attempts.failed_count + 1 >= 5 then now() + interval '15 minutes' else null end,
          updated_at = now();
    return jsonb_build_object('ok', false, 'error', 'Incorrect PIN.');
  end if;

  delete from public.couple_portal_attempts where portal_slug = v_portal.slug and ip_hash = v_token_key;

  select name into v_cli_name from public.clients where id = v_portal.client_id;
  select names into v_cpl_names from public.couples where id = v_portal.couple_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'title', t.title, 'artist', t.artist, 'duration', t.duration,
    'source', t.source, 'url', t.url, 'spotify_url', t.spotify_url,
    'soundcloud_url', t.soundcloud_url, 'youtube_url', t.youtube_url,
    'events', t.events, 'feels', t.feels, 'genre', t.genre, 'culture', t.culture,
    'language', t.language, 'catalog_style', t.catalog_style, 'hidden_tags', t.hidden_tags
  ) order by t.created_at desc), '[]'::jsonb) into v_tracks
  from public.tracks t;

  select coalesce(taxonomies->'events', '[]'::jsonb), coalesce(taxonomies->'feels', '[]'::jsonb)
  into v_events, v_feels
  from public.app_config where id = 'global';

  return jsonb_build_object(
    'ok', true,
    'portal', jsonb_build_object(
      'id', v_portal.id,
      'slug', v_portal.slug,
      'clientName', coalesce(nullif(v_portal.client_name, ''), v_cli_name, 'Studio'),
      'coupleNames', coalesce(v_cpl_names, 'Couple'),
      'catalogStyle', coalesce(v_portal.catalog_style, 'western'),
      'weddingMonth', v_portal.wedding_month,
      'weddingYear', v_portal.wedding_year,
      'editorMessage', v_portal.editor_message,
      'proposedTracks', v_portal.proposed_tracks,
      'wishlistTrackIds', v_portal.wishlist_track_ids,
      'customLinks', v_portal.custom_links
    ),
    'tracks', v_tracks,
    'events', v_events,
    'feels', v_feels
  );
end;
$$;

revoke all on function public.fetch_couple_portal_catalog(text, text) from public;
grant execute on function public.fetch_couple_portal_catalog(text, text) to anon, authenticated;

-- 9. Admin-only Users, Feedback, and Coupons Management RPCs (Section 8)
create or replace function public.get_beta_coupon_stats()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ind_claimed integer := 0;
  v_stu_claimed integer := 0;
  v_coupons jsonb := '[]'::jsonb;
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;

  select count(*) into v_ind_claimed
  from public.coupon_redemptions where plan_unlocked = 'individual_paid';

  select count(*) into v_stu_claimed
  from public.coupon_redemptions where plan_unlocked = 'studio_paid';

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', c.id,
      'code', c.code,
      'plan_unlocked', c.plan_unlocked,
      'active', c.active,
      'max_uses', c.max_uses,
      'used_count', c.used_count,
      'label', c.label,
      'expires_at', c.expires_at,
      'created_at', c.created_at,
      'redemptions', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', r.id,
          'user_id', r.user_id,
          'user_email', coalesce(nullif(r.user_email, ''), p.email, ''),
          'redeemed_at', r.redeemed_at
        ) order by r.redeemed_at desc)
        from public.coupon_redemptions r
        left join public.profiles p on p.id = r.user_id
        where r.coupon_id = c.id
      ), '[]'::jsonb)
    ) order by c.created_at desc
  ), '[]'::jsonb) into v_coupons
  from public.coupons c;

  return jsonb_build_object(
    'individualClaimed', v_ind_claimed,
    'studioClaimed', v_stu_claimed,
    'coupons', v_coupons
  );
end;
$$;

create or replace function public.admin_revoke_coupon_redemption(p_redemption_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_red record;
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

  -- Downgrade user if they are currently on the unlocked beta plan (never altering staff)
  update public.profiles
  set plan = 'individual_free',
      role = case when role = 'studio_admin' then 'individual_editor' else role end,
      coupon_code_used = '',
      updated_at = now()
  where id = v_red.user_id and role not in ('wedhub_admin', 'wedhub_team');

  if v_red.workspace_id is not null then
    update public.workspaces
    set plan = 'individual_free',
        kind = 'individual',
        billing = '{"status":"Coupon Revoked"}'::jsonb
    where id = v_red.workspace_id and owner_id = v_red.user_id;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.admin_list_users()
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'name', p.name,
    'email', p.email,
    'phone', p.phone,
    'agency', p.agency,
    'role', p.role,
    'plan', p.plan,
    'wedding_focus', p.wedding_focus,
    'coupon_code_used', p.coupon_code_used,
    'invoice_refs', p.invoice_refs,
    'pending_manual_refund', p.pending_manual_refund,
    'previous_plan', p.previous_plan,
    'cancelled_pro_at', p.cancelled_pro_at,
    'created_at', p.created_at
  ) order by p.created_at desc), '[]'::jsonb) into v_rows
  from public.profiles p;

  return v_rows;
end;
$$;

create or replace function public.admin_list_feedback()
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', f.id,
    'user_id', f.user_id,
    'user_name', f.user_name,
    'user_email', f.user_email,
    'plan', f.plan,
    'page_url', f.page_url,
    'comment', f.comment,
    'created_at', f.created_at
  ) order by f.created_at desc), '[]'::jsonb) into v_rows
  from public.feedback f;

  return v_rows;
end;
$$;

create or replace function public.admin_mark_refund_resolved(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_wedhub_admin() then
    raise exception 'WedHub Admin required' using errcode = '42501';
  end if;
  perform set_config('wedhub.trusted_rpc', 'true', true);
  update public.profiles
  set pending_manual_refund = false,
      invoice_refs = array_append(coalesce(invoice_refs, array[]::text[]), 'REFUND-RESOLVED-' || to_char(now(), 'YYYYMMDD')),
      updated_at = now()
  where id = p_user_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.admin_revoke_coupon_redemption(uuid) from anon, public;
grant execute on function public.admin_revoke_coupon_redemption(uuid) to authenticated;

revoke all on function public.admin_list_users() from anon, public;
grant execute on function public.admin_list_users() to authenticated;

revoke all on function public.admin_list_feedback() from anon, public;
grant execute on function public.admin_list_feedback() to authenticated;

revoke all on function public.admin_mark_refund_resolved(uuid) from anon, public;
grant execute on function public.admin_mark_refund_resolved(uuid) to authenticated;
