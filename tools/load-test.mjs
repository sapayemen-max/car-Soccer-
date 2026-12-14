// tools/load-test.mjs: many players at once against a running server, to see whether every match keeps its 120 Hz.
// Each fake player is a real WebSocket client that queues for a quick match, then sends inputs 60 times a second the
// way the game does (4 ticks per packet), replayed from a recorded bot match so the cars drive, collide and score
// like real play. It reads only the tick from each snapshot, so one process can play hundreds of seats.
//   PLAYERS=500 MIX=duel:0.2,doubles:0.5,standard:0.3 SECONDS=90 URL=ws://localhost:8080/ws node tools/load-test.mjs
// Start the server with QUEUE_WAIT_MS high (e.g. 120000) so bots never fill seats: every seat is a load-test player.
// Pass: at least 99% of snapshot gaps under 50 ms for every player, and no player waiting more than 0.25 s for one.
import WebSocket from 'ws';
import { readFileSync } from 'node:fs';
import { packInputs, MSG } from '../net.js';

const PLAYERS = +(process.env.PLAYERS || 500), SECONDS = +(process.env.SECONDS || 90), URL_ = process.env.URL || 'ws://localhost:8080/ws', RAMP = +(process.env.RAMP || 50);
const MIX = Object.fromEntries((process.env.MIX || 'duel:0.2,doubles:0.5,standard:0.3').split(',').map(x => { const [m, f] = x.split(':'); return [m, +f]; }));
const SEATS = { duel: 2, doubles: 4, standard: 6 };
// whole matches' worth of players per mode, so every room fills
const plan = []; let left = PLAYERS;
for (const [m, f] of Object.entries(MIX)) { const n = Math.floor(PLAYERS * f / SEATS[m]) * SEATS[m]; for (let i = 0; i < n; i++) plan.push(m); left -= n; }
while (left >= 2) { plan.push('duel', 'duel'); left -= 2; }
const rec = JSON.parse(readFileSync(new URL('../rec-doubles-18.json', import.meta.url))).inputs; // [tick][car][8]
const toInput = a => ({ throttle: a[0], steer: a[1], pitch: a[2], yaw: a[3], roll: a[4], jump: !!a[5], boost: !!a[6], handbrake: !!a[7] });

const players = [];
let connected = 0, started = 0, errors = 0, closed = 0;
function spawn(i, mode) {
  const ws = new WebSocket(URL_, { perMessageDeflate: false }); ws.binaryType = 'arraybuffer';
  const p = { i, mode, ws, seat: -1, tick: 0, lastAt: 0, gaps: [], snaps: 0, offset: (i * 977) % (rec.length - 4000), car: i % 4 };
  ws.on('open', () => { connected++; ws.send(JSON.stringify({ t: 'hello', name: 'Load' + i, design: i % 4 })); ws.send(JSON.stringify({ t: 'queue', mode, design: i % 4 })); });
  ws.on('message', (d, bin) => {
    if (bin) {
      const v = new DataView(d); if (v.getUint8(0) !== MSG.SNAPSHOT) return;
      const now = performance.now(); if (p.lastAt) p.gaps.push(now - p.lastAt); p.lastAt = now; p.snaps++; p.tick = v.getUint32(1);
      return;
    }
    const m = JSON.parse(String(d)); if (m.t === 'start') { p.seat = m.seat; p.startTick = m.tick; started++; } else if (m.t === 'error') errors++;
  });
  ws.on('error', () => { errors++; }); ws.on('close', () => { closed++; });
  players.push(p);
}
// ramp up: RAMP players a second, as a real crowd arrives
for (let k = 0; k < plan.length; k++) setTimeout(() => spawn(k, plan[k]), (k / RAMP) * 1000);

// every frame each seated player sends its next 4 ticks of inputs, aimed a few ticks ahead of the last snapshot
let frame = 0;
const sender = setInterval(() => {
  frame++;
  for (const p of players) {
    if (p.seat < 0 || p.ws.readyState !== 1 || !p.tick) continue;
    const first = p.tick + 6, list = []; // a little ahead of the server clock, as the real client keeps it
    for (let k = 0; k < 4; k++) list.push(toInput(rec[(p.offset + first + k) % rec.length][p.car]));
    p.ws.send(packInputs(first, list));
  }
}, 1000 / 60);

const t0 = Date.now();
const report = setInterval(() => process.stdout.write(`\r${Math.round((Date.now() - t0) / 1000)} s: connected ${connected}, playing ${started}, errors ${errors}, closed ${closed}   `), 2000);
setTimeout(() => {
  clearInterval(sender); clearInterval(report);
  const playing = players.filter(p => p.seat >= 0 && p.gaps.length > 100);
  let all = [], worstShare = 1, worstGap = 0;
  for (const p of playing) { const g = p.gaps.slice(120); all.push(...g); const share = g.filter(x => x < 50).length / g.length; worstShare = Math.min(worstShare, share); worstGap = Math.max(worstGap, ...g); }
  all.sort((a, b) => a - b); const q = f => all[Math.floor(f * (all.length - 1))] || 0;
  console.log(`\n\n${plan.length} players planned (${Object.entries(MIX).map(([m]) => `${plan.filter(x => x === m).length} ${m}`).join(', ')}), ${playing.length} played; errors ${errors}`);
  console.log(`snapshot gaps: median ${q(0.5).toFixed(1)} ms, 99th percentile ${q(0.99).toFixed(1)} ms, 99.9th ${q(0.999).toFixed(1)} ms, worst ${worstGap.toFixed(0)} ms; worst player had ${(worstShare * 100).toFixed(2)}% of gaps under 50 ms`);
  const ok = playing.length >= plan.length * 0.99 && worstShare >= 0.99 && worstGap < 250 && errors === 0;
  console.log(`RESULT: ${ok ? 'PASS' : 'FAIL'} at ${plan.length} players`);
  for (const p of players) try { p.ws.close(); } catch (e) { }
  setTimeout(() => process.exit(ok ? 0 : 1), 500);
}, SECONDS * 1000);
