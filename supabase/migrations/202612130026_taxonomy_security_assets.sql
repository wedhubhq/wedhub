-- Migration 026: Pre-beta Taxonomy Polish (Indian naming, Genre 15, Feel/Mood 11, Lyrics/Instrumental + Vocals),
-- Studio Owner-only name lock on profiles, provider-agnostic LOWER(TRIM(email)) invite matching,
-- and secure `site-assets` / `thumbnails` Storage bucket + RLS policies.
-- Strictly additive & non-destructive.

-- 1. Lock `profiles.agency` updates for `studio_editor` so only Studio Owners (or trusted RPCs) can modify studio name.
-- (`workspaces_owner_update` already restricts `workspaces` updates to `owner_id = auth.uid()`.)
create or replace function public.guard_profile_sensitive_columns_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('wedhub.trusted_rpc', true) = 'true' or auth.uid() is null then
    return new;
  end if;

  if new.role is distinct from old.role
     or new.plan is distinct from old.plan
     or new.workspace_id is distinct from old.workspace_id
     or new.needs_onboarding is distinct from old.needs_onboarding then
    raise exception 'Direct modification of role, plan, or workspace is not allowed.' using errcode = '42501';
  end if;

  if old.role = 'studio_editor' and new.agency is distinct from old.agency then
    raise exception 'Only the Studio Owner can update the studio name.' using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function public.guard_profile_sensitive_columns_fn() from anon, authenticated, public;

-- 2. Provider-agnostic case/whitespace-insensitive email matching on invite RPCs (Google OAuth & Email OTP parity)
create or replace function public.get_pending_invite_details(p_token text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_plan text;
  v_inv record;
  v_ws_name text;
begin
  if v_uid is null then
    return jsonb_build_object('pending', null);
  end if;
  select lower(trim(coalesce(email, ''))), email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  if v_confirmed is null or v_email = '' then
    return jsonb_build_object('pending', null);
  end if;
  select plan into v_plan from public.profiles where id = v_uid;

  if trim(coalesce(p_token, '')) <> '' then
    select * into v_inv
    from public.invites
    where token = trim(p_token)
      and accepted_at is null
      and expires_at > now()
    limit 1;
  else
    select * into v_inv
    from public.invites
    where lower(trim(invited_email)) = v_email
      and accepted_at is null
      and expires_at > now()
    order by created_at desc
    limit 1;
  end if;

  if v_inv.id is null then
    return jsonb_build_object('pending', null);
  end if;

  if coalesce(trim(v_inv.invited_email), '') <> '' and lower(trim(v_inv.invited_email)) <> v_email then
    return jsonb_build_object('pending', null, 'mismatchError', 'This invite was issued for a different email address.');
  end if;

  select name into v_ws_name from public.workspaces where id = v_inv.studio_id;

  return jsonb_build_object(
    'pending', jsonb_build_object(
      'token', v_inv.token,
      'role', v_inv.role,
      'studioName', coalesce(v_ws_name, 'Wedding Studio'),
      'invitedEmail', v_inv.invited_email,
      'wouldCancelIndividualPro', (v_inv.role in ('studio_editor', 'studio_admin') and coalesce(v_plan, '') = 'individual_paid')
    )
  );
end;
$$;

revoke all on function public.get_pending_invite_details(text) from anon, public;
grant execute on function public.get_pending_invite_details(text) to authenticated;

create or replace function public.sync_my_pending_invites()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_needs_ob boolean := false;
  v_inv record;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false);
  end if;

  select lower(trim(coalesce(email, ''))), email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  if v_email = '' or v_confirmed is null then
    return jsonb_build_object('ok', false);
  end if;

  select coalesce(needs_onboarding, false) into v_needs_ob from public.profiles where id = v_uid;
  if v_needs_ob then
    return jsonb_build_object('ok', true, 'deferredForOnboarding', true);
  end if;

  select * into v_inv
  from public.invites
  where lower(trim(invited_email)) = v_email
    and role in ('wedhub_admin', 'wedhub_team')
    and accepted_at is null
    and expires_at > now()
  order by created_at desc
  limit 1;

  if v_inv.id is not null then
    return public.accept_invite(v_inv.token);
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);
  update public.curator_team set status = 'Active'
  where lower(trim(email)) = v_email and status = 'Invited';

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.sync_my_pending_invites() from anon, public;
grant execute on function public.sync_my_pending_invites() to authenticated;

