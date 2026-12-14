// tools/test-accounts.mjs: Phase 8 end to end against a real Postgres and the real server process.
// The done-when path: two players sign up, confirm their email, set a loadout, play a ranked 1v1, and see their
// ratings change. Around it: the account API's protections (bad input, brute force, forged requests, other people's
// data) and the anti-cheat record (the match re-simulates to the same result from its stored inputs).
// Needs the dev dependency embedded-postgres (npm install). PORT default 8123, RANKED_MINUTES default 0.5.
import EmbeddedPostgres from 'embedded-postgres';
import { spawn, execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import WebSocket from 'ws';
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { parseArenaGLB } from '../sim.js';
import { NetClient } from '../netclient.js';
import { Bot } from '../bots.js';

const PORT = +(process.env.PORT || 8123), PGPORT = 5439, base = `http://localhost:${PORT}`, dir = '/tmp/carsoccer-pg-test';
let pass = 0, fail = 0; const check = (ok, what, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${extra ? ' (' + extra + ')' : ''}`); };
rmSync(dir, { recursive: true, force: true });
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'game', password: 'test-pw', port: PGPORT, persistent: false, onLog: () => { }, onError: () => { } });
await pg.initialise(); await pg.start(); await pg.createDatabase('carsoccer');
const DATABASE_URL = `postgres://game:test-pw@localhost:${PGPORT}/carsoccer`;
const serverLog = [];
const srv = spawn(process.execPath, ['server/server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, PORT: String(PORT), DATABASE_URL, RANKED_MINUTES: process.env.RANKED_MINUTES || '0.5', WORKERS: '2', REQUIRE_VERIFIED: '1', QUEUE_WAIT_MS: '2000' } });
srv.stdout.on('data', d => serverLog.push(...String(d).split('\n'))); srv.stderr.on('data', d => serverLog.push(...String(d).split('\n')));
const cleanup = async () => { srv.kill(); await new Promise(r => setTimeout(r, 300)); await pg.stop(); };
try {
  for (let i = 0; i < 100 && !serverLog.some(l => l.includes('car soccer server on')); i++) await new Promise(r => setTimeout(r, 200));
  check(serverLog.some(l => l.includes('migration 2 applied')), 'database created and migrated by the server');

  // ---- a tiny browser: a cookie jar per player ----
  const jar = () => ({ cookie: '' });
  async function call(who, method, path, body, headers = {}) {
    const r = await fetch(base + path, { method, redirect: 'manual', headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(who && who.cookie ? { cookie: who.cookie } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (who && set) who.cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    let data = null; try { data = await r.json(); } catch (e) { }
    return { status: r.status, data, headers: r.headers };
  }
  const mailLink = (to, kind) => { const i = serverLog.findLastIndex(l => l.includes(`[mail to ${to}]`)); const l = serverLog.slice(i).find(x => x.includes(kind)); return l && l.trim(); };

  // ---- sign up: input checks ----
  const A = jar(), B = jar(), X = jar();
  check((await call(X, 'POST', '/api/signup', { email: 'not-an-email', password: 'long enough pass 1', name: 'Xx' })).status === 400, 'signup rejects a bad email');
  check((await call(X, 'POST', '/api/signup', { email: 'x@example.com', password: 'short', name: 'Xx' })).status === 400, 'signup rejects a short password');
  check((await call(X, 'POST', '/api/signup', { email: 'x@example.com', password: 'password123', name: 'Xx' })).status === 400, 'signup rejects a common password');
  check((await call(X, 'POST', '/api/signup', { email: "x'; drop table accounts; --@example.com", password: 'quite a long pass 9', name: 'Xx' })).status === 400, 'signup rejects SQL in the email');
  let r = await call(A, 'POST', '/api/signup', { email: 'ada@example.com', password: 'correct horse battery', name: 'Ada<script>' });
  check(r.status === 201 && r.data.account.name === 'Adascript', 'Ada signs up; markup stripped from her name', r.data && r.data.account && r.data.account.name);
  check(/HttpOnly/.test(r.headers.get('set-cookie')) && /SameSite=Lax/.test(r.headers.get('set-cookie')), 'session cookie is HttpOnly and SameSite');
  check(!r.data.account.verified && !r.data.account.canRank, 'a new account cannot play ranked before confirming its email');
  r = await call(B, 'POST', '/api/signup', { email: 'bo@example.com', password: 'another long secret', name: 'Bo' });
  check(r.status === 201, 'Bo signs up');
  check((await call(X, 'POST', '/api/signup', { email: 'ADA@example.com', password: 'correct horse battery', name: 'Copy' })).status === 409, 'the same email in other letter case cannot sign up twice');

  // ---- forged and malformed requests ----
  check((await call(A, 'POST', '/api/name', 'name=Hacked', { 'content-type': 'application/x-www-form-urlencoded' })).status === 403, 'a form post from another site is refused (CSRF)');
  check((await call(A, 'POST', '/api/name', { name: 'Hacked' }, { origin: 'https://evil.example' })).status === 403, 'a JSON request from another origin is refused');
  check((await call(A, 'POST', '/api/name', '{bad json')).status === 400, 'malformed JSON is a 400, not a crash');
  check((await call(A, 'POST', '/api/name', { name: 'x'.repeat(20000) })).status === 413, 'an oversized body is refused');
  check((await call(null, 'PUT', '/api/loadout', { design: 1, loadout: {} })).status === 401, 'saving a loadout needs a login');
  check((await call(null, 'GET', '/api/me')).data.account === null, 'no cookie, no account');
  check((await call({ cookie: 'cs_session=' + 'A'.repeat(43) }, 'GET', '/api/me')).data.account === null, 'a guessed session token does not log in');

  // ---- email confirmation ----
  let link = mailLink('ada@example.com', '/api/verify?token=');
  check(!!link, 'confirmation link sent to Ada (written to the server log without a mail service)');
  r = await call(null, 'GET', '/api/verify?token=wrong'); check(r.status === 302 && r.headers.get('location').includes('verified=0'), 'a wrong confirmation token does nothing');
  r = await call(null, 'GET', new URL(link).pathname + new URL(link).search); check(r.status === 302 && r.headers.get('location').includes('verified=1'), 'Ada confirms her email');
  r = await call(null, 'GET', new URL(link).pathname + new URL(link).search); check(r.headers.get('location').includes('verified=0'), 'a confirmation link works only once');
  link = mailLink('bo@example.com', '/api/verify?token='); await call(null, 'GET', new URL(link).pathname + new URL(link).search);
  check((await call(A, 'GET', '/api/me')).data.account.canRank, 'Ada can now play ranked');

  // ---- log in, brute force ----
  const A2 = jar();
  check((await call(A2, 'POST', '/api/login', { email: 'ada@example.com', password: 'wrong password!!' })).status === 401, 'a wrong password is refused');
  check((await call(A2, 'POST', '/api/login', { email: 'nobody@example.com', password: 'wrong password!!' })).data.error === (await call(A2, 'POST', '/api/login', { email: 'ada@example.com', password: 'wrong password!!' })).data.error, 'unknown email and wrong password give the same answer');
  let statuses = []; for (let i = 0; i < 8; i++) statuses.push((await call(A2, 'POST', '/api/login', { email: 'ada@example.com', password: 'guess ' + i + ' guess' })).status);
  check(statuses.includes(429), 'password guessing is slowed down after a few tries', statuses.join(','));
  check((await call(A2, 'POST', '/api/login', { email: 'ada@example.com', password: 'correct horse battery' })).status === 429, 'even the right password waits out the lockout');

  // ---- loadout ----
  r = await call(A, 'PUT', '/api/loadout', { design: 2, loadout: { paint: 3, accent: 4, caliper: 3, boost: 5, rim: 'gold', number: 23 } });
  check(r.status === 200 && r.data.loadout.rim === 'gold' && r.data.loadout.number === 23, 'Ada saves a loadout: Bastion, paint 3, gold rims, number 23');
  r = await call(B, 'PUT', '/api/loadout', { design: 77, loadout: { paint: 99, rim: 'diamond"><img>', number: -5, admin: true, __proto__: { x: 1 } } });
  check(r.status === 200 && r.data.design === 0 && r.data.loadout.paint === 0 && r.data.loadout.rim === 'stock' && r.data.loadout.number === -1 && !('admin' in r.data.loadout), 'out-of-range loadout values fall back to the defaults', JSON.stringify(r.data));
  const me = (await call(A, 'GET', '/api/me')).data; check(me.account.design === 2 && me.account.loadout.paint === 3, 'the loadout is stored with the account');

  // ---- ranked 1v1 between Ada and Bo over real WebSockets ----
  await RAPIER.init();
  const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url)), arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
  function connect(who, name, opts = {}) {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { ...(who.cookie ? { cookie: who.cookie } : {}), ...(opts.origin ? { origin: opts.origin } : {}) } }); ws.binaryType = 'arraybuffer';
    const pl = { name, ws, msgs: [], client: null, bot: null };
    ws.on('message', (d, bin) => {
      if (bin) { pl.client && pl.client.onBinary(d instanceof ArrayBuffer ? d : new Uint8Array(d).buffer); return; }
      const m = JSON.parse(String(d)); pl.msgs.push(m);
      if (m.t === 'start') { pl.start = m; pl.client = new NetClient(RAPIER, arena, m, b => ws.send(b)); pl.bot = new Bot(m.seat); }
      if (m.t === 'events') pl.client && pl.client.onControl(m);
    });
    return new Promise(res => ws.on('open', () => res(pl)));
  }
  const waitFor = (pl, t, ms = 20000) => new Promise((res, rej) => { const t0 = Date.now(), iv = setInterval(() => { const m = pl.msgs.find(x => x.t === t); if (m) { clearInterval(iv); res(m); } else if (Date.now() - t0 > ms) { clearInterval(iv); rej(new Error(`${pl.name}: no '${t}' within ${ms} ms; got ${pl.msgs.map(x => x.t).join(',')}`)); } }, 20); });

  const guest = await connect(jar(), 'Guest'); await waitFor(guest, 'welcome');
  guest.ws.send(JSON.stringify({ t: 'queue', mode: 'duel', ranked: true }));
  check((await waitFor(guest, 'error')).message.includes('Log in'), 'a guest cannot queue for ranked'); guest.ws.close();
  const forged = await connect(A, 'Forged', { origin: 'https://evil.example' }); const fw = await waitFor(forged, 'welcome');
  check(fw.account === null, "a page on another site cannot use Ada's login over WebSocket"); forged.ws.close();

  const pa = await connect(A, 'Ada'), pb = await connect(B, 'Bo');
  const wa = await waitFor(pa, 'welcome'); check(wa.account && wa.account.name === 'Adascript' && wa.account.canRank, 'the game connection knows Ada from her session cookie');
  await waitFor(pb, 'welcome');
  pa.ws.send(JSON.stringify({ t: 'queue', mode: 'duel', ranked: true })); pb.ws.send(JSON.stringify({ t: 'queue', mode: 'duel', ranked: true }));
  const sa = await waitFor(pa, 'start'), sb = await waitFor(pb, 'start');
  check(sa.ranked && sa.seats.every(s => s.human) && sa.seats.length === 2, 'they are matched into a ranked 1v1 with no bots');
  const adaSeat = sb.seats[sa.seat];
  check(adaSeat.design === 2 && adaSeat.loadout.rim === 'gold' && adaSeat.loadout.number === 23, "Bo's game shows Ada's car and loadout", JSON.stringify(adaSeat));
  const rk = await waitFor(pa, 'ranked'); const matchId = rk.match;
  // play: each client drives with the practice bot through the real prediction and rollback client
  let last = Date.now(); const t0 = Date.now(); let dropped = false, rejoined = null;
  await new Promise(res => { const iv = setInterval(async () => {
    const now = Date.now(), dt = (now - last) / 1000; last = now;
    for (const p of [pa, pb]) if (p.client && p.ws.readyState === 1) p.client.update(dt, p.bot.input(p.client.sim));
    // Bo's connection drops 8 s in; he reconnects and takes his seat back
    if (!dropped && now - t0 > 8000) { dropped = true; pb.ws.close(); setTimeout(async () => { const nb = await connect(B, 'Bo'); const w = await waitFor(nb, 'welcome'); rejoined = { offer: w.rejoin }; nb.ws.send(JSON.stringify({ t: 'rejoin' })); const st = await waitFor(nb, 'start'); rejoined.start = st; Object.assign(pb, { ws: nb.ws, msgs: nb.msgs, client: nb.client || null }); const iv2 = setInterval(() => { if (nb.client) { pb.client = nb.client; pb.bot = new Bot(st.seat); clearInterval(iv2); } }, 10); nb.ws.on('message', (d, bin) => { if (!bin) { const m = JSON.parse(String(d)); if (m.t === 'rating') pb.msgs.push(m); } }); }, 1500); }
    if (pa.msgs.some(m => m.t === 'rating') && pb.msgs.some(m => m.t === 'rating')) { clearInterval(iv); res(); }
    if (now - t0 > 240000) { clearInterval(iv); res(); }
  }, 16); });
  check(rejoined && rejoined.offer && rejoined.offer.mode === 'duel', 'after a dropped connection, Bo is offered his ranked match back');
  check(rejoined && rejoined.start && rejoined.start.rejoined && rejoined.start.seat === sb.seat, 'Bo rejoins in his own seat');
  const ra = pa.msgs.find(m => m.t === 'rating'), rb = pb.msgs.find(m => m.t === 'rating');
  check(!!ra && !!rb, 'both players get a rating result when the match ends', ra && rb ? `Ada ${ra.before}->${ra.after}, Bo ${rb.before}->${rb.after}` : 'missing');
  if (ra && rb) {
    check(ra.change !== 0 && rb.change !== 0, 'both ratings changed');
    check(ra.result === 0.5 ? rb.result === 0.5 : ra.result + rb.result === 1, 'one won and one lost (or both drew)', `Ada ${ra.result}, Bo ${rb.result}`);
  }
  const meA = (await call(A, 'GET', '/api/me')).data;
  check(meA.ratings.duel && meA.ratings.duel.games === 1 && meA.recent.length === 1 && meA.recent[0].id === matchId, 'Ada sees her new rating and the match in her history', JSON.stringify(meA.ratings.duel));
  check(!rb || !(serverLog.join('\n').includes('flags left')), 'the rejoin cleared the "left" flag, so Bo is not counted as a leaver');

  // ---- reports and other people's data ----
  const boSeat = sb.seat;
  r = await call(A, 'POST', '/api/report', { match: matchId, seat: boSeat, reason: 'afk', note: 'stood still' }); check(r.status === 200 && !r.data.duplicate, 'Ada reports Bo from their match');
  r = await call(A, 'POST', '/api/report', { match: matchId, seat: boSeat, reason: 'afk' }); check(r.data.duplicate, 'a second report of the same player in the same match is not counted again');
  check((await call(A, 'POST', '/api/report', { match: matchId, seat: sa.seat, reason: 'afk' })).status === 400, 'no reporting yourself');
  const C = jar(); await call(C, 'POST', '/api/signup', { email: 'cy@example.com', password: 'third long password', name: 'Cy' });
  check((await call(C, 'POST', '/api/report', { match: matchId, seat: boSeat, reason: 'cheating' })).status === 404, "someone who wasn't in the match cannot report from it");
  check((await call(C, 'POST', '/api/report', { match: "1 or 1=1", seat: 0, reason: 'cheating' })).status === 400, 'a SQL-looking match id is refused');
  check((await call(null, 'GET', '/api/leaderboard?mode=duel')).status === 200, 'the leaderboard is public (provisional players stay off it)');

  // ---- anti-cheat record: the match re-simulates to the same result ----
  const out = execFileSync(process.execPath, ['tools/review.mjs', 'match', String(matchId)], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, DATABASE_URL } }).toString();
  console.log(out.trim().split('\n').map(l => '     ' + l).join('\n'));
  check(/-> verified/.test(out), 'the review tool re-simulates the ranked match from its stored inputs to the same score and state');
  const rep = execFileSync(process.execPath, ['tools/review.mjs', 'reports'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, DATABASE_URL } }).toString();
  check(/reported Bo/.test(rep), 'the report reaches the review queue');

  // ---- password reset logs every other device out ----
  r = await call(null, 'POST', '/api/reset/request', { email: 'nobody@example.com' }); const r2 = await call(null, 'POST', '/api/reset/request', { email: 'ada@example.com' });
  check(r.data.message === r2.data.message, 'a reset request answers the same whether or not the email has an account');
  await new Promise(res => setTimeout(res, 300));
  link = mailLink('ada@example.com', '#reset='); const token = link && link.split('#reset=')[1];
  check(!!token, 'reset link sent');
  check((await call(jar(), 'POST', '/api/reset', { token, password: 'short' })).status === 400, 'a weak new password is refused');
  const A3 = jar(); r = await call(A3, 'POST', '/api/reset', { token, password: 'a brand new long password' });
  check(r.status === 200, 'the link still works after that refusal, and sets the new password');
  check((await call(jar(), 'POST', '/api/reset', { token, password: 'yet another long password' })).status === 400, 'a reset link works only once');
  check((await call(A, 'GET', '/api/me')).data.account === null, "Ada's old session is logged out after the reset");
  check((await call(A3, 'GET', '/api/me')).data.account.name === 'Adascript', 'and the reset browser is logged in');
  // privacy: a player can download and delete their own data
  r = await call(B, 'GET', '/api/account/export'); check(r.status === 200 && r.data.account.email === 'bo@example.com' && r.data.matches.length === 1 && !('pass_hash' in r.data.account), 'Bo downloads his data (no password hash in it)');
  check((await call(B, 'POST', '/api/account/delete', { password: 'not my password' })).status === 401, 'deleting an account needs its password');
  r = await call(B, 'POST', '/api/account/delete', { password: 'another long secret' }); check(r.status === 200, 'Bo deletes his account');
  check((await call(B, 'GET', '/api/me')).data.account === null && (await call(jar(), 'POST', '/api/login', { email: 'bo@example.com', password: 'another long secret' })).status === 401, 'his session and login are gone');
  const m2 = (await call(A3, 'GET', '/api/me')).data.recent[0]; check(m2 && m2.id === matchId, "Ada's match history keeps the match after Bo's deletion");
  for (const p of [pa, pb]) try { p.ws.close(); } catch (e) { }
  const errors = serverLog.filter(l => /api error|failed:|Error/.test(l)); check(!errors.length, 'no errors in the server log', errors.slice(0, 3).join(' | '));
} catch (e) { fail++; console.log('FAIL', e.stack || e.message); console.log(serverLog.slice(-30).join('\n')); }
finally { await cleanup(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
