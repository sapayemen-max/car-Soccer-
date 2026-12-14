// matches between two kinds of bot: BLUE=kind[:skill] ORANGE=kind[:skill] MODE= N= MIN=
import { newMatch } from './test-match.mjs';
import { Bot, ScriptedBot } from '../bots.js';
const mk = (spec, i, seed) => { const [kind, skill] = spec.split(':'); return kind === 'scripted' ? new ScriptedBot(i, skill || 'pro', seed * 31 + i) : new Bot(i); };
const BLUE = process.env.BLUE || 'scripted:pro', ORANGE = process.env.ORANGE || 'practice', MODE = process.env.MODE || 'duel', N = +(process.env.N || 6), MIN = +(process.env.MIN || 5);
let wins = { blue: 0, orange: 0, draw: 0 }, goals = { blue: 0, orange: 0 }, t0 = Date.now();
for (let s = 1; s <= N; s++) {
  const m = newMatch(MODE, 1000 + s, MIN), bots = m.sim.cars.map((c, i) => mk(c.team === 'blue' ? BLUE : ORANGE, i, s));
  let ticks = 0; while (m.phase !== 'ended' && ticks < 120 * 60 * (MIN + 4)) { m.step(bots.map(b => b.input(m.sim))); m.events.length = 0; ticks++; }
  const r = m.results || { score: m.score, winner: null };
  wins[r.winner || 'draw']++; goals.blue += r.score.blue; goals.orange += r.score.orange;
  console.log(`match ${s}: ${r.score.blue}-${r.score.orange}${r.overtime ? ' OT' : ''}${m.phase !== 'ended' ? ' (unfinished)' : ''}`);
}
console.log(`${MODE}: blue ${BLUE} vs orange ${ORANGE}: blue won ${wins.blue}, orange won ${wins.orange}, unfinished ${wins.draw}; goals ${goals.blue}-${goals.orange}; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
