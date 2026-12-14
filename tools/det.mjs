import * as R from '@dimforge/rapier3d-compat'; import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, NO_INPUT } from '/home/claude/arena/sim.js'; import { CARS } from '/home/claude/arena/carFactory.js';
await R.init(); const g = readFileSync('/home/claude/arena/meridian-dome.glb'); const A = parseArenaGLB(g.buffer.slice(g.byteOffset, g.byteOffset + g.byteLength));
const mk = () => new Sim(R, A, [0,1,2,3].map(i => carSpec(CARS[i], i < 2 ? 'blue' : 'orange', { pos: A.markers[['Spawn_Blue_wing_left','Spawn_Blue_mid_right','Spawn_Orange_wing_left','Spawn_Orange_mid_right'][i]].pos, quat: A.markers[['Spawn_Blue_wing_left','Spawn_Blue_mid_right','Spawn_Orange_wing_left','Spawn_Orange_mid_right'][i]].quat })), {});
const inp = t => [0,1,2,3].map(i => ({ ...NO_INPUT, throttle: 1, boost: (t + i * 37) % 200 < 90, steer: Math.sin(t / 50 + i), jump: (t + i * 11) % 160 < 8, pitch: Math.cos(t / 30) }));
const a = mk(), b = mk(); for (let t = 0; t < 600; t++) a.step(inp(t)); const snap = a.save();
const tail = s => { for (let t = 600; t < 1200; t++) s.step(inp(t)); return JSON.stringify([s.cars.map(c => c.body.translation()), s.ball.translation()]); };
const ra = tail(a); b.load(snap); const rb = tail(b);
const c = mk(); c.load(JSON.parse(JSON.stringify(snap))); const rc = tail(c);
console.log('restore into a fresh sim gives identical future:', ra === rb, ra === rc); console.log(ra.slice(0, 160));
// drift of a restored copy over short windows, like a client re-simulating 10-30 ticks after a server update
const d = (s1, s2) => Math.max(...s1.cars.map((c, i) => { const p = c.body.translation(), q = s2.cars[i].body.translation(); return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z); }), (() => { const p = s1.ball.translation(), q = s2.ball.translation(); return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z); })());
const m = mk(), r = mk(); let worst = { 10: 0, 30: 0, 120: 0 };
for (let t = 0; t < 7200; t++) {
  if (t % 60 === 0) { r.load(m.save()); r._t = t; }
  m.step(inp(t)); r.step(inp(t));
  const k = t - r._t + 1; if (k in worst) worst[k] = Math.max(worst[k], d(m, r));
}
console.log('worst drift of a restored copy after 10 / 30 / 120 ticks (m):', JSON.stringify(worst));
