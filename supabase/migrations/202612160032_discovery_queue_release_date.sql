-- Add nullable release_date column to public.discovery_queue for 7-day freshness tracking and UI display

alter table public.discovery_queue
  add column if not exists release_date text;
