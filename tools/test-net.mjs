// Phase 6 check: a 2v2 between four networked clients and the authoritative room, over links with a 100 ms round
// trip and 1% packet loss. WebSocket runs on TCP, so a lost packet is not dropped: it arrives one retransmission
// timeout late and holds up everything sent after it on that link (head-of-line blocking). Each client is driven by
// a practice bot reading its own predicted game, so the players actually chase the ball, hit it and collide.
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { parseArenaGLB, K } from '../sim.js';
import { Room } from '../server/room.js';
import { NetClient, VISIBLE_ERROR } from '../netclient.js';
import { Bot } from '../bots.js';
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url));
const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const ONE_WAY = +(process.env.ONE_WAY_MS || 50) / 1000, LOSS = +(process.env.LOSS || 0.01), RTO = +(process.env.RTO_MS || 125) / 1000, JITTER = +(process.env.JITTER_MS || 5) / 1000;
const MINUTES = +(process.env.MINUTES || 2), MODE = process.env.MODE || 'doubles';
let now = 0; // simulated seconds
class Link { // an in-order, lossy-but-reliable link, like a TCP stream
  constructor(deliver) { this.q = []; this.deliver = deliver; this.lastAt = 0; this.sent = 0; this.lost = 0; }
  send(data) { this.sent++; let at = now + ONE_WAY + Math.random() * JITTER; if (Math.random() < LOSS) { at += RTO; this.lost++; } at = Math.max(at, this.lastAt); this.lastAt = at; this.q.push({ at, data }); }
  pump() { while (this.q.length && this.q[0].at <= now) this.deliver(this.q.shift().data); }
}
const room = new Room(RAPIER, arena, { id: 'test', mode: MODE, seed: 7, minutes: 5 });
const clients = [];
for (let i = 0; i < room.seats.length; i++) {
  const p = { id: 'p' + i, send: d => toClient.send(d) };
  const toClient = new Link(d => typeof d === 'string' ? c.client && c.client.onControl(JSON.parse(d)) : c.client && c.client.onBinary(d));
  const toServer = new Link(d => room.onBinary(p, d));
  const c = { p, toClient, toServer, client: null, bot: null };
  room.addPlayer(p); clients.push(c);
}
for (const c of clients) { c.client = new NetClient(RAPIER, arena, room.welcome(c.p), d => c.toServer.send(d)); c.bot = new Bot(c.client.me); }
const why = {}; const cmp = { n: 0, big: 0, examples: [] };
const usedLog = room.seats.map(() => new Map()); const origStep = room.match.step.bind(room.match);
room.match.step = inputs => { inputs.forEach((x, i) => usedLog[i].set(room.tick + 1, x)); return origStep(inputs); };
for (const c of clients) { c.client.debug = new Map(); c.client.onCompare = (h, s) => { const me = c.client.me, a = h.car.t, b = s.state.cars[me].t, e = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); cmp.n++;
  if (e > 0.3) { cmp.big++; if (cmp.examples.length < 6) { const used = usedLog[me].get(s.tick), names = ['boost', 'demolished', 'respawn', 'jumping', 'jumpTimer', 'jumpTicks', 'hasJumped', 'sinceJump', 'usedSecond', 'flipping', 'flipTimer', 'autoFlip', 'prevJump', 'contacts', 'grounded', 'supersonic', 'boosting', 'steerVis', 'lastHitTick', 'unlimited'];
    const diffs = h.car.f.map((v, k) => (v !== s.state.cars[me].f[k] && !(typeof v === 'number' && Math.abs(v - s.state.cars[me].f[k]) < 0.5)) ? names[k] + ' ' + v + '/' + s.state.cars[me].f[k] : null).filter(Boolean);
    let inDiff = 0; for (let k = s.tick - 30; k <= s.tick; k++) { const ci = c.client.debug.get(k), si = usedLog[me].get(k); if (ci && si && JSON.stringify(ci.input) !== JSON.stringify(si)) inDiff++; }
    cmp.examples.push(`seat ${me} tick ${s.tick}: ${e.toFixed(2)} m off; client phase ${h.phase}, server ${s.phase}; inputs differing in the last 30 ticks: ${inDiff}; fields ${diffs.join(', ')}`); } } };
  c.client.debug.clear = c.client.debug.clear; }
