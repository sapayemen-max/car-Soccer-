// Drive mode in a real browser: load, step the physics through scenarios, screenshot them, and check the input paths.
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = '/home/claude/arena';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.glb': 'model/gltf-binary', '.json': 'application/json' };
const srv = createServer((req, res) => { const p = join(root, decodeURIComponent(req.url.split('?')[0].split('#')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } const b = readFileSync(p); res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream', 'content-length': b.length }); res.end(b); }).listen(8792);
const W = +(process.env.W || 1280), H = +(process.env.H || 720), mobile = !!process.env.MOBILE;
const only = (process.env.ONLY || '').split(',').filter(Boolean);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
const logs = []; page.on('response', r => { if (r.status() >= 400) logs.push('HTTP ' + r.status() + ' ' + r.url()); }); page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(m.type() + ': ' + m.text().slice(0, 240)); }); page.on('pageerror', e => logs.push('PAGEERROR ' + e.message));
const t0 = Date.now();
await page.goto('http://localhost:8792/local.html#drive');
await page.waitForFunction(() => window.__arena && window.__arena.drive.sim && document.getElementById('busy').style.display === 'none', null, { timeout: 400000 });
console.log('drive ready', ((Date.now() - t0) / 1000).toFixed(1) + 's');
const pre = mobile ? 'm_' : '';
const shot = async (name, setup) => {
  if (only.length && !only.includes(name)) return;
  const info = await page.evaluate(setup);
  await page.evaluate(() => { const A = window.__arena; A.pause(true); A.frame(0); A.frame(0); });
  await page.screenshot({ path: `${root}/shots/${pre}drive_${name}.jpg`, quality: 82 });
  console.log(name, JSON.stringify(info));
};
// helpers live in the page
await page.evaluate(() => {
  const A = window.__arena, D = A.drive;
  window.T = {
    car: () => D.sim.cars[[0, 1, 2, 3].indexOf(0)],
    me: () => D.sim.cars[0],
    place(c, x, y, z, yawDeg) { const h = yawDeg * Math.PI / 360; c.body.setTranslation({ x, y, z }, true); c.body.setRotation({ x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) }, true); c.body.setLinvel({ x: 0, y: 0, z: 0 }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true); },
    st(c) { const p = c.body.translation(), v = c.body.linvel(), q = c.body.rotation(); const upY = 1 - 2 * (q.x * q.x + q.z * q.z); return { p: [p.x, p.y, p.z].map(n => +n.toFixed(1)), speed: +Math.hypot(v.x, v.y, v.z).toFixed(1), upY: +upY.toFixed(2), wheels: c.contacts, ss: c.supersonic, boost: Math.round(c.boost) }; },
    ball() { const b = D.sim.ball, p = b.translation(), v = b.linvel(); return { p: [p.x, p.y, p.z].map(n => +n.toFixed(1)), speed: +Math.hypot(v.x, v.y, v.z).toFixed(1) }; },
  };
  A.pickCar(0);
});
await shot('kickoff', () => { const D = window.__arena.drive; D.resetKickoff(); D.simulate(0.5, {}); return T.st(T.me()); });
await shot('boost', () => { const D = window.__arena.drive; D.resetKickoff(); D.simulate(1.6, { throttle: 1, boost: true }); D.setInput({ throttle: 1, boost: true }); D.DRIVE.camInit = true; window.__arena.frame(1 / 60); D.setInput(null); return { car: T.st(T.me()), hud: document.getElementById('spd').textContent + ' km/h, ss ' + document.getElementById('ss').style.visibility }; });
await shot('wall', () => { const D = window.__arena.drive; D.resetKickoff(); if (D.DRIVE.ballCam) D.toggleBallCam(); const c = T.me(); T.place(c, 55, 0.05, 0, 90); D.simulate(0.4, {}); let n = 0; D.simulate(0.05, {}); while (n++ < 400 && !(c.contacts >= 3 && T.st(c).p[1] > 18)) D.simulate(1 / 120, { throttle: 1, boost: true }); D.simulate(0.15, { throttle: 1, boost: true }); return T.st(c); });
await shot('ceiling', () => { const D = window.__arena.drive; D.resetKickoff(); const c = T.me(); T.place(c, 20, 0.05, 0, 90); D.simulate(0.4, {}); let n = 0; while (n++ < 900 && !(c.contacts >= 3 && T.st(c).upY < -0.7 && T.st(c).p[1] > 60)) D.simulate(1 / 120, { throttle: 1, boost: true }); D.simulate(0.12, { throttle: 1, boost: true }); return T.st(c); });
await shot('aerial', () => { const D = window.__arena.drive; D.resetKickoff(); if (!D.DRIVE.ballCam) D.toggleBallCam(); const c = T.me(); const b = D.sim.ball;
  b.setTranslation({ x: 0, y: 16, z: 0 }, true); b.setLinvel({ x: 0, y: 0, z: 0 }, true); b.setGravityScale(0, true); // ball held in the air for the shot
  T.place(c, 0, 0.05, -34, 0); D.simulate(0.4, {});
  D.simulate(0.62, i => ({ jump: i < 20, pitch: i > 8 && i < 40 ? -1 : 0, boost: i > 6, throttle: 1 }));
  b.setGravityScale(1, true); return { car: T.st(c), ball: T.ball() }; });
await shot('aerial_hit', () => { const D = window.__arena.drive; const c = T.me(); let hit = null;
  for (let i = 0; i < 90 && !hit; i++) { D.simulate(1 / 120, { boost: true, throttle: 1 }); if (T.ball().speed > 3) hit = i; }
  D.simulate(0.25, {}); return { hitAfterTicks: hit, car: T.st(c), ball: T.ball() }; });
