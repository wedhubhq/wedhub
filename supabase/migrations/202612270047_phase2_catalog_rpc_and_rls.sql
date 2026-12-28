-- Phase 2 Anti-Scraping & Data Exposure Hardening (additive/idempotent).
-- Moves catalog browse/search/hydration to server-side paginated, tier-enforced, rate-limited RPCs
-- and restricts direct SELECT on public.tracks / public.prebuilt_playlists to curators/admins only.

-- 1. Restrict direct table reads & realtime publication
drop policy if exists tracks_read_auth on public.tracks;
create policy tracks_read_auth
  on public.tracks
  for select
  to authenticated
  using (public.is_wedhub_admin() or public.is_wedhub_curator());

drop policy if exists prebuilt_read_auth on public.prebuilt_playlists;
create policy prebuilt_read_auth
  on public.prebuilt_playlists
  for select
  to authenticated
  using (public.is_wedhub_admin() or public.is_wedhub_curator());

revoke select on table public.filter_sections from anon;
drop policy if exists filter_sections_read_all on public.filter_sections;
create policy filter_sections_read_all
  on public.filter_sections
  for select
  to authenticated
  using (true);

revoke select on table public.app_config from anon;
drop policy if exists app_config_read_all on public.app_config;
create policy app_config_read_all
  on public.app_config
  for select
  to authenticated
  using (true);

do $$
begin
  if exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tracks'
  ) then
    alter publication supabase_realtime drop table public.tracks;
  end if;
  if exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'prebuilt_playlists'
  ) then
    alter publication supabase_realtime drop table public.prebuilt_playlists;
  end if;
exception
  when undefined_object then null;
end;
$$;

-- 2. Public landing branding RPC (no taxonomies or internal keys exposed to anon)
create or replace function public.get_public_site_branding()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg jsonb := '{}'::jsonb;
begin
  select coalesce(site_config, '{}'::jsonb)
  into v_cfg
  from public.app_config
  where id = 'global'
  limit 1;

  return jsonb_strip_nulls(jsonb_build_object(
    'tagline', v_cfg->'tagline',
    'landingBrief', v_cfg->'landingBrief',
    'featureChips', v_cfg->'featureChips',
    'footerLeft', v_cfg->'footerLeft',
    'footerRightTop', v_cfg->'footerRightTop',
    'footerRightBottom', v_cfg->'footerRightBottom',
    'customLogoUrl', v_cfg->'customLogoUrl',
    'darkLogoUrl', v_cfg->'darkLogoUrl',
    'faviconUrl', v_cfg->'faviconUrl',
    'fontFamily', v_cfg->'fontFamily',
    'onboardingVideoUrl', v_cfg->'onboardingVideoUrl'
  ));
end;
$$;

revoke all on function public.get_public_site_branding() from public;
grant execute on function public.get_public_site_branding() to anon, authenticated;

