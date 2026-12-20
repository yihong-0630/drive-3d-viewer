// Minimal 3MF reader focused on 3D-printing files (core spec + production extension).
// Handles multi-file models written by Bambu Studio, PrusaSlicer, Orca, Cura, etc.
// (components that point into other .model files via p:path), build/component
// transforms, and basematerials / colorgroup triangle colours.
import { unzipSync } from './vendor/libs/fflate.module.js';

// Hard limits so a hostile file (shared with you, rendered automatically as a thumbnail)
// cannot hang the tab or exhaust memory. Exceeding any of them throws.
export const LIMITS = {
  maxUnzippedBytes: 256 * 1048576, // total size of the .model/.rels parts we decompress
  maxEntries: 5000,                // zip entries
  maxTriangles: 5e6,               // triangles emitted after resolving components/build items
  maxEmitCalls: 200000,            // component references followed
};

export class ModelLimitError extends Error {}

// Checks the archive's declared sizes without decompressing anything.
export function checkZipLimits(u8) {
  let total = 0, entries = 0;
  unzipSync(u8, {
    filter: (f) => {
      if (++entries > LIMITS.maxEntries) throw new ModelLimitError('3MF archive has too many entries.');
      total += f.originalSize || 0;
      if (total > LIMITS.maxUnzippedBytes) throw new ModelLimitError('3MF archive expands to more than 256 MB.');
      return false; // never decompress here
    },
  });
}

