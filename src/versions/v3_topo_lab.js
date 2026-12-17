// v3 :: topo_lab — point-cloud generators (A) × topology / link algorithms (B).
// A.1 Poisson-disk surface sampling · A.2 depth-map projection · A.3 strange attractors · A.4 curl-noise advection
// B.1 k-nearest neighbours · B.2 convex / concave hull with red tension edges · B.3 Kruskal minimum spanning tree
// Everything runs on the CPU into preallocated buffers; links are rebuilt on a throttle, their geometry
// follows the moving points every frame. Audio: /trig kicks the cloud, fires the MST root pulse and the
// red hull edges; /seq flashes the links and sweeps the depth-scan line.
import * as THREE from 'three';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { rand, pick, clamp, lerp, fmtK, extOf } from '../util.js';
import { RED } from '../shared.js';
import { MESH_EXT, loadMeshFiles } from '../loaders/meshLoader.js';
import { Library, IMG_EXT, isImage, readImage, entryGeometry, sortY } from '../library.js';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const MAX_PTS = 20000;          // point buffer (A.3 trail max)
const LINK_PTS = 3000;          // points fed to the link algorithms (stride subsample above this)
const MAX_KNN = LINK_PTS * 8, MAX_HULL = 24000, MAX_MST = LINK_PTS;
const CURL_N = 5000;

export const A_GEN = {
  'A.1': { name: 'Poisson_Disk', label: 'A.1 surface sampling', desc: 'Mesh surface sampling / Poisson disk' },
  'A.2': { name: 'Depth_Map', label: 'A.2 depth map', desc: 'RGB-D / depth map projection' },
  'A.3': { name: 'Strange_Attractor', label: 'A.3 attractors', desc: 'Lorenz / Halvorsen / Thomas' },
  'A.4': { name: 'Curl_Noise', label: 'A.4 vector fields', desc: 'Curl noise / particle advection' },
};
export const B_LINK = {
  knn: { id: 'B.1', name: 'KNN', label: 'B.1 k-nearest' },
  hull: { id: 'B.2', name: 'Convex_Hull', label: 'B.2 Delaunay / hull' },
  mst: { id: 'B.3', name: 'MST', label: 'B.3 spanning tree' },
};
export const PRESETS = {
  LiDAR_Surface: { a: 'A.1', b: { knn: true, hull: true, mst: false } },
  Depth_Scan: { a: 'A.2', b: { knn: false, hull: false, mst: true } },
  Curl_Advection: { a: 'A.4', b: { knn: true, hull: false, mst: false } },
};

