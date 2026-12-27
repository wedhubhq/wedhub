-- Additive migration: allow 'rejected' status and curator/admin DELETE on public.song_requests.

alter table public.song_requests
  drop constraint if exists song_requests_status_check;

alter table public.song_requests
  add constraint song_requests_status_check
  check (status in ('pending', 'approved', 'added', 'rejected', 'declined'));

grant delete on table public.song_requests to authenticated;

drop policy if exists song_requests_curator_delete on public.song_requests;
create policy song_requests_curator_delete
  on public.song_requests
  for delete
  to authenticated
  using (public.is_wedhub_admin() or public.is_wedhub_curator());
