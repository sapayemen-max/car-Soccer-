// tools/test-accounts-page.mjs: the Phase 8 screens in a real browser against the real server and a real Postgres:
// the garage loadout editor, creating an account, confirming the email, a ranked 1v1 between two browsers, the
// rating on the results screen, and a report. Screenshots go to shots/.
// A small dev server serves local.html (libraries from node_modules) and passes /api and /ws on to the game server.
import EmbeddedPostgres from 'embedded-postgres';
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { readFileSync, existsSync, statSync, rmSync, mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import WebSocket from 'ws';
import * as RAPIER from '@dimforge/rapier3d-compat';
import { parseArenaGLB } from '../sim.js';
import { NetClient } from '../netclient.js';
import { Bot } from '../bots.js';
const root = new URL('..', import.meta.url).pathname, GAME = 8124, DEV = 8797, PG = 5441, dir = '/tmp/carsoccer-pg-page';
import { appendFileSync, writeFileSync } from 'node:fs'; writeFileSync('/tmp/p8page.log', '');
let pass = 0, fail = 0; const check = (ok, what, extra = '') => { ok ? pass++ : fail++; appendFileSync('/tmp/p8page.log', `${ok ? 'ok  ' : 'FAIL'} ${what}${extra !== '' ? ' (' + extra + ')' : ''}\n`); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${extra !== '' ? ' (' + extra + ')' : ''}`); };
rmSync(dir, { recursive: true, force: true }); mkdirSync(join(root, 'shots'), { recursive: true });
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'game', password: 'pw', port: PG, persistent: false, onLog: () => { }, onError: () => { } });
await pg.initialise(); await pg.start(); await pg.createDatabase('carsoccer');
const log = [];
const srv = spawn(process.execPath, ['server/server.js'], { cwd: root, env: { ...process.env, PORT: String(GAME), DATABASE_URL: `postgres://game:pw@localhost:${PG}/carsoccer`, RANKED_MINUTES: '0.3', WORKERS: '1', REQUIRE_VERIFIED: '1' } });
srv.stdout.on('data', d => log.push(...String(d).split('\n'))); srv.stderr.on('data', d => log.push(...String(d).split('\n')));
for (let i = 0; i < 100 && !log.some(l => l.includes('car soccer server on')); i++) await new Promise(r => setTimeout(r, 200));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm' };
const dev = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  if (path.startsWith('/api/')) { const fw = request({ port: GAME, path: req.url, method: req.method, headers: { ...req.headers, host: `localhost:${DEV}` } }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }); req.pipe(fw); return; }
  const p = join(root, path === '/' ? 'local.html' : path); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(readFileSync(p));
}).listen(DEV);
dev.on('upgrade', (req, sock, head) => { const up = connect(GAME, 'localhost', () => { up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n'); up.write(head); sock.pipe(up).pipe(sock); }); up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy()); });

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
async function openPage(name, viewport = { width: 1280, height: 760 }, ctx = null, br = browser) {
  ctx ||= await br.newContext({ viewport }); const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`)); page.on('console', m => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) errors.push(`${name}: ${m.text().slice(0, 200)}`); });
  return page;
}
let wsB = null, driveB = null;
const shot = (page, n) => page.screenshot({ path: join(root, 'shots', n + '.jpg'), quality: 82 });
const mailLink = (to, kind) => { const i = log.findLastIndex(l => l.includes(`[mail to ${to}]`)); const l = i >= 0 && log.slice(i).find(x => x.includes(kind)); return l && l.trim(); };
try {
  const A = await openPage('Ada');
  await A.goto(`http://localhost:${DEV}/local.html#garage`);
  await A.waitForFunction(() => window.__arena && window.__arena.garageCar, null, { timeout: 300000 });
  check(await A.isVisible('#custom'), 'the garage shows the loadout editor');
  await A.click('#cPaint button:nth-child(4)'); await A.click('#cAccent button:nth-child(6)'); await A.click('#cBoost button:nth-child(8)'); // child 1 is the Team chip: green and purple
  await A.click('#cRim button:nth-child(3)'); await A.fill('#cNum', '23'); await A.press('#cNum', 'Tab');
  await A.waitForFunction(() => { const c = window.__arena.garageCar; let rim = null; c.traverse(o => { if (o.isMesh && o.material.name === 'Rim') rim = '#' + o.material.color.getHexString(); }); return rim === '#c9a23a'; }, null, { timeout: 60000 });
  const look = await A.evaluate(() => { const c = window.__arena.garageCar, m = {}; c.traverse(o => { if (o.isMesh && ['Rim', 'Accent', 'Paint_Secondary'].includes(o.material.name)) m[o.material.name] = '#' + o.material.color.getHexString(); }); return { mats: m, loadout: window.__arena.MY.loadout, saved: JSON.parse(localStorage.getItem('carsoccer.loadout')) }; });
  check(look.mats.Rim === '#c9a23a' && look.mats.Accent === '#3ad16b', 'the garage car is rebuilt with gold rims and the green accent', JSON.stringify(look.mats));
  check(look.saved.number === 23 && look.saved.rim === 'gold' && look.saved.paint === 3, 'the loadout is kept in this browser', JSON.stringify(look.saved));
  await A.evaluate(() => { window.__arena.pause(true); window.__arena.frame(0); }); await shot(A, 'p8_garage_custom'); await A.evaluate(() => window.__arena.pause(false));

  // account: create one from the Online menu
  await A.evaluate(() => window.__arena.setMode('drive'));
  await A.waitForFunction(() => window.__arena.drive.match && !document.getElementById('menu').hidden, null, { timeout: 300000 });
  check(await A.isVisible('#acct'), 'the Online menu offers an account on a server with accounts');
  await A.click('#aTabUp'); await A.fill('#aEmail', 'ada@example.com'); await A.fill('#aPass', 'correct horse battery'); await A.fill('#aName', 'Ada');
  await A.click('#aGo'); await A.waitForFunction(() => !document.getElementById('acctIn').hidden, null, { timeout: 20000 });
  check((await A.textContent('#aMsg')).includes('confirmation link'), 'signing up logs in and asks to confirm the email', await A.textContent('#aMsg'));
  check(await A.isDisabled('#rankedList button:first-child'), 'ranked stays closed until the email is confirmed');
  await new Promise(r => setTimeout(r, 1500));
  const me0 = await A.evaluate(async () => (await (await fetch('api/me')).json()).account);
  check(me0.loadout.rim === 'gold' && me0.loadout.number === 23, "the browser's loadout moved to the new account", JSON.stringify(me0.loadout));
  await shot(A, 'p8_account_new');
  const link = mailLink('ada@example.com', '/api/verify?token='); const u = new URL(link);
  await A.goto(`http://localhost:${DEV}${u.pathname}${u.search}`);
  await A.waitForFunction(() => { const f = document.getElementById('feed'); if (f && /Email confirmed/.test(f.textContent)) window.__sawConfirm = true; return window.__sawConfirm; }, null, { timeout: 300000, polling: 100 }).catch(() => { });
  check(await A.evaluate(() => !!window.__sawConfirm), 'the confirmation link opens the game and says ranked is open');
  await A.evaluate(() => window.__arena.setMode('drive')); await A.waitForFunction(() => window.__arena.drive.match && !document.getElementById('menu').hidden && !document.getElementById('acctIn').hidden, null, { timeout: 300000 });
  check(!(await A.isDisabled('#rankedList button:first-child')), 'Ranked 1v1 is open');

  // a second player: a Node client (real API, real WebSocket, the game's own prediction client), so only Ada needs a browser
  const jarB = { cookie: '' };
  const callB = async (method, path, body) => { const r = await fetch(`http://localhost:${GAME}${path}`, { method, redirect: 'manual', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(jarB.cookie ? { cookie: jarB.cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }); const set = r.headers.get('set-cookie'); if (set) jarB.cookie = set.split(';')[0]; let d = null; try { d = await r.json(); } catch (e) { } return { status: r.status, data: d }; };
  await callB('POST', '/api/signup', { email: 'bo@example.com', password: 'another long secret', name: 'Bo' });
  const lb = new URL(mailLink('bo@example.com', '/api/verify?token=')); await callB('GET', lb.pathname + lb.search);
  await callB('PUT', '/api/loadout', { design: 3, loadout: { paint: 5, accent: 0, caliper: 7, boost: 3, rim: 'black', number: 7 } });
  await RAPIER.init();
  const glb = readFileSync(join(root, 'meridian-dome.glb')), arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
  const bo = { msgs: [], client: null, bot: null };
  wsB = new WebSocket(`ws://localhost:${GAME}/ws`, { headers: { cookie: jarB.cookie } }); wsB.binaryType = 'arraybuffer';
  wsB.on('message', (d, bin) => { if (bin) { bo.client && bo.client.onBinary(d instanceof ArrayBuffer ? d : new Uint8Array(d).buffer); return; } const m = JSON.parse(String(d)); bo.msgs.push(m); if (m.t === 'start') { bo.client = new NetClient(RAPIER, arena, m, b => wsB.send(b)); bo.bot = new Bot(m.seat); } if (m.t === 'events') bo.client && bo.client.onControl(m); if (m.t === 'welcome') wsB.send(JSON.stringify({ t: 'queue', mode: 'duel', ranked: true })); });
  let lastB = Date.now(); driveB = setInterval(() => { const now = Date.now(), dt = (now - lastB) / 1000; lastB = now; if (bo.client) bo.client.update(dt, bo.bot.input(bo.client.sim)); }, 16);
  await new Promise(r => setTimeout(r, 1500));
  await A.click('#rankedList button:first-child');
  const A2 = A;
  await A2.waitForFunction(() => window.__arena.drive.DRIVE.net && window.__arena.drive.DRIVE.net.ranked, null, { timeout: 30000 });
  check(bo.msgs.some(m => m.t === 'start' && m.ranked), 'Ada (browser) and Bo (second client) are in the same ranked 1v1');
  const keys = await A2.evaluate(() => window.__arena.drive.DRIVE.cars.map(a => a.cacheKey));
  check(keys.some(k => k && k.endsWith('5.0.7.3.black.7')), "Ada's game draws Bo's car with his loadout", JSON.stringify(keys));
  await A2.waitForTimeout(6000); await A2.evaluate(() => { window.__arena.frame(1 / 60); }); await shot(A2, 'p8_ranked_play');
  await A2.waitForFunction(() => !document.getElementById('results').hidden && /rating 1500 →/.test(document.getElementById('resRating').textContent), null, { timeout: 180000 });
  const line = await A2.textContent('#resRating'); check(/Ranked 1v1: rating 1500 → \d+/.test(line), 'the results screen shows the rating change', line);
  check(await A2.isVisible('#resTable .rep'), 'the results screen offers to report the other player');
  await A2.click('#resTable .rep'); await A2.selectOption('#repReason', 'afk'); await shot(A2, 'p8_results_report'); await A2.click('#repSend');
  await A2.waitForFunction(() => /Report sent/.test(document.body.innerText), null, { timeout: 10000 }).catch(() => { });
  check(await A2.evaluate(() => /Report sent/.test(document.body.innerText)), 'the report is sent');
  await A2.click('#rModes'); await A2.waitForFunction(() => /Rating \d+/.test(document.getElementById('rankedList').innerText), null, { timeout: 10000 }).catch(() => { });
  check(/Rating \d+ \(provisional\)/.test(await A2.textContent('#rankedList')), 'the Ranked list shows the new (provisional) rating', (await A2.textContent('#rankedList button:first-child')).trim());
  await shot(A2, 'p8_account_rated');
  check(!errors.length, 'no page errors', errors.slice(0, 4).join(' | '));
} catch (e) { fail++; console.log('FAIL', e.message.split('\n')[0]); console.log(errors.slice(0, 5).join('\n')); console.log(log.slice(-15).join('\n')); }
clearInterval(driveB); try { wsB && wsB.close(); } catch (e) { }
await browser.close(); dev.close(); srv.kill(); await new Promise(r => setTimeout(r, 300)); await pg.stop();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
