// Silent 2D minimalist line-art cat sitting/roaming on the top border of the sidebar plan card.
// Zero audio, zero external assets, zero layout shift.

const CAT_WIDTH_PX = 36;
const WALK_SPEED_PX_PER_SEC = 18;
const REDUCED_MOTION_X = 8;

const state = {
  x: 10,
  dir: 1,
  mode: 'walk',
  modeEndsAt: 0,
  isHovered: false,
  hopUntil: 0,
  lastTick: 0,
  rafId: null,
  hopTimer: null,
  mountedTrackEl: null,
  mountedCatEl: null,
  visibilityBound: false,
  reducedMotionBound: false
};

function getReducedMotionMql() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia('(prefers-reduced-motion: reduce)');
}

function prefersReducedMotion() {
  const mql = getReducedMotionMql();
  return Boolean(mql && mql.matches);
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

function getEffectiveMode(now) {
  if (prefersReducedMotion()) return 'sit';
  if (state.isHovered) return 'pet';
  return state.mode;
}

function getMaxX(trackEl) {
  if (!trackEl) return 0;
  return Math.max(0, trackEl.clientWidth - CAT_WIDTH_PX);
}

function syncCatVisuals(catEl, now = nowMs()) {
  if (!catEl) return;
  const reduced = prefersReducedMotion();
  const effectiveMode = getEffectiveMode(now);
  const isHopping = !reduced && now < state.hopUntil;
  const renderX = reduced ? REDUCED_MOTION_X : state.x;

  catEl.classList.toggle('is-walking', effectiveMode === 'walk');
  catEl.classList.toggle('is-sitting', effectiveMode === 'sit');
  catEl.classList.toggle('is-petting', effectiveMode === 'pet');
  catEl.classList.toggle('is-facing-left', !reduced && state.dir < 0);
  catEl.classList.toggle('is-hopping', isHopping);
  catEl.style.transform = `translate3d(${renderX.toFixed(1)}px, 0, 0)`;
}

function spawnBurstHeart(catEl) {
  if (!catEl || !catEl.isConnected || prefersReducedMotion()) return;
  const heart = document.createElement('span');
  heart.className = 'sidebar-cat-burst-heart';
  heart.setAttribute('aria-hidden', 'true');
  heart.innerHTML =
    '<svg viewBox="0 0 10 10" width="9" height="9"><path d="M5 8.8 C4.6 8.4 1.1 5.9 1.1 3.5 C1.1 2.1 2.2 1.2 3.4 1.2 C4.2 1.2 4.7 1.6 5 2.2 C5.3 1.6 5.8 1.2 6.6 1.2 C7.8 1.2 8.9 2.1 8.9 3.5 C8.9 5.9 5.4 8.4 5 8.8 Z"/></svg>';
  const drift = Math.round(randRange(-7, 7));
  heart.style.setProperty('--burst-x', `${drift}px`);
  catEl.appendChild(heart);
  window.setTimeout(() => {
    if (heart.parentNode) heart.parentNode.removeChild(heart);
  }, 900);
}

function stopLoop() {
  if (state.rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(state.rafId);
  }
  state.rafId = null;
  state.lastTick = 0;
}

function tick(now) {
  state.rafId = null;
  const catEl = state.mountedCatEl;
  const trackEl = state.mountedTrackEl;
  if (!catEl || !trackEl || !catEl.isConnected || !trackEl.isConnected) {
    state.lastTick = 0;
    return;
  }
  if (prefersReducedMotion()) {
    syncCatVisuals(catEl, now);
    state.lastTick = 0;
    return;
  }
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    state.lastTick = 0;
    return;
  }

  state.rafId = requestAnimationFrame(tick);

  if (trackEl.offsetParent === null || trackEl.clientWidth < 40) {
    state.lastTick = 0;
    return;
  }

  const maxX = getMaxX(trackEl);
  if (state.x > maxX) state.x = maxX;
  if (state.x < 0) state.x = 0;

  if (!state.lastTick) {
    state.lastTick = now;
    if (!state.modeEndsAt) state.modeEndsAt = now + randRange(2800, 4800);
    return;
  }

  const dt = Math.min(0.05, Math.max(0, (now - state.lastTick) / 1000));
  state.lastTick = now;

  const prevMode = state.mode;
  const prevDir = state.dir;

  if (state.isHovered) {
    state.mode = 'pet';
  } else if (state.mode === 'pet') {
    state.mode = 'sit';
    state.modeEndsAt = now + randRange(1400, 2600);
  } else if (state.mode === 'walk') {
    state.x += state.dir * WALK_SPEED_PX_PER_SEC * dt;
    let hitEdge = false;
    if (state.x <= 0) {
      state.x = 0;
      state.dir = 1;
      hitEdge = true;
    } else if (state.x >= maxX) {
      state.x = maxX;
      state.dir = -1;
      hitEdge = true;
    }
    if (hitEdge) {
      if (Math.random() < 0.6) {
        state.mode = 'sit';
        state.modeEndsAt = now + randRange(3500, 7000);
      } else {
        state.modeEndsAt = now + randRange(2800, 5600);
      }
    } else if (now >= state.modeEndsAt) {
      state.mode = 'sit';
      state.modeEndsAt = now + randRange(3500, 7000);
    }
  } else if (state.mode === 'sit') {
    if (now >= state.modeEndsAt) {
      state.mode = 'walk';
      state.modeEndsAt = now + randRange(2800, 5800);
      if (state.x <= 2) state.dir = 1;
      else if (state.x >= maxX - 2) state.dir = -1;
      else if (Math.random() < 0.4) state.dir = -state.dir;
    }
  }

  if (state.mode !== prevMode || state.dir !== prevDir) {
    syncCatVisuals(catEl, now);
  } else if (state.mode === 'walk') {
    catEl.style.transform = `translate3d(${state.x.toFixed(1)}px, 0, 0)`;
  }
}

