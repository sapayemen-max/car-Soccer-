// Phase 2 check: drive the shared sim headless in the real Meridian Dome collision and compare
// every measured value with the scaled constants. Run: node tools/test-sim.mjs
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, K, UU, NO_INPUT, vec } from '../sim.js';
import { CARS } from '../carFactory.js';

await RAPIER.init();
const t0 = Date.now();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url));
const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
console.log(`arena collision: ${arena.indices.length / 3} triangles, ${Object.keys(arena.markers).length} markers, ${arena.pads.length} pads (${Date.now() - t0} ms)`);

const yawQ = deg => { const a = deg * Math.PI / 360; return { x: 0, y: Math.sin(a), z: 0, w: Math.cos(a) }; };
const quatAxis = (ax, ay, az, deg) => { const a = deg * Math.PI / 360, s = Math.sin(a); return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(a) }; };
const qmul = (a, b) => ({ w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z, x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w });
function makeSim(opts = {}) {
  const list = opts.cars || [{ def: CARS[opts.car ?? Number(process.env.CAR || 0)], team: 'blue', pos: opts.pos || vec.V(0, 0, -125), quat: opts.quat || yawQ(0) }];
  const sim = new Sim(RAPIER, arena, list.map(c => carSpec(c.def, c.team, { pos: c.pos, quat: c.quat })), { ball: opts.ball ?? false });
  return sim;
}
const inp = o => Object.assign({}, NO_INPUT, o);
const run = (sim, ticks, input = NO_INPUT, each) => { for (let i = 0; i < ticks; i++) { sim.step([typeof input === 'function' ? input(i) : input]); each && each(i); } };
const car = sim => sim.cars[0];
const fwdOf = c => vec.rot(c.body.rotation(), vec.V(0, 0, 1));
const upOf = c => vec.rot(c.body.rotation(), vec.V(0, 1, 0));
const speedF = c => vec.dot(c.body.linvel(), fwdOf(c));
const setFwdSpeed = (c, s) => c.body.setLinvel(vec.mul(fwdOf(c), s), true);

const rows = [];
const check = (name, measured, expected, tol = 0.02, unit = '') => { const err = expected === 0 ? Math.abs(measured) : Math.abs(measured - expected) / Math.abs(expected); rows.push({ name, measured, expected, err, pass: err <= tol, unit, tol }); };
const flag = (name, pass, detail) => rows.push({ name, flag: true, pass, detail });

const tableAt = (tab, x) => { if (x <= tab[0][0]) return tab[0][1]; for (let i = 1; i < tab.length; i++) if (x <= tab[i][0]) { const [a, b] = tab[i - 1], [c, d] = tab[i]; return b + (d - b) * (x - a) / (c - a); } return tab[tab.length - 1][1]; };
// 1. rest on the floor
{ const s = makeSim(); run(s, 240); const c = car(s), p0 = c.body.translation(); run(s, 120); const p = c.body.translation(), drift = vec.len(vec.sub(p, p0));
  flag('Parks on four wheels at ride height', c.contacts === 4 && drift < 0.001 && Math.abs(p.y) < 0.01, `${c.contacts} wheels down, body ${(p.y * 100).toFixed(1)} cm from design height, drift ${(drift * 1000).toFixed(2)} mm over 1 s`); }
// 2. throttle acceleration from rest and throttle-only top speed
{ const s = makeSim(); run(s, 240); const c = car(s); const v0 = speedF(c); run(s, 2, inp({ throttle: 1 })); const v1 = speedF(c);
  check('Throttle accel from rest', (v1 - v0) / (2 * K.dt), tableAt(K.throttleCurve, (v0 + v1) / 2), 0.02, 'm/s²');
  check('Throttle curve at rest = 1600 uu/s²', tableAt(K.throttleCurve, 0), 1600 * UU, 0.0001, 'm/s²');
  run(s, 120 * 7, inp({ throttle: 1 })); check('Throttle-only top speed', speedF(c), 1410 * UU, 0.02, 'm/s'); }
