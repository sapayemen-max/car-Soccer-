// tools/build-playgama.mjs: the build for Playgama (playgama/ and playgama.zip). Offline modes only (no game server):
// every library and asset ships inside the archive, the Playgama Bridge SDK starts before the game, saves go through
// Bridge storage, the game pauses and mutes when the platform asks, and an interstitial may show after each match.
//   npm install && node tools/build-playgama.mjs
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { shrinkGlb } from './shrink-glb.mjs';
const root = new URL('..', import.meta.url).pathname, out = root + 'playgama/';
const TITLE = 'Car Soccer';
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
for (const f of ['carFactory.js', 'sim.js', 'match.js', 'bots.js', 'brain.js', 'bot-policy.json', 'loadout.js', 'fx.js', 'audio.js', 'net.js', 'netclient.js', 'perf.js', 'meridian-dome.glb']) copyFileSync(root + f, out + f);
copyFileSync(root + 'node_modules/@playgama/bridge/dist/playgama-bridge.js', out + 'playgama-bridge.js');
// smaller copies of the map for tablets (half-size textures) and phones (quarter size): iOS gives a tab little graphics memory
for (const [name, scale] of [['meridian-dome-tablet.glb', 0.5], ['meridian-dome-phone.glb', 0.25]]) {
  const r = await shrinkGlb(root + 'meridian-dome.glb', out + name, scale);
  console.log(`${name}: textures ${r.texturesMB.map(Math.round).join(' -> ')} MB in graphics memory`);
}
writeFileSync(out + 'playgama-bridge-config.json', JSON.stringify({
  advertisement: { interstitial: { placementFallback: 'match_end', placements: [{ id: 'match_end' }, { id: 'menu' }] } },
}, null, 2) + '\n');

// the libraries, as in build-www.mjs: every module the page imports, followed through its relative imports
const LIBS = [['https://cdn.jsdelivr.net/npm/three@0.170.0/build/', 'node_modules/three/build/', 'lib/three/build/'], ['https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/', 'node_modules/three/examples/jsm/', 'lib/three/examples/jsm/'],
  ['https://cdn.jsdelivr.net/npm/@dimforge/rapier3d-compat@0.21.0/dist/', 'node_modules/@dimforge/rapier3d-compat/dist/', 'lib/rapier/'], ['https://cdn.jsdelivr.net/npm/meshoptimizer@1.3.0/', 'node_modules/meshoptimizer/', 'lib/meshoptimizer/']];
