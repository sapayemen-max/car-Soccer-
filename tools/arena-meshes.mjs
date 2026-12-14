// tools/car-meshes.mjs: what one play car is made of after optimization (meshes by parent and material)
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = new URL('..', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary' };
const srv = createServer((req, res) => { const p = join(root, decodeURIComponent(req.url.split('?')[0])); if (!existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(readFileSync(p)); }).listen(8802);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
await page.goto('http://localhost:8802/local.html#arena');
await page.waitForFunction(() => window.__arena && window.__arena.map && window.__arena.map.userData.opt, null, { timeout: 300000 });
console.log(JSON.stringify(await page.evaluate(() => {
  const m = window.__arena.map, rows = {}; let n = 0, tris = 0;
  m.traverse(o => { if (!o.isMesh || !o.visible) return; n++; const g = o.geometry, t = (g.index ? g.index.count : g.attributes.position.count) / 3 * (o.isInstancedMesh ? o.count : 1); tris += t;
    let top = o; while (top.parent && top.parent !== m) top = top.parent; const k = (o.isInstancedMesh ? 'inst ' : '') + top.name; rows[k] ||= { meshes: 0, tris: 0, mats: new Set() }; rows[k].meshes++; rows[k].tris += t; rows[k].mats.add(o.material.name); });
  return { meshes: n, tris: Math.round(tris), opt: m.userData.opt, rows: Object.fromEntries(Object.entries(rows).sort((a, b) => b[1].tris - a[1].tris).map(([k, v]) => [k, `${v.meshes} meshes, ${Math.round(v.tris / 1000)}k tris, ${v.mats.size} mats`])) };
}), null, 1));
await browser.close(); srv.close();
