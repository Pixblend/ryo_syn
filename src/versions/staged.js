// Staged version factory: the full panel (presets × algorithm families × parameters) and a minimal
// black-background scene with a status HUD that reacts to /trig and /seq. Used by v4 and v5 while
// their algorithms are not written yet: their state object is ready for the real implementation.
//
// spec = { id, tag, label, title: 'ACTIVE_V4', presetLabel: 'V4_PRESET', scene: 'field' | 'swarm',
//          families: [{ key, label, desc, params: [{ key, label, min, max, step, dec, def, help }] }],
//          presets: { Name: { desc, on: { famKey: bool }, set: { famKey: { param: value } } } } }
import * as THREE from 'three';
import { rand, pick, clamp } from '../util.js';
import { RED } from '../shared.js';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

export function createStaged(core, spec) {
  const F = spec.families, first = Object.keys(spec.presets)[0];
  // the version's state: preset, which families are in the pipeline, every parameter
  const VP = { preset: first, on: {}, layers: { grid: true, points: true, hud: true } };
  for (const f of F) { VP.on[f.key] = false; VP[f.key] = {}; for (const p of f.params) VP[f.key][p.key] = p.def; }
  function applyPreset(name) {
    const p = spec.presets[name]; VP.preset = name;
    for (const f of F) VP.on[f.key] = !!p.on[f.key];
    for (const [fk, vals] of Object.entries(p.set || {})) Object.assign(VP[fk], vals);
  }
  applyPreset(first);
  const keep = { q: new THREE.Quaternion() };
  let S = null;
  const custom = () => { const p = spec.presets[VP.preset]; return !p || F.some(f => !!p.on[f.key] !== VP.on[f.key]); };
  const touch = () => { if (custom()) VP.preset = 'custom'; if (S) S.state(); core.syncUI(); };
  const active = () => F.filter(f => VP.on[f.key]);
  const pipeline = () => {
    const a = active();
    return `[${VP.preset}] -> ${a.length ? a.map(f => `[${f.short}: ${f.params.map(p => p.key).join(' | ')}]`).join(' + ') : '[no family]'}`;
  };

  const algo = [];
  F.forEach((f, n) => {
    algo.push({ t: 'sub', label: `${n + 1} :: ${f.label}` });
    algo.push({ t: 'toggle', obj: VP.on, key: f.key, label: f.short, hint: 'in pipeline', on: touch, help: `${f.desc} Switch the family in or out of the pipeline (placeholder: the algorithm is not written yet, its parameters are ready).` });
    for (const [i, p] of f.params.entries()) algo.push({ t: 'range', obj: VP[f.key], key: p.key, label: `${['i', 'ii', 'iii', 'iv'][i]}: ${p.key}`, min: p.min, max: p.max, step: p.step, dec: p.dec,
      unit: p.unit, help: p.help, dim: () => !VP.on[f.key], on: touch });
  });

  const mod = {
    id: spec.id, name: spec.tag, tag: spec.short || spec.tag, label: spec.label,
    params: VP, state: VP, accept: [],
    load: { formats: '— (no file input yet)', accept: '', unit: 'points', defaultLabel: 'staged field' },
    keys: '',
    ui: {
      layers: [
        { key: 'grid', label: 'grid', help: 'Reference grid, axes and frame.' },
        { key: 'points', label: 'points', help: spec.scene === 'field' ? 'The flat placeholder field (future relief / grains).' : 'The placeholder agents (future swarm / filaments).' },
        { key: 'hud', label: 'status HUD', help: `The overlay naming the active configuration (${spec.title}), flashing on /trig and /seq.` },
      ],
      source: [
        { t: 'select', label: spec.presetLabel, options: Object.keys(spec.presets), get: () => VP.preset,
          set: v => { applyPreset(v); if (S) S.state(); },
          help: Object.entries(spec.presets).map(([k, p]) => `${k}: ${p.desc}`).join(' · ') + ' — editing a family by hand turns it into "custom".' },
        { t: 'info', label: 'status', mid: () => VP.preset === 'custom' ? 'custom configuration' : VP.preset, get: () => 'STAGED / READY',
          help: 'STAGED: the panel and the state are wired, the algorithms come in the next step.' },
        { t: 'info', label: spec.title, mid: pipeline, help: 'Families switched into the pipeline, with their parameters.' },
        { t: 'note', text: 'scaffolding — the algorithms are not implemented yet; the preview only shows the configuration and the /trig /seq pulses' },
      ],
      algo,
    },
    info: () => ({ name: `${VP.preset} (staged)`, count: S ? S.count() : 0 }),
    init() { S = build(core, spec, VP, keep, pipeline, active); },
    update(t, a) { if (S) S.update(t, a); },
    render(r, target) { if (S) S.render(r, target); },
    resize(w, h, W, H, pr) { if (S) S.resize(w, h, pr); },
    onTrig(e) { if (S) S.trig(e); },
    onSeq(e) { if (S && !e.stream) S.seq(e); },
    onDrone() {}, onSection() {}, onKey(k) { if (k === 'c' && S) S.cut(); },
    cut() { if (S) S.cut(); },
    orient(axis, deg) { keep.q.premultiply(new THREE.Quaternion().setFromAxisAngle(AXES[axis], deg * Math.PI / 180)); if (S) S.applyOrient(); },
    resetOrient() { keep.q.identity(); if (S) S.applyOrient(); },
    reset() { applyPreset(first); keep.q.identity(); if (S) { S.applyOrient(); S.state(); } core.syncUI(); },
    async onDrop() {},
    dispose() { if (S) S.dispose(); S = null; },
  };
  return mod;
}

