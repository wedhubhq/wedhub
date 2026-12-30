-- Additive boolean flag for sidebar mascot dance mode on non-curator catalog RPCs.
-- Exposes ONLY is_dance_event (true when events include Sangeet, Baraat, or Afterparty/After-Party)
-- while keeping full events, feels, genre, hidden_tags, notes, and custom_filters stripped.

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
    'catalog_style', coalesce(t.catalog_style, 'both'),
    'is_dance_event', exists (
      select 1
      from unnest(coalesce(t.events, array[]::text[])) as ev
      where regexp_replace(lower(ev), '[^a-z0-9]+', '', 'g') ~ '(sangeet|baraat|afterparty)'
    )
  );
end;
$$;

revoke all on function public._project_catalog_track(public.tracks) from public, anon, authenticated;