export function createV3(core) {
  // v3State: the single source of truth read by the generators and link algorithms
  const VP = {
    preset: 'LiDAR_Surface', a: 'A.1', b: { ...PRESETS.LiDAR_Surface.b },
    A1: { surface_density: .6, min_radius: .03 },
    A2: { z_extrusion: .5, luma_culling: .15 },
    A3: { attractor: 'Lorenz', sigma_rho: 10, dt_step: .005, trail_length: 4000 },
    A4: { noise_freq: 1.2, viscosity_trig: .4 },
    B1: { k_neighbors: 3 },
    B2: { hull_alpha: .5, red_tension_edges: 6 },
    B3: { max_branch_dist: .4, root_pulse_sync: true },
    layers: { grid: true, points: true, knn: true, hull: true, mst: true, hud: true },
  };
  // GPU-free sources: they survive version switches
  const keep = { q: new THREE.Quaternion(), cur: 0, geo: new Map() };   // current library source; CPU-only geometries per source
  let S = null, loading = false;
  const pipeline = () => {
    const links = Object.keys(B_LINK).filter(k => VP.b[k]).map(k => `${B_LINK[k].id}: ${B_LINK[k].name}`);
    return `[${VP.a}: ${A_GEN[VP.a].name}] -> [${links.length ? links.join(' + ') : 'no link'}]`;
  };
  const custom = () => { const p = PRESETS[VP.preset]; return !p || p.a !== VP.a || Object.keys(B_LINK).some(k => !!p.b[k] !== !!VP.b[k]); };
  const touch = () => { if (custom()) VP.preset = 'custom'; if (S) S.state(); core.syncUI(); };
  const dimA = id => () => VP.a !== id;
  // switch generator: through a morph when effect morphs are on, else at once
  const genTo = (a, force) => { if (S && core.P.morph.fx && (force || a !== VP.a)) S.genMorph(a); else VP.a = a; };
  const dimB = k => () => !VP.b[k];
  const R = (obj, key, label, min, max, step, dec, help, dim) => ({ t: 'range', obj, key, label, min, max, step, dec, help, dim, on: touch });
  const srcName = () => VP.a === 'A.3' ? VP.A3.attractor : (VP.a === 'A.2' && Library.get(keep.cur).kind !== 'image' ? 'depth render of ' : '') + Library.get(keep.cur).name;

  const mod = {
    id: 'v3', name: 'topo_lab', tag: 'topo_lab', label: 'v3 :: topo_lab',
    params: VP, accept: [...MESH_EXT, ...IMG_EXT],
    load: { formats: 'obj glb gltf ply stl (A.1 / A.4) · images as depth maps (A.2)', accept: '.glb,.gltf,.bin,.obj,.ply,.stl,' + IMG_EXT.map(e => '.' + e).join(','), unit: 'points', defaultLabel: 'procedural bust' },
    keys: '',
    state: VP,
    ui: {
      layers: [
        { key: 'grid', label: 'grid', help: 'The surgical reference grid, axes and box.' },
        { key: 'points', label: 'points', help: 'The point cloud produced by the A generator.' },
        { key: 'knn', label: 'B.1 knn links', help: 'The k-nearest-neighbour links (needs B.1 on).' },
        { key: 'hull', label: 'B.2 hull', help: 'The convex / concave envelope and its red tension edges (needs B.2 on).' },
        { key: 'mst', label: 'B.3 tree', help: 'The minimum spanning tree and its root pulse (needs B.3 on).' },
        { key: 'hud', label: 'pipeline HUD', help: 'The overlay naming the active pipeline (flashes on /trig and /seq).' },
      ],
      source: [
        { t: 'select', label: 'PRESET_MODE', options: [...Object.keys(PRESETS)], get: () => VP.preset,
          set: v => { const p = PRESETS[v]; VP.preset = v; Object.assign(VP.b, p.b); genTo(p.a); if (S) S.state(); },
          help: 'Quick pipelines. LiDAR_Surface = A.1 surface sampling + B.1 KNN + B.2 hull (galt-like envelope) · Depth_Scan = A.2 depth-map projection + B.3 minimum spanning tree (syn_-like) · Curl_Advection = A.4 curl-noise flow + B.1 plexus links. Editing A or B by hand turns the preset into "custom".' },
        { t: 'info', label: 'status', mid: () => VP.preset === 'custom' ? 'custom pipeline' : VP.preset, get: () => 'LIVE',
          help: 'The preset in use, or "custom" once A or B was edited by hand.' },
        { t: 'info', label: 'pipeline', mid: pipeline, help: 'ACTIVE_PIPELINE built from sections A and B.' },
        { t: 'info', label: 'stats', mid: () => S ? S.stats() : '', help: 'Points drawn · links per algorithm · time of the last link rebuild (CPU).' },
      ],
      algo: [
        { t: 'sub', label: 'A :: POINT_GEN' },
        { t: 'select', label: 'generator', options: Object.keys(A_GEN), get: () => VP.a, set: v => { genTo(v); touch(); },
          help: 'Where the points come from. A.1 surface sampling (mesh / Poisson disk) · A.2 depth-map displacement (RGB-D) · A.3 strange attractors (Lorenz / Halvorsen / Thomas) · A.4 vector fields (curl noise advection). Drop a mesh for A.1 / A.4, an image for A.2.' },
        { t: 'info', label: '', mid: () => A_GEN[VP.a].desc + ' — ' + srcName() },
        R(VP.A1, 'surface_density', 'A.1 i surface_density', 0, 1, .01, 2, 'How many samples are thrown on the surface (400 → 12k). The min radius can cap it: when the surface is full, no more points fit.', dimA('A.1')),
        R(VP.A1, 'min_radius', 'A.1 ii min_radius', .005, .2, .005, 3, 'Poisson-disk minimum distance between two samples (the model is ~2 units tall). Bigger = sparser, more even blue-noise spacing.', dimA('A.1')),
        R(VP.A2, 'z_extrusion', 'A.2 i z_extrusion', 0, 2, .01, 2, 'How far the depth / luma pushes points towards the camera. 0 = flat scan, 1 ≈ true depth of the bust.', dimA('A.2')),
        R(VP.A2, 'luma_culling', 'A.2 ii luma_culling', 0, 1, .01, 2, 'Pixels darker than this are dropped from the projection (the background goes first).', dimA('A.2')),
        { t: 'select', label: 'A.3 attractor', options: ['Lorenz', 'Halvorsen', 'Thomas'], get: () => VP.A3.attractor, set: v => { VP.A3.attractor = v; if (VP.a === 'A.3') genTo('A.3', true); touch(); }, dim: dimA('A.3'),
          help: 'Which chaotic system is integrated (RK4). /trig kicks the trajectory off its orbit.' },
        R(VP.A3, 'sigma_rho', 'A.3 i sigma_rho', 1, 40, .1, 1, 'Main coefficient. Lorenz: σ (ρ = 28, β = 8/3). Halvorsen: a = 0.14 × value (1–3). Thomas: b = 0.0208 × value (0.05–0.33; above ~0.21 the chaos dies into a cycle).', dimA('A.3')),
        R(VP.A3, 'dt_step', 'A.3 ii dt_step', .001, .03, .001, 3, 'Integration time step: bigger = faster, coarser trajectory.', dimA('A.3')),
        R(VP.A3, 'trail_length', 'A.3 iii trail_length', 100, 20000, 100, 0, 'Number of past positions kept as a fading trail.', dimA('A.3')),
        R(VP.A4, 'noise_freq', 'A.4 i noise_freq', .1, 6, .05, 2, 'Spatial frequency of the curl-noise field: low = long laminar flows, high = small eddies. Particles are born on the mesh surface.', dimA('A.4')),
        R(VP.A4, 'viscosity_trig', 'A.4 ii viscosity_trig', 0, 1, .01, 2, 'How much each /trig thickens the fluid: the flow nearly freezes on the hit, then thaws.', dimA('A.4')),
        { t: 'sub', label: 'B :: TOPO_LINK' },
        { t: 'toggle', obj: VP.b, key: 'knn', label: 'B.1 KNN', hint: 'k-nearest', on: touch, help: 'Link every point to its k nearest neighbours (spatial hash grid).' },
        R(VP.B1, 'k_neighbors', 'B.1 i k_neighbors', 1, 8, 1, 0, 'Number of neighbours linked to each point (1–8).', dimB('knn')),
        { t: 'toggle', obj: VP.b, key: 'hull', label: 'B.2 Delaunay/hull', hint: 'envelope', on: touch, help: 'Envelope around the cloud: convex hull, carved into a concave shape when alpha < 1.' },
        R(VP.B2, 'hull_alpha', 'B.2 i hull_alpha', 0, 1, .01, 2, 'Shape of the envelope: 1 = convex hull, lower = long hull edges are pulled inwards to the nearest points (tighter, concave).', dimB('hull')),
        R(VP.B2, 'red_tension_edges', 'B.2 ii red_tension_edges', 0, 40, 1, 0, 'The N longest (most stretched) hull edges are drawn in surgical red; they flare on /trig.', dimB('hull')),
        { t: 'toggle', obj: VP.b, key: 'mst', label: 'B.3 MST', hint: 'Kruskal', on: touch, help: 'Minimum spanning tree (Kruskal on the k-nearest graph): one tree reaching every point with the shortest total length.' },
        R(VP.B3, 'max_branch_dist', 'B.3 i max_branch_dist', .02, 2, .01, 2, 'Branches longer than this are cut: the tree breaks into a forest.', dimB('mst')),
        { t: 'toggle', obj: VP.B3, key: 'root_pulse_sync', label: 'B.3 ii root_pulse_sync', hint: 'pulse on /trig', on: touch, dim: dimB('mst'),
          help: 'ON: a red pulse runs from each root (lowest point) through the tree on every /trig. OFF: the pulse loops freely.' },
      ],
    },
    info: () => ({ name: `${A_GEN[VP.a].name} — ${srcName()}`, count: S ? S.count() : 0 }),
    morph: {
      to(id) { if (S) S.morphTo(id); else keep.cur = id; core.syncUI(); },
      target: () => S ? S.morphTarget() : keep.cur,
      status: () => S ? S.morphStatus() : Library.get(keep.cur).name,
      effects: () => [
        ...Object.keys(A_GEN).map(a => ({ label: a + ' ' + A_GEN[a].name.split('_')[0].toLowerCase(), active: () => VP.a === a, on: () => { genTo(a); touch(); },
          help: `Morph the cloud into generator ${a} (${A_GEN[a].desc}); the links follow.` })),
        ...Object.keys(PRESETS).map(k => ({ label: k.replace('_', ' ').toLowerCase(), active: () => VP.preset === k,
          on: () => { const p = PRESETS[k]; VP.preset = k; Object.assign(VP.b, p.b); genTo(p.a); touch(); VP.preset = k; },
          help: `Morph into the ${k} pipeline: generator and links together.` })),
      ],
      cycle() { const k = Object.keys(A_GEN), a = k[(k.indexOf(VP.a) + 1) % k.length]; genTo(a); touch(); },
      setKey(k, v) {   // scenes: generator and attractor changes go through the morph
        if (k === 'a') { genTo(v); return true; }
        if (k === 'A3.attractor') { VP.A3.attractor = v; if (VP.a === 'A.3') genTo('A.3', true); return true; }
        return false;
      },
      touched() { if (S) S.state(); },
    },
    init() { S = build(core, VP, keep, pipeline, custom); },
    update(t, a) { if (S) S.update(t, a); },
    render(r, target) { if (S) S.render(r, target); },
    resize(w, h, W, H, pr) { if (S) S.resize(w, h, W, H, pr); },
    onTrig(e) { if (S) S.trig(e); },
    onSeq(e) { if (S && !e.stream) S.seq(e); },
    onDrone() {}, onSection() {}, onKey(k) { if (k === 'c' && S) S.cut(); },
    cut() { if (S) S.cut(); },
    orient(axis, deg) { keep.q.premultiply(new THREE.Quaternion().setFromAxisAngle(AXES[axis], deg * Math.PI / 180)); if (S) S.applyOrient(); },
    resetOrient() { keep.q.identity(); if (S) S.applyOrient(); },
    reset() {
      VP.preset = 'LiDAR_Surface'; VP.a = 'A.1'; Object.assign(VP.b, PRESETS.LiDAR_Surface.b);
      keep.cur = 0; keep.q.identity();
      if (S) { S.applyOrient(); S.sources(); S.state(); } core.syncUI();
    },
    async onDrop(files) {   // into the shared library, then a morph (or a cut) brings it in
      if (loading) return;
      const imgs = files.filter(isImage), meshes = files.filter(f => !isImage(f));
      loading = true;
      try {
        let e;
        if (meshes.length) {
          const t0 = performance.now();
          const r = await loadMeshFiles(meshes, { note: core.note, stage: (m, s) => core.dropUI('busy', m, s) });
          e = Library.addMesh(r);
          core.note(`/load  ${r.name} ${((performance.now() - t0) / 1000).toFixed(1)}s`);
        }
        for (const f of imgs) { e = Library.addImage(await readImage(f), f.name); core.note(`/load  image ${f.name} → A.2`); }
        core.dropUI(null);
        core.rebuildUI();
        if (e) { if (S) S.morphTo(e.id, !core.P.morph.onLoad); else { keep.cur = e.id; VP.a = e.kind === 'image' ? 'A.2' : VP.a === 'A.3' ? 'A.1' : VP.a; } }
        if (custom()) VP.preset = 'custom';
      } catch (err) {
        console.error(err);
        const m = String(err && err.message || err);
        core.note('! load: ' + m); core.dropUI('busy', 'COULD NOT LOAD', m); setTimeout(() => core.dropUI(null), 2600);
      }
      loading = false;
      core.syncUI();
    },
    dispose() { if (S) S.dispose(); S = null; },
  };
  return mod;
}

