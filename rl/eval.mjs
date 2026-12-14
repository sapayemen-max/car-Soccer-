// rl/eval.mjs: the done-when test. Full 5-minute 1v1 matches, the learning bot against another bot, sides alternating.
// POLICY=rl/ckpt/policy.json OPP=scripted:pro|scripted:rookie|practice N=10 MIN=5
import { readFileSync } from 'node:fs';
import { newMatch } from '../tools/test-match.mjs';
import { Bot, ScriptedBot } from '../bots.js';
import { LearnedBot } from '../brain.js';
const W = JSON.parse(readFileSync(process.env.POLICY || new URL('./ckpt/policy.json', import.meta.url))), OPP = process.env.OPP || 'scripted:pro', N = +(process.env.N || 10), MIN = +(process.env.MIN || 5);
const opp = (i, s) => { const [k, sk] = OPP.split(':'); return k === 'scripted' ? new ScriptedBot(i, sk || 'pro', s * 13 + i) : new Bot(i); };
let won = 0, lost = 0, draw = 0, gf = 0, ga = 0; const t0 = Date.now();
for (let s = 1; s <= N; s++) {
  const m = newMatch('duel', 500 + s, MIN), learnedSide = s % 2 ? 0 : 1;
  const bots = m.sim.cars.map((c, i) => i === learnedSide ? new LearnedBot(i, W) : opp(i, s));
  let t = 0; while (m.phase !== 'ended' && t < 120 * 60 * (MIN + 6)) { m.step(bots.map(b => b.input(m.sim))); m.events.length = 0; t++; }
  const mine = m.sim.cars[learnedSide].team, other = mine === 'blue' ? 'orange' : 'blue', r = m.results || { score: m.score, winner: null };
  gf += r.score[mine]; ga += r.score[other];
  if (r.winner === mine) won++; else if (r.winner === other) lost++; else draw++;
  console.log(`match ${s} (learning bot ${mine}): ${r.score[mine]}-${r.score[other]}${r.overtime ? ' after overtime' : ''}${m.phase !== 'ended' ? ' (unfinished)' : ''}`);
}
console.log(`learning bot vs ${OPP}: won ${won}, lost ${lost}, unfinished ${draw}; goals ${gf}-${ga}; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
