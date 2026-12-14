// tools/test-pwa.mjs: the installable app. A game server (no database) behind a small dev server that serves the
// local page; checks the manifest, that the service worker installs and caches the game, and that a reload with the
// network cut still opens the game from the cache.
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = new URL('..', import.meta.url).pathname, GAME = 8150, DEV = 8805;
let pass = 0, fail = 0; const check = (ok, what, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${extra !== '' ? ' (' + extra + ')' : ''}`); };
const srv = spawn(process.execPath, ['server/server.js'], { cwd: root, env: { ...process.env, PORT: String(GAME), WORKERS: '1' } }); const log = []; srv.stdout.on('data', d => log.push(String(d)));
for (let i = 0; i < 100 && !log.join('').includes('car soccer server on'); i++) await new Promise(r => setTimeout(r, 200));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const dev = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  if (path.startsWith('/api/')) { const fw = request({ port: GAME, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }); req.pipe(fw); return; }
  const p = join(root, path === '/' || path === '/index.html' ? 'local.html' : path); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(readFileSync(p));
}).listen(DEV);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 900, height: 560 } }), page = await ctx.newPage();
const errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
try {
  await page.goto(`http://localhost:${DEV}/#garage`);
  await page.waitForFunction(() => window.__arena && window.__arena.garageCar, null, { timeout: 300000 });
  const man = await page.evaluate(async () => { const l = document.querySelector('link[rel=manifest]'); if (!l) return null; return (await fetch(l.href)).json(); });
  check(man && man.name === 'Car Soccer' && man.icons.length === 3 && man.display === 'fullscreen', 'the page links a valid app manifest', man && man.name);
  const sw = await page.evaluate(async () => { const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 60000))]); if (!reg) return null; await new Promise(r => setTimeout(r, 3000)); const keys = await caches.keys(); const c = await caches.open(keys[0]); return { scope: reg.scope, cache: keys[0], files: (await c.keys()).length }; });
  check(sw && sw.files >= 15, 'the service worker installs and keeps the game files', JSON.stringify(sw));
  await page.evaluate(async () => { await window.__arena.setMode('arena'); await new Promise(r => setTimeout(r, 1000)); }); // loads the map
  await page.waitForFunction(() => window.__arena.map, null, { timeout: 300000 });
  const kept = await page.evaluate(async () => { navigator.serviceWorker.controller; const reg = await navigator.serviceWorker.ready; await new Promise(r => setTimeout(r, 8000)); /* the page tells the worker what to keep (see index.html) */ const c = await caches.open((await caches.keys())[0]); return (await c.keys()).length; });
  check(kept > 30, 'the libraries and map the page loaded are kept as well', kept + ' files');
  await ctx.setOffline(true);
  await page.reload(); await page.waitForFunction(() => window.__arena && window.__arena.garageCar, null, { timeout: 300000 }).catch(() => { });
  check(await page.evaluate(() => !!(window.__arena && window.__arena.garageCar)), 'with the network off, the game still opens (from the saved copy)');
  await page.evaluate(() => window.__arena.setMode('drive'));
  await page.waitForFunction(() => window.__arena.drive.match && !document.getElementById('menu').hidden, null, { timeout: 300000 }).catch(() => { });
  const st = await page.evaluate(() => ({ match: !!window.__arena.drive.match, busy: (document.getElementById('busy') || {}).textContent, err: (document.getElementById('err') || {}).textContent }));
  check(st.match, 'and offline play against bots starts (map and physics from the saved copy)', st.match ? '' : JSON.stringify(st) + ' ' + errs.slice(-4).join(' | '));
} catch (e) { fail++; console.log('FAIL', e.message.split('\n')[0]); }
await browser.close(); dev.close(); srv.kill();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
