// Runs migrations 048 + 049 (email-based billing/trial history across deleted accounts
// + custom 1..3650 day coupon durations) against throw-away local Postgres 17. Never touches production.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationDir = path.join(here, '../../supabase/migrations');
const mig048 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612280048'));
const mig049 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612290049'));
const PORT = 58800 + Math.floor(Math.random() * 800);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-email-hist-pg-'));

const ADMIN = '44444444-4444-4444-8444-444444444444';
const USER_V1 = '11111111-1111-4111-8111-111111111111';
const USER_V2 = '22222222-2222-4222-8222-222222222222';
const WS_V1 = 'aaaa0000-0000-4000-8000-000000000001';
const WS_V2 = 'bbbb0000-0000-4000-8000-000000000002';
const PL_V1 = 'f0000000-0000-4000-8000-000000000001';

let server;
let pool;

const SETUP = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (
    id uuid primary key,
    email text unique not null,
    email_confirmed_at timestamptz default now()
  );
  create or replace function auth.uid() returns uuid
  language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
  $$;
  create or replace function auth.role() returns text
  language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user);
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid(), auth.role() to anon, authenticated, service_role;

  create table public.workspaces (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    kind text not null default 'individual',
    plan text not null default 'individual_free',
    owner_id uuid,
    trial_ends_at timestamptz,
    plan_expires_at timestamptz,
    billing jsonb not null default '{"status":"Free Plan"}'::jsonb,
    wedding_focus text not null default 'both',
    created_at timestamptz not null default now()
  );

  create table public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    email text unique not null,
    name text not null default '',
    phone text not null default '',
    agency text not null default '',
    role text not null default 'individual_editor',
    plan text not null default 'individual_free',
    plan_expires_at timestamptz,
    workspace_id uuid references public.workspaces(id) on delete set null,
    needs_onboarding boolean not null default false,
    wedding_focus text not null default 'both',
    terms_accepted_at timestamptz,
    avatar jsonb default '{}'::jsonb,
    pending_manual_refund boolean not null default false,
    previous_plan text not null default '',
    cancelled_pro_at timestamptz,
    coupon_code_used text not null default '',
    invoice_refs text[] not null default array[]::text[],
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create table public.deleted_accounts (
    id uuid primary key default gen_random_uuid(),
    original_user_id uuid,
    name text default '',
    email text default '',
    phone text default '',
    agency text default '',
    role text default 'individual_editor',
    plan text default 'individual_free',
    wedding_focus text default 'both',
    coupon_code_used text default '',
    invoice_refs text[] default array[]::text[],
    original_created_at timestamptz,
    deleted_at timestamptz default now()
  );

  create table public.platform_admins (email text primary key, role text not null default 'wedhub_admin');
  create table public.curator_team (email text primary key, role text not null default 'wedhub_team');
  create table public.studio_members (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    name text not null,
    email text not null,
    role text not null default 'studio_editor',
    status text not null default 'Active'
  );
  create table public.invites (
    id uuid primary key default gen_random_uuid(),
    studio_id uuid,
    invited_email text,
    created_by uuid,
    accepted_by uuid
  );
  create table public.liked_tracks (user_id uuid not null, track_id uuid not null, primary key (user_id, track_id));
  create table public.playlists (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid,
    owner_id uuid,
    scope text not null default 'personal',
    title text not null,
    track_ids uuid[] not null default array[]::uuid[]
  );
  create table public.couple_portals (id uuid primary key default gen_random_uuid(), workspace_id uuid not null);
  create table public.usage_history (id uuid primary key default gen_random_uuid(), workspace_id uuid not null, client_id uuid);
  create table public.app_config (id text primary key, site_config jsonb not null default '{}'::jsonb);
  insert into public.app_config (id, site_config)
  values ('global', '{"maxBetaIndividualPro":25,"maxBetaStudioPro":25}'::jsonb);

  create table public.coupons (
    id uuid primary key default gen_random_uuid(),
    code text unique not null,
    plan_unlocked text not null,
    max_uses integer not null default 25,
    used_count integer not null default 0,
    label text not null default '',
    active boolean not null default true,
    duration_days integer,
    expires_at timestamptz,
    created_at timestamptz not null default now(),
    constraint coupons_duration_days_positive check (duration_days is null or duration_days > 0)
  );
  create table public.coupon_redemptions (
    id uuid primary key default gen_random_uuid(),
    coupon_id uuid not null references public.coupons(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    user_email text not null default '',
    workspace_id uuid references public.workspaces(id) on delete cascade,
    plan_unlocked text not null,
    redeemed_at timestamptz not null default now(),
    expires_at timestamptz
  );
  create table public.coupon_redemption_attempts (
    user_id uuid primary key,
    attempt_count integer not null default 0,
    window_started_at timestamptz not null default now(),
    locked_until timestamptz
  );

  create or replace function public.is_wedhub_admin() returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists(select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin');
  $$;
  create or replace function public.detach_studio_members_from_workspace(p_ws uuid, p_owner uuid) returns void
  language sql security definer set search_path = '' as $$
    select;
  $$;
  create or replace function public.get_beta_coupon_stats() returns jsonb
  language sql security definer set search_path = '' as $$
    select jsonb_build_object(
      'coupons', coalesce((
        select jsonb_agg(jsonb_build_object(
          'code', c.code,
          'duration_days', c.duration_days,
          'effective_status', case
            when not c.active then 'revoked'
            when greatest(c.used_count, (select count(*)::int from public.coupon_redemptions r where r.coupon_id = c.id)) >= c.max_uses then
              case
                when exists (
                  select 1 from public.coupon_redemptions r
                  where r.coupon_id = c.id
                    and (coalesce(r.expires_at, r.redeemed_at + make_interval(days => c.duration_days)) > now())
                ) then 'redeemed_active'
                else 'redeemed_expired'
              end
            else 'active'
          end
        )) from public.coupons c
      ), '[]'::jsonb)
    );
  $$;

  grant usage on schema public to anon, authenticated, service_role;
  grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

  insert into auth.users (id, email) values
    ('${ADMIN}', 'admin@wedhubhq.com'),
    ('${USER_V1}', 'repeat@studio.in');
  insert into public.platform_admins (email, role) values ('admin@wedhubhq.com', 'wedhub_admin');
  insert into public.workspaces (id, name, kind, plan, owner_id) values
    ('${WS_V1}', 'Old Studio', 'individual', 'individual_free', '${USER_V1}');
  insert into public.profiles (id, email, name, role, plan, workspace_id) values
    ('${ADMIN}', 'admin@wedhubhq.com', 'Admin', 'wedhub_admin', 'studio_paid', null),
    ('${USER_V1}', 'repeat@studio.in', 'Repeat User', 'individual_editor', 'individual_free', '${WS_V1}');
  insert into public.playlists (id, workspace_id, owner_id, scope, title) values
    ('${PL_V1}', '${WS_V1}', '${USER_V1}', 'personal', 'Old Playlist');
  insert into public.liked_tracks (user_id, track_id) values ('${USER_V1}', gen_random_uuid());
`;

before(async () => {
  server = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'pw',
    port: PORT,
    persistent: false
  });
  await server.initialise();
  await server.start();
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'postgres' });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, mig048), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig049), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('custom 1-day and 2-day coupons can be created, validated, redeemed, and expire cleanly', async () => {
  const c = await pool.connect();
  try {
    await c.query(`select set_config('request.jwt.claim.sub', '${ADMIN}', false)`);
    const bad0 = await c.query(`select public.upsert_beta_coupon('BAD0', 'individual_paid', 5, '', true, 0) as out`);
    assert.ok(bad0.rows[0].out.error);
    const badNeg = await c.query(`select public.upsert_beta_coupon('BADN', 'individual_paid', 5, '', true, -3) as out`);
    assert.ok(badNeg.rows[0].out.error);
    const badBig = await c.query(`select public.upsert_beta_coupon('BADB', 'individual_paid', 5, '', true, 4000) as out`);
    assert.ok(badBig.rows[0].out.error);

    const day1 = await c.query(`select public.upsert_beta_coupon('DAY1', 'individual_paid', 1, '1 day test', true, 1) as out`);
    assert.equal(day1.rows[0].out.ok, true);
    assert.equal(day1.rows[0].out.duration_days, 1);

    const day2 = await c.query(`select public.upsert_beta_coupon('DAY2', 'individual_paid', 5, '2 day test', true, 2) as out`);
    assert.equal(day2.rows[0].out.ok, true);
    assert.equal(day2.rows[0].out.duration_days, 2);

    // USER_V1 redeems DAY1
    await c.query(`select set_config('request.jwt.claim.sub', '${USER_V1}', false)`);
    const red = await c.query(`select public.redeem_coupon_code('DAY1') as out`);
    assert.equal(red.rows[0].out.ok, true);
    assert.equal(red.rows[0].out.duration_days, 1);

    // Check admin note singular wording
    const noteRes = await c.query(`select admin_note, user_email from public.billing_events where discount_code = 'DAY1' limit 1`);
    assert.equal(noteRes.rows[0].user_email, 'repeat@studio.in');
    assert.match(noteRes.rows[0].admin_note, /1 day/);

    // Active right now
    await c.query(`select set_config('request.jwt.claim.sub', '${ADMIN}', false)`);
    let stats = (await c.query(`select public.get_beta_coupon_stats() as out`)).rows[0].out.coupons;
    assert.equal(stats.find((x) => x.code === 'DAY1').effective_status, 'redeemed_active');

    // Backdate DAY1 redemption by 26 hours -> redeemed_expired
    await c.query(`update public.coupon_redemptions set redeemed_at = now() - interval '26 hours', expires_at = now() - interval '2 hours' where user_email = 'repeat@studio.in'`);
    stats = (await c.query(`select public.get_beta_coupon_stats() as out`)).rows[0].out.coupons;
    assert.equal(stats.find((x) => x.code === 'DAY1').effective_status, 'redeemed_expired');

    // Record a paid event with internal admin_note on V1
    await c.query(`select public.admin_record_manual_plan_event('${USER_V1}', 'payment_succeeded', 'individual_paid', 'monthly', 30, 799, 'upi', 'pay_v1_99', null, 'INTERNAL_SECRET_NOTE')`);
  } finally {
    c.release();
  }
});

test('delete & re-create with same email preserves ledger, blocks repeat coupon & trial, and links admin/user history', async () => {
  const c = await pool.connect();
  try {
    // Delete USER_V1
    await c.query(`select set_config('request.jwt.claim.sub', '${USER_V1}', false)`);
    const del = await c.query(`select public.delete_my_account('DELETE') as out`);
    assert.equal(del.rows[0].out.ok, true);

    // Personal workspace data is wiped
    assert.equal((await c.query(`select count(*)::int as n from public.playlists where owner_id = '${USER_V1}'`)).rows[0].n, 0);
    assert.equal((await c.query(`select count(*)::int as n from public.liked_tracks where user_id = '${USER_V1}'`)).rows[0].n, 0);

    // Billing events and coupon_redemptions survive with normalized email & original_user_id
    const preservedEv = await c.query(`select count(*)::int as n from public.billing_events where user_email = 'repeat@studio.in' and user_id is null and original_user_id = '${USER_V1}'`);
    assert.ok(preservedEv.rows[0].n >= 2);
    const preservedRed = await c.query(`select count(*)::int as n from public.coupon_redemptions where user_email = 'repeat@studio.in' and user_id is null and original_user_id = '${USER_V1}'`);
    assert.equal(preservedRed.rows[0].n, 1);

    // Re-create account with same email (mixed casing & spaces normalized by auth/app)
    await c.query(`insert into auth.users (id, email) values ('${USER_V2}', 'Repeat@Studio.in')`);
    await c.query(`insert into public.workspaces (id, name, kind, plan, owner_id) values ('${WS_V2}', 'New Studio', 'individual', 'individual_free', '${USER_V2}')`);
    await c.query(`insert into public.profiles (id, email, name, role, plan, workspace_id, needs_onboarding) values ('${USER_V2}', 'Repeat@Studio.in', 'Repeat V2', 'individual_editor', 'individual_free', '${WS_V2}', true)`);

    // 1) Cannot claim a second free Studio Pro trial during onboarding
    await c.query(`select set_config('request.jwt.claim.sub', '${USER_V2}', false)`);
    const ob = await c.query(`select public.complete_user_onboarding('Repeat V2', '', 'New Studio', 'studio', 'studio_admin', '{}'::jsonb, 'both', true) as out`);
    assert.equal(ob.rows[0].out.ok, true);
    assert.equal(ob.rows[0].out.plan, 'individual_free');
    assert.equal(ob.rows[0].out.trialBlocked, true);

    // 2) Cannot re-redeem used one-time coupon DAY1 (raise max_uses to isolate email check)
    await c.query(`update public.coupons set max_uses = 5 where code = 'DAY1'`);
    const retryRed = await c.query(`select public.redeem_coupon_code('DAY1') as out`);
    assert.match(retryRed.rows[0].out.error || '', /already redeemed/i);

    // 3) User Manage Plan shows prior payment/redemption rows with is_previous_account=true and NO admin_note
    const myHist = (await c.query(`select public.get_my_plan_history() as out`)).rows[0].out;
    assert.equal(myHist.ok, true);
    const prevPay = myHist.events.find((e) => e.gateway_payment_id === 'pay_v1_99');
    assert.ok(prevPay);
    assert.equal(prevPay.is_previous_account, true);
    assert.equal('admin_note' in prevPay, false);

    // 4) Admin Customers links prior events under active USER_V2 without duplicating deleted card
    await c.query(`select set_config('request.jwt.claim.sub', '${ADMIN}', false)`);
    const allCust = (await c.query(`select public.admin_list_customer_histories() as out`)).rows[0].out;
    const matches = allCust.filter((x) => String(x.email || '').toLowerCase() === 'repeat@studio.in');
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, USER_V2);
    assert.equal(matches[0].previous_accounts_count, 1);
    assert.ok(Number(matches[0].total_paid_inr) >= 799);
    const adminPrevEv = matches[0].billing_events.find((e) => e.gateway_payment_id === 'pay_v1_99');
    assert.ok(adminPrevEv);
    assert.equal(adminPrevEv.is_previous_account, true);
    assert.equal(adminPrevEv.admin_note, 'INTERNAL_SECRET_NOTE');

    // 5) RLS: anon and direct client writes remain denied
    await c.query('begin');
    await c.query('set local role anon');
    await assert.rejects(() => c.query('select * from public.billing_events'), /permission denied/i);
    await c.query('rollback');

    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query(`select set_config('request.jwt.claim.sub', '${USER_V2}', true)`);
    await assert.rejects(
      () => c.query(`insert into public.billing_events (user_id, event_type, plan, billing_cycle) values ('${USER_V2}', 'payment_succeeded', 'studio_paid', 'monthly')`),
      /permission denied/i
    );
    await c.query('rollback');
  } finally {
    c.release();
  }
});
