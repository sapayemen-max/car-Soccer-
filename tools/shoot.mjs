import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = '/home/claude/arena';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.glb': 'model/gltf-binary', '.json': 'application/json' };
const srv = createServer((req, res) => { const p = join(root, decodeURIComponent(req.url.split('?')[0].split('#')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } const b = readFileSync(p); res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream', 'content-length': b.length }); res.end(b); }).listen(8791);
const views = (process.env.VIEWS || 'garage,broadcast,kickoff,goal,stadium,car0').split(',');
const W = +(process.env.W || 1280), H = +(process.env.H || 720);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const logs = []; page.on('response', r => { if (r.status() >= 400) logs.push('HTTP ' + r.status() + ' ' + r.url()); }); page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(m.type() + ': ' + m.text().slice(0, 200)); }); page.on('pageerror', e => logs.push('PAGEERROR ' + e.message));
const t0 = Date.now();
await page.goto('http://localhost:8791/local.html#garage');
await page.waitForFunction(() => window.__arena && document.getElementById('busy').style.display === 'none' && document.getElementById('name').textContent, null, { timeout: 120000 });
console.log('garage ready', ((Date.now() - t0) / 1000).toFixed(1) + 's');
const snap = async (name) => { await page.evaluate(() => { window.__arena.pause(true); for (let i = 0; i < 4; i++) window.__arena.frame(0.05); }); await page.screenshot({ path: `${root}/shots/${name}.jpg`, quality: 82 }); const st = await page.evaluate(() => window.__arena.stats()); console.log(name, JSON.stringify(st)); };
if (views.includes('garage')) await snap('garage');
const arenaViews = views.filter(v => v !== 'garage');
if (arenaViews.length) {
  const t1 = Date.now();
  await page.evaluate(() => { window.__arena.pause(false); window.__arena.setMode('arena'); });
  await page.waitForFunction(() => window.__arena.arenaCars.length === 4 && document.getElementById('busy').style.display === 'none', null, { timeout: 300000 });
  console.log('arena ready', ((Date.now() - t1) / 1000).toFixed(1) + 's');
  for (const v of arenaViews) {
    await page.evaluate(v => { const A = window.__arena; A.pause(true); if (v.startsWith('car')) { A.pickCar(+v.slice(3)); } else A.flyTo(...A.CAMS[v], 0.01); for (let i = 0; i < 40; i++) A.frame(0.05); }, v);
    await snap(v);
  }
}
console.log(logs.length ? logs.slice(0, 30).join('\n') : 'no console errors');
await browser.close(); srv.close();
