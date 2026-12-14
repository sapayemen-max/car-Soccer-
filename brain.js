// brain.js: the learning bot's runtime, shared by training (Node) and play (browser and server).
// Observations: what one car sees, mirrored so every car attacks toward +z. Actions: the 90-entry lookup table the
// reference game's community trainers use (24 ground, 66 air combinations of the 8 controls), held for 8 ticks.
// The network is a small MLP; weights load from JSON (also exported as ONNX by the trainer).
import { K, NO_INPUT, vec } from './sim.js';
const { V, sub, dot, rot, unrot } = vec;

export const ACTION_REPEAT = 8; // 15 decisions a second
export const ACTIONS = (() => {
  const a = [];
  for (const throttle of [-1, 0, 1]) for (const steer of [-1, 0, 1]) for (const boost of [0, 1]) for (const handbrake of [0, 1]) {
    if (boost === 1 && throttle !== 1) continue;
    a.push({ throttle: throttle || boost, steer, pitch: 0, yaw: steer, roll: 0, jump: false, boost: !!boost, handbrake: !!handbrake });
  }
  for (const pitch of [-1, 0, 1]) for (const yaw of [-1, 0, 1]) for (const roll of [-1, 0, 1]) for (const jump of [0, 1]) for (const boost of [0, 1]) {
    if (jump === 1 && yaw !== 0) continue;
    if (pitch === 0 && roll === 0 && jump === 0) continue;
    a.push({ throttle: boost, steer: yaw, pitch, yaw, roll, jump: !!jump, boost: !!boost, handbrake: jump === 1 && (pitch !== 0 || yaw !== 0 || roll !== 0) });
  }
  return a;
})();

