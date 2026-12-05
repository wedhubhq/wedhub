import { openAccountModal, openUseTrackModal } from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { brandLogo, icons } from '../utils/icons.js';
import { fetchTrackMetadata, getEmbedHtml } from '../utils/metadataFetcher.js';

let couplePendingMeta = null;
let playingInlineId = null; // plays track or custom link inline inside Couple Portal / Couple View

export function resetCoupleInlinePlayer() {
  playingInlineId = null;
}

export function renderCouplePortalManagerPage() {
  const { clients, couplePortals, tracks, coupleSearchQuery } = store.state;
  const limits = store.getLimits();
  const firstClient = clients[0];

  const q = coupleSearchQuery.trim().toLowerCase();
  const filteredPortals = couplePortals.filter((p) => {
    if (!q) return true;
    return (
      p.coupleNames.toLowerCase().includes(q) ||
      p.clientName.toLowerCase().includes(q) ||
      p.pin.includes(q)
    );
  });

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;">
        <h2 class="section-title" style="font-size:18px;">Couple Portal</h2>
        <div class="search-pill-wrap" style="max-width:300px;margin:0;">
          ${icons.search}
          <input
            class="search-pill-input"
            id="couple-portal-search"
            type="text"
            placeholder="Search couples or clients..."
            value="${escapeHtml(coupleSearchQuery)}"
          />
          ${coupleSearchQuery ? `<button class="search-clear-btn" id="clear-cp-search">✕</button>` : ''}
        </div>
      </div>

      ${
        !limits.couplePortal
          ? `
        <div class="alert-banner alert-banner--warn" style="margin-bottom:18px;">
          <div>
            <strong>${icons.lock} Couple Portal Links:</strong> Upgrade to Individual Pro or Studio to generate PIN-protected links for couples.
          </div>
          <button class="btn-pill-dark btn-sm portal-upgrade-btn">Upgrade</button>
        </div>`
          : clients.length === 0
          ? `
        <div class="card-surface" style="margin-bottom:20px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
          <div style="font-size:13.5px;color:var(--ink-soft);">Add a client and couple in <strong>Studio</strong> first to create their Couple Portal link.</div>
          <button class="btn-pill-dark btn-sm" id="cp-goto-studio">Open Studio</button>
        </div>`
          : `
        <div class="card-surface" style="margin-bottom:22px;">
          <h3 style="margin:0 0 12px;font-size:15px;font-weight:700;">Create Couple Portal Link</h3>
          <form id="create-portal-form" class="grid-2" style="gap:12px;">
            <div class="field-group" style="margin:0;">
              <label class="field-label">Client</label>
              <select class="field-select" id="cp-client" required>
                ${clients.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group" style="margin:0;">
              <label class="field-label">Couple</label>
              <select class="field-select" id="cp-couple" required>
                ${(firstClient?.couples || []).length ? firstClient.couples.map((cp) => `<option value="${cp.id}">${escapeHtml(cp.names)}</option>`).join('') : '<option value="">Add a couple in Studio first</option>'}
              </select>
            </div>
            <div class="field-group" style="margin:0;">
              <label class="field-label">4-Digit PIN</label>
              <input class="field-input" id="cp-pin" maxlength="4" pattern="\\d{4}" value="${Math.floor(1000 + Math.random() * 9000)}" required />
            </div>
            <div class="field-group" style="margin:0;">
              <label class="field-label">Note for Couple</label>
              <input class="field-input" id="cp-msg" value="Review our suggestions below, browse the catalogue, or share links you love!" />
            </div>
            <div style="grid-column:1 / -1;display:flex;justify-content:flex-end;">
              <button type="submit" class="btn-pill-dark btn-sm">Generate Portal Link</button>
            </div>
          </form>
        </div>`
      }

      ${
        filteredPortals.length === 0
          ? `
        <div class="card-surface" style="text-align:center;padding:34px;color:var(--ink-soft);">
          ${coupleSearchQuery ? `No couple portals match "${escapeHtml(coupleSearchQuery)}".` : 'No couple portals created yet.'}
        </div>`
          : `
        <div style="display:flex;flex-direction:column;gap:18px;">
          ${filteredPortals
            .map((portal) => {
              const proposed = (portal.proposedTracks || [])
                .map((item) => ({ ...item, track: tracks.find((t) => t.id === item.trackId) }))
                .filter((item) => item.track);
              const approvedIds = new Set(
                proposed.filter((p) => p.status === 'approved').map((p) => p.trackId)
              );
              const rejected = proposed.filter((p) => p.status === 'rejected');
              const pending = proposed.filter((p) => p.status === 'pending');

              // Approved = tracks couple approved from proposals OR added directly from catalogue
              const wishlistTracks = portal.wishlistTrackIds
                .map((id) => tracks.find((t) => t.id === id))
                .filter(Boolean);

              return `
              <div class="card-surface">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                      <span class="mini-tag">PIN: ${escapeHtml(portal.pin)}</span>
                      <span style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(portal.clientName)}</span>
                    </div>
                    <h3 style="margin:0;font-size:18px;font-weight:700;">${escapeHtml(portal.coupleNames)}</h3>
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button class="btn-pill-dark btn-sm open-couple-view-btn" data-slug="${portal.slug}">Preview Couple View →</button>
                    <button class="btn-pill-outline btn-sm copy-portal-link-btn" data-slug="${portal.slug}" data-pin="${portal.pin}">${icons.copy} Copy Link &amp; PIN</button>
                  </div>
                </div>

                <div class="cp-columns-grid">
                  <div style="background:rgba(255,255,255,0.6);border-radius:12px;padding:12px;border:1px solid var(--line-soft);">
                    <div style="font-weight:700;font-size:12.5px;margin-bottom:8px;">Pending Approval (${pending.length}) · Declined (${rejected.length})</div>
                    ${
                      pending.length === 0 && rejected.length === 0
                        ? `<div style="font-size:12px;color:var(--ink-muted);">No pending or declined proposals.</div>`
                        : `<div style="display:flex;flex-direction:column;gap:7px;">
                            ${pending
                              .map(
                                (p) => `
                              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:12px;padding:6px 8px;border-radius:9px;background:rgba(255,255,255,0.8);">
                                <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.track.title)}</span>
                                <div style="display:flex;gap:4px;align-items:center;">
                                  <span class="mini-tag">Pending</span>
                                  <button type="button" class="icon-action-btn editor-rem-proposal" data-portal-id="${portal.id}" data-track-id="${p.trackId}" title="Withdraw proposal" style="width:24px;height:24px;">✕</button>
                                </div>
                              </div>
                            `
                              )
                              .join('')}
                            ${rejected
                              .map(
                                (p) => `
                              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:12px;padding:6px 8px;border-radius:9px;background:rgba(239,68,68,0.08);">
                                <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.track.title)}</span>
                                <span class="mini-tag" style="color:var(--danger);">Declined</span>
                              </div>
                            `
                              )
                              .join('')}
                          </div>`
                    }
                  </div>

                  <div style="background:rgba(255,255,255,0.6);border-radius:12px;padding:12px;border:1px solid var(--line-soft);">
                    <div style="font-weight:700;font-size:12.5px;margin-bottom:8px;">Approved &amp; Catalogue Picks (${wishlistTracks.length})</div>
                    ${
                      wishlistTracks.length === 0
                        ? `<div style="font-size:12px;color:var(--ink-muted);">Nothing approved or wishlisted yet.</div>`
                        : `<div style="display:flex;flex-direction:column;gap:7px;">
                            ${wishlistTracks
                              .map(
                                (t) => `
                              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:12px;padding:6px 8px;border-radius:9px;background:rgba(255,255,255,0.85);">
                                <div style="min-width:0;">
                                  <div style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(t.title)}</div>
                                  <div style="font-size:11px;color:var(--ink-soft);">${approvedIds.has(t.id) ? 'Approved by couple' : 'Added by couple'}</div>
                                </div>
                                <div style="display:flex;gap:4px;flex-shrink:0;">
                                  <button type="button" class="btn-pill-outline btn-sm editor-cp-play" data-track-id="${t.id}" style="padding:4px 8px;">${icons.play}</button>
                                  <button type="button" class="btn-pill-dark btn-sm editor-cp-use" data-track-id="${t.id}" data-client-id="${portal.clientId}" data-couple-id="${portal.coupleId}" style="padding:4px 10px;">Use</button>
                                </div>
                              </div>
                            `
                              )
                              .join('')}
                          </div>`
                    }
                  </div>

                  <div style="background:rgba(255,255,255,0.6);border-radius:12px;padding:12px;border:1px solid var(--line-soft);">
                    <div style="font-weight:700;font-size:12.5px;margin-bottom:8px;">Added by Couple (${portal.customLinks.length})</div>
                    ${
                      portal.customLinks.length === 0
                        ? `<div style="font-size:12px;color:var(--ink-muted);">No links shared by couple yet.</div>`
                        : `<div style="display:flex;flex-direction:column;gap:8px;">
                            ${portal.customLinks
                              .map((cl) => {
                                const m = cl.meta;
                                const metaSummary = m
                                  ? [m.artist, m.duration, m.genre, m.year].filter(Boolean).join(' · ')
                                  : '';
                                const isOpen = playingInlineId === cl.id;
                                return `
                                  <div style="padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.85);font-size:12px;">
                                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                                      <strong style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(cl.title)}</strong>
                                      <span class="mini-tag">${escapeHtml(cl.event)}</span>
                                    </div>
                                    ${metaSummary ? `<div style="font-size:11px;color:var(--ink-soft);margin-top:2px;">${escapeHtml(metaSummary)}</div>` : ''}
                                    ${cl.note ? `<div style="font-size:11px;color:var(--ink-soft);margin-top:2px;">"${escapeHtml(cl.note)}"</div>` : ''}
                                    <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
                                      <button type="button" class="btn-pill-outline btn-sm toggle-inline-embed" data-embed-id="${cl.id}" style="padding:4px 9px;">${isOpen ? 'Hide Player' : 'Play'}</button>
                                      <button type="button" class="btn-pill-dark btn-sm editor-use-custom" data-portal-id="${portal.id}" data-link-id="${cl.id}" style="padding:4px 10px;">Use This Track</button>
                                    </div>
                                    ${
                                      isOpen
                                        ? `<div class="np-embed-box" style="margin-top:8px;">${getEmbedHtml(cl.url, cl.title, { autoplay: false }) || `<a href="${escapeHtml(cl.url)}" target="_blank" rel="noopener noreferrer" style="display:block;padding:10px;color:#fff;">Open Link ↗</a>`}</div>`
                                        : ''
                                    }
                                  </div>
                                `;
                              })
                              .join('')}
                          </div>`
                    }
                  </div>
                </div>
              </div>
            `;
            })
            .join('')}
        </div>`
      }
    </div>
  `;
}

export function bindCouplePortalManagerEvents() {
  document.querySelectorAll('.portal-upgrade-btn').forEach((btn) => {
    btn.addEventListener('click', () => openAccountModal('billing'));
  });

  document.getElementById('cp-goto-studio')?.addEventListener('click', () => {
    store.navigate('studio');
  });

  const cpSearch = document.getElementById('couple-portal-search');
  cpSearch?.addEventListener('input', (e) => {
    const val = e.target.value;
    store.setCoupleSearchQuery(val);
    requestAnimationFrame(() => {
      const next = document.getElementById('couple-portal-search');
      if (next) {
        next.focus();
        next.setSelectionRange(val.length, val.length);
      }
    });
  });

  document.getElementById('clear-cp-search')?.addEventListener('click', () => {
    store.setCoupleSearchQuery('');
  });

  const clientSelect = document.getElementById('cp-client');
  const coupleSelect = document.getElementById('cp-couple');
  clientSelect?.addEventListener('change', (e) => {
    const cli = store.state.clients.find((c) => c.id === e.target.value);
    if (coupleSelect && cli) {
      coupleSelect.innerHTML = cli.couples.length
        ? cli.couples.map((cp) => `<option value="${cp.id}">${escapeHtml(cp.names)}</option>`).join('')
        : '<option value="">Add a couple in Studio first</option>';
    }
  });

  document.getElementById('create-portal-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = store.createCouplePortal({
      clientId: document.getElementById('cp-client').value,
      coupleId: document.getElementById('cp-couple').value,
      pin: document.getElementById('cp-pin').value,
      editorMessage: document.getElementById('cp-msg').value
    });
    if (res.error) store.toast(res.error);
  });

  document.querySelectorAll('.editor-rem-proposal').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.removeProposedTrack(btn.dataset.portalId, btn.dataset.trackId);
    });
  });

  document.querySelectorAll('.editor-cp-play').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.openNowPlaying(btn.dataset.trackId, 'auto');
    });
  });

  document.querySelectorAll('.editor-cp-use').forEach((btn) => {
    btn.addEventListener('click', () => {
      openUseTrackModal(btn.dataset.trackId, {
        clientId: btn.dataset.clientId,
        coupleId: btn.dataset.coupleId
      });
    });
  });

  document.querySelectorAll('.toggle-inline-embed').forEach((btn) => {
    btn.addEventListener('click', () => {
      playingInlineId = playingInlineId === btn.dataset.embedId ? null : btn.dataset.embedId;
      store.notify();
    });
  });

  document.querySelectorAll('.editor-use-custom').forEach((btn) => {
    btn.addEventListener('click', () => {
      const portal = store.state.couplePortals.find((p) => p.id === btn.dataset.portalId);
      const link = portal?.customLinks.find((l) => l.id === btn.dataset.linkId);
      if (portal && link) {
        openUseTrackModal(link, { clientId: portal.clientId, coupleId: portal.coupleId });
      }
    });
  });

  document.querySelectorAll('.open-couple-view-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.navigate('couple-view', { coupleSlug: btn.dataset.slug });
    });
  });

  document.querySelectorAll('.copy-portal-link-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hasPlainPin = btn.dataset.pin && btn.dataset.pin !== '****';
      const link = hasPlainPin
        ? `${window.location.origin}/#couple/${btn.dataset.slug} (PIN: ${btn.dataset.pin})`
        : `${window.location.origin}/#couple/${btn.dataset.slug}`;
      navigator.clipboard?.writeText(link).catch(() => {});
      store.toast(
        hasPlainPin
          ? `Copied portal link & PIN (${btn.dataset.pin}).`
          : 'Copied portal link! Use the 4-digit PIN set when creating it.'
      );
    });
  });
}