// 3. boost acceleration above the throttle cap, then the speed cap and supersonic
{ const s = makeSim(); s.pads.forEach(p => { p.active = false; p.ticks = 1e9; }); /* no refills while measuring boost use */ run(s, 240); const c = car(s); setFwdSpeed(c, 44); run(s, 12, inp({ throttle: 1 })); const v0 = speedF(c); run(s, 24, inp({ throttle: 1, boost: true }));
  check('Boost accel (ground)', (speedF(c) - v0) / (24 * K.dt), 991.667 * UU, 0.02, 'm/s²');
  run(s, 180, inp({ throttle: 1, boost: true })); check('Max car speed', vec.len(c.body.linvel()), 2300 * UU, 0.02, 'm/s');
  flag('Supersonic at top speed', c.supersonic, `supersonic=${c.supersonic} at ${vec.len(c.body.linvel()).toFixed(1)} m/s (on from ${(2200 * UU).toFixed(1)})`);
  const used = 100 - c.boost; check('Boost used per second', used / ((24 + 180) * K.dt), 33.3, 0.02, '/s'); }
// 4. braking and coasting
{ const s = makeSim(); run(s, 240); const c = car(s); setFwdSpeed(c, 40); run(s, 2, inp({ throttle: 1 })); const v0 = speedF(c); run(s, 12, inp({ throttle: -1 })); check('Braking decel', (v0 - speedF(c)) / (12 * K.dt), 3500 * UU, 0.02, 'm/s²'); }
{ const s = makeSim(); run(s, 240); const c = car(s); setFwdSpeed(c, 40); run(s, 2, inp({ throttle: 1 })); const v0 = speedF(c); run(s, 60); check('Coasting decel', (v0 - speedF(c)) / (60 * K.dt), 525 * UU, 0.02, 'm/s²'); }
// 5. gravity in free fall
{ const s = makeSim({ pos: vec.V(0, 30, 0) }); run(s, 2); const c = car(s), v0 = c.body.linvel().y; run(s, 36); check('Gravity (free fall)', -(c.body.linvel().y - v0) / (36 * K.dt), 650 * UU, 0.02, 'm/s²'); }
// 6. jump: impulse, full-hold apex height, double jump
{ const s = makeSim(); run(s, 240); const c = car(s), vy0 = c.body.linvel().y; run(s, 1, inp({ jump: true }));
  check('Jump impulse (first tick)', c.body.linvel().y - vy0, 291.667 * UU + (1458.333 - 650) * UU * K.dt, 0.02, 'm/s'); }
{ const s = makeSim(); run(s, 240); const c = car(s), y0 = c.body.translation().y; let top = y0;
  run(s, 240, i => inp({ jump: i < 30 }), () => { top = Math.max(top, c.body.translation().y); });
  const v0 = 291.667 * UU, a = 1458.333 * UU, g = 650 * UU, T = 0.2, v1 = v0 + (a - g) * T, expect = v0 * T + 0.5 * (a - g) * T * T + v1 * v1 / (2 * g);
  check('Full jump height (held 0.2 s)', top - y0, expect, 0.02, 'm'); }
{ const s = makeSim(); run(s, 240); const c = car(s); run(s, 48, i => inp({ jump: i < 24 })); const vy0 = c.body.linvel().y; run(s, 1, inp({ jump: true }));
  check('Double jump impulse', c.body.linvel().y - vy0 + K.gravity * K.dt, 291.667 * UU, 0.02, 'm/s'); }