function startLoop() {
  if (typeof requestAnimationFrame !== 'function') return;
  if (prefersReducedMotion()) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (state.rafId !== null) return;
  state.lastTick = 0;
  state.rafId = requestAnimationFrame(tick);
}

export function renderSidebarCatHtml() {
  const reduced = prefersReducedMotion();
  const now = nowMs();
  const effectiveMode = getEffectiveMode(now);
  const classes = [
    effectiveMode === 'walk' ? 'is-walking' : effectiveMode === 'pet' ? 'is-petting' : 'is-sitting',
    !reduced && state.dir < 0 ? 'is-facing-left' : '',
    !reduced && now < state.hopUntil ? 'is-hopping' : ''
  ]
    .filter(Boolean)
    .join(' ');
  const renderX = reduced ? REDUCED_MOTION_X : state.x;

  return `
    <div class="sidebar-cat-track" data-sidebar-cat-track="1" aria-hidden="true">
      <button
        type="button"
        class="sidebar-cat ${classes}"
        data-sidebar-cat="1"
        tabindex="-1"
        aria-hidden="true"
        style="transform:translate3d(${renderX.toFixed(1)}px,0,0);"
      >
        <span class="sidebar-cat-hearts" aria-hidden="true">
          <svg class="sidebar-cat-heart sidebar-cat-heart--1" viewBox="0 0 10 10" width="8" height="8"><path d="M5 8.8 C4.6 8.4 1.1 5.9 1.1 3.5 C1.1 2.1 2.2 1.2 3.4 1.2 C4.2 1.2 4.7 1.6 5 2.2 C5.3 1.6 5.8 1.2 6.6 1.2 C7.8 1.2 8.9 2.1 8.9 3.5 C8.9 5.9 5.4 8.4 5 8.8 Z"/></svg>
          <svg class="sidebar-cat-heart sidebar-cat-heart--2" viewBox="0 0 10 10" width="7" height="7"><path d="M5 8.8 C4.6 8.4 1.1 5.9 1.1 3.5 C1.1 2.1 2.2 1.2 3.4 1.2 C4.2 1.2 4.7 1.6 5 2.2 C5.3 1.6 5.8 1.2 6.6 1.2 C7.8 1.2 8.9 2.1 8.9 3.5 C8.9 5.9 5.4 8.4 5 8.8 Z"/></svg>
        </span>
        <span class="sidebar-cat-body">
          <svg class="sidebar-cat-svg" viewBox="0 0 38 30" width="36" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
            <g class="cat-pose-walk">
              <path class="cat-tail-walk" d="M9.5 18.5 C4.5 16.5 3.5 10.5 6.2 7.2 C7.4 5.7 9.2 6.4 8.7 8.1" />
              <line class="cat-leg cat-leg-b1" x1="11.5" y1="21.5" x2="9.5" y2="29" />
              <line class="cat-leg cat-leg-b2" x1="22.5" y1="21.5" x2="20.5" y2="29" />
              <path class="cat-torso" d="M10 19.5 C10 15.2 14.5 14.2 19 14.5 C23 14.8 25.5 16 25.5 19.2 C25.5 22 23 23 17.5 23 C12.5 23 10 21.8 10 19.5 Z" />
              <line class="cat-leg cat-leg-f1" x1="13.5" y1="22" x2="14.5" y2="29" />
              <line class="cat-leg cat-leg-f2" x1="24" y1="21.8" x2="25.5" y2="29" />
              <path class="cat-collar" d="M23.2 16.6 Q25.8 17.8 27.6 16.8" />
              <path class="cat-head" d="M23.5 13.8 C23.5 10.5 25.5 8.8 28.5 8.8 C31.5 8.8 33.4 10.5 33.4 13.4 C33.4 16 31.3 17.5 28.5 17.5 C25.6 17.5 23.5 16.1 23.5 13.8 Z" />
              <path class="cat-ear" d="M24.2 10.2 L24.8 5.2 L27.8 8.9" />
              <path class="cat-ear" d="M29.4 8.9 L32.2 5.2 L32.9 10.2" />
              <g class="cat-eyes-open">
                <circle class="cat-eye-dot" cx="27.8" cy="12.6" r="0.95" />
                <circle class="cat-eye-dot" cx="31.2" cy="12.6" r="0.95" />
              </g>
              <circle class="cat-nose" cx="29.8" cy="14.2" r="0.75" />
              <path class="cat-whisker" d="M33.2 13.5 L35.8 13 M33.2 14.8 L35.6 15.2" />
            </g>
            <g class="cat-pose-sit">
              <path class="cat-tail-sit" d="M12.5 28.5 C6.5 28.5 4.8 22.8 8.2 19.6 C10 18 11.4 19.4 10.2 21.1" />
              <path class="cat-torso" d="M12.5 29 C11.8 23.5 13.8 17.5 17 15.8 L22.8 15.8 C25.2 17.5 26 23.5 25.2 29 Z" />
              <line class="cat-paw-sep" x1="19.8" y1="24.5" x2="19.8" y2="29" />
              <line class="cat-paw-sep" x1="16.4" y1="28.8" x2="24.6" y2="28.8" />
              <path class="cat-collar" d="M16.8 16.2 Q19.8 17.6 22.8 16.2" />
              <path class="cat-head" d="M14.8 11.6 C14.8 8.5 17 7 19.8 7 C22.6 7 24.8 8.5 24.8 11.6 C24.8 14.3 22.7 15.9 19.8 15.9 C16.9 15.9 14.8 14.3 14.8 11.6 Z" />
              <path class="cat-ear" d="M15.4 8.8 L16 3.8 L18.9 7.3" />
              <path class="cat-ear" d="M20.7 7.3 L23.6 3.8 L24.2 8.8" />
              <g class="cat-eyes-open">
                <circle class="cat-eye-dot" cx="18" cy="11.2" r="0.95" />
                <circle class="cat-eye-dot" cx="21.6" cy="11.2" r="0.95" />
              </g>
              <g class="cat-eyes-happy">
                <path d="M16.7 11.6 Q18 9.9 19.3 11.6" />
                <path d="M20.3 11.6 Q21.6 9.9 22.9 11.6" />
              </g>
              <circle class="cat-nose" cx="19.8" cy="12.9" r="0.8" />
              <path class="cat-whisker" d="M14.8 12.2 L12.2 11.8 M14.8 13.4 L12.4 13.9 M24.8 12.2 L27.4 11.8 M24.8 13.4 L27.2 13.9" />
            </g>
          </svg>
        </span>
      </button>
    </div>
  `;
}