// Couple-Facing View (PIN Protected)
export function renderCoupleViewPage() {
  const { activeCoupleSlug, couplePortals, unlockedCoupleSlugs, tracks, isAuthenticated, taxonomies } = store.state;
  const portal = couplePortals.find((p) => p.slug === activeCoupleSlug) || couplePortals[0];
  if (!portal) {
    return `
      <div style="min-height:100vh;padding:32px;max-width:640px;margin:0 auto;">
        <button id="cv-logo-btn" style="background:none;border:none;padding:0;display:flex;align-items:center;">${brandLogo('nav')}</button>
        <div class="card-surface" style="margin-top:24px;text-align:center;padding:34px;">
          <h2 style="margin:0 0 8px;">No Couple Portal Found</h2>
          <p style="margin:0 0 16px;color:var(--ink-soft);">Ask your photographer or filmmaker for your Couple Portal link.</p>
          <button class="btn-pill-dark btn-sm" id="back-from-couple-view">← Back</button>
        </div>
      </div>
    `;
  }

  const isUnlocked = unlockedCoupleSlugs.includes(portal.slug);
  const proposed = (portal.proposedTracks || [])
    .map((item) => ({ ...item, track: tracks.find((t) => t.id === item.trackId) }))
    .filter((item) => item.track);
  const wishlistTracks = portal.wishlistTrackIds.map((id) => tracks.find((t) => t.id === id)).filter(Boolean);

  return `
    <div style="min-height:100vh;padding:24px 28px 90px;max-width:1080px;margin:0 auto;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:22px;flex-wrap:wrap;gap:12px;">
        <button id="cv-logo-btn" style="background:none;border:none;padding:0;display:flex;align-items:center;">${brandLogo('nav')}</button>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          ${
            couplePortals.length > 1
              ? `<select class="filter-select" id="switch-couple-portal" style="width:auto;">
                  ${couplePortals.map((p) => `<option value="${p.slug}" ${p.slug === portal.slug ? 'selected' : ''}>${escapeHtml(p.coupleNames)} (PIN: ${escapeHtml(p.pin)})</option>`).join('')}
                </select>`
              : ''
          }
          <button class="btn-pill-outline btn-sm" id="back-from-couple-view">
            ${isAuthenticated ? '← Back to Studio' : '← Back to WedHub'}
          </button>
        </div>
      </div>

      ${
        !isUnlocked
          ? `
        <div class="pin-gate-card">
          <h1 style="margin:0 0 6px;font-size:26px;font-weight:700;">${escapeHtml(portal.coupleNames)}</h1>
          <p style="margin:0 0 18px;font-size:13px;color:var(--ink-soft);">Music wishlist by ${escapeHtml(portal.clientName)}. Enter your 4-digit PIN.</p>
          <form id="couple-pin-form">
            <input class="field-input" id="couple-pin-input" maxlength="4" placeholder="••••" style="text-align:center;font-size:24px;font-weight:800;letter-spacing:0.35em;max-width:190px;margin:0 auto 14px;" required />
            <div>
              <button type="submit" class="btn-pill-dark">Unlock Portal</button>
            </div>
          </form>
        </div>`
          : `
        <div class="card-surface" style="margin-bottom:22px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <div>
              <h1 style="margin:0 0 4px;font-size:23px;font-weight:700;">${escapeHtml(portal.coupleNames)} · Music Wishlist</h1>
              <p style="margin:0;font-size:13.5px;color:var(--ink-soft);">${escapeHtml(portal.editorMessage)}</p>
            </div>
            <span class="mini-tag">${wishlistTracks.length + portal.customLinks.length} Songs Selected</span>
          </div>
        </div>

        ${
          proposed.length > 0
            ? `
          <div class="card-surface" style="margin-bottom:22px;">
            <h3 style="margin:0 0 12px;font-size:15px;font-weight:700;">Suggested by Your Editor (${proposed.length})</h3>
            <div style="display:flex;flex-direction:column;gap:10px;">
              ${proposed
                .map((item) => {
                  const isOpen = playingInlineId === `prop-${item.trackId}`;
                  return `
                    <div style="padding:10px 12px;border-radius:12px;background:rgba(255,255,255,0.72);border:1px solid var(--line-soft);">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                        <div style="display:flex;align-items:center;gap:10px;">
                          <button type="button" class="play-circle-btn toggle-inline-embed" data-embed-id="prop-${item.trackId}" style="width:32px;height:32px;">${icons.play}</button>
                          <div>
                            <div style="font-weight:700;font-size:13.5px;">${escapeHtml(item.track.title)}</div>
                            <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(item.track.artist)} · ${escapeHtml(item.track.events.join(', '))}</div>
                          </div>
                        </div>
                        <div style="display:flex;gap:6px;align-items:center;">
                          <button type="button" class="${item.status === 'approved' ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'} cv-respond-btn" data-track-id="${item.trackId}" data-status="approved">Approve ✓</button>
                          <button type="button" class="${item.status === 'rejected' ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'} cv-respond-btn" data-track-id="${item.trackId}" data-status="rejected">Decline ✕</button>
                        </div>
                      </div>
                      ${
                        isOpen
                          ? `<div class="np-embed-box" style="margin-top:10px;">${getEmbedHtml(item.track.url, item.track.title, { autoplay: false })}</div>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>`
            : ''
        }

        <div class="grid-2" style="margin-bottom:22px;align-items:start;">
          <div class="card-surface">
            <h3 style="margin:0 0 12px;font-size:15px;font-weight:700;">Your Wishlist (${wishlistTracks.length + portal.customLinks.length})</h3>
            ${
              wishlistTracks.length === 0 && portal.customLinks.length === 0
                ? `<div style="font-size:13px;color:var(--ink-soft);">No tracks wishlisted yet. Approve suggestions above, browse the catalogue, or add your own song links.</div>`
                : `<div style="display:flex;flex-direction:column;gap:8px;">
                    ${wishlistTracks
                      .map((t) => {
                        const isOpen = playingInlineId === `wish-${t.id}`;
                        return `
                          <div style="padding:9px 12px;border-radius:12px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                              <div style="display:flex;align-items:center;gap:10px;">
                                <button type="button" class="play-circle-btn toggle-inline-embed" data-embed-id="wish-${t.id}" style="width:30px;height:30px;">${icons.play}</button>
                                <div>
                                  <div style="font-weight:700;font-size:13px;">${escapeHtml(t.title)}</div>
                                  <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(t.artist)}</div>
                                </div>
                              </div>
                              <button class="btn-pill-outline btn-sm couple-wish-toggle" data-track-id="${t.id}">Remove</button>
                            </div>
                            ${
                              isOpen
                                ? `<div class="np-embed-box" style="margin-top:8px;">${getEmbedHtml(t.url, t.title, { autoplay: false })}</div>`
                                : ''
                            }
                          </div>
                        `;
                      })
                      .join('')}
                    ${portal.customLinks
                      .map((cl) => {
                        const isOpen = playingInlineId === cl.id;
                        return `
                          <div style="padding:9px 12px;border-radius:12px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);font-size:12.5px;">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                              <div style="display:flex;align-items:center;gap:10px;">
                                <button type="button" class="play-circle-btn toggle-inline-embed" data-embed-id="${cl.id}" style="width:30px;height:30px;">${icons.play}</button>
                                <div>
                                  <strong>${escapeHtml(cl.title)}</strong>
                                  <div style="font-size:11px;color:var(--ink-soft);">${escapeHtml(cl.event)}${cl.note ? ` · "${escapeHtml(cl.note)}"` : ''}</div>
                                </div>
                              </div>
                              <span class="mini-tag">Your Link</span>
                            </div>
                            ${
                              isOpen
                                ? `<div class="np-embed-box" style="margin-top:8px;">${getEmbedHtml(cl.url, cl.title, { autoplay: false }) || `<a href="${escapeHtml(cl.url)}" target="_blank" rel="noopener noreferrer" style="display:block;padding:10px;color:#fff;">Open Song Link ↗</a>`}</div>`
                                : ''
                            }
                          </div>
                        `;
                      })
                      .join('')}
                  </div>`
            }
          </div>

          <div class="card-surface">
            <h3 style="margin:0 0 10px;font-size:15px;font-weight:700;">Add Your Own Song Link (YouTube / SoundCloud / Spotify)</h3>
            <form id="couple-custom-link-form">
              <div style="display:flex;gap:8px;margin-bottom:8px;">
                <input class="field-input" id="cl-url" type="url" placeholder="Paste YouTube, SoundCloud, or Spotify link..." required />
                <button type="button" class="btn-pill-outline btn-sm" id="cl-fetch-btn">Auto-Fill</button>
              </div>
              <div class="grid-2" style="gap:8px;">
                <input class="field-input" id="cl-title" placeholder="Song name" required />
                <select class="field-select" id="cl-event">
                  ${taxonomies.events.map((ev) => `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.id)}</option>`).join('')}
                </select>
              </div>
              <div style="display:flex;gap:8px;margin-top:8px;">
                <input class="field-input" id="cl-note" placeholder="Where should we use it? (optional)" />
                <button type="submit" class="btn-pill-dark btn-sm">Add to Wishlist</button>
              </div>
            </form>
          </div>
        </div>

        <div class="card-surface">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
            <h3 style="margin:0;font-size:16px;font-weight:700;">Browse Catalogue</h3>
            <input class="search-pill-input" id="couple-catalogue-search" placeholder="Search tracks, artists, or events..." style="max-width:320px;" />
          </div>
          <div class="track-list" id="couple-catalogue-list">
            ${
              tracks.length === 0
                ? `<div style="font-size:13px;color:var(--ink-soft);">The studio is still adding tracks to the catalogue — paste your favorite song links above in the meantime.</div>`
                : tracks
                    .map((t) => {
                      const inWish = portal.wishlistTrackIds.includes(t.id);
                      const isOpen = playingInlineId === `cat-${t.id}`;
                      return `
                        <div class="couple-cat-row" data-search="${escapeHtml(`${t.title} ${t.artist} ${t.events.join(' ')} ${t.feels.join(' ')}`.toLowerCase())}">
                          <div class="track-row">
                            <div class="track-row-left">
                              <button type="button" class="play-circle-btn toggle-inline-embed" data-embed-id="cat-${t.id}" title="Play">${icons.play}</button>
                              <div>
                                <div class="track-title">${escapeHtml(t.title)}</div>
                                <div class="track-artist">${escapeHtml(t.artist)} · ${escapeHtml(t.events.join(', '))}</div>
                              </div>
                            </div>
                            <div class="track-row-right">
                              <span class="track-duration">${escapeHtml(t.duration)}</span>
                              <button class="${inWish ? 'btn-pill-outline btn-sm' : 'btn-pill-dark btn-sm'} couple-wish-toggle" data-track-id="${t.id}">
                                ${inWish ? 'In Wishlist ✓' : '+ Add to Wishlist'}
                              </button>
                            </div>
                          </div>
                          ${
                            isOpen
                              ? `<div class="np-embed-box" style="margin:8px 0 6px;">${getEmbedHtml(t.url, t.title, { autoplay: false })}</div>`
                              : ''
                          }
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        </div>
      `
      }
    </div>
  `;
}

export function bindCoupleViewEvents() {
  const portal =
    store.state.couplePortals.find((p) => p.slug === store.state.activeCoupleSlug) ||
    store.state.couplePortals[0];

  document.getElementById('cv-logo-btn')?.addEventListener('click', () => {
    store.navigate(store.state.isAuthenticated ? 'home' : 'landing');
  });

  document.getElementById('switch-couple-portal')?.addEventListener('change', (e) => {
    store.navigate('couple-view', { coupleSlug: e.target.value });
  });

  document.getElementById('back-from-couple-view')?.addEventListener('click', () => {
    store.navigate(store.state.isAuthenticated ? 'couple-portal' : 'landing');
  });

  if (!portal) return;

  document.getElementById('couple-pin-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await store.unlockCouplePortal(portal.slug, document.getElementById('couple-pin-input').value);
    if (!res?.ok) {
      store.toast(res?.error || 'Incorrect PIN.');
    }
  });

  document.querySelectorAll('.cv-respond-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.respondToProposedTrack(portal.slug, btn.dataset.trackId, btn.dataset.status);
    });
  });

  document.querySelectorAll('.couple-wish-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.toggleCoupleWishlistTrack(portal.slug, btn.dataset.trackId);
      store.toast('Wishlist synced.');
    });
  });

  document.querySelectorAll('.toggle-inline-embed').forEach((btn) => {
    btn.addEventListener('click', () => {
      playingInlineId = playingInlineId === btn.dataset.embedId ? null : btn.dataset.embedId;
      store.notify();
    });
  });

  const runCoupleAutoFill = async (fromClick = false) => {
    const url = document.getElementById('cl-url')?.value.trim();
    if (!url || !url.startsWith('http')) {
      if (fromClick) store.toast('Paste a valid YouTube, SoundCloud, or Spotify link first.');
      return;
    }
    if (fromClick) store.toast('Fetching song name...');
    const meta = await fetchTrackMetadata(url);
    couplePendingMeta = meta;
    const titleEl = document.getElementById('cl-title');
    if (titleEl && meta.title) {
      if (!titleEl.value.trim() || fromClick) titleEl.value = meta.title;
      store.toast(`Prefilled "${meta.title}"`);
    } else if (fromClick) {
      store.toast('Could not auto-read title from this link — please type the song name.');
    }
  };

  document.getElementById('cl-fetch-btn')?.addEventListener('click', () => runCoupleAutoFill(true));
  document.getElementById('cl-url')?.addEventListener('blur', () => runCoupleAutoFill(false));

  document.getElementById('couple-custom-link-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = document.getElementById('cl-url').value.trim();
    const title = document.getElementById('cl-title').value.trim();
    if (!couplePendingMeta && url.startsWith('http')) {
      couplePendingMeta = await fetchTrackMetadata(url);
    }
    store.addCoupleCustomLink(portal.slug, {
      title: title || couplePendingMeta?.title || 'Custom Song',
      url,
      event: document.getElementById('cl-event').value,
      note: document.getElementById('cl-note').value,
      meta: couplePendingMeta
    });
    couplePendingMeta = null;
  });

  document.getElementById('couple-catalogue-search')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll('.couple-cat-row').forEach((row) => {
      row.style.display = !q || row.dataset.search.includes(q) ? 'block' : 'none';
    });
  });
}