// the action closest to a set of continuous controls (used to imitate the scripted bot)
export function nearestAction(inp, grounded) {
  let best = 0, bd = 1e9;
  ACTIONS.forEach((a, i) => {
    const air = i >= 24; if (grounded && air && !inp.jump) return; if (!grounded && !air && !inp.jump) return;
    const d = (a.throttle - inp.throttle) ** 2 + (a.steer - inp.steer) ** 2 + (grounded ? 0 : (a.pitch - inp.pitch) ** 2 + (a.roll - inp.roll) ** 2) + (a.jump !== !!inp.jump ? 4 : 0) + (a.boost !== !!inp.boost ? 2 : 0) + (a.handbrake !== !!inp.handbrake ? 0.5 : 0);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

// orange sees the field turned half a turn, so both teams attack +z
const M = s => v => V(v.x * s, v.y, v.z * s);
let bigPadOrder = null;
export const OBS_SIZE = 9 + 26 + 6 + 20 + 6;
export function buildObs(sim, i, out = new Float32Array(OBS_SIZE)) {
  const c = sim.cars[i], s = c.team === 'blue' ? 1 : -1, m = M(s);
  const opp = sim.cars.find(o => o.team !== c.team) || c;
  const bp = m(sim.ball.translation()), bv = m(sim.ball.linvel()), bw = m(sim.ball.angvel());
  let k = 0; const put = (...xs) => { for (const x of xs) out[k++] = Number.isFinite(x) ? x : 0; };
  put(bp.x / 110, bp.y / 68, bp.z / 165, bv.x / 69, bv.y / 69, bv.z / 69, bw.x / 6, bw.y / 6, bw.z / 6);
  const car = (o) => {
    const b = o.body, q = b.rotation(), p = m(b.translation()), v = m(b.linvel()), w = m(b.angvel()), f = m(rot(q, V(0, 0, 1))), u = m(rot(q, V(0, 1, 0)));
    return { p, v, w, f, u, q, o };
  };
  const me = car(c), op = car(opp);
  // own car: position, velocity, spin, nose and roof directions, boost and state, then the ball in the car's frame
  const flip = !c.usedSecond && (!c.hasJumped || c.sinceJump < K.doubleJumpWindow);
  const toLocal = a => unrot(c.body.rotation(), s === 1 ? a : V(-a.x, a.y, -a.z)); // world vectors (mirrored) into the car's frame
  const relB = toLocal(sub(bp, me.p)), relBV = toLocal(sub(bv, me.v));
  put(me.p.x / 110, me.p.y / 68, me.p.z / 165, me.v.x / 69, me.v.y / 69, me.v.z / 69, me.w.x / 5.5, me.w.y / 5.5, me.w.z / 5.5,
    me.f.x, me.f.y, me.f.z, me.u.x, me.u.y, me.u.z, c.boost / 100, c.contacts >= 3 ? 1 : 0, flip ? 1 : 0, c.supersonic ? 1 : 0, c.demolished ? 1 : 0,
    relB.x / 50, relB.y / 50, relB.z / 50, relBV.x / 69, relBV.y / 69, relBV.z / 69);
  // the ball relative to us, in field axes
  put((bp.x - me.p.x) / 110, (bp.y - me.p.y) / 68, (bp.z - me.p.z) / 165, (bv.x - me.v.x) / 69, (bv.y - me.v.y) / 69, (bv.z - me.v.z) / 69);
  // the opponent
  const relO = toLocal(sub(op.p, me.p));
  put(op.p.x / 110, op.p.y / 68, op.p.z / 165, op.v.x / 69, op.v.y / 69, op.v.z / 69, op.f.x, op.f.y, op.f.z, op.u.x, op.u.y, op.u.z,
    opp.boost / 100, opp.contacts >= 3 ? 1 : 0, opp.demolished ? 1 : 0, relO.x / 50, relO.y / 50, relO.z / 50, (op.p.x - me.p.x) / 110, (op.p.z - me.p.z) / 165);
  // the six big pads, in the same mirrored order for both teams
  if (!bigPadOrder) bigPadOrder = sim.pads.filter(p => p.big).map(p => p.i);
  const bigs = bigPadOrder.map(j => sim.pads[j]);
  const order = [...bigs].sort((a, b) => (s * a.pos.z - s * b.pos.z) || (s * a.pos.x - s * b.pos.x));
  for (const p of order) put(p.active ? 1 : 0);
  return out;
}

// ---- a small fully connected network: ReLU hidden layers, linear output ----
export class MLP {
  constructor(sizes, init = true) {
    this.sizes = sizes; this.W = []; this.b = [];
    for (let l = 0; l < sizes.length - 1; l++) {
      const n = sizes[l], m = sizes[l + 1], W = new Float32Array(n * m), sc = Math.sqrt(2 / n) * (l === sizes.length - 2 ? 0.1 : 1);
      if (init) for (let i = 0; i < W.length; i++) W[i] = gauss() * sc;
      this.W.push(W); this.b.push(new Float32Array(m));
    }
  }
  // x: Float32Array of batch*in; returns the activations of every layer (for backprop)
  forward(x, batch) {
    const acts = [x];
    for (let l = 0; l < this.W.length; l++) {
      const n = this.sizes[l], m = this.sizes[l + 1], W = this.W[l], b = this.b[l], inp = acts[l], out = new Float32Array(batch * m), last = l === this.W.length - 1;
      for (let r = 0; r < batch; r++) {
        const ro = r * m, ri = r * n;
        for (let j = 0; j < m; j++) out[ro + j] = b[j];
        for (let i = 0; i < n; i++) { const xi = inp[ri + i]; if (xi === 0) continue; const wi = i * m; for (let j = 0; j < m; j++) out[ro + j] += xi * W[wi + j]; }
        if (!last) for (let j = 0; j < m; j++) if (out[ro + j] < 0) out[ro + j] = 0;
      }
      acts.push(out);
    }
    return acts;
  }
  // gradOut: dLoss/dOutput (batch*outSize); fills this.gW, this.gb
  backward(acts, gradOut, batch) {
    if (!this.gW) { this.gW = this.W.map(w => new Float32Array(w.length)); this.gb = this.b.map(b => new Float32Array(b.length)); }
    this.gW.forEach(g => g.fill(0)); this.gb.forEach(g => g.fill(0));
    let g = gradOut;
    for (let l = this.W.length - 1; l >= 0; l--) {
      const n = this.sizes[l], m = this.sizes[l + 1], W = this.W[l], gW = this.gW[l], gb = this.gb[l], inp = acts[l];
      const gin = l > 0 ? new Float32Array(batch * n) : null;
      for (let r = 0; r < batch; r++) {
        const ro = r * m, ri = r * n;
        for (let j = 0; j < m; j++) gb[j] += g[ro + j];
        for (let i = 0; i < n; i++) {
          const xi = inp[ri + i], wi = i * m; let s = 0;
          for (let j = 0; j < m; j++) { const gj = g[ro + j]; if (xi !== 0) gW[wi + j] += xi * gj; s += W[wi + j] * gj; }
          if (gin) gin[ri + i] = inp[ri + i] > 0 ? s : 0; // ReLU of the layer below
        }
      }
      g = gin;
    }
  }
  toJSON() { return { sizes: this.sizes, W: this.W.map(w => Array.from(w, x => +x.toFixed(6))), b: this.b.map(b => Array.from(b, x => +x.toFixed(6))) }; }
  static fromJSON(j) { const n = new MLP(j.sizes, false); n.W = j.W.map(w => Float32Array.from(w)); n.b = j.b.map(b => Float32Array.from(b)); return n; }
}
export class Adam {
  constructor(net, lr = 3e-4) { this.net = net; this.lr = lr; this.t = 0; this.m = [...net.W, ...net.b].map(a => new Float32Array(a.length)); this.v = this.m.map(a => new Float32Array(a.length)); }
  step(clip = 0.5) {
    const ps = [...this.net.W, ...this.net.b], gs = [...this.net.gW, ...this.net.gb];
    let norm2 = 0; for (const g of gs) for (let i = 0; i < g.length; i++) norm2 += g[i] * g[i];
    const scale = Math.sqrt(norm2) > clip ? clip / Math.sqrt(norm2) : 1;
    this.t++; const b1 = 0.9, b2 = 0.999, c1 = 1 - b1 ** this.t, c2 = 1 - b2 ** this.t;
    ps.forEach((p, k) => { const g = gs[k], m = this.m[k], v = this.v[k]; for (let i = 0; i < p.length; i++) { const gi = g[i] * scale; m[i] = b1 * m[i] + (1 - b1) * gi; v[i] = b2 * v[i] + (1 - b2) * gi * gi; p[i] -= this.lr * (m[i] / c1) / (Math.sqrt(v[i] / c2) + 1e-8); } });
  }
}
function gauss() { let u = 0, v = 0; while (u === 0) u = Math.random(); v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
export function softmax(logits, o, n, out) { let mx = -1e9; for (let j = 0; j < n; j++) mx = Math.max(mx, logits[o + j]); let s = 0; for (let j = 0; j < n; j++) { out[j] = Math.exp(logits[o + j] - mx); s += out[j]; } for (let j = 0; j < n; j++) out[j] /= s; return out; }

// the bot that plays with a trained network: one decision every 8 ticks, the chosen controls held in between
export class LearnedBot {
  constructor(index, weights, { greedy = true } = {}) { this.i = index; this.net = weights instanceof MLP ? weights : MLP.fromJSON(weights); this.greedy = greedy; this.k = 0; this.cur = NO_INPUT; this.obs = new Float32Array(OBS_SIZE); this.p = new Float32Array(ACTIONS.length); }
  input(sim) {
    if (this.k++ % ACTION_REPEAT === 0) {
      buildObs(sim, this.i, this.obs);
      const out = this.net.forward(this.obs, 1).at(-1); softmax(out, 0, ACTIONS.length, this.p);
      let a = 0;
      if (this.greedy) { for (let j = 1; j < ACTIONS.length; j++) if (this.p[j] > this.p[a]) a = j; }
      else { let r = Math.random(); for (a = 0; a < ACTIONS.length - 1; a++) { r -= this.p[a]; if (r <= 0) break; } }
      this.cur = ACTIONS[a];
    }
    return this.cur;
  }
}
