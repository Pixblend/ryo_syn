// ryo_syn — small shared helpers
export const rand = Math.random;
export const randi = (a, b) => a + Math.floor(rand() * (b - a + 1));
export const pick = a => a[(rand() * a.length) | 0];
export const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
export const lerp = (a, b, t) => a + (b - a) * t;
export const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const wpick = o => { let s = 0; for (const k in o) s += o[k]; let r = rand() * s; for (const k in o) { r -= o[k]; if (r <= 0) return k; } return Object.keys(o)[0]; };
export const fmtK = n => n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);
export const extOf = n => (n.split('.').pop() || '').toLowerCase();
export const yieldUI = () => new Promise(r => setTimeout(r, 16));
export const decay = (dt, tau) => Math.exp(-dt / tau);

// DOM lookup that never throws: a version's panel elements only exist while that version is active,
// so late async work (a file finishing to load after a switch) writes into a harmless stub instead.
const NULL_EL = new Proxy(function () {}, {
  get: (t, k) => k === Symbol.toPrimitive ? () => '' : NULL_EL,
  set: () => true,
  apply: () => NULL_EL,
});
export const $ = id => document.getElementById(id) || NULL_EL;
