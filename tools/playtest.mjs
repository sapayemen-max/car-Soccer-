import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = '/home/claude/arena';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.glb': 'model/gltf-binary' };
const srv = createServer((req, res) => { const p = join(root, decodeURIComponent(req.url.split('?')[0].split('#')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } const b = readFileSync(p); res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream', 'content-length': b.length }); res.end(b); }).listen(8794);
const W = +(process.env.W || 1280), H = +(process.env.H || 720), mobile = !!process.env.MOBILE, only = (process.env.ONLY || '').split(',').filter(Boolean);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, hasTouch: mobile, isMobile: mobile });
const logs = []; page.on('console', m => { if (m.type() === 'error') logs.push('error: ' + m.text().slice(0, 300)); }); page.on('pageerror', e => logs.push('PAGEERROR ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
await page.goto('http://localhost:8794/local.html#drive');
await page.waitForFunction(() => window.__arena && window.__arena.drive.match && !document.getElementById('menu').hidden, null, { timeout: 400000 });
const pre = mobile ? 'm_' : '';
const shot = async (name, setup) => { if (only.length && !only.includes(name)) return; const info = await page.evaluate(setup); await page.evaluate(() => { const A = window.__arena; A.pause(true); A.frame(0); A.frame(0); }); await page.screenshot({ path: `${root}/shots/${pre}play_${name}.jpg`, quality: 82 }); console.log(name, JSON.stringify(info)); };
await shot('menu', () => ({ modes: [...document.querySelectorAll('#modeList b')].map(b => b.textContent).join(', ') }));
await page.click('#modeList [data-mode="doubles"]');
console.log('audio', JSON.stringify(await page.evaluate(async () => { const S = window.__arena.drive.sound; const ok = S.unlock(); S.hit(0.8); S.horn(); S.boom(); S.chime(true); S.beep(false); S.thud(0.5); S.swell(0.2, 1); S.update({ active: true, speed: 50, throttle: 1, boosting: true, supersonic: true, crowd: true }); await new Promise(r => setTimeout(r, 400)); return { unlocked: ok, state: S.ctx && S.ctx.state, rate: S.ctx && S.ctx.sampleRate }; })));
await shot('countdown', () => { const D = window.__arena.drive; D.simulate(1.2, {}); return { phase: D.match.phase, count: document.getElementById('count').textContent, clock: document.getElementById('sClock').textContent }; });
await shot('kickoff_play', () => { const D = window.__arena.drive; D.simulate(2.4, { throttle: 1, boost: true }); for (let i = 0; i < 6; i++) window.__arena.frame(1 / 60); return { phase: D.match.phase, clock: document.getElementById('sClock').textContent, particles: D.fx.live(), cars: D.sim.cars.length }; });
await shot('goal', () => { const D = window.__arena.drive, s = D.sim; s.ball.setTranslation({ x: 0, y: 3.2, z: 138 }, true); s.ball.setLinvel({ x: 0, y: 0, z: 30 }, true);
  let n = 0; while (n++ < 240 && D.match.phase !== 'goal') D.simulate(1 / 120, {}); for (let i = 0; i < 8; i++) window.__arena.frame(1 / 60);
  return { phase: D.match.phase, banner: document.getElementById('gTitle').textContent + ' / ' + document.getElementById('gSub').textContent, score: document.getElementById('sB').textContent + '-' + document.getElementById('sO').textContent }; });
await shot('replay', () => { const D = window.__arena.drive; let n = 0; while (n++ < 600 && D.match.phase !== 'replay') D.simulate(1 / 120, {}); for (let i = 0; i < 150; i++) window.__arena.frame(1 / 60);
  return { phase: D.match.phase, tag: !document.getElementById('replayTag').hidden, frames: D.match.replay && D.match.replay.frames.length }; });
await shot('after_replay', () => { const D = window.__arena.drive; D.match.skipReplay(); window.__arena.frame(1 / 60); return { phase: D.match.phase, tag: document.getElementById('replayTag').hidden }; });
await shot('results', () => { const D = window.__arena.drive, m = D.match; D.simulate(3.2, {}); m.clock = 0.5; m.score.blue = 2; let n = 0; while (n++ < 2400 && m.phase !== 'ended') D.simulate(1 / 120, {}); window.__arena.frame(0);
  return { phase: m.phase, title: document.getElementById('resTitle').textContent, sub: document.getElementById('resSub').textContent, rows: document.querySelectorAll('#resTable tbody tr').length }; });
await shot('training', () => { const D = window.__arena.drive; D.startMatch('training'); D.simulate(0.5, {}); return { phase: D.match.phase, clock: document.getElementById('sClock').textContent, feed: document.getElementById('feed').textContent }; });
// Phase 4 load: 3v3, six cars on recorded bot inputs, ball and every effect running
if (!only.length || only.includes('perf')) {
  const perf = await page.evaluate(() => { const D = window.__arena.drive, A = window.__arena; D.startMatch('standard'); D.simulate(3.1, {}); 
    D.DRIVE.bots[0] = new (D.DRIVE.bots[1].constructor)(0); // the player seat on a bot too, so all six cars drive
    const t = []; for (let i = 0; i < 600; i++) t.push(D.cpuFrame()); t.sort((a, b) => a - b);
    A.frame(0); const st = A.stats(); return { cpuMsMedian: +t[300].toFixed(2), cpuMsP95: +t[570].toFixed(2), cpuMsMax: +t[599].toFixed(2), drawCalls: st.calls, triangles: st.tris, particles: D.fx.live(), clock: D.match.clockText(), score: D.match.score }; });
  console.log('perf 3v3', JSON.stringify(perf));
}
console.log(logs.length ? logs.join('\n') : 'no console errors');
await browser.close(); srv.close();
