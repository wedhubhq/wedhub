// Runs migrations 036..055 against a throw-away local Postgres 17.
// Covers:
//   * 055 idempotency (running twice succeeds cleanly)
//   * anon & non-admin blocked on review_customers and review_customer_events
//   * smart backfill includes Review-active users & allowlist admins, EXCLUDES Music-only users
//   * first_registered_site = 'music' when auth.users.created_at predates first Review activity
//   * cascade delete from review_customers to review_customer_events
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
const migs = [
  '202612220036',
  '202612220037',
  '202612220038',
  '202612230039',
  '202612260041',
  '202612290051',
  '202612310052',
  '202612310053',
  '202612310054'
].map((p) => fs.readdirSync(migrationDir).find((f) => f.startsWith(p)));
const mig055 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612310055'));

const PORT = 55000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-055-pg-'));

const U_ADMIN = '00000000-0000-4000-8000-0000000000a1';
const U_REVIEW_NEW = '00000000-0000-4000-8000-0000000000b1';
const U_MUSIC_THEN_REVIEW = '00000000-0000-4000-8000-0000000000b2';
const U_MUSIC_ONLY = '00000000-0000-4000-8000-0000000000b3';
const WS_1 = '00000000-0000-4000-8000-0000000000c1';
const WS_2 = '00000000-0000-4000-8000-0000000000c2';
const WS_3 = '00000000-0000-4000-8000-0000000000c3';

const SETUP = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (id uuid primary key, email text unique not null, email_confirmed_at timestamptz, created_at timestamptz not null default now());
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

  create schema if not exists storage;
  create table storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id), name text not null, owner uuid, created_at timestamptz not null default now());
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant select, insert, delete on storage.objects to authenticated;
  grant all on storage.buckets, storage.objects to service_role;

  create table public.workspaces (
    id uuid primary key,
    name text not null,
    owner_id uuid references auth.users(id) on delete set null,
    plan text not null default 'individual_free',
    billing_cycle text not null default 'free'
  );
  create table public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    email text unique not null,
    name text,
    role text not null,
    workspace_id uuid references public.workspaces(id) on delete set null,
    plan text not null default 'individual_free',
    billing_cycle text not null default 'free'
  );
  create table public.clients (id uuid primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade, name text not null);
  create table public.couples (id uuid primary key, client_id uuid not null references public.clients(id) on delete cascade, workspace_id uuid not null references public.workspaces(id) on delete cascade, names text not null);
  create table public.couple_portals (id uuid primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade, client_id uuid not null references public.clients(id) on delete cascade, couple_id uuid not null references public.couples(id) on delete cascade, slug text unique not null, pin text not null default '', pin_salt text not null default '', pin_hash text not null default '', created_at timestamptz not null default now());

  create or replace function public.my_workspace_id() returns uuid language sql stable security definer set search_path = '' as $$
    select workspace_id from public.profiles where id = auth.uid();
  $$;
  create or replace function public.my_role() returns text language sql stable security definer set search_path = '' as $$
    select role from public.profiles where id = auth.uid();
  $$;
  create or replace function public.is_workspace_owner(p_ws uuid) returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.workspaces where id = p_ws and owner_id = auth.uid());
  $$;
  create or replace function public.is_wedhub_admin() returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin');
  $$;
  grant execute on function public.my_workspace_id(), public.my_role(), public.is_workspace_owner(uuid), public.is_wedhub_admin() to authenticated, anon, service_role;
