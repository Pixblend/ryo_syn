// ryo_syn — generative audio engine (Web Audio API), shared by every visual version.
// Lookahead scheduler on the AudioContext clock (Worker timer, adaptive window), micro-rhythmic
// sequencer with ratchets, sine sub, filtered-noise clicks, hard-panned FM grains, FM drone, air.
// Every sound pushes its event (/trig, /seq, /drone, /sec) on the Bus at its exact audio time.
import { Bus } from './bus.js';
import { rand, randi, pick, clamp, wpick } from './util.js';

const SUBS  = [41.2, 43.65, 46.25, 49.0, 51.91, 55.0, 58.27, 61.74, 65.41, 69.3];
const METAL = [987.8, 1174.7, 1318.5, 1479.98, 1760, 2093, 2637, 3135.96];

const SECTIONS = {
  pulse:    { bars: [4, 8], subK: [3, 5], clickK: [5, 9], ratchP: .07, holeP: .18, grainP: .26, stream: 0, downbeat: 1, bedB: .075, air: .012, idxB: 1.1 },
  fracture: { bars: [2, 4], subK: [1, 3], clickK: [3, 6], ratchP: .30, holeP: .55, grainP: .45, stream: 0, downbeat: 0, bedB: .05,  air: .03,  idxB: 2.6 },
  stream:   { bars: [2, 4], subK: [2, 4], clickK: [0, 0], ratchP: .05, holeP: .22, grainP: .14, stream: 1, downbeat: 1, bedB: .06,  air: .02,  idxB: 1.6 },
  void:     { bars: [1, 2], subK: [0, 1], clickK: [0, 2], ratchP: 0,   holeP: 0,   grainP: .09, stream: 0, downbeat: 0, bedB: .022, air: .04,  idxB: 3.4, impactEnd: 1 },
};
const TRANS = {
  pulse:    { fracture: .35, stream: .3, void: .2, pulse: .15 },
  fracture: { pulse: .4, void: .35, stream: .25 },
  stream:   { fracture: .4, pulse: .4, void: .2 },
  void:     { fracture: .5, pulse: .5 },
};

class FMVoice {
  constructor(c, dest, o) {
    this.c = c; this.f = o.f; this.ratio = o.ratio; this.index = o.index; this.busy = 0;
    this.car = c.createOscillator(); this.mod = c.createOscillator(); this.mg = c.createGain();
    this.filt = c.createBiquadFilter(); this.filt.type = o.ftype; this.filt.frequency.value = o.ffreq; this.filt.Q.value = o.q || .7;
    this.bed = c.createGain(); this.bed.gain.value = 0; this.bedPan = c.createStereoPanner();
    this.gr = c.createGain(); this.gr.gain.value = 0; this.grPan = c.createStereoPanner();
    this.car.frequency.value = this.f; this.mod.frequency.value = this.f * this.ratio;
    this.mg.gain.value = this.index * this.f * this.ratio;
    this.mod.connect(this.mg); this.mg.connect(this.car.frequency);
    this.car.connect(this.filt);
    this.filt.connect(this.bed); this.bed.connect(this.bedPan); this.bedPan.connect(dest);
    this.filt.connect(this.gr); this.gr.connect(this.grPan); this.grPan.connect(dest);
    this.car.start(); this.mod.start();
  }
  pitch(t, f) { this.f = f; this.car.frequency.setValueAtTime(f, t); this.mod.frequency.setValueAtTime(f * this.ratio, t); this.mg.gain.setValueAtTime(this.index * f * this.ratio, t); }
  idx(t, i) { this.index = i; this.mg.gain.setValueAtTime(i * this.f * this.ratio, t); }
  grain(t, len, lvl, pan) {
    if (t < this.busy) return false;
    const g = this.gr.gain;
    this.grPan.pan.setValueAtTime(pan, t);              // hard pan, no glide
    g.setValueAtTime(0, t); g.linearRampToValueAtTime(lvl, t + .003);
    g.setValueAtTime(lvl, t + len - .003); g.linearRampToValueAtTime(0, t + len);
    this.busy = t + len + .002; return true;
  }
  bedTo(t, l, tc = .5) { this.bed.gain.setTargetAtTime(l, t, tc); }
  bedPanTo(t, p) { this.bedPan.pan.setValueAtTime(p, t); }
  reset() { const n = this.c.currentTime; this.gr.gain.cancelScheduledValues(n); this.gr.gain.setValueAtTime(0, n); this.busy = 0; }
}

