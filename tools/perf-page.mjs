// tools/perf-page.mjs: draw calls, triangles and frame CPU in a 3v3, from the player's camera, with a breakdown by
// what is drawn (arena, cars, ball and effects). Q=low|high picks the quality level; MOBILE=1 a phone-sized screen.
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = new URL('..', import.meta.url).pathname, PORT = 8798;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm' };
const srv = createServer((req, res) => { const p = join(root, decodeURIComponent(req.url.split('?')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(readFileSync(p)); }).listen(PORT);
const mobile = !!process.env.MOBILE, vp = mobile ? { width: 412, height: 860 } : { width: 1280, height: 720 };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: vp, isMobile: mobile, hasTouch: mobile });
const errs = []; page.on('pageerror', e => errs.push(e.message));
if (process.env.Q) await page.addInitScript(q => { try { const s = JSON.parse(localStorage.getItem('carsoccer.settings') || '{}'); s.quality = q; localStorage.setItem('carsoccer.settings', JSON.stringify(s)); } catch (e) { } }, process.env.Q);
await page.goto(`http://localhost:${PORT}/local.html#drive`);
await page.waitForFunction(() => window.__arena && window.__arena.drive.match && !document.getElementById('menu').hidden, null, { timeout: 400000 });
await page.click('#modeList [data-mode="standard"]');
const out = await page.evaluate(() => {
  const A = window.__arena, D = A.drive; A.pause(true); D.simulate(5, { throttle: 1 });
  for (let i = 0; i < 4; i++) A.frame(1 / 60);
  const r = A.renderer, info = () => ({ calls: r.info.render.calls, tris: r.info.render.triangles });
  const full = info(), scene = D.DRIVE.cars[0].holder.parent.parent;
  // what each part costs: hide it, draw, compare
  const parts = {};
  const without = (label, objs) => { const was = objs.map(o => o.visible); objs.forEach(o => o.visible = false); A.frame(0); const i = info(); objs.forEach((o, k) => o.visible = was[k]); parts[label] = { calls: full.calls - i.calls, tris: full.tris - i.tris }; };
  without('arena', [A.map]);
  const near = D.DRIVE.cars.filter(a => a.lod === 0).length;
  A.frame(0); const after = info();
  let meshes = 0; A.map.traverse(o => { if (o.isMesh && o.visible) meshes++; });
  let carMeshes = 0; D.DRIVE.cars[0].holder.traverse(o => { if (o.isMesh) carMeshes++; });
  D.startMatch('standard'); D.simulate(1.5, {}); for (let i = 0; i < 4; i++) A.frame(1 / 60); const kick = info(), kickLods = D.DRIVE.cars.map(a => a.lod).join(''), kickNear = D.DRIVE.cars.filter(a => !a.far).length;
  const cpu = []; A.pause(false); for (let i = 0; i < 60; i++) cpu.push(D.cpuFrame()); cpu.sort((a, b) => a - b);
  return { full, parts, nearCars: near, farCars: D.DRIVE.cars.length - near, after, arenaMeshes: meshes, meshesPerCar: carMeshes, shadows: r.shadowMap.enabled, pixelRatio: r.getPixelRatio(), cpuMedianMs: +cpu[30].toFixed(2), kickoff: { ...kick, nearCars: kickNear, lods: kickLods }, lods: D.DRIVE.cars.map(a => a.lod).join(''), quality: (window.__arena.quality || (() => null))() };
});
console.log(JSON.stringify(out, null, 1));
if (errs.length) console.log('page errors:', errs.slice(0, 3));
await browser.close(); srv.close();
