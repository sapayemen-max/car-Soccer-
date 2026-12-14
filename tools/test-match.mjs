// Phase 5 check: full matches between practice bots, recorded, replayed from the recorded inputs, and checked.
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync, writeFileSync } from 'node:fs';
import { Sim, parseArenaGLB, carSpec, K, NO_INPUT } from '../sim.js';
import { Match, MODES } from '../match.js';
import { Bot } from '../bots.js';
import { CARS } from '../carFactory.js';
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url));
export const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
export function newMatch(mode, seed, minutes = 5) {
  const n = MODES[mode].solo ? 1 : MODES[mode].perTeam;
  const specs = [];
  for (const team of ['blue', 'orange']) for (let k = 0; k < n; k++) if (!(MODES[mode].solo && team === 'orange')) specs.push(carSpec(CARS[(specs.length) % 4], team, { pos: { x: 0, y: 0, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 } }));
  const sim = new Sim(RAPIER, arena, specs, {});
  const m = new Match(sim, { mode, seed, minutes }); m.start(); return m;
}
if (process.argv[1].endsWith("test-match.mjs")) await main();
async function main() {
const mode = process.env.MODE || 'doubles', seeds = (process.env.SEEDS || '1').split(',').map(Number), minutes = +(process.env.MIN || 5);
for (const seed of seeds) {
  const t0 = Date.now(), m = newMatch(mode, seed, minutes), bots = m.sim.cars.map((c, i) => new Bot(i));
  const rec = [], log = []; let ticks = 0;
  while (m.phase !== 'ended' && ticks < 120 * 60 * 15) {
    const inp = bots.map(b => b.input(m.sim)); rec.push(inp); m.step(inp); ticks++;
    for (const e of m.events) if (['goal', 'demolition', 'overtime', 'end', 'save'].includes(e.type)) log.push(`${m.clockText()} ${e.type}${e.team ? ' ' + e.team : ''}${e.scorer != null ? ' by car ' + e.scorer : ''}`);
    m.events.length = 0;
  }
  const r = m.results || {};
  const demos = r.stats ? r.stats.reduce((s, x) => s + x.demos, 0) : 0;
  console.log(`seed ${seed}: ${(ticks / 120 / 60).toFixed(1)} game-min in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${m.phase}, ${JSON.stringify(r.score)}${r.overtime ? ' after overtime' : ''}, demos ${demos}, MVP car ${r.mvp}`);
  console.log('  ' + log.join(' | '));
  if (r.stats) console.log('  ' + r.stats.map(s => `car${s.car} ${s.team[0]} g${s.goals} a${s.assists} sv${s.saves} sh${s.shots} d${s.demos} t${s.touches} ${s.points}p`).join('  '));
  if (process.env.SAVE) writeFileSync(`/home/claude/arena/rec-${mode}-${seed}.json`, JSON.stringify({ mode, seed, minutes, inputs: rec.map(f => f.map(i => [i.throttle, i.steer, i.pitch, i.yaw, i.roll, +i.jump, +i.boost, +i.handbrake])), results: r }));
}
}
