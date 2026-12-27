-- Additive migration: compute effective_status and return redeemer user_name in get_beta_coupon_stats().
-- Does NOT alter coupons or coupon_redemptions data or manual active/revoke toggle behavior.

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
      'duration_days', c.duration_days,
      'expires_at', c.expires_at,
      'created_at', c.created_at,
      'effective_status', case
        when not coalesce(c.active, false) then 'revoked'
        when greatest(
          coalesce(c.used_count, 0),
          (select count(*)::integer from public.coupon_redemptions r where r.coupon_id = c.id)
        ) >= greatest(coalesce(c.max_uses, 1), 1) then
          case
            when exists (
              select 1 from public.coupon_redemptions r
              where r.coupon_id = c.id
                and (
                  (r.expires_at is null and coalesce(c.duration_days, 0) <= 0)
                  or coalesce(
                    r.expires_at,
                    case
                      when coalesce(c.duration_days, 0) > 0 then r.redeemed_at + make_interval(days => c.duration_days)
                      else null
                    end
                  ) > now()
                )
            ) then 'redeemed_active'
            when not exists (select 1 from public.coupon_redemptions r where r.coupon_id = c.id)
              and coalesce(c.duration_days, 0) <= 0 then 'redeemed_active'
            else 'redeemed_expired'
          end
        when c.expires_at is not null and c.expires_at <= now() then 'expired'
        else 'active'
      end,
      'redemptions', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', r.id,
          'user_id', r.user_id,
          'user_name', coalesce(p.name, ''),
          'user_email', coalesce(nullif(r.user_email, ''), p.email, ''),
          'redeemed_at', r.redeemed_at,
          'expires_at', r.expires_at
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

revoke all on function public.get_beta_coupon_stats() from anon, public;
grant execute on function public.get_beta_coupon_stats() to authenticated;
