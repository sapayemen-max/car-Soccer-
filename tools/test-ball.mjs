// Phase 3 check: the ball against an independent copy of the reference ball model, the extra car-ball impulse,
// all 34 boost pads (pickup and respawn time) and goals at both ends. Run: node tools/test-ball.mjs
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync, writeFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, K, UU, NO_INPUT, vec } from '../sim.js';
import { CARS } from '../carFactory.js';

await RAPIER.init();
const t0 = Date.now();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url));
const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const { V, add, sub, mul, dot, cross, len } = vec;
const yawQ = deg => { const a = deg * Math.PI / 360; return { x: 0, y: Math.sin(a), z: 0, w: Math.cos(a) }; };
const makeSim = (cars = []) => new Sim(RAPIER, arena, cars.map(c => carSpec(CARS[c.car ?? 0], c.team || 'blue', { pos: c.pos, quat: c.quat || yawQ(0) })), {});
const inp = o => Object.assign({}, NO_INPUT, o);
const rows = [];
const check = (name, measured, expected, tol, unit = '', abs = false) => { const err = abs ? Math.abs(measured - expected) : Math.abs(measured - expected) / Math.abs(expected); rows.push({ name, measured, expected, err, pass: err <= tol, unit, tol, abs }); };
const flag = (name, pass, detail) => rows.push({ name, flag: true, pass, detail });
const table = (t, x) => { if (x <= t[0][0]) return t[0][1]; for (let i = 1; i < t.length; i++) if (x <= t[i][0]) { const [a, b] = t[i - 1], [c, d] = t[i]; return b + (d - b) * (x - a) / (c - a); } return t[t.length - 1][1]; };

