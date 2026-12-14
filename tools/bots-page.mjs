// tools/bots-page.mjs: the Play menu's Bots choice in a real browser: each level starts a match, bots move, no errors.
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = '/home/claude/arena';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary' };
const srv = createServer((req, res) => { const p = join(root, decodeURIComponent(req.url.split('?')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } const b = readFileSync(p); res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(b); }).listen(8795);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const logs = []; page.on('console', m => { if (m.type() === 'error') logs.push('error: ' + m.text().slice(0, 300)); }); page.on('pageerror', e => logs.push('PAGEERROR ' + e.message));
await page.goto('http://localhost:8795/local.html#drive');
try { await page.waitForFunction(() => window.__arena && window.__arena.drive.match && !document.getElementById('menu').hidden, null, { timeout: 120000 }); } catch (e) { console.log('not ready:', await page.evaluate(() => ({ arena: !!window.__arena, match: !!(window.__arena && window.__arena.drive.match), menu: document.getElementById('menu') && !document.getElementById('menu').hidden, hash: location.hash }))); console.log(logs.join('\n')); process.exit(1); }
console.log('options:', await page.$$eval('#mBots option', o => o.map(x => x.value).join(', ')), '| selected:', await page.$eval('#mBots', s => s.value));
for (const [level, mode] of [['rookie', 'duel'], ['allstar', 'doubles'], ['learned', 'duel'], ['learned', 'standard']]) {
  if (await page.$eval('#menu', m => m.hidden)) { await page.evaluate(() => window.__arena.drive.togglePause()); await page.waitForFunction(() => !document.getElementById('menu').hidden, null, { timeout: 10000 }); }
  await page.selectOption('#mBots', level);
  if (level === 'learned') await page.waitForFunction(() => !document.getElementById('mBotsNote').hidden, null, { timeout: 20000 });
  const note = await page.$eval('#mBotsNote', n => n.hidden ? '' : n.textContent);
  await page.click(`#modeList [data-mode="${mode}"]`);
  const r = await page.evaluate(() => { const D = window.__arena.drive; D.simulate(4, {}); const s = D.sim;
    const before = s.cars.map(c => { const p = c.body.translation(); return [p.x, p.z]; }); D.simulate(8, {});
    return { bots: D.DRIVE.bots.map(b => b ? b.constructor.name + (b.skillName ? ':' + b.skillName : '') : 'you').join(' '),
      moved: s.cars.map((c, i) => { const p = c.body.translation(); return Math.hypot(p.x - before[i][0], p.z - before[i][1]).toFixed(0); }).join(' '),
      phase: D.match.phase, score: D.match.score.blue + '-' + D.match.score.orange }; });
  console.log(`${level} ${mode}: ${JSON.stringify(r)}${note ? ' | note: ' + note : ''}`);
}
console.log('saved setting:', await page.evaluate(() => JSON.parse(localStorage.getItem('carsoccer.settings')).bots));
console.log(logs.length ? logs.join('\n') : 'no page errors');
await browser.close(); srv.close();
