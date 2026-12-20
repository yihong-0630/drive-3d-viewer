'use strict';
const api = globalThis.browser ?? globalThis.chrome;
const ORIGINS = api.runtime.getManifest().host_permissions;

function parseDriveRef(text) {
  text = text.trim();
  if (!text) return null;
  if (/^[\w-]{20,}$/.test(text)) return { id: text, authuser: '' };
  let url;
  try { url = new URL(text); } catch { return null; }
  const m = url.pathname.match(/\/(?:file\/)?d\/([\w-]{10,})/);
  const id = m ? m[1] : url.searchParams.get('id');
  if (!id) return null;
  const au = url.searchParams.get('authuser') || (url.pathname.match(/\/u\/(\d+)\//) || [])[1] || '';
  return { id, authuser: au };
}

async function checkPerm() {
  const ok = await api.permissions.contains({ origins: ORIGINS });
  document.getElementById('perm').hidden = ok;
}

document.getElementById('grant').addEventListener('click', async () => {
  try { await api.permissions.request({ origins: ORIGINS }); } catch (e) { console.error(e); }
  checkPerm();
});

document.getElementById('linkForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const err = document.getElementById('err');
  const ref = parseDriveRef(document.getElementById('link').value);
  if (!ref) {
    err.textContent = 'That doesn\u2019t look like a Google Drive file link or ID.';
    err.hidden = false;
    return;
  }
  const p = new URLSearchParams({ id: ref.id });
  if (ref.authuser) p.set('authuser', ref.authuser);
  api.tabs.create({ url: api.runtime.getURL('viewer.html') + '?' + p });
  window.close();
});

document.getElementById('local').addEventListener('click', () => {
  api.tabs.create({ url: api.runtime.getURL('viewer.html') });
  window.close();
});

// ---- settings
const DEFAULTS = { thumbs: true, maxMB: 50, color: '#4f8fe8' };
async function loadSettings() {
  const { settings } = await api.storage.local.get('settings');
  return { ...DEFAULTS, ...(settings || {}) };
}
async function saveSettings(patch) {
  const s = { ...(await loadSettings()), ...patch };
  await api.storage.local.set({ settings: s });
}
async function countThumbs() {
  const all = await api.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith('thumb:'));
  document.getElementById('count').textContent = keys.length ? `(${keys.length})` : '';
  return keys;
}
(async () => {
  const s = await loadSettings();
  const thumbs = document.getElementById('thumbs');
  const maxMB = document.getElementById('maxMB');
  const color = document.getElementById('tcolor');
  thumbs.checked = s.thumbs;
  maxMB.value = s.maxMB;
  color.value = s.color;
  thumbs.addEventListener('change', () => saveSettings({ thumbs: thumbs.checked }));
  maxMB.addEventListener('change', () => saveSettings({ maxMB: Math.max(1, +maxMB.value || DEFAULTS.maxMB) }));
  color.addEventListener('change', async () => {
    await saveSettings({ color: color.value });
    await api.storage.local.remove(await countThumbs()); // re-render with the new colour
    countThumbs();
  });
  document.getElementById('clear').addEventListener('click', async () => {
    await api.storage.local.remove(await countThumbs());
    countThumbs();
  });
  countThumbs();
})();

checkPerm();
