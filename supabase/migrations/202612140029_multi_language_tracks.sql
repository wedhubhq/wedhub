-- Upgrade public.tracks.language from scalar text to text[] safely with zero data loss.
-- Non-empty strings convert cleanly into trimmed arrays; NULL/empty convert to '{}'::text[].

ALTER TABLE public.tracks
  ALTER COLUMN language DROP DEFAULT;

ALTER TABLE public.tracks
  ALTER COLUMN language TYPE text[]
  USING (
    CASE
      WHEN language IS NULL OR btrim(language) = '' THEN '{}'::text[]
      ELSE array_remove(regexp_split_to_array(btrim(language), '\s*[,/;\|]+\s*'), '')
    END
  );

ALTER TABLE public.tracks
  ALTER COLUMN language SET DEFAULT '{}'::text[];
