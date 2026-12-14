// tools/build-www.mjs: the files the phone apps bundle (Capacitor's webDir, www/). The app then talks to your game
// server at GAME_SERVER for online play and accounts; offline modes work with no connection.
//   GAME_SERVER=https://play.example.com node tools/build-www.mjs && npx cap sync
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname, out = root + 'www/', server = (process.env.GAME_SERVER || '').replace(/\/+$/, '');
if (!/^https:\/\//.test(server)) { console.error('Set GAME_SERVER to your server\'s https address, e.g. GAME_SERVER=https://play.example.com'); process.exit(2); }
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
for (const f of ['carFactory.js', 'sim.js', 'match.js', 'bots.js', 'brain.js', 'bot-policy.json', 'loadout.js', 'fx.js', 'audio.js', 'net.js', 'netclient.js', 'perf.js', 'meridian-dome.glb', 'meridian-dome-lite.glb', 'icon-192.png', 'icon-512.png', 'privacy.html', 'terms.html']) copyFileSync(root + f, out + f);
// the libraries go inside the app (no network needed to start): every module the page imports, followed through its imports
const LIBS = [['https://cdn.jsdelivr.net/npm/three@0.170.0/build/', 'node_modules/three/build/', 'lib/three/build/'], ['https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/', 'node_modules/three/examples/jsm/', 'lib/three/examples/jsm/'],
  ['https://cdn.jsdelivr.net/npm/@dimforge/rapier3d-compat@0.21.0/dist/', 'node_modules/@dimforge/rapier3d-compat/dist/', 'lib/rapier/'], ['https://cdn.jsdelivr.net/npm/meshoptimizer@1.3.0/', 'node_modules/meshoptimizer/', 'lib/meshoptimizer/']];
const seen = new Set();
function bundle(file) { // file: a path under node_modules; copies it and whatever it imports by relative path
  if (seen.has(file)) return; seen.add(file);
  const lib = LIBS.find(l => file.startsWith(l[1])); if (!lib) return;
  const dest = out + lib[2] + file.slice(lib[1].length); mkdirSync(dest.slice(0, dest.lastIndexOf('/')), { recursive: true }); copyFileSync(root + file, dest);
  const src = readFileSync(root + file, 'utf8'), dir = file.slice(0, file.lastIndexOf('/') + 1);
  for (const m of src.matchAll(/(?:import|export)[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) bundle(new URL(m[1] || m[2], 'file:///' + dir).pathname.slice(1));
}
let html = readFileSync(root + 'index.html', 'utf8');
const pageSrc = html + ['perf.js', 'fx.js', 'audio.js', 'sim.js', 'carFactory.js', 'netclient.js'].map(f => readFileSync(root + f, 'utf8')).join('\n');
for (const m of pageSrc.matchAll(/['"](three\/addons\/[^'"]+|three|@dimforge\/rapier3d-compat|meshoptimizer\/[^'"]+)['"]/g)) {
  const spec = m[1], file = spec === 'three' ? 'node_modules/three/build/three.module.js' : spec === '@dimforge/rapier3d-compat' ? 'node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs' : spec.startsWith('three/addons/') ? 'node_modules/three/examples/jsm/' + spec.slice(13) : 'node_modules/' + spec;
  if (existsSync(root + file)) bundle(file);
}
for (const [cdn, , local] of LIBS) html = html.split(cdn).join('./' + local);
// the app's page asks the game server for online play: the same code, pointed at the server instead of its own origin
html = html.replace("let MAP_URL = '/_blob/96eb556e466dd5b4de03abb669fea18e';", "let MAP_URL = 'meridian-dome.glb';");
html = html.replace('<head>', `<head>\n<script>window.GAME_SERVER = ${JSON.stringify(server)};</script>`);
writeFileSync(out + 'index.html', html);
console.log(`www/ ready for ${server} (${seen.size} library files bundled). Add capacitor://localhost and https://localhost to the server's ALLOWED_ORIGINS.`);
