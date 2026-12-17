// ryo_syn — core: renderer, shared audio engine + event bus, control panel, version registry,
// hot switching, drag & drop / URL routing, shared final pass (monochrome / inversion / strobe), loop.
import * as THREE from 'three';
import { $, extOf, fmtK, clamp } from './util.js';
import { Bus } from './bus.js';
import { AudioEngine } from './audio.js';
import { fullscreenPass, quadCam } from './shared.js';
import { VERSION_FACTORIES } from './versions/index.js';
import { Library } from './library.js';

const BUILD = '3.4';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const AUDIO_EXT = ['wav', 'mp3', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'aif', 'aiff', 'opus', 'webm'];
const AUDIO_ACCEPT = AUDIO_EXT.map(e => '.' + e).join(',') + ',audio/*';
const P = {
  bpm: 140, master: .8, section: 'auto', sampleMix: .5,                 // audio
  dry: 1, revWet: .35, revSize: 2.6, delWet: .28, delTime: 321, delFb: .42, // fx returns
  fx: { sub: { rev: 0, del: 0 }, click: { rev: 0, del: 1 }, noise: { rev: 1, del: 0 }, fm: { rev: 1, del: 0 }, air: { rev: 1, del: 0 }, smp: { rev: 1, del: 1 } },
  glitch: 1, mono: false, keepRed: true, invCh: false, strobe: !reduceMotion,          // look
  camCut: true, orbit: 1, spin: 1, rotStep: 90,                           // camera & orientation
  morph: { time: 2.5, stretch: .75, auto: 'off', autoTarget: 'sources', onLoad: true, fx: true },   // morphing (sources, effects, scenes, versions)
};
const keys = { S: false };
const engine = new AudioEngine(P);

/* ════════════════════════════════════════════════════════════════════
   RENDERER + SHARED FINAL PASS
   ════════════════════════════════════════════════════════════════════ */
