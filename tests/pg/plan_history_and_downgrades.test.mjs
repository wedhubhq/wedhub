// Runs migration 048 (customer plan history schema, billing_events RLS, downgrade triggers & RPCs)
// against throw-away local Postgres 17. Never touches production.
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
const PORT = 57900 + Math.floor(Math.random() * 800);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-plan-history-pg-'));

const WS_STUDIO = 'aaaa0000-0000-4000-8000-000000000001';
const WS_OTHER = 'bbbb0000-0000-4000-8000-000000000002';
const OWNER = '11111111-1111-4111-8111-111111111111';
const EDITOR = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const ADMIN = '44444444-4444-4444-8444-444444444444';
const CLIENT_1 = 'c0000000-0000-4000-8000-000000000001';
const COUPLE_1 = 'd0000000-0000-4000-8000-000000000001';
const PORTAL_1 = 'e0000000-0000-4000-8000-000000000001';
const PL_FREE = 'f0000000-0000-4000-8000-000000000001';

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
    pending_manual_refund boolean not null default false,
    previous_plan text not null default '',
    cancelled_pro_at timestamptz,
    coupon_code_used text not null default '',
    invoice_refs text[] not null default array[]::text[],
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create table public.studio_members (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    name text not null,
    email text not null,
    role text not null default 'studio_editor',
    status text not null default 'Active',
    created_at timestamptz not null default now()
  );

  create table public.deleted_accounts (
    id uuid primary key default gen_random_uuid(),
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

  create table public.app_config (
    id text primary key,
    site_config jsonb not null default '{}'::jsonb
  );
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
    created_at timestamptz not null default now()
  );

  create table public.coupon_redemptions (
    id uuid primary key default gen_random_uuid(),
    coupon_id uuid not null references public.coupons(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    user_email text not null default '',
    workspace_id uuid,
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

  create table public.feedback (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    page_url text default '',
    comment text not null,
    created_at timestamptz not null default now()
  );

  create table public.clients (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null,
    name text not null
  );

  create table public.couples (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null,
    client_id uuid not null,
    names text not null
  );

  create table public.couple_portals (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null,
    client_id uuid not null,
    couple_id uuid not null,
    client_name text not null default '',
    catalog_style text not null default 'western',
    wedding_month integer default 12,
    wedding_year integer default 2026,
    slug text unique not null,
    pin text not null default '1234',
    pin_salt text not null default '',
    pin_hash text not null default '',
    editor_message text not null default '',
    created_at timestamptz not null default now()
  );

  create table public.playlists (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid,
    owner_id uuid,
    scope text not null default 'personal',
    title text not null,
    track_ids uuid[] not null default array[]::uuid[]
  );

  create table public.playlist_items (
    id uuid primary key default gen_random_uuid(),
    playlist_id uuid not null references public.playlists(id) on delete cascade,
    track_id uuid not null,
    added_by uuid,
    position integer not null default 0
  );

  create table public.usage_history (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null,
    client_id uuid not null,
    track_id uuid
  );

  create or replace function public.is_wedhub_admin() returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists(select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin');
  $$;
  create or replace function public.my_role() returns text
  language sql stable security definer set search_path = '' as $$
    select role from public.profiles where id = auth.uid();
  $$;
  create or replace function public.my_workspace_id() returns uuid
  language sql stable security definer set search_path = '' as $$
    select workspace_id from public.profiles where id = auth.uid();
  $$;
  create or replace function public.is_workspace_owner(p_ws uuid) returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists(select 1 from public.workspaces where id = p_ws and owner_id = auth.uid());
  $$;

  grant usage on schema public to anon, authenticated, service_role;
  grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

  insert into auth.users (id, email) values
    ('${OWNER}', 'owner@studio.in'),
    ('${EDITOR}', 'editor@studio.in'),
    ('${OTHER}', 'other@solo.in'),
    ('${ADMIN}', 'admin@wedhubhq.com');

  insert into public.workspaces (id, name, kind, plan, owner_id, plan_expires_at) values
    ('${WS_STUDIO}', 'Studio One', 'studio', 'studio_paid', '${OWNER}', now() - interval '2 days'),
    ('${WS_OTHER}', 'Other Solo', 'individual', 'individual_free', '${OTHER}', null);

  insert into public.profiles (id, email, name, role, plan, plan_expires_at, workspace_id, coupon_code_used) values
    ('${OWNER}', 'owner@studio.in', 'Owner', 'studio_admin', 'studio_paid', now() - interval '2 days', '${WS_STUDIO}', 'BETA30'),
    ('${EDITOR}', 'editor@studio.in', 'Editor', 'studio_editor', 'studio_paid', now() - interval '2 days', '${WS_STUDIO}', ''),
    ('${OTHER}', 'other@solo.in', 'Other', 'individual_editor', 'individual_free', null, '${WS_OTHER}', ''),
    ('${ADMIN}', 'admin@wedhubhq.com', 'Admin', 'wedhub_admin', 'studio_paid', null, null, '');

  insert into public.studio_members (workspace_id, name, email, role, status) values
    ('${WS_STUDIO}', 'Owner', 'owner@studio.in', 'studio_admin', 'Active'),
    ('${WS_STUDIO}', 'Editor', 'editor@studio.in', 'studio_editor', 'Active');

  insert into public.coupons (id, code, plan_unlocked, max_uses, used_count, duration_days) values
    ('99999999-0000-4000-8000-000000000001', 'BETA30', 'studio_paid', 25, 1, 7);

  insert into public.coupon_redemptions (coupon_id, user_id, user_email, workspace_id, plan_unlocked, redeemed_at, expires_at) values
    ('99999999-0000-4000-8000-000000000001', '${OWNER}', 'owner@studio.in', '${WS_STUDIO}', 'studio_paid', now() - interval '9 days', now() - interval '2 days');

  insert into public.clients (id, workspace_id, name) values ('${CLIENT_1}', '${WS_STUDIO}', 'Client A');
  insert into public.couples (id, workspace_id, client_id, names) values ('${COUPLE_1}', '${WS_STUDIO}', '${CLIENT_1}', 'Maya & Rohan');
  insert into public.couple_portals (id, workspace_id, client_id, couple_id, slug, pin) values ('${PORTAL_1}', '${WS_STUDIO}', '${CLIENT_1}', '${COUPLE_1}', 'studio-one/maya-rohan/2026', '2929');
  insert into public.playlists (id, workspace_id, owner_id, scope, title) values ('${PL_FREE}', '${WS_OTHER}', '${OTHER}', 'personal', 'My Free List');
`;

async function asRole(role, uid, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local role ${role}`);
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await client.query(`select set_config('request.jwt.claim.role', $1, true)`, [role]);
    return await fn(client);
  } finally {
    try {
      await client.query('rollback');
    } catch {
      // Ignore rollback errors
    }
    client.release();
  }
}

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
  // Attach triggers (mirroring production)
  await pool.query(`
    create trigger trg_guard_profile_sensitive_columns
      before update on public.profiles
      for each row execute function public.guard_profile_sensitive_columns_fn();
    create trigger trg_guard_workspace_sensitive_columns
      before update on public.workspaces
      for each row execute function public.guard_workspace_sensitive_columns_fn();
    create trigger trg_enforce_playlist_limit
      before insert on public.playlists
      for each row execute function public.enforce_free_plan_limits_fn();
    create trigger trg_enforce_playlist_item_limit
      before insert on public.playlist_items
      for each row execute function public.enforce_free_plan_limits_fn();
    create trigger trg_enforce_couple_portal_limit
      before insert on public.couple_portals
      for each row execute function public.enforce_free_plan_limits_fn();
    create trigger trg_guard_couple_portal_update
      before update on public.couple_portals
      for each row execute function public.guard_couple_portal_update_fn();
  `);
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('billing_events RLS isolates user rows, blocks anon & client writes, and lets admin read all', async () => {
  // Backfill created ledger rows for OWNER
  await pool.query(`
    insert into public.billing_events (user_id, event_type, plan, billing_cycle, amount_inr, payment_method_type)
    values ('${OTHER}', 'payment_succeeded', 'individual_paid', 'monthly', 499, 'upi')
  `);

  // Anon cannot access billing_events
  await assert.rejects(
    () => asRole('anon', '', (c) => c.query('select * from public.billing_events')),
    /permission denied/i
  );

  // OWNER sees only OWNER rows
  const ownerRows = await asRole('authenticated', OWNER, async (c) => {
    const r = await c.query('select user_id from public.billing_events');
    return r.rows;
  });
  assert.ok(ownerRows.length >= 1);
  assert.ok(ownerRows.every((r) => r.user_id === OWNER));

  // Client cannot INSERT or UPDATE billing_events
  await assert.rejects(
    () =>
      asRole('authenticated', OWNER, (c) =>
        c.query(`insert into public.billing_events (user_id, event_type, plan, billing_cycle) values ('${OWNER}', 'payment_succeeded', 'studio_paid', 'monthly')`)
      ),
    /permission denied/i
  );

  // ADMIN sees all users' rows
  const adminRows = await asRole('authenticated', ADMIN, async (c) => {
    const r = await c.query('select distinct user_id from public.billing_events');
    return r.rows.map((x) => x.user_id);
  });
  assert.ok(adminRows.includes(OWNER));
  assert.ok(adminRows.includes(OTHER));
});

