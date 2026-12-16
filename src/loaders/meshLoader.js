// ryo_syn — mesh loader: .glb (Draco) / .gltf (+.bin) / .obj / .ply / .stl → flat arrays → welded,
// normalised BufferGeometry ready for a version's renderer. No fetch: every file is read locally.
import * as THREE from 'three';
import { extOf, yieldUI } from '../util.js';

export const MESH_EXT = ['glb', 'gltf', 'obj', 'ply', 'stl'];
export const MESH_ACCEPT = '.glb,.gltf,.bin,.obj,.ply,.stl';
const ADDONS = 'three/addons/';
const DRACO_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/draco_decoder.js';

// Draco (KHR_draco_mesh_compression): pure-JS decoder injected as a <script> on demand — no fetch, no wasm.
export const DracoShim = {
  p: null,
  load() {
    return this.p || (this.p = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = DRACO_URL; s.async = true;
      s.onload = () => window.DracoDecoderModule().then(res, rej);
      s.onerror = () => { this.p = null; rej(new Error('Draco decoder could not be loaded')); };
      document.head.appendChild(s);
    }));
  },
  preload() { this.load().catch(() => {}); return this; },
  decodeDracoFile(buffer, done, ids, types, _cs, fail) {
    this.load().then(d => {
      const dec = new d.Decoder(), arr = new Int8Array(buffer);
      let geo;
      try {
        const type = dec.GetEncodedGeometryType(arr); let dg, st;
        if (type === d.TRIANGULAR_MESH) { dg = new d.Mesh(); st = dec.DecodeArrayToMesh(arr, arr.byteLength, dg); }
        else if (type === d.POINT_CLOUD) { dg = new d.PointCloud(); st = dec.DecodeArrayToPointCloud(arr, arr.byteLength, dg); }
        else throw new Error('unknown Draco geometry type');
        if (!st.ok() || dg.ptr === 0) throw new Error('Draco decode failed: ' + st.error_msg());
        geo = new THREE.BufferGeometry();
        const DT = { Float32Array: d.DT_FLOAT32, Int8Array: d.DT_INT8, Int16Array: d.DT_INT16, Int32Array: d.DT_INT32, Uint8Array: d.DT_UINT8, Uint16Array: d.DT_UINT16, Uint32Array: d.DT_UINT32 };
        for (const name in ids) {
          const T = globalThis[types[name]] || Float32Array, at = dec.GetAttributeByUniqueId(dg, ids[name]);
          const nc = at.num_components(), nv = dg.num_points() * nc, bl = nv * T.BYTES_PER_ELEMENT, ptr = d._malloc(bl);
          dec.GetAttributeDataArrayForAllPoints(dg, at, DT[T.name], bl, ptr);
          geo.setAttribute(name, new THREE.BufferAttribute(new T(d.HEAPF32.buffer, ptr, nv).slice(), nc)); d._free(ptr);
        }
        if (type === d.TRIANGULAR_MESH) {
          const ni = dg.num_faces() * 3, ptr = d._malloc(ni * 4);
          dec.GetTrianglesUInt32Array(dg, ni * 4, ptr);
          geo.setIndex(new THREE.BufferAttribute(new Uint32Array(d.HEAPF32.buffer, ptr, ni).slice(), 1)); d._free(ptr);
        }
        d.destroy(dg);
      } catch (e) { d.destroy(dec); return fail ? fail(e) : console.error(e); }
      d.destroy(dec); done(geo);
    }, e => fail && fail(e));
  },
};