const renderer = new THREE.WebGLRenderer({ canvas: $('c'), antialias: false, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setClearColor(0x000000, 1);
const rtOut = new THREE.WebGLRenderTarget(4, 4, { samples: 4, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
const rtPrev = new THREE.WebGLRenderTarget(4, 4, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });   // last frame of the version we leave
const copyPass = fullscreenPass({ tIn: { value: null } }, `uniform sampler2D tIn; varying vec2 vUv; void main(){ gl_FragColor = texture2D(tIn, vUv); }`);
// monochrome + black/white inversion that keeps the surgical red red (gray/red mixes invert like v1 always did)
// + the global glitch (every version): torn bands, displaced / copied blocks, smeared lines, red tear, noise lines
const final = fullscreenPass({ tIn: { value: null }, uInvert: { value: 0 }, uMono: { value: 0 }, uKeepRed: { value: 1 }, uGl: { value: 0 }, uSeed: { value: 0 }, uFade: { value: 1 }, tPrev: { value: null }, uX: { value: -1 }, uXS: { value: .75 } }, /* glsl */`
  uniform sampler2D tIn, tPrev; uniform float uInvert,uMono,uKeepRed,uGl,uSeed,uFade,uX,uXS; varying vec2 vUv;
  float h11(float n){return fract(sin(n)*43758.5453123);}
  float h21(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453123);}
  void main(){
    vec2 uv=vUv; float g=uGl, tear=0.0, inv=0.0;
    if(g>0.001){
      float nb=floor(mix(14.0,96.0,h11(uSeed)));
      float band=floor(vUv.y*nb), hb=h11(band*1.37+uSeed);
      if(hb<0.2*g){ uv.x+=(h11(band*9.1+uSeed*2.0)-0.5)*0.42*g; tear=1.0; }             // torn horizontal bands
      vec2 grid=vec2(floor(mix(3.0,16.0,h11(uSeed+3.0))),floor(mix(5.0,42.0,h11(uSeed+5.0))));
      vec2 cell=floor(vUv*grid); float hc=h21(cell+uSeed);
      if(hc<0.11*g) uv+=(vec2(h21(cell*1.3+uSeed),h21(cell*2.1+uSeed))-0.5)*vec2(0.5,0.18)*g;   // displaced / copied blocks
      if(hc<0.022*g) inv=1.0;
      if(h11(band*4.7+uSeed*3.0)<0.1*g) uv.x=mix(uv.x,h11(band*2.3+uSeed),0.94);          // smeared lines (one column stretched)
      uv=fract(uv);
    }
    vec3 col=clamp(texture2D(tIn,uv).rgb,0.0,1.0);
    if(uX>=0.0){   // version cross-morph: band by band, the old frame slides out smeared while the new one slides in
      float band=floor(vUv.y*110.0), hb=h11(band*3.1+7.0);
      float w=smoothstep(hb*0.7,hb*0.7+0.3,uX), m=sin(3.14159*w);
      vec2 pu=uv, nu=uv;
      pu.x+=(h11(band*5.7)-0.5)*uXS*w*0.9; nu.x-=(h11(band*2.3)-0.5)*uXS*(1.0-w)*0.9;
      if(hb<0.4){ float x0=h11(band*1.9+3.0); pu.x=mix(pu.x,x0,uXS*m*0.9); nu.x=mix(nu.x,x0,uXS*m*0.9); }   // smeared lines
      vec3 pc=clamp(texture2D(tPrev,fract(pu)).rgb,0.0,1.0), nc=clamp(texture2D(tIn,fract(nu)).rgb,0.0,1.0);
      col=mix(pc,nc,w)+vec3(m*0.12*step(0.92,h11(band+floor(uX*30.0))));
    }
    if(g>0.001){
      col.r=max(col.r,texture2D(tIn,fract(uv+vec2(0.018*g*tear,0.0))).r*tear);                // red channel tear
      float ln=step(1.0-0.03*g,h11(floor(vUv.y*380.0)+uSeed*7.0));
      col=mix(col,vec3(h11(floor(vUv.x*64.0)+uSeed)),ln*0.55);                                  // noise lines
      col=mix(col,1.0-col,inv);
    }
    float redness=(col.r-max(col.g,col.b))/max(col.r,1e-3);
    float grayRed=step(abs(col.g-col.b),0.03)*step(col.g,col.r+0.001);
    float isRed=max(grayRed,smoothstep(0.55,0.8,redness))*uKeepRed;
    col=mix(col,mix(vec3(dot(col,vec3(0.299,0.587,0.114))),col,isRed),uMono);
    float m=min(col.r,min(col.g,col.b)), c=max(col.r-m,0.0);
    vec3 keepRed=vec3(1.0-m-c)+c*vec3(1.0,0.1,0.1);
    col=mix(col,mix(1.0-col,keepRed,isRed),uInvert);
    gl_FragColor=vec4(col*uFade,1.0);
  }`);
let PR = 1, time = 0, invFrames = 0, active = null, dragDepth = 0;

/* ════════════════════════════════════════════════════════════════════
   OSC MONITOR — the events come from the internal sequencer (simulated OSC),
   nothing is received from the network
   ════════════════════════════════════════════════════════════════════ */
const OSC = {
  ledLvl: 0, ledCol: '255,255,255', lines: [], dirty: false, n: { '/trig': 0, '/seq': 0, '/sec': 0 },
  led(kind) {
    if (kind === 'drone') { if (this.ledLvl < .35) { this.ledLvl = .35; this.ledCol = '255,26,26'; } return; }
    this.ledLvl = 1; this.ledCol = kind === '/seq' ? '255,95,168' : '255,255,255';
  },
  msg(addr, e) {
    this.led(addr); this.n[addr]++;
    const ch = e.pan < -.3 ? 'L' : e.pan > .3 ? 'R' : 'C';
    let s;
    if (addr === '/sec') s = `/sec   ,si  ${e.name} ${e.bars}`;
    else {
      const f = e.freq >= 1000 ? (e.freq / 1000).toFixed(2) + 'k' : e.freq.toFixed(1);
      s = `${addr.padEnd(6)} ,fffs ${e.intensity.toFixed(2)} ${f.padStart(6)} ${(e.dur * 1000).toFixed(1).padStart(5)}ms ${ch}`;
      if (addr === '/seq' && !e.stream) s += ` ${e.idx + 1}/${e.n}`;
      if (e.accent) s += ' !';
    }
    this.push(s); this.last = addr;
  },
  push(s) { this.lines.push(s); if (this.lines.length > 5) this.lines.shift(); this.dirty = true; },
};
const note = s => OSC.push(s);
const DROP_IDLE = [$('dropMsg').textContent, $('dropSub').innerHTML];
function dropUI(state, msg, sub) {
  const el = $('drop');
  el.classList.toggle('on', !!state); el.classList.toggle('busy', state === 'busy');
  $('dropMsg').textContent = msg || DROP_IDLE[0];
  if (sub) $('dropSub').textContent = sub; else $('dropSub').innerHTML = DROP_IDLE[1];
}

/* ════════════════════════════════════════════════════════════════════
   PANEL — declarative items rendered into collapsible sections.
   Every item carries `help`, shown as a tooltip when hovered.
   ════════════════════════════════════════════════════════════════════ */
function render(box, items, obj) {
  const out = { ctl: [], reads: [] };
  box.textContent = '';
  const val = it => it.get ? it.get() : (it.obj || obj)[it.key];
  const put = (it, v) => { if (it.set) it.set(v); else (it.obj || obj)[it.key] = v; if (it.on) it.on(v); };
  for (const it of items) {
    const el = document.createElement('div');
    if (it.help) { el.dataset.help = it.help; el.title = it.help; }
    const lab = () => { const l = document.createElement('label'); l.textContent = it.label; return l; };
    if (it.t === 'sub') { el.className = 'sub'; el.textContent = it.label; }
    else if (it.t === 'note') { el.className = 'note'; el.textContent = it.text; }
    else if (it.t === 'range') {
      el.className = 'row';
      const inp = document.createElement('input'), o = document.createElement('span'), l = lab();
      inp.type = 'range'; inp.min = it.min; inp.max = it.max; inp.step = it.step; o.className = 'val';
      inp.id = ('p_' + (it.key || it.label)).replace(/\W/g, '_') + '_' + Math.random().toString(36).slice(2, 6); l.htmlFor = inp.id;
      const fmt = v => (+v).toFixed(it.dec) + (it.unit || '');
      inp.addEventListener('input', () => { put(it, parseFloat(inp.value)); o.textContent = fmt(val(it)); });
      el.append(l, inp, o);
      out.ctl.push(() => { const v = val(it); inp.value = v; o.textContent = fmt(v); });
    } else if (it.t === 'toggle') {
      el.className = 'row';
      const hint = document.createElement('span'), btn = document.createElement('button');
      hint.className = 'dim'; hint.textContent = it.hint || ''; btn.className = 'tog'; btn.type = 'button';
      if (it.key === 'invCh') btn.classList.add('red');
      btn.addEventListener('click', () => { put(it, !val(it)); syncUI(); btn.blur(); });
      el.append(lab(), hint, btn);
      out.ctl.push(() => { const v = !!val(it); btn.textContent = v ? 'ON' : 'OFF'; btn.setAttribute('aria-pressed', v); });
    } else if (it.t === 'select') {   // segmented control: every option visible, the active one lit
      el.className = 'block';
      const seg = document.createElement('div'); seg.className = 'seg';
      for (const op of it.options) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = op; b.dataset.v = op;
        b.addEventListener('click', () => { put(it, op); syncUI(); b.blur(); });
        seg.appendChild(b);
      }
      el.append(lab(), seg);
      out.ctl.push(() => { const v = val(it); for (const b of seg.children) b.setAttribute('aria-pressed', b.dataset.v === v); });
    } else if (it.t === 'info') {
      el.className = 'row';
      const mid = document.createElement('span'), v = document.createElement('span');
      mid.className = 'clip'; v.className = 'val';
      el.append(lab(), mid, v);
      const upd = () => { if (it.mid) { mid.textContent = typeof it.mid === 'function' ? it.mid() : it.mid; mid.title = mid.textContent; } if (it.get) v.textContent = it.get(); };
      out.ctl.push(upd); out.reads.push(upd);
    } else if (it.t === 'buttons') {
      el.className = it.wrap ? 'btns wrap' : 'btns';
      for (const b of it.items) {
        const x = document.createElement('button'); x.type = 'button';
        const label = () => typeof b.label === 'function' ? b.label() : b.label;
        x.textContent = label();
        if (b.help) { x.dataset.help = b.help; x.title = b.help; }
        x.addEventListener('click', () => { b.on(); syncUI(); x.blur(); });
        el.appendChild(x);
        out.ctl.push(() => { x.textContent = label(); if (b.active) x.setAttribute('aria-pressed', !!b.active()); });
      }
    } else if (it.t === 'drop') {     // the same drop box everywhere: click to browse, or drop onto it (or anywhere)
      el.className = 'dropzone'; el.tabIndex = 0; el.setAttribute('role', 'button');
      const t = document.createElement('b'), s = document.createElement('span');
      el.append(t, s);
      el.addEventListener('click', it.on);
      el.addEventListener('keydown', e => { if (e.key === 'Enter') it.on(); });
      el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('hot'); });
      el.addEventListener('dragleave', () => el.classList.remove('hot'));
      el.addEventListener('drop', e => {
        e.preventDefault(); e.stopPropagation(); el.classList.remove('hot'); dragDepth = 0; dropUI(null);
        if (e.dataTransfer.files.length) it.files([...e.dataTransfer.files]);
      });
      out.ctl.push(() => { t.textContent = it.title(); s.textContent = it.sub(); });
    } else if (it.t === 'text') {
      el.className = 'row';
      const inp = document.createElement('input');
      inp.type = 'text'; inp.spellcheck = false; inp.placeholder = it.placeholder || ''; inp.className = 'txt';
      if (it.id) inp.id = it.id;
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { it.on(inp.value); inp.blur(); } });
      el.append(lab(), inp);
    } else if (it.t === 'list') {
      el.className = 'list';
      out.ctl.push(() => {
        el.textContent = '';
        const rows = it.rows();
        if (!rows.length) { const e = document.createElement('div'); e.className = 'dim pad'; e.textContent = it.empty; el.appendChild(e); }
        rows.forEach((r, i) => {
          const d = document.createElement('div'); d.className = 'li';
          const n = document.createElement('span'); n.className = 'clip'; n.textContent = r; n.title = r;
          const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.title = 'remove this sample';
          x.addEventListener('click', () => { it.remove(i); syncUI(); });
          d.append(n, x); el.appendChild(d);
        });
      });
    } else if (it.t === 'layers') {   // one row per scene element: ON/OFF + SOLO
      el.className = 'layers';
      const L = it.obj;
      for (const ly of it.items) {
        const r = document.createElement('div'); r.className = 'row lrow';
        if (ly.help) { r.dataset.help = ly.help; r.title = ly.help; }
        const l = document.createElement('label'); l.textContent = ly.label;
        const solo = document.createElement('button'); solo.type = 'button'; solo.className = 'solo'; solo.textContent = 'SOLO';
        const tg = document.createElement('button'); tg.type = 'button'; tg.className = 'tog';
        if (ly.solo === false) solo.style.visibility = 'hidden';
        tg.addEventListener('click', () => { L[ly.key] = !L[ly.key]; syncUI(); tg.blur(); });
        solo.addEventListener('click', () => {
          if (ly.soloSet) { ly.soloSet(L); syncUI(); solo.blur(); return; }
          const only = it.items.filter(x => x.solo !== false);
          const already = only.every(x => L[x.key] === (x.key === ly.key));
          for (const x of only) L[x.key] = already ? true : x.key === ly.key;   // second click restores all
          syncUI(); solo.blur();
        });
        r.append(l, solo, tg); el.appendChild(r);
        out.ctl.push(() => { tg.textContent = L[ly.key] ? 'ON' : 'OFF'; tg.setAttribute('aria-pressed', !!L[ly.key]); });
      }
    } else if (it.t === 'matrix') {   // tracks × effects on/off grid
      el.className = 'matrix';
      const head = document.createElement('div'); head.className = 'mrow mhead';
      head.innerHTML = '<span></span>' + it.cols.map(c => `<span>${c[1]}</span>`).join('');
      el.appendChild(head);
      for (const [key, label, help] of it.rows) {
        const r = document.createElement('div'); r.className = 'mrow';
        if (help) { r.dataset.help = help; r.title = help; }
        const l = document.createElement('label'); l.textContent = label; r.appendChild(l);
        for (const [ck] of it.cols) {
          const b = document.createElement('button'); b.type = 'button'; b.className = 'tog';
          b.addEventListener('click', () => { it.obj[key][ck] = it.obj[key][ck] ? 0 : 1; it.on(); syncUI(); b.blur(); });
          r.appendChild(b);
          out.ctl.push(() => { const v = !!it.obj[key][ck]; b.textContent = v ? 'ON' : '·'; b.setAttribute('aria-pressed', v); });
        }
        el.appendChild(r);
      }
    } else if (it.t === 'html') { el.className = it.cls || ''; el.innerHTML = it.html; }
    if (it.dim) out.ctl.push(() => el.classList.toggle('off', !!it.dim()));   // greyed: belongs to an inactive option
    box.appendChild(el);
  }
  return out;
}
let staticUI = [], versionUI = [];
function syncUI() { for (const s of [...staticUI, ...versionUI]) for (const f of s.ctl) f(); }

