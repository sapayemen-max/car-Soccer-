import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, K, NO_INPUT, vec } from '../sim.js';
import { CARS } from '../carFactory.js';
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)); const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const s = new Sim(RAPIER, arena, [carSpec(CARS[0], 'blue', { pos: vec.V(-60, 0, -130), quat: { x: 0, y: 0, z: 0, w: 1 } })], {});
const b = s.ball; b.setTranslation(vec.V(30, 40, 30), true); b.setLinvel(vec.V(), true);
const pr = s.arena.projectPoint(vec.V(30, 2, 30), false); console.log('floor under (30,30):', pr.point, 'center (0,0):', s.arena.projectPoint(vec.V(0, 2, 0), false).point);
let prevVy = 0;
for (let i = 1; i < 260; i++) { const p0 = b.translation(), v0 = b.linvel(); s.step([NO_INPUT]); const p = b.translation(), v = b.linvel(); if (i > 225 && i < 240) console.log(i, 'pre y', p0.y.toFixed(4), 'vy', v0.y.toFixed(3), '-> y', p.y.toFixed(4), 'vy', v.y.toFixed(3), 'x,z', p.x.toFixed(3), p.z.toFixed(3)); }