test('guard triggers block direct user self-upgrade on profiles and workspaces', async () => {
  await assert.rejects(
    () => asRole('authenticated', OTHER, (c) => c.query(`update public.profiles set current_plan = 'studio_paid' where id = '${OTHER}'`)),
    /Direct modification of role, plan, billing/i
  );
  await assert.rejects(
    () => asRole('authenticated', OTHER, (c) => c.query(`update public.profiles set beta_ended_modal_dismissed_at = now() where id = '${OTHER}'`)),
    /Direct modification of role, plan, billing/i
  );
  await assert.rejects(
    () => asRole('authenticated', OTHER, (c) => c.query(`update public.workspaces set grace_period_ends_at = now() + interval '90 days' where id = '${WS_OTHER}'`)),
    /Direct modification of workspace plan or billing/i
  );
});

test('sync_my_plan_entitlement downgrades expired Studio Pro owner with 30-day grace and detaches editor', async () => {
  await pool.query(`
    select set_config('request.jwt.claim.sub', '${OWNER}', false);
    select set_config('wedhub.trusted_rpc', 'false', false);
  `);
  const client = await pool.connect();
  try {
    await client.query(`select set_config('request.jwt.claim.sub', '${OWNER}', false)`);
    const res = await client.query(`select public.sync_my_plan_entitlement() as out`);
    assert.equal(res.rows[0].out.ok, true);
    assert.equal(res.rows[0].out.downgraded, true);
  } finally {
    client.release();
  }

  const wsRes = await pool.query(`select plan, plan_status, last_plan_name, grace_period_ends_at from public.workspaces where id = '${WS_STUDIO}'`);
  assert.equal(wsRes.rows[0].plan, 'individual_free');
  assert.equal(wsRes.rows[0].plan_status, 'grace_period');
  assert.equal(wsRes.rows[0].last_plan_name, 'Studio Pro');
  assert.ok(wsRes.rows[0].grace_period_ends_at);

  const editorRes = await pool.query(`select workspace_id, role, plan, current_plan from public.profiles where id = '${EDITOR}'`);
  assert.notEqual(editorRes.rows[0].workspace_id, WS_STUDIO);
  assert.equal(editorRes.rows[0].role, 'individual_editor');
  assert.equal(editorRes.rows[0].plan, 'individual_free');

  const ownerRes = await pool.query(`select workspace_id, plan, current_plan, beta_ended_at, beta_code_used from public.profiles where id = '${OWNER}'`);
  assert.equal(ownerRes.rows[0].workspace_id, WS_STUDIO);
  assert.equal(ownerRes.rows[0].plan, 'individual_free');
  assert.equal(ownerRes.rows[0].beta_code_used, 'BETA30');
  assert.ok(ownerRes.rows[0].beta_ended_at);

  // Couple portal preserved, but owner cannot edit while downgraded
  await assert.rejects(
    () => asRole('authenticated', OWNER, (c) => c.query(`update public.couple_portals set editor_message = 'Edited' where id = '${PORTAL_1}'`)),
    /read-only until your Studio Pro plan is reactivated/i
  );
});