// ---- 1. the reference ball model, written out again from the published equations, on analytic planes ----
// bounce: v_perp = (v·n)n, v_para = v - v_perp, s = v_para + R(n × w), ratio = |v_perp| / |s|,
//         dv_perp = -(1 + C_R) v_perp, dv_para = -min(1, Y·ratio)·mu·s, w += A·R (dv_para × n), v += dv_perp + dv_para
// with C_R 0.6, Y 2.0, mu 0.285 and A = 0.0003 = 2.5 / R² for the reference 91.25 uu ball, so A·R = 2.5 / R here
const REF = { R: K.ball.radius, CR: 0.6, Y: 2.0, mu: 0.285, AR: 2.5 / K.ball.radius, drag: 0.0305, g: 650 * UU, vmax: 6000 * UU, wmax: 6 };
function refRun(x0, v0, w0, planes, seconds) {
  let x = { ...x0 }, v = { ...v0 }, w = { ...w0 }; const dt = 1 / 120, out = [], bounces = [];
  for (let i = 1; i <= Math.round(seconds * 120); i++) {
    v = mul(add(v, V(0, -REF.g * dt, 0)), 1 / (1 + dt * REF.drag)); // gravity, then drag, then move
    x = add(x, mul(v, dt));
    for (const pl of planes) {
      const dist = dot(sub(x, pl.p), pl.n); if (dist >= REF.R) continue;
      x = add(x, mul(pl.n, REF.R - dist));
      const n = pl.n, vn = dot(v, n), vPerp = mul(n, Math.min(vn, 0)), vPara = sub(v, mul(n, vn));
      const s = add(vPara, mul(cross(n, w), REF.R)), sl = len(s);
      const dPerp = mul(vPerp, -(1 + REF.CR)), dPara = sl > 1e-6 ? mul(s, -Math.min(1, REF.Y * len(vPerp) / sl) * REF.mu) : V();
      w = add(w, mul(cross(dPara, n), REF.AR)); v = add(v, add(dPerp, dPara));
      if (vn < -1) bounces.push({ tick: i, plane: pl.name, x: { ...x }, v: { ...v }, w: { ...w } });
    }
    if (len(v) > REF.vmax) v = mul(v, REF.vmax / len(v)); if (len(w) > REF.wmax) w = mul(w, REF.wmax / len(w));
    out.push({ x, v, w });
  }
  return { out, bounces };
}
function simRun(x0, v0, w0, seconds) {
  const s = makeSim([{ pos: V(-60, 0, -130) }]); // one parked car, far from the shot
  const b = s.ball; b.setTranslation(x0, true); b.setLinvel(v0, true); b.setAngvel(w0, true);
  const out = [];
  for (let i = 1; i <= Math.round(seconds * 120); i++) { s.step([NO_INPUT]); out.push({ x: b.translation(), v: b.linvel(), w: b.angvel() }); }
  return out;
}
const FLOOR = { name: 'floor', p: V(0, 0, 0), n: V(0, 1, 0) }, WALL = { name: 'side wall', p: V(110, 0, 0), n: V(-1, 0, 0) };
function compareShot(label, x0, v0, w0, seconds) {
  const ref = refRun(x0, v0, w0, [FLOOR, WALL], seconds), sim = simRun(x0, v0, w0, seconds);
  let maxPos = 0, path = 0;
  for (let i = 0; i < sim.length; i++) { maxPos = Math.max(maxPos, len(sub(sim[i].x, ref.out[i].x))); if (i) path += len(sub(ref.out[i].x, ref.out[i - 1].x)); }
  check(`${label}: path vs reference`, maxPos, 0, 0.10, 'm max gap', true);
  ref.bounces.forEach((bn, k) => {
    // each bounce must sit on the flat part of the surface the reference assumes
    const okPlace = bn.plane === 'floor' ? Math.abs(bn.x.x) < 94 && Math.abs(bn.x.z) < 125 : bn.x.y > 15 && bn.x.y < 52 && Math.abs(bn.x.z) < 100;
    const after = sim[Math.min(sim.length - 1, bn.tick + 1)], refAfter = ref.out[Math.min(ref.out.length - 1, bn.tick + 1)];
    const dv = len(sub(after.v, refAfter.v)) / len(refAfter.v), dw = len(sub(after.w, refAfter.w)) / Math.max(1, len(refAfter.w));
    rows.push({ name: `${label}: bounce ${k + 1} (${bn.plane})`, flag: true, pass: okPlace && dv < 0.02 && dw < 0.02, detail: `at t=${(bn.tick / 120).toFixed(2)} s, y=${bn.x.y.toFixed(1)} m: velocity off by ${(dv * 100).toFixed(2)}%, spin off by ${(dw * 100).toFixed(2)}% (spin now ${len(refAfter.w).toFixed(2)} rad/s)` });
  });
  return { ref, sim, path };
}
compareShot('Shot A, wall and floor', V(60, 20, 0), V(30, 18, 6), V(0, 4, -5), 6);
compareShot('Shot B, topspin drop', V(-20, 18, 30), V(4, -6, 15), V(5, 0, 2), 4);
compareShot('Shot C, backspin lob', V(0, 3.3, -60), V(0, 26, 22), V(-5.5, 0, 0), 5);
// published behaviour: a ball dropped from rest leaves the floor at 0.6 of its landing speed (C_R), and its rebound
// apex matches the reference run, drag included (drag alone takes the height ratio from 0.36 to about 0.34)
{ const x0 = V(30, 40, 30), sim = simRun(x0, V(), V(), 6), ref = refRun(x0, V(), V(), [FLOOR], 6);
  let k = sim.findIndex((s, i) => i && s.v.y > 0 && sim[i - 1].v.y < 0);
  const vIn = -(sim[k - 1].v.y - 650 * UU / 120), vOut = sim[k].v.y;
  check('Drop: rebound speed / landing speed', vOut / vIn, 0.6, 0.005);
  const apex = arr => { let up = false; for (let i = 1; i < arr.length; i++) { if (arr[i].v.y > 0) up = true; if (up && arr[i].v.y < 0 && arr[i - 1].v.y >= 0) return arr[i].x.y - K.ball.radius; } return 0; };
  check('Drop: rebound height vs reference', apex(sim), apex(ref.out), 0.01, 'm');
  rows.push({ name: 'Drop: rebound height / fall height', flag: true, pass: true, detail: `${(apex(sim) / (40 - K.ball.radius)).toFixed(3)} (0.36 without drag)` }); }

