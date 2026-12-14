// rl/env.js: a 1v1 training environment around the real Sim. The agent drives blue; the opponent is any bot.
// Episodes start from a kickoff (or, a quarter of the time, a random spread of car and ball) and end on a goal or
// after 45 s. Rewards: goals, touches, shots, saves, boost pickups, and two small shaping terms (moving toward the
// ball, and the ball moving toward the far net).
import { Sim, carSpec, K, NO_INPUT, vec } from '../sim.js';
import { headingIntoNet, KICKOFF_SLOTS } from '../match.js';
import { buildObs, OBS_SIZE, ACTIONS, ACTION_REPEAT } from '../brain.js';
import { CARS } from '../carFactory.js';
const { V, sub, dot, len, norm } = vec;
export const REWARD = { goal: 10, touch: 0.4, hard: 0.6, shot: 1, save: 1.5, boost: 0.15, toBall: 0.03, ballToGoal: 0.08, maxSeconds: 45 };

export class Duel {
  constructor(R, arena, rng = Math.random) {
    this.rng = rng; this.arena = arena;
    this.sim = new Sim(R, arena, [carSpec(CARS[0], 'blue', { pos: V(0, 0, -60), quat: { x: 0, y: 0, z: 0, w: 1 } }), carSpec(CARS[0], 'orange', { pos: V(0, 0, 60), quat: { x: 0, y: 1, z: 0, w: 0 } })], {});
    this.obs = new Float32Array(OBS_SIZE); this.opp = null;
  }
  reset(opponent) {
    const s = this.sim, ms = this.arena.markers; this.opp = opponent; this.t = 0;
    s.resetAll();
    if (this.rng() < 0.75) {
      const slot = KICKOFF_SLOTS[Math.floor(this.rng() * KICKOFF_SLOTS.length)];
      for (const c of s.cars) { const m = ms[`Spawn_${c.team === 'blue' ? 'Blue' : 'Orange'}_${slot}`]; c.reset({ pos: V(m.pos.x, 0, m.pos.z), quat: m.quat }, 33.3); }
    } else {
      const r = (a, b) => a + (b - a) * this.rng();
      for (const c of s.cars) { const y = r(0, Math.PI * 2); c.reset({ pos: V(r(-80, 80), 0, r(-120, 120)), quat: { x: 0, y: Math.sin(y / 2), z: 0, w: Math.cos(y / 2) } }, r(0, 100)); c.body.setLinvel(V(r(-20, 20), 0, r(-20, 20)), true); }
      s.ball.setTranslation(V(r(-80, 80), r(3.2, 25), r(-100, 100)), true); s.ball.setLinvel(V(r(-25, 25), r(-5, 15), r(-25, 25)), true);
    }
    s.events.length = 0;
    return buildObs(s, 0, this.obs);
  }
  // one decision: the agent's action held for ACTION_REPEAT ticks; returns { obs, reward, done, info }
  step(action) {
    const s = this.sim, me = s.cars[0], inp = ACTIONS[action];
    let reward = 0, done = false, info = {};
    const boost0 = me.boost;
    for (let k = 0; k < ACTION_REPEAT && !done; k++) {
      const ballBefore = { p: s.ball.translation(), v: s.ball.linvel() };
      s.step([inp, this.opp ? this.opp.input(s) : NO_INPUT]);
      for (const e of s.events) {
        if (e.type === 'goal') { done = true; const won = e.net === 'orange'; reward += won ? REWARD.goal : -REWARD.goal; info.goal = won ? 1 : -1; }
        else if (e.type === 'hit' && e.car === 0) {
          reward += REWARD.touch + REWARD.hard * Math.min(1, e.relSpeed / 40); info.touch = (info.touch || 0) + 1;
          const after = { p: s.ball.translation(), v: s.ball.linvel() };
          if (headingIntoNet(after.p, after.v, 1) && !headingIntoNet(ballBefore.p, ballBefore.v, 1)) reward += REWARD.shot;
          if (headingIntoNet(ballBefore.p, ballBefore.v, -1) && !headingIntoNet(after.p, after.v, -1)) reward += REWARD.save;
        }
      }
      s.events.length = 0; this.t += K.dt;
    }
    if (me.boost > boost0 + 1) reward += REWARD.boost * (me.boost - boost0) / 100;
    // shaping, per decision
    const p = me.body.translation(), v = me.body.linvel(), b = s.ball.translation(), bv = s.ball.linvel();
    const toB = norm(sub(b, p)); reward += REWARD.toBall * dot(v, toB) / 69;
    const toGoal = norm(sub(V(0, 6, 150), b)); reward += REWARD.ballToGoal * dot(bv, toGoal) / 69;
    if (this.t >= REWARD.maxSeconds) { done = true; info.timeout = 1; }
    return { obs: buildObs(s, 0, this.obs), reward, done, info };
  }
}
