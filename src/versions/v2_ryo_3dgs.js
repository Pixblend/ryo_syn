// v2 :: ryo_gaussian_splat — a contemporary re-reading of syn_ / ryo_ through 3D Gaussian Splatting.
// Instanced camera-facing quads, per-splat 3D covariance built in the vertex shader (so the tensors
// can be bent by audio), EWA projection to a 2D gaussian exp(-0.5·dot(p,p)), back-to-front depth
// sort in a Web Worker, premultiplied "over" blending.
//   uStretch    — /seq bursts: anisotropic 3D slit-scan, stretches X or Z and thins the two others
//   uPoint      — /trig impacts: surgical contraction of every gaussian into a fine point cloud
//   uSlicePhase — sinus / square plane waves push splats along their normal and flip their luminance
//   ryo_ overlay — 150 tension lines + a few #ff1a1a edges between the main splat clusters
import * as THREE from 'three';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { rand, randi, pick, fmtK, yieldUI, $ } from '../util.js';
import { buildBust, RED } from '../shared.js';
import { SPLAT_EXT, SPLAT_ACCEPT, TW, loadSplatFiles, prepareSplats } from '../loaders/splatLoader.js';

const GEN_NAME = 'generated: mineral bust';

const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

export function createV2(core) {
  const VP = { stretch: 1, splatScale: 1, density: 1, lines: 150, contract: .94, sliceFreq: 9, sliceDepth: .05,
    layers: { splats: true, overlay: true } };
  const keep = { raw: null, name: GEN_NAME, packed: null, gen: null, q: new THREE.Quaternion() };   // survives dispose()
  let S = null, loading = false;
  const log = { note: core.note, stage: (m, s) => core.dropUI('busy', m, s) };
  const mod = {
    id: 'v2', name: 'ryo_gaussian_splat', tag: 'ryo_3dgs', label: 'v2 :: ryo_gaussian_splat',
    params: VP, accept: SPLAT_EXT,
    load: { formats: '.splat · .ply (3DGS or point cloud)', accept: SPLAT_ACCEPT, unit: 'splats', defaultLabel: 'GENERATE' },
    keys: '',
    ui: {
      layers: [
        { key: 'splats', label: 'splats', help: 'The 3D gaussian splats themselves.' },
        { key: 'overlay', label: 'ryo_ overlay', help: 'The tension lines, red edges and cluster nodes.' },
      ],
      source: [
        { t: 'range', key: 'splatScale', label: 'Splat Scale', min: .2, max: 2.5, step: .01, dec: 2,
          help: 'Size multiplier of every gaussian (1 = as trained / generated). Small values turn the volume into a fine point cloud, large ones into a soft fog.' },
        { t: 'range', key: 'density', label: 'splats shown', min: 0, max: 1, step: .01, dec: 2,
          help: 'Fraction of the splats drawn (random subset). Lower it to thin the volume or to speed up heavy scenes.' },
        { t: 'range', key: 'lines', label: 'overlay lines', min: 0, max: 150, step: 1, dec: 0,
          help: 'Number of ryo_ tension lines drawn between the main clusters of splats (0 hides the overlay). The longest edges are red.' },
      ],
      algo: [
        { t: 'range', key: 'stretch', label: 'Anisotropy Stretch', min: 0, max: 2, step: .01, dec: 2,
          help: 'On /seq bursts (or while holding S), each gaussian is stretched along the world X or Z axis and thinned on the two others, in random horizontal bands: the sculpture turns into 3D spectral beams. 0 = off.' },
        { t: 'range', key: 'contract', label: 'Contraction', min: 0, max: 1, step: .01, dec: 2,
          help: 'On /trig impacts every gaussian shrinks instantly toward a point, then relaxes. 1 = collapse to a fine point cloud, 0 = off.' },
        { t: 'range', key: 'sliceFreq', label: 'Slice Frequency', min: 1, max: 40, step: .5, dec: 1,
          help: 'Number of slicing planes across the volume. Square waves on /seq bursts and accents, soft sine waves on drone grains; sliced slabs flip to a monochrome negative.' },
        { t: 'range', key: 'sliceDepth', label: 'Slice Depth', min: 0, max: .2, step: .005, dec: 3,
          help: 'How far the slabs push the splats along their own normal (scaled by glitchIntensity).' },
        { t: 'info', label: 'depth sort', midId: 'v2SortMode', mid: 'back → front', id: 'v2Sort', get: () => S ? S.sortInfo() : '—',
          help: 'Splats are re-sorted from far to near every frame (16-bit counting sort, in a Web Worker) so their transparency composites correctly.' },
      ],
    },
    info: () => ({ name: keep.name, count: S ? S.count() : 0 }),
    init() { S = build(core, VP, keep); },
    update(t, a) { if (S) S.update(t, a); },
    render(r, target) { if (S) S.render(r, target); },
    resize(w, h, W, H, pr) { if (S) S.resize(w, h, W, H, pr); },
    onTrig(e) { if (S) S.onTrig(e); },
    onSeq(e) { if (S) S.onSeq(e); },
    onDrone(e) { if (S) S.onDrone(e); },
    onSection(e) { if (S) S.onSection(e); },
    onKey(k) { if (S) S.onKey(k); },
    cut() { if (S) S.cut(); },
    orient(axis, deg) { keep.q.premultiply(new THREE.Quaternion().setFromAxisAngle(AXES[axis], deg * Math.PI / 180)); if (S) S.applyOrient(); },
    resetOrient() { keep.q.identity(); if (S) S.applyOrient(); },
    reset() {
      Object.assign(keep, { raw: null, packed: null, name: GEN_NAME }); keep.q.identity();
      if (S) { S.useGenerated(); S.applyOrient(); }
      core.syncUI();
    },
    async onDrop(files) {
      if (loading) return;
      loading = true;
      const t0 = performance.now();
      try {
        const r = await loadSplatFiles(files, log);
        core.dropUI('busy', 'PACKING ' + r.name, 'robust normalisation, culling…');
        await yieldUI();
        const packed = prepareSplats(r.raw, 0, true);
        Object.assign(keep, { raw: r.raw, name: r.name, packed });
        keep.q.setFromAxisAngle(AXES.x, -r.rot * Math.PI / 2);   // 3DGS / COLMAP scenes are y-down → 180°
        if (S) { S.setData(packed); S.applyOrient(); }
        core.note(`/load  ok ${fmtK(packed.n)} splats (${r.raw.kind}) ${((performance.now() - t0) / 1000).toFixed(1)}s`);
        core.dropUI(null);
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

/* ── default subject: a mineral bust — gaussian skin, needle crystals, dust ─────────────── */
function generate() {
  const bust = buildBust(), m = new THREE.Mesh(bust.g), sampler = new MeshSurfaceSampler(m).build(), sn = new SimplexNoise();
  const N1 = 16800, N2 = 4800, N3 = 2400, n = N1 + N2 + N3;
  const r = { n, kind: 'gen', pos: new Float32Array(n * 3), scale: new Float32Array(n * 3), rot: new Float32Array(n * 4), col: new Float32Array(n * 4) };
  const p = new THREE.Vector3(), nn = new THREE.Vector3(), q = new THREE.Quaternion(), qz = new THREE.Quaternion(), j = new THREE.Vector3();
  const Z = new THREE.Vector3(0, 0, 1), X = new THREE.Vector3(1, 0, 0), L = new THREE.Vector3(.45, .8, .4).normalize();
  // desaturated ochres, umbers, metallic greys, bone, basalt
  const PAL = [[.64, .50, .32], [.42, .33, .23], [.57, .59, .62], [.80, .77, .70], [.20, .20, .21], [.50, .45, .40], [.70, .58, .40]];
  let k = 0;
  const put = (x, y, z, sx, sy, sz, qq, cr, cg, cb, a) => {
    const l = cr * .3 + cg * .59 + cb * .11;
    r.pos[k * 3] = x; r.pos[k * 3 + 1] = y; r.pos[k * 3 + 2] = z;
    r.scale[k * 3] = sx; r.scale[k * 3 + 1] = sy; r.scale[k * 3 + 2] = sz;
    r.rot[k * 4] = qq.x; r.rot[k * 4 + 1] = qq.y; r.rot[k * 4 + 2] = qq.z; r.rot[k * 4 + 3] = qq.w;
    r.col[k * 4] = cr + (l - cr) * .3; r.col[k * 4 + 1] = cg + (l - cg) * .3; r.col[k * 4 + 2] = cb + (l - cb) * .3; r.col[k * 4 + 3] = a;
    k++;
  };
  // 1. skin: flat gaussian discs tangent to the bust surface, mineral strata, metallic veins, baked light
  for (let i = 0; i < N1; i++) {
    sampler.sample(p, nn);
    p.addScaledVector(nn, sn.noise3d(p.x * 1.3, p.y * 1.3, p.z * 1.3) * .05 + sn.noise3d(p.x * 4.2, p.y * 4.2, p.z * 4.2) * .018 - rand() * .028);
    q.setFromUnitVectors(Z, nn).multiply(qz.setFromAxisAngle(Z, rand() * 6.283));
    const t = p.y * 6.5 + sn.noise3d(p.x * 2, p.y * 2, p.z * 2) * 1.7, c = PAL[((Math.floor(t) % PAL.length) + PAL.length) % PAL.length];
    const vein = Math.max(0, 1 - Math.abs(sn.noise3d(p.x * 5, p.y * 2.5, p.z * 5)) * 6), light = .42 + .58 * Math.max(0, nn.dot(L));
    const s = .009 + rand() ** 2 * .024;
    put(p.x, p.y + .19, p.z, s * (.6 + rand() * .8), s * (.6 + rand() * .8), s * .15, q,
      (c[0] * (1 - vein) + .74 * vein) * light, (c[1] * (1 - vein) + .76 * vein) * light, (c[2] * (1 - vein) + .8 * vein) * light, .5 + rand() * .45);
  }
  // 2. mineral growth: needle clusters erupting from shoulders and crown
  const clusters = [];
  while (clusters.length < 15) {
    sampler.sample(p, nn);
    if (p.y < -.55 && rand() < .75) continue;
    const needles = Array.from({ length: randi(7, 16) }, () => ({
      dir: nn.clone().add(j.set(rand() - .5, rand() - .5, rand() - .5).multiplyScalar(1.3)).normalize(), len: .1 + rand() ** 1.6 * .48,
    }));
    clusters.push({ base: p.clone(), needles });
  }
  for (let i = 0; i < N2; i++) {
    const cl = clusters[i % clusters.length], nd = pick(cl.needles), u = rand() ** .8, thin = 1 - u * .75, b = .45 + .55 * u;
    p.copy(cl.base).addScaledVector(nd.dir, u * nd.len).add(j.set(rand() - .5, rand() - .5, rand() - .5).multiplyScalar(.012));
    q.setFromUnitVectors(X, nd.dir);
    const tint = rand() < .5 ? [.66, .69, .74] : [.78, .74, .66];
    put(p.x, p.y + .19, p.z, .016 + rand() * .03, (.003 + rand() * .004) * thin, (.003 + rand() * .004) * thin, q, tint[0] * b, tint[1] * b, tint[2] * b, .55 + rand() * .35);
  }
  // 3. dust halo
  q.set(0, 0, 0, 1);
  for (let i = 0; i < N3; i++) {
    nn.set(rand() - .5, rand() - .5, rand() - .5).normalize();
    const R = 1.05 + rand() ** .6 * .95, s = .003 + rand() * .007, g = .45 + rand() * .35;
    put(nn.x * R, nn.y * R * .85, nn.z * R, s, s, s, q, g, g * .97, g * .92, .2 + rand() * .3);
  }
  m.material.dispose(); bust.g.dispose();
  return prepareSplats(r, 0, false);
}

/* ── shaders ───────────────────────────────────────────────────────────────────────────── */
const VS = /* glsl */`
#define TW ${TW}
uniform highp sampler2D tA;   // center.xyz, opacity
uniform highp sampler2D tB;   // scale.xyz, random
uniform highp sampler2D tC;   // rotation quaternion xyzw
uniform highp sampler2D tD;   // colour rgb
uniform vec2 uViewport;
uniform float uScale, uStretch, uBandSeed, uBandDensity, uBandFreq, uPoint, uPulse, uDensity, uContract;
uniform float uSliceAmt, uSliceFreq, uSlicePhase, uSliceDepth, uSliceSquare;
uniform vec3 uAxis, uSliceDir;
attribute float aIdx;
varying vec4 vCol;
varying vec2 vP;
float h11(float n){ return fract(sin(n)*43758.5453123); }
mat3 qmat(vec4 q){
  float x=q.x, y=q.y, z=q.z, w=q.w;
  return mat3(1.0-2.0*(y*y+z*z), 2.0*(x*y+w*z), 2.0*(x*z-w*y),
              2.0*(x*y-w*z), 1.0-2.0*(x*x+z*z), 2.0*(y*z+w*x),
              2.0*(x*z+w*y), 2.0*(y*z-w*x), 1.0-2.0*(x*x+y*y));
}
void main(){
  int i=int(aIdx+0.5);
  ivec2 tc=ivec2(i%TW, i/TW);
  vec4 A=texelFetch(tA,tc,0), B=texelFetch(tB,tc,0), Q=texelFetch(tC,tc,0), D=texelFetch(tD,tc,0);
  vec3 c=A.xyz; float op=A.w; vec3 s=B.xyz*uScale; float rnd=B.w;
  if(rnd>uDensity){ gl_Position=vec4(0.0,0.0,2.0,1.0); return; }
  mat3 R=qmat(normalize(Q));
  vec3 nrm = s.x<s.y ? (s.x<s.z ? R[0] : R[2]) : (s.y<s.z ? R[1] : R[2]);   // normal = shortest axis
  vec3 col=D.rgb;

  // spatial slicing: plane waves push splats along their normal, slabs flip to a monochrome negative
  float w=sin(dot(c,uSliceDir)*uSliceFreq+uSlicePhase);
  float sq=mix(w,sign(w),uSliceSquare);
  c+=nrm*sq*uSliceDepth*uSliceAmt;
  float neg=step(mix(0.6,0.0,uSliceSquare),w)*step(0.15,uSliceAmt);
  col=mix(col,vec3(1.0-dot(col,vec3(0.299,0.587,0.114))),neg);

  // surgical contraction: every gaussian collapses to a fine point
  s*=mix(1.0,0.06,uPoint*uContract);

  // anisotropic 3D slit-scan: per horizontal band, stretch along the world X or Z axis, thin the others
  float band=floor(c.y*uBandFreq);
  float on=step(h11(band*1.37+uBandSeed),uBandDensity);
  float st=uStretch*on*(0.45+0.55*h11(band*7.1+uBandSeed));
  c+=uAxis*(rnd-0.5)*st*1.6;
  mat3 M=R*mat3(s.x,0.0,0.0, 0.0,s.y,0.0, 0.0,0.0,s.z);
  mat3 Sig=M*transpose(M);
  float k=1.0+st*22.0, f=1.0/(1.0+st*2.0);
  mat3 Ax=mat3(f)+(k-f)*outerProduct(uAxis,uAxis);
  Sig=Ax*Sig*Ax;

  // EWA projection of the 3D covariance to a 2D screen-space gaussian
  vec4 cam=modelViewMatrix*vec4(c,1.0);
  vec4 clip=projectionMatrix*cam;
  if(clip.w<0.02){ gl_Position=vec4(0.0,0.0,2.0,1.0); return; }
  vec3 ndc=clip.xyz/clip.w;
  if(abs(ndc.x)>1.3||abs(ndc.y)>1.3){ gl_Position=vec4(0.0,0.0,2.0,1.0); return; }
  vec2 focal=vec2(projectionMatrix[0][0],projectionMatrix[1][1])*0.5*uViewport;
  float z=cam.z;
  mat3 J=mat3(focal.x/-z,0.0,0.0, 0.0,focal.y/-z,0.0, focal.x*cam.x/(z*z),focal.y*cam.y/(z*z),0.0);
  mat3 T=J*mat3(modelViewMatrix);
  mat3 cv=T*Sig*transpose(T);
  float a=cv[0][0]+0.3, b=cv[0][1], d=cv[1][1]+0.3;
  float mid=0.5*(a+d), rad=length(vec2(0.5*(a-d),b));
  float l1=mid+rad, l2=max(mid-rad,0.1);
  vec2 e1=abs(b)>1e-7 ? normalize(vec2(b,l1-a)) : (a>=d ? vec2(1.0,0.0) : vec2(0.0,1.0));
  vec2 ax1=e1*min(sqrt(l1),1024.0), ax2=vec2(-e1.y,e1.x)*min(sqrt(l2),1024.0);
  vP=position.xy*3.0;                                   // quad corner in sigma units (±3σ)
  gl_Position=vec4(ndc.xy+(vP.x*ax1+vP.y*ax2)*2.0/uViewport, ndc.z, 1.0);
  op*=mix(1.0,1.5,uPoint*uContract);
  vCol=vec4(col*(1.0+uPulse*0.35), clamp(op,0.0,1.0));
}`;
const FS = /* glsl */`
varying vec4 vCol;
varying vec2 vP;
void main(){
  float r2=dot(vP,vP);
  if(r2>9.0) discard;
  float a=vCol.a*exp(-0.5*r2);
  if(a<0.004) discard;
  gl_FragColor=vec4(vCol.rgb*a,a);                      // premultiplied, composited back → front
}`;

/* ── depth sort: 16-bit counting sort, back → front, in a Worker (main-thread fallback) ── */
function sortDepth(pos, n, m, out, depth, keys, cnt) {
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < n; i++) {
    const z = m[0] * pos[3 * i] + m[1] * pos[3 * i + 1] + m[2] * pos[3 * i + 2] + m[3];
    depth[i] = z; if (z < mn) mn = z; if (z > mx) mx = z;
  }
  const k = 65535 / Math.max(1e-6, mx - mn);
  cnt.fill(0);
  for (let i = 0; i < n; i++) { const b = ((depth[i] - mn) * k) | 0; keys[i] = b; cnt[b]++; }
  let s = 0;
  for (let b = 0; b < 65536; b++) { const c = cnt[b]; cnt[b] = s; s += c; }
  for (let i = 0; i < n; i++) out[cnt[keys[i]]++] = i;   // most negative view-z (farthest) first
}
const SORT_SRC = `${sortDepth.toString()}
let pos=null,n=0,depth=null,keys=null;const cnt=new Uint32Array(65536);
onmessage=e=>{const d=e.data;if(d.init){pos=d.pos;n=d.n;depth=new Float32Array(n);keys=new Uint32Array(n);return;}
const out=new Float32Array(d.buf);if(pos)sortDepth(pos,n,d.m,out,depth,keys,cnt);postMessage({buf:out.buffer,id:d.id},[out.buffer]);};`;

function makeSorter() {
  return {
    w: null, attr: null, spare: null, busy: false, id: 0, n: 0, pos: null, ms: 0, t0: 0, sync: null,
    init(pos, n, attr) {
      this.id++; this.n = n; this.attr = attr; this.pos = pos; this.spare = new Float32Array(n); this.busy = false;
      if (this.w === null) {
        try {
          this.w = new Worker(URL.createObjectURL(new Blob([SORT_SRC], { type: 'text/javascript' })));
          this.w.onmessage = e => this.done(e.data);
          this.w.onerror = () => { this.w.terminate(); this.w = false; this.busy = false; this.spare = new Float32Array(this.n); };
        } catch (e) { this.w = false; }
      }
      if (this.w) this.w.postMessage({ init: true, pos: pos.slice(), n });
    },
    request(m) {
      if (!this.attr || this.busy || !this.spare) return;
      this.t0 = performance.now();
      if (this.w) {
        this.busy = true;
        const b = this.spare; this.spare = null;
        this.w.postMessage({ m, buf: b.buffer, id: this.id }, [b.buffer]);
      } else {
        if (!this.sync || this.sync.depth.length !== this.n) this.sync = { depth: new Float32Array(this.n), keys: new Uint32Array(this.n), cnt: new Uint32Array(65536) };
        sortDepth(this.pos, this.n, m, this.spare, this.sync.depth, this.sync.keys, this.sync.cnt);
        this.swap(this.spare); this.ms = performance.now() - this.t0;
      }
    },
    done(d) {
      if (d.id !== this.id) return;   // result for a dataset that has been replaced
      this.busy = false; this.ms = performance.now() - this.t0; this.swap(new Float32Array(d.buf));
    },
    swap(arr) { const old = this.attr.array; this.attr.array = arr; this.attr.needsUpdate = true; this.spare = old; },
    dispose() { if (this.w) this.w.terminate(); this.w = null; this.attr = null; },
  };
}

/* ── ryo_ overlay: tension network between k-means clusters of splats ───────────────────── */
function makeOverlay(group, PR) {
  const MAXL = 150, MAXN = 64;
  const lp = new Float32Array(MAXL * 6), lc = new Float32Array(MAXL * 6), pp = new Float32Array(MAXN * 3);
  const dyn = (a, s) => new THREE.BufferAttribute(a, s).setUsage(THREE.DynamicDrawUsage);
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', dyn(lp, 3)); lg.setAttribute('color', dyn(lc, 3));
  const lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false }));
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', dyn(pp, 3));
  const pts = new THREE.Points(pg, new THREE.PointsMaterial({ color: 0xffffff, size: 3 * PR, sizeAttenuation: false, transparent: true, depthTest: false, depthWrite: false }));
  lines.renderOrder = 2; pts.renderOrder = 3; lines.frustumCulled = pts.frustumCulled = false;
  group.add(lines, pts);
  return {
    lines, pts, nodes: [], edges: [], red: [], jit: new Float32Array(MAXN * 3), rnd: new Float32Array(MAXN), env: 0, redEnv: 0,
    build(d) {
      const n = d.n, c = d.centers, K = 46, m = Math.min(n, 6000), samp = new Int32Array(m), asg = new Int32Array(m);
      for (let s = 0; s < m; s++) samp[s] = (rand() * n) | 0;
      const cen = new Float32Array(K * 3);
      for (let q = 0; q < K; q++) { const i = samp[(rand() * m) | 0]; cen[q * 3] = c[i * 3]; cen[q * 3 + 1] = c[i * 3 + 1]; cen[q * 3 + 2] = c[i * 3 + 2]; }
      const acc = new Float32Array(K * 4);
      for (let it = 0; it < 6; it++) {
        for (let s = 0; s < m; s++) {
          const i = samp[s], x = c[i * 3], y = c[i * 3 + 1], z = c[i * 3 + 2]; let best = 0, bd = Infinity;
          for (let q = 0; q < K; q++) { const dx = x - cen[q * 3], dy = y - cen[q * 3 + 1], dz = z - cen[q * 3 + 2], d2 = dx * dx + dy * dy + dz * dz; if (d2 < bd) { bd = d2; best = q; } }
          asg[s] = best;
        }
        acc.fill(0);
        for (let s = 0; s < m; s++) { const q = asg[s], i = samp[s]; acc[q * 4] += c[i * 3]; acc[q * 4 + 1] += c[i * 3 + 1]; acc[q * 4 + 2] += c[i * 3 + 2]; acc[q * 4 + 3]++; }
        for (let q = 0; q < K; q++) if (acc[q * 4 + 3]) for (let a = 0; a < 3; a++) cen[q * 3 + a] = acc[q * 4 + a] / acc[q * 4 + 3];
      }
      this.nodes = [];
      for (let q = 0; q < K && this.nodes.length < MAXN; q++) if (acc[q * 4 + 3] > 2) this.nodes.push([cen[q * 3], cen[q * 3 + 1], cen[q * 3 + 2]]);
      const N = this.nodes.length, dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      const nb = this.nodes.map((a, i) => this.nodes.map((b, j) => [j, dist(a, b)]).filter(([j]) => j !== i).sort((x, y) => x[1] - y[1]));
      const E = new Map();
      for (let deg = 0; E.size < MAXL && deg < N - 1; deg++) for (let i = 0; i < N && E.size < MAXL; i++) {   // k-nearest rings
        const j = nb[i][deg][0], key = Math.min(i, j) * 1024 + Math.max(i, j);
        if (!E.has(key)) E.set(key, [i, j]);
      }
      this.edges = [...E.values()];
      const lens = this.edges.map(([a, b]) => dist(this.nodes[a], this.nodes[b]));
      const thr = [...lens].sort((x, y) => y - x)[Math.min(2, lens.length - 1)];
      this.red = this.edges.map((_, i) => lens[i] >= thr || rand() < .03 ? 1 : 0);
      for (let i = 0; i < MAXN; i++) this.rnd[i] = rand();
      this.jit.fill(0);
      pts.geometry.setDrawRange(0, N);
    },
    shake(A) { for (let i = 0; i < this.nodes.length * 3; i++) this.jit[i] += (rand() - .5) * A * .12; },
    update(dt, stretch, axis, count) {
      const visible = count > 0;
      lines.visible = pts.visible = visible;
      lines.geometry.setDrawRange(0, Math.min(this.edges.length, count) * 2);
      if (!visible) return;
      const dj = Math.exp(-dt / .2); this.env *= Math.exp(-dt / .2); this.redEnv *= Math.exp(-dt / .3);
      const P = this.nodes.map((p, i) => {
        for (let a = 0; a < 3; a++) this.jit[i * 3 + a] *= dj;
        const sm = (this.rnd[i] - .5) * stretch * 1.6;
        return [p[0] + this.jit[i * 3] + axis.x * sm, p[1] + this.jit[i * 3 + 1] + axis.y * sm, p[2] + this.jit[i * 3 + 2] + axis.z * sm];
      });
      P.forEach((p, i) => pp.set(p, i * 3));
      const g = .26 + .5 * this.env, rr = .55 + .45 * this.redEnv;
      this.edges.forEach(([a, b], i) => {
        lp.set(P[a], i * 6); lp.set(P[b], i * 6 + 3);
        const c = this.red[i] ? [RED[0] * rr, RED[1] * rr, RED[2] * rr] : [g, g, g];
        lc.set(c, i * 6); lc.set(c, i * 6 + 3);
      });
      lines.geometry.attributes.position.needsUpdate = lines.geometry.attributes.color.needsUpdate = true;
      pts.geometry.attributes.position.needsUpdate = true;
    },
    dispose() { lines.geometry.dispose(); lines.material.dispose(); pts.geometry.dispose(); pts.material.dispose(); },
  };
}