/* core API handed to every version */
const core = {
  THREE, renderer, engine, P, keys, note, dropUI, syncUI, rebuildUI, Library, glitch: a => glitchHit(a),
  get time() { return time; }, get PR() { return PR; },
  strobe(n) { invFrames = Math.max(invFrames, n); },
  pickFiles(accept, cb) { const f = $('fileIn'); f.accept = accept; f._cb = cb; f.click(); },
};
$('fileIn').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length && e.target._cb) e.target._cb(f); });

/* ════════════════════════════════════════════════════════════════════
   VERSION REGISTRY + HOT SWITCHING (the audio engine never stops)
   ════════════════════════════════════════════════════════════════════ */
const VERSIONS = {};
for (const make of VERSION_FACTORIES) { const v = make(core); VERSIONS[v.id] = v; }
const ORDER = Object.keys(VERSIONS);
ORDER.forEach((id, i) => {
  const v = VERSIONS[id], b = document.createElement('button');
  b.type = 'button'; b.dataset.v = id;
  b.dataset.help = b.title = `${v.label} — key ${i + 1}. Switching keeps the audio running and remembers each version's settings, file and orientation.`;
  b.textContent = `[ ${v.id} :: ${v.tag} ]`;
  b.addEventListener('click', () => { setVersion(id); b.blur(); });
  $('vsel').appendChild(b);
});

