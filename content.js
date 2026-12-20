// Runs on drive.google.com.
//  1. Shows real 3D thumbnails for STL/3MF files in Drive's grid and list views.
//  2. Offers a "View in 3D" button / double-click / Alt+3 to open the full viewer.
// It only reads file IDs and names from the page. Downloading and rendering happen in a
// hidden extension frame (thumb.html), never in Drive's page context.
(() => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const EXT_RE = /\.(stl|3mf)$/i;
  const NAME_RE = /([^\n\/\\]*?\.(?:stl|3mf))(?=$|\s|,)/i;

  function authUser() {
    const m = location.pathname.match(/\/u\/(\d{1,2})\//);
    if (m) return m[1];
    const q = new URLSearchParams(location.search).get('authuser') || '';
    return /^\d{1,2}$/.test(q) ? q : '';
  }

  function openViewer(id, name) {
    const p = new URLSearchParams({ id, name });
    const au = authUser();
    if (au) p.set('authuser', au);
    window.open(api.runtime.getURL('viewer.html') + '?' + p.toString(), '_blank', 'noopener');
  }

  // Pull a 3D-file name out of an element (row/tile in the Drive file list).
  function nameFrom(el) {
    const candidates = [el.getAttribute('aria-label') || ''];
    el.querySelectorAll('[data-tooltip],[aria-label],[title]').forEach((n) => {
      candidates.push(n.getAttribute('data-tooltip') || '', n.getAttribute('aria-label') || '', n.getAttribute('title') || '');
    });
    candidates.push(...(el.innerText || '').split('\n'));
    for (const c of candidates) {
      const m = c.trim().match(NAME_RE);
      if (m) return m[1].trim();
    }
    return null;
  }

  // ===================================================================== thumbnails
  let settings = { thumbs: true };
  const thumbs = new Map();   // id -> {img?, error?, pending?, retryAt?}
  const queue = [];           // {id, name}
  let inFlight = 0;
  const MAX_PARALLEL = 2;

  // Hidden renderer frame (extension page). A random token pairs it with this tab.
  let frameReady = null;
  let frameEl = null;
  let token = newToken();
  function newToken() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }
  // Drop a stuck/crashed renderer frame; the next request creates a fresh one.
  function resetFrame() {
    frameEl?.remove();
    frameEl = null;
    frameReady = null;
    token = newToken();
  }
  function ensureFrame() {
    if (frameReady) return frameReady;
    frameReady = new Promise((resolve) => {
      const f = document.createElement('iframe');
      frameEl = f;
      f.src = api.runtime.getURL('thumb.html') + '#' + token;
      f.setAttribute('aria-hidden', 'true');
      f.tabIndex = -1;
      f.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;opacity:0;pointer-events:none;';
      f.addEventListener('load', () => setTimeout(resolve, 50), { once: true });
      (document.body || document.documentElement).appendChild(f);
    });
    return frameReady;
  }

  const REQUEST_TIMEOUT_MS = 90000;
  async function requestThumbOnce(id, name) {
    await ensureFrame();
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const r = await api.runtime.sendMessage({ type: 'd3v-thumb', token, id, name, authuser: authUser() });
        if (r) return r;
      } catch (e) {
        // Frame's listener not registered yet – wait and retry.
      }
      await new Promise((res) => setTimeout(res, 400 * (attempt + 1)));
    }
    return { error: 'renderer unavailable', transient: true };
  }
  function requestThumb(id, name) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        resetFrame(); // whatever it was doing, start over with a fresh frame
        resolve({ error: 'timeout', transient: true });
      }, REQUEST_TIMEOUT_MS);
    });
    return Promise.race([requestThumbOnce(id, name), timeout]).finally(() => clearTimeout(timer));
  }

  function pump() {
    while (inFlight < MAX_PARALLEL && queue.length) {
      const { id, name } = queue.shift();
      inFlight++;
      requestThumb(id, name).then((r) => {
        if (r.transient) r.retryAt = Date.now() + 60000;
        thumbs.set(id, r);
      }).finally(() => {
        inFlight--;
        pump();
        scan();
      });
    }
  }

  function inViewport(el, margin = 400) {
    const r = el.getBoundingClientRect();
    return r.bottom > -margin && r.top < innerHeight + margin && r.width > 0;
  }

  // ---------------------------------------------------------------------------------
  // Thumbnails are drawn with one tiny stylesheet rule per file, keyed by the file's
  // Drive ID (e.g. [role=gridcell][data-id="…"] > :nth-child(1) > … { background: url(…) }).
  // Nothing is inserted into Drive's own elements, so when Drive redraws a tile
  // (selection, hover, scrolling) the browser re-applies the rule in the same frame:
  // no flashing, and nothing for Drive to wipe out.
  // ---------------------------------------------------------------------------------

  // Any real text in el, ignoring <svg><title> tooltips (Drive's file-type icons have one).
  function hasText(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeValue.trim() && !n.parentElement.closest('svg')) return true;
    }
    return false;
  }

  // Grid view: Drive's preview box under the tile header – the largest clipped box that is
  // shorter than the tile (so it excludes the header) and holds no text or buttons.
  function findPreviewBox(tile, tr) {
    let best = null, bestArea = 0;
    for (const d of tile.querySelectorAll('div')) {
      const r = d.getBoundingClientRect();
      if (r.width < 80 || r.height < 60) continue;
      if (r.height > tr.height - 24) continue;
      if (hasText(d)) continue;
      if (d.querySelector('button, [role="button"], [data-tooltip]')) continue;
      if (getComputedStyle(d).overflow === 'visible') continue;
      const a = r.width * r.height;
      if (a > bestArea) { best = d; bestArea = a; }
    }
    return best;
  }

  // List view: the small file-type icon next to the name.
  function findSmallIcon(tile) {
    for (const el of tile.querySelectorAll('img, svg')) {
      const r = el.getBoundingClientRect();
      if (r.width >= 12 && r.width <= 32 && r.height >= 12 && r.height <= 32) return el;
    }
    return null;
  }

  function childPath(root, el) {
    const parts = [];
    for (let n = el; n && n !== root; n = n.parentElement) {
      parts.unshift(`:nth-child(${[...n.parentElement.children].indexOf(n) + 1})`);
    }
    return parts.length ? ' > ' + parts.join(' > ') : '';
  }

  // Where the picture goes for this tile: {mode, path} (path is relative to the tile).
  const targetCache = new Map(); // id -> {mode, path}
  function targetFor(tile, id) {
    const cached = targetCache.get(id);
    if (cached && tile.querySelector(':scope' + cached.path)) return cached;
    const tr = tile.getBoundingClientRect();
    let t = null;
    if (tr.height >= 120) {
      const box = findPreviewBox(tile, tr);
      if (box) t = { mode: 'grid', path: childPath(tile, box) };
    } else {
      const icon = findSmallIcon(tile);
      if (icon) t = { mode: 'list', path: childPath(tile, icon.parentElement) };
    }
    if (t) targetCache.set(id, t);
    return t;
  }

  const styleHost = document.createElement('div');
  styleHost.id = 'd3v-styles';
  styleHost.hidden = true;
  const rules = new Map(); // id -> {key, el}

  function cssUrl(s) { return '"' + s.replace(/["\\\n]/g, '') + '"'; }

  function ruleText(sel, mode, entry) {
    // opacity (not visibility) hides Drive's own icon: its inner elements force visibility:visible.
    if (entry.img) {
      return `${sel} { background: url(${cssUrl(entry.img)}) center / contain no-repeat !important; }\n` +
        `${sel} > * { opacity: 0 !important; }`;
    }
    if (entry.pending && mode === 'grid') {
      return `${sel} > * { opacity: 0 !important; }\n${sel}::after { content: ""; position: absolute; left: 50%; top: 50%; width: 22px; height: 22px; margin: -11px 0 0 -11px; border: 2px solid rgba(128,128,128,.35); border-top-color: #4f8fe8; border-radius: 50%; animation: d3v-spin .8s linear infinite; z-index: 1; }`;
    }
    return '';
  }

  function setRule(tile, id, entry) {
    const role = tile.getAttribute('role');
    const t = targetFor(tile, id);
    if (!t) return;
    const sel = `[role="${role}"][data-id="${CSS.escape(id)}"]${t.path}`;
    const state = entry.img ? 'img:' + entry.img.length + ':' + entry.img.slice(-24) : entry.pending ? 'pending' : 'none';
    const key = sel + '|' + state;
    const cur = rules.get(id);
    if (cur && cur.key === key) return; // unchanged – never touch it
    const text = ruleText(sel, t.mode, entry);
    if (!styleHost.isConnected) (document.head || document.documentElement).appendChild(styleHost);
    if (!text) { cur?.el.remove(); rules.delete(id); return; }
    const el = cur?.el || document.createElement('style');
    el.textContent = text;
    if (!el.isConnected) styleHost.appendChild(el);
    rules.set(id, { key, el });
    if (entry.dims && t.mode === 'grid') {
      tile.title = `${entry.dims.join(' × ')} mm · ${entry.tris.toLocaleString()} triangles`;
    }
  }

  function tiles() {
    // Outermost element per file: gridcell (grid view) / row (list view); inner divs repeat data-id.
    return document.querySelectorAll('[role="gridcell"][data-id], [role="row"][data-id], [role="option"][data-id], [role="listitem"][data-id]');
  }

  function scan() {
    if (!settings.thumbs) return;
    const now = Date.now();
    for (const tile of tiles()) {
      if (!inViewport(tile)) continue;
      const id = tile.getAttribute('data-id');
      const known = thumbs.get(id);
      if (known && (known.pending || !(known.retryAt && known.retryAt < now))) {
        if (known.error === 'not-3d') continue;
        setRule(tile, id, known);
        continue;
      }
      const name = nameFrom(tile);
      if (!name || !EXT_RE.test(name)) {
        thumbs.set(id, { error: 'not-3d' });
        continue;
      }
      const entry = { pending: true };
      thumbs.set(id, entry);
      queue.push({ id, name });
      setRule(tile, id, entry);
    }
    pump();
  }

  function removeAllThumbs() {
    styleHost.replaceChildren();
    rules.clear();
  }

  // Hover preview for list view
  const pop = document.createElement('img');
  pop.id = 'd3v-hover';
  pop.alt = '';
  pop.hidden = true;
  document.addEventListener('mouseover', (e) => {
    const row = e.target.closest?.('[role="row"][data-id]');
    const id = row?.getAttribute('data-id');
    const entry = id && thumbs.get(id);
    if (!entry?.img || targetCache.get(id)?.mode !== 'list') { pop.hidden = true; return; }
    if (!pop.isConnected) document.body.appendChild(pop);
    if (pop.getAttribute('src') !== entry.img) pop.src = entry.img;
    const r = row.getBoundingClientRect();
    pop.style.left = Math.min(e.clientX + 24, innerWidth - 260) + 'px';
    pop.style.top = Math.max(8, Math.min(r.top - 60, innerHeight - 230)) + 'px';
    pop.hidden = false;
  }, { passive: true });
  document.addEventListener('scroll', () => { pop.hidden = true; }, { passive: true, capture: true });

  let scanTimer = 0;
  const scheduleScan = () => { if (!scanTimer) scanTimer = setTimeout(() => { scanTimer = 0; scan(); }, 150); };
  document.addEventListener('scroll', scheduleScan, { passive: true, capture: true });
  setInterval(scan, 1200);

  api.storage.local.get('settings').then((r) => {
    settings = { ...settings, ...(r.settings || {}) };
    scan();
  }).catch(() => scan());
  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) {
      settings = { thumbs: true, ...(changes.settings.newValue || {}) };
      if (!settings.thumbs) removeAllThumbs();
    }
    // A thumbnail was refreshed (e.g. the viewer re-rendered it) or the cache was cleared.
    let changed = false;
    for (const k of Object.keys(changes)) {
      if (!k.startsWith('thumb:')) continue;
      const id = k.slice(6);
      const v = changes[k].newValue;
      const cur = thumbs.get(id);
      if (v?.error === 'in-progress') continue;                    // renderer bookkeeping, not a result
      if (!v && cur && (cur.pending || cur.retryAt)) continue;     // transient failure: keep retry schedule
      if (v && cur && !cur.pending && cur.img === v.img) continue; // same image: leave the DOM alone
      if (v) thumbs.set(id, v); else thumbs.delete(id);
      changed = true;
    }
    if (changed) scheduleScan();
  });

  // ===================================================================== "View in 3D" button
  function currentTarget() {
    const fm = location.pathname.match(/\/file\/d\/([\w-]{10,})/);
    if (fm) {
      const title = document.title.replace(/\s*-\s*Google Drive\s*$/i, '').trim();
      if (EXT_RE.test(title)) return { id: fm[1], name: title };
    }
    const selected = document.querySelectorAll('[data-id][aria-selected="true"]');
    if (selected.length === 1) {
      const el = selected[0];
      const name = nameFrom(el);
      if (name) return { id: el.getAttribute('data-id'), name };
    }
    return null;
  }

  const btn = document.createElement('button');
  btn.id = 'd3v-open-btn';
  btn.type = 'button';
  btn.hidden = true;
  btn.innerHTML = '<span class="d3v-cube" aria-hidden="true"></span><span class="d3v-label"></span>';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const t = currentTarget();
    if (t) openViewer(t.id, t.name);
  });

  let last = '';
  function refreshButton() {
    if (!btn.isConnected && document.body) document.body.appendChild(btn);
    const t = currentTarget();
    const key = t ? t.id + '|' + t.name : '';
    if (key === last) return;
    last = key;
    btn.hidden = !t;
    if (t) {
      btn.querySelector('.d3v-label').textContent = 'View in 3D: ' + t.name;
      btn.title = 'Open ' + t.name + ' in the local 3D viewer (Alt+3)';
    }
  }
  setInterval(refreshButton, 600);
  refreshButton();

  document.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    // Don't steal Alt/Option+3 while typing (it produces # or £ on some keyboards).
    if (e.target.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"]')) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'Digit3' || e.key === '3')) {
      const t = currentTarget();
      if (t) {
        e.preventDefault();
        e.stopPropagation();
        openViewer(t.id, t.name);
      }
    }
  }, true);

  // Double-click on an STL/3MF opens our viewer directly (hold Shift for Drive's default).
  document.addEventListener('dblclick', (e) => {
    if (!e.isTrusted || e.shiftKey) return;
    const row = e.target.closest && e.target.closest('[data-id]');
    if (!row) return;
    const tile = row.closest('[role="gridcell"][data-id],[role="row"][data-id]') || row;
    const name = nameFrom(tile);
    if (!name) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    openViewer(tile.getAttribute('data-id'), name);
  }, true);
})();
