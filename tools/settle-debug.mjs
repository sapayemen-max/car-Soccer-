import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, K, NO_INPUT, vec } from '../sim.js';
import { CARS } from '../carFactory.js';
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)); const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
for (const ci of [0, 1, 2, 3]) {
  const s = new Sim(RAPIER, arena, [carSpec(CARS[ci], 'blue', { pos: vec.V(0, 0, -125), quat: { x: 0, y: 0, z: 0, w: 1 } })], { ball: false });
  const c = s.cars[0]; const log = [];
  for (let i = 0; i < 600; i++) { s.step([NO_INPUT]); if ([60, 120, 240, 480, 599].includes(i)) { const v = c.body.linvel(), w = c.body.angvel(), p = c.body.translation(); log.push(`t${(i / 120).toFixed(1)} v(${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}) w(${w.x.toFixed(3)},${w.y.toFixed(3)},${w.z.toFixed(3)}) p.z ${p.z.toFixed(3)} y ${p.y.toFixed(4)} n${c.contacts} g${c.grounded}`); } }
  console.log(CARS[ci].name, '\n ' + log.join('\n '));
}
