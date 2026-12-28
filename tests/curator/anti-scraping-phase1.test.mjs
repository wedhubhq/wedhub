import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../..');

const FORBIDDEN_TRACK_COLUMNS = [
  'hidden_tags',
  'notes',
  'created_by',
  'release_year_source',
  'year_status',
  'spotify_year',
  'spotify_album_type',
  'musicbrainz_year',
  'itunes_year',
  'gemini_suggested_year',
  'gemini_source_url',
  'gemini_reason'
];

test('PUBLIC_TRACK_SELECT excludes all curator/internal columns and keeps required player/display fields', async () => {
  const syncSrc = fs.readFileSync(path.join(root, 'src/services/supabaseSync.js'), 'utf8');
  const match = syncSrc.match(/export const PUBLIC_TRACK_SELECT =\s*'([^']+)'/);
  assert.ok(match, 'PUBLIC_TRACK_SELECT must be exported from supabaseSync.js');
  const cols = match[1].split(',').map((c) => c.trim()).filter(Boolean);

  for (const forbidden of FORBIDDEN_TRACK_COLUMNS) {
    assert.ok(!cols.includes(forbidden), `PUBLIC_TRACK_SELECT must not include ${forbidden}`);
  }
  for (const required of ['id', 'title', 'artist', 'duration', 'url', 'spotify_url', 'soundcloud_url', 'youtube_url', 'language', 'pace', 'vocal_type', 'release_year', 'catalog_style', 'content_type']) {
    assert.ok(cols.includes(required), `PUBLIC_TRACK_SELECT must include ${required}`);
  }

  // fetchPublicCoupleHeader must route strictly through the Edge Function (no direct RPC fallback)
  assert.ok(!syncSrc.includes("rpc('get_public_couple_portal_header'"), 'fetchPublicCoupleHeader must not fall back to unthrottled direct RPC');
});

test('store.js never persists or hydrates tracks from localStorage and gates direct tracks/prebuilt reads to curators', () => {
  const storeSrc = fs.readFileSync(path.join(root, 'src/services/store.js'), 'utf8');

  // save() must write tracks: []
  assert.match(storeSrc, /const stateToPersist = \{[\s\S]*?tracks:\s*\[\][\s\S]*?\};/);

  // load() must initialize tracks: []
  assert.match(storeSrc, /songRequests:\s*\[\],\s*tracks:\s*\[\],/);

  // Phase 2: direct .from('tracks').select('*') only happens inside curator-gated paths
  assert.ok(storeSrc.includes('if (flags.tracks && this.isCurator())'), 'Realtime sync tracks fetch must be curator-only');
  assert.ok(storeSrc.includes('this.isCurator()\n              ? supabase.from(\'tracks\').select(\'*\')'), 'Couple refresh tracks fetch must be curator-only');
  assert.ok(storeSrc.includes('async searchCatalogTracks('), 'store.js must expose searchCatalogTracks RPC wrapper');
  assert.ok(storeSrc.includes('async ensureTracksByIds('), 'store.js must expose ensureTracksByIds RPC wrapper');
});
