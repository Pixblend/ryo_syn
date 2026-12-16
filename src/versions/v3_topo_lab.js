// v3 :: topo_lab — scaffolding stage.
// Point-cloud generators (A) × topology / link algorithms (B), chosen by hand or through presets.
// The algorithms themselves are NOT implemented yet: this module sets up the registry entry, the
// full menu, the internal state (v3State) and a minimal staged scene — surgical grid, reference
// volume, and a HUD naming the active pipeline that flashes on /trig and /seq.
import * as THREE from 'three';
import { rand, pick } from '../util.js';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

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
  // v3State: the single source of truth the future algorithms will read
  const VP = {
    preset: 'LiDAR_Surface', a: 'A.1', b: { ...PRESETS.LiDAR_Surface.b },
    A1: { surface_density: .6, min_radius: .03 },
    A2: { z_extrusion: .5, luma_culling: .15 },
    A3: { attractor: 'Lorenz', sigma_rho: 10, dt_step: .005, trail_length: 2000 },
    A4: { noise_freq: 1.2, viscosity_trig: .4 },
    B1: { k_neighbors: 3 },
    B2: { hull_alpha: .5, red_tension_edges: 6 },
    B3: { max_branch_dist: .4, root_pulse_sync: true },
    layers: { grid: true, volume: true, hud: true },
  };
  const keep = { q: new THREE.Quaternion() };
  let S = null;
  const pipeline = () => {
    const links = Object.keys(B_LINK).filter(k => VP.b[k]).map(k => `${B_LINK[k].id}: ${B_LINK[k].name}`);
    return `[${VP.a}: ${A_GEN[VP.a].name}] -> [${links.length ? links.join(' + ') : 'no link'}]`;
  };
  const custom = () => { const p = PRESETS[VP.preset]; return !p || p.a !== VP.a || Object.keys(B_LINK).some(k => !!p.b[k] !== !!VP.b[k]); };
  const touch = () => { if (custom()) VP.preset = 'custom'; if (S) S.state(); core.syncUI(); };
  const dimA = id => () => VP.a !== id;
  const dimB = k => () => !VP.b[k];
  const placeholder = ' — staged: parameter stored in v3State, algorithm comes next.';
  const R = (obj, key, label, min, max, step, dec, help, dim) => ({ t: 'range', obj, key, label, min, max, step, dec, help: help + placeholder, dim, on: touch });

  const mod = {
    id: 'v3', name: 'topo_lab', tag: 'topo_lab', label: 'v3 :: topo_lab',
    params: VP, accept: [],
    load: { formats: 'none yet (staged)', accept: '', unit: 'points', defaultLabel: 'RESET v3' },
    keys: '',
    state: VP,
    ui: {
      layers: [
        { key: 'grid', label: 'grid', help: 'The surgical reference grid and axes.' },
        { key: 'volume', label: 'reference volume', help: 'The temporary wireframe volume standing in for the future point cloud.' },
        { key: 'hud', label: 'pipeline HUD', help: 'The overlay naming the active pipeline (flashes on /trig and /seq).' },
      ],
      source: [
        { t: 'select', label: 'PRESET_MODE', options: [...Object.keys(PRESETS)], get: () => VP.preset,
          set: v => { const p = PRESETS[v]; VP.preset = v; VP.a = p.a; Object.assign(VP.b, p.b); if (S) S.state(); },
          help: 'Quick pipelines. LiDAR_Surface = A.1 surface sampling + B.1 KNN + B.2 convex hull (galt-like envelope) · Depth_Scan = A.2 depth-map projection + B.3 minimum spanning tree (syn_-like) · Curl_Advection = A.4 curl-noise flow + B.1 classic plexus links. Editing A or B by hand turns the preset into "custom".' },
        { t: 'info', label: 'status', mid: () => VP.preset === 'custom' ? 'custom pipeline' : VP.preset, get: () => 'STAGED',
          help: 'STAGED = menu and state are wired; the generators and link algorithms are the next step.' },
        { t: 'info', label: 'pipeline', mid: pipeline, help: 'ACTIVE_PIPELINE built from sections A and B.' },
      ],
      algo: [
        { t: 'sub', label: 'A :: POINT_GEN' },
        { t: 'select', label: 'generator', options: Object.keys(A_GEN), get: () => VP.a, set: v => { VP.a = v; touch(); },
          help: 'Where the points come from. A.1 surface sampling (mesh / Poisson disk) · A.2 depth-map displacement (RGB-D) · A.3 strange attractors (Lorenz / Halvorsen / Thomas) · A.4 vector fields (curl noise advection).' },
        { t: 'info', label: '', mid: () => A_GEN[VP.a].desc },
        R(VP.A1, 'surface_density', 'A.1 i surface_density', 0, 1, .01, 2, 'Points per unit of surface for the mesh / Poisson-disk sampler.', dimA('A.1')),
        R(VP.A1, 'min_radius', 'A.1 ii min_radius', .005, .2, .005, 3, 'Poisson-disk minimum distance between two samples.', dimA('A.1')),
        R(VP.A2, 'z_extrusion', 'A.2 i z_extrusion', 0, 2, .01, 2, 'Depth extrusion applied to the depth / luma map.', dimA('A.2')),
        R(VP.A2, 'luma_culling', 'A.2 ii luma_culling', 0, 1, .01, 2, 'Pixels darker than this are dropped from the projection.', dimA('A.2')),
        { t: 'select', label: 'A.3 attractor', options: ['Lorenz', 'Halvorsen', 'Thomas'], get: () => VP.A3.attractor, set: v => { VP.A3.attractor = v; touch(); }, dim: dimA('A.3'),
          help: 'Which chaotic system integrates the points.' + placeholder },
        R(VP.A3, 'sigma_rho', 'A.3 i sigma_rho', 1, 40, .1, 1, 'Main coefficient of the attractor (σ / ρ for Lorenz, a for Halvorsen, b for Thomas).', dimA('A.3')),
        R(VP.A3, 'dt_step', 'A.3 ii dt_step', .001, .03, .001, 3, 'Integration time step.', dimA('A.3')),
        R(VP.A3, 'trail_length', 'A.3 iii trail_length', 100, 20000, 100, 0, 'Number of past positions kept as a trail.', dimA('A.3')),
        R(VP.A4, 'noise_freq', 'A.4 i noise_freq', .1, 6, .05, 2, 'Spatial frequency of the curl-noise field.', dimA('A.4')),
        R(VP.A4, 'viscosity_trig', 'A.4 ii viscosity_trig', 0, 1, .01, 2, 'How much each /trig thickens (slows) the flow.', dimA('A.4')),
        { t: 'sub', label: 'B :: TOPO_LINK' },
        { t: 'toggle', obj: VP.b, key: 'knn', label: 'B.1 KNN', hint: 'k-nearest', on: touch, help: 'Link every point to its k nearest neighbours.' + placeholder },
        R(VP.B1, 'k_neighbors', 'B.1 i k_neighbors', 1, 8, 1, 0, 'Number of neighbours linked to each point (1–8).', dimB('knn')),
        { t: 'toggle', obj: VP.b, key: 'hull', label: 'B.2 Delaunay/hull', hint: 'envelope', on: touch, help: 'Delaunay triangulation / convex-hull envelope around the cloud.' + placeholder },
        R(VP.B2, 'hull_alpha', 'B.2 i hull_alpha', 0, 1, .01, 2, 'Alpha of the shape: 0 = tight concave hull, 1 = convex hull.', dimB('hull')),
        R(VP.B2, 'red_tension_edges', 'B.2 ii red_tension_edges', 0, 40, 1, 0, 'Number of hull edges drawn in surgical red.', dimB('hull')),
        { t: 'toggle', obj: VP.b, key: 'mst', label: 'B.3 MST', hint: 'Prim / Kruskal', on: touch, help: 'Minimum spanning tree: one tree reaching every point with the shortest total length.' + placeholder },
        R(VP.B3, 'max_branch_dist', 'B.3 i max_branch_dist', .02, 2, .01, 2, 'Branches longer than this are cut (the tree becomes a forest).', dimB('mst')),
        { t: 'toggle', obj: VP.B3, key: 'root_pulse_sync', label: 'B.3 ii root_pulse_sync', hint: 'pulse from root', on: touch, dim: dimB('mst'),
          help: 'A pulse travels from the root along the tree on every /trig.' + placeholder },
      ],
    },
    info: () => ({ name: 'staged — ' + A_GEN[VP.a].name, count: 0 }),
    init() { S = build(core, VP, keep, pipeline); },
    update(t, a) { if (S) S.update(t, a); },
    render(r, target) { if (S) S.render(r, target); },
    resize(w, h, W, H, pr) { if (S) S.resize(w, h, W, H, pr); },
    onTrig(e) { if (S) S.flash('/trig', e); },
    onSeq(e) { if (S && !e.stream) S.flash('/seq', e); },
    onDrone() {}, onSection() {}, onKey(k) { if (k === 'c' && S) S.cut(); },
    cut() { if (S) S.cut(); },
    orient(axis, deg) { keep.q.premultiply(new THREE.Quaternion().setFromAxisAngle(AXES[axis], deg * Math.PI / 180)); if (S) S.applyOrient(); },
    resetOrient() { keep.q.identity(); if (S) S.applyOrient(); },
    reset() { VP.preset = 'LiDAR_Surface'; VP.a = 'A.1'; Object.assign(VP.b, PRESETS.LiDAR_Surface.b); keep.q.identity(); if (S) { S.applyOrient(); S.state(); } core.syncUI(); },
    onDrop() { core.note('/load  v3 is staged: no loader yet'); },
    dispose() { if (S) S.dispose(); S = null; },
  };
  return mod;
}