await shot('demolition', () => { const D = window.__arena.drive; D.resetKickoff(); if (D.DRIVE.ballCam) D.toggleBallCam(); const a = D.sim.cars[0], v = D.sim.cars[2];
  T.place(a, -40, 0.05, -120, 0); T.place(v, -40, 0.05, 20, 180); D.simulate(0.3, {});
  let n = 0; while (n++ < 900 && !v.demolished) D.simulate(1 / 120, { throttle: 1, boost: true });
  for (let i = 0; i < 9; i++) window.__arena.frame(1 / 60);
  return { demolished: v.demolished, ticks: n, attacker: T.st(a), bursts: D.DRIVE.bursts.length }; });
await shot('ballcam_field', () => { const D = window.__arena.drive; D.resetKickoff(); if (!D.DRIVE.ballCam) D.toggleBallCam(); window.__arena.pickCar(1); D.simulate(1.0, { throttle: 1, steer: 0.4 }); return T.st(D.sim.cars[1]); });

await shot('pads', () => { const D = window.__arena.drive; D.resetKickoff(); if (D.DRIVE.ballCam) D.toggleBallCam(); window.__arena.pickCar(0); const c = D.sim.cars[0];
  // the line of small pads at x = -50 (z = -118 and -45), driven from the blue end with an empty tank
  const b0 = Math.round(c.boost); T.place(c, -50, 0.05, -128, 0); c.boost = 0; D.simulate(0.3, {}); D.simulate(2.3, { throttle: 1 }); window.__arena.frame(0);
  const p = D.sim.pads; return { kickoffBoost: b0, boostNow: Math.round(c.boost), taken: p.filter(x => !x.active).map(x => x.name).join(' '), meter: document.getElementById('bNum').textContent }; });
await shot('goal', () => { const D = window.__arena.drive; D.resetKickoff(); if (!D.DRIVE.ballCam) D.toggleBallCam(); const c = D.sim.cars[0], b = D.sim.ball;
  b.setTranslation({ x: 0, y: 3.2, z: 96 }, true); T.place(c, 0, 0.05, 62, 0); D.simulate(0.2, {});
  let n = 0, goal = false; while (n++ < 600 && !goal) { D.simulate(1 / 120, { throttle: 1, boost: true }); goal = !document.getElementById('goalBanner').hidden; }
  D.DRIVE.camInit = true; for (let i = 0; i < 7; i++) window.__arena.frame(1 / 60);
  return { ticks: n, banner: document.getElementById('gTitle').textContent + ' / ' + document.getElementById('gSub').textContent, score: document.getElementById('sB').textContent + '-' + document.getElementById('sO').textContent, ballVisible: window.__arena.drive.DRIVE.goalTimer > 0 }; });
await shot('after_goal', () => { const D = window.__arena.drive; D.simulate(3.1, {}); window.__arena.frame(1 / 60);
  return { bannerHidden: document.getElementById('goalBanner').hidden, score: document.getElementById('sB').textContent + '-' + document.getElementById('sO').textContent, ball: T.ball(), car: T.st(D.sim.cars[0]) }; });

// real input paths (not the override): keyboard, mouse, fake gamepad
await page.evaluate(() => { const D = window.__arena.drive; window.__arena.pickCar(0); D.setInput(null); D.resetKickoff(); window.__arena.pause(true); });
const kb = await page.evaluate(async () => {
  const D = window.__arena.drive, A = window.__arena, c = D.sim.cars[0];
  const p0 = c.body.translation();
  return { p0: [p0.x, p0.z] };
});
await page.keyboard.down('KeyW'); await page.keyboard.down('KeyB');
const kbr = await page.evaluate(() => { const A = window.__arena, D = A.drive, c = D.sim.cars[0]; const inp = D.readInput(); for (let i = 0; i < 60; i++) A.frame(1 / 60); const p = c.body.translation(); return { inp, p: [p.x, p.z], speed: Math.hypot(c.body.linvel().x, c.body.linvel().z).toFixed(1) }; });
await page.keyboard.up('KeyW'); await page.keyboard.up('KeyB');
await page.keyboard.press('Space');
const jmp = await page.evaluate(() => { const A = window.__arena, D = A.drive, c = D.sim.cars[0]; A.frame(1 / 60); A.frame(1 / 60); return { vy: c.body.linvel().y.toFixed(2), jumping: c.jumping || c.hasJumped }; });
await page.keyboard.press('KeyC');
const cam = await page.evaluate(() => window.__arena.drive.DRIVE.ballCam);
const pad = await page.evaluate(() => {
  const fake = { id: 'Test pad (STANDARD GAMEPAD)', connected: true, axes: [0.8, -0.6, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 0 || i === 7 || i === 2, value: i === 7 ? 0.9 : (i === 0 || i === 2 ? 1 : 0) })) };
  navigator.getGamepads = () => [fake]; const inp = window.__arena.drive.readInput(); navigator.getGamepads = () => []; window.__arena.drive.readInput();
  return { inp, status: document.getElementById('padState').textContent };
});
console.log('keyboard W+B 1 s:', JSON.stringify(kb), JSON.stringify(kbr));
console.log('Space:', JSON.stringify(jmp), ' C toggles ball cam ->', cam);
console.log('gamepad:', JSON.stringify(pad));
console.log(logs.length ? logs.slice(0, 30).join('\n') : 'no console errors');
await browser.close(); srv.close();