/* ── 3D simplex noise (Gustavson), used for the curl field ─────────── */
const PERM = new Uint8Array(512);
{ const p = Array.from({ length: 256 }, (_, i) => i); for (let i = 255; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) PERM[i] = p[i & 255]; }
const G3 = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1];
function snoise(x, y, z) {
  const F = 1 / 3, G = 1 / 6, s = (x + y + z) * F;
  const i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s), t = (i + j + k) * G;
  const x0 = x - i + t, y0 = y - j + t, z0 = z - k + t;
  let i1, j1, k1, i2, j2, k2;
  if (x0 >= y0) { if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; } else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; } else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; } }
  else { if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; } else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; } else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; } }
  const ii = i & 255, jj = j & 255, kk = k & 255;
  let n = 0;
  const c = (dx, dy, dz, gi) => { let tt = .6 - dx * dx - dy * dy - dz * dz; if (tt < 0) return 0; tt *= tt; const g = (gi % 12) * 3; return tt * tt * (G3[g] * dx + G3[g + 1] * dy + G3[g + 2] * dz); };
  n += c(x0, y0, z0, PERM[ii + PERM[jj + PERM[kk]]]);
  n += c(x0 - i1 + G, y0 - j1 + G, z0 - k1 + G, PERM[ii + i1 + PERM[jj + j1 + PERM[kk + k1]]]);
  n += c(x0 - i2 + 2 * G, y0 - j2 + 2 * G, z0 - k2 + 2 * G, PERM[ii + i2 + PERM[jj + j2 + PERM[kk + k2]]]);
  n += c(x0 - 1 + 3 * G, y0 - 1 + 3 * G, z0 - 1 + 3 * G, PERM[ii + 1 + PERM[jj + 1 + PERM[kk + 1]]]);
  return 32 * n;
}
const CV = [0, 0, 0];
function curl(x, y, z) {   // curl of a 3-component noise potential, central differences
  const e = .1, i2 = 1 / (2 * e);
  const ax = (X, Y, Z) => snoise(X, Y, Z), ay = (X, Y, Z) => snoise(X + 31.4, Y - 12.7, Z + 7.3), az = (X, Y, Z) => snoise(X - 19.1, Y + 41.9, Z - 3.7);
  const dzdy = (az(x, y + e, z) - az(x, y - e, z)) * i2, dydz = (ay(x, y, z + e) - ay(x, y, z - e)) * i2;
  const dxdz = (ax(x, y, z + e) - ax(x, y, z - e)) * i2, dzdx = (az(x + e, y, z) - az(x - e, y, z)) * i2;
  const dydx = (ay(x + e, y, z) - ay(x - e, y, z)) * i2, dxdy = (ax(x, y + e, z) - ax(x, y - e, z)) * i2;
  CV[0] = dzdy - dydz; CV[1] = dxdz - dzdx; CV[2] = dydx - dxdy; return CV;
}

/* ── A.1 Poisson-disk surface sampling ─────────────────────────────── */
// area-weighted candidates on the triangles, then dart-throwing elimination on a hash grid
function sampleSurface(geo, target, r, out) {
  const P = geo.attributes.position.array, I = geo.index ? geo.index.array : null;
  if (!I) {   // point cloud: thin it with the same elimination
    const n = P.length / 3, m = Math.min(n, target * 4), cand = new Float32Array(m * 3);
    for (let i = 0; i < m; i++) { const o = ((rand() * n) | 0) * 3; cand[i * 3] = P[o]; cand[i * 3 + 1] = P[o + 1]; cand[i * 3 + 2] = P[o + 2]; }
    return eliminate(cand, m, target, r, out);
  }
  const T = I.length / 3;
  let cdf = geo.userData.cdf;
  if (!cdf) {   // cached per source
    cdf = new Float64Array(T); let s = 0;
    for (let t = 0; t < T; t++) {
      const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      s += .5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); cdf[t] = s;
    }
    geo.userData.cdf = cdf;
  }
  const total = cdf[T - 1], m = Math.min(200000, target * 4), cand = new Float32Array(m * 3);
  for (let i = 0; i < m; i++) {
    const u = rand() * total; let lo = 0, hi = T - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
    const a = I[lo * 3] * 3, b = I[lo * 3 + 1] * 3, c = I[lo * 3 + 2] * 3;
    let s = rand(), t = rand(); if (s + t > 1) { s = 1 - s; t = 1 - t; }
    for (let k = 0; k < 3; k++) cand[i * 3 + k] = P[a + k] + (P[b + k] - P[a + k]) * s + (P[c + k] - P[a + k]) * t;
  }
  return eliminate(cand, m, target, r, out);
}
function eliminate(cand, m, target, r, out) {
  const cs = r, inv = 1 / cs, map = new Map(), r2 = r * r; let n = 0;
  const key = (x, y, z) => (x + 512) * 1048576 + (y + 512) * 1024 + (z + 512);
  for (let i = 0; i < m && n < target; i++) {
    const x = cand[i * 3], y = cand[i * 3 + 1], z = cand[i * 3 + 2];
    const gx = Math.floor(x * inv), gy = Math.floor(y * inv), gz = Math.floor(z * inv);
    let ok = true;
    for (let dx = -1; dx <= 1 && ok; dx++) for (let dy = -1; dy <= 1 && ok; dy++) for (let dz = -1; dz <= 1 && ok; dz++) {
      const cell = map.get(key(gx + dx, gy + dy, gz + dz)); if (!cell) continue;
      for (const j of cell) { const ex = out[j * 3] - x, ey = out[j * 3 + 1] - y, ez = out[j * 3 + 2] - z; if (ex * ex + ey * ey + ez * ez < r2) { ok = false; break; } }
    }
    if (!ok) continue;
    out[n * 3] = x; out[n * 3 + 1] = y; out[n * 3 + 2] = z;
    const kk = key(gx, gy, gz), cell = map.get(kk); if (cell) cell.push(n); else map.set(kk, [n]);
    n++;
  }
  return n;
}

/* ── A.2 depth map of the procedural bust (front orthographic z-buffer) ── */
function bustDepth(geo) {
  const w = 150, h = 150, x0 = -1.1, x1 = 1.1, y0 = -1.28, y1 = .92, Z = new Float32Array(w * h).fill(-Infinity);
  const P = geo.attributes.position.array;
  for (let i = 0; i < P.length; i += 3) {
    const cx = Math.floor((P[i] - x0) / (x1 - x0) * w), cy = Math.floor((y1 - P[i + 1]) / (y1 - y0) * h);
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
    const o = cy * w + cx; if (P[i + 2] > Z[o]) Z[o] = P[i + 2];
  }
  for (let pass = 0; pass < 2; pass++) {   // close pinholes between vertices
    const Z2 = Z.slice();
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const o = y * w + x; if (Z[o] > -Infinity) continue;
      let s = 0, c = 0; for (const d of [-1, 1, -w, w]) if (Z[o + d] > -Infinity) { s += Z[o + d]; c++; }
      if (c >= 3) Z2[o] = s / c;
    }
    Z.set(Z2);
  }
  let mn = Infinity, mx = -Infinity; for (const z of Z) if (z > -Infinity) { if (z < mn) mn = z; if (z > mx) mx = z; }
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = Z[i] > -Infinity ? .12 + .88 * (Z[i] - mn) / (mx - mn || 1) : 0;
  return { w, h, L, depth: mx - mn, aspect: (x1 - x0) / (y1 - y0) };
}

