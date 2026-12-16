// ryo_syn — core: renderer, shared audio engine + event bus, control panel, version registry,
// hot switching, drag & drop routing, shared final pass (monochrome / inversion / strobe), loop.
import * as THREE from 'three';
import { $, extOf } from './util.js';
import { Bus } from './bus.js';
import { AudioEngine } from './audio.js';
import { fullscreenPass, quadCam } from './shared.js';
import { VERSION_FACTORIES } from './versions/index.js';

const BUILD = '2.0';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const P = { bpm: 140, master: .8, glitch: .65, mono: false, invCh: false, strobe: !reduceMotion, camCut: true };
const keys = { S: false };
const engine = new AudioEngine(P);

/* ════════════════════════════════════════════════════════════════════
   RENDERER + SHARED FINAL PASS
   ════════════════════════════════════════════════════════════════════ */
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setClearColor(0x000000, 1);
const rtOut = new THREE.WebGLRenderTarget(4, 4, { samples: 4, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
// monochrome + black/white inversion that keeps the surgical red red (gray/red mixes invert like v1 always did)
const final = fullscreenPass({ tIn: { value: null }, uInvert: { value: 0 }, uMono: { value: 0 } }, /* glsl */`
  uniform sampler2D tIn; uniform float uInvert,uMono; varying vec2 vUv;
  void main(){
    vec3 col=clamp(texture2D(tIn,vUv).rgb,0.0,1.0);
    float redness=(col.r-max(col.g,col.b))/max(col.r,1e-3);
    float grayRed=step(abs(col.g-col.b),0.03)*step(col.g,col.r+0.001);
    float isRed=max(grayRed,smoothstep(0.55,0.8,redness));
    col=mix(col,mix(vec3(dot(col,vec3(0.299,0.587,0.114))),col,isRed),uMono);
    float m=min(col.r,min(col.g,col.b)), c=max(col.r-m,0.0);
    vec3 keepRed=vec3(1.0-m-c)+c*vec3(1.0,0.1,0.1);
    col=mix(col,mix(1.0-col,keepRed,isRed),uInvert);
    gl_FragColor=vec4(col,1.0);
  }`);
let PR = 1, time = 0, invFrames = 0, active = null;

/* ════════════════════════════════════════════════════════════════════
   PANEL  (cinder::params::InterfaceGl)
   ════════════════════════════════════════════════════════════════════ */
const UI = {
  ledLvl: 0, ledCol: '255,255,255', count: 0, lines: [], dirty: false, fpsAcc: 0, fpsN: 0, readouts: [],
  led(kind) {
    if (kind === 'drone') { if (this.ledLvl < .35) { this.ledLvl = .35; this.ledCol = '255,26,26'; } return; }
    this.ledLvl = 1; this.ledCol = kind === '/seq' ? '255,95,168' : '255,255,255';
  },
  osc(addr, e) {
    this.led(addr); this.count++;
    const ch = e.pan < -.3 ? 'L' : e.pan > .3 ? 'R' : 'C';
    let s;
    if (addr === '/sec') { s = `/sec   ,si  ${e.name} ${e.bars}`; $('secName').textContent = e.name; }
    else {
      const f = e.freq >= 1000 ? (e.freq / 1000).toFixed(2) + 'k' : e.freq.toFixed(1);
      s = `${addr.padEnd(6)} ,fffs ${e.intensity.toFixed(2)} ${f.padStart(6)} ${(e.dur * 1000).toFixed(1).padStart(5)}ms ${ch}`;
      if (addr === '/seq' && !e.stream) s += ` ${e.idx + 1}/${e.n}`;
      if (e.accent) s += ' !';
    }
    this.push(s); this.last = addr;
  },
  push(s) { this.lines.push(s); if (this.lines.length > 5) this.lines.shift(); this.dirty = true; },
  tick(dt) {
    this.ledLvl *= Math.exp(-dt / .07);
    const l = this.ledLvl, led = $('led');
    led.style.background = l > .03 ? `rgba(${this.ledCol},${.25 + .75 * l})` : '#2a1f24';
    led.style.boxShadow = l > .05 ? `0 0 ${4 + 10 * l}px rgba(${this.ledCol},${l})` : 'none';
    this.fpsAcc += dt; this.fpsN++;
    if (this.fpsAcc > .4) {
      $('fps').textContent = (this.fpsN / this.fpsAcc).toFixed(1); this.fpsAcc = 0; this.fpsN = 0;
      $('barNum').textContent = engine.bar;
      for (const r of this.readouts) r.el.textContent = r.get();
    }
    if (this.dirty) { $('log').textContent = this.lines.join('\n'); $('oscCount').textContent = this.count; $('lastAddr').textContent = this.last || '—'; this.dirty = false; }
  },
};
const note = s => UI.push(s);
const DROP_IDLE = [$('dropMsg').textContent, $('dropSub').innerHTML];
function dropUI(state, msg, sub) {
  const el = $('drop');
  el.classList.toggle('on', !!state); el.classList.toggle('busy', state === 'busy');
  $('dropMsg').textContent = msg || DROP_IDLE[0];
  if (sub) $('dropSub').textContent = sub; else $('dropSub').innerHTML = DROP_IDLE[1];
}

/* core API handed to every version */
let uiItems = [];
const core = {
  THREE, renderer, engine, P, keys, note, dropUI,
  get time() { return time; }, get PR() { return PR; },
  strobe(n) { invFrames = Math.max(invFrames, n); },
  pickFiles(accept, cb) { const f = $('fileIn'); f.accept = accept; f._cb = cb; f.click(); },
  syncUI() {
    for (const u of uiItems) {
      const v = u.v.params[u.it.key];
      if (u.it.t === 'range') { u.inp.value = v; u.out.textContent = (+v).toFixed(u.it.dec); }
      else { u.btn.textContent = v ? 'ON' : 'OFF'; u.btn.setAttribute('aria-pressed', !!v); }
    }
  },
};

/* global controls */
const setTog = (k, v) => { P[k] = v; const b = $(k); b.setAttribute('aria-pressed', v); b.textContent = v ? 'ON' : 'OFF'; };
for (const [k, dec] of [['bpm', 0], ['master', 2], ['glitch', 2]]) {
  const el = $(k), out = document.querySelector(`[data-for="${k}"]`);
  el.value = P[k];
  const upd = () => { P[k] = parseFloat(el.value); out.textContent = P[k].toFixed(dec); if (k === 'master') engine.setVolume(P.master); };
  el.addEventListener('input', upd); upd();
}
for (const k of ['mono', 'invCh', 'strobe', 'camCut']) { setTog(k, P[k]); $(k).addEventListener('click', e => { setTog(k, !P[k]); e.currentTarget.blur(); }); }
$('tbTitle').addEventListener('click', () => { const f = $('params').classList.toggle('folded'); $('tbFold').textContent = f ? '[+]' : '[–]'; });
$('fileIn').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length && e.target._cb) e.target._cb(f); });

