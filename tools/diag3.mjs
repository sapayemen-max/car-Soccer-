import { newMatch } from './test-match.mjs';
import { Bot, ScriptedBot } from '../bots.js';
const m = newMatch('doubles', 3001, 3), bots = m.sim.cars.map((c, i) => c.team === 'blue' ? new ScriptedBot(i, 'pro', i) : new Bot(i));
const roles = [{}, {}]; let t = 0, both = 0, none = 0;
while (m.phase !== 'ended' && t < 120 * 60 * 6) { m.step(bots.map(b => b.input(m.sim))); m.events.length = 0; t++; if (m.phase !== 'live') continue;
  [0, 1].forEach(i => roles[i][bots[i].role] = (roles[i][bots[i].role] || 0) + 1); const a = [0, 1].filter(i => bots[i].role === 'attack' || bots[i].role === 'chase').length; if (a === 2) both++; if (a === 0) none++; }
console.log('score', JSON.stringify(m.score), 'roles', JSON.stringify(roles), 'both attacking', both, 'nobody attacking', none);
console.log((m.results ? m.results.stats : m.stats).map(s => `${s.team} t${s.touches} sh${s.shots} sv${s.saves}`).join(' | '));
