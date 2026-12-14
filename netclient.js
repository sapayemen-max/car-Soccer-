// netclient.js: the player's side of online play. The client runs the same simulation ahead of the server so its
// own car answers at once. Each snapshot is the truth for its tick: the client loads it, plays its own stored
// inputs forward again to the present (rollback), and eases the drawn cars over any difference.
// The client keeps its clock a few ticks ahead of the server's, using the lead the server reports.
import { Sim, carSpec, NO_INPUT, K } from './sim.js';
import { CARS } from './carFactory.js';
import { MODES } from './match.js';
import { packInputs, unpackSnapshot, quantizeInput, INPUT_REDUNDANCY } from './net.js';

export const TARGET_LEAD = 4;        // ticks of margin we want our inputs to arrive ahead of the server, at best
export const MAX_LEAD = 30;          // and at most, when the connection stalls (250 ms)
export const VISIBLE_ERROR = 0.5;    // m: a correction of the own car larger than this counts as visible
const MATCH_POS = 0.04, MATCH_VEL = 0.15, MATCH_SPIN = 0.05; // within this, a snapshot agrees with our prediction

export class NetClient {
  constructor(R, arena, welcome, send) {
    this.send = send; this.me = welcome.seat; this.seats = welcome.seats; this.mode = MODES[welcome.mode]; this.modeId = welcome.mode;
    this.sim = new Sim(R, arena, welcome.seats.map(s => carSpec(CARS[s.design], s.team, { pos: { x: 0, y: 0, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 } })), {});
    this.sim.tick = welcome.tick + TARGET_LEAD + 6; this.sim.time = this.sim.tick * K.dt;
    this.inputs = new Map(); this.others = welcome.seats.map(() => NO_INPUT);
    this.view = { phase: 'countdown', phaseTime: 0, clock: 300, score: { blue: 0, orange: 0 }, overtime: false, snapTick: welcome.tick };
    this.acc = 0; this.rate = 1; this.target = TARGET_LEAD; this.calm = 0; this.sentUpTo = 0; this.pending = null; this.lastSnap = -1; this.synced = false;
    this.offsets = welcome.seats.map(() => ({ x: 0, y: 0, z: 0 })); this.ballOffset = { x: 0, y: 0, z: 0 };
    this.stats = { snapshots: 0, rollbacks: 0, resim: 0, corrections: 0, visible: 0, worst: 0, bytesIn: 0, bytesOut: 0, lateInputs: 0, leads: [] };
    this.events = []; this.local = [];
  }
  get tick() { return this.sim.tick; }
  // phase the server will be in at tick t, from the last snapshot (only the countdown ends on a timer)
  phaseAt(t) { const v = this.view; if (v.phase === 'countdown' && v.phaseTime + (t - v.snapTick) * K.dt >= 3) return 'live'; return v.phase; }
  stepTo(t) {
    const ph = this.phaseAt(t);
    if (ph === 'live' || ph === 'goal') {
      const mine = this.inputs.get(t) || NO_INPUT;
      this.sim.step(this.sim.cars.map((c, i) => i === this.me ? mine : this.others[i]));
      // effects and sounds come from our own prediction (hits, pad pickups), never from a re-simulation
      if (!this.resimulating) for (const e of this.sim.events) if (e.type === 'hit' || e.type === 'pad') this.local.push(e);
      this.sim.events.length = 0;
      this.record(t);
      if (this.debug) { const me = this.sim.cars[this.me], p = me.body.translation(), b = this.sim.ball.translation();
        const near = Math.min(Math.hypot(p.x - b.x, p.y - b.y, p.z - b.z) - 3.2, ...this.sim.cars.filter(o => o !== me).map(o => { const q = o.body.translation(); return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) - 3; }));
        this.debug.set(t, { car: me.save(), input: mine, phase: ph, near, body: me.bodyTouching(), contacts: me.contacts }); }
    } else { this.sim.tick++; this.sim.time += K.dt; }
  }
  // what we predicted at each tick: every body's position, velocity and spin, and our own car's state flags
  record(t) {
    if (!this.hist) this.hist = new Map();
    const bodies = [...this.sim.cars.map(c => c.body), this.sim.ball], a = new Float64Array(bodies.length * 9);
    bodies.forEach((b, i) => { const p = b.translation(), v = b.linvel(), w = b.angvel(); a.set([p.x, p.y, p.z, v.x, v.y, v.z, w.x, w.y, w.z], i * 9); });
    const me = this.sim.cars[this.me];
    this.hist.set(t, { a, flags: [me.jumping, me.hasJumped, me.usedSecond, me.flipping, me.demolished, me.prevJump, Math.round(me.boost)].join() });
    this.hist.delete(t - 240);
  }
  agrees(s) {
    const h = this.hist && this.hist.get(s.tick); if (!h) return false;
    const st = s.state, list = [...st.cars.map(c => [c.t, c.v, c.w]), [st.ball.t, st.ball.v, st.ball.w]];
    for (let i = 0; i < list.length; i++) {
      const [p, v, w] = list[i], o = i * 9, a = h.a;
      if (Math.abs(a[o] - p.x) > MATCH_POS || Math.abs(a[o + 1] - p.y) > MATCH_POS || Math.abs(a[o + 2] - p.z) > MATCH_POS) return false;
      if (Math.abs(a[o + 3] - v.x) > MATCH_VEL || Math.abs(a[o + 4] - v.y) > MATCH_VEL || Math.abs(a[o + 5] - v.z) > MATCH_VEL) return false;
      if (Math.abs(a[o + 6] - w.x) > MATCH_SPIN || Math.abs(a[o + 7] - w.y) > MATCH_SPIN || Math.abs(a[o + 8] - w.z) > MATCH_SPIN) return false;
    }
    const me = st.cars[this.me].f; // boost, demolished, ..., jumping 3, hasJumped 6, usedSecond 8, flipping 9, prevJump 12
    return h.flags === [me[3], me[6], me[8], me[9], me[1], me[12], Math.round(me[0])].join();
  }
  // advance real time; input() returns this frame's controls
  update(dt, input) {
    if (this.pending) { const p = this.pending; this.pending = null; this.reconcile(p); }
    this.acc += dt * this.rate;
    let n = 0;
    while (this.acc >= K.dt && n++ < 40) {
      this.acc -= K.dt;
      const t = this.tick + 1, q = quantizeInput(input);
      this.inputs.set(t, q);
      this.stepTo(t);
    }
    // one packet per frame: the ticks made since the last packet plus the 4 before them again
    if (this.tick > this.sentUpTo) {
      const first = Math.max(1, this.tick - 15, Math.min(this.sentUpTo + 1, this.tick) - INPUT_REDUNDANCY), list = [];
      for (let k = first; k <= this.tick; k++) list.push(this.inputs.get(k) || NO_INPUT);
      const pkt = packInputs(first, list); this.stats.bytesOut += pkt.byteLength; this.send(pkt); this.sentUpTo = this.tick;
    }
    if (this.acc > K.dt * 40) this.acc = 0; // a long stall: the server's lead report brings the clock back
    const k = 1 - Math.exp(-12 * dt);
    { const c = this.sim.cars[this.me], v = c.body.linvel(), b = c.body.translation(), lag = this.acc - K.dt, o = this.offsets[this.me];
      // where the car is drawn: between its last two ticks, plus the easing offset
      const d = { x: b.x + v.x * lag + o.x * (1 - k), y: b.y + v.y * lag + o.y * (1 - k), z: b.z + v.z * lag + o.z * (1 - k) };
      if (this.lastDrawn && !c.demolished) { const ex = { x: this.lastDrawn.x + v.x * dt, y: this.lastDrawn.y + v.y * dt, z: this.lastDrawn.z + v.z * dt }, pop = Math.hypot(d.x - ex.x, d.y - ex.y, d.z - ex.z); if (pop < 4 && pop > 0.15) this.stats.pops = (this.stats.pops || 0) + 1; }
      this.lastDrawn = d; this.drawn = d; }
    for (const o of [...this.offsets, this.ballOffset]) { o.x *= 1 - k; o.y *= 1 - k; o.z *= 1 - k; }
  }
  jumpPending() { return !!this.jump; }
  onBinary(buf) {
    this.stats.bytesIn += buf.byteLength;
    const s = unpackSnapshot(buf, this.sim.cars.length, this.sim.pads.length);
    if (s && s.tick > this.lastSnap && (!this.pending || s.tick > this.pending.tick)) this.pending = s;
  }
  onControl(msg) { if (msg.t === 'events') for (const e of msg.events) this.events.push(e); }
  reconcile(s) {
    this.lastSnap = s.tick; this.stats.snapshots++;
    const now = this.tick, mine = this.sim.cars[this.me];
    Object.assign(this.view, { phase: s.phase, phaseTime: s.phaseTime, clock: s.clock, score: s.score, overtime: s.overtime, snapTick: s.tick });
    // clock: first contact jumps the client to the right lead; after that the rate is nudged by 1% per tick of error
    this.stats.leads.push(s.lead);
    if (s.ack > 0 && (!this.synced || Math.abs(s.lead - TARGET_LEAD) > 30)) { this.synced = true; this.jump = TARGET_LEAD - s.lead; }
    // late inputs widen the margin at once; 2 calm seconds narrow it again, one tick at a time
    if (s.ack > 0 && s.lead < 1) { this.stats.lateInputs++; this.target = Math.min(MAX_LEAD, this.target + 2); this.calm = 0; }
    else if (++this.calm > 60 && this.target > TARGET_LEAD) { this.target--; this.calm = 0; }
    this.rate = 1 + Math.max(-0.05, Math.min(0.05, (this.target - s.lead) * 0.01));
    // our prediction of this tick was right: keep it (rolling back would only add solver noise), take the new inputs
    if (!this.jumpPending() && this.agrees(s)) { this.others = s.inputs; this.stats.kept = (this.stats.kept || 0) + 1; for (const k of this.inputs.keys()) if (k < s.tick - 8) this.inputs.delete(k); return; }
    // where we drew everything before the correction
    const before = this.sim.cars.map(c => c.body.translation()), ballBefore = this.sim.ball.translation();
    if (this.debug && this.onCompare) { const h = this.debug.get(s.tick); if (h) this.onCompare(h, s); }
    this.sim.load(s.state); this.others = s.inputs;
    let end = now + (this.jump || 0); this.jump = 0;
    if (end < s.tick) end = s.tick;
    this.resimulating = true;
    for (let t = s.tick + 1; t <= end; t++) { this.stepTo(t); this.stats.resim++; }
    this.resimulating = false;
    this.stats.rollbacks++;
    for (const k of this.inputs.keys()) if (k < s.tick - 8) this.inputs.delete(k);
    // ease the drawn cars over the difference instead of snapping them
    this.sim.cars.forEach((c, i) => {
      if (c.demolished) { this.offsets[i] = { x: 0, y: 0, z: 0 }; return; }
      const a = before[i], b = c.body.translation(), d = { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }, e = Math.hypot(d.x, d.y, d.z);
      if (e > 8) { this.offsets[i] = { x: 0, y: 0, z: 0 }; return; } // a teleport (respawn, kickoff): no easing
      this.offsets[i].x += d.x; this.offsets[i].y += d.y; this.offsets[i].z += d.z;
      if (i === this.me && end === now) { if (e > 0.05) this.stats.corrections++; if (e > VISIBLE_ERROR) { this.stats.visible++; if (this.onVisible) this.onVisible(e, s); } this.stats.worst = Math.max(this.stats.worst, e); }
    });
    const bb = this.sim.ball.translation(), db = { x: ballBefore.x - bb.x, y: ballBefore.y - bb.y, z: ballBefore.z - bb.z };
    if (Math.hypot(db.x, db.y, db.z) < 8) { this.ballOffset.x += db.x; this.ballOffset.y += db.y; this.ballOffset.z += db.z; } else this.ballOffset = { x: 0, y: 0, z: 0 };
  }
}
