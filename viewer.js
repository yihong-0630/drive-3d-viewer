import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import {
  api, ORIGINS, buildModel, makeMaterials, disposeObject, fetchFromDrive, hasPermission,
  renderThumbnail, putCachedThumb, getSettings,
} from './core.js';
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- scene setup
// Refuse to run inside a frame (another page could try to trick clicks on the permission button).
if (window.top !== window.self) {
  document.documentElement.textContent = '';
  throw new Error('3D Viewer must be opened in its own tab.');
}

const canvas = $('canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x16181d);

const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 10000);
camera.position.set(150, 120, 150);
scene.add(camera);

scene.add(new THREE.HemisphereLight(0xffffff, 0x404455, 1.6));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
keyLight.position.set(1, 2, 1.5);
camera.add(keyLight); // light follows the camera, so the side you look at is always lit
const rim = new THREE.DirectionalLight(0xffffff, 0.6);
rim.position.set(-2, 1, -1);
scene.add(rim);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.screenSpacePanning = true;

let grid = null;
let model = null;      // THREE.Group with the model (Y-up, sitting on y=0)
let modelSize = new THREE.Vector3(100, 100, 100);
let originalBlob = null;
let fileName = 'model';

const mats = makeMaterials();
const mainMaterial = mats.main;
const vcMaterial = mats.vc;
let currentDriveId = null;

function resize() {
  const { clientWidth: w, clientHeight: h } = canvas.parentElement;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(canvas.parentElement);
resize();

renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
});

// ---------------------------------------------------------------- UI helpers
function showOverlay({ msg, busy = false, error = false, progress = null, grant = false, pick = !busy }) {
  $('overlay').hidden = false;
  $('msg').innerHTML = msg;
  $('spinner').hidden = !busy || progress !== null;
  $('card').classList.toggle('error', error);
  $('grant').hidden = !grant;
  $('pick').hidden = !pick;
  const bar = $('progress');
  bar.hidden = progress === null;
  if (progress !== null) {
    bar.classList.toggle('indeterminate', progress < 0);
    bar.firstElementChild.style.width = progress < 0 ? '' : Math.round(progress * 100) + '%';
  }
}
function hideOverlay() { $('overlay').hidden = true; }

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

function setTitle(name) {
  fileName = name || 'model';
  $('fileName').textContent = fileName;
  document.title = fileName + ' – 3D Viewer';
}

function setGrid(size) {
  if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
  const extent = Math.max(size.x, size.z, 20) * 1.6;
  let step = 10; // mm
  while (extent / step > 60) step *= 5;
  while (extent / step < 8 && step > 1) step /= 2;
  const cells = Math.ceil(extent / step / 2) * 2;
  grid = new THREE.GridHelper(cells * step, cells, 0x3d4350, 0x2a2e37);
  grid.position.y = -0.01;
  grid.visible = $('gridBtn').getAttribute('aria-pressed') === 'true';
  scene.add(grid);
}

function setView(kind) {
  const s = modelSize;
  const r = Math.max(s.length() / 2, 1);
  const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.05;
  const target = new THREE.Vector3(0, s.y / 2, 0);
  const dirs = {
    iso: new THREE.Vector3(1, 0.8, 1.2),
    front: new THREE.Vector3(0, 0, 1),
    right: new THREE.Vector3(1, 0, 0),
    top: new THREE.Vector3(0, 1, 0.0001),
  };
  const d = (dirs[kind] || dirs.iso).clone().normalize();
  camera.position.copy(target).addScaledVector(d, dist);
  camera.near = dist / 200;
  camera.far = dist * 50;
  camera.updateProjectionMatrix();
  controls.target.copy(target);
  controls.minDistance = r * 0.05;
  controls.maxDistance = dist * 10;
  controls.update();
}

function showModel(buf, name) {
  showOverlay({ msg: 'Building model…', busy: true });
  // Give the browser a frame to paint the overlay before heavy parsing.
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))).then(() => {
    const { object, triangles, size, fmt } = buildModel(buf, name, mats, { allowFallback: true });
    if (model) {
      scene.remove(model);
      disposeObject(model);
    }
    model = object;
    modelSize = size;
    scene.add(model);
    setGrid(size);
    setView('iso');
    applyWireframe();

    setTitle(name);
    $('stats').textContent =
      `${fmt.toUpperCase()} · ${Math.round(triangles).toLocaleString()} triangles · ` +
      `${size.x.toFixed(1)} × ${size.z.toFixed(1)} × ${size.y.toFixed(1)} mm · ${fmtBytes(buf.byteLength)}`;
    originalBlob = new Blob([buf], { type: 'application/octet-stream' });
    const a = $('download');
    if (a.href) URL.revokeObjectURL(a.href);
    a.href = URL.createObjectURL(originalBlob);
    // The saved file always gets an extension matching its real format, whatever the name says.
    a.download = (name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.[^.]*$/, '') || 'model') + '.' + fmt;
    $('tools').hidden = false;
    hideOverlay();
    if (currentDriveId) refreshDriveThumbnail(currentDriveId, triangles, size);
  });
}

