import { newMatch } from './test-match.mjs';
import { Bot, ScriptedBot } from '../bots.js';
const m = newMatch('duel', 1003, 2), bots = [new ScriptedBot(0, 'pro', 7), new Bot(1)];
const modes = {}; let air = 0, ticks = 0, stuck = 0, distSum = 0, boostT = 0;
while (m.phase !== 'ended' && ticks < 120 * 60 * 4) {
  const inp = bots.map(b => b.input(m.sim)); m.step(inp); m.events.length = 0; ticks++;
  if (m.phase !== 'live') continue;
  const c = m.sim.cars[0], p = c.body.translation(), b = m.sim.ball.translation();
  modes[bots[0].mode] = (modes[bots[0].mode] || 0) + 1; if (c.contacts < 3) air++; distSum += Math.hypot(p.x - b.x, p.z - b.z);
  if (inp[0].boost) boostT++;
  const v = c.body.linvel(); if (Math.hypot(v.x, v.y, v.z) < 2 && inp[0].throttle) stuck++;
}
const st = m.results ? m.results.stats : m.stats;
console.log('score', JSON.stringify(m.score), 'modes', JSON.stringify(modes), 'air%', (100 * air / ticks).toFixed(0), 'stuck ticks', stuck, 'avg dist to ball', (distSum / ticks).toFixed(1), 'boost%', (100 * boostT / ticks).toFixed(0));
console.log(st.map(s => `${s.team}: touches ${s.touches} shots ${s.shots} saves ${s.saves} goals ${s.goals}`).join(' | '));
