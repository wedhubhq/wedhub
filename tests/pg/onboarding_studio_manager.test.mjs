// Tests migration 064: non-invited new studio creators are always forced to Studio Manager (studio_admin)
// on both 8-arg and 6-arg complete_user_onboarding overloads, while invited users keep their invited role.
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
const mig064 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202701010064'));
const PORT = 58800 + Math.floor(Math.random() * 800);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-onboard-mgr-pg-'));

const OWNER_8 = '11111111-1111-4111-8111-111111111101';
const OWNER_6 = '11111111-1111-4111-8111-111111111102';
const INVITED_ED = '11111111-1111-4111-8111-111111111103';
const SOLO_USER = '11111111-1111-4111-8111-111111111104';

const WS_8 = 'aaaa0000-0000-4000-8000-000000000101';
const WS_6 = 'aaaa0000-0000-4000-8000-000000000102';
const WS_SOLO = 'aaaa0000-0000-4000-8000-000000000104';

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
    select jsonb_build_object('coupons', '[]'::jsonb);
  $$;

  grant usage on schema public to anon, authenticated, service_role;
  grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

  insert into auth.users (id, email) values
    ('${OWNER_8}', 'owner8@wedstudio.in'),
    ('${OWNER_6}', 'owner6@wedstudio.in'),
    ('${INVITED_ED}', 'invited-ed@wedstudio.in'),
    ('${SOLO_USER}', 'solo@freelance.in');

  insert into public.workspaces (id, name, kind, plan, owner_id) values
    ('${WS_8}', 'New Studio 8', 'individual', 'individual_free', '${OWNER_8}'),
    ('${WS_6}', 'New Studio 6', 'individual', 'individual_free', '${OWNER_6}'),
    ('${WS_SOLO}', 'Solo Place', 'individual', 'individual_free', '${SOLO_USER}');

  insert into public.profiles (id, email, name, role, plan, workspace_id, needs_onboarding) values
    ('${OWNER_8}', 'owner8@wedstudio.in', 'Creator 8', 'individual_editor', 'individual_free', '${WS_8}', true),
    ('${OWNER_6}', 'owner6@wedstudio.in', 'Creator 6', 'individual_editor', 'individual_free', '${WS_6}', true),
    ('${INVITED_ED}', 'invited-ed@wedstudio.in', 'Invited Editor', 'studio_editor', 'studio_paid', '${WS_8}', true),
    ('${SOLO_USER}', 'solo@freelance.in', 'Solo Editor', 'individual_editor', 'individual_free', '${WS_SOLO}', true);

  insert into public.invites (studio_id, invited_email, created_by, accepted_by) values
    ('${WS_8}', 'invited-ed@wedstudio.in', '${OWNER_8}', '${INVITED_ED}');