/* ── static sections: audio, camera & orientation, look, osc ─────── */
const AUDIO_UI = [
  { t: 'info', label: 'engine', mid: () => engine.running ? 'live synthesis · running' : 'live synthesis · stopped',
    help: 'Every sound is synthesized live in the browser with the Web Audio API: sine sub-bass with a pitch drop, filtered white / sample-and-hold noise clicks, FM drones hard-panned L/R, resonant noise. No audio file is used, unless you drop your own samples below.' },
  { t: 'range', key: 'bpm', label: 'bpm', min: 0, max: 500, step: 1, dec: 0,
    help: 'Tempo of the sequencer (16th-note grid, ratchets down to 1/128). 0 freezes the sequencer: only the drones keep sounding.' },
  { t: 'range', key: 'master', label: 'master', min: 0, max: 1, step: .01, dec: 2, on: () => engine.setVolume(P.master),
    help: 'Output volume (a limiter at -3 dB catches the peaks).' },
  { t: 'sub', label: 'samples' },
  { t: 'drop', title: () => 'DROP AUDIO SAMPLES', sub: () => 'wav · mp3 · ogg · flac · m4a — first 3 s kept, 4 max — or click',
    on: () => core.pickFiles(AUDIO_ACCEPT, addSamples), files: f => addSamples(f),
    help: 'Your own sounds join the engine: cut into stuttered grains inside the bursts (/seq), replacing some clicks (/trig), and played on impacts. Each file is reduced to its first 3 seconds, mono, normalized. You can also drop audio anywhere on the screen.' },
  { t: 'list', rows: () => engine.samples.map(s => `${s.name}  ${s.dur.toFixed(2)}s${s.trimmed ? ' (cut to 3 s)' : ''}`), remove: i => engine.removeSample(i), empty: 'no sample — 100 % synthesis' },
  { t: 'range', key: 'sampleMix', label: 'sample mix', min: 0, max: 1, step: .01, dec: 2, on: () => engine.setMix(),
    help: 'Crossfade between the synthesis and your samples. 0 = pure synthesis · 0.5 = both at full level, samples replace half the clicks and burst voices · 1 = only the samples (silence if none is loaded). The visuals keep reacting either way.' },
];
const fxOn = () => engine.setFX();
const FX_UI = [
  { t: 'matrix', obj: P.fx, on: fxOn, cols: [['rev', 'REVERB'], ['del', 'DELAY']],
    help: 'Send matrix: which tracks feed the reverb and the delay. ON = the track is sent to that effect.',
    rows: [
      ['sub', 'sub bass', 'The sine sub-bass hits (40–70 Hz).'],
      ['click', 'clicks', 'Filtered white-noise clicks, pops and high bleeps, single hits and bursts.'],
      ['noise', 'noise / S&H', 'Sample-and-hold and crackle noise bursts (digital grit).'],
      ['fm', 'FM drones', 'The two FM voices: metallic grains hard-panned L/R and the low drone.'],
      ['air', 'metallic air', 'Noise through narrow resonators: the metallic breath under everything.'],
      ['smp', 'samples', 'Your dropped audio samples.'],
    ] },
  { t: 'range', key: 'dry', label: 'dry', min: 0, max: 1, step: .01, dec: 2, on: fxOn, help: 'Level of the direct (unprocessed) sound of every track. 0 = only the effect returns.' },
  { t: 'sub', label: 'reverb' },
  { t: 'range', key: 'revWet', label: 'reverb wet', min: 0, max: 1, step: .01, dec: 2, on: fxOn, help: 'Return level of the reverb (only tracks switched ON in the matrix feed it).' },
  { t: 'range', key: 'revSize', label: 'reverb size', min: .2, max: 8, step: .1, dec: 1, unit: 's', on: fxOn, help: 'Length of the reverb tail in seconds (small room → huge hall).' },
  { t: 'sub', label: 'delay' },
  { t: 'range', key: 'delWet', label: 'delay wet', min: 0, max: 1, step: .01, dec: 2, on: fxOn, help: 'Return level of the stereo ping-pong delay.' },
  { t: 'range', key: 'delTime', label: 'delay time', min: 10, max: 1500, step: 1, dec: 0, unit: 'ms', on: fxOn, help: 'Time between echoes. Tip: 60000 / bpm / 4 = one 16th note (≈107 ms at 140 bpm).' },
  { t: 'range', key: 'delFb', label: 'feedback', min: 0, max: .92, step: .01, dec: 2, on: fxOn, help: 'How many echoes: 0 = a single repeat, 0.9 = long, darkening trails.' },
];
const STRUCTURE_UI = [
  { t: 'select', label: 'section', key: 'section', options: ['auto', 'pulse', 'fracture', 'stream', 'void'], on: () => engine.lockSection(),
    help: 'Structure of the music. pulse = regular sub hits and clicks · fracture = sparse hits, tense silences, many bursts · stream = continuous 1/32 data stream · void = near silence ending on an impact. auto = the engine moves between them by itself. A choice starts on the next bar.' },
  { t: 'info', label: 'now playing', mid: () => engine.sectionName ? engine.sectionName + (P.section === 'auto' ? '' : ' (locked)') : '—', get: () => 'bar ' + engine.bar,
    help: 'Section currently playing and bar counter.' },
];
const CAMERA_UI = [
  { t: 'toggle', key: 'camCut', label: 'Cam Cut Auto', hint: 'hard cuts',
    help: 'Hard camera cuts to a new framing on impacts and section changes. Off = the camera only orbits. CUT NOW / key C cut by hand.' },
  { t: 'range', key: 'orbit', label: 'orbit speed', min: 0, max: 4, step: .05, dec: 2,
    help: 'Speed of the slow camera orbit around the subject (0 = still camera).' },
  { t: 'range', key: 'spin', label: 'subject spin', min: 0, max: 4, step: .05, dec: 2,
    help: 'Speed at which the subject itself turns on its vertical axis (0 = no spin).' },
  { t: 'buttons', items: [
    { label: 'CUT NOW', on: () => active && active.cut(), help: 'Jump to a new camera framing (key C).' },
    { label: 'RESET VIEW', on: () => Object.assign(nav, { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 }), help: 'Forget the mouse navigation (also: double-click on the 3D view).' },
  ] },
  { t: 'note', text: 'mouse on the 3D view: left drag = orbit · wheel = zoom · right drag (or shift+drag) = pan · double-click = reset' },
  { t: 'sub', label: 'orientation of the source' },
  { t: 'range', key: 'rotStep', label: 'rotation step', min: 1, max: 180, step: 1, dec: 0, unit: '°', on: () => syncUI(),
    help: 'Angle added by each rotation button below (key O = X+, Shift+O = X−). Works on any source: procedural, generated or loaded.' },
  { t: 'buttons', items: ['x', 'y', 'z'].flatMap(a => [-1, 1].map(s => ({
    label: () => `${a.toUpperCase()}${s < 0 ? '−' : '+'}${P.rotStep}°`, on: () => rotate(a, s),
    help: `Rotate the source around the world ${a.toUpperCase()} axis by ${s < 0 ? 'minus ' : ''}the rotation step.` }))) },
  { t: 'buttons', items: [{ label: 'RESET ORIENTATION', on: () => { if (active) active.resetOrient(); note('/orient  reset'); }, help: 'Back to the source\'s original orientation.' }] },
];
const LOOK_UI = [
  { t: 'range', key: 'glitch', label: 'glitchIntensity', min: 0, max: 2, step: .01, dec: 2,
    help: 'Strength of the glitch and of the reactions to the sound, for every version: torn bands, displaced and copied blocks, smeared lines, red tear, noise lines on each /trig and /seq, plus particle kicks, quantise and slicing. 1 = strong, 2 = brutal.' },
  { t: 'toggle', key: 'mono', label: 'Monochrome', hint: 'all greys', help: 'Turns every colour to grey (the surgical red too, unless keep the red is on).' },
  { t: 'toggle', key: 'keepRed', label: 'keep the red', hint: '#ff1a1a', help: 'Protects the surgical red (#ff1a1a): it stays red in Monochrome and in the black / white inversion. Off = the red is greyed / inverted like everything else.' },
  { t: 'toggle', key: 'invCh', label: 'invCh', hint: 'black / white', help: 'Permanent negative: white background, black geometry; the red stays red. Key I.' },
  { t: 'toggle', key: 'strobe', label: 'strobe', hint: '1–3 frame flash', help: 'Flashes of 1 to 3 inverted frames on strong impacts. Turn off if flashing images bother you.' },
];
const OSC_UI = [
  { t: 'html', cls: 'row', html: '<label>OSC RcvMsg</label><span class="ledw"><i id="led2" class="led"></i><span id="lastAddr2">—</span></span><span class="val" id="oscCount2">0</span>',
    help: 'Flashes on every event of the internal sequencer: white = /trig (hits), pink = /seq (burst grains), dim red = drone grains. These messages are generated by the audio engine itself (simulated OSC) and sent to the visuals with sample-accurate timing; nothing is received from the network.' },
  { t: 'info', label: 'counts', mid: () => `/trig ${OSC.n['/trig']} · /seq ${OSC.n['/seq']} · /sec ${OSC.n['/sec']}`, help: 'Events dispatched since load, per address.' },
  { t: 'html', html: '<pre id="log"></pre>', help: 'Last messages: address, type tags, intensity, frequency, duration, channel L/C/R, position in the burst, ! = accent impact.' },
  { t: 'buttons', items: [{ label: 'SEND /trig', on: () => engine.forceTrig(), help: 'Fire an impact by hand (key Space).' }] },
];
staticUI = [
  render($('secAudio'), AUDIO_UI, P), render($('secStruct'), STRUCTURE_UI, P), render($('secFx'), FX_UI, P), render($('secCam'), CAMERA_UI, P),
  render($('secLook'), LOOK_UI, P), render($('secOsc'), OSC_UI, P),
];