// ---- 2. the extra car-ball impulse ----
{ const s = makeSim([{ pos: V(0, 0, -45) }]); const c = s.cars[0];
  for (let i = 0; i < 120; i++) s.step([NO_INPUT]);
  c.body.setLinvel(V(0, 0, 1410 * UU), true);
  let hit = null, hitTicks = [];
  for (let i = 0; i < 240; i++) { s.step([inp({ throttle: 1 })]); for (const e of s.events) if (e.type === 'hit') { hitTicks.push(s.tick); if (!hit) hit = { ...e, ballVelAfter: s.ball.linvel(), car: c.body.linvel() }; } s.events.length = 0; }
  const want = hit.relSpeed * table(K.hit.curve, hit.relSpeed);
  check('Hit impulse size = rel. speed × curve', len(hit.added), want, 0.005, 'm/s');
  check('Hit impulse factor at this speed', len(hit.added) / hit.relSpeed, 0.65 - 0.10 * (hit.relSpeed / UU - 500) / 1800, 0.005);
  flag('Hit impulse points through the ball', hit.added.z / len(hit.added) > 0.95, `direction (${(hit.added.x / len(hit.added)).toFixed(2)}, ${(hit.added.y / len(hit.added)).toFixed(2)}, ${(hit.added.z / len(hit.added)).toFixed(2)}); relative speed ${hit.relSpeed.toFixed(1)} m/s`);
  const ballSpeed = len(s.ball.linvel());
  flag('Head-on hit at throttle top speed', hit.ballVelAfter.z > hit.car.z + 15, `ball leaves at ${len(hit.ballVelAfter).toFixed(1)} m/s (${(len(hit.ballVelAfter) / UU).toFixed(0)} uu/s) from a ${(hit.relSpeed).toFixed(1)} m/s car; ${ballSpeed.toFixed(1)} m/s two seconds on`);
  const gaps = hitTicks.slice(1).map((t, i) => t - hitTicks[i]);
  flag('Never on two ticks in a row', gaps.every(g => g >= 2), `${hitTicks.length} extra impulse(s), gaps ${gaps.join(', ') || 'none'} ticks`); }

// ---- 3. boost pads: every pad picked up, refilled by its amount, back on time ----
{ const s = makeSim([{ pos: V(0, 0, 0) }]); const c = s.cars[0]; const pads = s.pads;
  flag('Pads read from the map', pads.length === 34 && pads.filter(p => p.big).length === 6, `${pads.length} pads, ${pads.filter(p => p.big).length} big, ${pads.filter(p => !p.big).length} small`);
  const put = (x, y, z) => { c.body.setTranslation(V(x, y, z), true); c.body.setRotation(yawQ(0), true); c.body.setLinvel(V(), true); c.body.setAngvel(V(), true); };
  const free = V(0, 0, -128); // no pad within reach of this spot
  const taken = [], gain = [];
  for (const p of pads) { c.boost = p.big ? 20 : 50; put(p.pos.x, p.pos.y + 0.02, p.pos.z); const b0 = c.boost; s.step([NO_INPUT]); taken.push(p.active ? -1 : s.tick); gain.push(c.boost - b0); }
  put(free.x, 0.02, free.z);
  const back = pads.map(() => -1);
  for (let i = 0; i < 120 * 11 && back.includes(-1); i++) { s.step([NO_INPUT]); pads.forEach((p, k) => { if (p.active && back[k] < 0) back[k] = s.tick; }); }
  const timing = pads.map((p, k) => (back[k] - taken[k]) / 120 - p.respawn);
  flag('Every pad is taken when driven over', taken.every(t => t > 0), `${taken.filter(t => t > 0).length} of 34 taken`);
  flag('Big pads fill to 100, small pads add 12', pads.every((p, k) => Math.abs(gain[k] - (p.big ? 80 : 12)) < 1e-9), `big pads gave ${[...new Set(pads.filter(p => p.big).map((p, k) => gain[pads.indexOf(p)]))].join('/')} from 20, small pads gave ${[...new Set(pads.filter(p => !p.big).map(p => gain[pads.indexOf(p)]))].join('/')}`);
  flag('Every pad respawns on time', timing.every(d => Math.abs(d) < 1e-6), `big pads back after ${[...new Set(pads.map((p, k) => p.big ? ((back[k] - taken[k]) / 120).toFixed(3) : null).filter(Boolean))].join('/')} s, small after ${[...new Set(pads.map((p, k) => !p.big ? ((back[k] - taken[k]) / 120).toFixed(3) : null).filter(Boolean))].join('/')} s`);
  const big = pads.find(p => p.big), small = pads.find(p => !p.big);
  s.resetAll(); c.boost = 100; put(big.pos.x, 0.02, big.pos.z); s.step([NO_INPUT]); const fullKept = big.active;
  s.resetAll(); c.boost = 10; put(small.pos.x + small.r + 0.4, 0.02, small.pos.z); s.step([NO_INPUT]); const outsideKept = small.active;
  s.resetAll(); c.boost = 10; put(small.pos.x, small.h + 0.5, small.pos.z); s.step([NO_INPUT]); const aboveKept = small.active;
  flag('No pickup when full, outside the radius, or above the height', fullKept && outsideKept && aboveKept, `full tank: ${fullKept ? 'left' : 'TAKEN'}; 0.4 m outside: ${outsideKept ? 'left' : 'TAKEN'}; ${(small.h + 0.5).toFixed(1)} m up: ${aboveKept ? 'left' : 'TAKEN'}`); }

