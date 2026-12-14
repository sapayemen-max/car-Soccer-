import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, K, NO_INPUT, vec } from '/home/claude/arena/sim.js';
import { CARS } from '/home/claude/arena/carFactory.js';
await RAPIER.init();
const glb = readFileSync('/home/claude/arena/meridian-dome.glb'); const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const yawQ = d => ({ x: 0, y: Math.sin(d * Math.PI / 360), z: 0, w: Math.cos(d * Math.PI / 360) });
const s = new Sim(RAPIER, arena, [carSpec(CARS[0], 'blue', { pos: vec.V(0, 0, -120), quat: yawQ(0) }), carSpec(CARS[2], 'orange', { pos: vec.V(0, 0, 40), quat: yawQ(180) })], { ball: false });
let raw = 0; const orig = s.queue.drainCollisionEvents.bind(s.queue);
for (let i = 0; i < 240; i++) s.step([NO_INPUT, NO_INPUT]);
for (let i = 0; i < 120 * 5; i++) {
  s.step([Object.assign({}, NO_INPUT, { throttle: 1, boost: true }), NO_INPUT]);
  const a = s.cars[0], b = s.cars[1], pa = a.body.translation(), pb = b.body.translation();
  if (i % 30 === 0 || Math.abs(pa.z - pb.z) < 8) console.log(i, 'A z', pa.z.toFixed(1), 'x', pa.x.toFixed(2), 'y', pa.y.toFixed(2), 'v', vec.len(a.body.linvel()).toFixed(1), 'ss', a.supersonic, '| B z', pb.z.toFixed(1), 'x', pb.x.toFixed(2), 'y', pb.y.toFixed(2), 'demo', b.demolished, 'events', s.events.length);
  if (Math.abs(pa.z - pb.z) < 8 && i > 200) { }
  if (pa.z > pb.z + 10) break;
}