test('Free tier enforces 10-track playlist cap and blocks usage_history while allowing removals', async () => {
  // Seed 10 items in OTHER's personal playlist
  for (let i = 0; i < 10; i++) {
    await pool.query(
      `insert into public.playlist_items (playlist_id, track_id, added_by, position) values ('${PL_FREE}', gen_random_uuid(), '${OTHER}', ${i})`
    );
  }
  // 11th item blocked for Free user
  await assert.rejects(
    () =>
      asRole('authenticated', OTHER, (c) =>
        c.query(`insert into public.playlist_items (playlist_id, track_id, added_by, position) values ('${PL_FREE}', gen_random_uuid(), '${OTHER}', 10)`)
      ),
    /10 tracks per playlist/i
  );
  // Deleting an item stays allowed
  await asRole('authenticated', OTHER, async (c) => {
    const del = await c.query(`delete from public.playlist_items where id = (select id from public.playlist_items where playlist_id = '${PL_FREE}' limit 1)`);
    assert.equal(del.rowCount, 1);
  });
  // New usage_history blocked on Free
  await assert.rejects(
    () =>
      asRole('authenticated', OTHER, (c) =>
        c.query(`insert into public.usage_history (workspace_id, client_id) values ('${WS_OTHER}', '${CLIENT_1}')`)
      ),
    /Client song tracking requires Solo \(Pro\) or Studio Pro/i
  );
});