/* ── camera: slow orbit + hard cuts ──────────────────────────────────────────────────────── */
const PRESETS = [
  { r: 6.0, el: .10, fov: 32, ty: 0, roll: 0 },
  { r: 2.5, el: .06, fov: 26, ty: .55, roll: 0 },
  { r: 5.4, el: 1.3, fov: 30, ty: 0, roll: 0 },
  { r: 3.8, el: -.42, fov: 42, ty: .2, roll: 0 },
  { r: 14, el: 0, fov: 12.5, ty: 0, roll: 0 },
  { r: 4.4, el: 0, fov: 24, ty: .05, roll: 0 },
  { r: 4.8, el: .3, fov: 36, ty: 0, roll: .3 },
  { r: 3.1, el: -.1, fov: 30, ty: -.45, roll: -.18 },
  { r: 1.8, el: .02, fov: 44, ty: .25, roll: 0 },
];
const SLICE_DIRS = [[0, 1, 0], [0, 1, 0], [1, 0, 0], [0, 0, 1], [.707, .707, 0], [0, .707, .707]].map(a => new THREE.Vector3(...a));

function build(core, VP, keep) {
  const P = core.P;
  let PR = core.PR, time = 0, dt = 0, data = null, mesh = null, geo = null, texs = [];
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1, .05, 200), group = new THREE.Group();
  scene.add(group);
  const orient = new THREE.Group(); group.add(orient);   // user rotation (X/Y/Z steps) inside the slow spin
  const u = v => ({ value: v });
  const U = {
    tA: u(null), tB: u(null), tC: u(null), tD: u(null), uViewport: u(new THREE.Vector2(1, 1)),
    uScale: u(1), uStretch: u(0), uBandSeed: u(0), uBandDensity: u(.6), uBandFreq: u(16), uPoint: u(0), uPulse: u(0), uDensity: u(1), uContract: u(.94),
    uSliceAmt: u(0), uSliceFreq: u(9), uSlicePhase: u(0), uSliceDepth: u(.05), uSliceSquare: u(1),
    uAxis: u(new THREE.Vector3(1, 0, 0)), uSliceDir: u(new THREE.Vector3(0, 1, 0)),
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: U, vertexShader: VS, fragmentShader: FS, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  const sorter = makeSorter(), ov = makeOverlay(orient, PR);
  const fx = { lastHit: -9, point: 0, pulse: 0, stretch: 0, stream: 0, slice: 0, sliceSq: 1, slicePhase: 0, bandSeed: 0, bandDensity: .6, axis: new THREE.Vector3(1, 0, 0), sliceDir: SLICE_DIRS[0].clone() };
  const _q = new THREE.Quaternion(), _mv = new THREE.Matrix4(), _v = new THREE.Vector3();
  let wasHeld = false;

  function setData(d) {
    if (mesh) { group.remove(mesh); geo.dispose(); texs.forEach(t => t.dispose()); }
    data = d;
    const mk = a => { const t = new THREE.DataTexture(a, TW, d.TH, THREE.RGBAFormat, THREE.FloatType); t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t; };
    texs = [mk(d.A), mk(d.B), mk(d.C), mk(d.D)];
    [U.tA.value, U.tB.value, U.tC.value, U.tD.value] = texs;
    geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const order = new Float32Array(d.n); for (let i = 0; i < d.n; i++) order[i] = i;
    const attr = new THREE.InstancedBufferAttribute(order, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aIdx', attr); geo.instanceCount = d.n;
    mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; orient.add(mesh);
    sorter.init(d.centers, d.n, attr);
    ov.build(d); ov.env = 1;
    core.syncUI();
  }
  function applyOrient() { orient.quaternion.copy(keep.q); ov.env = 1; }
  function useGenerated() {
    Object.assign(keep, { raw: null, packed: null, name: GEN_NAME });
    setData(keep.gen || (keep.gen = generate()));
    core.note('/model  generated mineral bust');
  }

  /* camera */
  const CAM = { pre: PRESETS[0], th: .6, spd: .05, tCut: -9 };
  function camCut(force) {
    if (!force && time - CAM.tCut < 1.1) return;
    let p; do p = pick(PRESETS); while (p === CAM.pre);
    CAM.pre = p; CAM.th = rand() * Math.PI * 2; CAM.spd = (.03 + rand() * .07) * (rand() < .5 ? -1 : 1); CAM.tCut = time;
    camera.fov = p.fov; camera.updateProjectionMatrix();
  }
  function updateCam() {
    const p = CAM.pre; CAM.th += CAM.spd * dt * P.orbit;
    const N = core.nav, el = Math.max(-1.5, Math.min(1.5, p.el + N.pitch)), th = CAM.th + N.yaw;   // + mouse navigation
    const r = p.r * (1 - .07 * Math.min(1, (time - CAM.tCut) / 14)) * N.zoom, ce = Math.cos(el);
    camera.position.set(Math.sin(th) * ce * r, Math.sin(el) * r + p.ty, Math.cos(th) * ce * r);
    camera.up.set(0, 1, 0); camera.lookAt(0, p.ty, 0); if (p.roll) camera.rotateZ(p.roll);
    camera.translateX(-N.panX * r); camera.translateY(N.panY * r);
  }
  camera.fov = PRESETS[0].fov; camera.updateProjectionMatrix();

  /* audio → tensors */
  function onTrig(e) {
    const I = e.intensity, G = P.glitch;
    const strong = e.accent || e.src === 'sub' || e.src === 'impact' || e.src === 'manual';
    fx.pulse = Math.max(fx.pulse, I);
    fx.point = Math.max(fx.point, strong ? .6 + .4 * I : I * .7);
    ov.env = Math.max(ov.env, I); ov.shake(I * G * (strong ? 1 : .3));
    if ((strong && I > .5) && (e.accent || time - fx.lastHit > 1.1)) {   // cut + one-frame negative, as one gesture
      fx.lastHit = time;
      if (P.strobe) core.strobe(1);
      if (P.camCut) camCut(true);
    }
    if (e.accent) { fx.slice = 1; fx.sliceSq = 1; fx.sliceDir.copy(pick(SLICE_DIRS)); fx.slicePhase += Math.PI; }
  }
  function onSeq(e) {
    fx.bandSeed = rand() * 1000;
    if (e.stream) { fx.stream = 1; return; }
    const G = P.glitch;
    fx.stretch = Math.max(fx.stretch, .45 + .55 * e.intensity);
    if (e.idx === 0) {
      const z = e.pan > .3 || (Math.abs(e.pan) <= .3 && rand() < .5);
      pickAxis(z);
      fx.bandDensity = .3 + rand() * .65; fx.sliceDir.copy(pick(SLICE_DIRS)); fx.sliceSq = 1;
    }
    fx.slice = Math.max(fx.slice, e.intensity * (.4 + .6 * G));
    fx.slicePhase += 1.3 + rand() * 1.5;
    ov.shake(e.intensity * G * .4);
  }
  // X or Z (L → X, R → Z), but never the axis pointing into the lens: the beams must be seen
  function pickAxis(z) {
    camera.getWorldDirection(_v);
    fx.axis.set(z ? 0 : 1, 0, z ? 1 : 0);
    if (Math.abs(_v.dot(fx.axis)) > .75) fx.axis.set(z ? 1 : 0, 0, z ? 0 : 1);
  }
  function onDrone() { ov.redEnv = 1; if (fx.slice < .4) fx.sliceSq = 0; fx.slice = Math.max(fx.slice, .3); }
  function onSection() { if (P.camCut && core.engine.bar > 1) camCut(true); }
  function onKey(k) { if (k === 'c') camCut(true); }

  /* per frame */
  function update(t, a) {
    dt = a.dt; time = t;
    const e = s => Math.exp(-dt / s), held = core.keys.S, G = P.glitch;
    fx.point *= e(.16); fx.pulse *= e(.2); fx.stretch *= e(.15); fx.stream *= e(.1); fx.slice *= e(.32);
    if (held && !wasHeld) pickAxis(rand() < .5);
    wasHeld = held;
    const burst = fx.stretch >= fx.stream * .3, st = held ? 1 : Math.max(fx.stretch, fx.stream * .3);
    group.rotation.y += dt * .05 * P.spin;
    group.updateMatrixWorld();
    orient.getWorldQuaternion(_q).invert();                        // world axes → splat object space
    U.uAxis.value.copy(fx.axis).applyQuaternion(_q);
    U.uSliceDir.value.copy(fx.sliceDir).applyQuaternion(_q);
    U.uStretch.value = VP.stretch * st;
    U.uBandDensity.value = held ? 1 : burst ? fx.bandDensity : .15;
    U.uBandSeed.value = fx.bandSeed;
    fx.slicePhase += dt * (.8 + 2.5 * fx.slice);
    U.uSliceAmt.value = Math.min(1, fx.slice); U.uSliceSquare.value = fx.sliceSq; U.uSlicePhase.value = fx.slicePhase;
    U.uSliceFreq.value = VP.sliceFreq; U.uSliceDepth.value = VP.sliceDepth * (.5 + G);
    U.uPoint.value = Math.min(1, fx.point); U.uScale.value = VP.splatScale; U.uDensity.value = VP.density; U.uContract.value = VP.contract; U.uPulse.value = fx.pulse;
    ov.update(dt, VP.stretch * st * .5, U.uAxis.value, VP.layers.overlay ? Math.round(VP.lines) : 0);
    if (mesh) mesh.visible = VP.layers.splats;
    updateCam();
    camera.updateMatrixWorld(); group.updateMatrixWorld();
    _mv.multiplyMatrices(camera.matrixWorldInverse, orient.matrixWorld);
    const m = _mv.elements; sorter.request([m[2], m[6], m[10], m[14]]);
  }
  function render(renderer, target) { renderer.setRenderTarget(target); renderer.render(scene, camera); }
  function resize(w, h, W, H, pr) {
    PR = pr; camera.aspect = w / h; camera.updateProjectionMatrix();
    U.uViewport.value.set(W, H); ov.pts.material.size = 3 * PR;
  }
  function dispose() {
    sorter.dispose(); ov.dispose(); mat.dispose();
    if (geo) geo.dispose(); texs.forEach(t => t.dispose());
  }

  setData(keep.packed || keep.gen || (keep.gen = generate()));
  applyOrient();
  return {
    update, render, resize, onTrig, onSeq, onDrone, onSection, onKey, setData, applyOrient, useGenerated,
    cut: () => camCut(true), count: () => data ? data.n : 0,
    sortInfo: () => (sorter.w ? 'worker ' : 'main ') + sorter.ms.toFixed(1) + 'ms', dispose,
  };
}