/* ── A.3 attractors (RK4) ──────────────────────────────────────────── */
const ATTR = {
  Lorenz: { f: (p, s, o) => { o[0] = s * (p[1] - p[0]); o[1] = p[0] * (28 - p[2]) - p[1]; o[2] = p[0] * p[1] - 8 / 3 * p[2]; }, k: v => v, dt: 1, seed: [.1, 0, 20], size: 45 },
  Halvorsen: { f: (p, a, o) => { o[0] = -a * p[0] - 4 * p[1] - 4 * p[2] - p[1] * p[1]; o[1] = -a * p[1] - 4 * p[2] - 4 * p[0] - p[2] * p[2]; o[2] = -a * p[2] - 4 * p[0] - 4 * p[1] - p[0] * p[0]; }, k: v => clamp(.14 * v, 1, 3), dt: 1, seed: [-1.48, -1.51, 2.04], size: 18 },
  Thomas: { f: (p, b, o) => { o[0] = Math.sin(p[1]) - b * p[0]; o[1] = Math.sin(p[2]) - b * p[1]; o[2] = Math.sin(p[0]) - b * p[2]; }, k: v => clamp(.0208 * v, .05, .33), dt: 8, seed: [.1, 0, 0], size: 7 },
};
function rk4(A, c, p, h) {
  const k1 = [0, 0, 0], k2 = [0, 0, 0], k3 = [0, 0, 0], k4 = [0, 0, 0], q = [0, 0, 0];
  A.f(p, c, k1); for (let i = 0; i < 3; i++) q[i] = p[i] + k1[i] * h / 2;
  A.f(q, c, k2); for (let i = 0; i < 3; i++) q[i] = p[i] + k2[i] * h / 2;
  A.f(q, c, k3); for (let i = 0; i < 3; i++) q[i] = p[i] + k3[i] * h;
  A.f(q, c, k4); for (let i = 0; i < 3; i++) p[i] += h / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
}

