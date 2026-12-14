// server.js: the online game server. The main thread serves the game files and the account API over HTTP, carries
// play over WebSocket at /ws, and runs matchmaking (quick, private and ranked). Matches run in worker threads, one
// per CPU core by default (room-worker.js), each at 120 Hz. Accounts, loadouts and ratings live in Postgres.
// Run: node server/server.js        Settings: see README.md
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { brotliCompress, gzip, constants as Z } from 'node:zlib';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { availableParallelism, totalmem } from 'node:os';
import { Worker } from 'node:worker_threads';
import { WebSocketServer } from 'ws';
import { MODES } from '../match.js';
import { normalize as normalizeLoadout } from '../loadout.js';
import { openDb } from './db.js';
import { makeApi, RANKED_MODES } from './api.js';
import { makeMailer } from './auth.js';
import { rateTeams, update as glicko, NEW_PLAYER, provisional } from './glicko2.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = (k, d) => process.env[k] ?? d;
const PORT = +env('PORT', 8080);
const QUEUE_WAIT_MS = +env('QUEUE_WAIT_MS', 8000);    // quick match: bots fill empty seats after this
const MAX_ROOMS = +env('MAX_ROOMS', 400);
const BOTS = ['rookie', 'pro', 'allstar', 'learned'].includes(env('BOTS')) ? env('BOTS') : 'pro';
// Each match thread holds its own copy of the arena and physics (~120 MB), so the default fits the memory the
// container is allowed (cgroup limit), not just the host's core count, which on cloud hosts can be dozens.
const memLimit = Math.min(process.constrainedMemory?.() || Infinity, totalmem());
const WORKERS = Math.max(1, +env('WORKERS', Math.min(availableParallelism(), 4, Math.floor((memLimit - 200e6) / 150e6))));
const RANKED_MINUTES = +env('RANKED_MINUTES', 5);
const PUBLIC_URL = env('PUBLIC_URL', '').replace(/\/+$/, '');
const ONLINE_MODES = ['duel', 'doubles', 'standard'];
// pages on other origins that may use a player's login over WebSocket (e.g. the mobile app: capacitor://localhost)
const ALLOWED_ORIGINS = new Set(env('ALLOWED_ORIGINS', '').split(',').map(s => s.trim()).filter(Boolean));
function originOk(req) {
  const o = req.headers.origin; if (!o) return true; // not a browser page (tests, native clients) and so not a cross-site risk
  if (ALLOWED_ORIGINS.has(o)) return true;
  try { const u = new URL(o); return u.host === req.headers.host || (PUBLIC_URL && u.host === new URL(PUBLIC_URL).host); } catch (e) { return false; }
}
const PUBLIC = new Set(['index.html', 'carFactory.js', 'sim.js', 'match.js', 'bots.js', 'brain.js', 'bot-policy.json', 'loadout.js', 'fx.js', 'audio.js', 'net.js', 'netclient.js', 'perf.js',
  'meridian-dome.glb', 'meridian-dome-lite.glb', 'manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png', 'icon-maskable.png', 'privacy.html', 'terms.html']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.glb': 'model/gltf-binary', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---- the game files, read and compressed once at start (brotli halves the 26 MB map), then served from memory ----
const FILES = new Map();
async function loadFiles() {
  const br = promisify(brotliCompress), gz = promisify(gzip), t0 = Date.now();
  await Promise.all([...PUBLIC].map(async path => {
    const file = join(ROOT, path); if (!existsSync(file) || !statSync(file).isFile()) return;
    const raw = readFileSync(file), compress = !/\.png$/.test(path);
    const [b, g] = compress ? await Promise.all([br(raw, { params: { [Z.BROTLI_PARAM_QUALITY]: 9, [Z.BROTLI_PARAM_SIZE_HINT]: raw.length } }), gz(raw, { level: 9 })]) : [null, null];
    FILES.set(path, { raw, br: b, gz: g, etag: '"' + createHash('sha256').update(raw).digest('base64url').slice(0, 22) + '"', type: TYPES[extname(path)] || 'application/octet-stream' });
  }));
  log(`${FILES.size} game files ready in ${Date.now() - t0} ms`);
}

// ---- storage and accounts (optional: without DATABASE_URL the server runs guest-only) ----
const db = env('DATABASE_URL') ? await openDb(env('DATABASE_URL'), { log }) : null;
const mailer = makeMailer({ log });
const REQUIRE_VERIFIED = env('REQUIRE_VERIFIED', mailer.live ? '1' : '0') === '1';
const api = db ? makeApi({ db, mailer, publicUrl: PUBLIC_URL, secureCookies: env('SECURE_COOKIES') === '1', requireVerified: REQUIRE_VERIFIED, allowedOrigins: ALLOWED_ORIGINS, crossSiteCookies: env('CROSS_SITE_COOKIES') === '1', log, onAccountChange: id => refreshAccount(id) }) : null;
if (!db) log('no DATABASE_URL: accounts and ranked play are off; quick and private matches work');
if (db && !mailer.live) log('no RESEND_API_KEY/MAIL_FROM: confirmation and reset links are written to this log');

// ---- players, queues, lobbies, rooms ----
const clients = new Map(); let nextId = 1, nextRoom = 1;
const byAccount = new Map();      // account id -> its live connection (one per account)
const activeRanked = new Map();   // account id -> { room, seat } while their ranked match runs
const queues = Object.fromEntries(ONLINE_MODES.map(m => [m, []]));
const rankedQueues = Object.fromEntries(RANKED_MODES.map(m => [m, []]));
const lobbies = new Map();        // private code -> { code, mode, host, players }
const rooms = new Map();          // room id -> { id, w, mode, ranked, players: Map(pid -> p), seats: [{ account, team, name }], matchId }
const roomCount = () => rooms.size;
const send = (p, obj) => { if (p.ws.readyState === 1) p.ws.send(typeof obj === 'string' || obj instanceof ArrayBuffer ? obj : JSON.stringify(obj)); };
const cleanName = s => String(s || '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 20) || 'Player';
const validDesign = d => Number.isInteger(d) && d >= 0 && d < 4 ? d : 0;

// ---- match threads ----
const workers = [];
for (let i = 0; i < WORKERS; i++) {
  const w = new Worker(new URL('./room-worker.js', import.meta.url), { workerData: { glbPath: join(ROOT, 'meridian-dome.glb'), bots: BOTS, policyPath: BOTS === 'learned' ? join(ROOT, 'bot-policy.json') : null } });
  w.idx = i; w.rooms = 0; w.inbox = []; w.stats = {}; w.ready = new Promise(r => w.once('message', m => m.t === 'ready' && r()));
  w.on('message', m => fromWorker(w, m)); w.on('error', e => log(`match thread ${i} failed: ${e.stack || e}`));
  workers.push(w);
}
await Promise.all(workers.map(w => w.ready));
log(`${WORKERS} match thread(s) ready`);
const flushInputs = () => { for (const w of workers) if (w.inbox.length) { w.postMessage({ t: 'in', list: w.inbox }); w.inbox = []; } inputFlush = null; };
let inputFlush = null;

// ---- HTTP: game files and /api ----
const SECURITY = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; connect-src 'self' ws: wss: https://cdn.jsdelivr.net data: blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const http = createServer(async (req, res) => {
  let url; try { url = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }
  // the phone app (another origin) may call the API with its login, but only from origins listed in ALLOWED_ORIGINS
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin) && url.pathname.startsWith('/api/')) {
    res.setHeader('access-control-allow-origin', origin); res.setHeader('access-control-allow-credentials', 'true'); res.setHeader('vary', 'origin');
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-methods': 'GET, POST, PUT', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' }); return res.end(); }
  }
  if (url.pathname === '/api/info') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify({ game: 'car-soccer', map: 'meridian-dome.glb', mapLite: 'meridian-dome-lite.glb', modes: ONLINE_MODES, ranked: db ? RANKED_MODES : [], accounts: !!db, requireVerified: REQUIRE_VERIFIED, players: clients.size, rooms: roomCount() })); }
  if (url.pathname.startsWith('/api/')) {
    if (api && await api.handle(req, res, url)) return;
    res.writeHead(404, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: db ? 'Not found.' : 'Accounts are off on this server.' }));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let path; try { path = normalize(decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'); } catch (e) { res.writeHead(400); return res.end(); }
  const f = PUBLIC.has(path) && FILES.get(path); // only the listed files, never anything else on disk
  if (!f) { res.writeHead(404); return res.end('Not found'); }
  // the map and icons rarely change: cached a day; everything else is checked each visit (cheap: 304 when unchanged)
  const head = { 'content-type': f.type, 'cache-control': path.endsWith('.glb') || path.endsWith('.png') ? 'public, max-age=86400' : 'no-cache', etag: f.etag, vary: 'accept-encoding', ...SECURITY, ...(path === 'sw.js' ? { 'service-worker-allowed': '/' } : {}) };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, head); return res.end(); }
  const ae = String(req.headers['accept-encoding'] || ''), body = f.br && /\bbr\b/.test(ae) ? (head['content-encoding'] = 'br', f.br) : f.gz && /\bgzip\b/.test(ae) ? (head['content-encoding'] = 'gzip', f.gz) : f.raw;
  head['content-length'] = body.length; res.writeHead(200, head);
  res.end(req.method === 'HEAD' ? undefined : body);
});

