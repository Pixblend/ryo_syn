// ryo_syn — shared rendering pieces: colour management, GLSL noise, the procedural bust, fullscreen passes.
import * as THREE from 'three';
import { clamp, lerp, ss } from './util.js';

THREE.ColorManagement.enabled = false;   // raw colours everywhere: #ff1a1a stays exactly #ff1a1a

export const RED = [1, .102, .102];      // surgical red #ff1a1a

export const NOISE = /* glsl */`
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float h11(float n){return fract(sin(n)*43758.5453123);}
`;

/* ── Procedural sculpture (bust, ryo_ style) ───────────────────────── */
export const BUST_H = 280, BUST_R = 256;
const H = BUST_H, R = BUST_R;
export function buildBust() {
  const prof = [[0, -1.25], [.56, -1.25], [.64, -1.12], [.675, -.86], [.66, -.62], [.6, -.45], [.47, -.32], [.28, -.225], [.185, -.11], [.172, .03], [.205, .125], [.285, .215], [.328, .35], [.334, .52], [.3, .68], [.21, .805], [0, .868]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  const pts = new THREE.SplineCurve(prof).getSpacedPoints(H);
  const pos = new Float32Array((H + 1) * (R + 1) * 3);
  const ringW = new Float32Array(H + 1);
  for (let j = 0; j <= H; j++) {
    let r = pts[j].x, y = pts[j].y;
    if (j === 0 || j === H) r = 0;
    const torso = ss(-.12, -.36, y);
    const ax = lerp(.9, 1.62, torso), az = lerp(1.07, .66, torso), zo = lerp(.035, -.015, torso);
    ringW[j] = r * ax;
    for (let i = 0; i <= R; i++) {
      const a = i / R * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), fr = sa > 0 ? 1 : 0;
      let x = r * ca * ax, z = r * sa * az + zo * (r > 0 ? 1 : 0), yy = y;
      // features: nose, brow ridge, chin, eye sockets, occiput, pecs, shoulder slope
      z += fr * .056 * Math.exp(-((ca / .12) ** 2)) * Math.exp(-(((y - .4) / .065) ** 2));
      z += fr * .022 * Math.exp(-((ca / .5) ** 2)) * Math.exp(-(((y - .5) / .03) ** 2));
      z += fr * .045 * Math.exp(-((ca / .34) ** 2)) * Math.exp(-(((y - .16) / .05) ** 2));
      z -= fr * .022 * Math.exp(-(((Math.abs(ca) - .34) / .1) ** 2)) * Math.exp(-(((y - .455) / .04) ** 2));
      z -= (1 - fr) * .045 * Math.exp(-(((y - .5) / .17) ** 2));
      z += fr * .03 * torso * Math.exp(-(((Math.abs(ca) - .4) / .25) ** 2)) * Math.exp(-(((y + .72) / .16) ** 2));
      yy -= .085 * ss(-.2, -.46, y) * ca * ca * Math.min(1, r / .5);
      const o = (j * (R + 1) + i) * 3; pos[o] = x; pos[o + 1] = yy; pos[o + 2] = z;
    }
  }
  const idx = new Uint32Array(H * R * 6); let k = 0;
  for (let j = 0; j < H; j++) for (let i = 0; i < R; i++) {
    const a = j * (R + 1) + i, b = a + R + 1, c = b + 1, d = a + 1;
    idx[k++] = a; idx[k++] = b; idx[k++] = d; idx[k++] = b; idx[k++] = c; idx[k++] = d;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  // orientation: normals point outwards
  let jm = 0; for (let j = 0; j <= H; j++) if (ringW[j] > ringW[jm]) jm = j;
  const nrm = g.attributes.normal.array, test = (jm * (R + 1)) * 3;
  if (nrm[test] < 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } g.index.needsUpdate = true; g.computeVertexNormals(); }
  // weld: seam and poles share one normal (no cracks under displacement)
  for (let j = 0; j <= H; j++) {
    const a = j * (R + 1) * 3, b = (j * (R + 1) + R) * 3;
    for (let c = 0; c < 3; c++) { const m = (nrm[a + c] + nrm[b + c]) / 2; nrm[a + c] = nrm[b + c] = m; }
  }
  for (const [j, s] of [[0, -1], [H, 1]]) for (let i = 0; i <= R; i++) { const o = (j * (R + 1) + i) * 3; nrm[o] = 0; nrm[o + 1] = s; nrm[o + 2] = 0; }
  g.computeBoundingSphere();
  return { g, ringW };
}

/* ── Fullscreen passes ─────────────────────────────────────────────── */
export const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.PlaneGeometry(2, 2);
export const QV = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }`;
export function fullscreenPass(uniforms, fs) {
  const m = new THREE.ShaderMaterial({ uniforms, vertexShader: QV, fragmentShader: fs, depthTest: false, depthWrite: false });
  const s = new THREE.Scene(), q = new THREE.Mesh(quadGeo, m); q.frustumCulled = false; s.add(q);
  return { m, s, u: m.uniforms, dispose() { m.dispose(); } };
}
