import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, NO_INPUT, vec } from '../sim.js';
import { CARS } from '../carFactory.js';
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)); const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const q90 = { x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) };
for (const [x0, boost] of [[55, true], [40, false], [20, true]]) {
  const s = new Sim(RAPIER, arena, [carSpec(CARS[0], 'blue', { pos: vec.V(x0, 0, 0), quat: q90 })], { ball: false });
  const c = s.cars[0]; for (let i = 0; i < 48; i++) s.step([NO_INPUT]);
  let line = [], last = -1;
  for (let i = 0; i < 120 * 3.5; i++) { s.step([Object.assign({}, NO_INPUT, { throttle: 1, boost })]); const p = c.body.translation(), u = vec.rot(c.body.rotation(), vec.V(0, 1, 0)); if (i % 12 === 0 || (c.contacts !== last)) { line.push(`${(i / 120).toFixed(2)}s x${p.x.toFixed(1)} y${p.y.toFixed(1)} up(${u.x.toFixed(2)},${u.y.toFixed(2)}) n${c.contacts} v${vec.len(c.body.linvel()).toFixed(0)}`); last = c.contacts; } }
  console.log(`--- start x=${x0} boost=${boost}\n` + line.slice(0, 60).join('\n'));
}