async function refreshAccount(id) {
  const p = byAccount.get(id); if (!p || !db) return;
  const a = await db.accountById(id); if (!a) { send(p, { t: 'error', message: 'This account was deleted.' }); leaveAll(p); byAccount.delete(id); p.account = null; return p.ws.close(); }
  p.account = a; p.name = a.name; p.design = a.design; p.loadout = normalizeLoadout(a.loadout);
  if (a.banned) { send(p, { t: 'error', message: 'This account is suspended.' }); p.ws.close(); }
}
const canRank = p => p.account && (!REQUIRE_VERIFIED || p.account.verified);

function openRoom(mode, players, { ranked = false } = {}) {
  if (rooms.size >= MAX_ROOMS) { for (const p of players) send(p, { t: 'error', message: 'The server is full right now. Try again in a minute.' }); return; }
  const perTeam = MODES[mode].perTeam, designs = [], loadouts = [];
  for (let i = 0; i < perTeam * 2; i++) { designs.push(i % 4); loadouts.push(null); }
  // humans take seats alternately blue, orange, blue... so friends in a lobby are spread fairly (ranked: teams were balanced by rating)
  const seatOrder = []; for (let k = 0; k < perTeam; k++) seatOrder.push(k, perTeam + k);
  const order = ranked ? players.map((p, i) => i < perTeam ? i : perTeam + i - perTeam) : players.map((p, i) => seatOrder[i]);
  players.forEach((p, i) => { designs[order[i]] = p.design; loadouts[order[i]] = p.loadout; });
  const w = workers.reduce((a, b) => (b.rooms < a.rooms ? b : a));
  const id = 'r' + nextRoom++, seed = (Math.random() * 2 ** 31) | 0, minutes = ranked ? RANKED_MINUTES : 5;
  const seats = designs.map((d, i) => ({ team: i < perTeam ? 'blue' : 'orange', account: null, name: null }));
  players.forEach((p, i) => { seats[order[i]] = { team: order[i] < perTeam ? 'blue' : 'orange', account: p.account ? Number(p.account.id) : null, name: p.name }; });
  const room = { id, w, mode, ranked, players: new Map(players.map(p => [p.id, p])), seats, seed, minutes, designs, matchId: null, ready: null };
  rooms.set(id, room); w.rooms++;
  for (const p of players) { p.room = room; p.seat = -1; }
  const open = () => w.postMessage({ t: 'open', room: id, opts: { mode, seed, minutes, designs, loadouts, ranked, record: ranked }, players: players.map((p, i) => ({ pid: p.id, name: p.name, team: seats[order[i]].team })) });
  if (ranked) {
    for (const s of seats) if (s.account) activeRanked.set(s.account, { room, seat: seats.indexOf(s) });
    room.ready = db.createMatch({ mode, ranked: true, seed, minutes, designs, players: seats.map((s, i) => ({ seat: i, team: s.team, account: s.account, name: s.name })) })
      .then(r => { room.matchId = Number(r.id); open(); }).catch(e => { log('could not record ranked match: ' + e.message); for (const p of players) { send(p, { t: 'error', message: 'Ranked is unavailable right now.' }); p.room = null; } rooms.delete(id); w.rooms--; for (const s of seats) activeRanked.delete(s.account); });
  } else open();
  log(`room ${id} ${ranked ? 'ranked ' : ''}${mode} on thread ${w.idx}: ${players.length} player(s), ${seats.length - players.length} bot(s)`);
}

