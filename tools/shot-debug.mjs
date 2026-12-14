import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, K, NO_INPUT, vec, UU } from '../sim.js';
import { CARS } from '../carFactory.js';
await RAPIER.init();
const { V, add, sub, mul, dot, cross, len } = vec;
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)); const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const s = new Sim(RAPIER, arena, [carSpec(CARS[0], 'blue', { pos: V(-60, 0, -130), quat: { x: 0, y: 0, z: 0, w: 1 } })], {});
const x0 = V(-20, 18, 30), v0 = V(4, -6, 15), w0 = V(5, 0, 2);
const b = s.ball; b.setTranslation(x0, true); b.setLinvel(v0, true); b.setAngvel(w0, true);
let x = { ...x0 }, v = { ...v0 }, w = { ...w0 }; const R = 3.2, dt = 1 / 120;
const f = a => `(${a.x.toFixed(3)},${a.y.toFixed(3)},${a.z.toFixed(3)})`;
for (let i = 1; i <= 125; i++) {
  v = mul(add(v, V(0, -19.5 * dt, 0)), 1 / (1 + dt * 0.0305)); x = add(x, mul(v, dt));
  let bounced = false;
  if (x.y < R) { x.y = R; const n = V(0, 1, 0), vn = dot(v, n), vPerp = mul(n, Math.min(vn, 0)), vPara = sub(v, mul(n, vn)); const sv = add(vPara, mul(cross(n, w), R)), sl = len(sv); const dPerp = mul(vPerp, -1.6), dPara = sl > 1e-6 ? mul(sv, -Math.min(1, 2 * len(vPerp) / sl) * 0.285) : V(); w = add(w, mul(cross(dPara, n), 2.5 / R)); v = add(v, add(dPerp, dPara)); bounced = true; }
  s.step([NO_INPUT]);
  if (i >= 112 && i <= 120 || bounced) console.log(i, bounced ? 'BOUNCE' : '', '\n ref x', f(x), 'v', f(v), 'w', f(w), '\n sim x', f(b.translation()), 'v', f(b.linvel()), 'w', f(b.angvel()));
}
