// bots.js: a simple practice bot so offline matches have teammates and opponents. The nearest car of a team
// attacks from behind the ball toward the other net; the others hold a support spot between the ball and their
// own net. It boosts on long straights, dodges into close low balls, jumps for bouncing ones and lands upright.
// Phase 7 replaces it with the scripted bot and the learning bot.
import { K, NO_INPUT, vec } from './sim.js';
const { V, add, sub, mul, dot, len, norm, rot } = vec;
const clamp1 = x => Math.max(-1, Math.min(1, x));
const flat = a => V(a.x, 0, a.z);

export class Bot {
  constructor(index, skill = 1) { this.i = index; this.skill = skill; this.dodge = 0; this.jumpHold = 0; this.prevJump = false; }
  input(sim) {
    const c = sim.cars[this.i]; if (c.demolished || !sim.ball || !sim.ball.isEnabled()) return NO_INPUT;
    const b = c.body, p = b.translation(), q = b.rotation(), v = b.linvel(), speed = len(v);
    const fwd = rot(q, V(0, 0, 1)), up = rot(q, V(0, 1, 0)), right = rot(q, V(-1, 0, 0));
    const ball = sim.ball.translation(), bv = sim.ball.linvel(), sign = c.team === 'blue' ? 1 : -1;
    const oppNet = V(0, 0, sign * 150), ownNet = V(0, 0, -sign * 150);
    // where the ball will be by the time we could reach it (rough)
    const tReach = Math.min(1.2, len(flat(sub(ball, p))) / Math.max(20, speed + 10));
    const bp = add(ball, mul(flat(bv), tReach));
    // role: the team's car closest to the ball attacks
    const mates = sim.cars.filter(o => o.team === c.team && !o.demolished);
    const dist = o => len(flat(sub(ball, o.body.translation())));
    const attacker = mates.reduce((a, o) => (dist(o) < dist(a) ? o : a), mates[0]) === c;
    const kickoff = len(bv) < 0.1 && Math.abs(ball.x) < 0.5 && Math.abs(ball.z) < 0.5;
    let target, wantBoost = false;
    if (attacker) {
      const aim = norm(flat(sub(oppNet, bp)));
      const behind = sub(bp, mul(aim, 5));
      const dBall = len(flat(sub(bp, p)));
      // on the wrong side of the ball: swing round it toward our own net first
      const wrongSide = sign * (p.z - bp.z) > 2;
      target = wrongSide ? add(bp, V(p.x > bp.x ? 10 : -10, 0, -sign * 12)) : dBall < 14 || kickoff ? bp : behind;
      wantBoost = kickoff || dBall > 30 || (!wrongSide && dBall < 20 && sign * (oppNet.z - bp.z) < 60);
    } else {
      target = add(mul(ownNet, 0.6), mul(flat(bp), 0.4)); target.x *= 0.6;
      wantBoost = len(flat(sub(target, p))) > 60;
    }
    const to = sub(target, p), dT = len(flat(to));
    const grounded = c.contacts >= 3;
    const out = { ...NO_INPUT };
    if (this.dodge > 0) { // finishing a dodge: second press with the stick forward
      this.dodge--; out.throttle = 1; out.pitch = 1;
      out.jump = this.dodge === 0; out.yaw = clamp1(Math.atan2(dot(to, right), dot(to, fwd)) * 1.5);
      return out;
    }
    if (grounded) {
      const ang = Math.atan2(dot(to, right), dot(to, fwd));
      out.steer = clamp1(ang * 2.6); out.throttle = 1;
      out.handbrake = Math.abs(ang) > 1.7 && speed > 15;
      out.boost = wantBoost && Math.abs(ang) < 0.3 && c.boost > 5 && speed < 64 * this.skill;
      const dBall = len(sub(ball, p));
      // dodge into a close, low ball that is in front of us
      if (attacker && dBall < (kickoff ? 11 : 7.5) && ball.y < 5 && Math.abs(ang) < 0.35 && speed > 18) { out.jump = true; this.dodge = 8; }
      // jump for a ball bouncing just above
      else if (attacker && ball.y > 5.5 && ball.y < 12 && len(flat(sub(ball, p))) < 9 && bv.y < 3) { out.jump = true; this.jumpHold = 20; }
    } else {
      // in the air: keep the jump held a little, then turn wheels-down and face the target
      if (this.jumpHold > 0) { this.jumpHold--; out.jump = true; }
      const rollErr = Math.atan2(rot(q, V(1, 0, 0)).y, up.y); // 0 when level; positive when the left side is high
      out.roll = clamp1(-rollErr * 1.5);
      out.pitch = Math.abs(rollErr) < 1.2 ? clamp1(fwd.y * 2.2) : 0;
      out.yaw = clamp1(Math.atan2(dot(to, right), dot(to, fwd)) * 1.2);
      out.throttle = 1;
    }
    this.prevJump = out.jump;
    return out;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// ScriptedBot (Phase 7, stage A). Each tick it predicts the ball 4 s ahead, finds the earliest point it can reach
// in time, and picks a job: shoot at the far net, clear from its own, shadow between ball and net, or collect boost.
// Teammates rotate: the car that can reach the ball first goes; the next supports; the last guards the net.
// Kickoffs have their own routine. Difficulty = how stale its view of the ball and opponents is (reaction delay)
// and how much its aim wanders (aim noise).
export const SKILLS = {
  rookie: { delay: 30, noise: 0.35, aerials: false, maxBoostUse: 0.5, dodges: false, speedCap: 48 },
  pro: { delay: 8, noise: 0.09, aerials: true, maxBoostUse: 0.9, dodges: true },
  allstar: { delay: 2, noise: 0.03, aerials: true, maxBoostUse: 1, dodges: true },
};
const BALL_R = () => K.ball.radius, GOAL_Z = 145;
// switches for testing which behaviours help (all on by default)
const DODGE_AT = +((typeof process !== 'undefined' && process.env && process.env.SB_DODGE) || 7);
const OFF = new Set(((typeof process !== 'undefined' && process.env && process.env.SB_OFF) || '').split(',').filter(Boolean));

// ball path: gravity, drag, and bounces off the floor, walls, ceiling and back walls (open where the net is)
export function predictBall(p0, v0, seconds = 4, dt = 1 / 60) {
  const R = BALL_R(), out = []; let p = { ...p0 }, v = { ...v0 };
  for (let t = dt; t <= seconds + 1e-9; t += dt) {
    v = mul(add(v, V(0, -K.gravity * dt, 0)), 1 / (1 + dt * K.ball.drag)); p = add(p, mul(v, dt));
    if (p.y < R && v.y < 0) { p.y = R; v.y *= -0.6; v.x *= 0.9; v.z *= 0.9; }
    if (p.y > 68 - R && v.y > 0) { p.y = 68 - R; v.y *= -0.6; }
    if (Math.abs(p.x) > 110 - R && p.x * v.x > 0) { p.x = Math.sign(p.x) * (110 - R); v.x *= -0.6; }
    const inMouth = Math.abs(p.x) < 26 - R && p.y < 17.5 - R;
    if (Math.abs(p.z) > GOAL_Z - R && p.z * v.z > 0 && !inMouth) { p.z = Math.sign(p.z) * (GOAL_Z - R); v.z *= -0.6; }
    out.push({ t, p, v });
    if (Math.abs(p.z) > GOAL_Z + R) break; // in a net
  }
  return out;
}
const flatLen = a => Math.hypot(a.x, a.z);
const angTo = (fwd, right, to) => Math.atan2(dot(to, right), dot(to, fwd));

export class ScriptedBot {
  constructor(index, skill = 'pro', seed = index + 1) {
    this.i = index; this.skill = typeof skill === 'string' ? SKILLS[skill] : skill; this.skillName = skill;
    this.hist = []; this.rng = mulberry(seed); this.noise = 0; this.noiseFor = -1;
    this.mode = 'drive'; this.t = 0; this.kick = 0;
  }
  // the bot's view of the world: its own car now, everything else as it was `delay` ticks ago
  observe(sim) {
    const s = { ball: { p: sim.ball.translation(), v: sim.ball.linvel(), on: sim.ball.isEnabled() }, cars: sim.cars.map(c => ({ p: c.body.translation(), v: c.body.linvel(), team: c.team, demo: c.demolished, boost: c.boost })) };
    this.hist.push(s); if (this.hist.length > 40) this.hist.shift();
    return this.hist[Math.max(0, this.hist.length - 1 - this.skill.delay)];
  }
  input(sim) {
    const c = sim.cars[this.i], view = this.observe(sim); this.t++;
    if (c.demolished || !view.ball.on) { this.mode = 'drive'; this.stuck = 0; return NO_INPUT; }
    const b = c.body, p = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel(), speed = len(v);
    const fwd = rot(q, V(0, 0, 1)), up = rot(q, V(0, 1, 0)), right = rot(q, V(-1, 0, 0));
    const sign = c.team === 'blue' ? 1 : -1, oppNet = V(0, 6, sign * (GOAL_Z + 4)), ownNet = V(0, 0, -sign * GOAL_Z);
    const grounded = c.contacts >= 3, ball = view.ball;
    // air states first: an aerial or jump shot in progress, or getting the wheels down
    if (!grounded) return this.air(c, p, q, v, w, fwd, up, right, view);
    this.mode = 'drive';
    const path = predictBall(ball.p, ball.v, 4);
    // kickoff
    const kickoff = len(ball.v) < 0.05 && Math.abs(ball.p.x) < 0.5 && Math.abs(ball.p.z) < 0.5;
    const mates = sim.cars.filter(o => o.team === c.team && !o.demolished);
    const reach = o => this.reachTime(o, ball.p);
    this.role = 'kickoff';
    if (kickoff) {
      const first = mates.reduce((a, o) => reach(o) < reach(a) - 0.05 || (Math.abs(reach(o) - reach(a)) < 0.05 && o.body.translation().x * sign < a.body.translation().x * sign) ? o : a, mates[0]);
      if (first === c) return this.driveAt(c, ball.p, fwd, right, speed, 0, { boost: true, dodgeAt: 12, kick: true });
      const backPost = V(sign * 8 * (p.x > 0 ? 1 : -1), 0, -sign * (GOAL_Z - 12));
      return this.driveAt(c, mates.length > 2 && mates.indexOf(c) === mates.length - 1 ? backPost : this.nearestPad(sim, p, -sign, true) || backPost, fwd, right, speed, 0, { boost: c.boost > 20 });
    }
    // intercept: the earliest predicted ball we can reach in time, approached so the hit sends it at the far net
    const intercept = this.findIntercept(c, path, oppNet, ownNet, sign);
    const myT = intercept ? intercept.t : 9;
    // roles: compare our time to the ball with our teammates' (they are judged on their own reach times)
    // every teammate judged the same way: its own intercept time, plus a penalty for being on the wrong side of the ball
    const timeOf = o => { const it = o === c ? intercept : this.findIntercept(o, path, oppNet, ownNet, sign); return (it ? it.t : 9) + (sign * (o.body.translation().z - ball.p.z) > 0 ? 1.0 : 0); };
    const order = mates.map(o => ({ o, t: timeOf(o) })).sort((a, b) => a.t - b.t || a.o.index - b.o.index);
    const rank = order.findIndex(x => x.o === c);
    const danger = path.some(s => sign * s.p.z < -(GOAL_Z - 2) && Math.abs(s.p.x) < 26);
    // the other team: if one of them gets there clearly first, the first man shadows (goal-side) rather than chasing
    const opps = sim.cars.filter(o => o.team !== c.team && !o.demolished);
    const oppT = opps.length ? Math.min(...opps.map(o => this.reachTime(o, ball.p))) : 9;
    const goalSide = sign * (p.z - ball.p.z) < -4;
    const ballFar = sign * ball.p.z > -GOAL_Z + 65; // near our net we challenge rather than wait
    if (!OFF.has('shadow') && mates.length === 1 && rank === 0 && oppT + 0.35 < myT && !danger && ballFar && (!goalSide || flatLen(sub(ball.p, p)) > 25)) {
      if (c.boost < 25) { const pad = this.nearestPad(sim, p, -sign, false); if (pad && flatLen(sub(pad, p)) < 40) return this.driveAt(c, pad, fwd, right, speed, 0, {}); }
      const spot = add(ownNet, mul(sub(V(ball.p.x * 0.6, 0, ball.p.z), ownNet), 0.4)); this.role = 'shadow';
      return this.driveAt(c, spot, fwd, right, speed, 0, { boost: flatLen(sub(spot, p)) > 40, faceBall: ball.p });
    }
    if (rank === 0 || danger && rank === order.length - 1 && sign * (p.z - ball.p.z) < 0) {
      this.role = intercept ? 'attack' : 'chase';
      if (intercept) return this.attack(c, intercept, p, fwd, right, speed, sign, oppNet, ownNet, danger);
      // nothing reachable in the next 4 s: head for where the ball will land, goal-side of it
      const last = path[Math.min(path.length - 1, 90)].p;
      return this.driveAt(c, V(last.x, 0, last.z - sign * 6), fwd, right, speed, 0, { boost: true });
    }
    // support: collect boost if low, otherwise shadow between ball and our net (last man stays near the posts)
    this.role = 'support';
    if (c.boost < 30 && rank < order.length - 1) { this.role = 'boost'; const pad = this.nearestPad(sim, p, -sign * 0.2, false); if (pad) return this.driveAt(c, pad, fwd, right, speed, 0, { boost: false }); }
    const depth = rank === order.length - 1 && order.length > 2 ? 0.18 : 0.45; // a deep keeper only in 3v3
    const spot = add(ownNet, mul(sub(V(ball.p.x * 0.7, 0, ball.p.z), ownNet), depth));
    return this.driveAt(c, spot, fwd, right, speed, 0, { boost: flatLen(sub(spot, p)) > 50, faceBall: ball.p });
  }
  reachTime(o, target) {
    const p = o.body.translation(), v = o.body.linvel(), q = o.body.rotation(), fwd = rot(q, V(0, 0, 1)), to = sub(target, p), d = flatLen(to);
    const ang = Math.abs(Math.atan2(dot(to, rot(q, V(-1, 0, 0))), dot(to, fwd)));
    const v0 = Math.max(0, dot(v, fwd)), boost = o.boost > 10 ? 1 : 0;
    const a = 30 + boost * 25, vmax = boost ? 69 : 42;
    const tAcc = Math.max(0, (vmax - v0) / a), dAcc = v0 * tAcc + 0.5 * a * tAcc * tAcc;
    const tDrive = d <= dAcc ? (-v0 + Math.sqrt(v0 * v0 + 2 * a * d)) / a : tAcc + (d - dAcc) / vmax;
    return tDrive + ang * 0.45;
  }
  findIntercept(c, path, oppNet, ownNet, sign) {
    const R = BALL_R(), p = c.body.translation();
    for (const s of path) {
      if (s.t < 0.05) continue;
      const h = s.p.y;
      const air = h > 12, jump = h > 5 && !air;
      if (air && !(this.skill.aerials && c.boost > 25 && h < 40)) continue;
      // aim: from the ball toward the far net; when the ball is deep in our half, toward the nearer side instead
      let aim = norm(V(oppNet.x - s.p.x, 0, oppNet.z - s.p.z));
      if (sign * s.p.z < -60) aim = norm(V(Math.sign(s.p.x || 1) * 0.8, 0, sign * 0.6));
      const hit = sub(s.p, mul(aim, R + c.dims.L * 0.45));
      const extra = air ? 0.25 + h / 30 : jump ? 0.15 + h / 40 : 0;
      const tc = this.reachTime(c, hit) + extra;
      if (tc <= s.t) return { ...s, hit, aim, air, jump, h };
    }
    return null;
  }
  attack(c, it, p, fwd, right, speed, sign, oppNet, ownNet, danger) {
    // aim noise: a fresh small error for each new target
    if (this.noiseFor !== Math.round(it.t * 4)) { this.noiseFor = Math.round(it.t * 4); this.noise = (this.rng() - 0.5) * 2 * this.skill.noise; }
    const aim = rotY(it.aim, this.noise), hit = add(it.p, mul(aim, -(BALL_R() + c.dims.L * 0.45)));
    // line up: when coming in from the side, aim first at a point further behind the ball along the shot line
    const toBall = sub(V(it.p.x, 0, it.p.z), p), dB = flatLen(toBall), off = Math.acos(Math.max(-1, Math.min(1, dot(norm(toBall), aim))));
    let goal = it.jump || it.air ? V(hit.x, 0, hit.z) : hit;
    if (!OFF.has('lineup') && off > 0.45 && dB > 9) goal = sub(goal, mul(aim, Math.min(18, dB * 0.45) * Math.min(1, off)));
    // past the ball: loop round it on our side of the shot line instead of driving through it
    if (!OFF.has('loop') && off > 1.5) { const perp = V(aim.z, 0, -aim.x), side = dot(sub(p, it.p), perp) >= 0 ? 1 : -1; goal = add(sub(V(it.p.x, 0, it.p.z), mul(aim, 12)), mul(perp, side * 9)); }
    const out = this.driveAt(c, goal, fwd, right, speed, dB < 20 ? it.t : 0, { boost: true, dodgeAt: this.skill.dodges && !it.jump && !it.air ? DODGE_AT : 0, ballP: it.p, slowBall: len(it.v) < 10 });
    // start a jump shot or an aerial when lined up and the timing fits
    const to = sub(V(it.p.x, 0, it.p.z), p), ang = Math.abs(angTo(fwd, right, to));
    if (!OFF.has('jumps') && (it.jump || it.air) && ang < 0.35) {
      const tJump = it.air ? 0.2 + it.h / 22 : 0.25 + (it.h - 4) / 16;
      if (it.t <= tJump + 0.05) { out.jump = true; this.mode = it.air ? 'aerial' : 'jumpshot'; this.target = it.p; this.tTarget = it.t; this.t0 = 0; }
    }
    return out;
  }
  // drive toward a point, arriving at time `when` (0: as fast as sensible)
  driveAt(c, target, fwd, right, speed, when, o = {}) {
    const p = c.body.translation(), to = sub(target, p), d = flatLen(to), ang = angTo(fwd, right, to);
    const out = { ...NO_INPUT };
    // stuck against something: back off for half a second
    if (speed < 2 && this.lastThrottle > 0.5) this.stuck = (this.stuck || 0) + 1; else if (speed > 4) this.stuck = 0;
    if (this.stuck > 60) { if (this.stuck > 120) this.stuck = 0; return { ...out, throttle: -1, steer: ang > 0 ? -1 : 1 }; }
    out.steer = Math.max(-1, Math.min(1, ang * 3.2));
    out.handbrake = Math.abs(ang) > 1.9 && speed > 12;
    // arrive on time, but never softly: a hit needs speed behind it
    if (OFF.has('timing')) when = 0;
    const cap = this.skill.speedCap || 69;
    const want = when > 0.05 ? Math.min(cap, Math.max(d / when, o.slowBall ? 45 : 0)) : cap;
    const fv = dot(c.body.linvel(), fwd);
    if (o.faceBall && d < 6) { out.throttle = fv > 2 ? -0.3 : 0; out.steer = Math.max(-1, Math.min(1, angTo(fwd, right, sub(o.faceBall, p)) * 3)); return out; }
    out.throttle = fv < want - 2 ? 1 : fv > want + 6 ? -0.5 : 0.25;
    if (Math.abs(ang) > 2.6 && d < 15) out.throttle = 1;
    this.lastThrottle = out.throttle;
    out.boost = !!o.boost && fv < want - 4 && Math.abs(ang) < 0.3 && c.boost > (1 - this.skill.maxBoostUse) * 100 * 0.4 && fv < 66;
    // dodge into a close low ball in front of us
    if (o.dodgeAt && o.ballP && c.contacts >= 3) {
      const db = len(sub(o.ballP, p)), ab = Math.abs(angTo(fwd, right, sub(o.ballP, p)));
      if (db < o.dodgeAt && ab < 0.3 && speed > 15 && o.ballP.y < 5) { out.jump = true; this.mode = 'dodge'; this.t0 = 0; this.dodgeYaw = Math.max(-1, Math.min(1, angTo(fwd, right, sub(o.ballP, p)) * 2)); }
    }
    return out;
  }
  // in the air: finish a dodge, fly an aerial, or turn wheels-down to land
  air(c, p, q, v, w, fwd, up, right, view) {
    this.t0 = (this.t0 || 0) + 1; const out = { ...NO_INPUT, throttle: 1 };
    if (this.mode === 'dodge') {
      if (this.t0 < 6) { out.jump = this.t0 < 3; return out; }
      if (this.t0 === 6 || this.t0 === 7) { out.jump = this.t0 === 7; out.pitch = 1; out.yaw = this.dodgeYaw || 0; return out; }
      this.mode = 'land';
    }
    if (this.mode === 'jumpshot') {
      out.jump = this.t0 < 14;
      if (this.t0 > 14 && len(sub(view.ball.p, p)) < 8 && !c.usedSecond) { out.jump = true; out.pitch = 1; out.yaw = Math.max(-1, Math.min(1, angTo(fwd, right, sub(view.ball.p, p)) * 2)); this.mode = 'land'; }
      if (this.t0 > 90) this.mode = 'land';
      if (out.jump || this.t0 < 14) return out;
    }
    if (this.mode === 'aerial' && this.t0 < 240) {
      out.jump = this.t0 < 15;
      const target = view.ball.p, toT = sub(target, p), dist = len(toT);
      // aim the nose at the ball, a little above to beat gravity, and boost when roughly facing it
      const want = norm(add(toT, V(0, Math.min(8, dist * 0.15), 0)));
      out.pitch = 0; out.yaw = 0; out.roll = 0;
      const cmd = this.orient(q, w, want, V(0, 1, 0));
      Object.assign(out, cmd);
      out.boost = dot(fwd, want) > 0.85 && c.boost > 0;
      if (dist < 6 && !c.usedSecond) { out.jump = true; out.pitch = 1; this.mode = 'land'; }
      if (dot(v, toT) < -2 && dist > 15) this.mode = 'land';
      return out;
    }
    this.mode = 'land';
    // landing: nose along the velocity, roof to the sky
    const flatV = norm(V(v.x, 0, v.z)), want = len(V(v.x, 0, v.z)) > 3 ? flatV : norm(V(fwd.x, 0, fwd.z));
    return { ...out, ...this.orient(q, w, want, V(0, 1, 0)) };
  }
  // point the nose along `f` and the roof along `u` with a small PD controller on the car's body rates
  orient(q, w, f, u) {
    const fwd = rot(q, V(0, 0, 1)), up = rot(q, V(0, 1, 0));
    const e = add(mul(crossV(fwd, f), 1), mul(crossV(up, u), 0.5));
    const el = unrotV(q, e), wl = unrotV(q, w);
    const kp = 5, kd = 1;
    const wx = el.x * kp - wl.x * kd, wy = el.y * kp - wl.y * kd, wz = el.z * kp - wl.z * kd;
    return { pitch: Math.max(-1, Math.min(1, wx)), yaw: Math.max(-1, Math.min(1, -wy)), roll: Math.max(-1, Math.min(1, wz)) };
  }
  nearestPad(sim, p, half, bigOnly) {
    let best = null, bd = 1e9;
    for (const pad of sim.pads) {
      if (!pad.active || (bigOnly && !pad.big)) continue;
      if (half && Math.sign(pad.pos.z || 1) !== Math.sign(half) && Math.abs(pad.pos.z) > 20) continue;
      const d = Math.hypot(pad.pos.x - p.x, pad.pos.z - p.z) * (pad.big ? 0.6 : 1);
      if (d < bd) { bd = d; best = pad.pos; }
    }
    return best ? V(best.x, 0, best.z) : null;
  }
}
const crossV = (a, b) => V(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const unrotV = (q, a) => vec.unrot(q, a);
const rotY = (a, ang) => { const c = Math.cos(ang), s = Math.sin(ang); return V(a.x * c + a.z * s, a.y, -a.x * s + a.z * c); };
function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