const seen = new Set();
function bundle(file) {
  if (seen.has(file)) return; seen.add(file);
  const lib = LIBS.find(l => file.startsWith(l[1])); if (!lib) return;
  const dest = out + lib[2] + file.slice(lib[1].length); mkdirSync(dest.slice(0, dest.lastIndexOf('/')), { recursive: true }); copyFileSync(root + file, dest);
  const src = readFileSync(root + file, 'utf8'), dir = file.slice(0, file.lastIndexOf('/') + 1);
  for (const m of src.matchAll(/(?:import|export)[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) bundle(new URL(m[1] || m[2], 'file:///' + dir).pathname.slice(1));
}
let html = readFileSync(root + 'index.html', 'utf8');
const pageSrc = html + ['perf.js', 'fx.js', 'audio.js', 'sim.js', 'carFactory.js', 'netclient.js', 'match.js', 'bots.js', 'brain.js'].map(f => readFileSync(root + f, 'utf8')).join('\n');
for (const m of pageSrc.matchAll(/['"](three\/addons\/[^'"]+|three|@dimforge\/rapier3d-compat|meshoptimizer\/[^'"]+)['"]/g)) {
  const spec = m[1], file = spec === 'three' ? 'node_modules/three/build/three.module.js' : spec === '@dimforge/rapier3d-compat' ? 'node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs' : spec.startsWith('three/addons/') ? 'node_modules/three/examples/jsm/' + spec.slice(13) : 'node_modules/' + spec;
  if (existsSync(root + file)) bundle(file);
}
for (const [cdn, , local] of LIBS) html = html.split(cdn).join('./' + local);
if (html.includes('cdn.jsdelivr.net')) throw new Error('a CDN address is left in the page');

// each patch must match exactly once, so a change to index.html that breaks one stops the build
const patch = (src, from, to) => { const n = src.split(from).length - 1; if (n !== 1) throw new Error(`patch matched ${n} times: ${from.slice(0, 90)}`); return src.replace(from, () => to); };

// the game's own module becomes game.js, imported only after the Bridge has started (boot below)
const MOD_OPEN = '<script type="module">\n', modStart = html.indexOf(MOD_OPEN), modEnd = html.indexOf('</script>', modStart);
if (modStart < 0 || html.indexOf(MOD_OPEN, modStart + 1) >= 0) throw new Error('expected one inline module script');
let game = html.slice(modStart + MOD_OPEN.length, modEnd);
html = html.slice(0, modStart) + '<script src="boot.js"></script>' + html.slice(modEnd + '</script>'.length);

// saves: Bridge storage (preloaded by boot.js into PG.store) instead of localStorage
game = game.split('localStorage.').join('PG.store.');
// no game server on Playgama: the map ships in the archive and nothing is fetched from elsewhere
game = patch(game, "let MAP_URL = '/_blob/96eb556e466dd5b4de03abb669fea18e';", "let MAP_URL = PG.mapFile;");
// phones and tablets: lighter graphics from the start (no multisampling, 1x resolution, no bloom or shadows); a player
// can still raise it in the settings
game = patch(game, "new THREE.WebGLRenderer({ antialias: true,", "new THREE.WebGLRenderer({ antialias: !PG.lowMem,");
{ const from = "SET.quality === 'auto' ? autoQuality() :", n = game.split(from).length - 1; if (n !== 2) throw new Error('autoQuality matched ' + n + ' times'); game = game.split(from).join("SET.quality === 'auto' ? (PG.lowMem ? 'low' : autoQuality()) :"); }
game = patch(game, 'renderer.setPixelRatio(Math.min(devicePixelRatio, Q.pixelRatio))', 'renderer.setPixelRatio(Math.min(devicePixelRatio, PG.lowMem ? Math.max(Q.pixelRatio, PG.mapFile === "meridian-dome-phone.glb" ? 1.25 : 1.5) : Q.pixelRatio))');
// always open on the garage: after a crash Safari reloads the page, and a saved #drive would load the stadium at once
game = patch(game, "const start = ['arena', 'drive'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'garage';", "const start = 'garage';");
game = patch(game, 'const serverCheck = (async () => {', 'const serverCheck = PG.offline || (async () => {');
// touch controls follow the Bridge's device type, not the pointer
game = patch(game, "const touchUI = { on: matchMedia('(pointer: coarse)').matches };", 'const touchUI = { on: PG.touch };');
game = patch(game, "addEventListener('touchstart', () => { if (!touchUI.on)", "addEventListener('touchstart', () => { if (PG.touch && !touchUI.on)");
// Esc belongs to the browser (exit full screen): the menu is on P
game = patch(game, "else if (e.code === 'Escape') togglePause();", "else if (e.code === 'KeyP') togglePause();");
// the platform's audio switch, and an interstitial at the natural pauses: the end of a match, back to the modes
game = patch(game, 'const fx = new Effects(THREE, aScene), sound = new GameAudio();', 'const fx = new Effects(THREE, aScene), sound = new GameAudio(); PG.attachSound(sound);');
game = patch(game, "function showResults(r) {\n", "function showResults(r) {\n  PG.matchEnded(r, DRIVE.cars[DRIVE.me] ? DRIVE.cars[DRIVE.me].team : 'blue');\n");
game = patch(game, "$('rModes').onclick = () => { $('results').hidden = true; showMenu(false); };", "$('rModes').onclick = () => { $('results').hidden = true; showMenu(false); PG.ad('menu'); };");
game = patch(game, "$('mExit').onclick = () => setMode('arena');", "$('mExit').onclick = () => { setMode('arena'); PG.ad('menu'); };");
game = patch(game, "startMatch(b.dataset.mode); });", "startMatch(b.dataset.mode); PG.levelStarted(b.dataset.mode); });");
// pause hooks for the platform: stop the frame loop and the physics
// while paused nothing moves, but a resize or a turn of the phone clears the canvas: draw the frozen scene again then
game = patch(game, '  if (paused) return;\n  if (glLost', "  if (paused) return;\n  if (PG.paused && !glLost) { clock.getDelta(); if (PG.redraw) { PG.redraw = false; try { if (state.mode === 'garage') renderer.render(gScene, camera); else composer.render(0); } catch (e) { } } return; }\n  if (glLost");
// a start that fails shows its message instead of a page that stays hidden
game = patch(game, "const fail = msg => { const e = $('err');", "const fail = msg => { document.documentElement.classList.remove('pg-boot'); const e = $('err');");
// ready: the first car is on screen and can be played with
game = patch(game, 'showGarageCar().then(() => setMode(start, false))', 'PG.progress(80); showGarageCar().then(() => setMode(start, false)).then(() => PG.ready())');
game = patch(game, "'Pick a mode in the menu (Esc).", "'Pick a mode in the menu (P).");
if (/\bEsc\b|'Escape'/.test(game)) throw new Error('Esc is still used or named in the game');
game = 'const PG = window.PG;\n' + game;
writeFileSync(out + 'game.js', game);

// page: the Bridge is the first script of <head>; the title matches the publication; keyboard hints only on desktop
html = patch(html, '<head>\n', '<head>\n<script src="playgama-bridge.js"></script>\n');
html = html.replace(/<title>[^<]*<\/title>/, `<title>${TITLE}</title>`);
html = html.replace(/<meta name="claude:search"[^>]*>\n?/, '');
html = patch(html, '<button id="tMenu">Menu (Esc)</button>', '<button id="tMenu">Menu <span class="kbd">(P)</span></button>');
html = patch(html, '<tr><td>Menu, pause</td><td>Esc</td><td>Start</td></tr>', '<tr><td>Menu, pause</td><td>P</td><td>Start</td></tr>');
html = patch(html, 'REPLAY<span>Space, A or tap Jump to skip</span>', 'REPLAY<span class="kbd">Space or A to skip</span><span class="tch">Tap Jump to skip</span>');
html = patch(html, '</head>', `<style>
html.pg-boot body>*{visibility:hidden!important}
</style>
</head>`);
html = patch(html, '</body>', `<style>
html.pg-touch .kbd,html.pg-touch #ctlBox,html.pg-touch #keys,html.pg-touch #padState{display:none!important}
html:not(.pg-touch) .tch{display:none!important}
@media (max-width:860px){#panel{max-height:min(calc(100% - 250px),42vh)}}
@media (max-width:860px) and (max-aspect-ratio:1/1){#score{top:206px}}
@media (max-height:560px) and (min-aspect-ratio:1/1){
  #panel{top:64px;bottom:auto;left:auto;right:8px;width:min(320px,44vw);max-height:calc(100% - 64px - 92px);padding:10px}
  #panel .grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  #panel p,#panel .keys,#panel .stats,#panel .meta,#lineup{display:none}
  #title{top:64px;left:12px;max-width:calc(100% - min(320px,44vw) - 40px)}#title h1{font-size:22px}
  #tabs{top:8px}#tabs button{min-width:76px;min-height:36px;padding:6px 10px}
  #cars{left:8px;right:8px;transform:none;overflow-x:auto;bottom:8px}#cars button{min-width:120px}
}
body{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;overscroll-behavior:none}
input,select{-webkit-user-select:text;user-select:text}
#tabs #pgMute{min-width:40px;width:40px;padding:0;display:grid;place-items:center}
#pgMute svg{width:22px;height:22px;fill:none;stroke:var(--ink);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#pgMute .x{display:none}#pgMute[aria-pressed=true] .x{display:inline}#pgMute[aria-pressed=true] .w{display:none}
@media (max-width:400px){#tabs{gap:2px;padding:3px}#tabs button{min-width:64px;padding:6px 8px}#tabs #pgMute{min-width:36px;width:36px}}
</style>
</body>`);
html = patch(html, '<html lang="en">', '<html lang="en" class="pg-boot">');
html = patch(html, '<button id="tDrive" role="tab" aria-pressed="false">Drive</button>', '<button id="tDrive" role="tab" aria-pressed="false">Drive</button><button id="pgMute" aria-label="Sound off" aria-pressed="false" title="Sound on/off"><svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path class="w" d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/><path class="x" d="M17 9l5 6M22 9l-5 6"/></svg></button>');
writeFileSync(out + 'index.html', html);

// boot: the Bridge first, then the saved data, then the game
writeFileSync(out + 'boot.js', readFileSync(root + 'tools/playgama-boot.js', 'utf8'));

// the archive
const zip = root + 'playgama.zip'; rmSync(zip, { force: true });
execFileSync('zip', ['-q', '-r', '-X', zip, '.'], { cwd: out });
console.log(`playgama/ ready (${seen.size} library files bundled), playgama.zip written.`);
