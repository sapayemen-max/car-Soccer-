import * as R from '@dimforge/rapier3d-compat'; import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, NO_INPUT, K } from '../sim.js'; import { CARS } from '../carFactory.js';
import { Match } from '../match.js'; import { Bot } from '../bots.js'; import { packSnapshot, unpackSnapshot, quantizeInput } from '../net.js';
await R.init(); const g = readFileSync('meridian-dome.glb'); const A = parseArenaGLB(g.buffer.slice(g.byteOffset, g.byteOffset + g.byteLength));
const mk = () => { const s = new Sim(R, A, [0, 1, 2, 3].map(i => carSpec(CARS[i], i < 2 ? 'blue' : 'orange', { pos: { x: 0, y: 0, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 } })), {}); return s; };
const srv = mk(), m = new Match(srv, { mode: 'doubles', seed: 3 }); m.start(); const bots = [0, 1, 2, 3].map(i => new Bot(i));
const hist = []; const exact = mk(), quant = mk(); const VARIANT = process.env.V || 'all';
const worst = { exact: 0, quant: 0 }, fields = {};
for (let t = 0; t < 120 * 40; t++) {
  const inp = bots.map(b => quantizeInput(b.input(srv))); hist.push(inp); m.step(inp); m.events.length = 0;
  if (t > 600 && t % 30 === 0 && m.phase === 'live') {
    const save = srv.save(), snap = unpackSnapshot(packSnapshot(srv, m, 0, 0, inp), 4, srv.pads.length);
    const q = JSON.parse(JSON.stringify(save)), Q = snap.state;
    if (VARIANT === 'all' || VARIANT === 'server') Object.assign(q, Q);
    q.cars.forEach((c, i) => { const z = Q.cars[i];
      if (VARIANT.includes('pos')) { c.t = z.t; } if (VARIANT.includes('rot')) c.q = z.q; if (VARIANT.includes('vel')) c.v = z.v; if (VARIANT.includes('ang')) c.w = z.w;
      if (VARIANT.includes('fields')) { c.f = z.f; c.fd = z.fd; } if (VARIANT.includes('spring')) { c.sl = z.sl; c.wc = z.wc; } });
    if (VARIANT.includes('ball')) q.ball = Q.ball; if (VARIANT.includes('pads')) q.pads = Q.pads;
    if (VARIANT === 'server') { srv.load(snap.state); quant.load(snap.state); exact.load(snap.state); } else { exact.load(save); quant.load(q); }
    // which car fields changed by quantizing
    save.cars.forEach((c, i) => c.f.forEach((v, k) => { const q = snap.state.cars[i].f[k]; if (typeof v === 'number' ? Math.abs(v - q) > 1e-3 : v !== q) fields[k] = (fields[k] || 0) + 1; }));
    const future = []; const s2 = mk(); // the server's real future
    for (let k = 1; k <= 12; k++) { const i2 = bots.map(b => b); }
    m._peek = { t, exactSim: exact, quantSim: quant };
    m._from = hist.length;
  }
  if (m._peek && hist.length === m._from + 12) {
    const fut = hist.slice(m._from);
    for (const f of fut) { exact.step(f); quant.step(f); }
    const d = (a) => Math.max(...a.cars.map((c, i) => { const p = c.body.translation(), q = srv.cars[i].body.translation(); return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z); }));
    worst.exact = Math.max(worst.exact, d(exact)); worst.quant = Math.max(worst.quant, d(quant)); m._peek = null;
  }
}
console.log('worst car error after 12 resimulated ticks, exact restore vs quantized:', JSON.stringify(worst));
const names = ['boost', 'demolished', 'respawn', 'jumping', 'jumpTimer', 'jumpTicks', 'hasJumped', 'sinceJump', 'usedSecond', 'flipping', 'flipTimer', 'autoFlip', 'prevJump', 'contacts', 'grounded', 'supersonic', 'boosting', 'steerVis', 'lastHitTick', 'unlimited'];
console.log('fields changed by the wire format:', Object.entries(fields).map(([k, n]) => names[k] + ' ' + n).join(', '));
