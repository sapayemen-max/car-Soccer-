import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { parseArenaGLB } from '../sim.js';
import { Room } from '../server/room.js';
import { quantizeInput } from '../net.js';
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)), arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const room = new Room(RAPIER, arena, { mode: 'standard', seed: 7, minutes: 5 });
if (!process.env.BOTPLAY) room.seats.forEach((s, i) => room.addPlayer({ id: 'x' + i, send: () => { } }, s.team)); room.start();
const sim = room.sim, T = {};
const wrap = (obj, name, label) => { const f = obj[name].bind(obj); obj[name] = (...a) => { const t = performance.now(); const r = f(...a); T[label] = (T[label] || 0) + performance.now() - t; return r; }; };
wrap(sim.world, 'step', 'world.step'); wrap(sim, 'updatePads', 'pads'); wrap(sim, 'ballArena', 'ballArena'); wrap(sim, 'touching', 'touching'); wrap(room, 'broadcastSnapshots', 'round+send'); wrap(sim, 'step', 'sim.step total');
for (const c of sim.cars) { wrap(c, 'pre', 'car.pre'); wrap(c, 'post', 'car.post'); wrap(c, 'bodyArena', 'bodyArena'); }
let tot = 0;
for (let t = 0; t < 7200; t++) { if (!process.env.BOTPLAY) for (let i = 0; i < 6; i++) room.seats[i].inputs.set(room.tick + 1, quantizeInput({ throttle: 1, steer: Math.sin(t / 90 + i), pitch: 0, yaw: 0, roll: 0, jump: t % 400 < 10, boost: t % 200 < 80, handbrake: false })); const a = performance.now(); room.tick1(); tot += performance.now() - a; }
for (const [k, v] of Object.entries(T).sort((a, b) => b[1] - a[1])) console.log(k.padEnd(16), (v / 60).toFixed(1), 'ms/s');
console.log('tick total'.padEnd(16), (tot / 60).toFixed(1), 'ms/s; phase', room.match.phase, 'demolished', sim.cars.filter(c => c.demolished).length);
