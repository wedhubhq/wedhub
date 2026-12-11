-- Enable Supabase Realtime replication for live UI updates across Explore, Studio, Curator Console, and Couple Portals
DO $$
DECLARE
  tbl text;
  realtime_tables text[] := ARRAY[
    'tracks',
    'couple_portals',
    'clients',
    'couples',
    'usage_history',
    'filter_sections',
    'app_config',
    'prebuilt_playlists'
  ];
BEGIN
  FOREACH tbl IN ARRAY realtime_tables LOOP
    IF EXISTS (
      SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = tbl
    ) AND NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    END IF;
  END LOOP;
END $$;