function fromWorker(w, m) {
  if (m.t === 'ready') return;
  if (m.t === 'out') { for (const [pid, data] of m.list) { const p = clients.get(pid); if (p) send(p, data); } return; }
  if (m.t === 'stats') { w.stats = m; return; }
  const room = rooms.get(m.room);
  if (m.t === 'opened' && room) {
    for (const [pid, seat] of m.seats) { const p = clients.get(pid); if (p && p.room === room) { p.seat = seat; if (room.ranked) send(p, { t: 'ranked', match: room.matchId, mode: room.mode }); } }
  } else if (m.t === 'rejoinFailed') { const p = clients.get(m.pid); if (p) { p.room = null; send(p, { t: 'error', message: 'That match has already ended.' }); } }
  else if (m.t === 'ended' && room) { if (room.ranked) finishRanked(room, m.result).catch(e => log('ranked result failed: ' + (e.stack || e.message))); }
  else if (m.t === 'closed') {
    if (room) { rooms.delete(m.room); room.w.rooms--; for (const p of room.players.values()) if (p.room === room) p.room = null; for (const s of room.seats) if (s.account && activeRanked.get(s.account)?.room === room) activeRanked.delete(s.account); }
  }
}

async function finishRanked(room, result) {
  for (const s of room.seats) if (s.account) activeRanked.delete(s.account);
  if (room.matchId == null) return;
  // current ratings; a day without games is one idle rating period, which widens the deviation
  const teams = { blue: [], orange: [] };
  for (const [i, s] of room.seats.entries()) {
    const r = await db.ratingRow(s.account, room.mode);
    const idle = r ? Math.min(30, Math.floor((Date.now() - new Date(r.updated_at).getTime()) / 86400e3)) : 0;
    teams[s.team].push({ id: s.account, seat: i, rating: r ? r.rating : NEW_PLAYER.rating, rd: r ? r.rd : NEW_PLAYER.rd, vol: r ? r.vol : NEW_PLAYER.vol, idlePeriods: idle });
  }
  const rated = rateTeams(teams, result.winner);
  // a player who left and never came back loses, whatever the score
  for (const x of rated) {
    const seat = room.seats.findIndex(s => s.account === x.id);
    if (result.left[seat] && x.score !== 0) { const opp = teams[x.team === 'blue' ? 'orange' : 'blue']; const avg = { rating: opp.reduce((a, o) => a + o.rating, 0) / opp.length, rd: Math.sqrt(opp.reduce((a, o) => a + o.rd * o.rd, 0) / opp.length) }; x.score = 0; x.after = glicko(x.before, [{ ...avg, score: 0 }]); }
  }
  const flags = result.flags.map(f => ({ ...f, account: room.seats[f.seat] && room.seats[f.seat].account }));
  await db.finishMatch(room.matchId, { score: { ...result.score, checksum: result.checksum }, winner: result.winner, inputs: result.inputs ? Buffer.from(result.inputs) : null, ticks: result.ticks, flags, changes: rated.map(x => ({ account: x.id, mode: room.mode, before: x.before, after: x.after, result: x.score })) });
  for (const x of rated) {
    const p = byAccount.get(x.id); if (!p) continue;
    send(p, { t: 'rating', match: room.matchId, mode: room.mode, before: Math.round(x.before.rating), after: Math.round(x.after.rating), change: Math.round(x.after.rating) - Math.round(x.before.rating), provisional: provisional(x.after), result: x.score });
  }
  log(`ranked match ${room.matchId} ${room.mode}: ${result.score.blue}-${result.score.orange}, ${rated.length} ratings updated${flags.length ? ', flags ' + flags.map(f => f.type).join(',') : ''}`);
}

