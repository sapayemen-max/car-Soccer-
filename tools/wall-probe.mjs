import * as R from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { parseArenaGLB } from '../sim.js';
await R.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)); const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const w = new R.World({ x: 0, y: -9.8, z: 0 });
w.createCollider(R.ColliderDesc.trimesh(arena.vertices, arena.indices, R.TriMeshFlags.FIX_INTERNAL_EDGES | R.TriMeshFlags.MERGE_DUPLICATE_VERTICES));
w.step();
for (const z of [0, 40]) {
  const out = [];
  for (let y = 2; y <= 66; y += 2) { const h = w.castRayAndGetNormal(new R.Ray({ x: 100, y, z }, { x: 1, y: 0, z: 0 }), 30, true); out.push(`y${y}:${h ? (100 + h.timeOfImpact).toFixed(2) + ' n(' + h.normal.x.toFixed(2) + ',' + h.normal.y.toFixed(2) + ')' : '-'}`); }
  console.log('z=' + z + '\n ' + out.join('\n '));
}
// which nodes own the wall at those heights
const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb.buffer, glb.byteOffset + 20, glb.readUInt32LE(12))));
for (const n of json.nodes) if (/Wall|Glass/i.test(n.name || '')) console.log(n.name, JSON.stringify(n.translation || []), n.mesh !== undefined ? 'mesh' : '', (n.children || []).length);
