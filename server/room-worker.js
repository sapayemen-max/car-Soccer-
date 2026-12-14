// room-worker.js: a thread that runs matches. The main thread owns the sockets, accounts and matchmaking and sends
// this thread players' input packets; it sends back what each player should receive (snapshots, events), batched once
// per loop. Every room advances at exactly 120 Hz on its own clock, as before.
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import * as RAPIER from '@dimforge/rapier3d-compat';
import { parseArenaGLB, K } from '../sim.js';
import { Room } from './room.js';

await RAPIER.init();
const glb = readFileSync(workerData.glbPath);
const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
let POLICY = null; if (workerData.policyPath) { try { POLICY = JSON.parse(readFileSync(workerData.policyPath, 'utf8')); } catch (e) { POLICY = null; } }

const rooms = new Map();
let outbox = [], transfers = [];
const deliver = (pid, data) => { outbox.push([pid, data]); if (data instanceof ArrayBuffer) transfers.push(data); };
const player = (pid, name) => ({ id: pid, name, send: d => deliver(pid, d) });
const stats = { ticks: 0, behind: 0, maxLagMs: 0, busyMs: 0 };

parentPort.on('message', m => {
  if (m.t === 'in') { for (const [roomId, pid, buf] of m.list) { const r = rooms.get(roomId), p = r && r.byPid.get(pid); if (p) r.onBinary(p, buf); } return; }
  const r = rooms.get(m.room);
  if (m.t === 'open') {
    // the arena is built one tile per loop (about 10 ms each) so the other matches on this thread never stall;
    // players get their welcome once it is complete, a fraction of a second later
    const room = new Room(RAPIER, arena, { ...m.opts, bots: workerData.bots, policy: POLICY, lazyArena: true });
    room.byPid = new Map(); room.acc = 0; room.id = m.room; room.pending = m.players;
    for (const pl of m.players) { const p = player(pl.pid, pl.name); room.addPlayer(p, pl.team); room.byPid.set(pl.pid, p); }
    rooms.set(m.room, room);
  } else if (!r) return;
  else if (m.t === 'ctl') { const p = r.byPid.get(m.pid); if (p) r.onControl(p, m.msg); }
  else if (m.t === 'leave') { const p = r.byPid.get(m.pid); if (p) { r.removePlayer(p); r.byPid.delete(m.pid); } }
  else if (m.t === 'rejoin') { // a ranked player back on a new connection takes their own seat again
    const s = r.seats[m.seat]; if (!s || s.player || r.match.phase === 'ended') return parentPort.postMessage({ t: 'rejoinFailed', pid: m.pid, room: m.room });
    const p = player(m.pid, m.name); p.seat = m.seat; p.room = r; s.player = p; s.inputs.clear(); s.left = false; r.flags = r.flags.filter(f => !(f.type === 'left' && f.seat === m.seat)); r.byPid.set(m.pid, p);
    p.send(JSON.stringify({ ...r.welcome(p), names: r.seats.map(x => x.player ? x.player.name : null), rejoined: true }));
    parentPort.postMessage({ t: 'opened', room: m.room, seats: [[m.pid, m.seat]] });
  }
});

function begin(r) {
  for (const [pid, p] of r.byPid) if (r.pending.some(pl => pl.pid === pid)) p.send(JSON.stringify({ ...r.welcome(p), names: r.seats.map(s => s.player ? s.player.name : null) }));
  r.start(); r.last = performance.now(); r.acc = 0;
  parentPort.postMessage({ t: 'opened', room: r.id, seats: r.pending.filter(pl => r.byPid.has(pl.pid)).map(pl => [pl.pid, r.byPid.get(pl.pid).seat]) });
  r.pending = null;
}
function finish(id, r) {
  const inputs = r.recording();
  parentPort.postMessage({
    t: 'ended', room: id, result: {
      score: { ...r.match.score }, winner: r.match.score.blue > r.match.score.orange ? 'blue' : r.match.score.orange > r.match.score.blue ? 'orange' : null,
      ticks: r.tick, checksum: r.checksum(), flags: r.flags, left: r.seats.map(s => s.left && !s.player),
      inputs: inputs ? gzipSync(inputs) : null,
    },
  });
}

setInterval(() => {
  const t0 = performance.now();
  let built = false;
  for (const [id, r] of rooms) {
    if (r.pending) { if (!built) { built = true; if (r.sim.buildArenaStep()) begin(r); } continue; } // one tile per loop, for one room at a time
    const lagMs = (t0 - r.last); r.acc += Math.min(250, lagMs) / 1000; r.last = t0;
    let n = 0; while (r.acc >= K.dt && n++ < 30) { r.acc -= K.dt; r.tick1(); stats.ticks++; }
    if (r.acc > 4 * K.dt) stats.behind++; // more than 4 ticks behind its clock after this loop
    stats.maxLagMs = Math.max(stats.maxLagMs, lagMs);
    if (r.match.phase === 'ended' && !r.reported) { r.reported = true; finish(id, r); }
    const humans = r.humans().length;
    if ((r.match.phase === 'ended' && performance.now() - (r.endedAt ||= performance.now()) > 30000) || (humans === 0 && !(r.ranked && r.match.phase !== 'ended' && performance.now() - (r.emptySince ||= performance.now()) < 60000))) {
      if (r.ranked && !r.reported) { r.reported = true; finish(id, r); } // everyone left a ranked match: it still counts
      rooms.delete(id); r.sim.world.free(); parentPort.postMessage({ t: 'closed', room: id });
    } else if (humans > 0) r.emptySince = 0;
  }
  if (outbox.length) { parentPort.postMessage({ t: 'out', list: outbox }, transfers); outbox = []; transfers = []; }
  stats.busyMs += performance.now() - t0;
}, 2);

setInterval(() => { for (const r of rooms.values()) r.everySecond(); parentPort.postMessage({ t: 'stats', rooms: rooms.size, ...stats }); stats.ticks = 0; stats.behind = 0; stats.maxLagMs = 0; stats.busyMs = 0; }, 1000);
parentPort.postMessage({ t: 'ready' });