export function mountSidebarCat(sidebarEl) {
  if (!sidebarEl || typeof document === 'undefined') return;
  const trackEl = sidebarEl.querySelector('[data-sidebar-cat-track]');
  const catEl = sidebarEl.querySelector('[data-sidebar-cat]');
  if (!trackEl || !catEl) {
    stopLoop();
    return;
  }

  state.mountedTrackEl = trackEl;
  state.mountedCatEl = catEl;
  if (!state.modeEndsAt) state.modeEndsAt = nowMs() + randRange(2800, 4800);

  if (trackEl.clientWidth >= 40) {
    const maxX = getMaxX(trackEl);
    if (state.x > maxX) state.x = maxX;
    if (state.x < 0) state.x = 0;
  }

  syncCatVisuals(catEl);

  catEl.addEventListener('mouseenter', () => {
    state.isHovered = true;
    state.mode = 'pet';
    syncCatVisuals(catEl);
  });

  catEl.addEventListener('mouseleave', () => {
    state.isHovered = false;
    state.mode = 'sit';
    state.modeEndsAt = nowMs() + randRange(1400, 2600);
    syncCatVisuals(catEl);
  });

  catEl.addEventListener('click', (e) => {
    e.stopPropagation();
    const now = nowMs();
    state.hopUntil = now + 440;
    syncCatVisuals(catEl, now);
    spawnBurstHeart(catEl);
    if (state.hopTimer) window.clearTimeout(state.hopTimer);
    state.hopTimer = window.setTimeout(() => {
      state.hopTimer = null;
      if (state.mountedCatEl && state.mountedCatEl.isConnected) {
        syncCatVisuals(state.mountedCatEl);
      }
    }, 450);
  });

  if (!state.visibilityBound) {
    state.visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        stopLoop();
      } else if (state.mountedCatEl && state.mountedCatEl.isConnected) {
        startLoop();
      }
    });
  }

  if (!state.reducedMotionBound) {
    const mql = getReducedMotionMql();
    if (mql && typeof mql.addEventListener === 'function') {
      state.reducedMotionBound = true;
      mql.addEventListener('change', () => {
        if (mql.matches) {
          stopLoop();
        } else {
          startLoop();
        }
        if (state.mountedCatEl && state.mountedCatEl.isConnected) {
          syncCatVisuals(state.mountedCatEl);
        }
      });
    }
  }

  if (prefersReducedMotion()) {
    stopLoop();
  } else {
    startLoop();
  }
}
