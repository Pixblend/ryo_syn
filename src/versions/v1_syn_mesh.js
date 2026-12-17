// v1 :: syn_mesh_plexus — the original ryo_syn scene, preserved as-is:
// procedural (or loaded) sculpture with noise displacement, contour slices and point scan,
// convex-hull envelope with red tension edges, plexus P / L, 2D slit-scan / spectral stretch post.
import * as THREE from 'three';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { rand, randi, pick, clamp, fmtK, $ } from '../util.js';
import { NOISE, buildBust } from '../shared.js';
import { MESH_EXT, MESH_ACCEPT, loadMeshFiles } from '../loaders/meshLoader.js';
import { Library, IMG_EXT, isImage, readImage, imageSize, entryGeometry, samplePoints, sortY } from '../library.js';

const MODE_NAMES = ['sculpt', 'scan', 'slice', 'mass'];
const MN = 16000;   // morph points

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

export function createV1(core) {
  // version params (persist across hot switches) — audio, look and camera params live in core.P
  const VP = { pNum: 1500, minDist: .06, maxDist: .38, lineCap: 60000, slitStretch: .72, deform: .075, mode: -1, ptDensity: 1, contours: 1, hullPts: 80,
    plexSrc: 'orbit',
    layers: { mesh: true, points: true, image: true, envelope: true, plexus: true, slit: true, slitAlways: false } };
  const keep = { cur: 0, q: new THREE.Quaternion() };   // current library source + orientation survive dispose()
  const curName = () => Library.get(keep.cur).name;
  let S = null, loading = false;
  const clampDist = k => {
    if (k === 'minDist' && VP.minDist > VP.maxDist - .02) VP.maxDist = Math.min(.9, VP.minDist + .02);
    if (k === 'maxDist' && VP.maxDist < VP.minDist + .02) VP.minDist = Math.max(0, VP.maxDist - .02);
    core.syncUI();
  };
  const modeName = () => VP.mode < 0 ? 'auto' : MODE_NAMES[VP.mode];
  const setModeName = v => { VP.mode = v === 'auto' ? -1 : MODE_NAMES.indexOf(v); if (S) S.refreshMode(); };
  const mod = {
    id: 'v1', name: 'syn_mesh_plexus', tag: 'syn_mesh', label: 'v1 :: syn_mesh_plexus',
    params: VP, accept: [...MESH_EXT, ...IMG_EXT],
    load: { formats: '.glb · .gltf (+.bin) · .obj · .ply · .stl · images (png jpg webp…)', accept: MESH_ACCEPT + ',' + IMG_EXT.map(e => '.' + e).join(','), unit: 'vertices', defaultLabel: 'BUST' },
    keys: 'M render mode',
    ui: {
      layers: [
        { key: 'mesh', label: 'mesh', help: 'The sculpture surface (shading + contour lines).' },
        { key: 'points', label: 'points', help: 'The scan points of the source vertices (and the morph cloud during a morph).' },
        { key: 'image', label: 'image', help: 'A dropped image shown in grayscale behind its point cloud (mod.1 :: syn_ style).' },
        { key: 'envelope', label: 'envelope', help: 'The faceted convex-hull envelope, its red tension edges and pins.' },
        { key: 'plexus', label: 'plexus', help: 'The plexus particles and their P / L lines (orbiting, or laid on the subject).' },
        { key: 'slit', label: 'slit-scan fx', soloSet: L => { const on = !L.slitAlways; L.slit = true; L.slitAlways = on; },
          help: 'The 2D post effect: slit-scan, spectral stretch, fracture line, block glitch. Off = the clean 3D image. SOLO = permanent full-frame slit-scan of whatever layers are visible (the slit-scan needs an image to scan).' },
        { key: 'slitAlways', label: 'slit-scan always', solo: false, help: 'Keeps the slit-scan running permanently over the whole frame instead of only during bursts — the image becomes pure slit-scan.' },
      ],
      source: [
        { t: 'select', label: 'render mode', options: ['auto', ...MODE_NAMES], get: modeName, set: setModeName,
          help: 'How the sculpture is drawn. sculpt = shaded surface + contour lines + points · scan = point cloud only · slice = dense thin contour slices · mass = solid shaded mass. auto = changes on every camera cut. Key M cycles.' },
        { t: 'range', key: 'deform', label: 'deform', min: 0, max: .25, step: .005, dec: 3,
          help: 'Amount of animated noise displacement pushed along the surface normals (0 = the raw model, untouched). Impacts add a short extra bump.' },
        { t: 'range', key: 'ptDensity', label: 'points shown', min: 0, max: 1, step: .01, dec: 2,
          help: 'Fraction of the source vertices drawn as scan points (0 = none, 1 = every vertex). Lower it for heavy scans.' },
        { t: 'range', key: 'contours', label: 'contour lines', min: 0, max: 3, step: .05, dec: 2,
          help: 'Density of the horizontal contour lines sliced through the sculpture (multiplier of the render mode default; 0 hides them).' },
        { t: 'range', key: 'hullPts', label: 'envelope points', min: 12, max: 240, step: 4, dec: 0, on: () => S && S.rebuildHull(),
          help: 'Number of points sampled around the surface to build the faceted convex-hull envelope (more = finer facets, more edges).' },
      ],
      algo: [
        { t: 'sub', label: 'plexus  P / L' },
        { t: 'select', key: 'plexSrc', label: 'plexus source', options: ['orbit', 'subject'],
          help: 'orbit = particles orbiting around and through the sculpture · subject = particles laid on the subject itself (mesh surface or image points), so the lines draw its shape, like mod.1 :: syn_ over a photo. A dropped image switches to subject.' },
        { t: 'range', key: 'pNum', label: 'pNum', min: 100, max: 3000, step: 50, dec: 0,
          help: 'Number of plexus particles (orbiting, or laid on the subject).' },
        { t: 'range', key: 'minDist', label: 'minDist', min: 0, max: .4, step: .005, dec: 3, on: () => clampDist('minDist'),
          help: 'Two particles closer than this are NOT linked (keeps tiny clumps from turning white). Impacts shrink it briefly.' },
        { t: 'range', key: 'maxDist', label: 'maxDist', min: .05, max: .9, step: .005, dec: 3, on: () => clampDist('maxDist'),
          help: 'Two particles closer than this (and farther than minDist) are linked by a line. Larger = denser web. Impacts widen it briefly. With plexus source = subject both distances are scaled by 0.32 (the particles sit much closer).' },
        { t: 'range', key: 'lineCap', label: 'max lines', min: 0, max: 60000, step: 500, dec: 0,
          help: 'Hard cap on the number of plexus lines drawn per frame (performance / readability).' },
        { t: 'info', label: 'lNum', id: 'lNum', get: () => S ? S.lNum() : 0, help: 'Lines actually drawn this frame.' },
        { t: 'sub', label: 'slit-scan 2D' },
        { t: 'range', key: 'slitStretch', label: 'slit-scan stretch', min: 0, max: 1, step: .01, dec: 2,
          help: 'During /seq bursts (or while holding S) the image is smeared horizontally from a vertical slit at the centre of the screen: the centre column is repeated and flows out to the edges over time. 0 = no smear, 1 = long streaks, fast flow.' },
      ],
    },
    info: () => ({ name: curName(), count: S ? S.count() : 0 }),
    morph: {
      to(id) { if (S) S.morphTo(id); else keep.cur = id; core.syncUI(); },
      target: () => S ? S.morphTarget() : keep.cur,
      status: () => S ? S.morphStatus() : curName(),
      // effects the cloud can morph into: render modes and the plexus source
      effects: () => [
        ...MODE_NAMES.map((m, i) => ({ label: m, active: () => VP.mode === i, on: () => setModeName(m),
          help: `Morph the render mode into "${m}" (the surface dissolves into points, the contours slide into slices…).` })),
        { label: 'plexus ↔', active: () => VP.plexSrc === 'subject', on: () => { VP.plexSrc = VP.plexSrc === 'subject' ? 'orbit' : 'subject'; },
          help: 'The plexus particles fly from their orbit onto the subject, or take off from it back into orbit.' },
      ],
      cycle() { const i = VP.mode < 0 ? 0 : VP.mode; setModeName(MODE_NAMES[(i + 1) % MODE_NAMES.length]); },
      discrete: ['mode'],   // scenes: the render mode morphs by itself
      setKey(k, v) { if (k === 'mode') { setModeName(v < 0 ? 'auto' : MODE_NAMES[v]); return true; } return false; },
    },
    init() { S = build(core, VP, keep, () => loading); },
    update(t, a) { if (S) S.update(t, a); },
    render(r, target) { if (S) S.render(r, target); },
    resize(w, h, W, H, pr) { if (S) S.resize(w, h, W, H, pr); },
    onTrig(e) { if (S) S.onTrig(e); },
    onSeq(e) { if (S) S.onSeq(e); },
    onDrone(e) { if (S) S.onDrone(e); },
    onSection(e) { if (S) S.onSection(e); },
    onKey(k) {
      if (k === 'm') { const o = ['auto', ...MODE_NAMES]; setModeName(o[(o.indexOf(modeName()) + 1) % o.length]); core.syncUI(); }
      else if (S) S.onKey(k);
    },
    cut() { if (S) S.cut(); },
    orient(axis, deg) { keep.q.premultiply(new THREE.Quaternion().setFromAxisAngle(AXES[axis], deg * Math.PI / 180)); if (S) S.applyOrient(); },
    resetOrient() { keep.q.identity(); if (S) S.applyOrient(); },
    reset() { keep.q.identity(); if (S) { S.applyOrient(); S.morphTo(0, true); } else keep.cur = 0; core.note('/model  procedural bust'); core.syncUI(); },
    async onDrop(files) {   // parsing is GPU-free: the source joins the shared library, then a morph (or a cut) brings it in
      if (loading) return;
      loading = true;
      const t0 = performance.now();
      try {
        const imgs = files.filter(isImage), meshes = files.filter(f => !isImage(f));
        let e;
        if (meshes.length) {
          const r = await loadMeshFiles(meshes, { note: core.note, stage: (m, s) => core.dropUI('busy', m, s) });
          e = Library.addMesh(r);
          const v = r.src.pos.length / 3, t = r.src.idx ? r.src.idx.length / 3 : 0;
          core.note(`/load  ok ${fmtK(v)}v ${r.src.isPts ? 'cloud' : fmtK(t) + 't'} ${((performance.now() - t0) / 1000).toFixed(1)}s`);
        }
        for (const f of imgs) { e = Library.addImage(await readImage(f), f.name); core.note(`/load  image ${f.name}`); }
        if (imgs.length) VP.plexSrc = 'subject';
        core.dropUI(null);
        core.rebuildUI();
        if (e) { if (S) S.morphTo(e.id, !core.P.morph.onLoad); else keep.cur = e.id; }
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

function build(core, VP, keep, isLoading) {
  const P = core.P;
  let PR = core.PR, time = 0, dt = 0;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, .05, 120);
  const subject = new THREE.Group(); subject.position.y = .19; scene.add(subject);
  // orientation pivot at the model centre (local y -0.19): subject (spin) → orient (user rotation) → inner
  const orient = new THREE.Group(); orient.position.y = -.19; subject.add(orient);
  const inner = new THREE.Group(); inner.position.y = .19; orient.add(inner);
  const addRnd = g => { if (!g.attributes.aRnd) { const a = new Float32Array(g.attributes.position.count); for (let i = 0; i < a.length; i++) a[i] = rand(); g.setAttribute('aRnd', new THREE.BufferAttribute(a, 1)); } };

  const bust = buildBust(); addRnd(bust.g);

  const SU = {
    uTime: { value: 0 }, uNoiseAmp: { value: .075 }, uPulse: { value: 0 },
    uSliceAmt: { value: 0 }, uSliceSeed: { value: 0 }, uSliceFreq: { value: 24 },
  };
  const DISPLACE = /* glsl */`
  uniform float uTime,uNoiseAmp,uPulse,uSliceAmt,uSliceSeed,uSliceFreq;
  ${NOISE}
  vec3 displaceP(vec3 p,vec3 n){
    float t=uTime;
    float a=snoise(p*1.25+vec3(0.0,t*0.09,t*0.04));
    float b=snoise(p*3.6+vec3(t*0.17,0.0,-t*0.11))*0.42;
    float c=snoise(p*10.5+vec3(0.0,t*0.7,0.0))*0.1;
    float d=(a+b+c)*uNoiseAmp+uPulse*0.085*snoise(p*6.5+vec3(t*2.7));
    vec3 q=p+n*d;
    float band=floor((q.y+2.0)*uSliceFreq);
    float on=step(h11(band*1.731+uSliceSeed),uSliceAmt*0.6);
    q.x+=on*(h11(band*7.13+uSliceSeed*3.1)-0.5)*0.5;
    q.z+=on*(h11(band*3.77+uSliceSeed*1.3)-0.5)*0.12;
    return q;
  }`;
  const sculptMat = new THREE.ShaderMaterial({
    uniforms: { ...SU, uSurf: { value: 1 }, uContour: { value: 1 }, uCFreq: { value: 26 } },
    vertexShader: DISPLACE + /* glsl */`
      varying vec3 vW; varying vec3 vL;
      void main(){ vec3 q=displaceP(position,normal); vL=q; vec4 w=modelMatrix*vec4(q,1.0); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: /* glsl */`
      uniform float uSurf,uContour,uCFreq,uPulse,uTime;
      varying vec3 vW; varying vec3 vL;
      void main(){
        vec3 N=normalize(cross(dFdx(vW),dFdy(vW)));
        vec3 V=normalize(cameraPosition-vW);
        float rim=pow(1.0-abs(dot(N,V)),3.0);
        float dif=abs(dot(N,normalize(vec3(0.5,0.8,0.35))));
        float shade=uSurf*(0.025+0.09*dif*dif+0.38*rim);
        float cy=vL.y*uCFreq-uTime*0.12; float f=fract(cy); float fw=fwidth(cy);
        float line=1.0-smoothstep(0.0,fw*1.25,min(f,1.0-f));
        float con=line*uContour*(0.22+0.55*rim+0.6*uPulse);
        gl_FragColor=vec4(vec3(shade+con),1.0);
      }`,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const sculpt = new THREE.Mesh(bust.g, sculptMat); inner.add(sculpt);

  const sculptPtsMat = new THREE.ShaderMaterial({
    uniforms: { ...SU, uPts: { value: .25 }, uPx: { value: PR }, uPtSize: { value: 1 }, uDensity: { value: 1 } },
    vertexShader: DISPLACE + /* glsl */`
      uniform float uPts,uPx,uPtSize,uDensity; attribute float aRnd; varying float vA;
      void main(){
        if(aRnd>uDensity){ gl_Position=vec4(2.0,2.0,2.0,1.0); gl_PointSize=0.0; vA=0.0; return; }
        vec3 q=displaceP(position,normal)+normal*0.004;
        vec4 mv=modelViewMatrix*vec4(q,1.0);
        vec3 n=normalize(normalMatrix*normal);
        float rim=1.0-abs(dot(n,normalize(-mv.xyz)));
        vA=uPts*(0.16+0.84*rim*rim)*(1.0+uPulse*0.8);
        gl_PointSize=uPx*uPtSize*(1.0+uPulse*0.6);
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: `varying float vA; void main(){ gl_FragColor=vec4(vec3(vA),1.0); }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const sculptPts = new THREE.Points(bust.g, sculptPtsMat); inner.add(sculptPts);

  const MODES = [
    { surf: 1.0, contour: 1.0, cfreq: 26, pts: .22 },   // sculpt
    { surf: 0.0, contour: 0.0, cfreq: 26, pts: 1.0 },   // scan (point cloud)
    { surf: .28, contour: 1.5, cfreq: 64, pts: .08 },   // slice (thin sections)
    { surf: 1.15, contour: .14, cfreq: 12, pts: 0 },    // mass
  ];
  // the subject geometry currently fed to the ryo_ renderer (procedural bust or a dropped file)
  const MODEL = { g: bust.g, isPts: false, sampler: new MeshSurfaceSampler(sculpt).build() };
  let modeIdx = 0;
  const CM = { ...MODES[0], k: 1, from: { ...MODES[0] }, env: 0 };   // current (interpolated) render mode
  function setMode(i, instant) {
    if (i === modeIdx && CM.k >= 1) return;
    CM.from = { surf: CM.surf, contour: CM.contour, cfreq: CM.cfreq, pts: CM.pts };
    modeIdx = i; CM.k = instant || !core.P.morph.fx ? 1 : 0;
    if (CM.k >= 1) Object.assign(CM, MODES[i]);
    const el = document.getElementById('modeNow'); if (el) el.textContent = MODE_NAMES[i];
  }
  function stepMode(dt) {   // render-mode morph: surface dissolves into points, contours slide into slices…
    if (CM.k < 1) {
      CM.k = Math.min(1, CM.k + dt / Math.max(.2, core.P.morph.time * .6));
      const e = CM.k * CM.k * (3 - 2 * CM.k), m = MODES[modeIdx];
      for (const key of ['surf', 'contour', 'cfreq', 'pts']) CM[key] = CM.from[key] + (m[key] - CM.from[key]) * e;
    }
    CM.env = CM.k < 1 ? Math.sin(Math.PI * CM.k) * core.P.morph.stretch * .6 : 0;
    sculptMat.uniforms.uSurf.value = CM.surf;
  }
  setMode(0, true);
  const _sp = new THREE.Vector3(), _sn = new THREE.Vector3();
  function sampleSurface() {   // area-weighted point + normal on the current subject
    if (MODEL.sampler) { MODEL.sampler.sample(_sp, _sn); return [_sp.clone(), _sn.clone()]; }
    const a = MODEL.g.attributes.position, b = MODEL.g.attributes.normal, i = (rand() * a.count) | 0;
    return [new THREE.Vector3().fromBufferAttribute(a, i), new THREE.Vector3().fromBufferAttribute(b, i)];
  }

  /* ── 3a'. dropped image shown in grayscale behind its cloud ─────────── */
  const imgMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .34, blending: THREE.AdditiveBlending, depthWrite: false });
  const imgPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), imgMat); imgPlane.visible = false; imgPlane.renderOrder = -1; inner.add(imgPlane);
  function setImagePlane(e) {
    if (imgMat.map) { imgMat.map.dispose(); imgMat.map = null; }
    if (!e || e.kind !== 'image') { imgPlane.visible = false; return; }
    const tex = new THREE.CanvasTexture(e.img.canvas); tex.colorSpace = THREE.NoColorSpace; imgMat.map = tex; imgMat.needsUpdate = true;
    const [W, H] = imageSize(e.img); imgPlane.scale.set(W, H, 1); imgPlane.position.set(0, -.19, -.14); imgPlane.visible = true;
  }

  /* ── 3a''. MORPH: a cloud of MN points travels from the current subject to a library source ── */
  const MG = new THREE.BufferGeometry();
  const mA = new Float32Array(MN * 3), mB = new Float32Array(MN * 3), mD = new Float32Array(MN), mR = new Float32Array(MN);
  for (let i = 0; i < MN; i++) mR[i] = rand();
  const mAattr = new THREE.BufferAttribute(mA, 3), mBattr = new THREE.BufferAttribute(mB, 3), mDattr = new THREE.BufferAttribute(mD, 1);
  MG.setAttribute('position', mAattr); MG.setAttribute('aB', mBattr); MG.setAttribute('aD', mDattr); MG.setAttribute('aR', new THREE.BufferAttribute(mR, 1));
  MG.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 20);
  const MW = .5;   // share of the morph time each point travels for (the rest is the sweep)
  const morphMat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uStretch: { value: 0 }, uPx: { value: PR }, uTime: { value: 0 } },
    vertexShader: /* glsl */`
      attribute vec3 aB; attribute float aD, aR; uniform float uT, uStretch, uPx, uTime; varying float vA;
      void main(){
        float l = clamp((uT - aD * ${(1 - MW).toFixed(2)}) / ${MW.toFixed(2)}, 0.0, 1.0), e = l * l * (3.0 - 2.0 * l), m = sin(3.14159 * l);
        vec3 p = mix(position, aB, e);
        float band = floor(p.y * 70.0), hb = fract(sin(band * 12.9898) * 43758.5453);
        p.x += (aR - 0.5) * m * uStretch * (hb < 0.4 ? 3.2 : 0.25);             // thin bands drawn out into horizontal lines
        p += vec3(sin(aR * 91.0 + uTime * 3.0), cos(aR * 53.0 + uTime * 2.3), sin(aR * 37.0 - uTime)) * m * 0.06;
        vA = 0.22 + 0.25 * m;
        vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = uPx * (1.0 + m * 0.5);
      }`,
    fragmentShader: `varying float vA; void main(){ gl_FragColor = vec4(vec3(vA * 0.8), 1.0); }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
  });
  const morphPts = new THREE.Points(MG, morphMat); morphPts.visible = false; morphPts.frustumCulled = false; inner.add(morphPts);
  const MO = { on: false, t: 0, to: keep.cur, next: null, env: 0 };
  const geoCache = new Map();   // library id → { g, isPts } built by this version (disposed with it)
  function geoOf(id) {
    if (id === 0) return { g: bust.g, isPts: false };
    let r = geoCache.get(id);
    if (!r) { r = entryGeometry(Library.get(id)); geoCache.set(id, r); }
    return r;
  }
  function morphAt(i, t) {   // CPU copy of the shader path (no noise), for the plexus and for re-targeting
    const l = clamp((t - mD[i] * (1 - MW)) / MW, 0, 1), e = l * l * (3 - 2 * l), o = i * 3;
    return [mA[o] + (mB[o] - mA[o]) * e, mA[o + 1] + (mB[o + 1] - mA[o + 1]) * e, mA[o + 2] + (mB[o + 2] - mA[o + 2]) * e];
  }
  function morphTo(id, instant) {
    if (!Library.entries.some(e => e.id === id)) id = 0;
    if (!MO.on && id === keep.cur && !instant) return;
    const tgt = geoOf(id);
    if (instant || core.P.morph.time < .21) { if (MO.on) MO.on = false; finishMorph(id, tgt); return; }
    // start points: the current morph state, or the subject on screen
    let A;
    if (MO.on) { A = new Float32Array(MN * 3); for (let i = 0; i < MN; i++) A.set(morphAt(i, MO.t), i * 3); }
    else A = samplePoints(MODEL.g, MN);
    mA.set(sortY(A, MN)); mB.set(sortY(samplePoints(tgt.g, MN), MN));
    let x0 = Infinity, x1 = -Infinity; for (let i = 0; i < MN; i++) { x0 = Math.min(x0, mA[i * 3]); x1 = Math.max(x1, mA[i * 3]); }
    const dir = rand() < .5;   // sweep left → right or right → left, a little ragged
    for (let i = 0; i < MN; i++) { const u = (mA[i * 3] - x0) / (x1 - x0 || 1); mD[i] = clamp((dir ? u : 1 - u) * .8 + rand() * .2, 0, 1); }
    mAattr.needsUpdate = mBattr.needsUpdate = mDattr.needsUpdate = true;
    MO.on = true; MO.t = 0; MO.to = id; keep.cur = id;
    morphPts.visible = true;
    core.glitch(.5 + .5 * core.P.morph.stretch);
    core.syncUI();
  }
  function finishMorph(id, tgt) {
    keep.cur = id; MO.to = id;
    applyModel(tgt.g, tgt.isPts);
    setImagePlane(Library.get(id).kind === 'image' ? Library.get(id) : null);
    morphPts.visible = false; MO.on = false;
    PL.resample();
    core.syncUI();
  }
  const morphStatus = () => MO.on ? `${Math.round(MO.t * 100)}% → ${Library.get(MO.to).name}` : Library.get(keep.cur).name;

  /* ── 3b. Polyhedral envelope (convex hull, red tension edges) ─────── */
  const MAX_HV = 280, MAX_HE = 840, MAX_HF = 560, N_CABLE = 12;
  const RED = [1, .102, .102];
  const Hull = {
    verts: [], edges: [], faces: [], cables: [], flash: new Float32Array(MAX_HF), red: [], jit: new Float32Array(MAX_HV * 3),
    linePos: new Float32Array(MAX_HE * 6), lineCol: new Float32Array(MAX_HE * 6),
    fillPos: new Float32Array(MAX_HF * 9), fillFl: new Float32Array(MAX_HF * 3),
    ptPos: new Float32Array(MAX_HV * 3), cabPos: new Float32Array(N_CABLE * 6),
    env: 0, redEnv: 0,
  };
  {
    const dyn = a => new THREE.BufferAttribute(a, a === Hull.fillFl ? 1 : 3).setUsage(THREE.DynamicDrawUsage);
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', dyn(Hull.linePos)); lg.setAttribute('color', dyn(Hull.lineCol));
    Hull.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    const fg = new THREE.BufferGeometry(); fg.setAttribute('position', dyn(Hull.fillPos)); fg.setAttribute('aFlash', dyn(Hull.fillFl));
    Hull.fill = new THREE.Mesh(fg, new THREE.ShaderMaterial({
      vertexShader: `attribute float aFlash; varying float vF; void main(){ vF=aFlash; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `varying float vF; void main(){ gl_FragColor=vec4(vec3(0.012+vF*0.5),1.0); }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    }));
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', dyn(Hull.ptPos));
    Hull.pts = new THREE.Points(pg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.5 * PR, sizeAttenuation: false }));
    const cg = new THREE.BufferGeometry(); cg.setAttribute('position', dyn(Hull.cabPos));
    Hull.cab = new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: new THREE.Color(...RED) }));
    for (const o of [Hull.fill, Hull.lines, Hull.pts, Hull.cab]) { o.frustumCulled = false; inner.add(o); }
  }
  Hull.build = function () {
    const pts = [], src = [];
    const n = Math.max(8, Math.round(VP.hullPts * (.8 + rand() * .4)));
    while (pts.length < n) {
      const [s, nn] = sampleSurface();
      const off = .08 + rand() ** 1.5 * .22 + (rand() < .07 ? .32 : 0);
      pts.push(s.clone().addScaledVector(nn, off).add(new THREE.Vector3((rand() - .5) * .05, (rand() - .5) * .05, (rand() - .5) * .05)));
      src.push(s);
    }
    const ch = new ConvexHull().setFromPoints(pts);
    const which = new Map(pts.map((p, k) => [p, k])), vmap = new Map();
    const verts = [], faces = [], emap = new Map();
    const vid = p => { let id = vmap.get(p); if (id === undefined) { id = verts.length; vmap.set(p, id); verts.push({ p: p.clone(), s: src[which.get(p)] }); } return id; };
    for (const f of ch.faces) {
      const loop = []; let e = f.edge;
      do { loop.push(vid(e.head().point)); e = e.next; } while (e !== f.edge && loop.length < 16);
      for (let k = 1; k + 1 < loop.length; k++) faces.push([loop[0], loop[k], loop[k + 1]]);
      for (let k = 0; k < loop.length; k++) {
        const a = loop[k], b = loop[(k + 1) % loop.length], key = a < b ? a * 4096 + b : b * 4096 + a;
        if (!emap.has(key)) emap.set(key, [Math.min(a, b), Math.max(a, b)]);
      }
    }
    this.verts = verts.slice(0, MAX_HV); this.faces = faces.slice(0, MAX_HF);
    this.edges = [...emap.values()].filter(([a, b]) => a < MAX_HV && b < MAX_HV).slice(0, MAX_HE);
    // tension: a few long edges + a few random ones in red
    const lens = this.edges.map(([a, b]) => verts[a].p.distanceTo(verts[b].p));
    const thr = [...lens].sort((x, y) => y - x)[Math.min(5, lens.length - 1)];
    this.red = this.edges.map((_, k) => lens[k] >= thr ? 1 : rand() < .05 ? 1 : 0);
    this.cables = Array.from({ length: N_CABLE }, () => randi(0, this.verts.length - 1));
    this.jit.fill(0); this.flash.fill(0);
    this.lines.geometry.setDrawRange(0, this.edges.length * 2);
    this.fill.geometry.setDrawRange(0, this.faces.length * 3);
    this.pts.geometry.setDrawRange(0, this.verts.length);
  };
  Hull.update = function (dt) {
    const V = this.verts, J = this.jit, dj = Math.exp(-dt / .18), df = Math.exp(-dt / .09);
    this.env *= Math.exp(-dt / .2); this.redEnv *= Math.exp(-dt / .3);
    for (let i = 0; i < V.length * 3; i++) J[i] *= dj;
    const vx = i => V[i].p.x + J[i * 3], vy = i => V[i].p.y + J[i * 3 + 1], vz = i => V[i].p.z + J[i * 3 + 2];
    for (let i = 0; i < V.length; i++) { this.ptPos[i * 3] = vx(i); this.ptPos[i * 3 + 1] = vy(i); this.ptPos[i * 3 + 2] = vz(i); }
    const g = .3 + .45 * this.env, rr = .5 + .5 * this.redEnv;
    this.edges.forEach(([a, b], k) => {
      const o = k * 6, L = this.linePos, C = this.lineCol;
      L[o] = vx(a); L[o + 1] = vy(a); L[o + 2] = vz(a); L[o + 3] = vx(b); L[o + 4] = vy(b); L[o + 5] = vz(b);
      const c = this.red[k] ? [RED[0] * rr, RED[1] * rr, RED[2] * rr] : [g, g, g];
      for (let m = 0; m < 2; m++) { C[o + m * 3] = c[0]; C[o + m * 3 + 1] = c[1]; C[o + m * 3 + 2] = c[2]; }
    });
    this.faces.forEach(([a, b, c], k) => {
      const o = k * 9, F = this.fillPos; this.flash[k] *= df;
      F[o] = vx(a); F[o + 1] = vy(a); F[o + 2] = vz(a); F[o + 3] = vx(b); F[o + 4] = vy(b); F[o + 5] = vz(b); F[o + 6] = vx(c); F[o + 7] = vy(c); F[o + 8] = vz(c);
      this.fillFl[k * 3] = this.fillFl[k * 3 + 1] = this.fillFl[k * 3 + 2] = this.flash[k];
    });
    this.cables.forEach((v, k) => {
      const o = k * 6, C = this.cabPos, s = V[v].s;
      C[o] = vx(v); C[o + 1] = vy(v); C[o + 2] = vz(v); C[o + 3] = s.x; C[o + 4] = s.y; C[o + 5] = s.z;
    });
    this.cab.material.color.setRGB(RED[0] * rr, RED[1] * rr, RED[2] * rr);
    for (const o of [this.lines, this.fill, this.pts, this.cab]) for (const k in o.geometry.attributes) o.geometry.attributes[k].needsUpdate = true;
  };
  Hull.hit = function (I) {
    this.env = Math.max(this.env, I);
    const n = 2 + ((I * 12) | 0);
    for (let k = 0; k < n && this.faces.length; k++) this.flash[(rand() * this.faces.length) | 0] = .35 + .65 * I;
  };
  Hull.shake = function (A) {
    for (let i = 0; i < this.verts.length; i++) if (rand() < .35) {
      this.jit[i * 3] += (rand() - .5) * A * .14; this.jit[i * 3 + 1] += (rand() - .5) * A * .05; this.jit[i * 3 + 2] += (rand() - .5) * A * .14;
    }
  };
  Hull.build();

  /* ── 3c. Plexus P / L (style syn_) ─────────────────────────────────── */
  const MAX_P = 3000, MAX_L = 60000, GB = 3.5, GMAX = 60;
  const PL = {
    pos: new Float32Array(MAX_P * 3),
    r: new Float32Array(MAX_P), th: new Float32Array(MAX_P), w: new Float32Array(MAX_P),
    y0: new Float32Array(MAX_P), ay: new Float32Array(MAX_P), fy: new Float32Array(MAX_P), ph: new Float32Array(MAX_P),
    ci: new Float32Array(MAX_P), si: new Float32Array(MAX_P), ca: new Float32Array(MAX_P), sa: new Float32Array(MAX_P),
    ox: new Float32Array(MAX_P), oy: new Float32Array(MAX_P), oz: new Float32Array(MAX_P), red: new Uint8Array(MAX_P),
    cell: new Int32Array(MAX_P), sorted: new Int32Array(MAX_P),
    cnt: new Int32Array(GMAX ** 3), start: new Int32Array(GMAX ** 3 + 1), cur: new Int32Array(GMAX ** 3),
    lPos: new Float32Array(MAX_L * 6), lCol: new Float32Array(MAX_L * 6), lNum: 0,
    base: new Float32Array(MAX_P * 3), mIdx: new Int32Array(MAX_P), blend: VP.plexSrc === 'subject' ? 1 : 0,
  };
  const _m = new THREE.Vector3();
  PL.resample = function () { samplePoints(MODEL.g, MAX_P, this.base); };   // subject mode: particles laid on the subject
  {
    const ringR = [1.25, 1.7, 2.25, 2.9], ringI = [.42, -.3, .18, -.55], ringA = [0, 1.2, 2.4, .7], ringW = [.11, -.08, .06, -.045];
    const col = new Float32Array(MAX_P * 3), size = new Float32Array(MAX_P);
    for (let i = 0; i < MAX_P; i++) {
      const u = rand(); let r, inc, az, y0, ay, w;
      if (u < .58) { r = .85 + Math.sqrt(rand()) * 1.9; inc = (rand() - .5) * .9; az = rand() * 6.283; y0 = (rand() - .5) * 1.9; ay = .05 + rand() * .15; w = (.06 + rand() * .22) * (rand() < .82 ? 1 : -1) / Math.sqrt(r); }
      else if (u < .82) { r = .04 + rand() * .75; inc = (rand() - .5) * .4; az = rand() * 6.283; y0 = (rand() - .5) * 2; ay = .3 + rand() * .6; w = (.1 + rand() * .3) * (rand() < .5 ? 1 : -1); }
      else { const k = i % 4; r = ringR[k] + (rand() - .5) * .03; inc = ringI[k]; az = ringA[k]; y0 = (rand() - .5) * .02; ay = .004; w = ringW[k]; }
      PL.r[i] = r; PL.th[i] = rand() * 6.283; PL.w[i] = w; PL.y0[i] = y0; PL.ay[i] = ay; PL.fy[i] = .1 + rand() * .5; PL.ph[i] = rand() * 6.283;
      PL.ci[i] = Math.cos(inc); PL.si[i] = Math.sin(inc); PL.ca[i] = Math.cos(az); PL.sa[i] = Math.sin(az);
      PL.red[i] = rand() < .018 ? 1 : 0;
      const c = PL.red[i] ? RED : [.92, .92, .92]; col.set(c, i * 3);
      size[i] = PL.red[i] ? 2.2 : .8 + rand() * 1.1;
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(PL.pos, 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('aCol', new THREE.BufferAttribute(col, 3)); pg.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    PL.pointsMat = new THREE.ShaderMaterial({
      uniforms: { uPx: { value: PR }, uPulse: { value: 0 } },
      vertexShader: `attribute vec3 aCol; attribute float aSize; uniform float uPx,uPulse; varying vec3 vC;
        void main(){ vec4 mv=modelViewMatrix*vec4(position,1.0); gl_Position=projectionMatrix*mv;
          gl_PointSize=max(1.0,aSize*uPx*(1.0+uPulse*1.2)*3.4/max(0.6,-mv.z)); vC=aCol; }`,
      fragmentShader: `varying vec3 vC; void main(){ vec2 d=gl_PointCoord-0.5; if(dot(d,d)>0.25) discard; gl_FragColor=vec4(vC,1.0); }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    PL.points = new THREE.Points(pg, PL.pointsMat); PL.points.frustumCulled = false; scene.add(PL.points);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(PL.lPos, 3).setUsage(THREE.DynamicDrawUsage));
    lg.setAttribute('color', new THREE.BufferAttribute(PL.lCol, 3).setUsage(THREE.DynamicDrawUsage));
    PL.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    PL.lines.frustumCulled = false; scene.add(PL.lines);
  }
  PL.kick = function (A, pan, radial) {
    const N = VP.pNum, amp = .04 + .32 * A;
    for (let i = 0; i < N; i++) {
      this.ox[i] += (rand() - .5) * 2 * amp + pan * amp * .6;
      this.oy[i] += (rand() - .5) * 2 * amp * .6;
      this.oz[i] += (rand() - .5) * 2 * amp;
      if (radial) { const p = this.pos, o = i * 3, l = Math.hypot(p[o], p[o + 2]) + 1e-3; this.ox[i] += p[o] / l * amp * 1.4; this.oz[i] += p[o + 2] / l * amp * 1.4; }
    }
  };
  PL.update = function (dt, t, minD, maxD, quant, qs, bright) {
    const lineCap = Math.min(MAX_L, VP.lineCap);
    const N = VP.pNum, p = this.pos, dec = Math.exp(-dt / .32), B = this.blend, onSubj = B > .001;
    if (onSubj) inner.updateWorldMatrix(true, false);
    const M = inner.matrixWorld;
    for (let i = 0; i < N; i++) {
      // orbit ↔ subject: each particle leaves at its own moment (stagger), then flies along a smoothstep
      const bl = B >= .999 ? 1 : B <= .001 ? 0 : clamp((B - this.ph[i] / 6.2832 * .5) / .5, 0, 1), be = bl * bl * (3 - 2 * bl);
      let sx = 0, sy = 0, sz = 0;
      if (be > 0) {   // laid on the subject (or on the morph cloud mid-flight), breathing slightly
        const k = (i * 7919) % (MO.on ? MN : MAX_P);
        let x, y, z;
        if (MO.on) [x, y, z] = morphAt(k, MO.t); else { x = this.base[k * 3]; y = this.base[k * 3 + 1]; z = this.base[k * 3 + 2]; }
        const ph = this.ph[i];
        _m.set(x + .012 * Math.sin(t * .7 + ph), y + .012 * Math.sin(t * .53 + ph * 1.7), z + .012 * Math.cos(t * .61 + ph)).applyMatrix4(M);
        sx = _m.x; sy = _m.y; sz = _m.z;
      }
      const th = (this.th[i] += this.w[i] * dt), r = this.r[i];
      let X = sx, Y = sy, Z = sz;
      if (be < 1) {
        const lx = r * Math.cos(th), lz = r * Math.sin(th), ly = this.y0[i] + this.ay[i] * Math.sin(t * this.fy[i] + this.ph[i]);
        const y1 = ly * this.ci[i] - lz * this.si[i], z1 = ly * this.si[i] + lz * this.ci[i];
        const ox = lx * this.ca[i] + z1 * this.sa[i], oy = y1, oz = -lx * this.sa[i] + z1 * this.ca[i];
        const lift = Math.sin(Math.PI * be) * .35;   // arc out a little while flying
        X = ox + (sx - ox) * be; Y = oy + (sy - oy) * be + lift * (this.ph[i] > 3.14 ? 1 : -1) * .5; Z = oz + (sz - oz) * be + lift;
      }
      this.ox[i] *= dec; this.oy[i] *= dec; this.oz[i] *= dec;
      X += this.ox[i]; Y += this.oy[i]; Z += this.oz[i];
      if (quant > .002) { X += (Math.round(X / qs) * qs - X) * quant; Y += (Math.round(Y / qs) * qs - Y) * quant; Z += (Math.round(Z / qs) * qs - Z) * quant; }
      p[i * 3] = X; p[i * 3 + 1] = Y; p[i * 3 + 2] = Z;
    }
    this.points.geometry.setDrawRange(0, N);
    const pa = this.points.geometry.attributes.position; pa.clearUpdateRanges(); pa.addUpdateRange(0, N * 3); pa.needsUpdate = true;

    // uniform spatial grid (cell ≥ maxDist) → neighbours in 27 cells
    const n = Math.max(1, Math.min(GMAX, Math.floor(2 * GB / Math.max(maxD, 1e-3)))), cs = 2 * GB / n, nn = n * n * n;
    const cnt = this.cnt, st = this.start, cur = this.cur, cell = this.cell, sorted = this.sorted;
    cnt.fill(0, 0, nn);
    for (let i = 0; i < N; i++) {
      const cx = clamp(((p[i * 3] + GB) / cs) | 0, 0, n - 1), cy = clamp(((p[i * 3 + 1] + GB) / cs) | 0, 0, n - 1), cz = clamp(((p[i * 3 + 2] + GB) / cs) | 0, 0, n - 1);
      const c = cx + n * (cy + n * cz); cell[i] = c; cnt[c]++;
    }
    st[0] = 0; for (let c = 0; c < nn; c++) { st[c + 1] = st[c] + cnt[c]; cur[c] = st[c]; }
    for (let i = 0; i < N; i++) sorted[cur[cell[i]]++] = i;

    const min2 = minD * minD, max2 = maxD * maxD, span = Math.max(1e-4, maxD - minD);
    const LP = this.lPos, LC = this.lCol; let L = 0;
    outer: for (let i = 0; i < N; i++) {
      const c = cell[i], cz = (c / (n * n)) | 0, cy = ((c - cz * n * n) / n) | 0, cx = c - n * (cy + n * cz);
      const xi = p[i * 3], yi = p[i * 3 + 1], zi = p[i * 3 + 2], ri = this.red[i];
      for (let dz = -1; dz <= 1; dz++) { const z = cz + dz; if (z < 0 || z >= n) continue;
        for (let dy = -1; dy <= 1; dy++) { const y = cy + dy; if (y < 0 || y >= n) continue;
          for (let dx = -1; dx <= 1; dx++) { const x = cx + dx; if (x < 0 || x >= n) continue;
            const cc = x + n * (y + n * z);
            for (let k = st[cc], e = st[cc + 1]; k < e; k++) {
              const j = sorted[k]; if (j <= i) continue;
              const ddx = p[j * 3] - xi, ddy = p[j * 3 + 1] - yi, ddz = p[j * 3 + 2] - zi, d2 = ddx * ddx + ddy * ddy + ddz * ddz;
              if (d2 < min2 || d2 > max2) continue;
              const a = (1 - (Math.sqrt(d2) - minD) / span) * bright, o = L * 6;
              LP[o] = xi; LP[o + 1] = yi; LP[o + 2] = zi; LP[o + 3] = p[j * 3]; LP[o + 4] = p[j * 3 + 1]; LP[o + 5] = p[j * 3 + 2];
              if (ri || this.red[j]) { LC[o] = LC[o + 3] = a; LC[o + 1] = LC[o + 2] = LC[o + 4] = LC[o + 5] = a * .1; }
              else { LC[o] = LC[o + 1] = LC[o + 2] = LC[o + 3] = LC[o + 4] = LC[o + 5] = a * .62; }
              if (++L >= lineCap) break outer;
            } } } }
    }
    this.lNum = L;
    const g = this.lines.geometry; g.setDrawRange(0, L * 2);
    for (const a of [g.attributes.position, g.attributes.color]) { a.clearUpdateRanges(); a.addUpdateRange(0, L * 6); a.needsUpdate = true; }
  };

  /* ── 3d. Camera: slow orbit + hard cuts ─────────────────────────────── */
  const PRESETS = [
    { r: 6.4, el: .10, fov: 32, ty: -.05, roll: 0 },
    { r: 2.7, el: .06, fov: 26, ty: .58, roll: 0 },
    { r: 5.6, el: 1.32, fov: 30, ty: 0, roll: 0 },
    { r: 4.0, el: -.42, fov: 42, ty: .25, roll: 0 },
    { r: 15, el: 0, fov: 12.5, ty: 0, roll: 0 },
    { r: 4.6, el: 0, fov: 24, ty: .1, roll: 0 },
    { r: 5.0, el: .28, fov: 36, ty: 0, roll: .32 },
    { r: 3.3, el: -.12, fov: 30, ty: -.5, roll: -.18 },
  ];
  const CAM = { pre: PRESETS[0], th: .6, spd: .05, tCut: 0 };
  function camCut(force) {
    if (!force && time - CAM.tCut < .7) return;
    let p; do p = pick(PRESETS); while (p === CAM.pre);
    CAM.pre = p; CAM.th = rand() * Math.PI * 2; CAM.spd = (.03 + rand() * .07) * (rand() < .5 ? -1 : 1); CAM.tCut = time;
    camera.fov = p.fov; camera.updateProjectionMatrix();
    setMode(VP.mode >= 0 ? VP.mode : rand() < .5 ? modeIdx : randi(0, MODES.length - 1), true);   // a cut is a hard edit
  }
  function updateCam(dt) {
    const p = CAM.pre; CAM.th += CAM.spd * dt * P.orbit;
    const N = core.nav, el = Math.max(-1.5, Math.min(1.5, p.el + N.pitch)), th = CAM.th + N.yaw;   // + mouse navigation
    const r = p.r * (1 - .07 * Math.min(1, (time - CAM.tCut) / 14)) * N.zoom, ce = Math.cos(el);
    camera.position.set(Math.sin(th) * ce * r, Math.sin(el) * r + p.ty, Math.cos(th) * ce * r);
    camera.up.set(0, 1, 0); camera.lookAt(0, p.ty, 0); if (p.roll) camera.rotateZ(p.roll);
    camera.translateX(-N.panX * r); camera.translateY(N.panY * r);
  }
  camera.fov = PRESETS[0].fov; camera.updateProjectionMatrix();

  /* ════════════════════════════════════════════════════════════════════
     4. POST-PROCESSING (temporal slit-scan, spectral stretch, stereo
        fracture line, block glitch, strobe inversion)
     ════════════════════════════════════════════════════════════════════ */
  const rtOpt = { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  const rtScene = new THREE.WebGLRenderTarget(4, 4, { samples: 4, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  let rtA = new THREE.WebGLRenderTarget(4, 4, rtOpt), rtB = new THREE.WebGLRenderTarget(4, 4, rtOpt);
  const waveData = new Uint8Array(512 * 4).fill(128);
  const waveTex = new THREE.DataTexture(waveData, 512, 1, THREE.RGBAFormat); waveTex.minFilter = waveTex.magFilter = THREE.LinearFilter; waveTex.needsUpdate = true;
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quadGeo = new THREE.PlaneGeometry(2, 2);
  const QV = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }`;
  const mkPass = (uniforms, fs) => { const m = new THREE.ShaderMaterial({ uniforms, vertexShader: QV, fragmentShader: fs, depthTest: false, depthWrite: false }); const s = new THREE.Scene(), q = new THREE.Mesh(quadGeo, m); q.frustumCulled = false; s.add(q); return { m, s, u: m.uniforms }; };

  // slit-scan: the present centre column is injected in the middle, the past flows out to the edges
  const slit = mkPass({ tScene: { value: null }, tPrev: { value: null }, uSpeed: { value: .006 }, uSlitW: { value: .006 }, uSrc: { value: 0 }, uActive: { value: 0 } }, /* glsl */`
    uniform sampler2D tScene,tPrev; uniform float uSpeed,uSlitW,uSrc,uActive; varying vec2 vUv;
    void main(){
      float dx=vUv.x-0.5;
      vec4 cur=texture2D(tScene,vUv);
      vec4 prev=texture2D(tPrev,vec2(0.5+dx-sign(dx)*uSpeed,vUv.y));
      vec4 slitc=texture2D(tScene,vec2(0.5+dx*uSrc,vUv.y));
      vec4 col=mix(prev,slitc,step(abs(dx),uSlitW));
      gl_FragColor=mix(cur,col,uActive);
    }`);

  const post = mkPass({
    tScene: { value: null }, tSlit: { value: null }, tWave: { value: waveTex }, uRes: { value: new THREE.Vector2(1, 1) },
    uSlitMix: { value: 0 }, uStretch: { value: 0 }, uPan: { value: 0 }, uBandSeed: { value: 0 }, uBandDensity: { value: .6 },
    uGlitch: { value: 0 }, uBlockSeed: { value: 0 }, uRGB: { value: 0 }, uFracture: { value: 0 }, uWaveAmp: { value: .085 },
  }, /* glsl */`
    uniform sampler2D tScene,tSlit,tWave; uniform vec2 uRes;
    uniform float uSlitMix,uStretch,uPan,uBandSeed,uBandDensity,uGlitch,uBlockSeed,uRGB,uFracture,uWaveAmp;
    varying vec2 vUv;
    float h11(float n){return fract(sin(n)*43758.5453123);}
    float h21(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453123);}
    void main(){
      vec2 uv=vUv;
      // block glitch: horizontally displaced rectangles
      if(uGlitch>0.001){
        vec2 grid=vec2(floor(mix(6.0,26.0,h11(uBlockSeed))),floor(mix(10.0,70.0,h11(uBlockSeed+1.3))));
        vec2 cell=floor(uv*grid);
        if(h21(cell+uBlockSeed)<uGlitch*0.16) uv.x+=(h21(cell*1.7+uBlockSeed*2.0)-0.5)*0.12*uGlitch;
      }
      // spectral stretch from the centre, in horizontal bands
      float bands=floor(mix(12.0,110.0,h11(uBandSeed*3.1)));
      float b=floor(uv.y*bands);
      float on=step(h11(b*1.37+uBandSeed*11.7),uBandDensity);
      float dx=uv.x-0.5; float side=dx<0.0?-1.0:1.0;
      float sideW=mix(0.3,1.0,clamp(0.5+0.5*side*uPan,0.0,1.0));
      float amt=clamp(uStretch*on*sideW*(0.55+0.45*h11(b*7.1+uBandSeed)),0.0,1.0);
      vec2 suv=vec2(0.5+dx*(1.0-amt*0.993),uv.y);
      float rs=uRGB*on*side;
      vec3 sc=vec3(texture2D(tScene,suv+vec2(rs,0.0)).r,texture2D(tScene,suv).g,texture2D(tScene,suv-vec2(rs,0.0)).b);
      vec3 sl=texture2D(tSlit,suv).rgb;
      vec3 col=mix(sc,sl,uSlitMix*mix(0.6,1.0,on));
      col*=mix(1.0,0.72+0.56*h11(b+2.2+uBandSeed),on*clamp(uStretch,0.0,1.0)*0.6);
      // vertical fracture line = stereo waveform (L on the left, R on the right)
      float px=(vUv.x-0.5)*uRes.x;
      vec2 w=texture2D(tWave,vec2(vUv.y,0.5)).rg*2.0-1.0;
      float ext=(px<0.0?abs(w.x):abs(w.y))*uWaveAmp*uRes.x;
      float ap=abs(px);
      float core=1.0-smoothstep(0.5,1.5,ap);
      float fill=step(ap,ext)*0.16;
      float edge=(1.0-smoothstep(0.0,1.25,abs(ap-ext)))*step(1.0,ext)*0.85;
      col=mix(col,vec3(1.0),uFracture*max(core,max(fill,edge)));
      // (black/white inversion and monochrome now live in the shared final pass of the core)
      gl_FragColor=vec4(clamp(col,0.0,1.0),1.0);
    }`);


  function resize(w, h, W, H, pr) {
    PR = pr;
    camera.aspect = w / h; camera.updateProjectionMatrix();
    rtScene.setSize(W, H); rtA.setSize(W, H); rtB.setSize(W, H);
    post.u.uRes.value.set(W, H);
    sculptPtsMat.uniforms.uPx.value = PR; PL.pointsMat.uniforms.uPx.value = PR; morphMat.uniforms.uPx.value = PR; Hull.pts.material.size = 2.5 * PR;
  }

  /* ── audio → visual coupling ─────────────────────────────────────── */
  const fx = {
    pulse: 0, seqEnv: 0, streamEnv: 0, slitEnv: 0, slitUntil: 0, distBoost: 0, quant: 0, qs: .25, slice: 0,
    bandSeed: 0, bandDensity: .6, blockSeed: 0, pan: 0, src: 0,
  };
  function onTrig(e) {
    const I = e.intensity, G = P.glitch;
    fx.pulse = Math.max(fx.pulse, I);
    fx.distBoost = Math.max(fx.distBoost, I * (.35 + .65 * G));
    PL.kick(I * (.25 + .75 * G), e.pan, !!e.accent);
    Hull.hit(I);
    if (e.accent) {
      if (P.strobe) core.strobe(randi(1, 3));
      if (P.camCut) camCut(true);
      Hull.build(); Hull.hit(1);
      fx.slice = Math.max(fx.slice, .9 * G); SU.uSliceSeed.value = rand() * 100; SU.uSliceFreq.value = pick([8, 14, 24]);
    } else {
      if (e.src === 'sub' && I > .78 && P.strobe && rand() < .3) core.strobe(1);
      if (e.src === 'sub' && P.camCut && rand() < .07) camCut();
    }
  }
  function onSeq(e) {
    fx.bandSeed = rand() * 1000;
    if (e.stream) { fx.streamEnv = 1; fx.pan = e.pan; return; }
    const G = P.glitch;
    fx.seqEnv = Math.max(fx.seqEnv, e.intensity);
    fx.slitUntil = time + Math.max(.05, e.gap * 1.8);
    if (e.idx === 0) {
      fx.src = pick([0, 0, .05, 1]); fx.bandDensity = .3 + rand() * .62; fx.qs = pick([.16, .22, .3, .45]);
      SU.uSliceFreq.value = pick([10, 18, 32, 64]);
    }
    fx.blockSeed = rand() * 1000; fx.pan = e.pan;
    fx.quant = Math.max(fx.quant, Math.min(1, Math.min(1, e.intensity * 1.25) * G));
    fx.slice = Math.max(fx.slice, e.intensity * G); SU.uSliceSeed.value = rand() * 100;
    PL.kick(e.intensity * G * .3, e.pan, false);
    Hull.shake(e.intensity * G);
  }
  function onDrone(e) { Hull.redEnv = 1; Hull.shake(.25 + (e.len || 0) * 2); }
  function onSection() { if (P.camCut && core.engine.bar > 1) camCut(true); }

  /* ── model: procedural bust or a dropped file ────────────────────── */
  function applyModel(g, isPts) {
    const old = MODEL.g;
    MODEL.g = g; MODEL.isPts = isPts; addRnd(g);
    sculpt.geometry = g; sculptPts.geometry = g; sculpt.visible = !isPts;
    if (old !== bust.g && old !== g && ![...geoCache.values()].some(r => r.g === old)) old.dispose();
    MODEL.sampler = isPts ? null : new MeshSurfaceSampler(sculpt).build();
    sculptPtsMat.uniforms.uPtSize.value = isPts ? 1.6 : 1;
    setMode(isPts && VP.mode < 0 ? 1 : modeIdx, true);
    Hull.build(); Hull.hit(1);
    if (P.strobe) core.strobe(1);
    labels();
  }
  function labels() { core.syncUI(); }
  function rebuildModel() {   // re-apply the current library source (after a version switch)
    const id = Library.entries.some(e => e.id === keep.cur) ? keep.cur : 0;
    const r = geoOf(id); keep.cur = id;
    if (r.g !== MODEL.g) applyModel(r.g, r.isPts);
    setImagePlane(Library.get(id).kind === 'image' ? Library.get(id) : null);
    PL.resample(); applyOrient();
  }
  function applyOrient() { orient.quaternion.copy(keep.q); Hull.hit(.6); }

  function refreshMode() { setMode(VP.mode < 0 ? modeIdx : VP.mode); }
  function rebuildHull() { Hull.build(); Hull.hit(.5); }
  function onKey(k) { if (k === 'c') camCut(true); }

  /* ── per frame ───────────────────────────────────────────────────── */
  function update(t, a) {
    dt = a.dt; time = t;
    if (a.hasWave) {   // live stereo waveform → fracture line texture
      const L = a.waveL, Rr = a.waveR;
      for (let i = 0; i < 512; i++) { waveData[i * 4] = L[i * 2]; waveData[i * 4 + 1] = Rr[i * 2]; }
      waveTex.needsUpdate = true;
    }
    const e = s => Math.exp(-dt / s);
    fx.pulse *= e(.2); fx.seqEnv *= e(.12); fx.streamEnv *= e(.09); fx.distBoost *= e(.16); fx.quant *= e(.14); fx.slice *= e(.1);
    const slitT = VP.layers.slit && (time < fx.slitUntil || core.keys.S || VP.layers.slitAlways) ? 1 : 0;
    if (!VP.layers.slit) fx.streamEnv = 0;
    fx.slitEnv = slitT > fx.slitEnv ? slitT : fx.slitEnv * e(.09);

    // morph
    if (MO.on) {
      MO.t += dt / Math.max(.2, core.P.morph.time);
      if (MO.t >= 1) finishMorph(MO.to, geoOf(MO.to));
    }
    MO.env = MO.on ? Math.sin(Math.PI * Math.min(1, MO.t)) * core.P.morph.stretch : MO.env * e(.15);
    morphMat.uniforms.uT.value = Math.min(1, MO.t); morphMat.uniforms.uStretch.value = core.P.morph.stretch; morphMat.uniforms.uTime.value = time;
    // sculpture
    SU.uTime.value = time; SU.uPulse.value = fx.pulse; SU.uSliceAmt.value = fx.slice; SU.uNoiseAmp.value = VP.deform * (1 + fx.pulse * .4);
    subject.rotation.y += dt * .06 * P.spin;
    stepMode(dt);
    sculptMat.uniforms.uCFreq.value = CM.cfreq * VP.contours;
    sculptMat.uniforms.uContour.value = VP.contours > 0 ? CM.contour : 0;
    sculptPtsMat.uniforms.uDensity.value = VP.ptDensity;
    const Ly = VP.layers;   // isolate elements
    sculpt.visible = Ly.mesh && !MODEL.isPts && !MO.on;
    morphPts.visible = MO.on && Ly.points;
    imgPlane.visible = !!imgMat.map && Ly.image && !MO.on;
    const basePts = MODEL.isPts ? Math.max(.8, CM.pts) : CM.pts;   // a point cloud has no surface: always show the points
    sculptPtsMat.uniforms.uPts.value = Ly.mesh ? basePts : Math.max(basePts, .8);   // points alone: make them readable
    sculptPts.visible = Ly.points && sculptPtsMat.uniforms.uPts.value > 0 && !MO.on;
    for (const o of [Hull.fill, Hull.lines, Hull.pts, Hull.cab]) o.visible = Ly.envelope;
    PL.points.visible = PL.lines.visible = Ly.plexus;
    const sc = 1 + .025 * fx.pulse; Hull.lines.scale.setScalar(sc); Hull.fill.scale.setScalar(sc); Hull.pts.scale.setScalar(sc);

    // plexus
    const fxT = core.P.morph.fx ? Math.max(.2, core.P.morph.time) : 0;   // effect transitions follow the morph time
    PL.blend = fxT ? PL.blend + clamp((VP.plexSrc === 'subject' ? 1 : 0) - PL.blend, -dt / fxT, dt / fxT) : (VP.plexSrc === 'subject' ? 1 : 0);
    const dk = 1 - .68 * PL.blend;   // on the subject the particles are much closer together
    const minD = VP.minDist * dk * (1 - .6 * fx.distBoost), maxD = VP.maxDist * dk * (1 + .9 * fx.distBoost);
    PL.update(dt, time, minD, maxD, fx.quant, fx.qs, .55 + .45 * fx.distBoost);
    PL.pointsMat.uniforms.uPulse.value = fx.pulse;
    Hull.update(dt);
    updateCam(dt);
  }
  function render(renderer, target) {
    renderer.setRenderTarget(rtScene); renderer.clear(); renderer.render(scene, camera);

    const held = VP.layers.slit && (core.keys.S || VP.layers.slitAlways), W = post.u.uRes.value.x;
    const mEnv = VP.layers.slit ? Math.max(MO.env, CM.env) : 0, slitOn = Math.max(fx.slitEnv, mEnv);
    slit.u.tScene.value = rtScene.texture; slit.u.tPrev.value = rtA.texture;
    slit.u.uSpeed.value = (.003 + .012 * Math.max(VP.slitStretch, mEnv)) * dt * 60;
    slit.u.uSlitW.value = Math.max(slit.u.uSpeed.value * 1.05, 1.5 / W);
    slit.u.uSrc.value = held ? 0 : fx.src; slit.u.uActive.value = slitOn > .01 ? 1 : 0;
    renderer.setRenderTarget(rtB); renderer.render(slit.s, quadCam);
    [rtA, rtB] = [rtB, rtA];

    const U = post.u;
    U.tScene.value = rtScene.texture; U.tSlit.value = rtA.texture;
    const streamOnly = fx.streamEnv > slitOn;
    U.uSlitMix.value = slitOn * (held ? 1 : .9);
    U.uStretch.value = Math.max(fx.slitEnv * VP.slitStretch * (held ? 1 : .55 + .45 * fx.seqEnv), fx.streamEnv * VP.slitStretch * .45, mEnv);
    U.uBandDensity.value = mEnv > .05 ? .55 + .4 * mEnv : streamOnly ? .14 : held ? .85 : fx.bandDensity;
    U.uPan.value = held ? 0 : fx.pan; U.uBandSeed.value = fx.bandSeed; U.uBlockSeed.value = fx.blockSeed;
    U.uFracture.value = Math.max(slitOn, fx.streamEnv * .6);
    U.uGlitch.value = VP.layers.slit ? P.glitch * Math.max(fx.seqEnv * .9, fx.pulse * .2) : 0;
    U.uRGB.value = VP.layers.slit ? P.glitch * fx.seqEnv * .0035 : 0;
    renderer.setRenderTarget(target); renderer.render(post.s, quadCam);
  }
  function dispose() {
    scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    bust.g.dispose(); MODEL.g.dispose(); for (const r of geoCache.values()) r.g.dispose(); geoCache.clear();
    if (imgMat.map) imgMat.map.dispose();
    rtScene.dispose(); rtA.dispose(); rtB.dispose(); waveTex.dispose();
    slit.m.dispose(); post.m.dispose(); quadGeo.dispose();
  }

  // initial state: lock the render mode if the user locked it, re-apply a model loaded earlier
  setMode(VP.mode >= 0 ? VP.mode : 0, true);
  rebuildModel();

  return {
    update, render, resize, onTrig, onSeq, onDrone, onSection, onKey, rebuildModel, refreshMode, rebuildHull, applyOrient,
    morphTo, morphTarget: () => MO.on ? MO.to : keep.cur, morphStatus,
    count: () => MODEL.g.attributes.position.count,
    cut: () => camCut(true), lNum: () => PL.lNum, dispose,
  };
}
