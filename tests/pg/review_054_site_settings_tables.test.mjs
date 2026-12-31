// Runs migrations 036 + 037 + 038 + 039 + 041 + 051 + 052 + 053 + 054 against a throw-away local Postgres 17.
// Covers:
//   * 054 idempotency (running twice succeeds cleanly)
//   * review_feedback: user INSERT own ok, spoofed user_id denied, non-admin SELECT/DELETE denied, admin SELECT/DELETE ok, anon blocked
//   * review_coupons: non-admin & anon blocked, admin CRUD ok, check constraints enforced
//   * review_coupon_redemptions: non-admin & anon blocked, admin CRUD ok, cascade delete on parent coupon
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

const PORT = 55000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-054-pg-'));

const U_ADMIN = '00000000-0000-4000-8000-0000000000a1';
const U_ADMIN_UNLISTED = '00000000-0000-4000-8000-0000000000a2';
const U_USER = '00000000-0000-4000-8000-0000000000b1';
const WS_1 = '00000000-0000-4000-8000-0000000000c1';

const SETUP = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (id uuid primary key, email text unique not null, email_confirmed_at timestamptz);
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

  create table public.workspaces (id uuid primary key, name text not null, owner_id uuid references auth.users(id) on delete set null);
  create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, email text unique not null, role text not null, workspace_id uuid references public.workspaces(id) on delete set null);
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
    if (uid) {
      await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
    } else {
      await client.query(`select set_config('request.jwt.claim.sub', '', true)`);
    }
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
    assert.ok(mig, 'Missing migration file');
    await pool.query(fs.readFileSync(path.join(migrationDir, mig), 'utf8'));
  }
  // Idempotency: re-run 054
  await pool.query(fs.readFileSync(path.join(migrationDir, migs[migs.length - 1]), 'utf8'));

  await pool.query(
    `insert into auth.users (id, email, email_confirmed_at) values
       ($1, 'wedhubhq@gmail.com', now()),
       ($2, 'unlisted-admin@example.com', now()),
       ($3, 'filmmaker@example.com', now())`,
    [U_ADMIN, U_ADMIN_UNLISTED, U_USER]
  );
  await pool.query(
    `insert into public.workspaces (id, name, owner_id) values ($1, 'Studio One', $2)`,
    [WS_1, U_USER]
  );
  await pool.query(
    `insert into public.profiles (id, email, role, workspace_id) values
       ($1, 'wedhubhq@gmail.com', 'wedhub_admin', null),
       ($2, 'unlisted-admin@example.com', 'wedhub_admin', null),
       ($3, 'filmmaker@example.com', 'studio_owner', $4)`,
    [U_ADMIN, U_ADMIN_UNLISTED, U_USER, WS_1]
  );
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('054: anon has zero privileges on review_feedback, review_coupons, review_coupon_redemptions', async () => {
  for (const tbl of ['public.review_feedback', 'public.review_coupons', 'public.review_coupon_redemptions']) {
    for (const priv of ['select', 'insert', 'update', 'delete']) {
      const ok = (await pool.query(`select has_table_privilege('anon', $1, $2) as ok`, [tbl, priv])).rows[0].ok;
      assert.equal(ok, false, `anon must not have ${priv} on ${tbl}`);
    }
  }
});

