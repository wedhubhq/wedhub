-- Migration 006: Allow studio teammates to collaborate on shared playlists inside their own workspace
drop policy if exists "playlists_ws_all" on public.playlists;
create policy "playlists_ws_all" on public.playlists for all
  using (
    (scope = 'personal' and owner_id = auth.uid())
    or (scope = 'shared' and workspace_id = public.my_workspace_id())
  )
  with check (
    (scope = 'personal' and owner_id = auth.uid() and (workspace_id is null or workspace_id = public.my_workspace_id()))
    or (scope = 'shared' and workspace_id = public.my_workspace_id())
  );
