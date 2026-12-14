import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http'; import { readFileSync, existsSync, statSync } from 'node:fs'; import { extname, join } from 'node:path';
const root = '/home/claude/arena';
const srv = createServer((q, r) => { const p = join(root, decodeURIComponent(q.url.split('?')[0].split('#')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript' }[extname(p)] || 'application/octet-stream' }); r.end(readFileSync(p)); }).listen(8797);
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await b.newPage({ viewport: { width: 400, height: 300 } });
await page.goto('http://localhost:8797/local.html#drive');
await page.waitForFunction(() => window.__arena && window.__arena.drive.match && !document.getElementById('menu').hidden, null, { timeout: 400000 });
await page.click('#modeList [data-mode="duel"]');
const r = await page.evaluate(() => { const D = window.__arena.drive, A = window.__arena, DR = D.DRIVE, out = [];
  const f = v => v ? [v.x, v.y, v.z].map(n => +n.toFixed(1)).join(',') : '-';
  for (let k = 0; k < 8; k++) { A.pause(true); A.frame(1 / 60); const a = DR.cars[DR.me]; out.push(`phase ${DR.match.phase} me ${DR.me} holder ${f(a.holder.position)} sim ${f(a.sim.body.translation())} cam ${f(A.camera.position)} N ${f(DR.N)} H ${f(DR.H)} acc ${DR.acc.toFixed(3)} camInit ${DR.camInit} contacts ${a.sim.contacts}`); D.simulate(0.5, { throttle: 1 }); }
  return out; });
console.log(r.join('\n')); await b.close(); srv.close();
