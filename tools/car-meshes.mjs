// tools/car-meshes.mjs: what one play car is made of after optimization (meshes by parent and material)
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = new URL('..', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary' };
const srv = createServer((req, res) => { const p = join(root, decodeURIComponent(req.url.split('?')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(readFileSync(p)); }).listen(8801);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
await page.goto('http://localhost:8801/local.html#garage');
await page.waitForFunction(() => window.__arena && window.__arena.garageCar, null, { timeout: 300000 });
console.log(JSON.stringify(await page.evaluate(() => {
  const c = window.__arena.garageCar, byParent = {}, mats = new Set(), opt = c.userData.opt; let n = 0;
  c.traverse(o => { if (!o.isMesh) return; n++; mats.add(o.material.uuid); const k = (o.parent ? o.parent.name : '?'); byParent[k] = (byParent[k] || 0) + 1; });
  const samples = []; c.traverse(o => { if (o.isMesh && !/Wheel/.test(o.parent.name)) samples.push(`${o.parent.name}/${o.name} [${o.material.name} ${o.material.type.replace('Mesh','').replace('Material','')}${o.material.map ? ' map' : ''}${o.material.transparent ? ' transp' : ''}${o.material.clearcoat ? ' cc' : ''}${o.material.emissive && o.material.emissive.getHex() ? ' emis' : ''}]`); });
  const far = c.getObjectByName('LOD_Far');
  return { midTris: c.getObjectByName('LOD_Mid') && c.getObjectByName('LOD_Mid').userData.tris, farTris: far && far.userData.tris, meshes: n, materials: mats.size, opt: opt && { before: opt.before, after: opt.after, details: opt.details.length }, byParent, samples };
}), null, 1));
await browser.close(); srv.close();