/* dynamic section: the active version's own controls */
function buildVersionUI(v) {
  const box = $('vparams'); box.textContent = ''; uiItems = []; UI.readouts = [];
  const row = (cls, html) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; box.appendChild(d); return d; };
  const txt = x => typeof x === 'function' ? x() : (x || '');
  for (const it of v.ui) {
    if (it.t === 'sep') row('sep', '').textContent = it.label;
    else if (it.t === 'range') {
      const id = `vp_${v.id}_${it.key}`, d = row('row', `<label for="${id}"></label><input id="${id}" type="range" min="${it.min}" max="${it.max}" step="${it.step}"><span class="val"></span>`);
      d.querySelector('label').textContent = it.label;
      const inp = d.querySelector('input'), out = d.querySelector('.val');
      inp.addEventListener('input', () => { v.params[it.key] = parseFloat(inp.value); out.textContent = v.params[it.key].toFixed(it.dec); if (it.on) it.on(); });
      uiItems.push({ v, it, inp, out });
    } else if (it.t === 'toggle') {
      const d = row('row', `<label></label><span class="dim"></span><button class="tog" type="button"></button>`);
      d.querySelector('label').textContent = it.label; d.querySelector('.dim').textContent = it.hint || '';
      const btn = d.querySelector('button');
      btn.addEventListener('click', () => { v.params[it.key] = !v.params[it.key]; core.syncUI(); btn.blur(); if (it.on) it.on(); });
      uiItems.push({ v, it, btn });
    } else if (it.t === 'info') {
      const d = row('row', `<label></label><span class="clip"></span><span class="val"></span>`);
      d.querySelector('label').textContent = it.label;
      const mid = d.querySelector('.clip'), val = d.querySelector('.val');
      if (it.midId) mid.id = it.midId; if (it.id) val.id = it.id;
      mid.textContent = txt(it.mid); mid.title = mid.textContent;
      if (it.get) UI.readouts.push({ el: val, get: it.get });
    } else if (it.t === 'cycle') {
      const d = row('row', `<label></label><span class="clip"></span><button class="tog" type="button"></button>`);
      d.querySelector('label').textContent = it.label;
      const mid = d.querySelector('.clip'), btn = d.querySelector('button');
      mid.id = it.midId; btn.id = it.id; btn.textContent = txt(it.text);
      btn.addEventListener('click', () => { it.on(); btn.textContent = txt(it.text); btn.blur(); });
    } else if (it.t === 'buttons') {
      const d = row('btns', '');
      for (const b of it.items) {
        const el = document.createElement('button'); el.type = 'button'; el.textContent = b.label;
        el.addEventListener('click', () => { b.on(); el.blur(); }); d.appendChild(el);
      }
    } else if (it.t === 'drop') {
      const d = row('dropzone', ''); d.textContent = it.label; d.tabIndex = 0; d.setAttribute('role', 'button');
      d.addEventListener('click', it.on);
      d.addEventListener('keydown', e => { if (e.key === 'Enter') it.on(); });
    }
  }
  core.syncUI();
}

