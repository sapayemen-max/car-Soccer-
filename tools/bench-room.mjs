// tools/bench-room.mjs: CPU cost of one server room per second of play (3v3 and 1v1), with players' inputs
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { parseArenaGLB } from '../sim.js';
import { Room } from '../server/room.js';
import { quantizeInput } from '../net.js';
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)), arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
for (const mode of ['standard', 'doubles', 'duel']) {
  const room = new Room(RAPIER, arena, { mode, seed: 7, minutes: 5 });
  const fake = room.seats.map((s, i) => ({ id: 'x' + i, send: () => { } })); fake.forEach((p, i) => room.addPlayer(p, room.seats[i].team));
  room.start(); let ms = 0; const T = 120 * 60;
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < room.seats.length; i++) room.seats[i].inputs.set(room.tick + 1, quantizeInput({ throttle: 1, steer: Math.sin(t / 90 + i), pitch: 0, yaw: 0, roll: 0, jump: t % 400 < 10, boost: t % 200 < 80, handbrake: false }));
    const a = performance.now(); room.tick1(); ms += performance.now() - a;
  }
  console.log(`${mode}: ${(ms / 60).toFixed(1)} ms of CPU per second of play (${(ms / T * 1000).toFixed(0)} us per tick) -> ${Math.floor(1000 / (ms / 60))} rooms per core, ${Math.floor(1000 / (ms / 60)) * room.seats.length} players per core`);
  room.sim.world.free();
}
