-- Redesign Client -> Couple -> Couple Portal hierarchy:
-- 1. Strict owner_id + workspace_id multi-tenant scoping & FK validation
-- 2. Cascading deletes on Couple (usage_history.couple_id ON DELETE CASCADE)
-- 3. Lock down manual deletion of usage_history via RLS (only CASCADE from clients/couples removes history)

ALTER TABLE public.couples
  ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid();

ALTER TABLE public.couple_portals
  ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid();

ALTER TABLE public.usage_history
  ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid();

-- Non-destructively backfill owner_id on legacy rows where NULL
UPDATE public.clients c
SET owner_id = w.owner_id
FROM public.workspaces w
WHERE c.workspace_id = w.id
  AND c.owner_id IS NULL
  AND w.owner_id IS NOT NULL;

UPDATE public.couples cp
SET owner_id = COALESCE(c.owner_id, w.owner_id)
FROM public.clients c
LEFT JOIN public.workspaces w ON w.id = c.workspace_id
WHERE cp.client_id = c.id
  AND cp.owner_id IS NULL
  AND COALESCE(c.owner_id, w.owner_id) IS NOT NULL;

UPDATE public.couple_portals p
SET owner_id = COALESCE(c.owner_id, cp.owner_id, w.owner_id)
FROM public.clients c
LEFT JOIN public.couples cp ON cp.client_id = c.id
LEFT JOIN public.workspaces w ON w.id = c.workspace_id
WHERE p.client_id = c.id
  AND p.owner_id IS NULL
  AND COALESCE(c.owner_id, cp.owner_id, w.owner_id) IS NOT NULL;

UPDATE public.usage_history u
SET owner_id = COALESCE(cp.owner_id, c.owner_id, w.owner_id)
FROM public.clients c
LEFT JOIN public.couples cp ON cp.client_id = c.id
LEFT JOIN public.workspaces w ON w.id = c.workspace_id
WHERE u.client_id = c.id
  AND u.owner_id IS NULL
  AND COALESCE(cp.owner_id, c.owner_id, w.owner_id) IS NOT NULL;

-- Helpful UUID scoping & cascade indexes
CREATE INDEX IF NOT EXISTS idx_clients_owner_id ON public.clients (owner_id);
CREATE INDEX IF NOT EXISTS idx_couples_owner_id ON public.couples (owner_id);
CREATE INDEX IF NOT EXISTS idx_couple_portals_owner_id ON public.couple_portals (owner_id);
CREATE INDEX IF NOT EXISTS idx_usage_history_owner_id ON public.usage_history (owner_id);
CREATE INDEX IF NOT EXISTS idx_usage_history_couple_id ON public.usage_history (couple_id);

-- Fix Couple cascade rule: deleting a Couple must wipe all usage_history tied to that couple
ALTER TABLE public.usage_history
  DROP CONSTRAINT IF EXISTS usage_history_couple_id_fkey;

ALTER TABLE public.usage_history
  ADD CONSTRAINT usage_history_couple_id_fkey
  FOREIGN KEY (couple_id) REFERENCES public.couples(id) ON DELETE CASCADE;

-- Tighten multi-tenant RLS on clients, couples, couple_portals, and usage_history:
-- * Every record is strictly isolated to my_workspace_id() with matching parent client/couple UUIDs (no cross-workspace admin leaks).
-- * usage_history allows SELECT / INSERT / UPDATE within workspace, and NO direct DELETE policy (only cascading deletes from clients/couples remove history).

-- CLIENTS
DROP POLICY IF EXISTS clients_ws_read ON public.clients;
DROP POLICY IF EXISTS clients_owner_write ON public.clients;
DROP POLICY IF EXISTS clients_manager_update_delete ON public.clients;
DROP POLICY IF EXISTS clients_manager_delete ON public.clients;

CREATE POLICY clients_ws_read
  ON public.clients FOR SELECT
  USING (workspace_id = public.my_workspace_id());

CREATE POLICY clients_owner_write
  ON public.clients FOR INSERT
  WITH CHECK (
    workspace_id = public.my_workspace_id()
    AND COALESCE(owner_id, auth.uid()) = auth.uid()
  );

CREATE POLICY clients_manager_update_delete
  ON public.clients FOR UPDATE
  USING (
    workspace_id = public.my_workspace_id()
    AND (
      public.is_workspace_owner(workspace_id)
      OR public.my_role() = ANY (ARRAY['studio_admin'::text, 'individual_editor'::text])
      OR public.is_wedhub_admin()
    )
  )
  WITH CHECK (
    workspace_id = public.my_workspace_id()
    AND (
      public.is_workspace_owner(workspace_id)
      OR public.my_role() = ANY (ARRAY['studio_admin'::text, 'individual_editor'::text])
      OR public.is_wedhub_admin()
    )
  );

CREATE POLICY clients_manager_delete
  ON public.clients FOR DELETE
  USING (
    workspace_id = public.my_workspace_id()
    AND (
      public.is_workspace_owner(workspace_id)
      OR public.my_role() = ANY (ARRAY['studio_admin'::text, 'individual_editor'::text])
      OR public.is_wedhub_admin()
    )
  );