function leaveAll(p) {
  for (const q of [...Object.values(queues), ...Object.values(rankedQueues)]) { const i = q.indexOf(p); if (i >= 0) q.splice(i, 1); }
  for (const [code, l] of lobbies) { if (!l.players.includes(p)) continue; l.players = l.players.filter(x => x !== p); if (!l.players.length) lobbies.delete(code); else { if (l.host === p) l.host = l.players[0]; lobbyUpdate(l); } }
  if (p.room) { p.room.w.postMessage({ t: 'leave', room: p.room.id, pid: p.id }); p.room.players.delete(p.id); p.room = null; }
}
function lobbyUpdate(l) { for (const p of l.players) send(p, { t: 'lobby', code: l.code, mode: l.mode, host: l.host === p, players: l.players.map(x => x.name), seats: MODES[l.mode].perTeam * 2 }); }

const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 2048 });
wss.on('connection', (ws, req) => {
  const p = { id: 'p' + nextId++, ws, name: 'Player', design: 0, loadout: normalizeLoadout(null), account: null, room: null, seat: -1, msgs: 0 };
  clients.set(p.id, p); ws.binaryType = 'arraybuffer';
  // who is this? the session cookie the browser sent with the upgrade request
  const who = (api && originOk(req) ? api.accountOf(req) : Promise.resolve(null)).catch(() => null).then(a => {
    if (a) {
      const old = byAccount.get(Number(a.id));
      if (old && old !== p) { send(old, { t: 'error', message: 'You signed in on another tab or device.' }); leaveAll(old); old.ws.close(4001, 'replaced'); }
      byAccount.set(Number(a.id), p); p.account = a; p.name = a.name; p.design = a.design; p.loadout = normalizeLoadout(a.loadout);
    }
    const back = a && activeRanked.get(Number(a.id));
    send(p, { t: 'welcome', id: p.id, modes: ONLINE_MODES, ranked: db ? RANKED_MODES : [], account: a ? { name: a.name, canRank: canRank(p) } : null, rejoin: back ? { mode: back.room.mode } : null });
  });
  ws.on('message', async (data, isBinary) => {
    if (++p.msgs > 400) return; // flood guard, reset every second
    if (isBinary) {
      if (p.room && p.seat >= 0) { p.room.w.inbox.push([p.room.id, p.id, data instanceof ArrayBuffer ? data : new Uint8Array(data).slice().buffer]); inputFlush ||= setImmediate(flushInputs); }
      return;
    }
    await who;
    let m; try { m = JSON.parse(String(data)); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'hello') { if (!p.account) { p.name = cleanName(m.name); p.design = validDesign(m.design); p.loadout = normalizeLoadout(m.loadout); } }
    else if (m.t === 'queue' && ONLINE_MODES.includes(m.mode)) {
      leaveAll(p); if (!p.account) { p.design = validDesign(m.design); p.loadout = normalizeLoadout(m.loadout); }
      p.queued = Date.now();
      if (m.ranked) {
        if (!db) return send(p, { t: 'error', message: 'Ranked needs accounts, which are off on this server.' });
        if (!p.account) return send(p, { t: 'error', message: 'Log in to play ranked.' });
        const fresh = await db.accountById(p.account.id); // a suspension from the review tool counts at once
        if (!fresh || fresh.banned) { send(p, { t: 'error', message: 'This account is suspended.' }); return p.ws.close(); }
        p.account = fresh;
        if (!canRank(p)) return send(p, { t: 'error', message: 'Confirm your email to play ranked. Check your inbox, or resend the link from your account.' });
        if (activeRanked.has(Number(p.account.id))) return send(p, { t: 'error', message: 'Finish or rejoin your ranked match first.' });
        const r = await db.ratingRow(p.account.id, m.mode); p.rating = r ? { rating: r.rating, rd: r.rd } : { rating: NEW_PLAYER.rating, rd: NEW_PLAYER.rd };
        rankedQueues[m.mode].push(p); send(p, { t: 'queued', mode: m.mode, ranked: true, waiting: rankedQueues[m.mode].length, seats: MODES[m.mode].perTeam * 2 });
      } else { queues[m.mode].push(p); send(p, { t: 'queued', mode: m.mode, waiting: queues[m.mode].length, seats: MODES[m.mode].perTeam * 2 }); }
    }
    else if (m.t === 'private') {
      leaveAll(p); if (!p.account) { p.design = validDesign(m.design); p.loadout = normalizeLoadout(m.loadout); }
      const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (code.length < 4) return send(p, { t: 'error', message: 'A private code needs 4 to 8 letters or digits.' });
      let l = lobbies.get(code);
      if (!l) { l = { code, mode: ONLINE_MODES.includes(m.mode) ? m.mode : 'doubles', host: p, players: [] }; lobbies.set(code, l); }
      if (l.players.length >= MODES[l.mode].perTeam * 2) return send(p, { t: 'error', message: 'That private match is full.' });
      l.players.push(p); lobbyUpdate(l);
    }
    else if (m.t === 'startPrivate') { for (const [code, l] of lobbies) if (l.host === p) { lobbies.delete(code); openRoom(l.mode, l.players); } }
    else if (m.t === 'rejoin') {
      const back = p.account && activeRanked.get(Number(p.account.id));
      if (!back || !rooms.has(back.room.id)) return send(p, { t: 'error', message: 'That match has already ended.' });
      leaveAll(p); p.room = back.room; p.seat = -1; back.room.players.set(p.id, p);
      back.room.w.postMessage({ t: 'rejoin', room: back.room.id, pid: p.id, name: p.name, seat: back.seat });
    }
    else if (m.t === 'leave') { leaveAll(p); send(p, { t: 'left' }); }
    else if (p.room && p.seat >= 0) p.room.w.postMessage({ t: 'ctl', room: p.room.id, pid: p.id, msg: { t: String(m.t).slice(0, 16) } });
  });
  ws.on('close', () => { leaveAll(p); clients.delete(p.id); if (p.account && byAccount.get(Number(p.account.id)) === p) byAccount.delete(Number(p.account.id)); });
  ws.on('error', () => { });
});

