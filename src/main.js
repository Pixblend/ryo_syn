// ryo_syn — core: renderer, shared audio engine + event bus, control panel, version registry,
// hot switching, drag & drop / URL routing, shared final pass (monochrome / inversion / strobe), loop.
import * as THREE from 'three';
import { $, extOf, fmtK } from './util.js';
import { Bus } from './bus.js';
import { AudioEngine } from './audio.js';
import { fullscreenPass, quadCam } from './shared.js';
import { VERSION_FACTORIES } from './versions/index.js';

const BUILD = '3.0';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const AUDIO_EXT = ['wav', 'mp3', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'aif', 'aiff', 'opus', 'webm'];
const AUDIO_ACCEPT = AUDIO_EXT.map(e => '.' + e).join(',') + ',audio/*';
const P = {
  bpm: 140, master: .8, section: 'auto', sampleMix: .5,                 // audio
  dry: 1, revWet: .35, revSize: 2.6, delWet: .28, delTime: 321, delFb: .42, // fx returns
  fx: { sub: { rev: 0, del: 0 }, click: { rev: 0, del: 1 }, noise: { rev: 1, del: 0 }, fm: { rev: 1, del: 0 }, air: { rev: 1, del: 0 }, smp: { rev: 1, del: 1 } },
  glitch: .65, mono: false, keepRed: true, invCh: false, strobe: !reduceMotion,          // look
  camCut: true, orbit: 1, spin: 1, rotStep: 90,                           // camera & orientation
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
// monochrome + black/white inversion that keeps the surgical red red (gray/red mixes invert like v1 always did)
const final = fullscreenPass({ tIn: { value: null }, uInvert: { value: 0 }, uMono: { value: 0 }, uKeepRed: { value: 1 } }, /* glsl */`
  uniform sampler2D tIn; uniform float uInvert,uMono,uKeepRed; varying vec2 vUv;
  void main(){
    vec3 col=clamp(texture2D(tIn,vUv).rgb,0.0,1.0);
    float redness=(col.r-max(col.g,col.b))/max(col.r,1e-3);
    float grayRed=step(abs(col.g-col.b),0.03)*step(col.g,col.r+0.001);
    float isRed=max(grayRed,smoothstep(0.55,0.8,redness))*uKeepRed;
    col=mix(col,mix(vec3(dot(col,vec3(0.299,0.587,0.114))),col,isRed),uMono);
    float m=min(col.r,min(col.g,col.b)), c=max(col.r-m,0.0);
    vec3 keepRed=vec3(1.0-m-c)+c*vec3(1.0,0.1,0.1);
    col=mix(col,mix(1.0-col,keepRed,isRed),uInvert);
    gl_FragColor=vec4(col,1.0);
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
   Every item carries `help`, shown in the help bar when hovered.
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
      el.className = 'btns';
      for (const b of it.items) {
        const x = document.createElement('button'); x.type = 'button';
        const label = () => typeof b.label === 'function' ? b.label() : b.label;
        x.textContent = label();
        if (b.help) { x.dataset.help = b.help; x.title = b.help; }
        x.addEventListener('click', () => { b.on(); x.blur(); });
        el.appendChild(x);
        out.ctl.push(() => { x.textContent = label(); });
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
  THREE, renderer, engine, P, keys, note, dropUI, syncUI,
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
  { t: 'range', key: 'glitch', label: 'glitchIntensity', min: 0, max: 1, step: .01, dec: 2,
    help: 'Global strength of the reactions to the sound: particle kicks, block glitch, RGB split, quantise, slicing depth, overlay shake.' },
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
  const other = ORDER.filter(id => id !== v.id).map(id => `${id}: ${VERSIONS[id].load.formats}`).join(' · ');
  return [
    { t: 'info', label: 'source', mid: () => v.info().name, get: () => fmtK(v.info().count),
      help: `What ${v.id} is drawing now, and its number of ${v.load.unit}.` },
    { t: 'drop', title: () => `DROP A 3D FILE — ${v.id}`, sub: () => `${v.load.formats} — or click to browse`,
      on: () => core.pickFiles(v.load.accept, routeFiles), files: f => routeFiles(f),
      help: `${v.id} reads ${v.load.formats}. You can also drop anywhere on the screen. A file meant for another version (${other}) switches to it automatically.` },
    { t: 'buttons', items: [{ label: `DEFAULT: ${v.load.defaultLabel}`, on: () => v.reset(), help: 'Forget the loaded file and go back to the built-in subject.' }] },
  ];
}
function buildVersionUI(v) {
  versionUI = [render($('secLayers'), [{ t: 'layers', obj: v.params.layers, items: v.ui.layers,
      help: 'Show or hide each element of the scene. SOLO keeps only that element.' }], v.params),
    render($('secLoad'), loadUI(v), v.params), render($('secSource'), v.ui.source, v.params), render($('secAlgo'), v.ui.algo, v.params)];
  $('hLayers').textContent = `LAYERS — ${v.id}`;
  $('hSource').textContent = `3D SOURCE — ${v.id}`;
  $('hAlgo').textContent = `ALGORITHM — ${v.id} :: ${v.tag}`;
}
function rotate(axis, sign) {
  if (!active) return;
  active.orient(axis, sign * P.rotStep);
  note(`/orient  ${axis.toUpperCase()}${sign < 0 ? '-' : '+'}${P.rotStep}°`);
}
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
  $('vKeys').textContent = v.keys ? v.keys + ' · ' : '';
  note(`/ver   ${v.label}`);
  syncUI();
  try { localStorage.setItem('ryo_syn.version', id); } catch (e) { /* storage may be unavailable */ }
  try { if (location.hash.slice(1) !== id) history.replaceState(null, '', location.pathname + location.search + '#' + id); } catch (e) { /* sandboxed */ }
}

/* collapsible sections + help bar */
for (const h of document.querySelectorAll('.sec')) {
  h.dataset.help = h.title = 'Click to fold / unfold this section.';
  h.addEventListener('click', () => h.parentElement.classList.toggle('closed'));
}
$('tbTitle').addEventListener('click', () => { const f = $('params').classList.toggle('folded'); $('tbFold').textContent = f ? '[+]' : '[–]'; });
const HELP_IDLE = $('help').textContent;
$('params').addEventListener('mouseover', e => { const r = e.target.closest('[data-help]'); $('help').textContent = r ? r.dataset.help : HELP_IDLE; });
$('params').addEventListener('mouseleave', () => { $('help').textContent = HELP_IDLE; });
$('params').addEventListener('focusin', e => { const r = e.target.closest('[data-help]'); if (r) $('help').textContent = r.dataset.help; });

/* events → active version */
Bus.on('trig', e => { OSC.msg('/trig', e); if (active) active.onTrig(e); });
Bus.on('seq', e => { OSC.msg('/seq', e); if (active) active.onSeq(e); });
Bus.on('drone', e => { OSC.led('drone'); if (active && active.onDrone) active.onDrone(e); });
Bus.on('section', e => { OSC.msg('/sec', e); if (active && active.onSection) active.onSection(e); });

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
    dropUI('busy', 'UNSUPPORTED FILE', ORDER.map(id => `${id}: ${VERSIONS[id].load.formats}`).join('   ·   ') + '   ·   audio: wav mp3 ogg flac m4a');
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
  rtOut.setSize(W, H);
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
  if (active) { active.update(time, audio); active.render(renderer, rtOut); }
  final.u.tIn.value = rtOut.texture;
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
