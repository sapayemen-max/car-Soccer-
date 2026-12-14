import { newMatch } from './test-match.mjs';
import { ScriptedBot } from '../bots.js';
import { NO_INPUT } from '../sim.js';
const setups = [[0, 20, 0], [30, 30, 0], [-35, 40, 30], [40, 80, -40], [0, 100, 0], [-60, 50, 90]];
let scored = 0;
for (const [cx, cz, yaw] of setups) {
  const m = newMatch('free', 1, 5), s = m.sim, c = s.cars[0], bot = new ScriptedBot(0, 'allstar', 3);
  const h = yaw * Math.PI / 360; c.body.setTranslation({ x: cx, y: 0.05, z: cz }, true); c.body.setRotation({ x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) }, true);
  s.ball.setTranslation({ x: 0, y: 3.2, z: 75 }, true);
  let first = null, goal = false, t = 0;
  for (; t < 120 * 7 && !goal; t++) { m.step([bot.input(s)]); for (const e of m.events) { if (e.type === 'hit' && !first) { const v = s.ball.linvel(), p = s.ball.translation(); first = { v: [v.x, v.y, v.z].map(n => n.toFixed(1)).join(','), towardGoal: (Math.atan2(v.x, v.z) * 180 / Math.PI).toFixed(0), needed: (Math.atan2(0 - p.x, 150 - p.z) * 180 / Math.PI).toFixed(0), mode: bot.mode }; } if (e.type === 'goal') goal = true; } m.events.length = 0; }
  if (goal) scored++;
  console.log(`car at (${cx}, ${cz}) facing ${yaw}°: first touch ${first ? `ball heading ${first.towardGoal}° (goal at ${first.needed}°), velocity ${first.v}` : 'none'}; ${goal ? 'GOAL after ' + (t / 120).toFixed(1) + ' s' : 'no goal in 7 s'}`);
}
console.log(`scored ${scored} of ${setups.length}`);
