import * as R from '@dimforge/rapier3d-compat'; import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, NO_INPUT, vec } from '../sim.js'; import { CARS } from '../carFactory.js';
await R.init(); const g = readFileSync('meridian-dome.glb'); const A = parseArenaGLB(g.buffer.slice(g.byteOffset, g.byteOffset + g.byteLength));
const mk = (pos, quat) => new Sim(R, A, [carSpec(CARS[2], 'blue', { pos, quat })], { ball: false });
const roof = { x: 1, y: 0, z: 0, w: 0 };
{ const s = mk({ x: 0, y: 10, z: 0 }, roof), c = s.cars[0]; let low = 99; for (let i = 0; i < 360; i++) { s.step([NO_INPUT]); low = Math.min(low, c.body.translation().y); } const p = c.body.translation(), v = c.body.linvel();
  console.log(`dropped on its roof from 10 m: lowest origin y ${low.toFixed(2)} m (roof sits at -${c.dims.H.toFixed(2)}), settles at y ${p.y.toFixed(2)}, speed ${Math.hypot(v.x, v.y, v.z).toFixed(2)} m/s, body touching ${c.bodyContact}`); }
{ const s = mk({ x: 95, y: 30, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }), c = s.cars[0]; c.body.setLinvel({ x: 40, y: 0, z: 0 }, true); let maxX = 0; for (let i = 0; i < 120; i++) { s.step([NO_INPUT]); maxX = Math.max(maxX, c.body.translation().x); }
  console.log(`thrown sideways into the side wall at 40 m/s: furthest origin x ${maxX.toFixed(2)} (wall at 110, half width ${(2.72 / 2).toFixed(2)})`); }
{ const s = mk({ x: 26.5, y: 0.05, z: 110 }, { x: 0, y: 0, z: 0, w: 1 }), c = s.cars[0]; let maxZ = 0; for (let i = 0; i < 240; i++) { s.step([{ ...NO_INPUT, throttle: 1, boost: true }]); maxZ = Math.max(maxZ, c.body.translation().z); }
  console.log(`driven head-first into the orange goal post at full boost: furthest origin z ${maxZ.toFixed(2)} (goal line 145), now z ${c.body.translation().z.toFixed(2)}`); }
{ const s = mk({ x: 0, y: 10, z: 0 }, roof), c = s.cars[0]; for (let i = 0; i < 600; i++) { s.step([NO_INPUT]); if (i > 560 && i % 6 === 0) { const v = c.body.linvel(), w = c.body.angvel(), p = c.body.translation(); console.log(i, 'y', p.y.toFixed(3), 'v', [v.x, v.y, v.z].map(n => n.toFixed(2)).join(','), 'w', [w.x, w.y, w.z].map(n => n.toFixed(2)).join(','), 'contact', c.bodyContact, 'wheels', c.contacts, 'autoFlip', c.autoFlip.toFixed(2)); } } }