for (const c of clients) c.client.onVisible = (e, snap) => { const sim = c.client.sim, me = sim.cars[c.client.me], p = me.body.translation(), b = sim.ball.translation();
  const dBall = Math.hypot(p.x - b.x, p.y - b.y, p.z - b.z) - 3.2, dCar = Math.min(...sim.cars.filter(o => o !== me).map(o => { const q = o.body.translation(); return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z); }));
  let minNear = 99, scrape = 0; for (let t = snap.tick - 20; t <= sim.tick; t++) { const h = c.client.debug.get(t); if (h) { minNear = Math.min(minNear, h.near); if (h.body) scrape++; } }
  const k = minNear < 1.5 ? 'touching something in the window' : scrape ? 'body scraping the arena' : me.contacts < 3 ? 'in air, alone' : 'on ground, alone'; why[k] = (why[k] || 0) + 1; };
room.start();
// main loop: the server ticks at 120 Hz on its own clock; clients render at 60 fps with a little frame jitter
const frame = 1 / 60, end = MINUTES * 60; let serverAcc = 0, lastSec = 0;
const t0 = Date.now();
while (now < end) {
  const dt = frame * (0.9 + Math.random() * 0.2); now += dt; serverAcc += dt;
  while (serverAcc >= K.dt) { serverAcc -= K.dt; room.tick1(); }
  if (Math.floor(now) > lastSec) { lastSec = Math.floor(now); room.everySecond(); }
  for (const c of clients) { c.toServer.pump(); c.toClient.pump(); }
  for (const c of clients) c.client.update(dt, c.bot.input(c.client.sim));
}
const mins = end / 60;
console.log(`${MODE}, ${MINUTES} min of play, round trip ${(ONE_WAY * 2000).toFixed(0)} ms, loss ${(LOSS * 100).toFixed(1)}% (each loss +${RTO * 1000} ms, head-of-line), in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
console.log(`score ${JSON.stringify(room.match.score)}, phase ${room.match.phase}, clock ${room.match.clockText()}`);
let worstRate = 0;
for (const c of clients) {
  const s = c.client.stats, l = s.leads.slice(20), avgLead = l.reduce((a, b) => a + b, 0) / l.length;
  const rate = (s.pops || 0) / mins; worstRate = Math.max(worstRate, rate);
  console.log(`player ${c.p.id}: frames where the drawn car pops > 15 cm off its path ${s.pops || 0} (${((s.pops || 0) / mins).toFixed(2)}/min); own-car corrections over 0.5 m ${s.visible} (${rate.toFixed(2)}/min, > ${VISIBLE_ERROR} m), small ${s.corrections}, worst ${s.worst.toFixed(2)} m; inputs late ${s.lateInputs}/${s.snapshots}; lead ${avgLead.toFixed(1)} ticks; down ${(s.bytesIn / 1024 / end).toFixed(1)} KB/s, up ${(s.bytesOut / 1024 / end).toFixed(1)} KB/s; packets lost ${c.toServer.lost + c.toClient.lost}`);
}
console.log(`server: ${room.stats.snapshots} snapshots, ${(room.stats.bytesOut / 1024 / end / clients.length).toFixed(1)} KB/s per player; missed inputs per seat ${room.seats.map(s => s.missed || 0).join(', ')}`);
console.log('visible corrections by situation:', JSON.stringify(why));
console.log(`predicted own car vs server at snapshot ticks: ${cmp.big} of ${cmp.n} over 0.3 m`); cmp.examples.forEach(x => console.log('  ' + x));
console.log(`RESULT: worst player ${worstRate.toFixed(2)} visible pops of the own car per minute (target under 1)`);
