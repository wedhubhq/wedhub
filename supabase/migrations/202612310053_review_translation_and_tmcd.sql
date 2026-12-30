-- =============================================================================
-- Migration 053: Dual-Language Voice Note Translation & MP4/MOV tmcd Metadata
--
-- Strictly additive & idempotent. Review tables ONLY:
--   public.review_comments (transcript_en)
--   public.review_versions (source_start_tc, source_fps)
-- Zero changes to any Phase 01 table or RPC.
-- =============================================================================

alter table public.review_comments
  add column if not exists transcript_en text;

alter table public.review_versions
  add column if not exists source_start_tc text,
  add column if not exists source_fps numeric(6,3);
