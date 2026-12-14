// Phase 5 done-when: a full 5-minute match driven by recorded inputs runs from countdown to results with no errors,
// including a demolition and an overtime goal. Plays a recorded match through a fresh Match and checks every step.
import { readFileSync } from 'node:fs';
import { newMatch } from './test-match.mjs';
const rec = JSON.parse(readFileSync(process.argv[2]));
const m = newMatch(rec.mode, rec.seed, rec.minutes);
const phases = new Set(), seen = []; let i = 0, errors = 0;
for (const f of rec.inputs) {
  try { m.step(f.map(a => ({ throttle: a[0], steer: a[1], pitch: a[2], yaw: a[3], roll: a[4], jump: !!a[5], boost: !!a[6], handbrake: !!a[7] }))); }
  catch (e) { errors++; console.log('error at tick', i, e.message); }
  phases.add(m.phase); for (const e of m.events) if (['countdown', 'go', 'goal', 'demolition', 'overtime', 'replay', 'end'].includes(e.type) || (e.type === 'phase')) seen.push(e.type === 'phase' ? e.phase : e.type); m.events.length = 0; i++;
}
const r = m.results;
const otGoal = seen.lastIndexOf('goal') > seen.indexOf('overtime') && seen.includes('overtime');
console.log(`${rec.inputs.length} recorded ticks (${(rec.inputs.length / 7200).toFixed(1)} min), errors ${errors}`);
console.log('phases visited:', [...phases].join(' → '));
console.log('result:', JSON.stringify(r.score), 'overtime', r.overtime, 'winner', r.winner, 'MVP car', r.mvp);
console.log('same as the recorded match:', JSON.stringify(r) === JSON.stringify(rec.results));
console.log('countdown → results:', phases.has('countdown') && m.phase === 'ended' && seen.includes('ended') && seen.at(-1) === 'end', '| demolition:', seen.includes('demolition'), '| overtime goal:', otGoal, '| replays shown:', seen.filter(x => x === 'replay').length);
console.log(r.stats.map(s => `car${s.car} ${s.team} g${s.goals} a${s.assists} sv${s.saves} sh${s.shots} d${s.demos} ${s.points}p`).join('\n'));