// ---- 4. goals at both ends ----
for (const [net, sign] of [['blue', -1], ['orange', 1]]) {
  const s = makeSim([{ pos: V(-60, 0, -130 * sign) }]); const b = s.ball;
  // on the line, not yet fully over: no goal
  b.setTranslation(V(0, 3.2, sign * 147.6), true); b.setLinvel(V(), true); for (let i = 0; i < 3; i++) s.step([NO_INPUT]);
  const early = s.events.find(e => e.type === 'goal'); s.events.length = 0;
  s.resetBall(); b.setTranslation(V(8, 3.2, sign * 130), true); b.setLinvel(V(0, 0, sign * 25), true);
  let goal = null; for (let i = 0; i < 240 && !goal; i++) { s.step([NO_INPUT]); goal = s.events.find(e => e.type === 'goal'); }
  flag(`Goal in the ${net} net`, !early && goal && goal.net === net && goal.scorer === (net === 'blue' ? 'orange' : 'blue'), `${early ? 'counted on the line (wrong); ' : 'on the line: no goal; '}${goal ? `rolled in: ${goal.scorer} scores at z=${goal.pos.z.toFixed(1)} m, ${goal.speed.toFixed(1)} m/s` : 'rolled in: NO GOAL'}`);
  // a shot into the bar above the net bounces out and does not count
  const s2 = makeSim([{ pos: V(-60, 0, -130 * sign) }]); const b2 = s2.ball; b2.setTranslation(V(0, 23, sign * 120), true); b2.setLinvel(V(0, 0, sign * 40), true);
  let g2 = null, minZ = 0; for (let i = 0; i < 180; i++) { s2.step([NO_INPUT]); g2 = g2 || s2.events.find(e => e.type === 'goal'); s2.events.length = 0; minZ = Math.max(minZ, sign * b2.translation().z); }
  flag(`Shot over the ${net} bar does not count`, !g2 && sign * b2.linvel().z < 0, `deepest z ${minZ.toFixed(1)} m, then back out at ${(-sign * b2.linvel().z).toFixed(1)} m/s; ${g2 ? 'GOAL (wrong)' : 'no goal'}`);
}

// report
const pad = (s, n) => String(s).padEnd(n);
let pass = 0;
console.log(`\narena collision ${arena.indices.length / 3} triangles\n` + pad('Check', 44) + pad('Measured', 18) + pad('Expected', 16) + 'Result');
for (const r of rows) {
  if (r.flag) console.log(pad(r.name, 44) + (r.pass ? 'PASS  ' : 'FAIL  ') + r.detail);
  else console.log(pad(r.name, 44) + pad(r.measured.toFixed(3) + ' ' + r.unit, 18) + pad(r.expected.toFixed(3), 16) + (r.pass ? 'PASS' : 'FAIL') + (r.abs ? `  (limit ${r.tol} ${r.unit.split(' ')[0]})` : `  (${(r.err * 100).toFixed(2)}%, limit ${(r.tol * 100).toFixed(1)}%)`));
  if (r.pass) pass++;
}
console.log(`\n${pass} of ${rows.length} checks pass. Total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
writeFileSync(new URL('../test-ball-results.json', import.meta.url), JSON.stringify(rows, null, 1));
