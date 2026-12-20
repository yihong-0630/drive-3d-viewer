// Runs in a hidden extension frame inside drive.google.com. The content script sends it
// {id, name, authuser}; it downloads the file from Google with your existing sign-in,
// renders it locally and answers with a small image (data: URL). Results are cached in
// extension storage so each file is downloaded only once.
import {
  api, buildModel, makeMaterials, renderThumbnail, disposeObject, fetchFromDrive,
  getSettings, getCachedThumb, putCachedThumb, hasPermission, TooLargeError,
} from './core.js';

const token = location.hash.slice(1);
const ID_RE = /^[\w-]{10,200}$/;
const IN_PROGRESS_GRACE_MS = 2 * 60 * 1000;
let busy = Promise.resolve();

const clamp = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);

async function makeThumb({ id, name, authuser, w, h }) {
  const cached = await getCachedThumb(id);
  if (cached) {
    if (cached.error !== 'in-progress') return cached;
    // A render was started but never finished. If it is recent, another tab may still be on it;
    // otherwise it crashed or hung the renderer: remember that so this file is never retried.
    if (Date.now() - (cached.t || 0) < IN_PROGRESS_GRACE_MS) return { error: 'busy', transient: true };
    const failed = { error: 'crashed', detail: 'Rendering this file previously crashed or hung.' };
    await putCachedThumb(id, failed);
    return failed;
  }
  if (!(await hasPermission())) return { error: 'permission', transient: true };

  const settings = await getSettings();
  let entry;
  try {
    const { buf, name: serverName } = await fetchFromDrive(id, authuser, {
      maxBytes: settings.maxMB * 1048576,
      timeoutMs: 60000,
    });
    // Mark before the (synchronous, potentially heavy) parse+render. If the frame dies or hangs
    // here, the marker stays and the next attempt records a permanent failure instead of looping.
    await putCachedThumb(id, { error: 'in-progress' });
    // Render one model at a time to keep memory in check.
    entry = await (busy = busy.then(() => {
      const mats = makeMaterials(settings.color);
      try {
        const { object, triangles, size } = buildModel(buf, name || serverName || '', mats);
        try {
          return {
            img: renderThumbnail(object, clamp(w, 64, 1024, 472), clamp(h, 64, 1024, 392)),
            tris: Math.round(triangles),
            dims: [size.x, size.z, size.y].map((v) => +v.toFixed(1)),
          };
        } finally {
          disposeObject(object);
        }
      } finally {
        mats.main.dispose();
        mats.vc.dispose();
      }
    }).catch((e) => ({ error: String(e.message || e) })));
  } catch (e) {
    entry = e instanceof TooLargeError ? { error: 'too-large', detail: e.message } : { error: String(e.message || e), transient: true };
  }
  // Cache results and permanent failures (too large / unparseable / over limits), but not
  // network or sign-in failures. Transient failures also clear the in-progress marker.
  if (entry.transient) await api.storage.local.remove('thumb:' + id);
  else await putCachedThumb(id, entry);
  return entry;
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'd3v-thumb' || msg.token !== token) return false;
  // Only our own content script (same extension) may ask, and only with a well-formed request.
  if (sender.id !== api.runtime.id) return false;
  if (typeof msg.id !== 'string' || !ID_RE.test(msg.id)) return false;
  const req = {
    id: msg.id,
    name: typeof msg.name === 'string' ? msg.name.slice(0, 300) : '',
    authuser: typeof msg.authuser === 'string' && /^\d{1,2}$/.test(msg.authuser) ? msg.authuser : '',
    w: +msg.w,
    h: +msg.h,
  };
  makeThumb(req).then(sendResponse, (e) => sendResponse({ error: String(e), transient: true }));
  return true; // async response (works in Chrome and Firefox)
});
