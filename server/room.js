// room.js: one online match. The server owns the truth: it runs the same sim.js and match.js at 120 Hz on the
// players' inputs, fills empty seats with practice bots, and sends each player a snapshot every 2 ticks.
// Transport-agnostic: a player is { id, send(data) } and the host calls onBinary / onControl / tick.
import { Sim, carSpec, NO_INPUT, K } from '../sim.js';
import { Match, MODES } from '../match.js';
import { ScriptedBot } from '../bots.js';
import { LearnedBot } from '../brain.js';
import { CARS } from '../carFactory.js';
import { unpackInputs, packSnapshot, unpackSnapshot, quantizeInput, encodeInput, decodeInput } from '../net.js';
import { createHash } from 'node:crypto';
import { normalize as normalizeLoadout } from '../loadout.js';

const AFK_TICKS = 120 * 45;                      // 45 s of live play with no change of input counts as away
const inputKey = i => `${i.throttle},${i.steer},${i.pitch},${i.yaw},${i.roll},${+i.jump}${+i.boost}${+i.handbrake}`;

export const SNAPSHOT_EVERY = 2;              // 60 snapshots a second
const INPUT_WINDOW = { behind: 30, ahead: 240 }; // ticks an input may be off the server's clock and still count
const MAX_PACKETS_PER_SEC = 240;               // input-flood limit per player
const EVENT_TYPES = new Set(['kickoff', 'go', 'goal', 'demolition', 'save', 'shot', 'overtime', 'end', 'phase', 'respawn']);

export class Room {
  // bots: 'rookie' | 'pro' | 'allstar' | 'learned'; policy: the learning bot's weights, used when bots is 'learned' (else Pro)
  // ranked: no bots join, leavers are recorded; record: keep every tick's inputs so the match can be re-simulated
  constructor(R, arena, { id, mode = 'doubles', seed = 1, minutes = 5, designs, bots = 'pro', policy = null, ranked = false, record = false, loadouts, lazyArena = false } = {}) {
    this.id = id; this.modeId = mode; this.mode = MODES[mode]; this.ranked = ranked; this.seed = seed; this.minutes = minutes;
    this.rec = record ? { chunks: [], cur: new Uint8Array(6 * 4096), off: 0 } : null;
    this.flags = []; this.loadouts = loadouts || null;
    const perTeam = this.mode.perTeam; this.seats = [];
    for (const team of ['blue', 'orange']) for (let k = 0; k < perTeam; k++) this.seats.push({ team, design: designs ? designs[this.seats.length] : this.seats.length % CARS.length, player: null, inputs: new Map(), last: NO_INPUT, lead: 0, packets: 0, strikes: 0, account: null, left: false, sameSince: 0, afk: false, loadout: normalizeLoadout(loadouts && loadouts[this.seats.length]) });
    this.sim = new Sim(R, arena, this.seats.map(s => carSpec(CARS[s.design], s.team, { pos: { x: 0, y: 0, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 } })), { lazyArena });
    this.match = new Match(this.sim, { mode, seed, minutes });
    this.bots = this.seats.map((s, i) => bots === 'learned' && policy ? new LearnedBot(i, policy) : new ScriptedBot(i, bots === 'learned' ? 'pro' : bots, seed + i));
    this.started = false; this.skips = new Set(); this.stats = { bytesOut: 0, snapshots: 0 };
  }
  get tick() { return this.sim.tick; }
  freeSeat(team) { return this.seats.findIndex(s => !s.player && (!team || s.team === team)); }
  addPlayer(p, team) {
    const i = this.freeSeat(team) >= 0 ? this.freeSeat(team) : this.freeSeat(); if (i < 0) return -1;
    const s = this.seats[i]; s.player = p; s.inputs.clear(); s.last = NO_INPUT; p.seat = i; p.room = this;
    return i;
  }
  removePlayer(p) {
    const s = this.seats[p.seat];
    if (s && s.player === p) { s.player = null; s.inputs.clear(); if (this.match.phase !== 'ended') { s.left = true; if (this.ranked) this.flag('left', p.seat, { tick: this.tick }); } }
    this.skips.delete(p.id);
  }
  flag(type, seat, extra = {}) { if (this.flags.length < 50 && !this.flags.some(f => f.type === type && f.seat === seat)) this.flags.push({ type, seat, ...extra }); }
  humans() { return this.seats.filter(s => s.player).map(s => s.player); }
  welcome(p) {
    return { t: 'start', room: this.id, seat: p.seat, mode: this.modeId, tick: this.tick, seats: this.seats.map(s => ({ team: s.team, design: s.design, human: !!s.player, loadout: s.loadout })), snapshotEvery: SNAPSHOT_EVERY, ranked: this.ranked };
  }
  start() { if (!this.started) { this.started = true; this.match.start(); this.flushEvents(); } }

