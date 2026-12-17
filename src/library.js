// Shared source library: the procedural bust + every mesh / image dropped in v1 or v3.
// Entries are GPU-free (raw arrays, luma grids, a grayscale canvas), so they survive version switches;
// each version builds and disposes its own geometry from them. Morphs go from one entry to another.
import * as THREE from 'three';
import { rand, extOf } from './util.js';
import { prepareMeshGeometry } from './loaders/meshLoader.js';
import { buildBust } from './shared.js';

export const IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'];
export const isImage = f => IMG_EXT.includes(extOf(f.name)) || /^image\//.test(f.type || '');
const MAX_ENTRIES = 8;

export const Library = {
  entries: [{ id: 0, name: 'procedural bust', kind: 'bust' }],
  nextId: 1,
  addMesh(r) { return this.push({ name: r.name, kind: 'mesh', src: r.src, rot: r.rot }); },
  addImage(img, name) { return this.push({ name, kind: 'image', img }); },
  push(e) {
    e.id = this.nextId++;
    this.entries.push(e);
    while (this.entries.length > MAX_ENTRIES) this.entries.splice(1, 1);   // drop the oldest file, keep the bust
    return e;
  },
  get(id) { return this.entries.find(e => e.id === id) || this.entries[0]; },
  index(id) { return Math.max(0, this.entries.findIndex(e => e.id === id)); },
  label(e) { return e.kind === 'bust' ? 'bust' : e.name.replace(/\.[^.]+$/, '').slice(0, 14); },
};

/* image → luma grid (points) + grayscale canvas (display) */
export async function readImage(file) {
  const bmp = await createImageBitmap(file);
  const grid = (max) => {
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.max(2, Math.round(bmp.width * k)), h = Math.max(2, Math.round(bmp.height * k));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0, w, h);
    return { cv, cx, w, h, d: cx.getImageData(0, 0, w, h) };
  };
  const s = grid(240), L = new Float32Array(s.w * s.h);
  for (let i = 0; i < s.w * s.h; i++) { const d = s.d.data; L[i] = (.2126 * d[i * 4] + .7152 * d[i * 4 + 1] + .0722 * d[i * 4 + 2]) / 255 * (d[i * 4 + 3] / 255); }
  const big = grid(1280), D = big.d.data;   // grayscale display copy
  for (let i = 0; i < D.length; i += 4) { const y = .2126 * D[i] + .7152 * D[i + 1] + .0722 * D[i + 2]; D[i] = D[i + 1] = D[i + 2] = y; }
  big.cx.putImageData(big.d, 0, 0);
  bmp.close && bmp.close();
  return { w: s.w, h: s.h, L, canvas: big.cv, aspect: s.w / s.h };
}

/* image plane size in world units (fits the ~2.2 box the meshes are normalised to) */
export function imageSize(img) { const a = img.aspect; return a >= 1 ? [2.3, 2.3 / a] : [2.3 * a, 2.3]; }

/* luma → point cloud: denser where the image is bright, slight relief in z */
export function imageCloud(img, target = 40000, relief = .22) {
  const { w, h, L } = img, [W, H] = imageSize(img);
  let sum = 0; for (let i = 0; i < L.length; i++) sum += L[i] ** 1.3;
  const k = target / Math.max(1, sum), pos = [], cw = W / w, ch = H / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const l = L[y * w + x], p = l ** 1.3 * k;
    let m = Math.floor(p) + (rand() < p - Math.floor(p) ? 1 : 0);
    while (m-- > 0) pos.push((x + rand() - .5) * cw - W / 2, H / 2 - (y + rand() - .5) * ch - .19, (l - .5) * relief + (rand() - .5) * .01);
  }
  const a = new Float32Array(pos), n = a.length / 3, nr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) nr[i * 3 + 2] = 1;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nr, 3));
  g.computeBoundingSphere();
  return g;
}

/* entry → geometry ({ g, isPts }); the caller owns (and disposes) it */
export function entryGeometry(e) {
  if (e.kind === 'bust') return { g: buildBust().g, isPts: false, bust: true };
  if (e.kind === 'mesh') return prepareMeshGeometry(e.src, e.rot || 0);
  return { g: imageCloud(e.img), isPts: true, image: true };
}

/* N area-weighted points on a geometry (mesh surface, or random vertices of a cloud) */
export function samplePoints(g, N, out = new Float32Array(N * 3)) {
  const P = g.attributes.position.array, I = g.index ? g.index.array : null;
  if (!I) { const n = P.length / 3; for (let i = 0; i < N; i++) { const o = ((rand() * n) | 0) * 3; out[i * 3] = P[o]; out[i * 3 + 1] = P[o + 1]; out[i * 3 + 2] = P[o + 2]; } return out; }
  const T = I.length / 3;
  let cdf = g.userData.cdf;
  if (!cdf) {
    cdf = new Float64Array(T); let s = 0;
    for (let t = 0; t < T; t++) {
      const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      s += .5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); cdf[t] = s;
    }
    g.userData.cdf = cdf;
  }
  const total = cdf[T - 1];
  for (let i = 0; i < N; i++) {
    const u = rand() * total; let lo = 0, hi = T - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
    const a = I[lo * 3] * 3, b = I[lo * 3 + 1] * 3, c = I[lo * 3 + 2] * 3;
    let s = rand(), t = rand(); if (s + t > 1) { s = 1 - s; t = 1 - t; }
    for (let k = 0; k < 3; k++) out[i * 3 + k] = P[a + k] + (P[b + k] - P[a + k]) * s + (P[c + k] - P[a + k]) * t;
  }
  return out;
}

/* reorder a point set by height: pairing two sets sorted this way keeps a morph coherent (top → top) */
export function sortY(pts, n) {
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => pts[a * 3 + 1] - pts[b * 3 + 1]);
  const out = new Float32Array(n * 3);
  idx.forEach((j, i) => { out[i * 3] = pts[j * 3]; out[i * 3 + 1] = pts[j * 3 + 1]; out[i * 3 + 2] = pts[j * 3 + 2]; });
  return out;
}