function build(core, VP, keep, pipeline) {
  const P = core.P;
  let time = 0, dt = 0;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(34, 1, .05, 100);
  const group = new THREE.Group(); scene.add(group);
  const orient = new THREE.Group(); group.add(orient);
  // surgical grid + axes
  const grid = new THREE.GridHelper(6, 30, 0x3a3a3a, 0x1c1c1c); grid.position.y = -1.1; scene.add(grid);
  const axPos = new Float32Array([0, 0, 0, .5, 0, 0, 0, 0, 0, 0, .5, 0, 0, 0, 0, 0, 0, .5]);
  const axCol = new Float32Array([1, .1, .1, 1, .1, .1, .7, .7, .7, .7, .7, .7, .4, .4, .4, .4, .4, .4]);
  const axg = new THREE.BufferGeometry(); axg.setAttribute('position', new THREE.BufferAttribute(axPos, 3)); axg.setAttribute('color', new THREE.BufferAttribute(axCol, 3));
  const axes = new THREE.LineSegments(axg, new THREE.LineBasicMaterial({ vertexColors: true })); axes.position.set(-2.6, -1.1, -2.6); scene.add(axes);
  // reference volume: a wireframe placeholder for the coming point cloud
  const volGeo = new THREE.IcosahedronGeometry(.9, 2);
  const volMat = new THREE.MeshBasicMaterial({ color: 0x8a8a8a, wireframe: true, transparent: true, opacity: .35 });
  const vol = new THREE.Mesh(volGeo, volMat); orient.add(vol);
  const ptsMat = new THREE.PointsMaterial({ color: 0xffffff, size: 2.2 * core.PR, sizeAttenuation: false });
  const pts = new THREE.Points(volGeo, ptsMat); orient.add(pts);
  const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2.2, 2.2, 2.2)), new THREE.LineBasicMaterial({ color: 0x2c2c2c }));
  scene.add(box);
  // HUD overlay (DOM), removed on dispose
  const hud = document.createElement('div'); hud.id = 'v3hud';
  hud.innerHTML = '<div class="h1">v3 :: topo_lab — <b>STAGED / READY</b></div><div class="h2"></div><div class="h3"></div><div class="h4"></div>';
  document.body.appendChild(hud);
  const fx = { flash: 0, seq: 0, last: '' };
  function state() {
    hud.querySelector('.h2').textContent = 'ACTIVE_PIPELINE: ' + pipeline();
    const a = VP.a, p = a === 'A.1' ? VP.A1 : a === 'A.2' ? VP.A2 : a === 'A.3' ? VP.A3 : VP.A4;
    const fmt = o => Object.entries(o).map(([k, v]) => `${k}=${typeof v === 'number' ? +v.toFixed(3) : v}`).join(' ');
    const links = [VP.b.knn && `k=${VP.B1.k_neighbors}`, VP.b.hull && `alpha=${VP.B2.hull_alpha} red=${VP.B2.red_tension_edges}`, VP.b.mst && `max_branch=${VP.B3.max_branch_dist}${VP.B3.root_pulse_sync ? ' root_pulse' : ''}`].filter(Boolean);
    hud.querySelector('.h3').textContent = `preset ${VP.preset} · ${a} ${fmt(p)}${links.length ? ' · ' + links.join(' · ') : ''}`;
  }
  function flash(addr, e) {
    fx.flash = Math.max(fx.flash, addr === '/trig' ? Math.max(.4, e.intensity) : .5 * e.intensity);
    if (addr === '/seq') fx.seq = 1;
    hud.querySelector('.h4').textContent = `${addr}  ${e.intensity.toFixed(2)}  ${e.pan < -.3 ? 'L' : e.pan > .3 ? 'R' : 'C'}`;
    if (addr === '/trig' && e.accent && P.camCut) cut();
  }
  const CAM = { th: .7, el: .32, r: 5.6, spd: .05, tCut: -9 };
  function cut() { if (time - CAM.tCut < .7) return; CAM.th = rand() * 6.28; CAM.el = pick([.05, .3, .6, 1.1]); CAM.r = pick([3.8, 5.6, 7.5]); CAM.tCut = time; }
  function applyOrient() { orient.quaternion.copy(keep.q); }
  function update(t, a) {
    dt = a.dt; time = t;
    fx.flash *= Math.exp(-dt / .12); fx.seq *= Math.exp(-dt / .08);
    const Ly = VP.layers;
    grid.visible = axes.visible = box.visible = Ly.grid;
    vol.visible = pts.visible = Ly.volume;
    hud.style.display = Ly.hud ? '' : 'none';
    hud.style.opacity = .55 + .45 * Math.min(1, fx.flash * 1.5);
    hud.classList.toggle('flash', fx.flash > .5);
    volMat.opacity = .25 + .6 * fx.flash;
    pts.scale.setScalar(1 + .08 * fx.flash); vol.scale.setScalar(1 + .04 * fx.seq);
    group.rotation.y += dt * .08 * P.spin;
    const N = core.nav; CAM.th += CAM.spd * dt * P.orbit;
    const el = Math.max(-1.5, Math.min(1.5, CAM.el + N.pitch)), th = CAM.th + N.yaw, r = CAM.r * N.zoom, ce = Math.cos(el);
    camera.position.set(Math.sin(th) * ce * r, Math.sin(el) * r, Math.cos(th) * ce * r);
    camera.lookAt(0, 0, 0); camera.translateX(-N.panX * r); camera.translateY(N.panY * r);
  }
  function render(renderer, target) { renderer.setRenderTarget(target); renderer.render(scene, camera); }
  function resize(w, h, W, H, pr) { camera.aspect = w / h; camera.updateProjectionMatrix(); ptsMat.size = 2.2 * pr; }
  function dispose() {
    scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    hud.remove();
  }
  applyOrient(); state();
  return { update, render, resize, flash, cut, applyOrient, state, dispose };
}
