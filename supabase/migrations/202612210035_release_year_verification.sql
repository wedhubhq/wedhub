-- Add verified Release Year columns & indexes on public.tracks (music tracks only; null/skip for SFX),
-- and migrate the Music `era` filter section to `releaseYear` with exact buckets.

ALTER TABLE public.tracks
  ADD COLUMN IF NOT EXISTS release_year integer,
  ADD COLUMN IF NOT EXISTS release_year_source text,
  ADD COLUMN IF NOT EXISTS year_status text DEFAULT 'missing',
  ADD COLUMN IF NOT EXISTS spotify_year integer,
  ADD COLUMN IF NOT EXISTS spotify_album_type text,
  ADD COLUMN IF NOT EXISTS musicbrainz_year integer,
  ADD COLUMN IF NOT EXISTS itunes_year integer,
  ADD COLUMN IF NOT EXISTS gemini_suggested_year integer,
  ADD COLUMN IF NOT EXISTS gemini_source_url text,
  ADD COLUMN IF NOT EXISTS gemini_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tracks_release_year_range_check' AND conrelid = 'public.tracks'::regclass
  ) THEN
    ALTER TABLE public.tracks
      ADD CONSTRAINT tracks_release_year_range_check
      CHECK (release_year IS NULL OR (release_year BETWEEN 1900 AND 2100));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tracks_release_year_source_check' AND conrelid = 'public.tracks'::regclass
  ) THEN
    ALTER TABLE public.tracks
      ADD CONSTRAINT tracks_release_year_source_check
      CHECK (
        release_year_source IS NULL OR
        release_year_source IN ('spotify', 'musicbrainz', 'itunes', 'gemini', 'youtube', 'manual')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tracks_year_status_check' AND conrelid = 'public.tracks'::regclass
  ) THEN
    ALTER TABLE public.tracks
      ADD CONSTRAINT tracks_year_status_check
      CHECK (
        year_status IS NULL OR
        year_status IN ('verified', 'needs_review', 'missing')
      );
  END IF;
END $$;

-- Keep SFX rows strictly null across release year verification columns.
UPDATE public.tracks
SET
  release_year = NULL,
  release_year_source = NULL,
  year_status = NULL,
  spotify_year = NULL,
  spotify_album_type = NULL,
  musicbrainz_year = NULL,
  itunes_year = NULL,
  gemini_suggested_year = NULL,
  gemini_source_url = NULL,
  gemini_reason = NULL
WHERE content_type = 'sfx';

UPDATE public.tracks
SET year_status = 'missing'
WHERE content_type <> 'sfx' AND year_status IS NULL;

CREATE INDEX IF NOT EXISTS idx_tracks_release_year
  ON public.tracks (release_year)
  WHERE content_type <> 'sfx' AND release_year IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tracks_year_review
  ON public.tracks (year_status)
  WHERE content_type <> 'sfx' AND year_status IN ('needs_review', 'missing');

-- Migrate Music `era` filter section to `releaseYear` idempotently.
DO $$
DECLARE
  has_release_year boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public.filter_sections
    WHERE content_type = 'music' AND key = 'releaseYear'
  ) INTO has_release_year;

  IF has_release_year THEN
    UPDATE public.filter_sections
    SET
      label = 'Release Year',
      options = '["2026","2024–2025","2020–2023","2010–2019","Pre-2010"]'::jsonb,
      is_builtin = true
    WHERE content_type = 'music' AND key = 'releaseYear';

    DELETE FROM public.filter_sections
    WHERE content_type = 'music' AND key = 'era';
  ELSE
    UPDATE public.filter_sections
    SET
      key = 'releaseYear',
      label = 'Release Year',
      options = '["2026","2024–2025","2020–2023","2010–2019","Pre-2010"]'::jsonb,
      is_builtin = true
    WHERE content_type = 'music' AND key = 'era';
  END IF;
END $$;
