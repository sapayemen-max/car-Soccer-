// End-to-end: the real server process, two Node clients over real WebSockets playing a quick 2v2 (bots fill in).
import WebSocket from 'ws';
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { parseArenaGLB } from '../sim.js';
import { NetClient } from '../netclient.js';
import { Bot } from '../bots.js';
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)); const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const base = 'http://localhost:' + (process.env.PORT || 8099);
for (const path of ['/', '/api/info', '/sim.js', '/server/server.js', '/package.json', '/..%2fsim.js', '/node_modules/ws/package.json']) { const r = await fetch(base + path); console.log('GET', path, r.status, (r.headers.get('content-type') || '').split(';')[0], path === '/api/info' ? await r.text() : ''); }
const players = [];
for (const name of ['Ada', 'Bo']) {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws'); ws.binaryType = 'arraybuffer';
  const pl = { name, ws, client: null, bot: null, log: [] }; players.push(pl);
  ws.on('message', (d, bin) => { if (bin) { pl.client && pl.client.onBinary(d instanceof ArrayBuffer ? d : new Uint8Array(d).buffer); return; } const m = JSON.parse(String(d)); pl.log.push(m.t);
    if (m.t === 'welcome') { ws.send(JSON.stringify({ t: 'hello', name: name + '<script>', design: 9 })); ws.send(JSON.stringify({ t: 'queue', mode: 'doubles', design: 1 })); }
    if (m.t === 'start') { pl.start = m; pl.client = new NetClient(RAPIER, arena, m, b => ws.send(b)); pl.bot = new Bot(m.seat); }
    if (m.t === 'events') pl.client && pl.client.onControl(m); });
}
const t0 = Date.now(); let last = Date.now();
await new Promise(res => { const iv = setInterval(() => { const now = Date.now(), dt = (now - last) / 1000; last = now; for (const p of players) if (p.client) p.client.update(dt, p.bot.input(p.client.sim)); if (now - t0 > 30000) { clearInterval(iv); res(); } }, 16); });
for (const p of players) {
  const s = p.client.stats, ev = p.client.events.map(e => e.type);
  console.log(`${p.name}: seat ${p.start.seat} (${p.start.seats[p.start.seat].team}), names ${JSON.stringify(p.start.names)}, humans ${p.start.seats.filter(x => x.human).length}/${p.start.seats.length}; snapshots ${s.snapshots}, kept ${s.kept || 0}, rollbacks ${s.rollbacks}, own corrections > 0.5 m ${s.visible}; phase ${p.client.view.phase}, clock ${p.client.view.clock.toFixed(1)}; events ${[...new Set(ev)].join(',')}; messages ${[...new Set(p.log)].join(',')}`);
  p.ws.close();
}
// a malformed and a flooding client must not disturb the room
const bad = new WebSocket(base.replace('http', 'ws') + '/ws'); await new Promise(r => bad.on('open', r));
bad.send(JSON.stringify({ t: 'queue', mode: 'duel' })); bad.send(Buffer.from([1, 0, 0, 0, 0, 200])); bad.send('not json'); for (let i = 0; i < 1000; i++) bad.send(Buffer.alloc(30));
await new Promise(r => setTimeout(r, 1500)); const info = await (await fetch(base + '/api/info')).json(); console.log('after junk traffic, server still answers:', JSON.stringify(info)); bad.close();
process.exit(0);