// ranked matchmaking: the closest ratings first; the allowed gap widens the longer people wait
function matchRanked(mode) {
  const q = rankedQueues[mode], need = MODES[mode].perTeam * 2; if (q.length < need) return;
  const now = Date.now(), sorted = [...q].sort((a, b) => a.rating.rating - b.rating.rating);
  for (let i = 0; i + need <= sorted.length; i++) {
    const group = sorted.slice(i, i + need), spread = group[need - 1].rating.rating - group[0].rating.rating;
    const allowed = Math.min(...group.map(p => Math.min(800, 150 + 20 * (now - p.queued) / 1000)));
    if (spread > allowed) continue;
    for (const p of group) q.splice(q.indexOf(p), 1);
    // balance the teams: snake order by rating (best, then the next two to the other side...)
    const byR = [...group].sort((a, b) => b.rating.rating - a.rating.rating), blue = [], orange = [];
    byR.forEach((p, k) => ((k % 4 === 0 || k % 4 === 3) ? blue : orange).push(p));
    openRoom(mode, [...blue, ...orange], { ranked: true });
    return matchRanked(mode);
  }
}

let lastSecond = Date.now();
setInterval(() => {
  for (const p of clients.values()) p.msgs = 0;
  for (const mode of ONLINE_MODES) {
    const q = queues[mode], need = MODES[mode].perTeam * 2;
    while (q.length >= need) openRoom(mode, q.splice(0, need));
    if (q.length && Date.now() - q[0].queued > QUEUE_WAIT_MS) openRoom(mode, q.splice(0, q.length));
    for (const p of q) send(p, { t: 'queued', mode, waiting: q.length, seats: need, botsIn: Math.max(0, Math.ceil((QUEUE_WAIT_MS - (Date.now() - q[0].queued)) / 1000)) });
  }
  for (const mode of RANKED_MODES) { matchRanked(mode); for (const p of rankedQueues[mode]) send(p, { t: 'queued', mode, ranked: true, waiting: rankedQueues[mode].length, seats: MODES[mode].perTeam * 2, seconds: Math.round((Date.now() - p.queued) / 1000) }); }
}, 1000);

// health line every 30 s: players, rooms, and whether every match thread keeps its 120 Hz
setInterval(() => {
  const s = workers.map(w => w.stats || {});
  log(`players ${clients.size}, rooms ${rooms.size}; threads: ${s.map((x, i) => `#${i} ${x.rooms || 0} rooms ${Math.round((x.busyMs || 0) / 10)}% busy${x.behind ? ', ' + x.behind + ' late' : ''}`).join('; ')}`);
}, 30000).unref();
export const health = () => ({ players: clients.size, rooms: rooms.size, threads: workers.map(w => ({ ...w.stats })) });

await loadFiles();
http.listen(PORT, () => log(`car soccer server on http://localhost:${PORT}  (WebSocket at /ws)`));
const stop = async () => { log('shutting down'); wss.close(); http.close(); for (const w of workers) await w.terminate(); if (db) await db.close(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