-- 3. Private internal helpers (not callable directly by anon or authenticated)
create or replace function public._effective_catalog_tier(p_uid uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prof record;
  v_ws record;
begin
  if p_uid is null then
    return 'free';
  end if;

  select role, plan, plan_expires_at, workspace_id
  into v_prof
  from public.profiles
  where id = p_uid
  limit 1;

  if not found then
    return 'free';
  end if;

  if v_prof.role in ('wedhub_admin', 'wedhub_team') then
    return 'curator';
  end if;

  if v_prof.workspace_id is not null then
    select plan, plan_expires_at, trial_ends_at
    into v_ws
    from public.workspaces
    where id = v_prof.workspace_id
    limit 1;

    if found then
      if v_ws.plan in ('individual_paid', 'studio_paid')
         and (v_ws.plan_expires_at is null or v_ws.plan_expires_at > now()) then
        return 'paid';
      end if;
      if v_ws.plan = 'studio_trial'
         and (coalesce(v_ws.plan_expires_at, v_ws.trial_ends_at) is null
              or coalesce(v_ws.plan_expires_at, v_ws.trial_ends_at) > now()) then
        return 'paid';
      end if;
    end if;
  end if;

  if v_prof.plan in ('individual_paid', 'studio_paid', 'studio_trial')
     and (v_prof.plan_expires_at is null or v_prof.plan_expires_at > now()) then
    return 'paid';
  end if;

  return 'free';
end;
$$;

revoke all on function public._effective_catalog_tier(uuid) from public, anon, authenticated;

create or replace function public._parse_duration_seconds(p_raw text)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_clean text := trim(coalesce(p_raw, ''));
  v_parts text[];
begin
  if v_clean = '' then
    return null;
  end if;

  if v_clean ~ '^[0-9]+(\.[0-9]+)?$' then
    return round(v_clean::numeric)::integer;
  end if;

  if v_clean ~ '^[0-9]+:[0-9]{1,2}$' then
    v_parts := string_to_array(v_clean, ':');
    return v_parts[1]::integer * 60 + v_parts[2]::integer;
  end if;

  if v_clean ~ '^[0-9]+:[0-9]{1,2}:[0-9]{1,2}$' then
    v_parts := string_to_array(v_clean, ':');
    return v_parts[1]::integer * 3600 + v_parts[2]::integer * 60 + v_parts[3]::integer;
  end if;

  return null;
end;
$$;

revoke all on function public._parse_duration_seconds(text) from public, anon, authenticated;

create or replace function public._project_catalog_track(t public.tracks)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_vocal_type text := coalesce(t.vocal_type, '');
  v_raw_vocals text := trim(coalesce(t.custom_filters->>'custom_vocal_gender', ''));
  v_vocals text := null;
begin
  if lower(v_vocal_type) <> 'instrumental'
     and v_raw_vocals <> ''
     and lower(v_raw_vocals) not in ('n/a', 'na') then
    v_vocals := v_raw_vocals;
  end if;

  return jsonb_build_object(
    'id', t.id,
    'title', coalesce(t.title, ''),
    'artist', coalesce(t.artist, ''),
    'duration', coalesce(t.duration, ''),
    'url', coalesce(t.url, ''),
    'spotify_url', coalesce(t.spotify_url, ''),
    'soundcloud_url', coalesce(t.soundcloud_url, ''),
    'youtube_url', coalesce(t.youtube_url, ''),
    'language', coalesce(t.language, array[]::text[]),
    'vocal_type', v_vocal_type,
    'vocals', v_vocals,
    'pace', coalesce(t.pace, ''),
    'release_year', case when coalesce(t.content_type, 'music') = 'sfx' then null else t.release_year end,
    'content_type', case when coalesce(t.content_type, 'music') = 'sfx' then 'sfx' else 'music' end,
    'sfx_category', case when coalesce(t.content_type, 'music') = 'sfx' then coalesce(t.sfx_category, '') else null end,
    'catalog_style', coalesce(t.catalog_style, 'both')
  );
end;
$$;

revoke all on function public._project_catalog_track(public.tracks) from public, anon, authenticated;

-- 4. Server-side paginated, tier-enforced, rate-limited catalog search RPC
create or replace function public.search_catalog_tracks(
  p_query text default '',
  p_content_type text default 'music',
  p_focus text default 'both',
  p_filters jsonb default '{}'::jsonb,
  p_liked_only boolean default false,
  p_limit integer default 20,
  p_offset integer default 0,
  p_seed text default '',
  p_sort text default 'seeded'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tier text;
  v_rl_burst jsonb;
  v_rl_daily jsonb;
  v_limit integer := greatest(1, least(25, coalesce(p_limit, 20)));
  v_offset integer := greatest(0, least(500, coalesce(p_offset, 0)));
  v_content text := case
    when lower(trim(coalesce(p_content_type, 'music'))) in ('music', 'sfx', 'all')
      then lower(trim(coalesce(p_content_type, 'music')))
    else 'music'
  end;
  v_focus text := case
    when lower(trim(coalesce(p_focus, 'both'))) in ('western', 'south_asian', 'both')
      then lower(trim(coalesce(p_focus, 'both')))
    else 'both'
  end;
  v_sort text := case
    when lower(trim(coalesce(p_sort, 'seeded'))) = 'recent' then 'recent'
    else 'seeded'
  end;
  v_seed text := left(coalesce(p_seed, ''), 120);
  v_raw_query text := lower(trim(left(coalesce(p_query, ''), 120)));
  v_norm_query text;
  v_tokens text[] := array[]::text[];
  v_filters jsonb := '{}'::jsonb;
  v_liked_only boolean := false;
  v_year integer := extract(year from now())::integer;
  v_event text := '';
  v_feel text := '';
  v_source text := '';
  v_release_year text := '';
  v_genre text := '';
  v_pace text := '';
  v_vocal_type text := '';
  v_length_bucket text := '';
  v_sfx_category text := '';
  v_languages text[] := array[]::text[];
  v_custom_keys text[] := array[]::text[];
  v_total integer := 0;
  v_tracks jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  v_tier := public._effective_catalog_tier(v_uid);

  if v_tier <> 'curator' then
    v_rl_burst := public.api_rate_limit_hit('catalog_search_1m:' || v_uid::text, 30, 60);
    if coalesce((v_rl_burst->>'allowed')::boolean, false) is not true then
      return jsonb_build_object(
        'ok', false,
        'rate_limited', true,
        'retry_after_seconds', coalesce((v_rl_burst->>'retry_after_seconds')::integer, 60),
        'error', 'Too many catalog searches. Please wait a moment and try again.'
      );
    end if;

    v_rl_daily := public.api_rate_limit_hit('catalog_search_24h:' || v_uid::text, 400, 86400);
    if coalesce((v_rl_daily->>'allowed')::boolean, false) is not true then
      return jsonb_build_object(
        'ok', false,
        'rate_limited', true,
        'retry_after_seconds', coalesce((v_rl_daily->>'retry_after_seconds')::integer, 3600),
        'error', 'Daily catalog browse limit reached. Please try again later.'
      );
    end if;
  end if;

  -- Normalize search query tokens
  v_norm_query := trim(regexp_replace(v_raw_query, '[/\\|_,.;:()\[\]{}"''`~!@#$%^*+=?<>–—-]+', ' ', 'g'));
  if v_norm_query <> '' then
    select coalesce(array_agg(tok), array[]::text[])
    into v_tokens
    from (
      select tok from unnest(regexp_split_to_array(v_norm_query, '\s+')) as tok
      where tok <> '' and tok not in ('song', 'songs', 'music', 'track', 'tracks', 'audio', 'for', 'the', 'a', 'in', 'of', 'wedding')
    ) s;
    if cardinality(v_tokens) = 0 then
      select coalesce(array_agg(tok), array[]::text[])
      into v_tokens
      from unnest(regexp_split_to_array(v_norm_query, '\s+')) as tok
      where tok <> '';
    end if;
  end if;

  -- Server-side tier enforcement: Free users cannot apply filters or likedOnly
  if v_tier in ('paid', 'curator') then
    v_filters := case when jsonb_typeof(coalesce(p_filters, '{}'::jsonb)) = 'object' then coalesce(p_filters, '{}'::jsonb) else '{}'::jsonb end;
    v_liked_only := coalesce(p_liked_only, false) or coalesce((v_filters->>'likedOnly')::boolean, false);

    v_event := lower(trim(regexp_replace(coalesce(v_filters->>'event', ''), '\s*\(\s*(south\s*asian|indian|western)\s*\)', '', 'gi')));
    v_feel := lower(trim(coalesce(v_filters->>'feel', '')));
    v_source := lower(trim(coalesce(v_filters->>'source', '')));
    v_release_year := trim(coalesce(v_filters->>'releaseYear', ''));
    v_genre := lower(trim(coalesce(v_filters->>'genre', '')));
    v_pace := lower(trim(coalesce(v_filters->>'pace', '')));
    v_vocal_type := lower(trim(coalesce(v_filters->>'vocalType', '')));
    v_length_bucket := lower(trim(regexp_replace(replace(replace(coalesce(v_filters->>'lengthBucket', ''), '–', '-'), '—', '-'), '\s*-\s*', ' - ', 'g')));
    v_sfx_category := lower(trim(coalesce(v_filters->>'sfxCategory', '')));

    if jsonb_typeof(v_filters->'language') = 'array' then
      select coalesce(array_agg(distinct lower(trim(val))), array[]::text[])
      into v_languages
      from jsonb_array_elements_text(v_filters->'language') as val
      where trim(val) <> '';
    elsif coalesce(trim(v_filters->>'language'), '') <> '' then
      select coalesce(array_agg(distinct lower(trim(val))), array[]::text[])
      into v_languages
      from unnest(regexp_split_to_array(v_filters->>'language', '[,/;|]+')) as val
      where trim(val) <> '';
    end if;

    select coalesce(array_agg(k), array[]::text[])
    into v_custom_keys
    from jsonb_object_keys(v_filters) as k
    where k not in (
      'event', 'feel', 'language', 'source', 'releaseYear', 'genre', 'pace',
      'vocalType', 'lengthBucket', 'sfxCategory', 'likedOnly',
      'hiddenTags', 'tags', 'keywords', 'catalogStyle', 'weddingFocus'
    )
    and trim(coalesce(v_filters->>k, '')) <> '';
  end if;

  with filtered as (
    select
      t,
      case
        when cardinality(v_tokens) = 0 then 0
        when lower(trim(coalesce(t.title, ''))) = v_norm_query then 6
        when lower(trim(coalesce(t.artist, ''))) = v_norm_query
             or exists (
               select 1 from unnest(string_to_array(lower(coalesce(t.artist, '')), '|')) as ap
               where trim(ap) = v_norm_query
             ) then 5
        when lower(coalesce(t.title, '')) like v_norm_query || '%' then 4
        when lower(coalesce(t.title, '')) like '%' || v_norm_query || '%' then 3
        when lower(coalesce(t.artist, '')) like '%' || v_norm_query || '%' then 2
        when v_tier = 'free' then 1
        else 0
      end as rel_tier,
      case
        when cardinality(v_languages) = 0 then 0
        else (
          select count(*)::integer
          from unnest(coalesce(t.language, array[]::text[])) as tl
          where lower(trim(tl)) = any(v_languages)
        )
      end as lang_score
    from public.tracks t
    where
      -- Content type filter
      (
        v_content = 'all'
        or (v_content = 'sfx' and coalesce(t.content_type, 'music') = 'sfx')
        or (v_content = 'music' and coalesce(t.content_type, 'music') <> 'sfx')
      )
      -- Focus filter (SFX ignores focus)
      and (
        v_focus = 'both'
        or coalesce(t.content_type, 'music') = 'sfx'
        or coalesce(t.catalog_style, 'both') = 'both'
        or coalesce(t.catalog_style, 'both') = v_focus
      )
      -- Paid / Curator filters (all empty/false for Free tier)
      and (
        v_event = ''
        or exists (
          select 1 from unnest(coalesce(t.events, array[]::text[])) as ev
          where lower(trim(regexp_replace(ev, '\s*\(\s*(south\s*asian|indian|western)\s*\)', '', 'gi'))) = v_event
        )
      )
      and (
        v_feel = ''
        or exists (
          select 1 from unnest(coalesce(t.feels, array[]::text[])) as fl
          where lower(trim(fl)) = v_feel
             or (v_feel = 'happy / joyful' and lower(trim(fl)) = 'happy')
             or (v_feel = 'soulful / intimate' and lower(trim(fl)) = 'soulful')
             or (v_feel = 'energetic / party' and lower(trim(fl)) = 'upbeat')
             or (v_feel = 'cinematic / epic' and lower(trim(fl)) in ('grand', 'cinematic'))
        )
      )
      and (
        cardinality(v_languages) = 0
        or exists (
          select 1 from unnest(coalesce(t.language, array[]::text[])) as tl
          where lower(trim(tl)) = any(v_languages)
        )
      )
      and (v_source = '' or lower(trim(coalesce(t.source, ''))) = v_source)
      and (
        v_release_year = ''
        or (
          coalesce(t.content_type, 'music') <> 'sfx'
          and t.release_year is not null
          and (
            (v_release_year = 'current' and t.release_year = v_year)
            or (v_release_year = 'prev_2y' and t.release_year between v_year - 2 and v_year - 1)
            or (v_release_year = 'prev_3_to_5y' and t.release_year between v_year - 5 and v_year - 3)
            or (v_release_year = 'from_2010' and t.release_year between 2010 and v_year - 6)
            or (v_release_year = 'pre_2010' and t.release_year < 2010)
          )
        )
      )
      and (
        v_genre = ''
        or exists (
          select 1 from unnest(string_to_array(lower(coalesce(t.genre, '')), ',')) as gp
          where trim(gp) = v_genre
             or (v_genre = 'acoustic / unplugged' and trim(gp) in ('acoustic', 'indie / acoustic'))
             or (v_genre = 'electronic / house' and trim(gp) = 'electronic / edm')
             or (v_genre = 'ambient / minimal' and trim(gp) in ('ambient', 'orchestral / ambient'))
             or (v_genre = 'folk / traditional' and trim(gp) = 'traditional / folk')
             or (v_genre = 'jazz / vintage' and trim(gp) = 'jazz')
             or (v_genre = 'rock / alternative' and trim(gp) = 'rock')
             or (v_genre = 'indie' and trim(gp) = 'indie rock')
             or (v_genre = 'pop' and trim(gp) = 'pop / soul')
        )
      )
      and (v_pace = '' or lower(trim(coalesce(t.pace, ''))) = v_pace)
      and (
        v_vocal_type = ''
        or lower(trim(coalesce(t.vocal_type, ''))) = v_vocal_type
        or (v_vocal_type in ('with lyrics', 'lyrics', 'vocals', 'vocal') and lower(trim(coalesce(t.vocal_type, ''))) in ('with lyrics', 'lyrics', 'vocals', 'vocal'))
        or (v_vocal_type in ('instrumental', 'pure instrumental') and lower(trim(coalesce(t.vocal_type, ''))) in ('instrumental', 'pure instrumental'))
      )
      and (
        v_length_bucket = ''
        or (
          case
            when public._parse_duration_seconds(t.duration) is not null and public._parse_duration_seconds(t.duration) > 0 then
              case
                when public._parse_duration_seconds(t.duration) < 180 then 'under 3:00'
                when public._parse_duration_seconds(t.duration) <= 225 then '3:00 - 3:45'
                when public._parse_duration_seconds(t.duration) <= 255 then '3:45 - 4:15'
                else '4:15+'
              end
            else lower(trim(regexp_replace(replace(replace(coalesce(t.length_bucket, ''), '–', '-'), '—', '-'), '\s*-\s*', ' - ', 'g')))
          end = v_length_bucket
        )
      )
      and (v_sfx_category = '' or lower(trim(coalesce(t.sfx_category, ''))) = v_sfx_category)
      and (
        not v_liked_only
        or exists (
          select 1 from public.liked_tracks lt
          where lt.user_id = v_uid and lt.track_id = t.id
        )
      )
      and (
        cardinality(v_custom_keys) = 0
        or not exists (
          select 1 from unnest(v_custom_keys) as ck
          where not exists (
            select 1
            from unnest(
              string_to_array(
                lower(
                  case
                    when jsonb_typeof(t.custom_filters->ck) = 'array' then (
                      select coalesce(string_agg(elem, ','), '')
                      from jsonb_array_elements_text(t.custom_filters->ck) as elem
                    )
                    else coalesce(t.custom_filters->>ck, '')
                  end
                ),
                ','
              )
            ) as cv
            where trim(cv) = lower(trim(coalesce(v_filters->>ck, '')))
          )
        )
      )
      -- Search query matching (Free = title/artist only; SFX free = title only; Paid/Curator = full metadata + exact hidden_tags)
      and (
        cardinality(v_tokens) = 0
        or (
          v_tier = 'free'
          and not exists (
            select 1 from unnest(v_tokens) as tok
            where (
              case
                when coalesce(t.content_type, 'music') = 'sfx' then lower(coalesce(t.title, ''))
                else lower(coalesce(t.title, '') || ' ' || coalesce(t.artist, ''))
              end
            ) not like '%' || tok || '%'
          )
        )
        or (
          v_tier in ('paid', 'curator')
          and (
            -- Exact phrase match against normalized comma-separated hidden_tags
            exists (
              select 1
              from unnest(coalesce(t.hidden_tags, array[]::text[])) as raw_ht,
                   unnest(string_to_array(lower(raw_ht), ',')) as ht
              where trim(regexp_replace(ht, '\s+', ' ', 'g')) = v_norm_query
            )
            -- Or all tokens present in non-tag searchable metadata
            or not exists (
              select 1 from unnest(v_tokens) as tok
              where lower(
                concat_ws(' ',
                  t.title, t.artist, t.source, t.genre, t.culture, t.pace, t.vocal_type,
                  t.era, t.release_year::text, t.sfx_category,
                  array_to_string(coalesce(t.language, array[]::text[]), ' '),
                  array_to_string(coalesce(t.events, array[]::text[]), ' '),
                  array_to_string(coalesce(t.feels, array[]::text[]), ' '),
                  coalesce(t.custom_filters::text, '')
                )
              ) not like '%' || tok || '%'
            )
          )
        )
      )
  ),
  counted as (
    select count(*)::integer as total_rows from filtered
  ),
  paged as (
    select f.t
    from filtered f
    order by
      case when v_sort = 'recent' and cardinality(v_tokens) = 0 then (f.t).created_at end desc nulls last,
      case when v_sort = 'recent' and cardinality(v_tokens) = 0 then (f.t).id end desc,
      case when cardinality(v_tokens) > 0 then f.rel_tier end desc,
      f.lang_score desc,
      md5(v_seed || ':' || (f.t).id::text) asc
    limit v_limit
    offset v_offset
  )
  select
    (select total_rows from counted),
    coalesce((select jsonb_agg(public._project_catalog_track(p.t)) from paged p), '[]'::jsonb)
  into v_total, v_tracks;

  return jsonb_build_object(
    'ok', true,
    'tier', v_tier,
    'tracks', v_tracks,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'hasMore', (v_offset + jsonb_array_length(v_tracks)) < v_total and (v_offset + v_limit) <= 500
  );
end;
$$;

revoke all on function public.search_catalog_tracks(text, text, text, jsonb, boolean, integer, integer, text, text) from public, anon;
grant execute on function public.search_catalog_tracks(text, text, text, jsonb, boolean, integer, integer, text, text) to authenticated;

-- 5. Targeted ID lookup RPC for playlists, likes, and usage history (max 50 IDs, rate-limited)
create or replace function public.get_tracks_by_ids(p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tier text;
  v_rl jsonb;
  v_tracks jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if p_ids is null or cardinality(p_ids) = 0 then
    return jsonb_build_object('ok', true, 'tracks', '[]'::jsonb);
  end if;

  if cardinality(p_ids) > 50 then
    return jsonb_build_object('ok', false, 'error', 'Maximum 50 track IDs per request.');
  end if;

  v_tier := public._effective_catalog_tier(v_uid);
  if v_tier <> 'curator' then
    v_rl := public.api_rate_limit_hit('catalog_by_ids_1m:' || v_uid::text, 60, 60);
    if coalesce((v_rl->>'allowed')::boolean, false) is not true then
      return jsonb_build_object(
        'ok', false,
        'rate_limited', true,
        'retry_after_seconds', coalesce((v_rl->>'retry_after_seconds')::integer, 60),
        'error', 'Too many track requests. Please wait a moment and try again.'
      );
    end if;
  end if;

  select coalesce(jsonb_agg(public._project_catalog_track(t) order by t.created_at desc), '[]'::jsonb)
  into v_tracks
  from public.tracks t
  where t.id = any(p_ids);

  return jsonb_build_object('ok', true, 'tracks', v_tracks);
end;
$$;

revoke all on function public.get_tracks_by_ids(uuid[]) from public, anon;
grant execute on function public.get_tracks_by_ids(uuid[]) to authenticated;

-- 6. Tier-enforced handcrafted playlists RPC (Free gets locked metadata only, zero track_ids)
create or replace function public.get_prebuilt_playlists_for_user()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tier text;
  v_rows jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  v_tier := public._effective_catalog_tier(v_uid);

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'title', p.title,
      'tag', p.tag,
      'thumbnail', p.thumbnail,
      'catalog_style', coalesce(p.catalog_style, 'both'),
      'created_at', p.created_at,
      'track_count', coalesce(cardinality(p.track_ids), 0),
      'track_ids', case when v_tier in ('paid', 'curator') then coalesce(p.track_ids, array[]::uuid[]) else array[]::uuid[] end,
      'locked', (v_tier = 'free')
    ) order by p.created_at desc
  ), '[]'::jsonb)
  into v_rows
  from public.prebuilt_playlists p;

  return jsonb_build_object('ok', true, 'tier', v_tier, 'playlists', v_rows);
end;
$$;

revoke all on function public.get_prebuilt_playlists_for_user() from public, anon;
grant execute on function public.get_prebuilt_playlists_for_user() to authenticated;
