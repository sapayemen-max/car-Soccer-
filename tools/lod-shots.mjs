// tools/lod-shots.mjs: one car seen from the same spot in full detail, as the middle version and as the far version
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = new URL('..', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary' };
const srv = createServer((req, res) => { const p = join(root, decodeURIComponent(req.url.split('?')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(readFileSync(p)); }).listen(8803);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto('http://localhost:8803/local.html#drive');
await page.waitForFunction(() => window.__arena && window.__arena.drive.match && !document.getElementById('menu').hidden, null, { timeout: 400000 });
await page.click('#modeList [data-mode="duel"]');
for (const [lod, dist] of [[0, 22], [1, 22], [0, 55], [2, 55]]) {
  await page.evaluate(([lod, dist]) => {
    const A = window.__arena, D = A.drive; A.pause(true); D.simulate(0.5, {});
    const a = D.DRIVE.cars[1], p = a.holder.position; A.frame(1 / 60);
    A.camera.position.set(p.x + dist * 0.55, p.y + dist * 0.25, p.z + dist * 0.8); A.camera.lookAt(p.x, p.y + 0.6, p.z); A.camera.fov = 22; A.camera.updateProjectionMatrix();
    for (const o of a.nearParts) o.visible = lod === 0; a.midMesh.visible = lod === 1; a.farMesh.visible = lod === 2; a.lod = lod;
    let sc = A.map; while (sc.parent) sc = sc.parent; A.renderer.render(sc, A.camera);
  }, [lod, dist]).catch(e => console.log(e.message));
  await page.screenshot({ path: join(root, 'shots', `lod_${lod}_${dist}m.jpg`), quality: 85 });
}
await browser.close(); srv.close();