/* ── per-version sections: 3D load, 3D source, algorithm ─────────── */
function loadUI(v) {
  const other = ORDER.filter(id => id !== v.id && VERSIONS[id].accept.length).map(id => `${id}: ${VERSIONS[id].load.formats}`).join(' · ');
  return [
    { t: 'info', label: 'source', mid: () => v.info().name, get: () => fmtK(v.info().count),
      help: `What ${v.id} is drawing now, and its number of ${v.load.unit}.` },
    { t: 'drop', title: () => `DROP A 3D FILE — ${v.id}`, sub: () => `${v.load.formats} — or click to browse`,
      on: () => core.pickFiles(v.load.accept, routeFiles), files: f => routeFiles(f),
      help: `${v.id} reads ${v.load.formats}. You can also drop anywhere on the screen. A file meant for another version (${other}) switches to it automatically.` },
    { t: 'buttons', items: [{ label: `DEFAULT: ${v.load.defaultLabel}`, on: () => v.reset(), help: 'Forget the loaded file and go back to the built-in subject.' }] },
  ];
}
/* MORPH: shared settings (P.morph), one button per library source; v1 and v3 implement v.morph */
function morphUI(v) {
  const sc = scenesOf(v);
  return [
    { t: 'info', label: 'now', mid: () => (SM.on ? `scene → ${SM.to.name} ${Math.round(SM.t * 100)}% · ` : '') + v.morph.status(), help: 'The source on screen, or the morph in progress and its progress.' },
    { t: 'sub', label: 'effects' },
    { t: 'buttons', wrap: true, items: v.morph.effects().map(fx => ({ ...fx })) },
    { t: 'sub', label: 'scenes' },
    { t: 'buttons', wrap: true, items: [
      ...sc.map(s => ({ label: '→ ' + s.name, active: () => SM.last === s, on: () => morphScene(s),
        help: `Morph every setting (look, audio, FX, camera and the ${v.id} settings) into scene ${s.name}.` })),
      { label: '+ save scene', on: saveScene, help: 'Save every current setting as a new scene for this version (kept in this browser).' },
      ...(sc.length ? [{ label: '× clear', on: () => { SCENES = SCENES.filter(s => s.ver !== v.id); saveScenes(); SM.last = null; rebuildUI(); }, help: 'Delete the scenes of this version.' }] : []),
    ] },
    { t: 'sub', label: 'sources' },
    { t: 'buttons', wrap: true, items: Library.entries.map(e => ({ label: '→ ' + Library.label(e), active: () => v.morph.target() === e.id,
      on: () => v.morph.to(e.id), help: `Morph the point cloud into "${e.name}". Every mesh or image you drop is added here (up to 8), for v1 and v3.` })) },
    { t: 'range', key: 'time', label: 'morph time', min: .2, max: 10, step: .1, dec: 1, unit: 's',
      help: 'Duration of a morph (sources, effects, scenes). The points leave in a sweep, so each one travels for a part of this time. Switching version cross-morphs for 0.4 × this time.' },
    { t: 'range', key: 'stretch', label: 'morph stretch', min: 0, max: 1, step: .01, dec: 2,
      help: 'How much the image is smeared horizontally during a morph: slit-scan stretch in v1, points drawn out into lines in v3. 0 = clean morph.' },
    { t: 'select', key: 'auto', label: 'auto morph', options: ['off', 'section', '4 bars', '1 bar'],
      help: 'Morph to the next source by itself: on every new music section, every 4 bars, or every bar (needs the engine running and at least 2 sources).' },
    { t: 'select', key: 'autoTarget', label: 'auto target', options: ['sources', 'effects', 'scenes', 'all'],
      help: 'What auto morph moves to: the next source, the next effect (render mode in v1, generator in v3), the next saved scene, or any of them at random.' },
    { t: 'toggle', key: 'fx', label: 'morph effects', hint: 'smooth changes', help: 'ON: changing a render mode, the plexus source, a v3 generator or a link algorithm morphs over the morph time, and so do scenes. OFF: they change at once.' },
    { t: 'toggle', key: 'onLoad', label: 'morph on load', hint: 'dropped file', help: 'ON: a dropped file arrives through a morph. OFF: it replaces the subject at once.' },
  ];
}
function rebuildUI() { if (active) { buildVersionUI(active); syncUI(); } }
function buildVersionUI(v) {
  versionUI = [render($('secLayers'), [{ t: 'layers', obj: v.params.layers, items: v.ui.layers,
      help: 'Show or hide each element of the scene. SOLO keeps only that element.' }], v.params),
    render($('secLoad'), loadUI(v), v.params), render($('secSource'), v.ui.source, v.params), render($('secAlgo'), v.ui.algo, v.params),
    render($('secMorph'), v.morph ? morphUI(v) : [], P.morph)];
  $('boxMorph').style.display = v.morph ? '' : 'none';
  $('boxLoad').style.display = v.accept.length ? '' : 'none';   // staged versions read no file yet
  $('hMorph').textContent = `MORPH — ${v.id}`;
  $('hLayers').textContent = `LAYERS — ${v.id}`;
  $('hSource').textContent = `3D SOURCE — ${v.id}`;
  $('hAlgo').textContent = `ALGORITHM — ${v.id} :: ${v.tag}`;
}
function rotate(axis, sign) {
  if (!active) return;
  active.orient(axis, sign * P.rotStep);
  note(`/orient  ${axis.toUpperCase()}${sign < 0 ? '-' : '+'}${P.rotStep}°`);
}
const trans = { phase: null, t: 0, dur: 1, skip: 0 };
function setVersion(id) {
  const v = VERSIONS[id];
  if (!v || v === active) return;
  if (active) {   // keep the last frame of the old version, switch at once (the frozen frame hides the build), then cross-morph
    copyPass.u.tIn.value = rtOut.texture; renderer.setRenderTarget(rtPrev); renderer.render(copyPass.s, quadCam); renderer.setRenderTarget(null);
    trans.phase = 'x'; trans.t = 0; trans.skip = 2; trans.dur = clamp(P.morph.time * .4, .5, 2.5);
    gl.env = Math.max(gl.env, .5); gl.seed = Math.random() * 100;
  }
  switchTo(v, id);
}
function switchTo(v, id) {
  if (active) active.dispose();
  active = v;
  renderer.setClearColor(0x000000, 1);
  buildVersionUI(v);
  v.init();
  resize();
  for (const b of $('vsel').children) b.setAttribute('aria-pressed', b.dataset.v === id);
  $('capVer').textContent = v.label;
  $('vKeys').textContent = v.keys ? v.keys + ' · ' : '';
  note(`/ver   ${v.label}`);
  syncUI();
  try { localStorage.setItem('ryo_syn.version', id); } catch (e) { /* storage may be unavailable */ }
  try { if (location.hash.slice(1) !== id) history.replaceState(null, '', location.pathname + location.search + '#' + id); } catch (e) { /* sandboxed */ }
}

