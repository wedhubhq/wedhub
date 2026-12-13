-- Final Pre-Beta Pass:
-- 1. Support 'both' in profiles.wedding_focus & workspaces.wedding_focus (+ onboarding/coupon RPCs)
-- 2. Strip (Western)/(Indian)/(South Asian) brackets from Event cards, filter_sections, and tracks.events

-- Drop & recreate CHECK constraints safely to allow ('western', 'south_asian', 'both')
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conrelid::regclass AS tbl, conname
    FROM pg_constraint
    WHERE contype = 'c'
      AND connamespace = 'public'::regnamespace
      AND conrelid IN ('public.profiles'::regclass, 'public.workspaces'::regclass)
      AND pg_get_constraintdef(oid) ILIKE '%wedding_focus%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', r.tbl, r.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_wedding_focus_check
  CHECK (wedding_focus = ANY (ARRAY['western'::text, 'south_asian'::text, 'both'::text]));

ALTER TABLE public.workspaces
  ADD CONSTRAINT workspaces_wedding_focus_check
  CHECK (wedding_focus = ANY (ARRAY['western'::text, 'south_asian'::text, 'both'::text]));

-- Update 8-arg complete_user_onboarding to allow 'both' wedding focus
CREATE OR REPLACE FUNCTION public.complete_user_onboarding(
  p_name text,
  p_phone text DEFAULT ''::text,
  p_agency text DEFAULT ''::text,
  p_workspace_type text DEFAULT 'individual'::text,
  p_studio_role text DEFAULT 'studio_admin'::text,
  p_avatar jsonb DEFAULT '{"type": "character", "value": "char-director"}'::jsonb,
  p_wedding_focus text DEFAULT 'both'::text,
  p_terms_accepted boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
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
  v_focus text := case
    when p_wedding_focus in ('western', 'south_asian', 'both') then p_wedding_focus
    else 'both'
  end;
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
    set name = coalesce(nullif(trim(p_name), ''), name),
        phone = coalesce(nullif(trim(p_phone), ''), phone),
        avatar = coalesce(p_avatar, avatar),
        needs_onboarding = false,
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
$function$;

-- Update 3-arg redeem_coupon_code to allow 'both' wedding focus
CREATE OR REPLACE FUNCTION public.redeem_coupon_code(
  p_code text,
  p_studio_name text DEFAULT ''::text,
  p_wedding_focus text DEFAULT ''::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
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
  v_focus text := case
    when p_wedding_focus in ('western', 'south_asian', 'both') then p_wedding_focus
    else 'both'
  end;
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

  delete from public.coupon_redemption_attempts where user_id = v_uid;

  return jsonb_build_object(
    'ok', true,
    'plan', v_coupon.plan_unlocked,
    'role', v_next_role
  );
end;
$function$;

-- Clean bracketed focus suffixes from app_config.taxonomies.events, filter_sections ('event'), and tracks.events
DO $$
DECLARE
  v_raw_events jsonb;
  v_elem jsonb;
  v_clean_id text;
  v_style text;
  v_key text;
  v_seen text[] := '{}'::text[];
  v_next_events jsonb := '[]'::jsonb;
  v_opts jsonb;
  v_next_opts text[] := '{}'::text[];
  v_opt text;
  v_clean_opt text;
BEGIN
  SELECT taxonomies->'events' INTO v_raw_events
  FROM public.app_config
  WHERE id = 'global';

  IF v_raw_events IS NOT NULL AND jsonb_typeof(v_raw_events) = 'array' THEN
    FOR v_elem IN SELECT value FROM jsonb_array_elements(v_raw_events)
    LOOP
      v_clean_id := trim(regexp_replace(coalesce(v_elem->>'id', ''), '\s*\(\s*(south\s*asian|indian|western)\s*\)\s*', '', 'gi'));
      IF v_clean_id = '' THEN
        CONTINUE;
      END IF;
      v_style := coalesce(v_elem->>'catalogStyle', 'both');
      IF v_style NOT IN ('western', 'south_asian', 'both') THEN
        v_style := 'both';
      END IF;
      IF coalesce(v_elem->>'id', '') ~* '\(\s*(south\s*asian|indian)\s*\)' THEN
        v_style := 'south_asian';
      ELSIF coalesce(v_elem->>'id', '') ~* '\(\s*western\s*\)' THEN
        v_style := 'western';
      END IF;

      v_key := lower(v_clean_id) || '::' || v_style;
      IF NOT (v_key = ANY(v_seen)) THEN
        v_seen := array_append(v_seen, v_key);
        v_next_events := v_next_events || jsonb_build_array(
          v_elem
          || jsonb_build_object(
               'id', v_clean_id,
               'label', upper(v_clean_id),
               'catalogStyle', v_style
             )
        );
      END IF;
    END LOOP;

    UPDATE public.app_config
    SET taxonomies = jsonb_set(coalesce(taxonomies, '{}'::jsonb), '{events}', v_next_events, true),
        updated_at = now()
    WHERE id = 'global';
  END IF;

  -- Deduplicate public.filter_sections options for music event (jsonb array)
  SELECT options INTO v_opts
  FROM public.filter_sections
  WHERE key = 'event' AND content_type = 'music'
  LIMIT 1;

  IF v_opts IS NOT NULL AND jsonb_typeof(v_opts) = 'array' THEN
    FOR v_opt IN SELECT value FROM jsonb_array_elements_text(v_opts)
    LOOP
      v_clean_opt := trim(regexp_replace(coalesce(v_opt, ''), '\s*\(\s*(south\s*asian|indian|western)\s*\)\s*', '', 'gi'));
      IF v_clean_opt <> '' AND NOT (lower(v_clean_opt) = ANY(
        SELECT lower(x) FROM unnest(v_next_opts) AS x
      )) THEN
        v_next_opts := array_append(v_next_opts, v_clean_opt);
      END IF;
    END LOOP;

    UPDATE public.filter_sections
    SET options = to_jsonb(v_next_opts),
        updated_at = now()
    WHERE key = 'event' AND content_type = 'music';
  END IF;

  -- Strip brackets on any existing tracks.events cleanly without losing assignments
  UPDATE public.tracks t
  SET events = sub.clean_events
  FROM (
    SELECT
      id,
      array(
        SELECT clean_val
        FROM (
          SELECT DISTINCT ON (lower(clean_val)) clean_val, ord
          FROM (
            SELECT trim(regexp_replace(el, '\s*\(\s*(south\s*asian|indian|western)\s*\)\s*', '', 'gi')) AS clean_val,
                   ord
            FROM unnest(t2.events) WITH ORDINALITY AS u(el, ord)
          ) x
          WHERE clean_val <> ''
          ORDER BY lower(clean_val), ord
        ) deduped
        ORDER BY ord
      ) AS clean_events
    FROM public.tracks t2
    WHERE EXISTS (
      SELECT 1 FROM unnest(t2.events) el
      WHERE el ~* '\(\s*(south\s*asian|indian|western)\s*\)'
    )
  ) sub
  WHERE t.id = sub.id;
END;
$$;
