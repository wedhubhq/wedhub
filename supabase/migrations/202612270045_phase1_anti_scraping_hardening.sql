-- Phase 1 Anti-Scraping & Data Exposure Hardening (additive/idempotent).

-- 1. Close unthrottled direct RPC header probing; route headers through the rate-limited couple-portal Edge Function.
revoke execute on function public.get_public_couple_portal_header(text) from public, anon, authenticated;

-- 2. Drop unused legacy couple portal full-catalog RPC (no production callers remain).
drop function if exists public.fetch_couple_portal_catalog(text, text);

-- 3. Remove redundant table privileges that relied solely on RLS.
revoke all on table public.discovery_queue from anon;
revoke all on table public.couple_portal_attempts from anon, authenticated;
