-- Ensure trigger sync_playlist_track_ids_fn restores wedhub.trusted_rpc so playlist item mutations
-- never leave the trusted_rpc GUC enabled for subsequent statements in the same transaction.

create or replace function public.sync_playlist_track_ids_fn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pl_id uuid := coalesce(new.playlist_id, old.playlist_id);
  v_ids uuid[];
  v_prev text := current_setting('wedhub.trusted_rpc', true);
begin
  perform set_config('wedhub.trusted_rpc', 'true', true);
  begin
    select coalesce(array_agg(track_id order by position asc, created_at asc, id asc), array[]::uuid[])
    into v_ids
    from public.playlist_items
    where playlist_id = v_pl_id;

    update public.playlists
    set track_ids = coalesce(v_ids, array[]::uuid[])
    where id = v_pl_id;
  exception when others then
    perform set_config('wedhub.trusted_rpc', coalesce(v_prev, ''), true);
    raise;
  end;
  perform set_config('wedhub.trusted_rpc', coalesce(v_prev, ''), true);
  return null;
end;
$$;
