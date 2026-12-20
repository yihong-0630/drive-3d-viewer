// Shared by the viewer and the thumbnail renderer: Drive download + model building.
import * as THREE from './vendor/three.module.js';
import { STLLoader } from './vendor/STLLoader.js';
import { ThreeMFLoader } from './vendor/3MFLoader.js';
import { parse3MF, checkZipLimits, ModelLimitError } from './threemf.js';

export const api = globalThis.browser ?? globalThis.chrome;
export const ORIGINS = api?.runtime?.getManifest?.().host_permissions ?? [];

export const DEFAULT_SETTINGS = { thumbs: true, maxMB: 50, color: '#4f8fe8' };

export async function getSettings() {
  try {
    const { settings } = await api.storage.local.get('settings');
    return { ...DEFAULT_SETTINGS, ...(settings || {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// ---------------------------------------------------------------- model building
export function sniffFormat(buf, name) {
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  if (b[0] === 0x50 && b[1] === 0x4b) return '3mf'; // zip => 3MF
  return /\.3mf$/i.test(name || '') ? '3mf' : 'stl';
}

function geometryFrom(positions, colors) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (colors) g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals(); // non-indexed => flat shading, like a slicer
  return g;
}

export function makeMaterials(color = DEFAULT_SETTINGS.color) {
  return {
    main: new THREE.MeshStandardMaterial({ color, metalness: 0.05, roughness: 0.55, side: THREE.DoubleSide }),
    vc: new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.05, roughness: 0.55, side: THREE.DoubleSide }),
  };
}

// Returns { object (Y-up, centred on X/Z, resting on y=0), triangles, size (Vector3, mm), fmt }
// allowFallback: also try three.js's own 3MF loader if ours fails (viewer only, never for
// automatic thumbnails). It runs after the same zip-size check.
export function buildModel(buf, name, mats, { allowFallback = false } = {}) {
  const group = new THREE.Group();
  let triangles = 0;
  const fmt = sniffFormat(buf, name);

  if (fmt === 'stl') {
    const geom = new STLLoader().parse(buf);
    if (!geom.attributes.position || geom.attributes.position.count === 0) throw new Error('The STL file contains no triangles.');
    // Many exporters write zero/garbage normals; recompute (flat, since STL is non-indexed).
    geom.deleteAttribute('normal');
    geom.computeVertexNormals();
    triangles = geom.attributes.position.count / 3;
    group.add(new THREE.Mesh(geom, geom.hasColors ? mats.vc : mats.main));
  } else {
    let parsed = null;
    try {
      parsed = parse3MF(buf);
    } catch (e) {
      if (e instanceof ModelLimitError || !allowFallback) throw e;
      console.warn('Built-in 3MF parser failed, trying three.js loader', e);
    }
    if (parsed && parsed.triangles > 0) {
      triangles = parsed.triangles;
      if (parsed.plain.length) group.add(new THREE.Mesh(geometryFrom(parsed.plain), mats.main));
      if (parsed.colored.length) group.add(new THREE.Mesh(geometryFrom(parsed.colored, parsed.colors), mats.vc));
    } else {
      if (!allowFallback) throw new Error('This 3MF file contains no printable geometry.');
      checkZipLimits(new Uint8Array(buf));
      const obj = new ThreeMFLoader().parse(buf);
      if (!obj) throw new Error('Could not read this 3MF file.');
      obj.traverse((o) => {
        if (o.isMesh) {
          triangles += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
          o.material = o.geometry.attributes.color ? mats.vc : mats.main;
        }
      });
      if (triangles === 0) throw new Error('This 3MF file contains no printable geometry.');
      group.add(obj);
    }
  }

  // 3D-printing files are Z-up; three.js is Y-up.
  const wrapper = new THREE.Group();
  group.rotation.x = -Math.PI / 2;
  wrapper.add(group);
  wrapper.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(wrapper);
  const center = box.getCenter(new THREE.Vector3());
  group.position.set(-center.x, -box.min.y, -center.z);
  wrapper.updateMatrixWorld(true);
  return { object: wrapper, triangles, size: box.getSize(new THREE.Vector3()), fmt };
}

export function disposeObject(obj) {
  obj?.traverse((o) => o.isMesh && o.geometry.dispose());
}

// ---------------------------------------------------------------- Google Drive download
// Uses the Google sign-in you already have in this browser. Requests go only to Google.
export class TooLargeError extends Error {}

async function readBody(res, onProgress, maxBytes) {
  const total = +res.headers.get('content-length') || 0;
  if (maxBytes && total > maxBytes) throw new TooLargeError(`File is ${(total / 1048576).toFixed(0)} MB`);
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (maxBytes && got > maxBytes) { reader.cancel(); throw new TooLargeError('File too large'); }
    onProgress?.(total ? got / total : -1);
  }
  const out = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out.buffer;
}

const DOWNLOAD_HOSTS = ['drive.usercontent.google.com', 'drive.google.com'];

function confirmFormUrl(html, base) {
  // Large files: Google shows a "can't scan for viruses" page with a form to continue.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const form = doc.querySelector('form#download-form, form[action*="download"]');
  if (!form) return null;
  let url;
  try { url = new URL(form.getAttribute('action') || '', base); } catch { return null; }
  // Only ever continue to Google's own download hosts.
  if (url.protocol !== 'https:' || !DOWNLOAD_HOSTS.includes(url.hostname)) return null;
  form.querySelectorAll('input[type="hidden"][name]').forEach((i) => url.searchParams.set(i.name, i.value));
  return url.toString();
}

function filenameFromHeaders(h) {
  const cd = h.get('content-disposition') || '';
  const star = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) { try { return decodeURIComponent(star[1]); } catch { /* ignore */ } }
  const plain = cd.match(/filename="?([^";]+)"?/i);
  return plain ? plain[1] : null;
}

