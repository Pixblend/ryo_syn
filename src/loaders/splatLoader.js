// ryo_syn — Gaussian splat loader: .splat (antimatter15 32-byte layout) and .ply
// (3DGS training output with scale_* / rot_* / f_dc_* / opacity, or a plain point cloud).
// Output "raw" splats in source space; prepareSplats() rotates, normalises, culls and packs them.
import * as THREE from 'three';
import { extOf, yieldUI } from '../util.js';

export const SPLAT_EXT = ['splat', 'ply'];
export const SPLAT_ACCEPT = '.splat,.ply';
export const MAX_SPLATS = 500000;
export const TW = 2048;                        // data-texture width (must match the shader)
const SH_C0 = 0.28209479177387814;

/* raw layout: { n, pos[n*3], scale[n*3], rot[n*4] (x,y,z,w), col[n*4] (r,g,b,opacity 0..1), kind } */
function alloc(n, kind) {
  return { n, kind, pos: new Float32Array(n * 3), scale: new Float32Array(n * 3), rot: new Float32Array(n * 4), col: new Float32Array(n * 4) };
}

function parseSplat(buf) {
  const n = Math.floor(buf.byteLength / 32);
  if (!n) throw new Error('empty .splat file');
  const f = new Float32Array(buf, 0, n * 8), u = new Uint8Array(buf), r = alloc(n, '3dgs');
  for (let i = 0; i < n; i++) {
    r.pos[i * 3] = f[i * 8]; r.pos[i * 3 + 1] = f[i * 8 + 1]; r.pos[i * 3 + 2] = f[i * 8 + 2];
    r.scale[i * 3] = f[i * 8 + 3]; r.scale[i * 3 + 1] = f[i * 8 + 4]; r.scale[i * 3 + 2] = f[i * 8 + 5];
    const o = i * 32;
    r.col[i * 4] = u[o + 24] / 255; r.col[i * 4 + 1] = u[o + 25] / 255; r.col[i * 4 + 2] = u[o + 26] / 255; r.col[i * 4 + 3] = u[o + 27] / 255;
    let w = (u[o + 28] - 128) / 128, x = (u[o + 29] - 128) / 128, y = (u[o + 30] - 128) / 128, z = (u[o + 31] - 128) / 128;
    const l = Math.hypot(x, y, z, w) || 1;
    r.rot[i * 4] = x / l; r.rot[i * 4 + 1] = y / l; r.rot[i * 4 + 2] = z / l; r.rot[i * 4 + 3] = w / l;
  }
  return r;
}

const PLY_SIZE = { char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2, int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
function plyHeader(buf) {
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 1 << 16)));
  const end = head.indexOf('end_header');
  if (end < 0) throw new Error('not a PLY file');
  const len = head.indexOf('\n', end) + 1, lines = head.slice(0, end).split(/\r?\n/);
  let format = '', n = 0, inVertex = false; const props = [];
  for (const ln of lines) {
    const w = ln.trim().split(/\s+/);
    if (w[0] === 'format') format = w[1];
    else if (w[0] === 'element') { inVertex = w[1] === 'vertex'; if (inVertex) n = +w[2]; }
    else if (w[0] === 'property' && inVertex && w[1] !== 'list') props.push({ type: w[1], name: w[2] });
  }
  return { format, n, props, len };
}
function parse3DGSPly(buf, h) {
  if (h.format !== 'binary_little_endian') throw new Error('3DGS .ply must be binary_little_endian');
  const off = {}; let stride = 0;
  for (const p of h.props) { off[p.name] = { o: stride, t: p.type }; stride += PLY_SIZE[p.type] || 4; }
  const dv = new DataView(buf, h.len), r = alloc(h.n, '3dgs');
  const rd = (base, p) => p.t === 'double' || p.t === 'float64' ? dv.getFloat64(base + p.o, true) : dv.getFloat32(base + p.o, true);
  const P = k => off[k];
  const px = P('x'), py = P('y'), pz = P('z'), s0 = P('scale_0'), s1 = P('scale_1'), s2 = P('scale_2');
  const q0 = P('rot_0'), q1 = P('rot_1'), q2 = P('rot_2'), q3 = P('rot_3'), c0 = P('f_dc_0'), c1 = P('f_dc_1'), c2 = P('f_dc_2'), op = P('opacity');
  for (let i = 0; i < h.n; i++) {
    const b = i * stride;
    r.pos[i * 3] = rd(b, px); r.pos[i * 3 + 1] = rd(b, py); r.pos[i * 3 + 2] = rd(b, pz);
    r.scale[i * 3] = Math.exp(rd(b, s0)); r.scale[i * 3 + 1] = Math.exp(rd(b, s1)); r.scale[i * 3 + 2] = Math.exp(rd(b, s2));
    const w = rd(b, q0), x = rd(b, q1), y = rd(b, q2), z = rd(b, q3), l = Math.hypot(x, y, z, w) || 1;
    r.rot[i * 4] = x / l; r.rot[i * 4 + 1] = y / l; r.rot[i * 4 + 2] = z / l; r.rot[i * 4 + 3] = w / l;
    r.col[i * 4] = Math.min(1, Math.max(0, .5 + SH_C0 * rd(b, c0)));
    r.col[i * 4 + 1] = Math.min(1, Math.max(0, .5 + SH_C0 * rd(b, c1)));
    r.col[i * 4 + 2] = Math.min(1, Math.max(0, .5 + SH_C0 * rd(b, c2)));
    r.col[i * 4 + 3] = 1 / (1 + Math.exp(-rd(b, op)));
  }
  return r;
}
async function parseCloudPly(buf) {   // plain point cloud (or mesh vertices): isotropic splats sized by density
  const { PLYLoader } = await import('three/addons/loaders/PLYLoader.js');
  const g = new PLYLoader().parse(buf), pa = g.attributes.position, ca = g.attributes.color, n = pa.count;
  if (!n) throw new Error('PLY has no vertices');
  g.computeBoundingBox();
  const diag = g.boundingBox.getSize(new THREE.Vector3()).length(), sig = diag * .5 / Math.sqrt(n);   // ~ surface spacing
  const r = alloc(n, 'cloud');
  for (let i = 0; i < n; i++) {
    r.pos[i * 3] = pa.getX(i); r.pos[i * 3 + 1] = pa.getY(i); r.pos[i * 3 + 2] = pa.getZ(i);
    r.scale[i * 3] = r.scale[i * 3 + 1] = r.scale[i * 3 + 2] = sig;
    r.rot[i * 4 + 3] = 1;
    if (ca) { r.col[i * 4] = ca.getX(i); r.col[i * 4 + 1] = ca.getY(i); r.col[i * 4 + 2] = ca.getZ(i); }
    else r.col[i * 4] = r.col[i * 4 + 1] = r.col[i * 4 + 2] = .78;
    r.col[i * 4 + 3] = .75;
  }
  g.dispose();
  return r;
}