-- COUPLES
DROP POLICY IF EXISTS couples_ws_select ON public.couples;
DROP POLICY IF EXISTS couples_ws_insert ON public.couples;
DROP POLICY IF EXISTS couples_owner_admin_update ON public.couples;
DROP POLICY IF EXISTS couples_owner_admin_delete ON public.couples;

CREATE POLICY couples_ws_select
  ON public.couples FOR SELECT
  USING (workspace_id = public.my_workspace_id());

CREATE POLICY couples_ws_insert
  ON public.couples FOR INSERT
  WITH CHECK (
    workspace_id = public.my_workspace_id()
    AND COALESCE(owner_id, auth.uid()) = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = couples.client_id
        AND c.workspace_id = couples.workspace_id
    )
  );

CREATE POLICY couples_owner_admin_update
  ON public.couples FOR UPDATE
  USING (
    workspace_id = public.my_workspace_id()
    AND (
      public.is_workspace_owner(workspace_id)
      OR public.my_role() = ANY (ARRAY['studio_admin'::text, 'individual_editor'::text])
      OR public.is_wedhub_admin()
    )
  )
  WITH CHECK (
    workspace_id = public.my_workspace_id()
    AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = couples.client_id
        AND c.workspace_id = couples.workspace_id
    )
  );

CREATE POLICY couples_owner_admin_delete
  ON public.couples FOR DELETE
  USING (
    workspace_id = public.my_workspace_id()
    AND (
      public.is_workspace_owner(workspace_id)
      OR public.my_role() = ANY (ARRAY['studio_admin'::text, 'individual_editor'::text])
      OR public.is_wedhub_admin()
    )
  );

-- COUPLE PORTALS
DROP POLICY IF EXISTS couple_portals_ws_select ON public.couple_portals;
DROP POLICY IF EXISTS couple_portals_ws_insert ON public.couple_portals;
DROP POLICY IF EXISTS couple_portals_ws_update ON public.couple_portals;
DROP POLICY IF EXISTS couple_portals_owner_admin_delete ON public.couple_portals;

CREATE POLICY couple_portals_ws_select
  ON public.couple_portals FOR SELECT
  USING (
    auth.uid() IS NOT NULL
    AND workspace_id = public.my_workspace_id()
    AND (
      public.is_workspace_owner(workspace_id)
      OR public.my_role() = 'studio_admin'::text
      OR public.is_wedhub_admin()
    )
  );

CREATE POLICY couple_portals_ws_insert
  ON public.couple_portals FOR INSERT
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND workspace_id = public.my_workspace_id()
    AND COALESCE(owner_id, auth.uid()) = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = couple_portals.client_id
        AND c.workspace_id = couple_portals.workspace_id
    )
    AND EXISTS (
      SELECT 1 FROM public.couples cp
      WHERE cp.id = couple_portals.couple_id
        AND cp.client_id = couple_portals.client_id
        AND cp.workspace_id = couple_portals.workspace_id
    )
    AND (
      public.is_wedhub_admin()
      OR EXISTS (
        SELECT 1 FROM public.workspaces w
        WHERE w.id = couple_portals.workspace_id
          AND w.plan = ANY (ARRAY['studio_trial'::text, 'studio_paid'::text])
      )
    )
  );

CREATE POLICY couple_portals_ws_update
  ON public.couple_portals FOR UPDATE
  USING (workspace_id = public.my_workspace_id())
  WITH CHECK (workspace_id = public.my_workspace_id());

CREATE POLICY couple_portals_owner_admin_delete
  ON public.couple_portals FOR DELETE
  USING (
    workspace_id = public.my_workspace_id()
    AND (
      public.is_workspace_owner(workspace_id)
      OR public.my_role() = 'studio_admin'::text
      OR public.is_wedhub_admin()
    )
  );

-- USAGE HISTORY (manual DELETE blocked; only FK ON DELETE CASCADE from clients/couples clears usage_history)
DROP POLICY IF EXISTS usage_history_ws_all ON public.usage_history;
DROP POLICY IF EXISTS usage_history_ws_select ON public.usage_history;
DROP POLICY IF EXISTS usage_history_ws_insert ON public.usage_history;
DROP POLICY IF EXISTS usage_history_ws_update ON public.usage_history;

CREATE POLICY usage_history_ws_select
  ON public.usage_history FOR SELECT
  USING (workspace_id = public.my_workspace_id());

CREATE POLICY usage_history_ws_insert
  ON public.usage_history FOR INSERT
  WITH CHECK (
    workspace_id = public.my_workspace_id()
    AND COALESCE(owner_id, auth.uid()) = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = usage_history.client_id
        AND c.workspace_id = usage_history.workspace_id
    )
    AND (
      usage_history.couple_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.couples cp
        WHERE cp.id = usage_history.couple_id
          AND cp.client_id = usage_history.client_id
          AND cp.workspace_id = usage_history.workspace_id
      )
    )
  );

CREATE POLICY usage_history_ws_update
  ON public.usage_history FOR UPDATE
  USING (workspace_id = public.my_workspace_id())
  WITH CHECK (workspace_id = public.my_workspace_id());
