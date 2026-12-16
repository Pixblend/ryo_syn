// ryo_syn — OSC-like event bus (audio clock → visual dispatch)
// Events are scheduled at their exact AudioContext time, then dispatched to the renderer
// when that time becomes audible. Addresses: trig, seq, drone, section.
export const Bus = {
  q: [], h: { trig: [], seq: [], drone: [], section: [] },
  on(k, f) { this.h[k].push(f); },
  push(t, k, d) { this.q.push({ t, k, d }); },
  emitNow(k, d) { for (const f of this.h[k]) f(d); },
  flush(now) {
    if (!this.q.length) return;
    this.q.sort((a, b) => a.t - b.t);
    let i = 0;
    while (i < this.q.length && this.q[i].t <= now) {
      const e = this.q[i++];
      if (now - e.t < 0.25) for (const f of this.h[e.k]) f(e.d); // drop stale events (hidden tab)
    }
    if (i) this.q.splice(0, i);
  },
  clear() { this.q.length = 0; }
};