export class AudioEngine {
  constructor(P) {
    this.P = P;
    this.ctx = null; this.running = false; this.step = 0; this.bar = 0;
    this.sectionName = null; this.sectionBars = 0; this.nextAccent = false;
    this.samples = []; this.streamF = 4200; this.streamPan = 1; this.ratchBusy = 0; this.ahead = .12; this.lastTick = 0;
    this.waveL = new Uint8Array(1024); this.waveR = new Uint8Array(1024);
  }
  stepDur() { return 60 / Math.max(1, this.P.bpm) / 4; }
  ensure() {   // the context can exist (suspended) before the engine starts, e.g. to decode a dropped sample
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.build();
    }
    return this.ctx;
  }
  lockedSection() { const s = this.P.section; return s && s !== 'auto' && SECTIONS[s] ? s : null; }
  lockSection() { this.sectionBars = 0; }   // the chosen section starts on the next bar

  /* ── dropped samples: decoded, trimmed to 3 s, peak-normalised, used as glitch grains and hits ── */
  async addSample(file) {
    const c = this.ensure();
    if (this.samples.length >= 4) throw new Error('4 samples max — remove one first');
    const src = await c.decodeAudioData(await file.arrayBuffer());
    const len = Math.min(src.length, Math.floor(3 * src.sampleRate));
    const buf = c.createBuffer(1, len, src.sampleRate), d = buf.getChannelData(0);
    for (let ch = 0; ch < src.numberOfChannels; ch++) { const s = src.getChannelData(ch); for (let i = 0; i < len; i++) d[i] += s[i] / src.numberOfChannels; }
    let pk = 0; for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(d[i]));
    if (pk > 0) for (let i = 0; i < len; i++) d[i] /= pk;
    const item = { name: file.name, buf, dur: len / src.sampleRate, trimmed: src.duration > 3.05 };
    this.samples.push(item);
    return item;
  }
  removeSample(i) { this.samples.splice(i, 1); }
  vSample(t, vel, buf, offset, dur, pan, rate = 1) {
    const c = this.ctx, s = c.createBufferSource(), g = c.createGain(), p = c.createStereoPanner();
    s.buffer = buf; s.playbackRate.value = rate; p.pan.value = pan;
    const off = Math.max(0, Math.min(buf.duration - .01, offset));
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vel, t + .001);
    g.gain.setValueAtTime(vel, t + Math.max(.0015, dur - .003)); g.gain.linearRampToValueAtTime(0, t + dur);
    s.connect(g); g.connect(p); p.connect(this.tr.smp);
    s.start(t, off, dur * rate + .01); s.stop(t + dur + .02);
  }
  // sample mix = crossfade synth ↔ samples: 0 = pure synthesis, 1 = only samples (silence if none loaded)
  sampleOn() { return rand() < this.P.sampleMix; }
  setMix() {
    if (!this.ctx || !this.in) return;
    const m = this.P.sampleMix, t = this.ctx.currentTime, syn = Math.min(1, 2 * (1 - m)), smp = Math.min(1, 2 * m), dry = this.P.dry;
    const set = (n, v) => n.gain.setTargetAtTime(v, t, .03);
    set(this.in, syn * dry); set(this.droneMix, syn * dry); set(this.smpIn, smp * dry);
    for (const k of ['rev', 'del']) { set(this.fx[k].pre.synth, syn); set(this.fx[k].pre.smp, smp); }
  }
  /* ── reverb + delay: per-track on/off sends (matrix), wet returns, dry level ─────────────── */
  setFX() {
    if (!this.ctx || !this.fx) return;
    const P = this.P, t = this.ctx.currentTime, F = this.fx;
    for (const tr in this.sends) for (const k of ['rev', 'del']) this.sends[tr][k].gain.setTargetAtTime(P.fx[tr] && P.fx[tr][k] ? 1 : 0, t, .02);
    F.rev.ret.gain.setTargetAtTime(P.revWet * 1.4, t, .03);
    F.del.ret.gain.setTargetAtTime(P.delWet, t, .03);
    const dt = Math.max(.01, P.delTime / 1000);
    F.del.l.delayTime.setTargetAtTime(dt, t, .05); F.del.r.delayTime.setTargetAtTime(dt, t, .05);
    F.del.fbL.gain.setTargetAtTime(P.delFb, t, .03); F.del.fbR.gain.setTargetAtTime(P.delFb, t, .03);
    if (Math.abs(F.rev.size - P.revSize) > .05) { F.rev.size = P.revSize; F.rev.conv.buffer = this.ir(P.revSize); }
    this.setMix();
  }
  ir(sec) {   // stereo noise impulse with exponential decay and a darkening tail
    const c = this.ctx, n = Math.floor(sec * c.sampleRate), b = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch); let lp = 0;
      for (let i = 0; i < n; i++) { const x = i / n, k = .25 + .7 * x; lp = lp * k + (rand() * 2 - 1) * (1 - k); d[i] = lp * Math.exp(-6.9 * x) * (1 + x); }
    }
    return b;
  }
  buildFX() {
    const c = this.ctx, mk = () => c.createGain();
    const rev = { pre: { synth: mk(), smp: mk() }, ret: mk(), conv: c.createConvolver(), size: this.P.revSize };
    rev.conv.buffer = this.ir(rev.size);
    rev.pre.synth.connect(rev.conv); rev.pre.smp.connect(rev.conv); rev.conv.connect(rev.ret); rev.ret.connect(this.master);
    // stereo ping-pong delay with a darkening feedback loop
    const del = { pre: { synth: mk(), smp: mk() }, ret: mk(), l: c.createDelay(2), r: c.createDelay(2), fbL: mk(), fbR: mk(), lp: c.createBiquadFilter(), m: c.createChannelMerger(2) };
    del.lp.type = 'lowpass'; del.lp.frequency.value = 4200;
    for (const g of [del.pre.synth, del.pre.smp]) g.connect(del.lp);
    del.lp.connect(del.l); del.l.connect(del.fbL); del.fbL.connect(del.r); del.r.connect(del.fbR); del.fbR.connect(del.l);
    del.l.connect(del.m, 0, 0); del.r.connect(del.m, 0, 1); del.m.connect(del.ret); del.ret.connect(this.master);
    this.fx = { rev, del };
    this.sends = {};
  }
  track(name, dest, group) {   // a voice bus: dry → dest, plus one on/off send per effect
    const c = this.ctx, g = c.createGain(); g.connect(dest);
    if (this.sends[name]) for (const k in this.sends[name]) this.sends[name][k].disconnect();
    this.sends[name] = {};
    for (const k of ['rev', 'del']) {
      const sd = c.createGain(); sd.gain.value = this.P.fx[name] && this.P.fx[name][k] ? 1 : 0;
      g.connect(sd); sd.connect(this.fx[k].pre[group]); this.sends[name][k] = sd;
    }
    return g;
  }

  async start() {
    this.ensure();
    await this.ctx.resume();
    const c = this.ctx;
    // fresh input bus: anything still scheduled from a previous session is orphaned
    if (this.in) this.in.disconnect();
    if (this.smpIn) this.smpIn.disconnect();
    this.in = c.createGain(); this.in.connect(this.master);          // synthesized voices (dry)
    this.smpIn = c.createGain(); this.smpIn.connect(this.master);    // dropped samples (dry)
    for (const n of ['sub', 'click', 'noise']) { if (this.tr[n]) this.tr[n].disconnect(); this.tr[n] = this.track(n, this.in, 'synth'); }
    if (this.tr.smp) this.tr.smp.disconnect();
    this.tr.smp = this.track('smp', this.smpIn, 'smp');
    this.setFX();
    this.master.gain.cancelScheduledValues(c.currentTime);
    this.master.gain.setValueAtTime(0, c.currentTime);
    this.master.gain.linearRampToValueAtTime(this.P.master, c.currentTime + .05);
    for (const gn of [this.tension.gain, this.duck.gain]) { gn.cancelScheduledValues(c.currentTime); gn.setValueAtTime(1, c.currentTime); }
    this.running = true;
    this.step = 0; this.ratchBusy = 0;
    this.nextStepTime = c.currentTime + .12;
    this.enterSection(this.lockedSection() || (this.sectionName ? pick(['pulse', 'fracture']) : 'pulse'));
    this.genBar();
    this.startTimer();
  }
  stop() {
    this.running = false; this.stopTimer(); Bus.clear();
    if (!this.ctx) return;
    const c = this.ctx, n = c.currentTime;
    this.master.gain.cancelScheduledValues(n); this.master.gain.setValueAtTime(this.master.gain.value, n);
    this.master.gain.linearRampToValueAtTime(0, n + .04);
    for (const v of [this.dA, this.dB]) v.reset();
    setTimeout(() => { if (!this.running) c.suspend(); }, 90);
  }
  setVolume(v) { if (this.ctx && this.running) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, .03); }

  /* AudioContext time currently being heard (for visual sync) */
  now() {
    const c = this.ctx; if (!c) return 0;
    if (c.getOutputTimestamp) {
      const ts = c.getOutputTimestamp();
      if (ts && ts.contextTime > 0 && ts.performanceTime > 0) return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    }
    return c.currentTime - (c.outputLatency || c.baseLatency || 0);
  }

  build() {
    const c = this.ctx;
    this.master = c.createGain(); this.master.gain.value = 0;
    const lim = c.createDynamicsCompressor();
    lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = .001; lim.release.value = .08;
    this.master.connect(lim); lim.connect(c.destination);
    const sp = c.createChannelSplitter(2); lim.connect(sp);
    this.anL = c.createAnalyser(); this.anR = c.createAnalyser();
    for (const a of [this.anL, this.anR]) { a.fftSize = 1024; a.smoothingTimeConstant = 0; }
    sp.connect(this.anL, 0); sp.connect(this.anR, 1);

    const mk = (sec, fn) => { const n = (sec * c.sampleRate) | 0, b = c.createBuffer(1, n, c.sampleRate); fn(b.getChannelData(0), n); return b; };
    this.white = mk(1, (d, n) => { for (let i = 0; i < n; i++) d[i] = rand() * 2 - 1; });
    this.sh = mk(1, (d, n) => { let v = 0, h = 0; for (let i = 0; i < n; i++) { if (h-- <= 0) { v = rand() * 2 - 1; h = (2 + rand() ** 3 * 120) | 0; } d[i] = v; } });
    this.crk = mk(1, (d, n) => { let v = 0; for (let i = 0; i < n; i++) { if (rand() < .0016) v = (rand() < .5 ? -1 : 1) * (.5 + rand() * .5); d[i] = v; v *= .55; } });

    // drone bus: duck (impacts) → tension (silences) → master
    this.buildFX(); this.tr = {};
    this.duck = c.createGain(); this.tension = c.createGain();
    this.droneMix = c.createGain(); this.duck.connect(this.tension); this.tension.connect(this.droneMix); this.droneMix.connect(this.master);
    this.tr.fm = this.track('fm', this.duck, 'synth'); this.tr.air = this.track('air', this.duck, 'synth');
    // A: metallic FM grains (irrational ratio), hard-panned
    this.dA = new FMVoice(c, this.tr.fm, { f: 1318.5, ratio: Math.SQRT2, index: 2.2, ftype: 'highpass', ffreq: 700 });
    // B: low inharmonic FM drone (continuous bed)
    this.dB = new FMVoice(c, this.tr.fm, { f: 55, ratio: 3.17, index: 1.2, ftype: 'lowpass', ffreq: 1900, q: 2 });
    // C: metallic air — noise through narrow resonators
    const air = c.createBufferSource(); air.buffer = this.white; air.loop = true;
    this.air = c.createGain(); this.air.gain.value = 0;
    for (const [f, q] of [[2731, 45], [4127, 60], [6342, 70], [9811, 80]]) {
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
      air.connect(bp); bp.connect(this.air);
    }
    this.air.connect(this.tr.air); air.start();
  }

  /* ── voices ─────────────────────────────────────────────────────── */
  vSub(t, vel, f, dur) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(f * 3.4, t);
    o.frequency.exponentialRampToValueAtTime(f, t + .03);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vel * .92, t + .0012);
    g.gain.exponentialRampToValueAtTime(.0008, t + dur); g.gain.linearRampToValueAtTime(0, t + dur + .006);
    o.connect(g); g.connect(this.tr.sub); o.start(t); o.stop(t + dur + .02);
    this.vNoise(t, vel * .16, 5200, .8, .0025, 0, 'highpass', this.white);
  }
  vNoise(t, vel, f, q, dur, pan, type, buf, rate = 1) {
    const c = this.ctx, s = c.createBufferSource(), fl = c.createBiquadFilter(), g = c.createGain(), p = c.createStereoPanner();
    s.buffer = buf; s.playbackRate.value = rate;
    fl.type = type; fl.frequency.value = Math.min(f, c.sampleRate * .45); fl.Q.value = q; p.pan.value = pan;
    const v = Math.max(1e-4, vel * (type === 'bandpass' ? 1 + q * .12 : 1));
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v, t + .0003);
    g.gain.exponentialRampToValueAtTime(.0006, t + dur); g.gain.linearRampToValueAtTime(0, t + dur + .002);
    s.connect(fl); fl.connect(g); g.connect(p); p.connect(buf === this.white ? this.tr.click : this.tr.noise);
    s.start(t, rand() * (buf.duration - .2)); s.stop(t + dur + .01);
  }
  vTone(t, vel, f, f2, dur, pan, type = 'sine') {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(), p = c.createStereoPanner();
    o.type = type; o.frequency.setValueAtTime(f, t); if (f2 !== f) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    p.pan.value = pan;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vel, t + .0004);
    g.gain.setValueAtTime(vel, t + dur * .6); g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g); g.connect(p); p.connect(this.tr.click); o.start(t); o.stop(t + dur + .01);
  }
  impact(t) {
    const f = this.root < 50 ? this.root : 41.2;
    this.vSub(t, 1, f, .95);
    if (this.samples.length && this.sampleOn()) { const sm = this.samples[(rand() * this.samples.length) | 0]; this.vSample(t, .8, sm.buf, 0, Math.min(.6, sm.dur), 0); }
    this.vNoise(t, .5, 1700, .7, .07, 0, 'highpass', this.white);
    this.vNoise(t, .34, 8000, .7, .014, -1, 'highpass', this.sh, 1.7);
    this.vNoise(t, .34, 8000, .7, .014, 1, 'highpass', this.sh, 1.25);
    const T = this.tension.gain; T.cancelScheduledValues(t); T.setValueAtTime(1, t);
    const D = this.duck.gain; D.cancelScheduledValues(t); D.setValueAtTime(0, t + .003); D.setValueAtTime(0, t + .22); D.linearRampToValueAtTime(1, t + 1.5);
    Bus.push(t, 'trig', { intensity: 1, freq: f, dur: .95, pan: 0, accent: true, src: 'impact' });
  }

  /* ── structure ──────────────────────────────────────────────────── */
  enterSection(name) {
    const S = SECTIONS[name]; this.sectionName = name; this.sec = S;
    this.sectionBars = randi(S.bars[0], S.bars[1]);
    this.root = pick(SUBS.slice(0, 7));
    const t = this.nextStepTime;
    this.dB.bedTo(t, S.bedB, .6);
    this.air.gain.setTargetAtTime(S.air, t, .8);
    this.dB.idx(t, S.idxB * (.7 + rand() * .6));
    if (rand() < .6) this.dB.pitch(t, pick([55, 58.27, 61.74, 65.41, 73.42, 82.41]));
    this.dA.ratio = pick([Math.SQRT2, Math.E, 3.51, 1.618]);
    this.streamPanMode = pick(['alt', 'alt', 'walk', 'L', 'R']);
    Bus.push(t, 'section', { name, bars: this.sectionBars });
  }
  genBar() {
    const lock = this.lockedSection();
    if (lock && lock !== this.sectionName) this.sectionBars = 0;
    if (this.sectionBars <= 0) this.enterSection(lock || wpick(TRANS[this.sectionName]));
    this.sectionBars--; this.bar++;
    const S = this.sec, st = Array.from({ length: 16 }, () => ({}));
    const k = randi(S.subK[0], S.subK[1]), rot = randi(0, 15);
    for (let i = 0; i < 16; i++) if (k > 0 && ((i + rot) * k) % 16 < k)
      st[i].sub = { vel: .55 + rand() * .38, f: rand() < .8 ? this.root : pick(SUBS), dur: .14 + rand() * .36 };
    if (S.downbeat) st[0].sub = { vel: .95, f: this.root, dur: .48 };
    const kc = randi(S.clickK[0], S.clickK[1]), rc = randi(0, 15);
    this.pal = {
      type: pick(['bandpass', 'bandpass', 'highpass']), f: 1800 + rand() * 9000, q: 1 + rand() * 9,
      buf: pick(['white', 'white', 'crk', 'sh']), pop: rand() < .22, pan: pick(['alt', 'rand', 'C', 'L', 'R'])
    };
    for (let i = 0; i < 16; i++) if (kc > 0 && ((i + rc) * kc) % 16 < kc) st[i].click = { vel: .3 + rand() * .45 };
    for (let i = 0; i < 16; i++) if (rand() < S.ratchP) st[i].ratch = this.mkRatchet();
    for (let i = 0; i < 16; i++) if (rand() < S.grainP) st[i].grain = { len: .018 + rand() ** 2 * .23, lvl: .07 + rand() * .11, pan: rand() < .5 ? -1 : 1, f: pick(METAL) * pick([.5, 1, 1, 2]) };
    if (S.stream) for (let i = 0; i < 16; i++) st[i].stream = true;
    // tense silence → impact
    if (rand() < S.holeP) {
      const len = randi(3, 8), a = randi(1, 15 - len);
      for (let i = a; i < a + len; i++) st[i] = { mute: true, holeStart: i === a };
      if (a + len < 16) st[a + len].impact = true; else this.nextAccent = true;
    }
    if (this.nextAccent) { st[0].impact = true; this.nextAccent = false; }
    if (S.impactEnd && this.sectionBars <= 0) {
      st[12] = { ratch: { n: randi(9, 16), mode: 'accel', m: 4, voice: pick(['click', 'sh']), panMode: 'alt', f0: 1500 + rand() * 2000, fEnd: 9000 + rand() * 5000, velShape: 'cresc' } };
      for (let i = 13; i < 16; i++) st[i] = {};
      this.nextAccent = true;
    }
    this.pat = st;
  }
  mkRatchet() {
    const voice = this.sampleOn() ? 'sample' : pick(['click', 'click', 'sh', 'bleep', 'pop']);
    const f0 = voice === 'pop' ? 180 + rand() * 700 : voice === 'bleep' ? 4500 + rand() * 8500 : 1400 + rand() * 9000;
    return {
      n: pick([3, 4, 4, 5, 6, 7, 8, 8, 12, 16]), mode: pick(['32', '64', '64', '128', 'tup', 'accel', 'decel']),
      m: randi(1, 3), voice, panMode: pick(['L', 'R', 'alt', 'alt', 'C', 'sweep']),
      f0, fEnd: f0 * Math.pow(2, (rand() * 2 - 1) * 1.6), velShape: pick(['flat', 'cresc', 'decr']),
      smp: this.samples.length ? (rand() * this.samples.length) | 0 : 0, off: rand(), stutter: rand() < .5,
    };
  }
  playRatchet(t, r, sd) {
    const times = [];
    if (r.mode === '32' || r.mode === '64' || r.mode === '128') {
      const g = sd / (r.mode === '32' ? 2 : r.mode === '64' ? 4 : 8);
      for (let k = 0; k < r.n; k++) times.push(t + k * g);
    } else if (r.mode === 'tup') {
      const span = r.m * sd; for (let k = 0; k < r.n; k++) times.push(t + k * span / r.n);
    } else { // accel / decel: geometric spacing (organic bounce)
      const q = r.mode === 'accel' ? .8 : 1.25; let sum = 0; const w = [];
      for (let k = 0; k < r.n; k++) { w.push(Math.pow(q, k)); sum += w[k]; }
      let acc = 0; const span = r.m * sd;
      for (let k = 0; k < r.n; k++) { times.push(t + acc); acc += w[k] / sum * span; }
    }
    this.ratchBusy = times[times.length - 1] + .01;
    const n = times.length;
    for (let k = 0; k < n; k++) {
      const tk = times[k], fr = n > 1 ? k / (n - 1) : 0;
      const f = r.f0 * Math.pow(r.fEnd / r.f0, fr);
      let vel = r.velShape === 'cresc' ? .2 + .55 * fr : r.velShape === 'decr' ? .75 - .5 * fr : .5;
      vel *= .85 + rand() * .3;
      const pan = r.panMode === 'L' ? -1 : r.panMode === 'R' ? 1 : r.panMode === 'alt' ? (k % 2 ? 1 : -1) : r.panMode === 'sweep' ? -1 + 2 * fr : 0;
      let dur;
      if (r.voice === 'click') { dur = .002 + rand() * .004; this.vNoise(tk, vel * .8, f, 2 + rand() * 7, dur, pan, 'bandpass', this.white); }
      else if (r.voice === 'sh') { dur = .006 + rand() * .008; this.vNoise(tk, vel * .55, Math.min(f * .4, 6000), .7, dur, pan, 'highpass', this.sh, .5 + fr * 2); }
      else if (r.voice === 'bleep') { dur = .004 + rand() * .006; this.vTone(tk, vel * .16, Math.min(f, 15000), Math.min(f, 15000), dur, pan); }
      else if (r.voice === 'sample') {   // stuttered grains of a dropped sample (silent when none is loaded)
        const sm = this.samples[r.smp], g0 = (k < n - 1 ? times[k + 1] : tk + .03) - tk;
        dur = Math.min(.09, Math.max(.008, g0 * .9));
        if (sm) this.vSample(tk, vel * .9, sm.buf, r.off * (sm.dur - .1) + (r.stutter ? 0 : k * dur), dur, pan, Math.pow(2, (fr - .5) * (r.fEnd > r.f0 ? 1 : -1)));
      }
      else if (false) {
        const sm = this.samples[r.smp], g0 = (k < n - 1 ? times[k + 1] : tk + .03) - tk;
        dur = Math.min(.09, Math.max(.008, g0 * .9));
        this.vSample(tk, vel * .9, sm.buf, r.off * (sm.dur - .1) + (r.stutter ? 0 : k * dur), dur, pan, Math.pow(2, (fr - .5) * (r.fEnd > r.f0 ? 1 : -1)));
      }
      else { dur = .008 + rand() * .006; this.vTone(tk, vel * .55, f, f * .45, dur, pan); }
      const gap = (k < n - 1 ? times[k + 1] : tk + .03) - tk;
      Bus.push(tk, 'seq', { intensity: vel, freq: f, dur, pan, idx: k, n, gap, voice: r.voice });
    }
  }
  scheduleStep(i, t) {
    const s = this.pat[i], sd = this.stepDur(), pal = this.pal;
    if (s.holeStart) this.tension.gain.setTargetAtTime(.1, t, .025);
    if (s.mute) return;
    if (s.impact) this.impact(t);
    if (s.sub && !s.impact) {
      this.vSub(t, s.sub.vel, s.sub.f, s.sub.dur);
      Bus.push(t, 'trig', { intensity: s.sub.vel * .85, freq: s.sub.f, dur: s.sub.dur, pan: 0, accent: false, src: 'sub' });
    }
    if (s.click && t >= this.ratchBusy) {
      const pan = pal.pan === 'L' ? -1 : pal.pan === 'R' ? 1 : pal.pan === 'C' ? 0 : pal.pan === 'alt' ? (i % 2 ? 1 : -1) : pick([-1, 1, 0]);
      const f = pal.f * Math.pow(2, (rand() - .5) * .5), dur = .002 + rand() * .011;
      if (this.sampleOn()) {   // a dropped sample slice replaces the click
        const sm = this.samples[(rand() * this.samples.length) | 0], d = .03 + rand() * .12;
        if (sm) this.vSample(t, s.click.vel, sm.buf, rand() * (sm.dur - d), d, pan);
      } else if (pal.pop) this.vTone(t, s.click.vel * .6, 220 + rand() * 600, 120, .007, pan);
      else this.vNoise(t, s.click.vel, f, pal.q, dur, pan, pal.type, this[pal.buf]);
      Bus.push(t, 'trig', { intensity: .16 + s.click.vel * .3, freq: f, dur, pan, accent: false, src: 'click' });
    }
    if (s.ratch && t >= this.ratchBusy) this.playRatchet(t, s.ratch, sd);
    if (s.grain && t >= this.dA.busy) {
      this.dA.pitch(t, s.grain.f);
      if (this.dA.grain(t, s.grain.len, s.grain.lvl, s.grain.pan)) Bus.push(t, 'drone', { pan: s.grain.pan, len: s.grain.len, freq: s.grain.f });
    }
    if (s.stream && t >= this.ratchBusy) for (let k = 0; k < 2; k++) {
      if (rand() > .62) continue;
      const tk = t + k * sd / 2;
      this.streamF = clamp(this.streamF * Math.pow(2, (rand() - .5) * .6), 1200, 13000);
      const m = this.streamPanMode;
      this.streamPan = m === 'alt' ? -this.streamPan : m === 'walk' ? clamp(this.streamPan + (rand() - .5) * .8, -1, 1) : m === 'L' ? -1 : 1;
      this.vNoise(tk, .26 + rand() * .2, this.streamF, 6, .0025, this.streamPan, 'bandpass', this.white);
      Bus.push(tk, 'seq', { intensity: .3, freq: this.streamF, dur: .0025, pan: this.streamPan, idx: 0, n: 1, gap: sd / 2, voice: 'stream', stream: true });
    }
    if (i === 0 && rand() < .3) {
      const p = pick([-.95, .95, 0]); this.dB.bedPanTo(t, p);
      Bus.push(t, 'drone', { pan: p, len: 0, freq: this.dB.f, bed: true });
    }
  }
  tick() {
    if (!this.running) return;
    const c = this.ctx, nowP = performance.now();
    // adaptive lookahead: widens when the main thread stalls, falls back to 120 ms otherwise
    if (this.lastTick) this.ahead = Math.max(.12, this.ahead * .995, Math.min(.45, (nowP - this.lastTick) / 1000 * 1.6 + .04));
    this.lastTick = nowP;
    if (this.P.bpm < 1) { this.nextStepTime = c.currentTime + .05; return; }   // bpm 0: sequencer frozen, drones keep sounding
    const ahead = c.currentTime + this.ahead;
    if (this.nextStepTime < c.currentTime - .5) this.nextStepTime = c.currentTime + .02; // background tab: resync
    while (this.nextStepTime < ahead) {
      this.scheduleStep(this.step, this.nextStepTime);
      this.nextStepTime += this.stepDur();
      if (++this.step >= 16) { this.step = 0; this.genBar(); }
    }
  }
  startTimer() {
    this.stopTimer();
    try {
      if (!this.worker) {
        const src = 'let id=null;onmessage=e=>{if(e.data==="start"){clearInterval(id);id=setInterval(()=>postMessage(0),20)}else{clearInterval(id);id=null}}';
        this.worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        this.worker.onmessage = () => this.tick();
      }
      this.worker.postMessage('start');
    } catch (e) { this.worker = null; this.iv = setInterval(() => this.tick(), 20); }
    this.tick();
  }
  stopTimer() { if (this.worker) this.worker.postMessage('stop'); if (this.iv) clearInterval(this.iv); this.iv = null; }
  forceTrig() {
    if (this.running) this.impact(this.ctx.currentTime + .006);
    else Bus.emitNow('trig', { intensity: 1, freq: 41.2, dur: .9, pan: 0, accent: true, src: 'manual' });
  }
  readWave() {
    if (!this.anL) return false;
    this.anL.getByteTimeDomainData(this.waveL); this.anR.getByteTimeDomainData(this.waveR); return true;
  }
}