// 7. dodge from standstill: horizontal impulse; and timing window
{ const s = makeSim(); run(s, 240); const c = car(s); run(s, 30, i => inp({ jump: i < 3 })); const v0 = vec.dot(c.body.linvel(), fwdOf(c)); run(s, 1, inp({ jump: true, pitch: 1 }));
  const f = fwdOf(c), f2 = vec.norm(vec.V(f.x, 0, f.z)); check('Forward dodge impulse', vec.dot(c.body.linvel(), f2) - v0, 500 * UU, 0.03, 'm/s'); }
{ const s = makeSim(); run(s, 240); const c = car(s); run(s, 168, i => inp({ jump: i < 30 })); const air = c.body.translation().y, vy0 = c.body.linvel().y; run(s, 1, inp({ jump: true }));
  flag('No second jump after 1.25 s', air > 1 && c.body.linvel().y - vy0 < 0, `pressed 1.40 s after the first jump, still ${air.toFixed(1)} m up: vertical change ${(c.body.linvel().y - vy0).toFixed(2)} m/s`); }
{ const s = makeSim(); run(s, 240); const c = car(s); run(s, 140, i => inp({ jump: i < 30 })); const vy0 = c.body.linvel().y; run(s, 1, inp({ jump: true }));
  flag('Second jump inside 1.25 s', c.body.linvel().y - vy0 > 8, `pressed 1.17 s after the first jump: vertical change ${(c.body.linvel().y - vy0).toFixed(2)} m/s`); }
// 8. air control
{ const s = makeSim({ pos: vec.V(0, 40, 0) }); run(s, 1); const c = car(s), w0 = vec.unrot(c.body.rotation(), c.body.angvel()).x; run(s, 1, inp({ pitch: 1 }));
  check('Air pitch accel', (vec.unrot(c.body.rotation(), c.body.angvel()).x - w0) / K.dt, 130 * 2 * Math.PI / 65536 * 1000, 0.02, 'rad/s²'); }
{ const s = makeSim({ pos: vec.V(0, 40, 0) }); run(s, 1); const c = car(s); run(s, 1, inp({ yaw: 1 })); check('Air yaw accel', Math.abs(vec.unrot(c.body.rotation(), c.body.angvel()).y) / K.dt, 95 * 2 * Math.PI / 65536 * 1000, 0.02, 'rad/s²'); }
{ const s = makeSim({ pos: vec.V(0, 40, 0) }); run(s, 1); const c = car(s); run(s, 1, inp({ roll: 1 })); check('Air roll accel', vec.unrot(c.body.rotation(), c.body.angvel()).z / K.dt, 400 * 2 * Math.PI / 65536 * 1000, 0.02, 'rad/s²'); }
{ const s = makeSim({ pos: vec.V(0, 60, 0) }); const c = car(s); run(s, 120, inp({ roll: 1, pitch: 1 })); check('Max angular speed', vec.len(c.body.angvel()), 5.5, 0.02, 'rad/s'); }
// 9. steering: path curvature against speed
for (const sp of [10, 30, 60]) {
  const s = makeSim(); run(s, 240); const c = car(s); setFwdSpeed(c, sp); run(s, 2, inp({ throttle: 1 }));
  const cruise = () => { const v = c.body.linvel(), l = vec.len(v); if (l > 0.1) c.body.setLinvel(vec.mul(v, sp / l), true); };
  let k = 0, n = 0; run(s, 90, inp({ steer: 1 }), i => { cruise(); if (i >= 60) { const w = vec.dot(c.body.angvel(), upOf(c)), v = vec.len(c.body.linvel()); k += Math.abs(w / v); n++; } });
  const vNow = vec.len(c.body.linvel()), expect = [[0, 0.0069 / UU], [500 * UU, 0.00398 / UU], [1000 * UU, 0.00235 / UU], [1500 * UU, 0.001375 / UU], [1750 * UU, 0.0011 / UU], [2300 * UU, 0.00088 / UU]];
  const tab = (x) => { for (let i = 1; i < expect.length; i++) if (x <= expect[i][0]) { const [a, b] = expect[i - 1], [c2, d] = expect[i]; return b + (d - b) * (x - a) / (c2 - a); } return expect[expect.length - 1][1]; };
  check(`Turn curvature at ${vNow.toFixed(0)} m/s`, k / n, tab(Math.abs(vNow)), 0.02, '1/m');
}
// 10. wall, ceiling and flight
{ const s = makeSim({ pos: vec.V(40, 0, 0), quat: yawQ(90) }); run(s, 120); const c = car(s); let topY = 0, onWall = 0;
  run(s, 120 * 4, inp({ throttle: 1 }), () => { const p = c.body.translation(), u = upOf(c); topY = Math.max(topY, p.y); if (c.grounded && u.x < -0.9) onWall++; });
  flag('Drives up the side wall', onWall > 30 && topY > 15, `${(onWall / 120).toFixed(2)} s on the wall with wheels down, highest point ${topY.toFixed(1)} m`); }
{ const s = makeSim({ pos: vec.V(20, 0, 0), quat: yawQ(90) }); run(s, 120); const c = car(s); let ceil = 0, top = 0;
  run(s, 120 * 6, inp({ throttle: 1, boost: true }), () => { const p = c.body.translation(), u = upOf(c); top = Math.max(top, p.y); if (c.grounded && u.y < -0.7 && p.y > 60) ceil++; });
  flag('Wall to ceiling at full boost', ceil > 10, `${(ceil / 120).toFixed(2)} s driving upside down on the roof, highest point ${top.toFixed(1)} m`); }
{ const s = makeSim(); run(s, 240); const c = car(s); let top = 0;
  run(s, 120 * 3, i => inp({ jump: i < 24, pitch: i > 24 && i < 60 ? -1 : 0, boost: i > 30 }), () => { top = Math.max(top, c.body.translation().y); });
  flag('Aerial: jump, nose up, boost', top > 30, `climbed to ${top.toFixed(1)} m (goal crossbar 17.5 m, roof 68 m)`); }