test('dismiss_beta_ended_modal, get_my_plan_history, and admin RPCs enforce auth & update ledger', async () => {
  // Non-admin blocked from admin RPCs
  await assert.rejects(
    () => asRole('authenticated', OTHER, (c) => c.query('select public.admin_list_customer_histories()')),
    /WedHub Admin required/i
  );
  await assert.rejects(
    () =>
      asRole('authenticated', OTHER, (c) =>
        c.query(`select public.admin_record_manual_plan_event('${OTHER}', 'manual_extension', 'studio_paid', 'beta', 30)`)
      ),
    /WedHub Admin required/i
  );

  // OWNER can dismiss beta-end modal & read own history
  const c = await pool.connect();
  try {
    await c.query(`select set_config('request.jwt.claim.sub', '${OWNER}', false)`);
    await c.query(`select public.dismiss_beta_ended_modal()`);
    const hist = await c.query(`select public.get_my_plan_history() as out`);
    assert.equal(hist.rows[0].out.ok, true);
    assert.ok(hist.rows[0].out.snapshot.beta_ended_modal_dismissed_at);
    assert.ok(Array.isArray(hist.rows[0].out.events));

    // ADMIN records manual extension + payment for OTHER
    await c.query(`select set_config('request.jwt.claim.sub', '${ADMIN}', false)`);
    const rec = await c.query(
      `select public.admin_record_manual_plan_event('${OTHER}', 'payment_succeeded', 'individual_paid', 'monthly', 30, 999, 'upi', 'pay_test_123', null, 'Manual UPI') as out`
    );
    assert.equal(rec.rows[0].out.ok, true);

    const list = await c.query(`select public.admin_list_customer_histories() as out`);
    const otherRow = list.rows[0].out.find((x) => x.id === OTHER);
    assert.ok(otherRow);
    assert.equal(otherRow.current_plan, 'individual_paid');
    assert.ok(Number(otherRow.total_paid_inr) >= 999);
    assert.ok(otherRow.billing_events.some((ev) => ev.gateway_payment_id === 'pay_test_123'));
  } finally {
    c.release();
  }
});

test('feedback insert trigger marks beta_feedback_submitted = true', async () => {
  await pool.query(`insert into public.feedback (user_id, comment) values ('${OTHER}', 'Love WedHub!')`);
  const res = await pool.query(`select beta_feedback_submitted from public.profiles where id = '${OTHER}'`);
  assert.equal(res.rows[0].beta_feedback_submitted, true);
});