/* collapsible sections (all folded at start); help = native tooltip on hover */
for (const h of document.querySelectorAll('.sec')) {
  h.dataset.help = h.title = 'Click to fold / unfold this section.';
  h.addEventListener('click', () => h.parentElement.classList.toggle('closed'));
}
for (const e of document.querySelectorAll('#params [data-help]')) e.title = e.dataset.help;   // static header items: full help as tooltip
$('tbTitle').addEventListener('click', () => { const f = $('params').classList.toggle('folded'); $('tbFold').textContent = f ? '[+]' : '[–]'; });

/* events → active version */
const gl = { env: 0, seed: 0 };
function glitchHit(a) { if (a > gl.env * .7) gl.seed = Math.random() * 100; gl.env = Math.max(gl.env, a); }
Bus.on('trig', e => { OSC.msg('/trig', e); glitchHit(e.intensity * P.glitch * (e.accent ? 1.1 : .55)); if (active) active.onTrig(e); });
Bus.on('seq', e => { OSC.msg('/seq', e); if (!e.stream) glitchHit(e.intensity * P.glitch * .45); if (active) active.onSeq(e); });
Bus.on('drone', e => { OSC.led('drone'); if (active && active.onDrone) active.onDrone(e); });
Bus.on('section', e => { OSC.msg('/sec', e); if (active && active.onSection) active.onSection(e); if (P.morph.auto === 'section') autoMorph(); });
/* auto morph: next library source, on sections or every N bars */
let morphBar = 0;
function autoMorph() {
  if (!active || !active.morph) return;
  const kinds = [];
  if (/sources|all/.test(P.morph.autoTarget) && Library.entries.length > 1) kinds.push('src');
  if (/effects|all/.test(P.morph.autoTarget) && active.morph.cycle) kinds.push('fx');
  if (/scenes|all/.test(P.morph.autoTarget) && scenesOf(active).length > 1) kinds.push('scene');
  const k = kinds[(Math.random() * kinds.length) | 0];
  if (k === 'src') { const i = Library.index(active.morph.target()); active.morph.to(Library.entries[(i + 1) % Library.entries.length].id); }
  else if (k === 'fx') active.morph.cycle();
  else if (k === 'scene') { const sc = scenesOf(active), i = sc.indexOf(SM.last); morphScene(sc[(i + 1) % sc.length]); }
  syncUI();
}

