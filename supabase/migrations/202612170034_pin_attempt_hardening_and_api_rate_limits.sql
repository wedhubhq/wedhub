-- Migration 034: safe PIN attempt limits, close old PIN functions, API rate-limit counter.
-- NOT YET APPLIED to production. Apply BEFORE deploying the matching code (see audit/FIXES.md).
-- Additive except for dropping three unused, already-revoked legacy functions.

-- ---------------------------------------------------------------------------
-- 1. Shared counter for API rate limits (used by /api/enrich-track and /api/metadata)
-- ---------------------------------------------------------------------------
create table if not exists public.api_rate_limits (
  key text primary key,
  window_started_at timestamptz not null default clock_timestamp(),
  hits integer not null default 0
);
alter table public.api_rate_limits enable row level security;
revoke all on table public.api_rate_limits from anon, authenticated;
grant all on table public.api_rate_limits to service_role;

create or replace function public.api_rate_limit_hit(p_key text, p_limit integer, p_window_seconds integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_hits integer;
  v_start timestamptz;
begin
  if coalesce(p_key, '') = '' or p_limit < 1 or p_window_seconds < 1 then
    return jsonb_build_object('allowed', false, 'retry_after_seconds', 60);
  end if;

  -- One atomic statement: concurrent callers queue on the row lock, so no request is miscounted.
  insert into public.api_rate_limits as r (key, window_started_at, hits)
  values (p_key, v_now, 1)
  on conflict (key) do update
    set hits = case
          when r.window_started_at < v_now - make_interval(secs => p_window_seconds) then 1
          else r.hits + 1 end,
        window_started_at = case
          when r.window_started_at < v_now - make_interval(secs => p_window_seconds) then v_now
          else r.window_started_at end
  returning r.hits, r.window_started_at into v_hits, v_start;

  -- Tidy up old counters now and then (cheap; keeps the table tiny).
  if random() < 0.02 then
    delete from public.api_rate_limits where window_started_at < v_now - interval '1 day';
  end if;

  return jsonb_build_object(
    'allowed', v_hits <= p_limit,
    'hits', v_hits,
    'retry_after_seconds',
      greatest(1, ceil(extract(epoch from (v_start + make_interval(secs => p_window_seconds) - v_now)))::integer)
  );
end;
$$;
revoke all on function public.api_rate_limit_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.api_rate_limit_hit(text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Safe couple-portal PIN check
--    * one portal is checked one-at-a-time (advisory lock), so parallel guesses cannot sneak past the limit
--    * each visitor: 5 wrong PINs -> that visitor is paused for 15 minutes (others are NOT affected)
--    * whole portal: 30 wrong PINs from all visitors in 1 hour -> portal paused for 1 hour (stops spread-out guessing)
-- ---------------------------------------------------------------------------
alter table public.couple_portal_attempts
  add column if not exists window_started_at timestamptz not null default now();

-- Start from a clean slate: old counters used a different layout and would otherwise carry over.
delete from public.couple_portal_attempts;

create or replace function public.verify_couple_portal_pin(p_slug text, p_pin text, p_visitor text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_visitor_max constant integer := 5;
  c_visitor_window constant interval := interval '15 minutes';
  c_visitor_lock constant interval := interval '15 minutes';
  c_portal_max constant integer := 30;
  c_portal_window constant interval := interval '1 hour';
  c_portal_lock constant interval := interval '1 hour';
  c_portal_key constant text := '__TOKEN_LOCK__';

  v_slug text := trim(coalesce(p_slug, ''));
  v_visitor text := 'v:' || left(coalesce(nullif(trim(p_visitor), ''), 'unknown'), 120);
  v_now timestamptz;
  v_portal record;
  v_v record;
  v_g record;
  v_computed text;
  v_count integer;
  v_start timestamptz;
  v_locked timestamptz;
  v_g_count integer;
  v_g_start timestamptz;
  v_g_locked timestamptz;
begin
  if v_slug = '' then
    return jsonb_build_object('ok', false, 'error', 'Portal not found');
  end if;

  -- Only one PIN check per portal at a time. This is what makes parallel guessing safe.
  perform pg_advisory_xact_lock(hashtextextended('couple_portal_pin:' || v_slug, 0));
  v_now := clock_timestamp();

  select id, slug, pin_salt, pin_hash into v_portal
  from public.couple_portals where slug = v_slug limit 1;
  if v_portal.id is null then
    return jsonb_build_object('ok', false, 'error', 'Portal not found');
  end if;

  delete from public.couple_portal_attempts
   where portal_slug = v_slug and updated_at < v_now - interval '2 days';

  select * into v_v from public.couple_portal_attempts where portal_slug = v_slug and ip_hash = v_visitor;
  select * into v_g from public.couple_portal_attempts where portal_slug = v_slug and ip_hash = c_portal_key;

  if v_v.locked_until is not null and v_v.locked_until > v_now then
    return jsonb_build_object('ok', false, 'locked', true, 'scope', 'visitor',
      'retry_after_seconds', ceil(extract(epoch from (v_v.locked_until - v_now)))::integer,
      'error', 'Too many incorrect PIN attempts. Try again in 15 minutes.');
  end if;
  if v_g.locked_until is not null and v_g.locked_until > v_now then
    return jsonb_build_object('ok', false, 'locked', true, 'scope', 'portal',
      'retry_after_seconds', ceil(extract(epoch from (v_g.locked_until - v_now)))::integer,
      'error', 'This portal is temporarily paused after many incorrect PIN attempts. Please try again later.');
  end if;

  v_computed := encode(
    pg_catalog.sha256(pg_catalog.convert_to(coalesce(v_portal.pin_salt, '') || ':' || trim(coalesce(p_pin, '')), 'UTF8')),
    'hex');

  if coalesce(v_portal.pin_hash, '') <> '' and trim(coalesce(p_pin, '')) <> '' and v_computed = v_portal.pin_hash then
    delete from public.couple_portal_attempts where portal_slug = v_slug and ip_hash = v_visitor;
    return jsonb_build_object('ok', true, 'portal_id', v_portal.id);
  end if;

  -- Wrong PIN: count it against this visitor...
  if v_v.id is null or v_v.window_started_at < v_now - c_visitor_window then
    v_count := 1; v_start := v_now;
  else
    v_count := v_v.failed_count + 1; v_start := v_v.window_started_at;
  end if;
  v_locked := case when v_count >= c_visitor_max then v_now + c_visitor_lock else null end;

  insert into public.couple_portal_attempts (portal_slug, ip_hash, failed_count, locked_until, updated_at, window_started_at)
  values (v_slug, v_visitor, v_count, v_locked, v_now, v_start)
  on conflict (portal_slug, ip_hash) do update
    set failed_count = excluded.failed_count, locked_until = excluded.locked_until,
        updated_at = excluded.updated_at, window_started_at = excluded.window_started_at;

  -- ...and against the whole portal.
  if v_g.id is null or v_g.window_started_at < v_now - c_portal_window then
    v_g_count := 1; v_g_start := v_now;
  else
    v_g_count := v_g.failed_count + 1; v_g_start := v_g.window_started_at;
  end if;
  v_g_locked := case when v_g_count >= c_portal_max then v_now + c_portal_lock else null end;

  insert into public.couple_portal_attempts (portal_slug, ip_hash, failed_count, locked_until, updated_at, window_started_at)
  values (v_slug, c_portal_key, v_g_count, v_g_locked, v_now, v_g_start)
  on conflict (portal_slug, ip_hash) do update
    set failed_count = excluded.failed_count, locked_until = excluded.locked_until,
        updated_at = excluded.updated_at, window_started_at = excluded.window_started_at;

  if v_locked is not null then
    return jsonb_build_object('ok', false, 'locked', true, 'scope', 'visitor',
      'retry_after_seconds', ceil(extract(epoch from (v_locked - v_now)))::integer,
      'error', 'Too many incorrect PIN attempts. Try again in 15 minutes.');
  end if;
  return jsonb_build_object('ok', false, 'error', 'Incorrect PIN.',
    'attempts_left', greatest(0, c_visitor_max - v_count));
end;
$$;
revoke all on function public.verify_couple_portal_pin(text, text, text) from public, anon, authenticated;
grant execute on function public.verify_couple_portal_pin(text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Close the old PIN doors
--    The app now checks PINs only through the couple-portal Edge Function.
-- ---------------------------------------------------------------------------
-- Old plaintext-PIN versions: already revoked from users, not called anywhere. Remove.
drop function if exists public.unlock_couple_portal(text, text);
drop function if exists public.couple_portal_mutate(text, text, text, jsonb);
drop function if exists public.get_couple_portal_header(text);

-- Direct PIN check that anyone could call from the browser: close it (kept, not dropped, so it can be re-opened in an emergency).
revoke all on function public.fetch_couple_portal_catalog(text, text) from public, anon, authenticated;