`;

let server;
let pool;

async function asRole(role, uid, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await client.query(`set local role ${role}`);
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

before(async () => {
  server = new EmbeddedPostgres({ databaseDir: dataDir, port: PORT, user: 'postgres', password: 'pw', persistent: false });
  await server.initialise();
  await server.start();
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'postgres' });
  await pool.query(SETUP);
  for (const mig of migs) {
    assert.ok(mig, 'Missing base migration');
    await pool.query(fs.readFileSync(path.join(migrationDir, mig), 'utf8'));
  }

  // Seed users BEFORE running migration 055 to test smart backfill
  await pool.query(
    `insert into auth.users (id, email, email_confirmed_at, created_at) values
       ($1, 'wedhubhq@gmail.com', now(), now() - interval '30 days'),
       ($2, 'newreview@example.com', now(), '2026-12-20 10:00:00+00'),
       ($3, 'musicfirst@example.com', now(), '2026-10-01 10:00:00+00'),
       ($4, 'musiconly@example.com', now(), '2026-09-01 10:00:00+00')`,
    [U_ADMIN, U_REVIEW_NEW, U_MUSIC_THEN_REVIEW, U_MUSIC_ONLY]
  );
  await pool.query(
    `insert into public.workspaces (id, name, owner_id, plan, billing_cycle) values
       ($1, 'Fresh Review Studio', $2, 'individual_free', 'free'),
       ($3, 'Legacy Music Studio', $4, 'studio_paid', 'monthly'),
       ($5, 'Music Only Studio', $6, 'studio_paid', 'annual')`,
    [WS_1, U_REVIEW_NEW, WS_2, U_MUSIC_THEN_REVIEW, WS_3, U_MUSIC_ONLY]
  );
  await pool.query(
    `insert into public.profiles (id, email, name, role, workspace_id, plan, billing_cycle) values
       ($1, 'wedhubhq@gmail.com', 'Admin', 'wedhub_admin', null, 'individual_free', 'free'),
       ($2, 'newreview@example.com', 'New Review', 'studio_owner', $5, 'individual_free', 'free'),
       ($3, 'musicfirst@example.com', 'Music First', 'studio_owner', $6, 'studio_paid', 'monthly'),
       ($4, 'musiconly@example.com', 'Music Only', 'studio_owner', $7, 'studio_paid', 'annual')`,
    [U_ADMIN, U_REVIEW_NEW, U_MUSIC_THEN_REVIEW, U_MUSIC_ONLY, WS_1, WS_2, WS_3]
  );
  await pool.query(
    `insert into public.clients (id, workspace_id, name) values
       ('00000000-0000-4000-8000-0000000000d1', $1, 'Cli1'),
       ('00000000-0000-4000-8000-0000000000d2', $2, 'Cli2')`,
    [WS_1, WS_2]
  );
  // Seed review projects: U_REVIEW_NEW created within 30s of signup -> 'review'; U_MUSIC_THEN_REVIEW 2 months later -> 'music'
  await pool.query(
    `insert into public.review_projects (id, workspace_id, client_id, owner_id, slug, title, created_at) values
       ('00000000-0000-4000-8000-0000000000e1', $1, '00000000-0000-4000-8000-0000000000d1', $2, 'cli1/new/2026/film', 'New Film', '2026-12-20 10:00:30+00'),
       ('00000000-0000-4000-8000-0000000000e2', $3, '00000000-0000-4000-8000-0000000000d2', $4, 'cli2/old/2026/film', 'Old Film', '2026-12-15 10:00:00+00')`,
    [WS_1, U_REVIEW_NEW, WS_2, U_MUSIC_THEN_REVIEW]
  );

  // Apply 055 twice to verify idempotency
  const sql055 = fs.readFileSync(path.join(migrationDir, mig055), 'utf8');
  await pool.query(sql055);
  await pool.query(sql055);
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('055: smart backfill excludes Music-only users and detects first_registered_site accurately', async () => {
  const rows = (
    await pool.query(
      `select user_id, email, plan_key, billing_cycle, first_registered_site from public.review_customers order by email`
    )
  ).rows;
  assert.equal(rows.length, 3, 'Music-only user must NOT be backfilled');

  const byEmail = new Map(rows.map((r) => [r.email, r]));
  assert.equal(byEmail.has('musiconly@example.com'), false);
  assert.equal(byEmail.get('newreview@example.com').first_registered_site, 'review');
  assert.equal(byEmail.get('newreview@example.com').plan_key, 'freelancer_basic');
  assert.equal(byEmail.get('musicfirst@example.com').first_registered_site, 'music');
  assert.equal(byEmail.get('musicfirst@example.com').plan_key, 'studio_pro');
  assert.equal(byEmail.get('musicfirst@example.com').billing_cycle, 'Monthly');
  assert.equal(byEmail.get('wedhubhq@gmail.com').first_registered_site, 'music');
});

test('055: anon and non-admin are blocked on review_customers & review_customer_events; admin CRUD + cascade work', async () => {
  for (const tbl of ['public.review_customers', 'public.review_customer_events']) {
    for (const priv of ['select', 'insert', 'update', 'delete']) {
      const ok = (await pool.query(`select has_table_privilege('anon', $1, $2) as ok`, [tbl, priv])).rows[0].ok;
      assert.equal(ok, false, `anon must not have ${priv} on ${tbl}`);
    }
  }

  // Regular user sees 0 rows and cannot insert
  assert.equal((await asRole('authenticated', U_REVIEW_NEW, (c) => c.query(`select id from public.review_customers`))).rows.length, 0);
  await assert.rejects(
    () =>
      asRole('authenticated', U_REVIEW_NEW, (c) =>
        c.query(`insert into public.review_customers (email) values ('hack@example.com')`)
      ),
    /row-level security/i
  );

  // Admin can insert event, read, and cascade delete customer
  const { custId, evId } = await asRole('authenticated', U_ADMIN, async (c) => {
    const cust = await c.query(
      `insert into public.review_customers (email, display_name, first_registered_site) values ('temp@example.com', 'Temp', 'review') returning id`
    );
    const id = cust.rows[0].id;
    const ev = await c.query(
      `insert into public.review_customer_events (customer_id, event_type, title, amount_inr, created_by) values ($1, 'payment', 'First payment', 999, $2) returning id`,
      [id, U_ADMIN]
    );
    await c.query(`delete from public.review_customers where id = $1`, [id]);
    return { custId: id, evId: ev.rows[0].id };
  });

  const rem = await pool.query(`select id from public.review_customer_events where id = $1 or customer_id = $2`, [evId, custId]);
  assert.equal(rem.rows.length, 0, 'events must cascade delete with customer');
});