/* SCENES: snapshots of every setting (core + the version's own), morphed into one another.
   Numbers glide over the morph time; on / off and choices switch at the start (render modes, plexus source
   and v3 generators then morph by themselves). Saved in this browser. */
const SCENE_SKIP = new Set(['master', 'rotStep', 'section', 'morph', 'layers']);
let SCENES = [];
try { SCENES = JSON.parse(localStorage.getItem('ryo_syn.scenes') || '[]'); } catch (e) { SCENES = []; }
const saveScenes = () => { try { localStorage.setItem('ryo_syn.scenes', JSON.stringify(SCENES)); } catch (e) {} };
const scenesOf = v => SCENES.filter(s => s.ver === v.id);
function flat(o, pre = '', out = {}) {
  for (const [k, val] of Object.entries(o)) {
    if (!pre && SCENE_SKIP.has(k)) continue;
    if (k === 'layers') continue;
    if (val && typeof val === 'object' && !Array.isArray(val)) flat(val, pre + k + '.', out);
    else if (['number', 'boolean', 'string'].includes(typeof val)) out[pre + k] = val;
  }
  return out;
}
function setPath(o, path, val) { const ks = path.split('.'); let t = o; for (let i = 0; i < ks.length - 1; i++) { t = t[ks[i]]; if (!t) return; } if (ks.at(-1) in t) t[ks.at(-1)] = val; }
function saveScene() {
  const n = scenesOf(active).length + 1;
  SCENES.push({ ver: active.id, name: 'S' + n, p: flat(P), v: flat(active.params) });
  saveScenes(); rebuildUI(); note(`/scene  saved S${n}`);
}
const SM = { on: false, t: 0, from: null, to: null, last: null, audio: false };
function morphScene(sc) {
  if (!sc || !active) return;
  SM.from = { p: flat(P), v: flat(active.params) }; SM.to = sc; SM.last = sc; SM.t = P.morph.fx ? 0 : 1; SM.on = true;
  SM.audio = ['bpm', 'dry', 'revWet', 'delWet', 'delTime', 'delFb', 'sampleMix'].some(k => k in sc.p && sc.p[k] !== P[k]) || Object.keys(sc.p).some(k => k.startsWith('fx.'));
  // switches at the start: on / off, choices (the version animates its own changes)
  for (const [tgt, src, to] of [[P, SM.from.p, sc.p], [active.params, SM.from.v, sc.v]]) for (const [k, val] of Object.entries(to)) {
    if (typeof val === 'number' || src[k] === val || !(k in src)) continue;
    if (tgt === active.params && active.morph && active.morph.setKey && active.morph.setKey(k, val)) continue;
    setPath(tgt, k, val);
  }
  if (active.morph && active.morph.setKey) for (const [k, val] of Object.entries(sc.v)) if (typeof val === 'number' && active.morph.discrete && active.morph.discrete.includes(k) && SM.from.v[k] !== val) active.morph.setKey(k, val);
  gl.env = Math.max(gl.env, .35 * P.morph.stretch); note(`/scene  → ${sc.name}`);
}
function stepScene(dt) {
  if (!SM.on || !active) return;
  SM.t = Math.min(1, SM.t + dt / Math.max(.2, P.morph.time));
  const e = SM.t * SM.t * (3 - 2 * SM.t);
  for (const [tgt, src, to] of [[P, SM.from.p, SM.to.p], [active.params, SM.from.v, SM.to.v]]) for (const [k, val] of Object.entries(to)) {
    if (typeof val !== 'number' || typeof src[k] !== 'number' || src[k] === val) continue;
    if (tgt === active.params && active.morph && active.morph.discrete && active.morph.discrete.includes(k)) continue;
    if (k === 'revSize') { if (SM.t >= 1) setPath(tgt, k, val); continue; }   // a new reverb impulse per frame would be too heavy
    setPath(tgt, k, src[k] + (val - src[k]) * e);
  }
  if (SM.audio) { engine.setFX(); }
  if (active.morph && active.morph.touched) active.morph.touched();
  if (SM.t >= 1) { SM.on = false; syncUI(); } else if ((SM.t * 60 | 0) % 4 === 0) syncUI();
}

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
  syncUI();
}
startBtn.addEventListener('click', toggleEngine);
$('trigBtn').addEventListener('click', e => { engine.forceTrig(); e.currentTarget.blur(); });
hint.addEventListener('click', () => { if (!engine.running) toggleEngine(); });

/* samples */
async function addSamples(files) {
  for (const f of files) {
    try {
      const s = await engine.addSample(f);
      note(`/smp  ${s.name} ${s.dur.toFixed(2)}s${s.trimmed ? ' (first 3 s)' : ''}`);
    } catch (err) { note('! sample: ' + (err && err.message || err)); }
  }
  syncUI();
}

/* keyboard: shared shortcuts, the rest goes to the active version */
addEventListener('keydown', e => {
  if (e.target && e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) engine.forceTrig(); return; }
  if (k === 's') { keys.S = true; return; }
  if (e.repeat) return;
  if (k === 'i') { P.invCh = !P.invCh; syncUI(); }
  else if (k === 'h') $('params').classList.toggle('hidden');
  else if (k === 'o') rotate('x', e.shiftKey ? -1 : 1);
  else if (k === 'c') { if (active) active.cut(); }
  else if (/^[1-9]$/.test(k) && ORDER[+k - 1]) setVersion(ORDER[+k - 1]);
  else if (active && active.onKey) active.onKey(k);
});
addEventListener('keyup', e => { if (e.code === 'Space') e.preventDefault(); if (e.key.toLowerCase() === 's') keys.S = false; });
addEventListener('blur', () => { keys.S = false; });

