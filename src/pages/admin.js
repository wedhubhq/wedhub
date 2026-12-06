import { openPrebuiltPlaylistModal } from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { SFX_CATEGORIES } from '../data/seed.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { optimizeImageForUpload } from '../utils/imageCompress.js';
import {
  fetchBatchFromInput,
  fetchTrackMetadata,
  parseCsvTracks,
  SAMPLE_CSV_TEMPLATE
} from '../utils/metadataFetcher.js';

let editingTrackId = null;
let editingPrebuiltId = null;
let prebuiltDraftThumb = '';
let editingEventId = null;
let eventDraftThumb = '';
let eventFocusTab = 'all'; // all | western | south_asian | both
let importMode = 'single'; // single | batch | csv
let batchContentType = 'music'; // music | sfx
let batchItems = [];
let batchTitle = '';
let singleDraft = null;
let adminTrackQuery = '';
let quickAddBootUrl = '';
let quickAddFetching = false;
let quickAddPublished = null;

export function renderAdminPage() {
  const { tracks, prebuiltPlaylists, taxonomies, curatorTeam, adminTab } = store.state;
  if (!store.isCurator()) {
    return `
      <div class="card-surface" style="text-align:center;padding:38px;">
        <h2 style="margin:0 0 8px;">WedHub Curator Access Only</h2>
        <p style="margin:0;color:var(--ink-soft);">Only WedHub Admin and WedHub Team members can access this section.</p>
      </div>
    `;
  }

  const isAdmin = store.isWedHubAdmin();
  const editTrack = editingTrackId ? tracks.find((t) => t.id === editingTrackId) : null;
  const editPrebuilt =
    isAdmin && editingPrebuiltId ? prebuiltPlaylists.find((p) => p.id === editingPrebuiltId) : null;

  const tabs = [
    { id: 'tracks', label: `Tracks (${tracks.length})` },
    { id: 'prebuilt', label: `Handcrafted (${prebuiltPlaylists.length})` }
  ];
  if (isAdmin) {
    tabs.push({ id: 'taxonomies', label: 'Filters & Tags' });
  }
  tabs.push({ id: 'team', label: `Team (${curatorTeam.length})` });

  const activeTab = tabs.some((t) => t.id === adminTab) ? adminTab : 'tracks';

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;">
        <h2 class="section-title" style="font-size:18px;">Curator Console</h2>
        <div class="segmented-tabs">
          ${tabs
            .map(
              (t) => `<button class="segmented-tab ${activeTab === t.id ? 'is-active' : ''}" data-admin-tab="${t.id}">${t.label}</button>`
            )
            .join('')}
        </div>
      </div>

      ${
        activeTab === 'tracks'
          ? renderTracksTab(editTrack, tracks, taxonomies)
          : activeTab === 'prebuilt'
          ? renderPrebuiltTab(editPrebuilt, prebuiltPlaylists, isAdmin)
          : activeTab === 'taxonomies' && isAdmin
          ? renderTaxonomiesTab(taxonomies)
          : renderTeamTab(curatorTeam, isAdmin)
      }
    </div>
  `;
}

function renderBatchTable(tax) {
  if (batchItems.length === 0) return '';
  const isSfxBatch = batchContentType === 'sfx';
  return `
    <div style="border-top:1px solid var(--line-soft);padding-top:14px;margin-top:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <strong style="font-size:13.5px;">${escapeHtml(batchTitle)} (${batchItems.length} tracks)</strong>
          <div class="segmented-tabs" role="tablist" aria-label="Bulk import content type">
            <button type="button" class="segmented-tab ${!isSfxBatch ? 'is-active' : ''}" data-batch-type="music">Music</button>
            <button type="button" class="segmented-tab ${isSfxBatch ? 'is-active' : ''}" data-batch-type="sfx">SFX</button>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-pill-outline btn-sm" id="fetch-all-batch-btn">Fetch All Metadata</button>
          <button type="button" class="btn-pill-outline btn-sm" id="clear-batch-btn">Clear</button>
          <button type="button" class="btn-pill-dark btn-sm" id="publish-batch-btn">Publish Selected ${isSfxBatch ? 'SFX' : 'Tracks'}</button>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;max-height:420px;overflow-y:auto;">
        ${batchItems
          .map(
            (item, idx) => `
          <div class="batch-row" data-batch-idx="${idx}" style="padding:12px;border-radius:12px;background:rgba(255,255,255,0.72);border:1px solid var(--line-soft);">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap;">
              <input type="checkbox" class="batch-check" data-idx="${idx}" ${item.selected !== false ? 'checked' : ''} />
              <strong style="font-size:12.5px;">${isSfxBatch ? 'SFX' : 'Track'} ${idx + 1}</strong>
              <span class="mini-tag">${escapeHtml(item.source || 'Spotify')}</span>
              ${isSfxBatch ? '<span class="mini-tag mini-tag--sfx">SFX</span>' : item.genre ? `<span class="mini-tag">${escapeHtml(item.genre)}</span>` : ''}
            </div>
            <div class="grid-3" style="gap:8px;">
              <input class="field-input b-title" data-idx="${idx}" value="${escapeHtml(item.title)}" placeholder="Title" />
              <input class="field-input b-artist" data-idx="${idx}" value="${escapeHtml(item.artist)}" placeholder="${isSfxBatch ? 'Creator / Artist (Optional)' : 'Artist'}" />
              <input class="field-input b-duration" data-idx="${idx}" value="${escapeHtml(item.duration)}" placeholder="Length (e.g. 0:12)" />
            </div>
            ${
              isSfxBatch
                ? `
            <div class="grid-2" style="gap:8px;margin-top:8px;">
              <select class="field-select b-source" data-idx="${idx}">
                ${tax.sources.map((s) => `<option value="${escapeHtml(s)}" ${item.source === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
              </select>
              <select class="field-select b-sfx-category" data-idx="${idx}">
                ${SFX_CATEGORIES.map((cat) => `<option value="${escapeHtml(cat)}" ${(item.sfxCategory || SFX_CATEGORIES[0]) === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`).join('')}
              </select>
            </div>
            <input class="field-input b-hidden-tags" data-idx="${idx}" value="${escapeHtml(Array.isArray(item.hiddenTags) ? item.hiddenTags.join(', ') : item.hiddenTags || '')}" placeholder="Tags (comma-separated, e.g. transition, whoosh)" style="margin-top:8px;" />
            `
                : `
            <div class="grid-3" style="gap:8px;margin-top:8px;">
              <select class="field-select b-source" data-idx="${idx}">
                ${tax.sources.map((s) => `<option value="${escapeHtml(s)}" ${item.source === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
              </select>
              <select class="field-select b-event" data-idx="${idx}">
                ${tax.events.map((ev) => `<option value="${escapeHtml(ev.id)}" ${item.event === ev.id ? 'selected' : ''}>${escapeHtml(ev.id)}</option>`).join('')}
              </select>
              <select class="field-select b-feel" data-idx="${idx}">
                ${tax.feels.map((f) => `<option value="${escapeHtml(f)}" ${item.feel === f ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}
              </select>
            </div>
            <div class="grid-2" style="gap:8px;margin-top:8px;">
              <select class="field-select b-style" data-idx="${idx}">
                <option value="both" ${(item.catalogStyle || 'both') === 'both' ? 'selected' : ''}>Both (Western &amp; South Asian)</option>
                <option value="western" ${item.catalogStyle === 'western' ? 'selected' : ''}>Western (US, UK, Europe, Australia, etc.)</option>
                <option value="south_asian" ${item.catalogStyle === 'south_asian' ? 'selected' : ''}>South Asian (Indian, Nepali, etc.)</option>
              </select>
              <input class="field-input b-hidden-tags" data-idx="${idx}" value="${escapeHtml(Array.isArray(item.hiddenTags) ? item.hiddenTags.join(', ') : item.hiddenTags || '')}" placeholder="Hidden keywords (comma-separated)" />
            </div>
            `
            }
            <input class="field-input b-url" data-idx="${idx}" value="${escapeHtml(item.url)}" placeholder="Track link" style="margin-top:8px;" />
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `;
}

function getFilteredAdminTracks(tracks) {
  const q = adminTrackQuery.trim().toLowerCase();
  if (!q) return tracks;
  return tracks.filter((t) => {
    const hidden = Array.isArray(t.hiddenTags) ? t.hiddenTags.join(' ') : '';
    const hay = `${t.title} ${t.artist} ${t.source} ${t.contentType || ''} ${t.sfxCategory || ''} ${t.genre || ''} ${t.catalogStyle || ''} ${(t.events || []).join(' ')} ${(t.feels || []).join(' ')} ${hidden} ${t.url || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderAdminTrackRowsHtml(tracks) {
  if (tracks.length === 0) {
    return `<div style="font-size:13px;color:var(--ink-soft);">No tracks published yet.</div>`;
  }
  const filtered = getFilteredAdminTracks(tracks);
  if (filtered.length === 0) {
    return `<div style="font-size:13px;color:var(--ink-soft);padding:10px 0;">No tracks match "${escapeHtml(adminTrackQuery)}".</div>`;
  }
  const visible = filtered.slice(0, 100);
  return `
    <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto;">
      ${visible
        .map(
          (t) => {
            const isSfxRow = t.contentType === 'sfx';
            const subParts = isSfxRow
              ? [t.artist, t.sfxCategory || 'SFX'].filter(Boolean)
              : [t.artist, (t.events || []).join(', '), t.genre || ''].filter(Boolean);
            return `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 12px;border-radius:12px;background:rgba(255,255,255,0.65);border:1px solid var(--line-soft);">
          <div style="min-width:0;">
            <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span>${escapeHtml(t.title)}</span>
              ${isSfxRow ? '<span class="mini-tag mini-tag--sfx">SFX</span>' : ''}
              <span class="mini-tag">${escapeHtml(t.source)}</span>
              <span class="mini-tag">${escapeHtml(t.duration)}</span>
            </div>
            <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(subParts.join(' · '))}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button type="button" class="btn-pill-outline btn-sm edit-track-btn" data-track-id="${t.id}">${icons.edit} Edit</button>
            <button type="button" class="btn-pill-outline btn-sm remove-track-btn" data-track-id="${t.id}" style="color:var(--danger);">Remove</button>
          </div>
        </div>
      `;
          }
        )
        .join('')}
      ${
        filtered.length > visible.length
          ? `<div style="font-size:12px;color:var(--ink-soft);text-align:center;padding:6px 0;">Showing top ${visible.length} of ${filtered.length} matching tracks — narrow your search to find specific songs faster.</div>`
          : ''
      }
    </div>
  `;
}

function renderSingleTrackFormHtml({ draft = {}, tax, editTrack = null, isSfxSingle = false }) {
  return `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap;">
            <div style="font-size:12px;font-weight:700;color:var(--ink-soft);text-transform:uppercase;letter-spacing:0.05em;">Content Type</div>
            <div class="segmented-tabs" role="tablist" aria-label="Track content type">
              <button type="button" class="segmented-tab ${!isSfxSingle ? 'is-active' : ''}" data-cur-type="music">Music</button>
              <button type="button" class="segmented-tab ${isSfxSingle ? 'is-active' : ''}" data-cur-type="sfx">SFX</button>
            </div>
          </div>

          <div style="display:flex;gap:8px;margin-bottom:14px;padding:10px;border-radius:12px;background:rgba(255,255,255,0.65);border:1px solid var(--line-soft);">
            <input class="field-input" id="fetch-link-input" type="url" placeholder="Paste SoundCloud, YouTube, or Spotify link..." value="${escapeHtml(draft.fetchInputUrl || draft.url || '')}" />
            <button type="button" class="btn-pill-dark btn-sm" id="fetch-link-btn">Fetch Details</button>
          </div>

          <form id="curate-track-form">
            <div class="grid-2" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">${isSfxSingle ? 'SFX Title' : 'Track Name'}</label>
                <input class="field-input" id="cur-title" value="${escapeHtml(draft.title || '')}" placeholder="${isSfxSingle ? 'e.g. Analog Tape Whoosh' : 'Track title'}" required />
              </div>
              <div class="field-group">
                <label class="field-label">${isSfxSingle ? 'Creator / Artist (Optional)' : 'Artist'}</label>
                <input class="field-input" id="cur-artist" value="${escapeHtml(draft.artist || '')}" placeholder="${isSfxSingle ? 'Optional creator or pack name' : 'Artist name'}" ${isSfxSingle ? '' : 'required'} />
              </div>
            </div>

            <div class="${isSfxSingle ? 'grid-2' : 'grid-3'}" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Primary Source</label>
                <select class="field-select" id="cur-source">
                  ${tax.sources.map((s) => `<option value="${escapeHtml(s)}" ${(draft.source || 'Spotify') === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
                </select>
              </div>
              ${
                isSfxSingle
                  ? ''
                  : `<div class="field-group">
                      <label class="field-label">Language</label>
                      <select class="field-select" id="cur-lang">
                        ${tax.languages.map((l) => `<option value="${escapeHtml(l)}" ${draft.language === l ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}
                      </select>
                    </div>`
              }
              <div class="field-group">
                <label class="field-label">Length</label>
                <input class="field-input" id="cur-duration" value="${escapeHtml(draft.duration || '')}" placeholder="${isSfxSingle ? 'e.g. 0:12' : 'e.g. 3:44'}" required />
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">Primary URL</label>
              <input class="field-input" id="cur-url" type="url" value="${escapeHtml(draft.url || '')}" placeholder="https://..." required />
            </div>

            <div class="grid-3" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Spotify Link</label>
                <input class="field-input" id="cur-spotify" type="url" value="${escapeHtml(draft.spotifyUrl || '')}" placeholder="Optional" />
              </div>
              <div class="field-group">
                <label class="field-label">SoundCloud Link</label>
                <input class="field-input" id="cur-soundcloud" type="url" value="${escapeHtml(draft.soundcloudUrl || '')}" placeholder="Optional" />
              </div>
              <div class="field-group">
                <label class="field-label">YouTube Link</label>
                <input class="field-input" id="cur-youtube" type="url" value="${escapeHtml(draft.youtubeUrl || '')}" placeholder="Optional" />
              </div>
            </div>

            ${
              isSfxSingle
                ? `
            <div class="grid-2" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">SFX Category</label>
                <select class="field-select" id="cur-sfx-category" required>
                  ${SFX_CATEGORIES.map((cat) => `<option value="${escapeHtml(cat)}" ${(draft.sfxCategory || SFX_CATEGORIES[0]) === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Tags</label>
                <input class="field-input" id="cur-hidden-tags" value="${escapeHtml(Array.isArray(draft.hiddenTags) ? draft.hiddenTags.join(', ') : draft.hiddenTags || '')}" placeholder="e.g. swoosh, transition, film burn" />
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">Cue Note (Optional)</label>
              <input class="field-input" id="cur-notes" value="${escapeHtml(draft.notes || '')}" placeholder="Timestamp / usage tip" />
            </div>
            `
                : `
            <div class="grid-3" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Event</label>
                <select class="field-select" id="cur-event">
                  ${tax.events.map((ev) => `<option value="${escapeHtml(ev.id)}" ${draft.events?.includes(ev.id) ? 'selected' : ''}>${escapeHtml(ev.id)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Feel</label>
                <select class="field-select" id="cur-feel">
                  ${tax.feels.map((f) => `<option value="${escapeHtml(f)}" ${draft.feels?.includes(f) ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Genre</label>
                <select class="field-select" id="cur-genre">
                  ${tax.genres.map((g) => `<option value="${escapeHtml(g)}" ${draft.genre === g ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="grid-3" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Culture</label>
                <select class="field-select" id="cur-culture">
                  ${tax.cultures.map((c) => `<option value="${escapeHtml(c)}" ${draft.culture === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Pace</label>
                <select class="field-select" id="cur-pace">
                  ${tax.paces.map((p) => `<option value="${escapeHtml(p)}" ${draft.pace === p ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Vocal Type</label>
                <select class="field-select" id="cur-vocal">
                  ${tax.vocalTypes.map((v) => `<option value="${escapeHtml(v)}" ${draft.vocalType === v ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="grid-3" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Year</label>
                <select class="field-select" id="cur-era">
                  ${tax.eras.map((er) => `<option value="${escapeHtml(er)}" ${draft.era === er ? 'selected' : ''}>${escapeHtml(er)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Video Type</label>
                <select class="field-select" id="cur-videotype">
                  ${tax.videoTypes.map((vt) => `<option value="${escapeHtml(vt)}" ${draft.videoTypes?.includes(vt) ? 'selected' : ''}>${escapeHtml(vt)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Cue Note</label>
                <input class="field-input" id="cur-notes" value="${escapeHtml(draft.notes || '')}" placeholder="Timestamp / note" />
              </div>
            </div>

            <div class="grid-2" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Type of Wedding</label>
                <select class="field-select" id="cur-catalog-style">
                  <option value="both" ${(draft.catalogStyle || 'both') === 'both' ? 'selected' : ''}>Both (Western &amp; South Asian)</option>
                  <option value="western" ${draft.catalogStyle === 'western' ? 'selected' : ''}>Western (US, UK, Europe, Australia, etc.)</option>
                  <option value="south_asian" ${draft.catalogStyle === 'south_asian' ? 'selected' : ''}>South Asian (Indian, Nepali, Sri Lankan, etc.)</option>
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Search Keywords / Hidden Tags</label>
                <input class="field-input" id="cur-hidden-tags" value="${escapeHtml(Array.isArray(draft.hiddenTags) ? draft.hiddenTags.join(', ') : draft.hiddenTags || '')}" placeholder="e.g. haldi, entry, acoustic cover, romantic" />
              </div>
            </div>
            `
            }

            <button type="submit" class="btn-pill-dark" style="${editTrack ? '' : 'width:100%;'}">${editTrack ? (isSfxSingle ? 'Save SFX Changes' : 'Save Track Changes') : isSfxSingle ? 'Publish SFX' : 'Publish Track'}</button>
          </form>`;
}

function renderTracksTab(editTrack, tracks, tax) {
  const draft = singleDraft || editTrack || {};
  const isSfxSingle = draft.contentType === 'sfx';
  return `
    <div style="display:flex;flex-direction:column;gap:20px;">
      <div class="card-surface">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
          <h3 style="margin:0;font-size:15px;font-weight:700;">
            ${editTrack ? `Edit Track: ${escapeHtml(editTrack.title)}` : 'Import Tracks'}
          </h3>
          ${
            editTrack
              ? `<button type="button" class="btn-pill-outline btn-sm" id="cancel-edit-track">Cancel Edit</button>`
              : `
            <div class="segmented-tabs">
              <button type="button" class="segmented-tab ${importMode === 'single' ? 'is-active' : ''}" data-imp-mode="single">Single Track</button>
              <button type="button" class="segmented-tab ${importMode === 'batch' ? 'is-active' : ''}" data-imp-mode="batch">Album / Links</button>
              <button type="button" class="segmented-tab ${importMode === 'csv' ? 'is-active' : ''}" data-imp-mode="csv">CSV Upload</button>
            </div>`
          }
        </div>

        ${
          !editTrack && importMode === 'csv'
            ? `
          <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:14px;border-radius:12px;background:rgba(255,255,255,0.65);border:1px solid var(--line-soft);">
            <div>
              <div style="font-weight:700;font-size:13.5px;">Upload Track Links CSV</div>
              <div style="font-size:12px;color:var(--ink-soft);margin-top:2px;">Upload a links-only CSV (one URL per row, with or without headers) or a metadata CSV. Click "Fetch All Metadata" before publishing.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn-pill-outline btn-sm" id="download-sample-csv">Sample CSV</button>
              <label class="btn-pill-dark btn-sm" style="cursor:pointer;">
                Choose CSV File
                <input type="file" id="csv-upload-input" accept=".csv,text/csv" style="display:none;" />
              </label>
            </div>
          </div>
          ${renderBatchTable(tax)}
          `
            : !editTrack && importMode === 'batch'
            ? `
          <div style="margin-bottom:8px;">
            <label class="field-label">Album Link or Multiple Track Links (one per line)</label>
            <div style="display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;">
              <textarea class="field-textarea" id="batch-input" rows="3" placeholder="Paste an album link or paste multiple Spotify/SoundCloud/YouTube song URLs (one per line)..."></textarea>
              <button type="button" class="btn-pill-dark btn-sm" id="fetch-batch-btn">Fetch All Tracks</button>
            </div>
          </div>
          ${renderBatchTable(tax)}
          `
            : renderSingleTrackFormHtml({ draft, tax, editTrack, isSfxSingle })
        }
      </div>

      <div class="card-surface">
        <div class="section-header" style="margin-bottom:12px;flex-wrap:wrap;gap:10px;">
          <h3 style="margin:0;font-size:15px;font-weight:700;" id="admin-tracks-heading">
            Manage &amp; Edit Catalogue Tracks (${getFilteredAdminTracks(tracks).length}${adminTrackQuery.trim() ? ` of ${tracks.length}` : ''})
          </h3>
          ${
            tracks.length > 0
              ? `
            <div class="search-pill-wrap" style="max-width:300px;margin:0;">
              ${icons.search}
              <input
                class="search-pill-input"
                id="admin-track-search"
                type="text"
                placeholder="Search title, artist, source..."
                value="${escapeHtml(adminTrackQuery)}"
              />
              ${adminTrackQuery ? `<button type="button" class="search-clear-btn" id="clear-admin-track-search">✕</button>` : ''}
            </div>`
              : ''
          }
        </div>
        <div id="admin-tracks-list">
          ${renderAdminTrackRowsHtml(tracks)}
        </div>
      </div>
    </div>
  `;
}

function renderPrebuiltTab(editPrebuilt, prebuiltPlaylists, isAdmin) {
  const focusLabel = (style) =>
    style === 'south_asian' ? 'South Asian' : style === 'western' ? 'Western' : 'Both';
  return `
    <div class="card-surface" style="max-width:680px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h3 style="margin:0;font-size:15px;font-weight:700;">
          ${editPrebuilt ? `Edit Handcrafted: ${escapeHtml(editPrebuilt.title)}` : 'Handcrafted Playlists'}
        </h3>
        ${editPrebuilt && isAdmin ? `<button type="button" class="btn-pill-outline btn-sm" id="cancel-edit-prebuilt">New</button>` : ''}
      </div>

      ${
        prebuiltPlaylists.length > 0
          ? `
        <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
          ${prebuiltPlaylists
            .map(
              (pl) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:12px;background:rgba(255,255,255,0.65);border:1px solid ${editingPrebuiltId === pl.id ? '#14161b' : 'var(--line-soft)'};">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <img src="${escapeHtml(pl.thumbnail || '')}" alt="" style="width:36px;height:36px;border-radius:8px;object-fit:cover;flex-shrink:0;" />
                <div style="min-width:0;">
                  <div style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                    ${escapeHtml(pl.title)}
                    <span class="mini-tag" style="margin-left:6px;">${escapeHtml(focusLabel(pl.catalogStyle || 'both'))}</span>
                  </div>
                  <div style="font-size:11px;color:var(--ink-soft);">${pl.trackIds.length} tracks · ${escapeHtml(pl.tag)}</div>
                </div>
              </div>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn-pill-outline btn-sm manage-prebuilt-tracks-btn" data-prebuilt-id="${pl.id}">Tracks</button>
                ${
                  isAdmin
                    ? `<button type="button" class="btn-pill-outline btn-sm edit-prebuilt-btn" data-prebuilt-id="${pl.id}">${icons.edit} Edit</button>
                       <button type="button" class="btn-pill-outline btn-sm delete-prebuilt-btn" data-prebuilt-id="${pl.id}" style="color:var(--danger);" title="Delete playlist">✕</button>`
                    : ''
                }
              </div>
            </div>
          `
            )
            .join('')}
        </div>`
          : `<div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">No handcrafted playlists yet.</div>`
      }

      ${
        isAdmin
          ? `
        <form id="curate-prebuilt-form" style="border-top:1px solid var(--line-soft);padding-top:12px;">
          <input type="hidden" id="pre-edit-id" value="${escapeHtml(editPrebuilt?.id || '')}" />
          <div class="grid-3" style="gap:10px;">
            <div class="field-group">
              <label class="field-label">Playlist Title</label>
              <input class="field-input" id="pre-title" value="${escapeHtml(editPrebuilt?.title || '')}" placeholder="Playlist title" required />
            </div>
            <div class="field-group">
              <label class="field-label">Tag</label>
              <input class="field-input" id="pre-tag" value="${escapeHtml(editPrebuilt?.tag || '')}" placeholder="CEREMONY" required />
            </div>
            <div class="field-group">
              <label class="field-label">Type of Wedding</label>
              <select class="field-select" id="pre-catalog-style">
                <option value="both" ${(editPrebuilt?.catalogStyle || 'both') === 'both' ? 'selected' : ''}>Both</option>
                <option value="western" ${editPrebuilt?.catalogStyle === 'western' ? 'selected' : ''}>Western</option>
                <option value="south_asian" ${editPrebuilt?.catalogStyle === 'south_asian' ? 'selected' : ''}>South Asian</option>
              </select>
            </div>
          </div>

          <div class="field-group">
            <label class="field-label">Thumbnail (Upload Image or URL)</label>
            <div style="display:flex;gap:8px;align-items:center;">
              <input class="field-input" id="pre-thumb-url" value="${escapeHtml(prebuiltDraftThumb || editPrebuilt?.thumbnail || '/assets/thumbnails/ev-teaser.jpg')}" placeholder="/assets/thumbnails/..." />
              <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
                Upload
                <input type="file" id="pre-thumb-upload" accept="image/*" style="display:none;" />
              </label>
            </div>
          </div>

          <button type="submit" class="btn-pill-dark btn-sm">${editPrebuilt ? 'Save Playlist Changes' : 'Publish Handcrafted Playlist'}</button>
        </form>`
          : `<div style="font-size:12.5px;color:var(--ink-soft);">You can click <strong>Tracks</strong> above to view/remove tracks, or add songs to Handcrafted playlists from Explore.</div>`
      }
    </div>
  `;
}

function renderTaxonomiesTab(tax) {
  const groups = [
    { key: 'feels', label: 'Feels / Moods' },
    { key: 'genres', label: 'Genres' },
    { key: 'cultures', label: 'Cultural / Religion' },
    { key: 'languages', label: 'Languages' },
    { key: 'videoTypes', label: 'Video Types' },
    { key: 'paces', label: 'Pace / Tempo' },
    { key: 'eras', label: 'Year' },
    { key: 'vocalTypes', label: 'Vocal / Instrumental' },
    { key: 'sources', label: 'Platforms' }
  ];

  const allEvents = tax.events || [];
  const countByFocus = {
    all: allEvents.length,
    western: allEvents.filter((ev) => (ev.catalogStyle || 'both') === 'western').length,
    south_asian: allEvents.filter((ev) => (ev.catalogStyle || 'both') === 'south_asian').length,
    both: allEvents.filter((ev) => (ev.catalogStyle || 'both') === 'both').length
  };
  const filteredEvents =
    eventFocusTab === 'all'
      ? allEvents
      : allEvents.filter((ev) => (ev.catalogStyle || 'both') === eventFocusTab);
  const editEv = editingEventId ? allEvents.find((ev) => ev.id === editingEventId) : null;
  const focusBadgeText = (style) =>
    style === 'south_asian' ? 'South Asian' : style === 'western' ? 'Western' : 'Both';

  return `
    <div style="display:flex;flex-direction:column;gap:18px;">
      <div class="card-surface">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <div>
            <h3 style="margin:0;font-size:15px;font-weight:700;">Wedding Events Order &amp; Cards (Home &amp; Filters)</h3>
            <div style="font-size:11.5px;color:var(--ink-soft);margin-top:2px;">Drag rows to reorder cards cleanly.</div>
          </div>
          <div class="segmented-tabs">
            <button type="button" class="segmented-tab ${eventFocusTab === 'all' ? 'is-active' : ''}" data-ev-focus-tab="all">All (${countByFocus.all})</button>
            <button type="button" class="segmented-tab ${eventFocusTab === 'western' ? 'is-active' : ''}" data-ev-focus-tab="western">Western (${countByFocus.western})</button>
            <button type="button" class="segmented-tab ${eventFocusTab === 'south_asian' ? 'is-active' : ''}" data-ev-focus-tab="south_asian">South Asian (${countByFocus.south_asian})</button>
            <button type="button" class="segmented-tab ${eventFocusTab === 'both' ? 'is-active' : ''}" data-ev-focus-tab="both">Both (${countByFocus.both})</button>
          </div>
        </div>
        <div id="events-dnd-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
          ${
            filteredEvents.length === 0
              ? `<div style="font-size:12.5px;color:var(--ink-soft);padding:10px;">No events in this wedding focus category yet.</div>`
              : filteredEvents
                  .map((ev, visIdx) => {
                    const evStyle = ev.catalogStyle || 'both';
                    return `
            <div class="dnd-item dnd-event-row" draggable="true" data-dnd-event-id="${escapeHtml(ev.id)}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 11px;border-radius:10px;background:rgba(255,255,255,0.68);border:1px solid ${editingEventId === ev.id ? '#14161b' : 'var(--line-soft)'};">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
                <span class="dnd-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
                <img src="${escapeHtml(ev.thumbnail || '/assets/thumbnails/ev-teaser.jpg')}" alt="" style="width:32px;height:32px;border-radius:6px;object-fit:cover;flex-shrink:0;" />
                <div style="min-width:0;">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span style="font-size:13px;font-weight:700;">${visIdx + 1}. ${escapeHtml(ev.id)}</span>
                    <span class="mini-tag">${escapeHtml(focusBadgeText(evStyle))}</span>
                  </div>
                  ${ev.subtitle ? `<div style="font-size:11px;color:var(--ink-soft);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(ev.subtitle)}</div>` : ''}
                </div>
              </div>
              <div style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
                <button type="button" class="btn-pill-outline btn-sm edit-event-btn" data-event-id="${escapeHtml(ev.id)}">${icons.edit} Edit</button>
                <button type="button" class="btn-pill-outline btn-sm remove-event-btn" data-event-id="${escapeHtml(ev.id)}" style="color:var(--danger);">✕</button>
              </div>
            </div>
          `;
                  })
                  .join('')
          }
        </div>
        <form id="add-event-form" style="border-top:1px solid var(--line-soft);padding-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <span style="font-size:12.5px;font-weight:700;">${editEv ? `Edit Event: ${escapeHtml(editEv.id)}` : 'Add Wedding Event Card'}</span>
            ${editEv ? `<button type="button" class="btn-pill-outline btn-sm" id="cancel-edit-event">Cancel Edit</button>` : ''}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <input class="field-input" id="new-ev-name" value="${escapeHtml(editEv?.id || '')}" placeholder="Event name (e.g. Roka)" style="flex:1;min-width:140px;" required />
            <input class="field-input" id="new-ev-sub" value="${escapeHtml(editEv?.subtitle || '')}" placeholder="Short subtitle" style="flex:1.2;min-width:150px;" />
            <select class="field-select" id="new-ev-focus" style="width:auto;" title="Wedding Focus">
              <option value="both" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'both' ? 'selected' : ''}>Both</option>
              <option value="western" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'western' ? 'selected' : ''}>Western</option>
              <option value="south_asian" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'south_asian' ? 'selected' : ''}>South Asian</option>
            </select>
            <input class="field-input" id="new-ev-thumb" value="${escapeHtml(eventDraftThumb || editEv?.thumbnail || '')}" placeholder="Image URL or upload" style="flex:1.2;min-width:160px;" />
            <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
              Upload Image
              <input type="file" id="new-ev-thumb-upload" accept="image/*" style="display:none;" />
            </label>
            <button type="submit" class="btn-pill-dark btn-sm">${editEv ? 'Save Event' : '+ Add Event'}</button>
          </div>
        </form>
      </div>

      <div class="grid-2">
        ${groups
          .map((g) => {
            const items = tax[g.key] || [];
            return `
              <div class="card-surface">
                <h4 style="margin:0 0 10px;font-size:14px;font-weight:700;">${g.label}</h4>
                <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:12px;">
                  ${items
                    .map(
                      (val, idx) => `
                    <div class="dnd-item dnd-tax-row" draggable="true" data-dnd-tax-key="${g.key}" data-dnd-tax-idx="${idx}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 10px;border-radius:10px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);font-size:12.5px;">
                      <span style="display:flex;align-items:center;gap:7px;min-width:0;">
                        <span class="dnd-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
                        <span>${escapeHtml(val)}</span>
                      </span>
                      <div style="display:flex;gap:4px;">
                        <button type="button" class="btn-pill-outline btn-sm remove-tax-btn" data-tax-key="${g.key}" data-tax-val="${escapeHtml(val)}" style="padding:2px 7px;color:var(--danger);">✕</button>
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                </div>
                <form class="add-tax-form" data-tax-key="${g.key}" style="display:flex;gap:8px;">
                  <input class="field-input" name="val" placeholder="Add new ${g.label.toLowerCase()}..." style="padding:7px 11px;font-size:12.5px;" required />
                  <button type="submit" class="btn-pill-dark btn-sm">Add</button>
                </form>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function renderTeamTab(curatorTeam, isAdmin) {
  return `
    <div class="card-surface" style="max-width:680px;">
      <h3 style="margin:0 0 12px;font-size:15px;font-weight:700;">WedHub Team Members</h3>
      ${
        isAdmin
          ? `
        <form id="invite-curator-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px;">
          <input class="field-input" id="cur-tm-name" placeholder="Name" style="flex:1;min-width:130px;" required />
          <input class="field-input" id="cur-tm-email" type="email" placeholder="email@wedhub.in" style="flex:1.4;min-width:160px;" required />
          <select class="field-select" id="cur-tm-role" style="width:auto;">
            <option value="wedhub_team">WedHub Team</option>
            <option value="wedhub_admin">WedHub Admin</option>
          </select>
          <button type="submit" class="btn-pill-dark btn-sm">Invite</button>
        </form>`
          : ''
      }

      <div style="display:flex;flex-direction:column;gap:8px;">
        ${curatorTeam
          .map(
            (m) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);">
            <div>
              <div style="font-weight:700;font-size:13.5px;">${escapeHtml(m.name)} <span class="mini-tag">${escapeHtml(m.status || 'Active')}</span></div>
              <div style="font-size:12px;color:var(--ink-soft);">${escapeHtml(m.email)}</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="mini-tag">${m.role === 'wedhub_admin' ? 'WedHub Admin' : 'WedHub Team'}</span>
              ${
                m.status === 'Active'
                  ? `<span class="mini-tag" style="color:var(--success);">Joined</span>`
                  : isAdmin
                  ? `<button type="button" class="btn-pill-outline btn-sm copy-cur-invite-btn" data-email="${escapeHtml(m.email)}" data-role="${escapeHtml(m.role)}">${icons.copy} Invite Link</button>`
                  : `<span class="mini-tag">Pending</span>`
              }
              ${
                isAdmin && curatorTeam.length > 1
                  ? `<button type="button" class="btn-pill-outline btn-sm remove-curator-btn" data-id="${m.id}" style="color:var(--danger);">Remove</button>`
                  : ''
              }
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `;
}

function syncBatchRowsFromDom() {
  document.querySelectorAll('.batch-row').forEach((row) => {
    const idx = Number(row.dataset.batchIdx);
    if (!batchItems[idx]) return;
    batchItems[idx] = {
      ...batchItems[idx],
      selected: Boolean(row.querySelector('.batch-check')?.checked),
      title: row.querySelector('.b-title')?.value.trim() || '',
      artist: row.querySelector('.b-artist')?.value.trim() || '',
      duration: row.querySelector('.b-duration')?.value.trim() || batchItems[idx].duration || '',
      source: row.querySelector('.b-source')?.value || batchItems[idx].source || 'Spotify',
      event: row.querySelector('.b-event')?.value || batchItems[idx].event || 'Pre-Wedding',
      feel: row.querySelector('.b-feel')?.value || batchItems[idx].feel || 'Romantic',
      catalogStyle: row.querySelector('.b-style')?.value || batchItems[idx].catalogStyle || 'both',
      sfxCategory: row.querySelector('.b-sfx-category')?.value || batchItems[idx].sfxCategory || SFX_CATEGORIES[0],
      hiddenTags: (row.querySelector('.b-hidden-tags')?.value || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      url: row.querySelector('.b-url')?.value.trim() || ''
    };
  });
}

function snapshotSingleForm() {
  const val = (id) => document.getElementById(id)?.value || '';
  const activeTypeBtn = document.querySelector('[data-cur-type].is-active');
  const contentType = activeTypeBtn?.dataset?.curType === 'sfx' ? 'sfx' : 'music';
  return {
    contentType,
    fetchInputUrl: val('fetch-link-input').trim(),
    title: val('cur-title'),
    artist: val('cur-artist'),
    source: val('cur-source') || 'Spotify',
    language: val('cur-lang'),
    duration: val('cur-duration'),
    url: val('cur-url'),
    spotifyUrl: val('cur-spotify'),
    soundcloudUrl: val('cur-soundcloud'),
    youtubeUrl: val('cur-youtube'),
    sfxCategory: val('cur-sfx-category') || SFX_CATEGORIES[0],
    events: val('cur-event') ? [val('cur-event')] : [],
    feels: val('cur-feel') ? [val('cur-feel')] : [],
    genre: val('cur-genre'),
    culture: val('cur-culture'),
    pace: val('cur-pace'),
    vocalType: val('cur-vocal'),
    era: val('cur-era'),
    videoTypes: val('cur-videotype') ? [val('cur-videotype')] : [],
    notes: val('cur-notes'),
    catalogStyle: val('cur-catalog-style') || 'both',
    hiddenTags: val('cur-hidden-tags')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  };
}

async function fetchAndApplySingleTrackMeta(url, { fallbackTitle = '', quiet = false } = {}) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) {
    if (!quiet) store.toast('Paste a SoundCloud, YouTube, or Spotify link first.');
    return;
  }
  const base = snapshotSingleForm();
  if (!quiet) store.toast('Fetching track details...');
  const meta = await fetchTrackMetadata(cleanUrl);
  if (meta.error) {
    if (!quiet) store.toast(meta.error);
    return;
  }

  singleDraft = {
    ...base,
    fetchInputUrl: cleanUrl,
    source: meta.source || base.source || 'Spotify',
    url: meta.url || cleanUrl,
    title: meta.title || base.title || fallbackTitle || '',
    artist: meta.artist ?? base.artist,
    duration: meta.duration ?? base.duration,
    genre: meta.genre || base.genre,
    era: meta.era || base.era,
    spotifyUrl: meta.source === 'Spotify' ? meta.url || cleanUrl : base.spotifyUrl,
    soundcloudUrl: meta.source === 'SoundCloud' ? meta.url || cleanUrl : base.soundcloudUrl,
    youtubeUrl: meta.source === 'YouTube' ? meta.url || cleanUrl : base.youtubeUrl
  };

  const genreExists =
    meta.genre &&
    store.state.taxonomies.genres.some((g) => g.toLowerCase() === meta.genre.toLowerCase());
  if (meta.genre && !genreExists && store.isWedHubAdmin()) {
    store.addTaxonomyItem('genres', meta.genre);
  }

  if (!quiet) {
    store.toast(
      meta.title
        ? `Fetched "${meta.title}"${meta.duration ? ` (${meta.duration})` : ''}.`
        : `Detected ${meta.source} link — fill any remaining fields.`
    );
  }
  store.notify();
}

function bindSingleTrackFormEvents({ onPublished = null } = {}) {
  document.querySelectorAll('[data-cur-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextType = btn.dataset.curType === 'sfx' ? 'sfx' : 'music';
      const base = snapshotSingleForm();
      singleDraft = {
        ...base,
        contentType: nextType,
        sfxCategory: base.sfxCategory || SFX_CATEGORIES[0]
      };
      store.notify();
    });
  });

  document.getElementById('fetch-link-btn')?.addEventListener('click', async () => {
    const url = document.getElementById('fetch-link-input')?.value.trim();
    await fetchAndApplySingleTrackMeta(url);
  });

  document.getElementById('curate-track-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const isSfxForm =
      document.querySelector('[data-cur-type].is-active')?.dataset?.curType === 'sfx' ||
      Boolean(document.getElementById('cur-sfx-category'));
    const payload = isSfxForm
      ? {
          contentType: 'sfx',
          sfxCategory: document.getElementById('cur-sfx-category')?.value || SFX_CATEGORIES[0],
          title: document.getElementById('cur-title').value,
          artist: document.getElementById('cur-artist').value.trim(),
          source: document.getElementById('cur-source').value,
          language: '',
          duration: document.getElementById('cur-duration').value,
          url: document.getElementById('cur-url').value,
          spotifyUrl: document.getElementById('cur-spotify').value,
          soundcloudUrl: document.getElementById('cur-soundcloud').value,
          youtubeUrl: document.getElementById('cur-youtube').value,
          events: [],
          feels: [],
          genre: '',
          culture: '',
          pace: '',
          vocalType: '',
          era: '2020s',
          videoTypes: [],
          notes: document.getElementById('cur-notes').value,
          catalogStyle: 'both',
          hiddenTags: (document.getElementById('cur-hidden-tags')?.value || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        }
      : {
          contentType: 'music',
          sfxCategory: '',
          title: document.getElementById('cur-title').value,
          artist: document.getElementById('cur-artist').value,
          source: document.getElementById('cur-source').value,
          language: document.getElementById('cur-lang').value,
          duration: document.getElementById('cur-duration').value,
          url: document.getElementById('cur-url').value,
          spotifyUrl: document.getElementById('cur-spotify').value,
          soundcloudUrl: document.getElementById('cur-soundcloud').value,
          youtubeUrl: document.getElementById('cur-youtube').value,
          events: [document.getElementById('cur-event').value],
          feels: [document.getElementById('cur-feel').value],
          genre: document.getElementById('cur-genre').value,
          culture: document.getElementById('cur-culture').value,
          pace: document.getElementById('cur-pace').value,
          vocalType: document.getElementById('cur-vocal').value,
          era: document.getElementById('cur-era').value,
          videoTypes: [document.getElementById('cur-videotype').value],
          notes: document.getElementById('cur-notes').value,
          catalogStyle: document.getElementById('cur-catalog-style')?.value || 'both',
          hiddenTags: (document.getElementById('cur-hidden-tags')?.value || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        };

    if (editingTrackId) {
      const targetId = editingTrackId;
      editingTrackId = null;
      singleDraft = null;
      const res = store.updateTrack(targetId, payload);
      if (res?.error) {
        editingTrackId = targetId;
        store.toast(res.error);
        return;
      }
      return;
    }

    const res = store.curateNewTrack({
      ...payload,
      videoType: payload.videoTypes?.[0] || '',
      trending: true
    });
    if (res?.error) {
      store.toast(res.error);
      return;
    }
    singleDraft = null;
    const fetchInput = document.getElementById('fetch-link-input');
    if (fetchInput) fetchInput.value = '';
    store.toast(`Published "${payload.title}" to catalogue.`);
    if (typeof onPublished === 'function') {
      onPublished(payload);
    } else {
      e.target.reset();
      store.notify();
    }
  });
}

export function renderQuickAddPage({ url = '', title = '' } = {}) {
  const { taxonomies } = store.state;
  const cleanUrl = String(url || '').trim();
  if (!singleDraft && cleanUrl && quickAddBootUrl !== cleanUrl && !quickAddPublished) {
    singleDraft = {
      contentType: 'music',
      fetchInputUrl: cleanUrl,
      url: cleanUrl,
      title: String(title || '').trim()
    };
  }
  const draft = singleDraft || {
    contentType: 'music',
    fetchInputUrl: cleanUrl,
    url: cleanUrl,
    title: String(title || '').trim()
  };
  const isSfxSingle = draft.contentType === 'sfx';

  if (quickAddPublished) {
    return `
      <div class="quick-add-card" style="text-align:center;padding:30px 20px;">
        <div style="width:44px;height:44px;border-radius:50%;background:var(--success-bg);color:var(--success);display:inline-flex;align-items:center;justify-content:center;margin-bottom:12px;">
          ${icons.checkCircle}
        </div>
        <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;">Added to WedHub!</h2>
        <p style="margin:0 0 16px;font-size:13px;color:var(--ink-soft);">
          <strong>${escapeHtml(quickAddPublished.title)}</strong> has been published to the catalog. Closing popup...
        </p>
        <button type="button" class="btn-pill-dark btn-sm" id="quick-add-done-close-btn">Close</button>
      </div>
    `;
  }

  return `
    <div class="quick-add-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap;">
        <div>
          <h2 style="margin:0;font-size:16px;font-weight:700;">Quick Add Track</h2>
          ${quickAddFetching ? '<div style="font-size:11.5px;color:var(--ink-soft);margin-top:2px;">Fetching link metadata...</div>' : ''}
        </div>
        <button type="button" class="btn-pill-outline btn-sm" id="quick-add-cancel-btn">Close</button>
      </div>
      ${renderSingleTrackFormHtml({ draft, tax: taxonomies, editTrack: null, isSfxSingle })}
    </div>
  `;
}

export function bindQuickAddEvents({ url = '', title = '' } = {}) {
  const closePopup = () => {
    try {
      sessionStorage.removeItem('wedhub_pending_quick_add');
    } catch {
      // Ignore
    }
    try {
      window.close();
    } catch {
      // Fallback if browser blocks self-close
    }
  };

  document.getElementById('quick-add-cancel-btn')?.addEventListener('click', closePopup);
  document.getElementById('quick-add-done-close-btn')?.addEventListener('click', closePopup);

  if (quickAddPublished) return;

  bindSingleTrackFormEvents({
    onPublished: (payload) => {
      quickAddPublished = { title: payload.title, contentType: payload.contentType };
      try {
        sessionStorage.removeItem('wedhub_pending_quick_add');
      } catch {
        // Ignore
      }
      store.notify();
      setTimeout(() => {
        try {
          window.close();
        } catch {
          // Ignore
        }
      }, 900);
    }
  });

  const cleanUrl = String(url || '').trim();
  if (cleanUrl && quickAddBootUrl !== cleanUrl && !quickAddFetching) {
    quickAddBootUrl = cleanUrl;
    quickAddFetching = true;
    store.notify();
    fetchAndApplySingleTrackMeta(cleanUrl, { fallbackTitle: title, quiet: true })
      .catch(() => {})
      .finally(() => {
        quickAddFetching = false;
        store.notify();
      });
  }
}

export function bindAdminEvents() {
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => store.setAdminTab(btn.dataset.adminTab));
  });

  document.querySelectorAll('[data-imp-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      importMode = btn.dataset.impMode;
      batchContentType = 'music';
      batchItems = [];
      batchTitle = '';
      singleDraft = null;
      store.notify();
    });
  });

  bindSingleTrackFormEvents();

  document.querySelectorAll('[data-batch-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBatchRowsFromDom();
      batchContentType = btn.dataset.batchType === 'sfx' ? 'sfx' : 'music';
      store.notify();
    });
  });

  document.getElementById('download-sample-csv')?.addEventListener('click', () => {
    const blob = new Blob([SAMPLE_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'wedhub-tracks-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('csv-upload-input')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseCsvTracks(String(reader.result || ''));
      batchTitle = file.name;
      batchItems = parsed;
      store.toast(
        parsed.length > 0
          ? `Loaded ${parsed.length} track(s) from CSV.`
          : 'No valid track rows found in CSV.'
      );
      store.notify();
    };
    reader.readAsText(file);
  });

  document.getElementById('fetch-batch-btn')?.addEventListener('click', async () => {
    const raw = document.getElementById('batch-input')?.value.trim();
    if (!raw) {
      store.toast('Paste an album URL or song links first.');
      return;
    }
    store.toast('Fetching tracks...');
    const res = await fetchBatchFromInput(raw);
    batchTitle = res.collectionTitle;
    batchItems = res.items;
    if (batchItems.length === 0) {
      store.toast(res.error || 'Could not extract tracks from that URL automatically. Try pasting individual links (one per line) or uploading a CSV.');
    } else {
      store.toast(`Loaded ${batchItems.length} track(s) for review.`);
    }
    store.notify();
  });

  document.getElementById('clear-batch-btn')?.addEventListener('click', () => {
    batchItems = [];
    batchTitle = '';
    store.notify();
  });

  document.getElementById('fetch-all-batch-btn')?.addEventListener('click', async () => {
    syncBatchRowsFromDom();
    const fetchable = batchItems.filter((item) => item.url);
    if (fetchable.length === 0) {
      store.toast('Add at least one track URL in the table first.');
      return;
    }
    store.toast(`Fetching metadata for ${fetchable.length} track(s)...`);
    let fetched = 0;
    const newGenres = [];

    for (let i = 0; i < batchItems.length; i++) {
      const item = batchItems[i];
      if (!item.url) continue;
      const meta = await fetchTrackMetadata(item.url);
      if (meta.title || meta.artist || meta.duration || meta.genre) fetched++;
      if (meta.genre) newGenres.push(meta.genre);
      batchItems[i] = {
        ...item,
        title: meta.title || item.title,
        artist: meta.artist || item.artist,
        duration: meta.duration ?? item.duration ?? '',
        source: meta.source || item.source || 'Spotify',
        url: meta.url || item.url,
        genre: meta.genre || item.genre,
        era: meta.era || item.era,
        spotifyUrl: meta.source === 'Spotify' ? meta.url || item.url : item.spotifyUrl,
        soundcloudUrl: meta.source === 'SoundCloud' ? meta.url || item.url : item.soundcloudUrl,
        youtubeUrl: meta.source === 'YouTube' ? meta.url || item.url : item.youtubeUrl
      };
    }

    if (store.isWedHubAdmin()) {
      for (const g of new Set(newGenres)) {
        if (!store.state.taxonomies.genres.some((existing) => existing.toLowerCase() === g.toLowerCase())) {
          store.addTaxonomyItem('genres', g);
        }
      }
    }

    store.toast(`Fetched metadata for ${fetched} of ${fetchable.length} track(s).`);
    store.notify();
  });

  document.getElementById('publish-batch-btn')?.addEventListener('click', () => {
    syncBatchRowsFromDom();
    let added = 0;
    let skippedDupes = 0;
    let lastError = '';
    const remaining = [];

    batchItems.forEach((item) => {
      if (item.selected === false) {
        remaining.push(item);
        return;
      }
      if (!item.title || !item.url) {
        remaining.push(item);
        return;
      }

      const isSfxBatch = batchContentType === 'sfx';
      const res = store.curateNewTrack({
        ...item,
        contentType: isSfxBatch ? 'sfx' : 'music',
        sfxCategory: isSfxBatch ? item.sfxCategory || SFX_CATEGORIES[0] : '',
        title: item.title,
        artist: isSfxBatch ? item.artist || '' : item.artist || 'Unknown Artist',
        duration: item.duration || (isSfxBatch ? '0:12' : '3:30'),
        source: item.source || 'Spotify',
        url: item.url,
        events: isSfxBatch ? [] : [item.event || 'Pre-Wedding'],
        feels: isSfxBatch ? [] : [item.feel || 'Romantic'],
        trending: true
      });
      if (res?.error) {
        skippedDupes++;
        lastError = res.error;
        remaining.push(item);
      } else {
        added++;
      }
    });

    if (added > 0 && skippedDupes === 0) {
      store.toast(`Published ${added} ${batchContentType === 'sfx' ? 'SFX' : 'track(s)'} to catalogue.`);
      batchItems = [];
      batchTitle = '';
      batchContentType = 'music';
      store.notify();
    } else if (added > 0 && skippedDupes > 0) {
      store.toast(`Published ${added} track(s). Skipped ${skippedDupes} duplicate(s).`);
      batchItems = remaining;
      store.notify();
    } else if (skippedDupes > 0) {
      store.toast(lastError || `Skipped ${skippedDupes} duplicate track(s).`);
    } else {
      store.toast('Select at least one track with a title and URL (run Fetch All Metadata first).');
    }
  });

  const bindAdminTrackRowButtons = () => {
    document.querySelectorAll('.edit-track-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingTrackId = btn.dataset.trackId;
        singleDraft = null;
        importMode = 'single';
        store.notify();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    document.querySelectorAll('.remove-track-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (editingTrackId === btn.dataset.trackId) {
          editingTrackId = null;
          singleDraft = null;
        }
        store.removeTrack(btn.dataset.trackId);
      });
    });
  };
  bindAdminTrackRowButtons();

  const refreshAdminTracksList = () => {
    const allTracks = store.state.tracks;
    const filteredCount = getFilteredAdminTracks(allTracks).length;
    const heading = document.getElementById('admin-tracks-heading');
    if (heading) {
      heading.textContent = `Manage & Edit Catalogue Tracks (${filteredCount}${adminTrackQuery.trim() ? ` of ${allTracks.length}` : ''})`;
    }
    const listEl = document.getElementById('admin-tracks-list');
    if (listEl) {
      listEl.innerHTML = renderAdminTrackRowsHtml(allTracks);
      bindAdminTrackRowButtons();
    }
  };

  document.getElementById('admin-track-search')?.addEventListener('input', (e) => {
    adminTrackQuery = e.target.value;
    refreshAdminTracksList();
    const clearBtn = document.getElementById('clear-admin-track-search');
    if (!adminTrackQuery && clearBtn) clearBtn.remove();
    else if (adminTrackQuery && !clearBtn) {
      const wrap = e.target.closest('.search-pill-wrap');
      if (wrap) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'search-clear-btn';
        btn.id = 'clear-admin-track-search';
        btn.textContent = '✕';
        btn.addEventListener('click', () => {
          adminTrackQuery = '';
          const inp = document.getElementById('admin-track-search');
          if (inp) {
            inp.value = '';
            inp.focus();
          }
          btn.remove();
          refreshAdminTracksList();
        });
        wrap.appendChild(btn);
      }
    }
  });

  document.getElementById('clear-admin-track-search')?.addEventListener('click', (e) => {
    adminTrackQuery = '';
    const inp = document.getElementById('admin-track-search');
    if (inp) {
      inp.value = '';
      inp.focus();
    }
    e.currentTarget.remove();
    refreshAdminTracksList();
  });

  document.getElementById('cancel-edit-track')?.addEventListener('click', () => {
    editingTrackId = null;
    singleDraft = null;
    store.notify();
  });

  document.querySelectorAll('.manage-prebuilt-tracks-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openPrebuiltPlaylistModal(btn.dataset.prebuiltId);
    });
  });

  document.querySelectorAll('.edit-prebuilt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingPrebuiltId = btn.dataset.prebuiltId;
      prebuiltDraftThumb = '';
      store.notify();
    });
  });

  document.querySelectorAll('.delete-prebuilt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (editingPrebuiltId === btn.dataset.prebuiltId) editingPrebuiltId = null;
      store.deletePrebuiltPlaylist(btn.dataset.prebuiltId);
    });
  });

  document.getElementById('cancel-edit-prebuilt')?.addEventListener('click', () => {
    editingPrebuiltId = null;
    prebuiltDraftThumb = '';
    store.notify();
  });

  document.getElementById('pre-thumb-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await optimizeImageForUpload(file, {
        maxDim: 1000,
        quality: 0.84,
        maxBytes: 500 * 1024
      });
      prebuiltDraftThumb = compressed;
      const input = document.getElementById('pre-thumb-url');
      if (input) input.value = compressed;
      store.toast('Cover thumbnail compressed & ready — click Save.');
    } catch {
      store.toast('Could not load thumbnail image.');
    }
  });

  document.getElementById('curate-prebuilt-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('pre-edit-id')?.value.trim() || editingPrebuiltId;
    const title = document.getElementById('pre-title').value;
    const tag = document.getElementById('pre-tag').value;
    const catalogStyle = document.getElementById('pre-catalog-style')?.value || 'both';
    const thumbnail = document.getElementById('pre-thumb-url').value.trim();

    if (editId) {
      const updated = store.updatePrebuiltPlaylist(editId, { title, tag, catalogStyle, thumbnail });
      editingPrebuiltId = null;
      prebuiltDraftThumb = '';
      if (updated) return;
    }

    store.curatePrebuiltPlaylist({ title, tag, catalogStyle, thumbnail, trackIds: [] });
    prebuiltDraftThumb = '';
    e.target.reset();
  });

  document.querySelectorAll('[data-ev-focus-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      eventFocusTab = btn.dataset.evFocusTab || 'all';
      store.notify();
    });
  });

  document.querySelectorAll('.edit-event-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingEventId = btn.dataset.eventId || null;
      eventDraftThumb = '';
      store.notify();
    });
  });

  document.getElementById('cancel-edit-event')?.addEventListener('click', () => {
    editingEventId = null;
    eventDraftThumb = '';
    store.notify();
  });

  document.getElementById('new-ev-thumb-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await optimizeImageForUpload(file, {
        maxDim: 1000,
        quality: 0.84,
        maxBytes: 500 * 1024
      });
      eventDraftThumb = compressed;
      const input = document.getElementById('new-ev-thumb');
      if (input) input.value = compressed;
      store.toast('Event thumbnail compressed & ready — click Save.');
    } catch {
      store.toast('Could not load event thumbnail.');
    }
  });

  document.getElementById('add-event-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('new-ev-name').value;
    const subtitle = document.getElementById('new-ev-sub').value;
    const catalogStyle = document.getElementById('new-ev-focus')?.value || 'both';
    const thumbnail = document.getElementById('new-ev-thumb').value.trim();

    if (editingEventId) {
      const res = await store.updateEventCard(editingEventId, {
        id: name,
        subtitle,
        thumbnail,
        catalogStyle
      });
      if (!res?.error) {
        editingEventId = null;
        eventDraftThumb = '';
      }
      return;
    }

    const res = await store.addEventCard({
      id: name,
      subtitle,
      thumbnail,
      catalogStyle
    });
    if (!res?.error) {
      eventDraftThumb = '';
      e.target.reset();
    }
  });

  document.querySelectorAll('.remove-event-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (editingEventId === btn.dataset.eventId) {
        editingEventId = null;
        eventDraftThumb = '';
      }
      store.removeEventCard(btn.dataset.eventId);
    });
  });

  let draggedEventId = '';
  document.querySelectorAll('.dnd-event-row').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      draggedEventId = row.dataset.dndEventId || '';
      row.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggedEventId);
      }
    });
    row.addEventListener('dragover', (e) => {
      if (!draggedEventId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('is-drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('is-drag-over');
      const srcId = draggedEventId || e.dataTransfer?.getData('text/plain') || '';
      const targetId = row.dataset.dndEventId || '';
      draggedEventId = '';
      if (srcId && targetId && srcId !== targetId) {
        store.reorderEventCardById(srcId, targetId);
      }
    });
    row.addEventListener('dragend', () => {
      draggedEventId = '';
      document.querySelectorAll('.dnd-event-row').forEach((r) => r.classList.remove('is-dragging', 'is-drag-over'));
    });
  });

  document.querySelectorAll('.add-tax-form').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = form.querySelector('input[name="val"]')?.value;
      if (val) store.addTaxonomyItem(form.dataset.taxKey, val);
    });
  });

  document.querySelectorAll('.remove-tax-btn').forEach((btn) => {
    btn.addEventListener('click', () => store.removeTaxonomyItem(btn.dataset.taxKey, btn.dataset.taxVal));
  });

  let draggedTax = null;
  document.querySelectorAll('.dnd-tax-row').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      draggedTax = {
        key: row.dataset.dndTaxKey || '',
        idx: Number(row.dataset.dndTaxIdx)
      };
      row.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `${draggedTax.key}:${draggedTax.idx}`);
      }
    });
    row.addEventListener('dragover', (e) => {
      if (!draggedTax || draggedTax.key !== row.dataset.dndTaxKey) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('is-drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('is-drag-over');
      const targetKey = row.dataset.dndTaxKey || '';
      const targetIdx = Number(row.dataset.dndTaxIdx);
      const src = draggedTax;
      draggedTax = null;
      if (src && src.key === targetKey && src.idx !== targetIdx) {
        store.reorderTaxonomyItem(targetKey, src.idx, targetIdx);
      }
    });
    row.addEventListener('dragend', () => {
      draggedTax = null;
      document.querySelectorAll('.dnd-tax-row').forEach((r) => r.classList.remove('is-dragging', 'is-drag-over'));
    });
  });

  document.getElementById('invite-curator-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await store.inviteCuratorMember({
      name: document.getElementById('cur-tm-name').value,
      email: document.getElementById('cur-tm-email').value,
      role: document.getElementById('cur-tm-role').value
    });
    if (res?.error) {
      store.toast(res.error);
      return;
    }
    e.target.reset();
  });

  document.querySelectorAll('.copy-cur-invite-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.copyMemberInviteLink(btn.dataset.email, btn.dataset.role || 'wedhub_team', true);
    });
  });

  document.querySelectorAll('.remove-curator-btn').forEach((btn) => {
    btn.addEventListener('click', () => store.removeCuratorMember(btn.dataset.id));
  });
}