// 11. demolition and respawn
{ const s = makeSim({ cars: [{ def: CARS[Number(process.env.CAR || 0)], team: 'blue', pos: vec.V(0, 0, -120), quat: yawQ(0) }, { def: CARS[2], team: 'orange', pos: vec.V(0, 0, 40), quat: yawQ(180) }] });
  run(s, 240); const a = s.cars[0]; let t = null;
  for (let i = 0; i < 120 * 6 && !s.cars[1].demolished; i++) s.step([inp({ throttle: 1, boost: true }), NO_INPUT]);
  const demo = s.events.find(e => e.type === 'demolition');
  for (let i = 0; i < 120 * 3.2; i++) s.step([NO_INPUT, NO_INPUT]);
  const resp = s.events.find(e => e.type === 'respawn');
  flag('Supersonic demolition', !!demo, demo ? `victim demolished at ${demo.time.toFixed(2)} s` : 'no demolition');
  check('Demolition respawn time', resp && demo ? resp.time - demo.time : 0, 3, 0.02, 's'); }
// 12. the ball: drop and bounce
{ const s = makeSim({ ball: true, pos: vec.V(60, 0, -120) }); s.ball.setTranslation(vec.V(0, 30, 0), true); let vIn = 0, vOut = 0, prev = 0;
  for (let i = 0; i < 400; i++) { s.step([NO_INPUT]); const vy = s.ball.linvel().y; if (prev < -1 && vy > 0 && !vOut) { vIn = -prev; vOut = vy; } prev = vy; }
  check('Ball bounce restitution', vOut / vIn, 0.6, 0.05, ''); }

// report
const pad = (s, n) => String(s).padEnd(n);
let pass = 0;
console.log('\n' + pad('Check', 34) + pad('Measured', 16) + pad('Expected', 16) + 'Result');
for (const r of rows) {
  if (r.flag) console.log(pad(r.name, 34) + pad(r.detail, 52).slice(0, 80) + '  ' + (r.pass ? 'PASS' : 'FAIL'));
  else console.log(pad(r.name, 34) + pad(r.measured.toFixed(3) + ' ' + r.unit, 16) + pad(r.expected.toFixed(3) + ' ' + r.unit, 16) + (r.pass ? 'PASS' : 'FAIL') + `  (${(r.err * 100).toFixed(2)}%, limit ${(r.tol * 100).toFixed(0)}%)`);
  if (r.pass) pass++;
}
console.log(`\n${pass} of ${rows.length} checks pass. Total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
import { writeFileSync } from 'node:fs';
writeFileSync(new URL('../test-results.json', import.meta.url), JSON.stringify(rows, null, 1));