function build(core, spec, VP, keep, pipeline, active) {
  const P = core.P;
  let time = 0;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(34, 1, .05, 100);
  const group = new THREE.Group(); scene.add(group);
  const orient = new THREE.Group(); group.add(orient);
  const grid = new THREE.GridHelper(6, 30, 0x3a3a3a, 0x1c1c1c); grid.position.y = -1.3; scene.add(grid);
  const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2.6, 2.6, 2.6)), new THREE.LineBasicMaterial({ color: 0x262626 })); scene.add(box);

  // placeholder points: a flat field (v4) or a loose shell of agents (v5)
  const N = spec.scene === 'field' ? 96 * 64 : 900;
  const base = new Float32Array(N * 3), pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
  if (spec.scene === 'field') {
    for (let z = 0; z < 64; z++) for (let x = 0; x < 96; x++) { const i = z * 96 + x; base[i * 3] = (x / 95 - .5) * 2.4; base[i * 3 + 1] = -.2; base[i * 3 + 2] = (z / 63 - .5) * 1.6; }
  } else {
    for (let i = 0; i < N; i++) { const u = rand() * 2 - 1, a = rand() * Math.PI * 2, r = .75 + rand() * .25, s = Math.sqrt(1 - u * u); base[i * 3] = r * s * Math.cos(a); base[i * 3 + 1] = r * u; base[i * 3 + 2] = r * s * Math.sin(a); }
  }
  pos.set(base); col.fill(.75);
  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  pg.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
  const pmat = new THREE.PointsMaterial({ size: 2 * core.PR, sizeAttenuation: false, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const pts = new THREE.Points(pg, pmat); orient.add(pts);

  // one reaction each: /trig = an expanding ring (v4) or a radial pulse (v5); /seq = a tracer line (v4) or red sparks (v5)
  const ringG = new THREE.BufferGeometry(), RS = 96, rp = new Float32Array(RS * 3);
  for (let i = 0; i < RS; i++) { const a = i / RS * Math.PI * 2; rp[i * 3] = Math.cos(a); rp[i * 3 + 2] = Math.sin(a); }
  ringG.setAttribute('position', new THREE.BufferAttribute(rp, 3));
  const ringM = new THREE.LineBasicMaterial({ color: new THREE.Color(...RED), transparent: true, opacity: 0, blending: THREE.AdditiveBlending });
  const ring = new THREE.LineLoop(ringG, ringM); ring.position.y = -.2; orient.add(ring);
  const tracer = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-1.2, -.2, 0), new THREE.Vector3(1.2, -.2, 0)]),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending }));
  orient.add(tracer);

  const hud = document.createElement('div'); hud.id = spec.id + 'hud';
  hud.innerHTML = `<div class="h1">${spec.label} — <b>STAGED / READY</b></div><div class="h2"></div><div class="h3"></div><div class="h4"></div>`;
  document.body.appendChild(hud);

  const fx = { flash: 0, ring: 0, ringR: 0, pulse: 0, seq: 0, sparks: [] };
  function state() {
    hud.querySelector('.h2').textContent = `${spec.title}: ${pipeline()}`;
    const a = active();
    hud.querySelector('.h3').textContent = a.length ? a.map(f => `${f.short} ` + f.params.map(p => `${p.key}=${+VP[f.key][p.key].toFixed(3)}`).join(' ')).join(' · ') : 'no family in the pipeline';
  }
  const hudLine = (addr, e) => { hud.querySelector('.h4').textContent = `${addr}  ${e.intensity.toFixed(2)}  ${e.pan < -.3 ? 'L' : e.pan > .3 ? 'R' : 'C'}`; };
  function trig(e) {
    fx.flash = Math.max(fx.flash, Math.max(.4, e.intensity)); fx.pulse = Math.max(fx.pulse, e.intensity);
    fx.ring = 1; fx.ringR = .05; ring.position.x = (rand() - .5) * 1.6; ring.position.z = (rand() - .5) * 1;
    hudLine('/trig', e);
    if (e.accent && P.camCut) cut();
  }
  function seq(e) {
    fx.seq = 1; fx.flash = Math.max(fx.flash, .45 * e.intensity);
    tracer.position.z = (rand() - .5) * 1.5;
    for (let k = 0; k < 6; k++) fx.sparks.push({ i: (rand() * N) | 0, a: 1 });
    if (fx.sparks.length > 60) fx.sparks.splice(0, fx.sparks.length - 60);
    hudLine('/seq', e);
  }
  const CAM = { th: .6, el: .35, r: 5.4, tCut: -9 };
  function cut() { if (time - CAM.tCut < .7) return; CAM.th = rand() * 6.28; CAM.el = pick([.1, .35, .7, 1.1]); CAM.r = pick([3.8, 5.4, 7]); CAM.tCut = time; }
  function applyOrient() { orient.quaternion.copy(keep.q); }

  function update(t, a) {
    const dt = a.dt; time = t;
    const e = s => Math.exp(-dt / s);
    fx.flash *= e(.12); fx.pulse *= e(.18); fx.seq *= e(.2); fx.ring *= e(.6); fx.ringR += dt * 1.6;
    // placeholder motion only: a slow breath (field) or drift (agents), plus the /trig pulse
    for (let i = 0; i < N; i++) {
      const o = i * 3;
      if (spec.scene === 'field') { pos[o + 1] = base[o + 1] + fx.pulse * .05 * Math.sin(base[o] * 9 + t * 6) * Math.max(0, 1 - Math.hypot(base[o] - ring.position.x, base[o + 2] - ring.position.z) / (fx.ringR + .3)); }
      else { const k = 1 + fx.pulse * .12, w = .015 * Math.sin(t * .8 + i); pos[o] = base[o] * k + w; pos[o + 1] = base[o + 1] * k; pos[o + 2] = base[o + 2] * k - w; }
      const c = .55 + .35 * fx.flash; col[o] = col[o + 1] = col[o + 2] = c;
    }
    for (const s of fx.sparks) { s.a *= e(.25); const o = s.i * 3; col[o] = Math.max(col[o], s.a * 1.4); col[o + 1] *= 1 - s.a * .9; col[o + 2] *= 1 - s.a * .9; }
    fx.sparks = fx.sparks.filter(s => s.a > .02);
    pg.attributes.position.needsUpdate = pg.attributes.color.needsUpdate = true;
    ring.scale.setScalar(fx.ringR); ringM.opacity = spec.scene === 'field' ? fx.ring : 0;
    tracer.material.opacity = spec.scene === 'field' ? fx.seq * .9 : 0;
    const Ly = VP.layers;
    grid.visible = box.visible = Ly.grid; pts.visible = Ly.points;
    hud.style.display = Ly.hud ? '' : 'none'; hud.style.opacity = .55 + .45 * Math.min(1, fx.flash * 1.5); hud.classList.toggle('flash', fx.flash > .5);
    group.rotation.y += dt * .06 * P.spin;
    const Nv = core.nav; CAM.th += .05 * dt * P.orbit;
    const el = clamp(CAM.el + Nv.pitch, -1.5, 1.5), th = CAM.th + Nv.yaw, r = CAM.r * Nv.zoom, ce = Math.cos(el);
    camera.position.set(Math.sin(th) * ce * r, Math.sin(el) * r, Math.cos(th) * ce * r);
    camera.lookAt(0, 0, 0); camera.translateX(-Nv.panX * r); camera.translateY(Nv.panY * r);
  }
  function render(renderer, target) { renderer.setRenderTarget(target); renderer.render(scene, camera); }
  function resize(w, h, pr) { camera.aspect = w / h; camera.updateProjectionMatrix(); pmat.size = 2 * pr; }
  function dispose() { scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); hud.remove(); }
  applyOrient(); state();
  return { update, render, resize, trig, seq, cut, applyOrient, state, count: () => N, dispose };
}