/* drag & drop anywhere: audio → samples, 3D → the version that reads it (switching to it if needed) */
function routeFiles(list) {
  const files = [...list];
  const audio = files.filter(f => AUDIO_EXT.includes(extOf(f.name)) || /^audio\//.test(f.type));
  if (audio.length) addSamples(audio);
  const rest = files.filter(f => !audio.includes(f));
  if (!rest.length) return;
  const exts = rest.map(f => extOf(f.name));
  const reads3d = v => (v.accept || []).some(x => exts.includes(x));
  const target = reads3d(active) ? active : ORDER.map(id => VERSIONS[id]).find(reads3d);
  if (!target) {
    note('! load: unsupported file');
    dropUI('busy', 'UNSUPPORTED FILE', ORDER.filter(id => VERSIONS[id].accept.length).map(id => `${id}: ${VERSIONS[id].load.formats}`).join('   ·   ') + '   ·   audio: wav mp3 ogg flac m4a');
    setTimeout(() => dropUI(null), 2400);
    return;
  }
  if (target !== active) setVersion(target.id);
  target.onDrop(rest);
}
const hasFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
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
  const url = gitRaw(String(input || '').trim());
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

/* mouse navigation on the 3D view: left drag = orbit, wheel = zoom, right drag = pan, double-click = reset */
const nav = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
core.nav = nav;
{
  const cv = $('c'); let drag = null;
  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.addEventListener('pointerdown', e => { drag = { b: e.button, x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = (e.clientX - drag.x) / innerHeight, dy = (e.clientY - drag.y) / innerHeight;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.b === 2 || e.shiftKey) { nav.panX += dx * .9; nav.panY += dy * .9; }
    else { nav.yaw -= dx * 3.2; nav.pitch = Math.max(-1.4, Math.min(1.4, nav.pitch + dy * 2.4)); }
  });
  const end = e => { drag = null; try { cv.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ } };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  cv.addEventListener('wheel', e => { e.preventDefault(); nav.zoom = Math.max(.08, Math.min(6, nav.zoom * Math.exp(e.deltaY * .0012))); }, { passive: false });
  cv.addEventListener('dblclick', () => { Object.assign(nav, { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 }); note('/cam  view reset'); });
}

/* ════════════════════════════════════════════════════════════════════
   RESIZE + LOOP
   ════════════════════════════════════════════════════════════════════ */
function resize() {
  PR = Math.min(devicePixelRatio || 1, 2);
  const w = innerWidth, h = innerHeight, W = Math.floor(w * PR), H = Math.floor(h * PR);
  renderer.setPixelRatio(PR); renderer.setSize(w, h, false);
  rtOut.setSize(W, H); rtPrev.setSize(W, H);
  if (active) active.resize(w, h, W, H, PR);
}
addEventListener('resize', resize);

const AV_LEAD = 1 / 60;   // one frame ahead: the displayed image lands with the sound being heard
const audio = { dt: 0, running: false, rms: 0, hasWave: false, waveL: engine.waveL, waveR: engine.waveR };
let last = performance.now(), fpsAcc = 0, fpsN = 0;
function tickUI(dt) {
  OSC.ledLvl *= Math.exp(-dt / .07);
  const l = OSC.ledLvl;
  for (const led of [$('led'), $('led2')]) {
    led.style.background = l > .03 ? `rgba(${OSC.ledCol},${.25 + .75 * l})` : '#2a1f24';
    led.style.boxShadow = l > .05 ? `0 0 ${4 + 10 * l}px rgba(${OSC.ledCol},${l})` : 'none';
  }
  fpsAcc += dt; fpsN++;
  if (fpsAcc > .4) {
    $('fps').textContent = (fpsN / fpsAcc).toFixed(1); fpsAcc = 0; fpsN = 0;
    for (const s of [...staticUI, ...versionUI]) for (const f of s.reads) f();
  }
  if (OSC.dirty) {
    const n = OSC.n['/trig'] + OSC.n['/seq'] + OSC.n['/sec'];
    $('log').textContent = OSC.lines.join('\n');
    $('oscCount').textContent = $('oscCount2').textContent = n;
    $('lastAddr').textContent = $('lastAddr2').textContent = OSC.last || '—';
    OSC.dirty = false;
  }
}
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(.05, Math.max(0, (now - last) / 1000)); last = now; time += dt;
  if (engine.running) Bus.flush(engine.now() + AV_LEAD);
  audio.dt = dt; audio.running = engine.running;
  audio.hasWave = engine.running && engine.readWave();
  if (audio.hasWave) { let s = 0; for (const v of engine.waveL) { const x = (v - 128) / 128; s += x * x; } audio.rms = Math.sqrt(s / engine.waveL.length); } else audio.rms = 0;
  if (trans.phase === 'x') { if (trans.skip > 0) trans.skip--; else { trans.t += dt; if (trans.t >= trans.dur) trans.phase = null; } }
  final.u.uX.value = trans.phase === 'x' ? trans.t / trans.dur : -1; final.u.tPrev.value = rtPrev.texture; final.u.uXS.value = P.morph.stretch;
  stepScene(dt);
  if (engine.running && P.morph.auto.includes('bar')) {
    const n = P.morph.auto === '1 bar' ? 1 : 4;
    if (engine.bar - morphBar >= n) { morphBar = engine.bar; autoMorph(); }
  } else morphBar = engine.bar;
  if (active) { active.update(time, audio); active.render(renderer, rtOut); }
  final.u.tIn.value = rtOut.texture;
  gl.env *= Math.exp(-dt / .075);
  final.u.uGl.value = Math.min(2, gl.env); final.u.uSeed.value = gl.seed; final.u.uFade.value = 1;
  final.u.uMono.value = P.mono ? 1 : 0; final.u.uKeepRed.value = P.keepRed ? 1 : 0;
  final.u.uInvert.value = (P.invCh ? 1 : 0) ^ (invFrames > 0 ? 1 : 0);
  if (invFrames > 0) invFrames--;
  renderer.setRenderTarget(null); renderer.render(final.s, quadCam);
  tickUI(dt);
}

/* boot: #v2 in the URL, else the last version used, else v1; ?src= loads a file at launch */
const fromHash = () => { const h = location.hash.slice(1); return VERSIONS[h] ? h : null; };
let saved = null; try { saved = localStorage.getItem('ryo_syn.version'); } catch (e) { /* no storage */ }
$('build').textContent = 'v' + BUILD;
setVersion(fromHash() || (VERSIONS[saved] ? saved : ORDER[0]));
addEventListener('hashchange', () => { const h = fromHash(); if (h) setVersion(h); });
const qSrc = new URLSearchParams(location.search).get('src');
if (qSrc) loadFromURL(qSrc);   // launch with a file from git: ?src=…
requestAnimationFrame(frame);
window.ryo = { version: BUILD, engine, P, Bus, core, VERSIONS, setVersion, get active() { return active; } };
