-- Store direct audio preview URL (iTunes/Deezer/Spotify) for inline Daily Discovery card playback
alter table public.discovery_queue
  add column if not exists preview_url text not null default '';