// glTF: materials/textures are dropped before parsing (geometry is all ryo_ needs — and 8K scan textures cost seconds).
// A .gltf (+ .bin files or data: URIs) is repacked in memory into a single GLB, so nothing has to be fetched.
const TEX_EXT = /^(KHR_texture_|EXT_texture_|MSFT_texture_|KHR_materials_|KHR_lights|EXT_lights)/;
function readGLB(buf) {
  const dv = new DataView(buf);
  if (buf.byteLength < 20 || dv.getUint32(0, true) !== 0x46546C67) throw new Error('not a binary glTF (.glb)');
  let off = 12, json = null, bin = null;
  while (off + 8 <= buf.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true), chunk = buf.slice(off + 8, off + 8 + len);
    if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(chunk)); else if (type === 0x004E4942) bin = chunk;
    off += 8 + len;
  }
  if (!json) throw new Error('GLB has no JSON chunk');
  return { json, bin };
}
function writeGLB(json, bin) {
  const enc = new TextEncoder().encode(JSON.stringify(json)), jl = (enc.length + 3) & ~3, bl = bin ? (bin.byteLength + 3) & ~3 : 0;
  const total = 20 + jl + (bin ? 8 + bl : 0), out = new ArrayBuffer(total), dv = new DataView(out), u8 = new Uint8Array(out);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jl, true); dv.setUint32(16, 0x4E4F534A, true); u8.set(enc, 20); u8.fill(0x20, 20 + enc.length, 20 + jl);
  if (bin) { const o = 20 + jl; dv.setUint32(o, bl, true); dv.setUint32(o + 4, 0x004E4942, true); u8.set(new Uint8Array(bin), o + 8); }
  return out;
}
function stripMaterials(json) {
  delete json.materials; delete json.textures; delete json.images; delete json.samplers;
  for (const m of json.meshes || []) for (const p of m.primitives || []) delete p.material;
  for (const k of ['extensionsUsed', 'extensionsRequired']) if (json[k]) json[k] = json[k].filter(e => !TEX_EXT.test(e));
  if (json.extensions) for (const k in json.extensions) if (TEX_EXT.test(k)) delete json.extensions[k];
}
async function packGLTF(main, files) {
  const json = JSON.parse(await main.text()), byName = new Map(files.map(f => [f.name, f])), parts = [];
  let total = 0;
  for (const b of json.buffers || []) {
    if (!b.uri) throw new Error('glTF buffer without uri');
    let ab;
    if (b.uri.startsWith('data:')) { const s = atob(b.uri.slice(b.uri.indexOf(',') + 1)), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); ab = u.buffer; }
    else { const f = byName.get(decodeURIComponent(b.uri).split('/').pop()); if (!f) throw new Error(`missing "${decodeURIComponent(b.uri)}" — drop it together with the .gltf`); ab = await f.arrayBuffer(); }
    b._off = total; parts.push([total, ab]); total = (total + ab.byteLength + 3) & ~3;
  }
  const bin = new Uint8Array(total); for (const [o, ab] of parts) bin.set(new Uint8Array(ab), o);
  for (const v of json.bufferViews || []) { v.byteOffset = (v.byteOffset || 0) + json.buffers[v.buffer]._off; v.buffer = 0; }
  json.buffers = total ? [{ byteLength: total }] : [];
  return writeGLB(json, total ? bin.buffer : null);
}

// flatten every mesh (or, failing that, every point cloud) of a scene into world-space arrays
export function extract(root) {
  root.updateMatrixWorld(true);
  const meshes = [], clouds = [];
  root.traverse(o => { if (!o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return; if (o.isMesh) meshes.push(o); else if (o.isPoints) clouds.push(o); });
  const isPts = !meshes.length, list = isPts ? clouds : meshes;
  if (!list.length) throw new Error('no mesh or point cloud found in file');
  let nv = 0, ni = 0;
  for (const o of list) { const g = o.geometry; nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count - g.attributes.position.count % 3; }
  const pos = new Float32Array(nv * 3), idx = isPts ? null : new Uint32Array(ni);
  const nrm = isPts && list.every(o => o.geometry.attributes.normal) ? new Float32Array(nv * 3) : null;
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  let vo = 0, io = 0;
  for (const o of list) {
    const g = o.geometry, pa = g.attributes.position, m = o.matrixWorld;
    for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(m); pos[(vo + i) * 3] = v.x; pos[(vo + i) * 3 + 1] = v.y; pos[(vo + i) * 3 + 2] = v.z; }
    if (nrm) { nm.getNormalMatrix(m); const na = g.attributes.normal; for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(na, i).applyMatrix3(nm).normalize(); nrm.set([v.x, v.y, v.z], (vo + i) * 3); } }
    if (idx) {
      if (g.index) { for (let k = 0; k < g.index.count; k++) idx[io + k] = vo + g.index.getX(k); io += g.index.count; }
      else { const c = pa.count - pa.count % 3; for (let k = 0; k < c; k++) idx[io + k] = vo + k; io += c; }
    }
    vo += pa.count;
  }
  return { pos, idx, nrm, isPts };
}
// weld coincident vertices (quantised hash) so noise displacement along normals opens no cracks
export function weld(pos, idx, tol) {
  const n = pos.length / 3, inv = 1 / tol, B = 131072, O = 65536, map = new Map(), remap = new Uint32Array(n), out = new Float32Array(pos.length);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const key = ((Math.round(pos[i * 3] * inv) + O) * B + Math.round(pos[i * 3 + 1] * inv) + O) * B + Math.round(pos[i * 3 + 2] * inv) + O;
    let j = map.get(key);
    if (j === undefined) { j = m++; map.set(key, j); out[j * 3] = pos[i * 3]; out[j * 3 + 1] = pos[i * 3 + 1]; out[j * 3 + 2] = pos[i * 3 + 2]; }
    remap[i] = j;
  }
  const I = new Uint32Array(idx.length); let t = 0;
  for (let k = 0; k < idx.length; k += 3) {
    const a = remap[idx[k]], b = remap[idx[k + 1]], c = remap[idx[k + 2]];
    if (a !== b && b !== c && a !== c) { I[t++] = a; I[t++] = b; I[t++] = c; }
  }
  return { pos: out.slice(0, m * 3), idx: I.slice(0, t) };
}