  // binary input packet from a player; checked for shape, range and rate before it is used
  onBinary(p, buf) {
    const s = this.seats[p.seat]; if (!s || s.player !== p) return;
    if (++s.packets > MAX_PACKETS_PER_SEC) { if (++s.strikes === 200) this.flag('flood', p.seat); return; }
    const list = unpackInputs(buf); if (!list) { if (++s.strikes === 200) this.flag('malformed', p.seat); return; }
    for (const { tick, input } of list) {
      if (tick < this.tick - INPUT_WINDOW.behind || tick > this.tick + INPUT_WINDOW.ahead) continue; // out of range: ignored
      if (tick > this.tick && !s.inputs.has(tick)) s.inputs.set(tick, input);
    }
    const newest = list[list.length - 1].tick; s.newest = Math.max(s.newest || 0, newest);
  }
  onControl(p, msg) {
    if (msg.t === 'skip') { this.skips.add(p.id); if (this.skips.size >= this.humans().length) this.match.skipReplay(); }
  }
  everySecond() { for (const s of this.seats) s.packets = 0; }

  // one server tick: each seat plays its input for this tick (a missing one repeats the last), bots play theirs
  // forced: the inputs to play this tick (a re-simulation for review); otherwise players' and bots' inputs
  tick1(forced) {
    const t = this.tick + 1, inputs = forced || this.seats.map((s, i) => {
      if (!s.player) return this.ranked && !s.left ? NO_INPUT : quantizeInput(this.bots[i].input(this.sim)); // ranked: a bot only for a seat someone left
      const inp = s.inputs.get(t); if (inp) { s.last = inp; s.inputs.delete(t); } else s.missed = (s.missed || 0) + 1;
      for (const k of s.inputs.keys()) if (k < t) s.inputs.delete(k);
      return s.last;
    });
    this.lastInputs = inputs;
    if (this.rec) this.record(inputs);
    if (!forced && this.match.phase === 'live') this.seats.forEach((s, i) => {
      if (!s.player) return; const k = inputKey(s.last);
      if (k === s.prevKey) { if (++s.sameSince > AFK_TICKS && !s.afk) { s.afk = true; this.flag('afk', i, { tick: t }); } } else s.sameSince = 0;
      s.prevKey = k;
    });
    this.match.step(inputs);
    this.flushEvents();
    if (this.match.phase !== 'replay') this.skips.clear();
    if (t % SNAPSHOT_EVERY === 0) this.broadcastSnapshots();
  }
  record(inputs) {
    const r = this.rec, need = 6 * inputs.length;
    if (r.off + need > r.cur.length) { r.chunks.push(r.cur.subarray(0, r.off)); r.cur = new Uint8Array(6 * 4096); r.off = 0; }
    const v = new DataView(r.cur.buffer); for (const inp of inputs) { encodeInput(inp, v, r.off); r.off += 6; }
  }
  recording() { const r = this.rec; if (!r) return null; return Buffer.concat([...r.chunks, r.cur.subarray(0, r.off)].map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength))); }
  // a fingerprint of the exact game state, stored with a ranked result and checked again by a re-simulation
  checksum() { return createHash('sha256').update(new Uint8Array(packSnapshot(this.sim, this.match, 0, 0, this.seats.map(() => NO_INPUT)))).digest('hex').slice(0, 16); }
  flushEvents() {
    const evs = this.match.events.filter(e => EVENT_TYPES.has(e.type)); this.match.events.length = 0;
    if (evs.length) for (const p of this.humans()) p.send(JSON.stringify({ t: 'events', tick: this.tick, events: evs }));
  }
  broadcastSnapshots() {
    // the server rounds its own state exactly as the wire does, so every client rewinds to the very numbers the
    // server continues from; without this, 1 cm of rounding grows to half a metre within 12 ticks of contact
    const ins = this.lastInputs || this.seats.map(() => NO_INPUT);
    const q = unpackSnapshot(packSnapshot(this.sim, this.match, 0, 0, ins), this.seats.length, this.sim.pads.length);
    this.sim.load(q.state);
    if (!this.seats.some(s => s.player)) return; // nobody to send to (a re-simulation, or an empty room)
    const base = packSnapshot(this.sim, this.match, 0, 0, ins);
    for (const s of this.seats) {
      if (!s.player) continue;
      // lead: how far ahead of the server clock this player's newest input is; the client steers it to about 3 ticks
      const lead = (s.newest || 0) - this.tick;
      // one snapshot for everyone; only the ack and lead fields differ per player (bytes 5-10 of the header)
      const buf = base.slice(0), v = new DataView(buf); v.setUint32(5, (s.newest || 0) >>> 0); v.setInt16(9, Math.max(-32768, Math.min(32767, lead)));
      s.player.send(buf); this.stats.bytesOut += buf.byteLength; this.stats.snapshots++;
    }
  }
}

// re-simulate a recorded match from its inputs alone (6 bytes per seat per tick) and return how it ended
export function resimulate(R, arena, { mode, seed, minutes, designs, inputs }) {
  const room = new Room(R, arena, { mode, seed, minutes, designs, ranked: true });
  const n = room.seats.length, v = new DataView(inputs.buffer, inputs.byteOffset, inputs.byteLength), ticks = Math.floor(inputs.byteLength / (6 * n));
  room.start();
  for (let t = 0; t < ticks; t++) { const ins = []; for (let i = 0; i < n; i++) ins.push(decodeInput(v, (t * n + i) * 6)); room.tick1(ins); }
  const out = { ticks, score: { ...room.match.score }, phase: room.match.phase, checksum: room.checksum() };
  room.sim.world.free(); return out;
}