`;

before(async () => {
  assert.ok(mig048 && mig049 && mig064, 'Expected migrations 048, 049, and 064 to exist');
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
  await pool.query(fs.readFileSync(path.join(migrationDir, mig064), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('8-arg overload forces studio_admin when creating a new studio without an invite', async () => {
  const c = await pool.connect();
  try {
    await c.query(`select set_config('request.jwt.claim.sub', '${OWNER_8}', false)`);
    const res = await c.query(
      `select public.complete_user_onboarding('Creator 8', '+919999900001', 'Knot & Frame', 'studio', 'studio_editor', '{"type":"character","value":"char-director"}'::jsonb, 'south_asian', true) as out`
    );
    assert.deepEqual(res.rows[0].out, {
      ok: true,
      role: 'studio_admin',
      plan: 'studio_trial',
      invited: false,
      trialBlocked: false
    });
    const prof = (await c.query(`select role, plan, needs_onboarding, wedding_focus from public.profiles where id = '${OWNER_8}'`)).rows[0];
    assert.equal(prof.role, 'studio_admin');
    assert.equal(prof.plan, 'studio_trial');
    assert.equal(prof.needs_onboarding, false);
    assert.equal(prof.wedding_focus, 'south_asian');
    const ws = (await c.query(`select name, kind, plan from public.workspaces where id = '${WS_8}'`)).rows[0];
    assert.equal(ws.name, 'Knot & Frame');
    assert.equal(ws.kind, 'studio');
    assert.equal(ws.plan, 'studio_trial');
  } finally {
    c.release();
  }
});

test('6-arg overload delegates to 8-arg overload and is not callable by anon', async () => {
  const c = await pool.connect();
  try {
    const defRes = await c.query(
      `select pg_get_functiondef('public.complete_user_onboarding(text,text,text,text,text,jsonb)'::regprocedure) as def`
    );
    const def = defRes.rows[0].def;
    assert.match(def, /public\.complete_user_onboarding\(\s*p_name,\s*p_phone,\s*p_agency,\s*p_workspace_type,\s*p_studio_role,\s*p_avatar,\s*'both',\s*true\s*\)/i);
    assert.doesNotMatch(def, /studio_editor/i);

    const priv = (
      await c.query(
        `select
           has_function_privilege('anon', 'public.complete_user_onboarding(text,text,text,text,text,jsonb)', 'EXECUTE') as anon_exec,
           has_function_privilege('authenticated', 'public.complete_user_onboarding(text,text,text,text,text,jsonb)', 'EXECUTE') as auth_exec`
      )
    ).rows[0];
    assert.equal(priv.anon_exec, false);
    assert.equal(priv.auth_exec, true);
  } finally {
    c.release();
  }
});

test('invited studio_editor keeps invited role and does not overwrite workspace', async () => {
  const c = await pool.connect();
  try {
    await c.query(`select set_config('request.jwt.claim.sub', '${INVITED_ED}', false)`);
    const res = await c.query(
      `select public.complete_user_onboarding('Invited Editor', '+919999900002', 'Evil Override', 'studio', 'studio_admin', '{}'::jsonb, 'western', true) as out`
    );
    assert.deepEqual(res.rows[0].out, {
      ok: true,
      role: 'studio_editor',
      plan: 'studio_paid',
      invited: true
    });
    const prof = (await c.query(`select role, plan, needs_onboarding from public.profiles where id = '${INVITED_ED}'`)).rows[0];
    assert.equal(prof.role, 'studio_editor');
    assert.equal(prof.plan, 'studio_paid');
    assert.equal(prof.needs_onboarding, false);
    const ws = (await c.query(`select name from public.workspaces where id = '${WS_8}'`)).rows[0];
    assert.equal(ws.name, 'Knot & Frame');
  } finally {
    c.release();
  }
});

test('individual signup remains individual_editor on individual_free', async () => {
  const c = await pool.connect();
  try {
    await c.query(`select set_config('request.jwt.claim.sub', '${SOLO_USER}', false)`);
    const res = await c.query(
      `select public.complete_user_onboarding('Solo Editor', '', 'Solo Films', 'individual', 'studio_editor', '{}'::jsonb, 'both', true) as out`
    );
    assert.equal(res.rows[0].out.ok, true);
    assert.equal(res.rows[0].out.role, 'individual_editor');
    assert.equal(res.rows[0].out.plan, 'individual_free');
  } finally {
    c.release();
  }
});

test('anon role cannot execute either complete_user_onboarding overload', async () => {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role anon');
    await assert.rejects(
      () => c.query(`select public.complete_user_onboarding('X', '', 'Y', 'studio', 'studio_editor', '{}'::jsonb, 'both', true)`),
      /permission denied/i
    );
    await c.query('rollback');

    const privs = (
      await c.query(
        `select
           has_function_privilege('anon', 'public.complete_user_onboarding(text,text,text,text,text,jsonb,text,boolean)', 'EXECUTE') as anon_8,
           has_function_privilege('anon', 'public.complete_user_onboarding(text,text,text,text,text,jsonb)', 'EXECUTE') as anon_6,
           has_function_privilege('authenticated', 'public.complete_user_onboarding(text,text,text,text,text,jsonb,text,boolean)', 'EXECUTE') as auth_8,
           has_function_privilege('authenticated', 'public.complete_user_onboarding(text,text,text,text,text,jsonb)', 'EXECUTE') as auth_6`
      )
    ).rows[0];
    assert.deepEqual(privs, { anon_8: false, anon_6: false, auth_8: true, auth_6: true });
  } finally {
    c.release();
  }
});