// files → { raw, name, rot } — rot = default 90° X steps (3DGS / COLMAP scenes are y-down → 180°)
export async function loadSplatFiles(files, log) {
  const main = files.find(f => SPLAT_EXT.includes(extOf(f.name)));
  if (!main) throw new Error('v2 takes .splat or .ply');
  const mb = (main.size / 1048576).toFixed(1);
  log.stage('LOADING ' + main.name, `${mb} MB — decoding gaussians…`);
  log.note(`/load  ${main.name}  ${mb}MB`);
  await yieldUI();
  const buf = await main.arrayBuffer();
  let raw;
  if (extOf(main.name) === 'splat') raw = parseSplat(buf);
  else {
    const h = plyHeader(buf), names = new Set(h.props.map(p => p.name));
    raw = ['scale_0', 'rot_0', 'f_dc_0', 'opacity'].every(k => names.has(k)) ? parse3DGSPly(buf, h) : await parseCloudPly(buf);
  }
  return { raw, name: main.name, rot: raw.kind === '3dgs' ? 2 : 1 };
}

// rotate (X, 90° steps) → optionally normalise into the stage frame (robust 3–97 % bounds) → cull → cap → pack
export function prepareSplats(raw, rotSteps, normalize) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -rotSteps * Math.PI / 2);
  const a = -rotSteps * Math.PI / 2, ca = Math.round(Math.cos(a)), sa = Math.round(Math.sin(a));
  const n0 = raw.n, stride = Math.max(1, Math.ceil(n0 / MAX_SPLATS));
  let cx = 0, cy = 0, cz = 0, k = 1;
  if (normalize) {
    const m = Math.min(n0, 40000), xs = new Float32Array(m), ys = new Float32Array(m), zs = new Float32Array(m);
    for (let j = 0; j < m; j++) {
      const i = Math.floor(j / m * n0), x = raw.pos[i * 3], y = raw.pos[i * 3 + 1], z = raw.pos[i * 3 + 2];
      xs[j] = x; ys[j] = y * ca - z * sa; zs[j] = y * sa + z * ca;
    }
    const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))];
    xs.sort(); ys.sort(); zs.sort();
    const lo = [pct(xs, .03), pct(ys, .03), pct(zs, .03)], hi = [pct(xs, .97), pct(ys, .97), pct(zs, .97)];
    cx = (lo[0] + hi[0]) / 2; cy = (lo[1] + hi[1]) / 2; cz = (lo[2] + hi[2]) / 2;
    k = 2.3 / (Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1);
  }
  const cap = Math.ceil(n0 / stride), TH = Math.max(1, Math.ceil(cap / TW)), sz = TW * TH * 4;
  const A = new Float32Array(sz), B = new Float32Array(sz), C = new Float32Array(sz), D = new Float32Array(sz), centers = new Float32Array(cap * 3);
  const qi = new THREE.Quaternion();
  let n = 0;
  for (let i = 0; i < n0; i += stride) {
    const x0 = raw.pos[i * 3], y0 = raw.pos[i * 3 + 1], z0 = raw.pos[i * 3 + 2];
    const x = (x0 - cx) * k, y = ((y0 * ca - z0 * sa) - cy) * k, z = ((y0 * sa + z0 * ca) - cz) * k;
    const sx = raw.scale[i * 3] * k, sy = raw.scale[i * 3 + 1] * k, sz2 = raw.scale[i * 3 + 2] * k, op = raw.col[i * 4 + 3];
    if (normalize && (x * x + y * y + z * z > 20 || Math.max(sx, sy, sz2) > .45 || op < .02)) continue;   // background & floaters
    const o = n * 4;
    A[o] = x; A[o + 1] = y; A[o + 2] = z; A[o + 3] = op;
    B[o] = sx; B[o + 1] = sy; B[o + 2] = sz2; B[o + 3] = Math.random();
    qi.set(raw.rot[i * 4], raw.rot[i * 4 + 1], raw.rot[i * 4 + 2], raw.rot[i * 4 + 3]).premultiply(q);
    C[o] = qi.x; C[o + 1] = qi.y; C[o + 2] = qi.z; C[o + 3] = qi.w;
    D[o] = raw.col[i * 4]; D[o + 1] = raw.col[i * 4 + 1]; D[o + 2] = raw.col[i * 4 + 2];
    centers[n * 3] = x; centers[n * 3 + 1] = y; centers[n * 3 + 2] = z;
    n++;
  }
  if (n < 4) throw new Error('no usable splats after culling');
  return { n, TH, A, B, C, D, centers: centers.slice(0, n * 3) };
}