export async function fetchFromDrive(id, authuser, { onProgress, maxBytes, timeoutMs = 0 } = {}) {
  if (!/^[\w-]{10,}$/.test(id)) throw new Error('Invalid Drive file ID.');
  if (authuser && !/^\d{1,2}$/.test(authuser)) authuser = '';
  const ctrl = new AbortController();
  const timer = timeoutMs ? setTimeout(() => ctrl.abort(), timeoutMs) : 0;
  try {
    return await fetchFromDriveInner(id, authuser, onProgress, maxBytes, ctrl.signal);
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error('Download timed out.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromDriveInner(id, authuser, onProgress, maxBytes, signal) {
  const add = (u) => { if (authuser) u.searchParams.set('authuser', authuser); return u.toString(); };
  const candidates = [
    add(new URL(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`)),
    add(new URL(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}&confirm=t`)),
  ];
  let lastProblem = '';
  for (let url of candidates) {
    for (let hop = 0; hop < 3 && url; hop++) {
      let res;
      try {
        res = await fetch(url, { credentials: 'include', redirect: 'follow', cache: 'no-store', signal });
        // Never accept content from anywhere but Google's download hosts, even after redirects.
        if (!DOWNLOAD_HOSTS.includes(new URL(res.url).hostname)) {
          lastProblem = 'Unexpected redirect to ' + new URL(res.url).hostname;
          break;
        }
      } catch (e) {
        lastProblem = 'network error (' + e.message + ')';
        break;
      }
      if (!res.ok) {
        lastProblem = res.status === 404 || res.status === 403
          ? `Google returned ${res.status} – you may not have access, or you are signed into a different Google account.`
          : `Google returned HTTP ${res.status}.`;
        break;
      }
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('text/html')) {
        const next = confirmFormUrl(await res.text(), res.url);
        if (next && next !== url) { url = next; continue; }
        lastProblem = 'Google sent a web page instead of the file – you are probably not signed in to Google in this browser (or in this container), or lack access.';
        break;
      }
      return { buf: await readBody(res, onProgress, maxBytes), name: filenameFromHeaders(res.headers) };
    }
  }
  throw new Error(lastProblem || 'Download failed.');
}

export async function hasPermission() {
  if (!api?.permissions || !ORIGINS.length) return true;
  try { return await api.permissions.contains({ origins: ORIGINS }); } catch { return true; }
}

// ---------------------------------------------------------------- thumbnails
let thumbRenderer = null;
let thumbScene = null;
let thumbCamera = null;

export function renderThumbnail(object, width = 472, height = 392) {
  if (!thumbRenderer) {
    const canvas = document.createElement('canvas');
    thumbRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    thumbRenderer.setClearColor(0x000000, 0);
    thumbScene = new THREE.Scene();
    thumbScene.add(new THREE.HemisphereLight(0xffffff, 0x404455, 1.6));
    thumbCamera = new THREE.PerspectiveCamera(30, 1, 0.1, 10000);
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(1, 2, 1.5);
    thumbCamera.add(key);
    thumbScene.add(thumbCamera);
  }
  thumbRenderer.setSize(width, height, false);
  thumbCamera.aspect = width / height;

  const parent = object.parent;
  thumbScene.add(object);
  const sphere = new THREE.Box3().setFromObject(object).getBoundingSphere(new THREE.Sphere());
  const r = Math.max(sphere.radius, 0.001);
  const vFov = THREE.MathUtils.degToRad(thumbCamera.fov / 2);
  const hFov = Math.atan(Math.tan(vFov) * thumbCamera.aspect);
  const dist = r / Math.sin(Math.min(vFov, hFov)) * 1.02;
  const dir = new THREE.Vector3(1, 0.75, 1.25).normalize();
  thumbCamera.position.copy(sphere.center).addScaledVector(dir, dist);
  thumbCamera.near = dist / 100;
  thumbCamera.far = dist * 10;
  thumbCamera.lookAt(sphere.center);
  thumbCamera.updateProjectionMatrix();
  thumbRenderer.render(thumbScene, thumbCamera);
  thumbScene.remove(object);
  if (parent) parent.add(object);

  const c = thumbRenderer.domElement;
  const webp = c.toDataURL('image/webp', 0.85);
  return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/png');
}

const CACHE_PREFIX = 'thumb:';
export async function getCachedThumb(id) {
  const k = CACHE_PREFIX + id;
  const r = await api.storage.local.get(k);
  return r[k] || null;
}
export async function putCachedThumb(id, entry) {
  await api.storage.local.set({ [CACHE_PREFIX + id]: { ...entry, t: Date.now() } });
}
export async function clearThumbCache() {
  const all = await api.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
  if (keys.length) await api.storage.local.remove(keys);
  return keys.length;
}
