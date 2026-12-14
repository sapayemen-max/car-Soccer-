import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http'; import { readFileSync, existsSync, statSync } from 'node:fs'; import { extname, join } from 'node:path';
const root = '/home/claude/arena', tag = process.env.TAG || 'before';
const srv = createServer((q, r) => { const p = join(root, decodeURIComponent(q.url.split('?')[0].split('#')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' }[extname(p)] || 'application/octet-stream' }); r.end(readFileSync(p)); }).listen(8796);
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
for (const [w, h, name] of (process.env.DEBUG ? [[390, 844, 'portrait']] : [[390, 844, 'portrait'], [844, 390, 'landscape']])) {
  const page = await b.newPage({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
  await page.goto('http://localhost:8796/local.html#drive');
  await page.waitForFunction(() => window.__arena && window.__arena.drive.match && !document.getElementById('menu').hidden, null, { timeout: 400000 });
  await page.click('#modeList [data-mode="duel"]');
  if (process.env.DEBUG) { console.log((await page.evaluate(() => { const D = window.__arena.drive, A = window.__arena, DR = D.DRIVE, out = []; const f = v => v ? [v.x, v.y, v.z].map(n => +n.toFixed(1)).join(',') : '-';
    for (let k = 0; k < 10; k++) { A.pause(true); A.frame(1 / 60); const a = DR.cars[DR.me]; out.push(`phase ${DR.match.phase} me ${DR.me} holder ${f(a.holder.position)} sim ${f(a.sim.body.translation())} cam ${f(A.camera.position)} N ${f(DR.N)} H ${f(DR.H)} camInit ${DR.camInit} ballvis ${DR.ball.visible}`); D.simulate(0.4, { throttle: 1 }); } return out; })).join('\n')); await b.close(); srv.close(); process.exit(0); }
  for (const ball of [true, false]) {
    const info = await page.evaluate(ball => { const D = window.__arena.drive, A = window.__arena; if (D.DRIVE.ballCam !== ball) D.toggleBallCam(); D.simulate(3.6, { throttle: 1, steer: 0.35 }); A.pause(true); for (let i = 0; i < 40; i++) A.frame(1 / 60); const c = A.camera, me = D.DRIVE.cars[D.DRIVE.me].holder.position; return { fov: +c.fov.toFixed(1), dist: +c.position.distanceTo(me).toFixed(1) }; }, ball);
    await page.screenshot({ path: `${root}/shots/phone_${tag}_${name}_${ball ? 'ballcam' : 'carcam'}.jpg`, quality: 75 });
    console.log(name, ball ? 'ball cam' : 'car cam', JSON.stringify(info));
    await page.evaluate(() => window.__arena.pause(false));
  }
  await page.close();
}
await b.close(); srv.close();