/* ── B: spatial hash grid, KNN, hull, Kruskal ─────────────────────── */
function makeGrid(lp, n) {
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = lp[i * 3 + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
  const ext = [0, 1, 2].map(k => Math.max(1e-4, mx[k] - mn[k]));
  // cell ≈ mean spacing, assuming points spread on a surface-ish set
  let cs = Math.sqrt((ext[0] * ext[1] + ext[1] * ext[2] + ext[0] * ext[2]) * 2 / Math.max(1, n)) * 1.4;
  cs = Math.max(cs, Math.max(...ext) / 64);
  const D = ext.map(e => Math.max(1, Math.ceil(e / cs)));
  const cellOf = i => { const x = Math.min(D[0] - 1, ((lp[i * 3] - mn[0]) / cs) | 0), y = Math.min(D[1] - 1, ((lp[i * 3 + 1] - mn[1]) / cs) | 0), z = Math.min(D[2] - 1, ((lp[i * 3 + 2] - mn[2]) / cs) | 0); return (z * D[1] + y) * D[0] + x; };
  const C = D[0] * D[1] * D[2], start = new Int32Array(C + 1), cell = new Int32Array(n), items = new Int32Array(n);
  for (let i = 0; i < n; i++) { cell[i] = cellOf(i); start[cell[i] + 1]++; }
  for (let c = 0; c < C; c++) start[c + 1] += start[c];
  const fill = start.slice(0, C); for (let i = 0; i < n; i++) items[fill[cell[i]]++] = i;
  // visit points in the cells within ring rr of point i (or of position x,y,z)
  function around(x, y, z, rr, fn) {
    const gx = Math.floor((x - mn[0]) / cs), gy = Math.floor((y - mn[1]) / cs), gz = Math.floor((z - mn[2]) / cs);
    for (let dz = -rr; dz <= rr; dz++) { const cz = gz + dz; if (cz < 0 || cz >= D[2]) continue;
      for (let dy = -rr; dy <= rr; dy++) { const cy = gy + dy; if (cy < 0 || cy >= D[1]) continue;
        for (let dx = -rr; dx <= rr; dx++) { const cx = gx + dx; if (cx < 0 || cx >= D[0]) continue;
          const c = (cz * D[1] + cy) * D[0] + cx; for (let s = start[c]; s < start[c + 1]; s++) fn(items[s]); } } }
  }
  return { cs, around, D };
}
function knn(lp, n, G, k, cb) {   // cb(i, j, d2) for each of the k nearest j of i
  const bi = new Int32Array(k), bd = new Float64Array(k);
  for (let i = 0; i < n; i++) {
    const x = lp[i * 3], y = lp[i * 3 + 1], z = lp[i * 3 + 2];
    let found = 0;
    for (let rr = 1; rr <= 3; rr++) {
      found = 0; bd.fill(Infinity);
      G.around(x, y, z, rr, j => {
        if (j === i) return;
        const dx = lp[j * 3] - x, dy = lp[j * 3 + 1] - y, dz = lp[j * 3 + 2] - z, d = dx * dx + dy * dy + dz * dz;
        if (d >= bd[k - 1]) return;
        let p = k - 1; while (p > 0 && bd[p - 1] > d) { bd[p] = bd[p - 1]; bi[p] = bi[p - 1]; p--; }
        bd[p] = d; bi[p] = j; if (found < k) found++;
      });
      if (found >= k && Math.sqrt(bd[k - 1]) <= rr * G.cs) break;   // the true k-th lies inside the searched ring
    }
    for (let m = 0; m < found; m++) cb(i, bi[m], bd[m]);
  }
}
function nearestTo(lp, G, x, y, z, skipA, skipB) {
  let best = -1, bd = Infinity;
  for (let rr = 1; rr <= 3 && best < 0; rr++) G.around(x, y, z, rr, j => {
    if (j === skipA || j === skipB) return;
    const dx = lp[j * 3] - x, dy = lp[j * 3 + 1] - y, dz = lp[j * 3 + 2] - z, d = dx * dx + dy * dy + dz * dz;
    if (d < bd) { bd = d; best = j; }
  });
  return best;
}

/* ── scene ─────────────────────────────────────────────────────────── */
const PT_VS = /* glsl */`
attribute vec3 aR; attribute float aI;
uniform float uSize, uKick, uTime, uTrail, uHead, uCnt, uScan, uScanOn;
varying float vA; varying float vRed;
void main(){
  vec3 p = position + (aR - .5) * uKick * .09;
  float age = uTrail > .5 ? mod(uHead - 1. - aI + uCnt, uCnt) / uCnt : 0.;
  vA = (1. - age * .92);
  float band = uScanOn * exp(-pow((position.y - uScan) * 22., 2.));
  vRed = band;
  vec4 mv = modelViewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = uSize * (1. + band * 1.4) * (1. - age * .5);
}`;
const PT_FS = /* glsl */`
uniform float uFlash; varying float vA; varying float vRed;
void main(){
  vec2 c = gl_PointCoord - .5; if (dot(c, c) > .25) discard;
  vec3 col = mix(vec3(.92 + .08 * uFlash), vec3(1., .102, .102), clamp(vRed, 0., 1.));
  gl_FragColor = vec4(col * vA, 1.);
}`;
const LN_VS = /* glsl */`
attribute vec4 aC;
uniform float uPulse;
varying vec3 vC; varying float vP;
void main(){
  vC = aC.rgb;
  vP = uPulse < 0. ? 0. : exp(-pow((aC.a - uPulse) * 22., 2.));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
}`;
const LN_FS = /* glsl */`
uniform float uAlpha, uFlash; varying vec3 vC; varying float vP;
void main(){
  vec3 c = vC * uAlpha * (1. + uFlash) + vec3(1., .102, .102) * vP * 1.3;
  gl_FragColor = vec4(c, 1.);
}`;

function build(core, VP, keep, pipeline, custom) {
  const P = core.P;
  let time = 0, dt = 0;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(34, 1, .05, 100);
  const group = new THREE.Group(); scene.add(group);
  const orient = new THREE.Group(); group.add(orient);
  const inner = new THREE.Group(); orient.add(inner);   // per-generator normalisation (attractors)
  // surgical grid + axes + box
  const grid = new THREE.GridHelper(6, 30, 0x3a3a3a, 0x1c1c1c); grid.position.y = -1.3; scene.add(grid);
  const axPos = new Float32Array([0, 0, 0, .5, 0, 0, 0, 0, 0, 0, .5, 0, 0, 0, 0, 0, 0, .5]);
  const axCol = new Float32Array([1, .1, .1, 1, .1, .1, .7, .7, .7, .7, .7, .7, .4, .4, .4, .4, .4, .4]);
  const axg = new THREE.BufferGeometry(); axg.setAttribute('position', new THREE.BufferAttribute(axPos, 3)); axg.setAttribute('color', new THREE.BufferAttribute(axCol, 3));
  const axes = new THREE.LineSegments(axg, new THREE.LineBasicMaterial({ vertexColors: true })); axes.position.set(-2.6, -1.3, -2.6); scene.add(axes);
  const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2.6, 2.6, 2.6)), new THREE.LineBasicMaterial({ color: 0x262626 }));
  scene.add(box);

  // points: one preallocated buffer, drawRange = live count
  const pos = new Float32Array(MAX_PTS * 3), aR = new Float32Array(MAX_PTS * 3), aI = new Float32Array(MAX_PTS);
  for (let i = 0; i < MAX_PTS; i++) { aI[i] = i; aR[i * 3] = rand(); aR[i * 3 + 1] = rand(); aR[i * 3 + 2] = rand(); }
  const pg = new THREE.BufferGeometry();
  const pAttr = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
  pg.setAttribute('position', pAttr); pg.setAttribute('aR', new THREE.BufferAttribute(aR, 3)); pg.setAttribute('aI', new THREE.BufferAttribute(aI, 1));
  pg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 50);
  const pU = { uSize: { value: 2 * core.PR }, uKick: { value: 0 }, uTime: { value: 0 }, uTrail: { value: 0 }, uHead: { value: 0 }, uCnt: { value: 1 }, uScan: { value: 9 }, uScanOn: { value: 0 }, uFlash: { value: 0 } };
  const pts = new THREE.Points(pg, new THREE.ShaderMaterial({ uniforms: pU, vertexShader: PT_VS, fragmentShader: PT_FS, depthTest: false, blending: THREE.AdditiveBlending, transparent: true }));
  pts.frustumCulled = false; inner.add(pts);

  // link layers: index pairs (into pos) + per-vertex colour/phase, positions refreshed each frame
  function linkLayer(max, alpha) {
    const ps = new Float32Array(max * 6), cs = new Float32Array(max * 8), ij = new Uint32Array(max * 2);
    const g = new THREE.BufferGeometry();
    const pa = new THREE.BufferAttribute(ps, 3).setUsage(THREE.DynamicDrawUsage), ca = new THREE.BufferAttribute(cs, 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', pa); g.setAttribute('aC', ca); g.setDrawRange(0, 0);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 50);
    const U = { uAlpha: { value: alpha }, uFlash: { value: 0 }, uPulse: { value: -1 } };
    const mesh = new THREE.LineSegments(g, new THREE.ShaderMaterial({ uniforms: U, vertexShader: LN_VS, fragmentShader: LN_FS, depthTest: false, blending: THREE.AdditiveBlending, transparent: true }));
    mesh.frustumCulled = false; inner.add(mesh);
    const L = { mesh, ps, cs, ij, pa, ca, U, n: 0, max, cut2: Infinity,
      set(i, a, b, r, gg, bb, ph) { if (L.n >= max) return; const o = L.n; ij[o * 2] = a; ij[o * 2 + 1] = b; for (let v = 0; v < 2; v++) { cs[o * 8 + v * 4] = r; cs[o * 8 + v * 4 + 1] = gg; cs[o * 8 + v * 4 + 2] = bb; cs[o * 8 + v * 4 + 3] = ph; } L.n++; },
      phase(o, pa0, pb0) { cs[o * 8 + 3] = pa0; cs[o * 8 + 7] = pb0; },
      sync() {   // copy current point positions into the segment buffer
        for (let o = 0; o < L.n; o++) {
          const a = ij[o * 2] * 3, b = ij[o * 2 + 1] * 3, q = o * 6;
          const dx = pos[a] - pos[b], dy = pos[a + 1] - pos[b + 1], dz = pos[a + 2] - pos[b + 2];
          const k = dx * dx + dy * dy + dz * dz > L.cut2 ? a : b;   // a point respawned since the rebuild: collapse its stale link
          ps[q] = pos[a]; ps[q + 1] = pos[a + 1]; ps[q + 2] = pos[a + 2]; ps[q + 3] = pos[k]; ps[q + 4] = pos[k + 1]; ps[q + 5] = pos[k + 2];
        }
        g.setDrawRange(0, L.n * 2); pa.needsUpdate = true;
      },
    };
    return L;
  }
  const LK = linkLayer(MAX_KNN, .26), LH = linkLayer(MAX_HULL, .5), LM = linkLayer(MAX_MST, .55);

  // HUD overlay (DOM), removed on dispose
  const hud = document.createElement('div'); hud.id = 'v3hud';
  hud.innerHTML = '<div class="h1">v3 :: topo_lab — <b>LIVE</b></div><div class="h2"></div><div class="h3"></div><div class="h4"></div>';
  document.body.appendChild(hud);

  /* generator state */
  const G = { n: 0, dirty: true, linkDirty: true, tGen: -9, tLink: -9, ms: 0, kick: 0, flash: 0, seq: 0, hullFlash: 0, pulseT: -9, scanT: -9,
    sig: '', attr: null, ap: [0, 0, 0], head: 0, filled: 0, visc: 0, life: new Float32Array(CURL_N), seedN: 0, seed: null, norm: { c: new THREE.Vector3(), s: 1, tc: new THREE.Vector3(), ts: 1 }, lastA: '' };
  function meshSrc(id = keep.cur) {   // geometry of a library source (an image gives its luma point cloud)
    if (!Library.entries.some(e => e.id === id)) id = 0;
    let r = keep.geo.get(id);
    if (!r) { r = entryGeometry(Library.get(id)); keep.geo.set(id, r); }
    return r.g;
  }
  function sources() { G.seed = null; G.sig = ''; G.lastA = ''; }
  const sigOf = A => A === 'A.1' ? `1:${keep.cur}:${VP.A1.surface_density}:${VP.A1.min_radius}` : `2:${keep.cur}:${VP.A2.z_extrusion}:${VP.A2.luma_culling}`;

  /* MORPH: every point travels from the current cloud to what the target generator makes of a library source */
  const MO = { on: false, t: 0, to: 0, a: 'A.1', nFrom: 0, nTo: 0, from: new Float32Array(MAX_PTS * 3), dst: new Float32Array(MAX_PTS * 3), d: new Float32Array(MAX_PTS), r: new Float32Array(MAX_PTS) };
  for (let i = 0; i < MAX_PTS; i++) MO.r[i] = rand();
  const MW = .5;
  const A3S = { raw: new Float32Array(MAX_PTS * 3), n: 0 };
  function snapA3(out) {   // a full trail of the attractor, normalised into the box (the morph target)
    resetA3();
    const A = ATTR[G.attr], c = A.k(VP.A3.sigma_rho), h = VP.A3.dt_step * A.dt, T = Math.min(MAX_PTS, VP.A3.trail_length | 0);
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < T; i++) { rk4(A, c, G.ap, h); for (let k = 0; k < 3; k++) { const v = G.ap[k]; A3S.raw[i * 3 + k] = v; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; } }
    G.norm.tc.set((mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2);
    G.norm.ts = 2.1 / Math.max(.45 * A.size, mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
    for (let i = 0; i < T; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = (A3S.raw[i * 3 + k] - G.norm.tc.getComponent(k)) * G.norm.ts;
    A3S.n = T; return T;
  }
  const genMorph = a => morphTo(keep.cur, false, a);
  function morphTo(id, instant, gen) {
    if (!Library.entries.some(e => e.id === id)) id = 0;
    const e = Library.get(id);
    const tg = gen || (e.kind === 'image' ? 'A.2' : VP.a === 'A.3' ? 'A.1' : VP.a);   // the generator that will run on the target
    // start: the cloud on screen, in normalised space
    let n = G.n;
    if (MO.on) { stepMorph(true); n = MO.nTo; }
    const s = VP.a === 'A.3' && !MO.on && G.norm.s > 0 ? G.norm.s : 1, c = VP.a === 'A.3' && !MO.on ? G.norm.c : null;
    const from = new Float32Array(Math.max(1, n) * 3);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) from[i * 3 + k] = c ? (pos[i * 3 + k] - c.getComponent(k)) * s : pos[i * 3 + k];
    keep.cur = id;
    const prevA = VP.a; VP.a = tg;
    const tmp = new Float32Array(MAX_PTS * 3);
    const nTo = tg === 'A.1' ? genA1(tmp, id) : tg === 'A.2' ? genA2(tmp, id) : tg === 'A.3' ? snapA3(tmp) : sampleSurface(meshSrc(id), CURL_N, .012, tmp);
    if (custom()) VP.preset = 'custom';
    if (instant || core.P.morph.time < .21 || n < 2) { MO.on = false; pos.set(tmp.subarray(0, nTo * 3)); finishMorph(tg, nTo); return; }
    MO.from.set(sortY(from, n)); MO.nFrom = n;
    MO.dst.set(tg === 'A.3' ? tmp.subarray(0, nTo * 3) : sortY(tmp, nTo)); MO.nTo = nTo;   // the trail keeps its order (it is a curve)
    let x0 = Infinity, x1 = -Infinity; for (let i = 0; i < nTo; i++) { x0 = Math.min(x0, MO.dst[i * 3]); x1 = Math.max(x1, MO.dst[i * 3]); }
    const dir = rand() < .5;
    for (let i = 0; i < nTo; i++) { const u = (MO.dst[i * 3] - x0) / (x1 - x0 || 1); MO.d[i] = clamp((dir ? u : 1 - u) * .8 + rand() * .2, 0, 1); }
    MO.on = true; MO.t = 0; MO.to = id; MO.a = tg;
    pU.uTrail.value = 0; inner.position.set(0, 0, 0); inner.scale.setScalar(1);
    core.glitch(.5 + .5 * core.P.morph.stretch);
    state(); core.syncUI();
  }
  function stepMorph(freeze) {
    if (!freeze) MO.t = Math.min(1, MO.t + dt / Math.max(.2, core.P.morph.time));
    const st = core.P.morph.stretch, F = MO.from, D = MO.dst, nf = MO.nFrom;
    for (let i = 0; i < MO.nTo; i++) {
      const l = clamp((MO.t - MO.d[i] * (1 - MW)) / MW, 0, 1), e = l * l * (3 - 2 * l), m = Math.sin(Math.PI * l);
      const j = Math.min(nf - 1, Math.floor(i * nf / MO.nTo)) * 3, o = i * 3;
      pos[o] = F[j] + (D[o] - F[j]) * e + (MO.r[i] - .5) * m * st * 2.6;
      pos[o + 1] = F[j + 1] + (D[o + 1] - F[j + 1]) * e;
      pos[o + 2] = F[j + 2] + (D[o + 2] - F[j + 2]) * e;
    }
    G.n = MO.nTo; pAttr.needsUpdate = true;
    if (!freeze && MO.t >= 1) { pos.set(D.subarray(0, MO.nTo * 3)); MO.on = false; finishMorph(MO.a, MO.nTo); }
    G.flash = Math.max(G.flash, .15 * Math.sin(Math.PI * MO.t));
  }
  function finishMorph(tg, nTo) {
    VP.a = tg; G.n = nTo; G.lastA = tg; pU.uTrail.value = 0; pAttr.needsUpdate = true;
    inner.position.set(0, 0, 0); inner.scale.setScalar(1);
    if (tg === 'A.3') {   // carry on integrating from the end of the snapshot trail, in raw coordinates
      pos.set(A3S.raw.subarray(0, A3S.n * 3)); G.n = G.filled = A3S.n; G.head = 0;
      G.norm.s = G.norm.ts; G.norm.c.copy(G.norm.tc);
      inner.scale.setScalar(G.norm.s); inner.position.copy(G.norm.c).multiplyScalar(-G.norm.s);
      pU.uTrail.value = 1; pU.uHead.value = 0; pU.uCnt.value = A3S.n;
    } else { G.attr = null; G.norm.s = 0; }
    if (tg === 'A.4') seedA4(true); else if (tg !== 'A.3') { G.sig = sigOf(tg); G.dirty = false; }
    G.linkDirty = true;
    if (custom()) VP.preset = 'custom';
    state(); core.syncUI();
  }
  const morphStatus = () => MO.on ? `${Math.round(MO.t * 100)}% → ${MO.a} ${A_GEN[MO.a].name} · ${Library.get(MO.to).name}` : `${VP.a} · ${Library.get(keep.cur).name}`;
  function genA1(out = pos, id = keep.cur) {
    const target = Math.round(lerp(400, 12000, VP.A1.surface_density));
    return sampleSurface(meshSrc(id), Math.min(MAX_PTS, target), VP.A1.min_radius, out);
  }
  function genA2(out = pos, id = keep.cur) {
    const e = Library.get(id), img = e.kind === 'image';
    let d = img ? e.img : null;
    if (!d) { const g = meshSrc(id); if (!g.userData.depth) g.userData.depth = bustDepth(g); d = g.userData.depth; }
    const asp = d.aspect || d.w / d.h, W = asp >= 1 ? 2.2 : 2.2 * asp, H = asp >= 1 ? 2.2 / asp : 2.2;
    const zr = (d.depth || 1) * VP.A2.z_extrusion, cull = VP.A2.luma_culling;
    let cnt = 0; for (let i = 0; i < d.L.length; i++) if (d.L[i] > cull) cnt++;
    const stride = Math.max(1, Math.ceil(cnt / MAX_PTS)); let n = 0, c = 0;
    for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) {
      const l = d.L[y * d.w + x]; if (l <= cull) continue;
      if ((c++ % stride) || n >= MAX_PTS) continue;
      out[n * 3] = (x / (d.w - 1) - .5) * W; out[n * 3 + 1] = (.5 - y / (d.h - 1)) * H - (img ? .19 : .08); out[n * 3 + 2] = (l - .5) * zr;
      n++;
    }
    return n;
  }
  function resetA3() {
    G.attr = VP.A3.attractor; const A = ATTR[G.attr]; G.ap = [...A.seed]; G.head = 0; G.filled = 0;
    const c = A.k(VP.A3.sigma_rho); for (let i = 0; i < 3000; i++) rk4(A, c, G.ap, VP.A3.dt_step * A.dt);   // burn-in onto the attractor
    G.norm.s = 0;
  }
  function stepA3() {
    const A = ATTR[G.attr], c = A.k(VP.A3.sigma_rho), h = VP.A3.dt_step * A.dt, T = Math.min(MAX_PTS, VP.A3.trail_length | 0);
    if (G.head >= T) G.head = 0;
    const per = clamp(Math.round(T / 240), 3, 90);
    for (let s = 0; s < per; s++) {
      rk4(A, c, G.ap, h);
      if (!isFinite(G.ap[0] + G.ap[1] + G.ap[2]) || Math.abs(G.ap[0]) + Math.abs(G.ap[1]) + Math.abs(G.ap[2]) > 1e4) G.ap = [...A.seed];
      const o = G.head * 3; pos[o] = G.ap[0]; pos[o + 1] = G.ap[1]; pos[o + 2] = G.ap[2];
      G.head = (G.head + 1) % T; G.filled = Math.min(T, G.filled + 1);
    }
    G.n = G.filled;
    pU.uTrail.value = 1; pU.uHead.value = G.head; pU.uCnt.value = Math.max(1, G.filled);
  }
  function normA3() {   // smooth auto-fit of the trail into the 2.2 box
    if (G.n < 10) return;
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < G.n; i++) for (let k = 0; k < 3; k++) { const v = pos[i * 3 + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    G.norm.tc.set((mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2);
    G.norm.ts = 2.1 / Math.max(.45 * ATTR[G.attr].size, mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);   // never zoom past ~2× the attractor's usual size
    if (G.norm.s === 0) { G.norm.s = G.norm.ts; G.norm.c.copy(G.norm.tc); }
  }
  function seedA4(keepPos) {
    G.seed = new Float32Array(MAX_PTS * 3); G.seedN = sampleSurface(meshSrc(), 8000, .012, G.seed);
    for (let i = 0; i < CURL_N; i++) { if (keepPos) G.life[i] = lerp(1.2, 3.6, rand()) * rand(); else spawn(i, rand()); }
    G.n = CURL_N;
  }
  function spawn(i, lifePhase) {
    const s = ((rand() * G.seedN) | 0) * 3; pos[i * 3] = G.seed[s]; pos[i * 3 + 1] = G.seed[s + 1]; pos[i * 3 + 2] = G.seed[s + 2];
    G.life[i] = lerp(1.2, 3.6, rand()) * (lifePhase == null ? 1 : lifePhase);
  }
  function stepA4() {
    if (!G.seed) seedA4();
    const f = VP.A4.noise_freq, sp = .11 / (1 + G.visc * 8) * Math.min(dt, .05), drift = time * .07;
    for (let i = 0; i < CURL_N; i++) {
      G.life[i] -= dt;
      const o = i * 3, x = pos[o], y = pos[o + 1], z = pos[o + 2];
      if (G.life[i] <= 0 || x * x + y * y + z * z > 2.4) { spawn(i); continue; }
      const v = curl(x * f, y * f + drift, z * f);
      pos[o] = x + v[0] * sp; pos[o + 1] = y + v[1] * sp; pos[o + 2] = z + v[2] * sp;
    }
    G.n = CURL_N;
  }

  /* links */
  const lp = new Float32Array(LINK_PTS * 3), lIdx = new Int32Array(LINK_PTS), hullV = Array.from({ length: LINK_PTS }, () => new THREE.Vector3());
  const stat = { knn: 0, hull: 0, red: 0, mst: 0, roots: 0 };
  function rebuildLinks() {
    const t0 = performance.now();
    if (VP.b.knn) { LK.n = 0; stat.knn = 0; } if (VP.b.hull) { LH.n = 0; stat.hull = stat.red = 0; } if (VP.b.mst) { LM.n = 0; stat.mst = stat.roots = 0; }   // a switched-off layer keeps its last links while it fades out
    const n = Math.min(G.n, LINK_PTS), stride = G.n / Math.max(1, n);
    for (let i = 0; i < n; i++) { const s = Math.min(G.n - 1, Math.floor(i * stride)); lIdx[i] = s; lp[i * 3] = pos[s * 3]; lp[i * 3 + 1] = pos[s * 3 + 1]; lp[i * 3 + 2] = pos[s * 3 + 2]; }
    if (n >= 4 && (VP.b.knn || VP.b.hull || VP.b.mst)) {
      const Gr = makeGrid(lp, n);
      LK.cut2 = LM.cut2 = LH.cut2 = VP.a === 'A.4' ? (Gr.cs * 4) ** 2 : Infinity;
      // B.1 KNN
      if (VP.b.knn) {
        const k = VP.B1.k_neighbors | 0, seen = new Set();
        knn(lp, n, Gr, k, (i, j) => { const a = Math.min(i, j), b = Math.max(i, j), key = a * LINK_PTS + b; if (seen.has(key)) return; seen.add(key); LK.set(0, lIdx[a], lIdx[b], 1, 1, 1, -1); });
        stat.knn = LK.n;
      }
      // B.3 Kruskal on the k-nearest graph
      if (VP.b.mst) {
        const ea = [], eb = [], ed = [], seen = new Set();
        knn(lp, n, Gr, 6, (i, j, d) => { const a = Math.min(i, j), b = Math.max(i, j), key = a * LINK_PTS + b; if (seen.has(key)) return; seen.add(key); ea.push(a); eb.push(b); ed.push(d); });
        const order = Array.from(ed.keys()).sort((x, y) => ed[x] - ed[y]);
        const par = new Int32Array(n).map((_, i) => i), find = x => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
        const us = VP.a === 'A.3' && G.norm.s > 0 ? 1 / G.norm.s : 1, maxd2 = (VP.B3.max_branch_dist * us) ** 2, adj = Array.from({ length: n }, () => []), tree = [];
        for (const e of order) {
          if (ed[e] > maxd2) break;
          const ra = find(ea[e]), rb = find(eb[e]); if (ra === rb) continue;
          par[ra] = rb; tree.push(e); adj[ea[e]].push(eb[e]); adj[eb[e]].push(ea[e]);
        }
        // roots = lowest point of each component; tree distance from the root → pulse phase
        const root = new Map(); for (let i = 0; i < n; i++) { if (!adj[i].length) continue; const r = find(i), cur = root.get(r); if (cur === undefined || lp[i * 3 + 1] < lp[cur * 3 + 1]) root.set(r, i); }
        const dist = new Float32Array(n).fill(-1); let dmax = 1e-6;
        for (const r of root.values()) {
          dist[r] = 0; const st = [r];
          while (st.length) { const u = st.pop(); for (const v of adj[u]) if (dist[v] < 0) { dist[v] = dist[u] + Math.hypot(lp[u * 3] - lp[v * 3], lp[u * 3 + 1] - lp[v * 3 + 1], lp[u * 3 + 2] - lp[v * 3 + 2]); if (dist[v] > dmax) dmax = dist[v]; st.push(v); } }
        }
        for (const e of tree) { LM.set(0, lIdx[ea[e]], lIdx[eb[e]], 1, 1, 1, 0); LM.phase(LM.n - 1, dist[ea[e]] / dmax, dist[eb[e]] / dmax); }
        stat.mst = LM.n; stat.roots = root.size;
      }
      // B.2 convex hull, carved concave by alpha, red tension edges
      if (VP.b.hull) {
        for (let i = 0; i < n; i++) { hullV[i].set(lp[i * 3], lp[i * 3 + 1], lp[i * 3 + 2]); hullV[i].userData = i; }
        let edges = [];
        try {
          const h = new ConvexHull().setFromPoints(hullV.slice(0, n)), seen = new Set();
          for (const f of h.faces) { let e = f.edge; do { const a = e.tail().point.userData, b = e.head().point.userData, lo = Math.min(a, b), hi = Math.max(a, b), key = lo * LINK_PTS + hi; if (!seen.has(key)) { seen.add(key); edges.push([lo, hi]); } e = e.next; } while (e !== f.edge); }
        } catch (err) { edges = []; }
        const len = ([a, b]) => Math.hypot(lp[a * 3] - lp[b * 3], lp[a * 3 + 1] - lp[b * 3 + 1], lp[a * 3 + 2] - lp[b * 3 + 2]);
        let maxL = 0; for (const e of edges) maxL = Math.max(maxL, len(e));
        const T = lerp(Gr.cs * 1.5, maxL * 1.001, VP.B2.hull_alpha);
        if (VP.B2.hull_alpha < .999) {   // pull long edges inwards through the point nearest their midpoint
          const out = [], carve = (a, b, depth) => {
            const L = len([a, b]);
            if (L <= T || depth >= 6 || out.length > MAX_HULL) { out.push([a, b]); return; }
            const c = nearestTo(lp, Gr, (lp[a * 3] + lp[b * 3]) / 2, (lp[a * 3 + 1] + lp[b * 3 + 1]) / 2, (lp[a * 3 + 2] + lp[b * 3 + 2]) / 2, a, b);
            if (c < 0) { out.push([a, b]); return; }
            carve(a, c, depth + 1); carve(c, b, depth + 1);
          };
          for (const [a, b] of edges) carve(a, b, 0);
          const seen = new Set(); edges = out.filter(([a, b]) => { if (a === b) return false; const key = Math.min(a, b) * LINK_PTS + Math.max(a, b); if (seen.has(key)) return false; seen.add(key); return true; });
        }
        edges.sort((x, y) => len(y) - len(x));
        const red = Math.min(edges.length, VP.B2.red_tension_edges | 0);
        edges.forEach(([a, b], i) => i < red ? LH.set(0, lIdx[a], lIdx[b], RED[0] * 1.6, RED[1] * 1.6, RED[2] * 1.6, -1) : LH.set(0, lIdx[a], lIdx[b], .62, .62, .62, -1));
        stat.hull = LH.n; stat.red = red;
      }
    }
    LK.sync(); LH.sync(); LM.sync();
    G.ms = performance.now() - t0; G.linkDirty = false; G.tLink = time;
  }

  function state() {
    G.linkDirty = true;
    hud.querySelector('.h2').textContent = 'ACTIVE_PIPELINE: ' + pipeline();
    const a = VP.a, p = a === 'A.1' ? VP.A1 : a === 'A.2' ? VP.A2 : a === 'A.3' ? VP.A3 : VP.A4;
    const fmt = o => Object.entries(o).map(([k, v]) => `${k}=${typeof v === 'number' ? +v.toFixed(3) : v}`).join(' ');
    const links = [VP.b.knn && `k=${VP.B1.k_neighbors}`, VP.b.hull && `alpha=${VP.B2.hull_alpha} red=${VP.B2.red_tension_edges}`, VP.b.mst && `max_branch=${VP.B3.max_branch_dist}${VP.B3.root_pulse_sync ? ' root_pulse' : ''}`].filter(Boolean);
    hud.querySelector('.h3').textContent = `preset ${VP.preset} · ${a} ${fmt(p)}${links.length ? ' · ' + links.join(' · ') : ''}`;
  }
  function hudLine(addr, e) { hud.querySelector('.h4').textContent = `${addr}  ${e.intensity.toFixed(2)}  ${e.pan < -.3 ? 'L' : e.pan > .3 ? 'R' : 'C'}   ·   ${stats()}`; }
  function trig(e) {
    G.flash = Math.max(G.flash, Math.max(.4, e.intensity));
    G.kick = Math.max(G.kick, e.intensity * (VP.a === 'A.2' ? .6 : 1));
    G.hullFlash = Math.max(G.hullFlash, e.intensity);
    if (VP.B3.root_pulse_sync) G.pulseT = time;
    if (VP.a === 'A.3' && G.attr) { const s = ATTR[G.attr] === ATTR.Lorenz ? 4 : ATTR[G.attr] === ATTR.Halvorsen ? .8 : .4; for (let k = 0; k < 3; k++) G.ap[k] += (rand() - .5) * s * e.intensity; }
    if (VP.a === 'A.4') G.visc = Math.min(1.5, G.visc + VP.A4.viscosity_trig * e.intensity * 1.6);
    hudLine('/trig', e);
    if (e.accent && P.camCut) cut();
  }
  function seq(e) {
    G.flash = Math.max(G.flash, .5 * e.intensity); G.seq = 1;
    if (VP.a === 'A.2' && time - G.scanT > .9) G.scanT = time;
    hudLine('/seq', e);
  }
  const CAM = { th: .7, el: .32, r: 5.6, spd: .05, tCut: -9 };
  function cut() { if (time - CAM.tCut < .7) return; CAM.th = rand() * 6.28; CAM.el = pick([.05, .3, .6, 1.1]); CAM.r = pick([3.8, 5.6, 7.5]); CAM.tCut = time; }
  function applyOrient() { orient.quaternion.copy(keep.q); }
  const stats = () => `${fmtK(G.n)} pts${VP.b.knn ? ` · knn ${fmtK(stat.knn)}` : ''}${VP.b.hull ? ` · hull ${fmtK(stat.hull)} (${stat.red} red)` : ''}${VP.b.mst ? ` · mst ${fmtK(stat.mst)} / ${stat.roots} root${stat.roots > 1 ? 's' : ''}` : ''} · ${G.ms.toFixed(1)} ms`;

  function update(t, a) {
    dt = a.dt; time = t;
    G.flash *= Math.exp(-dt / .12); G.seq *= Math.exp(-dt / .08); G.kick *= Math.exp(-dt / .1); G.hullFlash *= Math.exp(-dt / .25); G.visc *= Math.exp(-dt / .7);
    // generators
    const A = VP.a, dynamic = MO.on || A === 'A.3' || A === 'A.4';
    if (MO.on) stepMorph(); else {
    if (A !== G.lastA) {   // generator switch: reset the per-generator state
      G.lastA = A; G.dirty = true; G.sig = ''; pU.uTrail.value = 0; G.attr = null; G.norm.s = 0;
      if (A === 'A.4') G.seed = null;
    }
    if (A === 'A.1' || A === 'A.2') {
      const sig = sigOf(A);
      if (sig !== G.sig) { G.sig = sig; G.dirty = true; }
      if (G.dirty && time - G.tGen > .08) { G.n = (A === 'A.1' ? genA1 : genA2)(); G.dirty = false; G.tGen = time; G.linkDirty = true; pAttr.needsUpdate = true; }
      inner.position.set(0, 0, 0); inner.scale.setScalar(1);
    } else if (A === 'A.3') {
      if (G.attr !== VP.A3.attractor) resetA3();
      if (G.head >= (VP.A3.trail_length | 0)) { G.head = 0; G.filled = Math.min(G.filled, VP.A3.trail_length | 0); }
      stepA3(); pAttr.needsUpdate = true; G.dirty = false;
      if (time - G.tGen > .3 || G.norm.s === 0) { normA3(); G.tGen = time; }
      const k = 1 - Math.exp(-dt / .6); G.norm.s += (G.norm.ts - G.norm.s) * k; G.norm.c.lerp(G.norm.tc, k);
      inner.scale.setScalar(G.norm.s); inner.position.copy(G.norm.c).multiplyScalar(-G.norm.s);
    } else {
      stepA4(); pAttr.needsUpdate = true; G.dirty = false;
      inner.position.set(0, 0, 0); inner.scale.setScalar(1);
    }
    }
    if (G.linkDirty && time - G.tLink > .08 || dynamic && time - G.tLink > .25) rebuildLinks();
    else if (dynamic) { LK.sync(); LH.sync(); LM.sync(); }
    pg.setDrawRange(0, G.n);
    // uniforms
    pU.uKick.value = G.kick / (A === 'A.3' && G.norm.s > 0 ? G.norm.s : 1); pU.uTime.value = t; pU.uFlash.value = G.flash;
    pU.uScanOn.value = A === 'A.2' && t - G.scanT < .9 ? 1 : 0; pU.uScan.value = 1.15 - (t - G.scanT) / .9 * 2.4;
    LK.U.uFlash.value = G.seq * 1.2 + G.flash * .4;
    LH.U.uFlash.value = G.hullFlash * 1.5;
    LM.U.uFlash.value = G.seq * .6;
    LM.U.uPulse.value = VP.B3.root_pulse_sync ? (t - G.pulseT < 1.1 ? (t - G.pulseT) / .9 : -1) : ((t * .5) % 1.4) - .1;
    // layers
    const Ly = VP.layers;
    grid.visible = axes.visible = box.visible = Ly.grid;
    pts.visible = Ly.points;
    const ft = core.P.morph.fx ? Math.max(.2, core.P.morph.time * .5) : 0;
    for (const [L, k, base] of [[LK, 'knn', .26], [LH, 'hull', .5], [LM, 'mst', .55]]) {   // links fade in / out
      const tgt = VP.b[k] ? 1 : 0; L.f = L.f == null ? tgt : ft ? L.f + clamp(tgt - L.f, -dt / ft, dt / ft) : tgt;
      if (!tgt && L.f <= 0) L.n = 0;
      L.U.uAlpha.value = base * L.f; L.mesh.visible = Ly[k] && L.f > .005;
    }
    hud.style.display = Ly.hud ? '' : 'none';
    hud.style.opacity = .55 + .45 * Math.min(1, G.flash * 1.5);
    hud.classList.toggle('flash', G.flash > .5);
    // camera
    group.rotation.y += dt * .08 * P.spin;
    const N = core.nav; CAM.th += CAM.spd * dt * P.orbit;
    const el = Math.max(-1.5, Math.min(1.5, CAM.el + N.pitch)), th = CAM.th + N.yaw, r = CAM.r * N.zoom, ce = Math.cos(el);
    camera.position.set(Math.sin(th) * ce * r, Math.sin(el) * r, Math.cos(th) * ce * r);
    camera.lookAt(0, 0, 0); camera.translateX(-N.panX * r); camera.translateY(N.panY * r);
  }
  function render(renderer, target) { renderer.setRenderTarget(target); renderer.render(scene, camera); }
  function resize(w, h, W, H, pr) { camera.aspect = w / h; camera.updateProjectionMatrix(); pU.uSize.value = 2 * pr; }
  function dispose() {
    scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    hud.remove();
  }
  applyOrient(); state();
  return { update, render, resize, trig, seq, cut, applyOrient, state, sources, stats, count: () => G.n, dispose,
    morphTo, genMorph, morphTarget: () => MO.on ? MO.to : keep.cur, morphStatus };
}
