-- Delegate legacy 1-arg public.redeem_coupon_code(p_code text) overload to the hardened 3-arg RPC
-- so callers (including supabase/functions/redeem-coupon/index.ts) cannot bypass email verification,
-- rate limiting, email-linked duplicate checks, duration_days expiry, or billing_events logging.

create or replace function public.redeem_coupon_code(p_code text)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.redeem_coupon_code(p_code, ''::text, ''::text);
$$;

revoke all on function public.redeem_coupon_code(text) from anon, public;
grant execute on function public.redeem_coupon_code(text) to authenticated;