// ---------------------------------------------------------------- loading
// Opening a Drive file re-renders its grid thumbnail, so edited files get fresh previews.
async function refreshDriveThumbnail(id, triangles, size) {
  try {
    const { color } = await getSettings();
    const prev = mainMaterial.color.getHex();
    const wire = mainMaterial.wireframe;
    mainMaterial.color.set(color);
    mainMaterial.wireframe = vcMaterial.wireframe = false;
    const img = renderThumbnail(model);
    mainMaterial.color.setHex(prev);
    mainMaterial.wireframe = vcMaterial.wireframe = wire;
    await putCachedThumb(id, { img, tris: Math.round(triangles), dims: [size.x, size.z, size.y].map((v) => +v.toFixed(1)) });
  } catch (e) {
    console.warn('Could not update thumbnail cache', e);
  }
}

async function loadFromDrive(id, name, authuser) {
  setTitle(name || 'Google Drive file');
  if (!(await hasPermission())) {
    showOverlay({
      msg: 'This extension needs permission to read files from Google Drive.\nYour browser will ask you to confirm.',
      grant: true,
    });
    $('grant').onclick = async () => {
      try { await api.permissions.request({ origins: ORIGINS }); } catch (e) { console.error(e); }
      if (await hasPermission()) loadFromDrive(id, name, authuser);
    };
    return;
  }
  showOverlay({ msg: `Downloading <b>${esc(name || id)}</b> from Google Drive…`, busy: true, progress: -1 });
  try {
    const { buf, name: serverName } = await fetchFromDrive(id, authuser, {
      onProgress: (p) => showOverlay({ msg: `Downloading <b>${esc(name || id)}</b> from Google Drive…`, busy: true, progress: p }),
    });
    currentDriveId = id;
    await showModel(buf, name || serverName || 'model.stl');
  } catch (e) {
    console.error(e);
    showOverlay({
      msg: `<b>Couldn’t load the file.</b>\n${esc(e.message)}\n\nYou can download it from Drive and drop it here instead.`,
      error: true,
    });
  }
}

async function loadLocalFile(file) {
  if (!file) return;
  try {
    showOverlay({ msg: `Reading <b>${esc(file.name)}</b>…`, busy: true });
    currentDriveId = null;
    await showModel(await file.arrayBuffer(), file.name);
  } catch (e) {
    console.error(e);
    showOverlay({ msg: `<b>Couldn’t open ${esc(file.name)}.</b>\n${esc(e.message)}`, error: true });
  }
}

// ---------------------------------------------------------------- toolbar & input
function applyWireframe() {
  const on = $('wire').getAttribute('aria-pressed') === 'true';
  mainMaterial.wireframe = on;
  vcMaterial.wireframe = on;
}
function toggle(btn) {
  const on = btn.getAttribute('aria-pressed') !== 'true';
  btn.setAttribute('aria-pressed', String(on));
  return on;
}

document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$('wire').addEventListener('click', () => { toggle($('wire')); applyWireframe(); });
$('gridBtn').addEventListener('click', () => { const on = toggle($('gridBtn')); if (grid) grid.visible = on; });
$('color').addEventListener('input', (e) => mainMaterial.color.set(e.target.value));
$('shot').addEventListener('click', () => {
  renderer.render(scene, camera);
  canvas.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName.replace(/\.\w+$/, '') + '.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
});
$('file').addEventListener('change', (e) => loadLocalFile(e.target.files[0]));

// Double-click to set orbit centre on the surface under the cursor
const raycaster = new THREE.Raycaster();
canvas.addEventListener('dblclick', (e) => {
  if (!model) return;
  const r = canvas.getBoundingClientRect();
  const p = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(p, camera);
  const hit = raycaster.intersectObject(model, true)[0];
  if (hit) {
    const delta = hit.point.clone().sub(controls.target);
    controls.target.add(delta);
    camera.position.add(delta);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || e.ctrlKey || e.metaKey || e.altKey || !model) return;
  const k = e.key.toLowerCase();
  if (k === 'i') setView('iso');
  else if (k === 'f') setView('front');
  else if (k === 'r') setView('right');
  else if (k === 't') setView('top');
  else if (k === 'w') $('wire').click();
  else if (k === 'g') $('gridBtn').click();
});

// Drag & drop anywhere
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('dropHint').hidden = false; });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropHint').hidden = true; } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('dropHint').hidden = true;
  loadLocalFile(e.dataTransfer.files[0]);
});

// ---------------------------------------------------------------- start
const params = new URLSearchParams(location.search);
const id = params.get('id');
if (id && /^[\w-]{10,}$/.test(id)) {
  loadFromDrive(id, params.get('name') || '', params.get('authuser') || '');
} else {
  showOverlay({ msg: 'Drop an <b>.stl</b> or <b>.3mf</b> file here' });
}