/* ════════════════════════════════════════════════════════════════════
   VERSION REGISTRY + HOT SWITCHING (the audio engine never stops)
   ════════════════════════════════════════════════════════════════════ */
const VERSIONS = {};
for (const make of VERSION_FACTORIES) { const v = make(core); VERSIONS[v.id] = v; }
const ORDER = Object.keys(VERSIONS);
ORDER.forEach((id, i) => {
  const v = VERSIONS[id], b = document.createElement('button');
  b.type = 'button'; b.dataset.v = id; b.title = `${v.label}  (key ${i + 1})`;
  b.textContent = `[ ${v.id} :: ${v.tag} ]`;
  b.addEventListener('click', () => { setVersion(id); b.blur(); });
  $('vsel').appendChild(b);
});
function setVersion(id) {
  const v = VERSIONS[id];
  if (!v || v === active) return;
  if (active) active.dispose();
  active = v;
  renderer.setClearColor(0x000000, 1);
  buildVersionUI(v);
  v.init();
  resize();
  for (const b of $('vsel').children) b.setAttribute('aria-pressed', b.dataset.v === id);
  $('capVer').textContent = v.label;
  $('vKeys').textContent = v.keys || '';
  note(`/ver   ${v.label}`);
  try { localStorage.setItem('ryo_syn.version', id); } catch (e) { /* storage may be unavailable */ }
  try { if (location.hash.slice(1) !== id) history.replaceState(null, '', '#' + id); } catch (e) { /* sandboxed */ }
}

/* events → active version */
Bus.on('trig', e => { UI.osc('/trig', e); if (active) active.onTrig(e); });
Bus.on('seq', e => { UI.osc('/seq', e); if (active) active.onSeq(e); });
Bus.on('drone', e => { UI.led('drone'); if (active && active.onDrone) active.onDrone(e); });
Bus.on('section', e => { UI.osc('/sec', e); if (active && active.onSection) active.onSection(e); });

/* engine start / stop */
const startBtn = $('start'), hint = $('hint');
async function toggleEngine() {
  startBtn.blur();
  try {
    if (!engine.running) {
      await engine.start();
      startBtn.textContent = 'ENGINE RUNNING — STOP'; startBtn.classList.add('on'); hint.classList.add('off');
    } else {
      engine.stop(); startBtn.textContent = 'INITIALIZE ENGINE'; startBtn.classList.remove('on');
    }
  } catch (err) { note('! audio: ' + (err && err.message || err)); }
}
startBtn.addEventListener('click', toggleEngine);
hint.addEventListener('click', () => { if (!engine.running) toggleEngine(); });

/* keyboard: shared shortcuts, the rest goes to the active version */
addEventListener('keydown', e => {
  if (e.target && e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) engine.forceTrig(); return; }
  if (k === 's') { keys.S = true; return; }
  if (e.repeat) return;
  if (k === 'i') setTog('invCh', !P.invCh);
  else if (k === 'h') $('params').classList.toggle('hidden');
  else if (/^[1-9]$/.test(k) && ORDER[+k - 1]) setVersion(ORDER[+k - 1]);
  else if (active && active.onKey) active.onKey(k);
});
addEventListener('keyup', e => { if (e.code === 'Space') e.preventDefault(); if (e.key.toLowerCase() === 's') keys.S = false; });
addEventListener('blur', () => { keys.S = false; });