// rotate (X axis, 90° steps), centre and scale into the bust's frame → BufferGeometry
export function prepareMeshGeometry(s, rot) {
  const a = -rot * Math.PI / 2, ca = Math.round(Math.cos(a)), sa = Math.round(Math.sin(a));
  const stride = s.isPts ? Math.max(1, Math.ceil(s.pos.length / 3 / 2.5e6)) : 1;   // cap clouds at ~2.5M points
  const n = Math.floor(s.pos.length / 3 / stride), pos = new Float32Array(n * 3), nrm = s.isPts ? new Float32Array(n * 3) : null;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const o = i * stride * 3, x = s.pos[o], y = s.pos[o + 1] * ca - s.pos[o + 2] * sa, z = s.pos[o + 1] * sa + s.pos[o + 2] * ca;
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    if (x < mn[0]) mn[0] = x; if (y < mn[1]) mn[1] = y; if (z < mn[2]) mn[2] = z;
    if (x > mx[0]) mx[0] = x; if (y > mx[1]) mx[1] = y; if (z > mx[2]) mx[2] = z;
    if (nrm && s.nrm) { nrm[i * 3] = s.nrm[o]; nrm[i * 3 + 1] = s.nrm[o + 1] * ca - s.nrm[o + 2] * sa; nrm[i * 3 + 2] = s.nrm[o + 1] * sa + s.nrm[o + 2] * ca; }
  }
  const dim = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1, k = 2.15 / dim;
  const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  for (let i = 0; i < n; i++) { pos[i * 3] = (pos[i * 3] - c[0]) * k; pos[i * 3 + 1] = (pos[i * 3 + 1] - c[1]) * k - .19; pos[i * 3 + 2] = (pos[i * 3 + 2] - c[2]) * k; }
  const g = new THREE.BufferGeometry();
  if (s.isPts) {
    if (!s.nrm) for (let i = 0; i < n; i++) {   // no normals in the cloud: radial pseudo-normals
      const x = pos[i * 3], y = pos[i * 3 + 1] + .19, z = pos[i * 3 + 2], l = Math.hypot(x, y, z) || 1;
      nrm[i * 3] = x / l; nrm[i * 3 + 1] = y / l; nrm[i * 3 + 2] = z / l;
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  } else {
    const w = weld(pos, s.idx, 2e-5);
    if (!w.idx.length) throw new Error('mesh has no valid triangles');
    g.setAttribute('position', new THREE.BufferAttribute(w.pos, 3)); g.setIndex(new THREE.BufferAttribute(w.idx, 1));
    g.computeVertexNormals();
  }
  g.computeBoundingSphere();
  return { g, isPts: s.isPts };
}

// parse the dropped files → { src, name, ext, rot }   (log: { note(text), stage(title, sub) })
export async function loadMeshFiles(files, log) {
  const main = files.find(f => MESH_EXT.includes(extOf(f.name)));
  if (!main) throw new Error('unsupported file — use .glb .gltf .obj .ply .stl');
  const ext = extOf(main.name), mb = (main.size / 1048576).toFixed(1);
  log.stage('LOADING ' + main.name, `${mb} MB — parsing…`);
  log.note(`/load  ${main.name}  ${mb}MB`);
  await yieldUI();
  let root;
  if (ext === 'glb' || ext === 'gltf') {
    const raw = ext === 'glb' ? await main.arrayBuffer() : await packGLTF(main, files);
    const { json, bin } = readGLB(raw); stripMaterials(json);
    const used = json.extensionsUsed || [], buf = writeGLB(json, bin);
    const { GLTFLoader } = await import(ADDONS + 'loaders/GLTFLoader.js');
    const ld = new GLTFLoader();
    if (used.includes('KHR_draco_mesh_compression')) { log.note('/load  draco → js decoder'); ld.setDRACOLoader(DracoShim); }
    if (used.includes('EXT_meshopt_compression')) {
      const { MeshoptDecoder } = await import(ADDONS + 'libs/meshopt_decoder.module.js');
      try { await MeshoptDecoder.ready; } catch (e) { throw new Error('meshopt-compressed glTF: decoder unavailable here, export without meshopt'); }
      ld.setMeshoptDecoder(MeshoptDecoder);
    }
    root = (await ld.parseAsync(buf, '')).scene;
  } else if (ext === 'obj') {
    const { OBJLoader } = await import(ADDONS + 'loaders/OBJLoader.js');
    root = new OBJLoader().parse(await main.text());
  } else if (ext === 'ply') {
    const { PLYLoader } = await import(ADDONS + 'loaders/PLYLoader.js');
    const g = new PLYLoader().parse(await main.arrayBuffer());
    root = g.index ? new THREE.Mesh(g) : new THREE.Points(g);
  } else {
    const { STLLoader } = await import(ADDONS + 'loaders/STLLoader.js');
    root = new THREE.Mesh(new STLLoader().parse(await main.arrayBuffer()));
  }
  log.stage('WELDING ' + main.name, 'normals, normalisation, surface sampler…');
  await yieldUI();
  const src = extract(root);
  root.traverse(o => o.geometry && o.geometry.dispose());
  return { src, name: main.name, ext, rot: (ext === 'stl' || ext === 'ply') ? 1 : 0 };   // scans & CAD are usually Z-up
}
