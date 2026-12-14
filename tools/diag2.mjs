import { newMatch } from './test-match.mjs';
import { Bot, ScriptedBot } from '../bots.js';
const agg = { own: { blue: 0, orange: 0 }, goals: { blue: 0, orange: 0 }, st: {} }; const where = [];
for (let s = 1; s <= 6; s++) {
  const m = newMatch('duel', 2000 + s, 3), bots = [new ScriptedBot(0, 'pro', s), new Bot(1)]; let t = 0;
  while (m.phase !== 'ended' && t < 120 * 60 * 7) { m.step(bots.map(b => b.input(m.sim))); for (const e of m.events) if (e.type === 'goal') { agg.goals[e.team]++; if (e.ownGoal) agg.own[e.team]++; if (e.team === 'orange') { const c = m.sim.cars[0], p = c.body.translation(); where.push(`mode ${bots[0].mode} car z ${p.z.toFixed(0)} x ${p.x.toFixed(0)} boost ${c.boost.toFixed(0)} toucher ${e.toucher}`); } } m.events.length = 0; t++; }
  for (const x of (m.results ? m.results.stats : m.stats)) { const k = x.team; agg.st[k] = agg.st[k] || { touches: 0, shots: 0, saves: 0 }; agg.st[k].touches += x.touches; agg.st[k].shots += x.shots; agg.st[k].saves += x.saves; }
}
console.log(JSON.stringify(agg)); console.log('when orange scored:\n ' + where.join('\n '));