create or replace function public.accept_invite(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_inv record;
  v_ws_plan text;
  v_ws_name text;
  v_cur_needs_ob boolean := true;
  v_old_plan text;
  v_old_ws uuid;
  v_target_role text;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'Please sign in first.');
  end if;

  select lower(trim(coalesce(email, ''))), email_confirmed_at into v_email, v_confirmed from auth.users where id = v_uid;
  if v_confirmed is null or v_email = '' then
    return jsonb_build_object('error', 'Verify your email address before accepting an invite.');
  end if;

  select needs_onboarding, plan, workspace_id into v_cur_needs_ob, v_old_plan, v_old_ws
  from public.profiles where id = v_uid;

  select * into v_inv from public.invites where token = trim(coalesce(p_token, '')) limit 1;

  if v_inv.id is null then
    return jsonb_build_object('error', 'Invite link not found.');
  end if;
  if v_inv.accepted_at is not null and v_inv.accepted_by <> v_uid then
    return jsonb_build_object('error', 'This invite link has already been claimed.');
  end if;
  if v_inv.expires_at < now() then
    return jsonb_build_object('error', 'This invite link has expired.');
  end if;
  if coalesce(trim(v_inv.invited_email), '') <> '' and lower(trim(v_inv.invited_email)) <> v_email then
    return jsonb_build_object('error', 'This invite was issued for a different email address.');
  end if;

  perform set_config('wedhub.trusted_rpc', 'true', true);

  if v_inv.role in ('wedhub_admin', 'wedhub_team') then
    insert into public.curator_team (name, email, role, status)
    values (coalesce(nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)), v_email, v_inv.role, 'Active')
    on conflict (email) do update set role = excluded.role, status = 'Active';

    insert into public.platform_admins (email, role)
    values (v_email, v_inv.role)
    on conflict (email) do update set role = excluded.role;

    update public.profiles
    set name = coalesce(nullif(name, ''), nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        role = v_inv.role,
        plan = 'studio_paid',
        agency = 'WedHub Team',
        needs_onboarding = false,
        updated_at = now()
    where id = v_uid;
  else
    v_target_role := case when v_inv.role = 'studio_admin' then 'studio_admin' else 'studio_editor' end;
    select plan, name into v_ws_plan, v_ws_name from public.workspaces where id = v_inv.studio_id;

    if coalesce(v_old_plan, '') = 'individual_paid' then
      update public.profiles
      set previous_plan = 'individual_paid',
          pending_manual_refund = true,
          cancelled_pro_at = now()
      where id = v_uid;

      if v_old_ws is not null and v_old_ws <> v_inv.studio_id then
        update public.workspaces
        set plan = 'individual_free',
            billing = jsonb_build_object('status', 'Cancelled (Pending Manual Refund)')
        where id = v_old_ws and owner_id = v_uid;
      end if;
    end if;

    update public.profiles
    set name = coalesce(nullif(name, ''), nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        role = v_target_role,
        workspace_id = v_inv.studio_id,
        agency = coalesce(v_ws_name, agency),
        plan = coalesce(v_ws_plan, 'studio_trial'),
        needs_onboarding = coalesce(v_cur_needs_ob, false),
        updated_at = now()
    where id = v_uid;

    update public.studio_members
    set status = 'Active', role = v_target_role
    where workspace_id = v_inv.studio_id and lower(trim(email)) = v_email;

    if not found then
      insert into public.studio_members (workspace_id, name, email, role, status)
      values (
        v_inv.studio_id,
        coalesce(nullif(v_inv.invited_name, ''), split_part(v_email, '@', 1)),
        v_email,
        v_target_role,
        'Active'
      );
    end if;
  end if;

  update public.invites
  set accepted_at = now(), accepted_by = v_uid
  where id = v_inv.id;

  return jsonb_build_object(
    'ok', true,
    'role', v_inv.role,
    'studioName', coalesce(v_ws_name, 'Studio'),
    'cancelledPro', (coalesce(v_old_plan, '') = 'individual_paid' and v_inv.role in ('studio_editor', 'studio_admin'))
  );
end;
$$;

revoke all on function public.accept_invite(text) from anon, public;
grant execute on function public.accept_invite(text) to authenticated;

-- 3. Provision & lock down Supabase Storage `site-assets` public bucket + tighten `thumbnails` writes to Curators/Admins
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'site-assets',
  'site-assets',
  true,
  524288,
  array[
    'image/webp',
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/svg+xml',
    'image/x-icon',
    'image/vnd.microsoft.icon'
  ]
)
on conflict (id) do update
  set public = true,
      file_size_limit = 524288,
      allowed_mime_types = array[
        'image/webp',
        'image/png',
        'image/jpeg',
        'image/gif',
        'image/svg+xml',
        'image/x-icon',
        'image/vnd.microsoft.icon'
      ];

drop policy if exists "site_assets_public_read" on storage.objects;
create policy "site_assets_public_read" on storage.objects
  for select to public
  using (bucket_id = 'site-assets');

drop policy if exists "site_assets_curator_insert" on storage.objects;
create policy "site_assets_curator_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'site-assets' and public.is_wedhub_curator());

drop policy if exists "site_assets_curator_update" on storage.objects;
create policy "site_assets_curator_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'site-assets' and public.is_wedhub_curator())
  with check (bucket_id = 'site-assets' and public.is_wedhub_curator());

drop policy if exists "site_assets_curator_delete" on storage.objects;
create policy "site_assets_curator_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'site-assets' and public.is_wedhub_curator());

drop policy if exists "thumbnails_auth_upload" on storage.objects;
drop policy if exists "thumbnails_curator_insert" on storage.objects;
create policy "thumbnails_curator_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'thumbnails' and public.is_wedhub_curator());

drop policy if exists "thumbnails_curator_update" on storage.objects;
create policy "thumbnails_curator_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'thumbnails' and public.is_wedhub_curator())
  with check (bucket_id = 'thumbnails' and public.is_wedhub_curator());

drop policy if exists "thumbnails_curator_delete" on storage.objects;
create policy "thumbnails_curator_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'thumbnails' and public.is_wedhub_curator());

-- 4. Update live filter_sections & app_config.taxonomies cleanly (non-destructive)
do $$
declare
  v_genres jsonb := '["Bollywood","Indie","Acoustic / Unplugged","Cinematic / Score","Pop","Classical / Sufi","Punjabi / Bhangra","Folk / Traditional","Jazz / Vintage","Lo-Fi / Chill","R&B / Soul","Electronic / House","Ambient / Minimal","Rock / Alternative","Qawwali / Devotional"]'::jsonb;
  v_feels jsonb := '["Romantic","Emotional","Soulful / Intimate","Uplifting","Happy / Joyful","Energetic / Party","Cinematic / Epic","Dreamy / Ethereal","Nostalgic","Playful / Fun","Dramatic / Intense"]'::jsonb;
  v_lyrics_opts jsonb := '["With Lyrics","Instrumental"]'::jsonb;
  v_vocals_opts jsonb := '["Male","Female","Duet","N/A"]'::jsonb;
  v_event_opts jsonb := '[]'::jsonb;
  v_tax jsonb := '{}'::jsonb;
  v_events jsonb := '[]'::jsonb;
begin
  -- Update existing `event` options replacing `(South Asian)` -> `(Indian)`
  select coalesce(
    (
      select jsonb_agg(
        regexp_replace(val, '\(\s*South\s*Asian\s*\)', '(Indian)', 'gi')
      )
      from jsonb_array_elements_text(options) as val
    ),
    '[]'::jsonb
  )
  into v_event_opts
  from public.filter_sections
  where content_type = 'music' and key = 'event'
  limit 1;

  if jsonb_typeof(v_event_opts) = 'array' and jsonb_array_length(v_event_opts) > 0 then
    update public.filter_sections
    set label = 'Suggested Event',
        options = v_event_opts,
        updated_at = now()
    where content_type = 'music' and key = 'event';
  end if;

  update public.filter_sections
  set options = v_feels, updated_at = now()
  where content_type = 'music' and key = 'feel';

  update public.filter_sections
  set options = v_genres, updated_at = now()
  where content_type = 'music' and key = 'genre';

  insert into public.filter_sections (key, label, content_type, is_visible, is_builtin, sort_order, options)
  values ('vocalType', 'Lyrics / Instrumental', 'music', true, true, 7, v_lyrics_opts)
  on conflict (content_type, key) do update
    set label = 'Lyrics / Instrumental',
        options = v_lyrics_opts,
        updated_at = now();

  insert into public.filter_sections (key, label, content_type, is_visible, is_builtin, sort_order, options)
  values ('custom_vocal_gender', 'Vocals', 'music', true, false, 8, v_vocals_opts)
  on conflict (content_type, key) do update
    set label = 'Vocals',
        options = v_vocals_opts,
        updated_at = now();

  -- Sync app_config.taxonomies cleanly while preserving existing event thumbnails, gradients & order
  select coalesce(taxonomies, '{}'::jsonb)
  into v_tax
  from public.app_config
  where id = 'global'
  limit 1;

  if v_tax is not null and v_tax <> '{}'::jsonb then
    if jsonb_typeof(v_tax->'events') = 'array' then
      select coalesce(
        jsonb_agg(
          jsonb_set(
            jsonb_set(
              ev,
              '{id}',
              to_jsonb(regexp_replace(coalesce(ev->>'id', ''), '\(\s*South\s*Asian\s*\)', '(Indian)', 'gi'))
            ),
            '{label}',
            to_jsonb(regexp_replace(coalesce(ev->>'label', ''), '\(\s*SOUTH\s*ASIAN\s*\)', '(INDIAN)', 'gi'))
          )
        ),
        '[]'::jsonb
      )
      into v_events
      from jsonb_array_elements(v_tax->'events') as ev;

      v_tax := jsonb_set(v_tax, '{events}', v_events);
    end if;

    v_tax := jsonb_set(v_tax, '{feels}', v_feels, true);
    v_tax := jsonb_set(v_tax, '{genres}', v_genres, true);
    v_tax := jsonb_set(v_tax, '{vocalTypes}', v_lyrics_opts, true);
    v_tax := jsonb_set(v_tax, '{vocalGenders}', v_vocals_opts, true);

    update public.app_config
    set taxonomies = v_tax,
        updated_at = now()
    where id = 'global';
  end if;
end;
$$;