// Growable Float32 buffer (far less memory than a plain JS array of numbers).
class F32 {
  constructor() { this.a = new Float32Array(1 << 16); this.n = 0; }
  push3(x, y, z) {
    if (this.n + 3 > this.a.length) {
      const b = new Float32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = x; this.a[this.n++] = y; this.a[this.n++] = z;
  }
  get length() { return this.n; }
  result() { return this.a.slice(0, this.n); }
}

const UNIT_TO_MM = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function norm(path) {
  return (path || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function parseTransform(str) {
  if (!str) return IDENTITY;
  const v = str.trim().split(/\s+/).map(Number);
  return v.length === 12 && v.every(Number.isFinite) ? v : IDENTITY;
}

// 3MF uses row vectors: p' = [x y z 1] * M (M is 4x3). Result applies `a` first, then `b`.
function mul(a, b) {
  const r = new Array(12);
  for (let i = 0; i < 4; i++) {
    const x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2], w = i === 3 ? 1 : 0;
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = x * b[j] + y * b[3 + j] + z * b[6 + j] + w * b[9 + j];
    }
  }
  return r;
}

function parseColor(s) {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec((s || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  // sRGB -> linear, so colours match what three.js expects for vertex colours
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  return [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255)];
}

function attrLocal(el, local) {
  if (el.hasAttribute(local)) return el.getAttribute(local);
  for (const a of el.attributes) if (a.localName === local) return a.value;
  return null;
}

function byTag(root, name) {
  return root.getElementsByTagNameNS('*', name);
}

export function parse3MF(arrayBuffer) {
  const u8 = new Uint8Array(arrayBuffer);
  checkZipLimits(u8);
  const files = unzipSync(u8, {
    filter: (f) => /\.model$/i.test(f.name) || /\.rels$/i.test(f.name),
  });
  const lookup = {};
  for (const k of Object.keys(files)) lookup[norm(k).toLowerCase()] = files[k];
  const dec = new TextDecoder();
  const getText = (p) => {
    const f = lookup[norm(p).toLowerCase()];
    return f ? dec.decode(f) : null;
  };

  // Locate the root model via _rels/.rels
  let rootPath = null;
  const rels = getText('_rels/.rels');
  if (rels) {
    const doc = new DOMParser().parseFromString(rels, 'application/xml');
    for (const r of byTag(doc, 'Relationship')) {
      if (/3dmodel$/i.test(r.getAttribute('Type') || '')) { rootPath = norm(r.getAttribute('Target')); break; }
    }
  }
  if (!rootPath || !getText(rootPath)) {
    rootPath = Object.keys(lookup).find((k) => /^3d\/[^/]+\.model$/.test(k)) || Object.keys(lookup).find((k) => k.endsWith('.model'));
  }
  if (!rootPath) throw new Error('No 3D model found inside the 3MF archive.');

  const docs = new Map();
  function loadDoc(path) {
    const key = norm(path).toLowerCase();
    if (docs.has(key)) return docs.get(key);
    const text = getText(key);
    if (text == null) { docs.set(key, null); return null; }
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    if (xml.getElementsByTagName('parsererror').length) throw new Error('Malformed XML in ' + path);
    const model = xml.documentElement;
    const doc = {
      path: key,
      scale: UNIT_TO_MM[model.getAttribute('unit') || 'millimeter'] ?? 1,
      objects: new Map(),
      props: new Map(), // property group id -> array of colours
      build: [],
    };
    for (const bm of byTag(model, 'basematerials')) {
      doc.props.set(bm.getAttribute('id'), [...byTag(bm, 'base')].map((b) => parseColor(b.getAttribute('displaycolor'))));
    }
    for (const cg of byTag(model, 'colorgroup')) {
      doc.props.set(cg.getAttribute('id'), [...byTag(cg, 'color')].map((c) => parseColor(c.getAttribute('color'))));
    }
    for (const obj of byTag(model, 'object')) {
      const id = obj.getAttribute('id');
      const mesh = byTag(obj, 'mesh')[0];
      if (mesh) {
        doc.objects.set(id, { kind: 'mesh', el: mesh, pid: obj.getAttribute('pid'), pindex: obj.getAttribute('pindex') });
      } else {
        const comps = [...byTag(obj, 'component')].map((c) => ({
          objectid: c.getAttribute('objectid'),
          path: attrLocal(c, 'path'),
          transform: parseTransform(c.getAttribute('transform')),
        }));
        doc.objects.set(id, { kind: 'components', comps });
      }
    }
    const build = byTag(model, 'build')[0];
    if (build) {
      for (const it of byTag(build, 'item')) {
        if ((attrLocal(it, 'printable') || '1') === '0') continue;
        doc.build.push({
          objectid: it.getAttribute('objectid'),
          path: attrLocal(it, 'path'),
          transform: parseTransform(it.getAttribute('transform')),
        });
      }
    }
    docs.set(key, doc);
    return doc;
  }

  const plain = new F32();      // xyz triplets, uncoloured triangles
  const colored = new F32();    // xyz triplets, coloured triangles
  const colors = new F32();     // rgb per vertex for `colored`
  let triangles = 0;
  let emitCalls = 0;

  function emitMesh(doc, obj, m) {
    if (!obj.verts) {
      const vs = byTag(obj.el, 'vertex');
      const v = new Float64Array(vs.length * 3);
      for (let i = 0; i < vs.length; i++) {
        const e = vs[i];
        v[i * 3] = +e.getAttribute('x');
        v[i * 3 + 1] = +e.getAttribute('y');
        v[i * 3 + 2] = +e.getAttribute('z');
      }
      const ts = byTag(obj.el, 'triangle');
      const t = new Uint32Array(ts.length * 3);
      const tc = new Array(ts.length);
      const defGroup = obj.pid != null ? doc.props.get(obj.pid) : null;
      const defColor = defGroup ? defGroup[+obj.pindex || 0] : null;
      for (let i = 0; i < ts.length; i++) {
        const e = ts[i];
        t[i * 3] = +e.getAttribute('v1');
        t[i * 3 + 1] = +e.getAttribute('v2');
        t[i * 3 + 2] = +e.getAttribute('v3');
        const pid = e.getAttribute('pid');
        const p1 = e.getAttribute('p1');
        if (pid != null || p1 != null) {
          const g = doc.props.get(pid ?? obj.pid);
          tc[i] = (g && g[+(p1 ?? obj.pindex ?? 0)]) || defColor;
        } else {
          tc[i] = defColor;
        }
      }
      obj.verts = v; obj.tris = t; obj.triColors = tc;
      obj.el = null; // release DOM reference
    }
    const v = obj.verts, t = obj.tris, s = doc.scale;
    const nV = v.length / 3;
    if (triangles + t.length / 3 > LIMITS.maxTriangles) {
      throw new ModelLimitError('Model is too complex (over 5 million triangles).');
    }
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i], b = t[i + 1], c = t[i + 2];
      if (a >= nV || b >= nV || c >= nV) continue;
      const col = obj.triColors[i / 3];
      const out = col ? colored : plain;
      for (const idx of [a, b, c]) {
        const x = v[idx * 3], y = v[idx * 3 + 1], z = v[idx * 3 + 2];
        out.push3(
          (x * m[0] + y * m[3] + z * m[6] + m[9]) * s,
          (x * m[1] + y * m[4] + z * m[7] + m[10]) * s,
          (x * m[2] + y * m[5] + z * m[8] + m[11]) * s,
        );
        if (col) colors.push3(col[0], col[1], col[2]);
      }
      triangles++;
    }
  }

  function emit(docPath, objectid, matrix, depth) {
    if (depth > 32) return;
    if (++emitCalls > LIMITS.maxEmitCalls) throw new ModelLimitError('Model has too many component references.');
    const doc = loadDoc(docPath);
    if (!doc) return;
    const obj = doc.objects.get(objectid);
    if (!obj) return;
    if (obj.kind === 'mesh') emitMesh(doc, obj, matrix);
    else for (const c of obj.comps) emit(c.path ? norm(c.path) : docPath, c.objectid, mul(c.transform, matrix), depth + 1);
  }

  const root = loadDoc(rootPath);
  for (const item of root.build) emit(item.path ? norm(item.path) : rootPath, item.objectid, item.transform, 0);

  // No build section? Show every mesh object in the root model.
  if (triangles === 0) {
    for (const [id, obj] of root.objects) if (obj.kind === 'mesh') emitMesh(root, obj, IDENTITY);
  }
  return {
    plain: plain.result(),
    colored: colored.result(),
    colors: colors.result(),
    triangles,
  };
}