test('054: review_feedback allows own INSERT, blocks spoofed INSERT, restricts SELECT/DELETE to review site admins', async () => {
  // User inserts own feedback (succeeds)
  await asRole('authenticated', U_USER, async (c) => {
    await c.query(
      `insert into public.review_feedback (user_id, user_name, user_email, plan_label, page_route, message)
       values ($1, 'Filmmaker', 'filmmaker@example.com', 'Free', '/projects', 'Great app!')`,
      [U_USER]
    );
  });

  // User cannot spoof another user_id
  await assert.rejects(
    () =>
      asRole('authenticated', U_USER, (c) =>
        c.query(`insert into public.review_feedback (user_id, message) values ($1, 'Spoof')`, [U_ADMIN])
      ),
    /row-level security/i
  );

  // Regular user and unlisted wedhub_admin cannot SELECT feedback
  const userRows = await asRole('authenticated', U_USER, (c) => c.query(`select id from public.review_feedback`));
  assert.equal(userRows.rows.length, 0);

  const unlistedRows = await asRole('authenticated', U_ADMIN_UNLISTED, (c) => c.query(`select id from public.review_feedback`));
  assert.equal(unlistedRows.rows.length, 0);

  // Regular user DELETE affects 0 rows
  const delUser = await asRole('authenticated', U_USER, (c) => c.query(`delete from public.review_feedback returning id`));
  assert.equal(delUser.rows.length, 0);

  // Allowlisted review site admin can SELECT & DELETE
  const adminRows = await asRole('authenticated', U_ADMIN, (c) => c.query(`select id, message from public.review_feedback`));
  assert.equal(adminRows.rows.length, 1);
  assert.equal(adminRows.rows[0].message, 'Great app!');

  const delAdmin = await asRole('authenticated', U_ADMIN, (c) =>
    c.query(`delete from public.review_feedback where id = $1 returning id`, [adminRows.rows[0].id])
  );
  assert.equal(delAdmin.rows.length, 1);
});

test('054: review_coupons and review_coupon_redemptions are strictly admin-only and cascade cleanly', async () => {
  // Non-admin cannot INSERT coupon
  await assert.rejects(
    () =>
      asRole('authenticated', U_USER, (c) =>
        c.query(`insert into public.review_coupons (code, plan_key) values ('HACKED', 'studio_pro')`)
      ),
    /row-level security/i
  );

  // Unlisted admin cannot INSERT coupon
  await assert.rejects(
    () =>
      asRole('authenticated', U_ADMIN_UNLISTED, (c) =>
        c.query(`insert into public.review_coupons (code, plan_key) values ('UNLISTED', 'studio_pro')`)
      ),
    /row-level security/i
  );

  // Check constraints: lowercase code or bad plan rejected
  await assert.rejects(
    () =>
      asRole('authenticated', U_ADMIN, (c) =>
        c.query(`insert into public.review_coupons (code, plan_key) values ('badcode', 'studio_pro')`)
      ),
    /check constraint/i
  );
  await assert.rejects(
    () =>
      asRole('authenticated', U_ADMIN, (c) =>
        c.query(`insert into public.review_coupons (code, plan_key) values ('BADPLAN', 'enterprise')`)
      ),
    /check constraint/i
  );

  // Allowlisted admin creates coupon + redemption
  const couponId = await asRole('authenticated', U_ADMIN, async (c) => {
    const ins = await c.query(
      `insert into public.review_coupons (code, plan_key, max_redemptions, duration_days, note, created_by)
       values ('LAUNCH2026', 'studio_pro', 5, 30, 'Early beta', $1) returning id`,
      [U_ADMIN]
    );
    const id = ins.rows[0].id;
    await c.query(
      `insert into public.review_coupon_redemptions (coupon_id, user_id, user_name, user_email, expires_at)
       values ($1, $2, 'Filmmaker', 'filmmaker@example.com', now() + interval '30 days')`,
      [id, U_USER]
    );
    return id;
  });

  // Non-admin cannot read coupons or redemptions
  assert.equal((await asRole('authenticated', U_USER, (c) => c.query(`select id from public.review_coupons`))).rows.length, 0);
  assert.equal(
    (await asRole('authenticated', U_USER, (c) => c.query(`select id from public.review_coupon_redemptions`))).rows.length,
    0
  );

  // Admin can read, revoke, and delete (cascading redemptions)
  await asRole('authenticated', U_ADMIN, async (c) => {
    const list = await c.query(`select id, code, status from public.review_coupons where id = $1`, [couponId]);
    assert.equal(list.rows[0].code, 'LAUNCH2026');
    await c.query(`update public.review_coupons set status = 'revoked' where id = $1`, [couponId]);
    await c.query(`delete from public.review_coupons where id = $1`, [couponId]);
  });

  const rem = await pool.query(`select id from public.review_coupon_redemptions where coupon_id = $1`, [couponId]);
  assert.equal(rem.rows.length, 0, 'redemptions must cascade delete when coupon is deleted');
});
