import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { readFileSync, existsSync } from 'node:fs';
const root = '/home/claude/arena', base = 'http://localhost:' + (process.env.PORT || 8095);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const logs = [];
async function player(name, w, h, go) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  await page.route('https://cdn.jsdelivr.net/npm/**', route => { const u = new URL(route.request().url()), m = u.pathname.match(/^\/npm\/(three|@dimforge\/rapier3d-compat)@[^/]+\/(.*)$/); const f = m && `${root}/node_modules/${m[1]}/${m[2]}`; if (f && existsSync(f)) route.fulfill({ body: readFileSync(f), contentType: 'text/javascript' }); else route.abort(); });
  page.on('console', m => { if (m.type() === 'error') logs.push(name + ' error: ' + m.text().slice(0, 300)); }); page.on('pageerror', e => logs.push(name + ' PAGEERROR ' + e.message));
  await page.goto(base + '/#drive');
  await page.waitForFunction(() => window.__arena && window.__arena.drive.match && !document.getElementById('menu').hidden && !document.getElementById('online').hidden, null, { timeout: 300000 });
  await page.fill('#oName', name);
  await go; await page.click('#onlineList [data-online="doubles"]');
  return page;
}
let ready = 0, release; const go = new Promise(r => release = r);
const W = +(process.env.W || 400), H = +(process.env.H || 225);
const pa = player('Ada', W, H, go), pb = player('Bo', W, H, go);
await Promise.all([pa, pb].map(p => p.catch(() => { })).map(async () => { }));
setTimeout(release, 0);
const [a, b] = await Promise.all([pa, pb]);
await Promise.all([a, b].map(p => p.waitForFunction(() => window.__arena.drive.DRIVE.net, null, { timeout: 60000 })));
console.log('both in an online match');
// both press W and boost for a while, then we look
for (const p of [a, b]) { await p.keyboard.down('KeyW'); await p.keyboard.down('KeyB'); }
await a.waitForTimeout(9000);
for (const p of [a, b]) { await p.keyboard.up('KeyW'); await p.keyboard.up('KeyB'); }
for (const [p, n] of [[a, 'ada'], [b, 'bo']]) {
  const st = await p.evaluate(() => { const D = window.__arena.drive.DRIVE, c = D.net, me = c.sim.cars[c.me], v = me.body.linvel(); return { seat: c.me, team: c.seats[c.me].team, names: D.match && window.__arena.drive.DRIVE.match.c && c.seats.map((s, i) => s.human), phase: D.match.phase, clock: document.getElementById('sClock').textContent, speed: Math.round(Math.hypot(v.x, v.y, v.z) * 3.6), snapshots: c.stats.snapshots, kept: c.stats.kept || 0, rollbacks: c.stats.rollbacks, visible: c.stats.visible, lead: c.stats.leads.slice(-1)[0], feed: document.getElementById('feed').textContent }; });
  console.log(n, JSON.stringify(st));
  await p.evaluate(() => { window.__arena.pause(true); window.__arena.frame(1 / 60); });
  await p.screenshot({ path: `${root}/shots/online_${n}.jpg`, quality: 80 });
  await p.evaluate(() => window.__arena.pause(false));
}
// Esc opens the menu but the match keeps running; leaving returns to the arena
await a.keyboard.press('Escape'); await a.waitForTimeout(500);
console.log('ada menu while online:', await a.evaluate(() => ({ menu: !document.getElementById('menu').hidden, resume: document.getElementById('mResume').textContent, restartHidden: document.getElementById('mRestart').hidden, stillOnline: !!window.__arena.drive.DRIVE.net })));
await a.click('#mExit'); await a.waitForTimeout(800);
console.log('ada after leaving:', await a.evaluate(() => ({ mode: window.__arena.state.mode, online: !!window.__arena.drive.DRIVE.net })));
console.log('server info:', await (await fetch(base + '/api/info')).text());
console.log(logs.length ? logs.join('\n') : 'no console errors');
await browser.close();