/* drag & drop: the file goes to the version that reads it (switching to it if needed) */
function routeFiles(list) {
  const files = [...list], exts = files.map(f => extOf(f.name));
  const reads = v => (v.accept || []).some(x => exts.includes(x));
  const target = reads(active) ? active : ORDER.map(id => VERSIONS[id]).find(reads);
  if (!target) {
    note('! load: unsupported file');
    dropUI('busy', 'UNSUPPORTED FILE', ORDER.map(id => `${id}: .${VERSIONS[id].accept.join(' .')}`).join('   ·   '));
    setTimeout(() => dropUI(null), 2000);
    return;
  }
  if (target !== active) setVersion(target.id);
  target.onDrop(files);
}
const hasFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
let dragDepth = 0;
addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; if (!$('drop').classList.contains('busy')) dropUI('on'); });
addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; if (!$('drop').classList.contains('busy')) dropUI(null); } });
addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; dropUI(null); if (e.dataTransfer.files.length) routeFiles(e.dataTransfer.files); });

/* launch from a file on git: ?src=models/scan.glb (a file in this repo), a raw URL,
   or a github.com/…/blob/… link — the file is fetched and routed like a drop */
function gitRaw(url) {
  const m = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/);
  return m ? `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}` : url;
}
async function loadFromURL(input) {
  const url = gitRaw(input.trim());
  if (!url) return;
  const name = decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || 'model');
  note(`/load  ${name}  ← url`); dropUI('busy', 'FETCHING ' + name, url);
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const file = new File([await r.blob()], name);
    dropUI(null); routeFiles([file]);
  } catch (err) {
    note('! load: ' + (err && err.message || err));
    dropUI('busy', 'COULD NOT FETCH ' + name, String(err && err.message || err) + ' — the host must allow cross-origin reads (GitHub raw files do)');
    setTimeout(() => dropUI(null), 3200);
  }
}
$('srcUrl').addEventListener('keydown', e => { if (e.key === 'Enter') { loadFromURL(e.target.value); e.target.blur(); } });

/* ════════════════════════════════════════════════════════════════════
   RESIZE + LOOP
   ════════════════════════════════════════════════════════════════════ */
function resize() {
  PR = Math.min(devicePixelRatio || 1, 2);
  const w = innerWidth, h = innerHeight, W = Math.floor(w * PR), H = Math.floor(h * PR);
  renderer.setPixelRatio(PR); renderer.setSize(w, h, false);
  rtOut.setSize(W, H);
  if (active) active.resize(w, h, W, H, PR);
}
addEventListener('resize', resize);

const AV_LEAD = 1 / 60;   // one frame ahead: the displayed image lands with the sound being heard
const audio = { dt: 0, running: false, rms: 0, hasWave: false, waveL: engine.waveL, waveR: engine.waveR };
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(.05, Math.max(0, (now - last) / 1000)); last = now; time += dt;
  if (engine.running) Bus.flush(engine.now() + AV_LEAD);
  audio.dt = dt; audio.running = engine.running;
  audio.hasWave = engine.running && engine.readWave();
  if (audio.hasWave) { let s = 0; for (const v of engine.waveL) { const x = (v - 128) / 128; s += x * x; } audio.rms = Math.sqrt(s / engine.waveL.length); } else audio.rms = 0;
  if (active) { active.update(time, audio); active.render(renderer, rtOut); }
  final.u.tIn.value = rtOut.texture;
  final.u.uMono.value = P.mono ? 1 : 0;
  final.u.uInvert.value = (P.invCh ? 1 : 0) ^ (invFrames > 0 ? 1 : 0);
  if (invFrames > 0) invFrames--;
  renderer.setRenderTarget(null); renderer.render(final.s, quadCam);
  UI.tick(dt);
}

/* boot: #v2 in the URL, else the last version used, else v1 */
const fromHash = () => { const h = location.hash.slice(1); return VERSIONS[h] ? h : null; };
let saved = null; try { saved = localStorage.getItem('ryo_syn.version'); } catch (e) { /* no storage */ }
$('build').textContent = 'v' + BUILD;
setVersion(fromHash() || (VERSIONS[saved] ? saved : ORDER[0]));
addEventListener('hashchange', () => { const h = fromHash(); if (h) setVersion(h); });
const qSrc = new URLSearchParams(location.search).get('src');
if (qSrc) { $('srcUrl').value = qSrc; loadFromURL(qSrc); }
requestAnimationFrame(frame);
window.ryo = { version: BUILD, engine, P, Bus, core, VERSIONS, setVersion, get active() { return active; } };
