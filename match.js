// match.js: one match as a small state machine around a Sim. The same code runs offline in the page and on the
// server: countdown, kickoff from the map's markers, a 5:00 clock, goals with a replay, overtime and results.
import { K, NO_INPUT, vec } from './sim.js';
const { V, add, sub, mul, dot, len } = vec;

export const MODES = {
  duel: { name: '1v1', perTeam: 1 },
  doubles: { name: '2v2', perTeam: 2 },
  standard: { name: '3v3', perTeam: 3 },
  free: { name: 'Free play', perTeam: 1, solo: true, freeplay: true },
  training: { name: 'Training', perTeam: 1, solo: true, training: true },
};
export const KICKOFF_SLOTS = ['wing_left', 'wing_right', 'mid_left', 'mid_right', 'back'];
export const POINTS = { goal: 100, assist: 50, save: 50, shot: 20, demo: 25, touch: 2 };
const T = { countdown: 3, goalPause: 2.5, replay: 5, freeGoal: 1.5, trainGoal: 1.5, trainTimeout: 10, overtimeWait: 1.5 };
const GOAL_Z = 145, MOUTH_X = 26, MOUTH_Y = 17.5;

// training pack: saved shot setups (car spot and heading, ball spot and motion), all at the orange net
export const TRAINING_PACK = [
  { name: 'Rolling ball, center', car: { pos: V(0, 0, 40), yaw: 0 }, ball: { pos: V(0, 3.2, 75), vel: V(0, 0, 6) } },
  { name: 'Cross from the left', car: { pos: V(-30, 0, 50), yaw: 20 }, ball: { pos: V(-70, 3.2, 110), vel: V(26, 0, 2) } },
  { name: 'Bouncing ball', car: { pos: V(10, 0, 30), yaw: 0 }, ball: { pos: V(10, 14, 80), vel: V(0, 4, 10) } },
  { name: 'Wall pass on the right', car: { pos: V(50, 0, 40), yaw: -15 }, ball: { pos: V(80, 12, 95), vel: V(-18, 10, 4) } },
  { name: 'Aerial at the far post', car: { pos: V(0, 0, 60), yaw: 0 }, ball: { pos: V(18, 22, 118), vel: V(-2, 6, 0) } },
];

export function mulberry32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const yawQuat = deg => { const a = deg * Math.PI / 360; return { x: 0, y: Math.sin(a), z: 0, w: Math.cos(a) }; };

// would the ball, left alone, go into the net at this end (sign -1: blue net at -z, +1: orange net at +z)?
export function headingIntoNet(pos, vel, sign, seconds = 3) {
  let p = { ...pos }, v = { ...vel }; const dt = 1 / 60, R = K.ball.radius, g = K.gravity;
  for (let t = 0; t < seconds; t += dt) {
    v = mul(add(v, V(0, -g * dt, 0)), 1 / (1 + dt * K.ball.drag)); p = add(p, mul(v, dt));
    if (p.y < R) { p.y = R; if (v.y < 0) v.y *= -K.ball.restitution; }
    if (Math.abs(p.x) > 110 - R) return false;
    if (sign * p.z >= GOAL_Z - R) return Math.abs(p.x) < MOUTH_X - R * 0.5 && p.y < MOUTH_Y;
    if (sign * v.z <= 0 && len(v) < 2) return false;
  }
  return false;
}

export class Match {
  // sim: a Sim whose cars are already ordered blue team first. opts: { mode, minutes, seed, overtime }
  constructor(sim, opts = {}) {
    this.sim = sim; this.mode = MODES[opts.mode || 'doubles'] || MODES.doubles; this.modeId = opts.mode || 'doubles';
    this.length = (opts.minutes ?? 5) * 60; this.rng = mulberry32(opts.seed ?? 1);
    this.events = []; this.score = { blue: 0, orange: 0 }; this.overtime = false; this.winner = null;
    this.stats = sim.cars.map(c => ({ car: c.index, team: c.team, goals: 0, assists: 0, saves: 0, shots: 0, demos: 0, touches: 0, points: 0 }));
    this.touchLog = []; this.replayBuf = []; this.replay = null; this.trainIndex = 0; this.trainResults = [];
    this.clock = this.length; this.phase = 'idle'; this.phaseTime = 0; this.spawns = [];
    const ms = sim.arenaData.markers;
    this.slot = (team, name) => { const m = ms[`Spawn_${team === 'blue' ? 'Blue' : 'Orange'}_${name}`]; return m ? { pos: V(m.pos.x, 0, m.pos.z), quat: m.quat } : null; };
  }
  get time() { return this.sim.time; }
  emit(type, data = {}) { this.events.push({ type, time: this.sim.time, ...data }); }
  start() { this.mode.training ? this.trainingSetup(0) : this.kickoff(); }

  // kickoff: each team gets distinct kickoff markers, mirrored between the teams, then a 3 s countdown
  kickoff() {
    const s = this.sim, slots = [...KICKOFF_SLOTS];
    for (let i = slots.length - 1; i > 0; i--) { const j = Math.floor(this.rng() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
    s.resetAll();
    const counter = { blue: 0, orange: 0 };
    for (const c of s.cars) { const sp = this.slot(c.team, slots[counter[c.team]++ % slots.length]); if (sp) { c.spec.spawn = sp; c.reset(sp, K.kickoffBoost); } }
    s.events.length = 0; this.touchLog = [];
    this.setPhase(this.mode.freeplay ? 'live' : 'countdown');
    this.emit('kickoff', { slots: s.cars.map(c => c.spec.spawn) });
  }
  setPhase(p) { this.phase = p; this.phaseTime = 0; this.emit('phase', { phase: p }); }

  trainingSetup(i) {
    const s = this.sim, shot = TRAINING_PACK[i % TRAINING_PACK.length]; this.trainIndex = i;
    s.resetAll(100);
    const me = s.cars[0], sp = { pos: shot.car.pos, quat: yawQuat(shot.car.yaw) }; me.spec.spawn = sp; me.reset(sp, 100);
    s.ball.setTranslation(shot.ball.pos, true); s.ball.setLinvel(V(), true); s.ball.setAngvel(V(), true);
    s.events.length = 0; this.setPhase('setup'); this.emit('training', { index: i, name: shot.name, count: TRAINING_PACK.length });
  }

  // one 1/120 s tick. inputs: one per car
  step(inputs) {
    const s = this.sim, dt = K.dt; this.phaseTime += dt;
    switch (this.phase) {
      case 'countdown': // cars and ball held on their spots
        if (this.phaseTime >= T.countdown) { this.setPhase('live'); this.emit('go'); }
        s.time += dt; s.tick++; break;
      case 'setup': { // training: the ball waits until the player moves
        const moved = inputs[0] && (inputs[0].throttle || inputs[0].steer || inputs[0].jump || inputs[0].boost);
        if (moved) { const shot = TRAINING_PACK[this.trainIndex % TRAINING_PACK.length]; s.ball.setLinvel(shot.ball.vel, true); this.setPhase('live'); s.step(inputs); }
        else { s.time += dt; s.tick++; }
        break;
      }
      case 'live': this.live(inputs); break;
      case 'goal': // the ball is gone; cars keep driving until the replay
        if (s.ball.isEnabled()) s.ball.setEnabled(false);
        s.step(inputs); s.events.length = 0;
        if (this.mode.freeplay && this.phaseTime >= T.freeGoal) { s.resetBall(); this.setPhase('live'); }
        else if (this.mode.training && this.phaseTime >= T.trainGoal) this.trainingSetup(this.trainIndex + 1);
        else if (!this.mode.solo && this.phaseTime >= T.goalPause) { this.replay = { frames: this.goalFrames, t: 0 }; this.setPhase('replay'); }
        break;
      case 'replay':
        s.time += dt; s.tick++;
        if (this.phaseTime >= T.replay) this.endReplay();
        break;
      case 'timeup': // 0:00 with the scores level: a short pause, then overtime from kickoff
        s.time += dt; s.tick++;
        if (this.phaseTime >= T.overtimeWait) { this.overtime = true; this.clock = 0; this.emit('overtime'); this.kickoff(); }
        break;
    }
    // replay ring: the last 6 s of positions for cars and ball
    this.replayBuf.push(this.frame()); if (this.replayBuf.length > 720) this.replayBuf.shift();
  }
  skipReplay() { if (this.phase === 'replay') this.endReplay(); }
  endReplay() {
    this.replay = null;
    if (this.decided()) this.finish(); else this.kickoff();
  }
  decided() { return this.overtime || (this.clock <= 0 && this.score.blue !== this.score.orange); }
  frame() {
    const s = this.sim;
    return { cars: s.cars.map(c => ({ t: c.body.translation(), q: c.body.rotation(), on: !c.demolished, boost: c.boosting })), ball: { t: s.ball.translation(), q: s.ball.rotation(), on: s.ball.isEnabled() }, phase: this.phase };
  }

  live(inputs) {
    const s = this.sim;
    const ballBefore = { p: s.ball.translation(), v: s.ball.linvel() };
    s.step(inputs);
    if (!this.mode.solo) this.clock += this.overtime ? K.dt : -K.dt;
    for (const e of s.events) {
      if (e.type === 'hit') this.onHit(e, ballBefore);
      else if (e.type === 'demolition') { this.add(e.attacker, 'demos'); this.emit('demolition', { attacker: e.attacker, victim: e.victim, pos: e.pos }); }
      else if (e.type === 'goal') this.onGoal(e);
      else if (e.type === 'pad' || e.type === 'respawn') this.emit(e.type, e);
    }
    s.events.length = 0;
    if (this.mode.training && this.phase === 'live' && this.phaseTime > T.trainTimeout) { this.trainResults[this.trainIndex] = false; this.emit('trainingResult', { index: this.trainIndex, scored: false }); this.trainingSetup(this.trainIndex + 1); }
    // time up: the match ends when the ball next touches the floor after 0:00
    if (!this.mode.solo && !this.overtime && this.clock <= 0 && this.phase === 'live') {
      this.clock = 0;
      const b = s.ball.translation();
      if (b.y <= K.ball.radius + 0.25) {
        if (this.score.blue === this.score.orange) this.setPhase('timeup'); else this.finish();
      }
    }
  }
  add(car, stat, n = 1) { const st = this.stats[car]; if (!st) return; st[stat] += n; st.points += (POINTS[stat.replace(/s$/, '')] || 0) * n; }
  onHit(e, before) {
    const s = this.sim, c = s.cars[e.car], own = c.team === 'blue' ? -1 : 1;
    this.add(e.car, 'touches');
    this.touchLog.push({ car: e.car, team: c.team, time: s.time });
    const after = { p: s.ball.translation(), v: s.ball.linvel() };
    this.lastShot = null;
    if (headingIntoNet(before.p, before.v, own) && !headingIntoNet(after.p, after.v, own)) { this.add(e.car, 'saves'); this.emit('save', { car: e.car }); }
    else if (headingIntoNet(after.p, after.v, -own) && !headingIntoNet(before.p, before.v, -own)) { this.add(e.car, 'shots'); this.emit('shot', { car: e.car }); this.lastShot = e.car; }
    this.emit('hit', { car: e.car, speed: e.relSpeed });
  }
  onGoal(e) {
    const s = this.sim, scorerTeam = e.scorer;
    this.score[scorerTeam]++;
    // the scorer is the last toucher from the scoring team; an assist is a teammate's touch in the 5 s before that
    const mine = this.touchLog.filter(t => t.team === scorerTeam);
    const last = s.lastTouch >= 0 && s.cars[s.lastTouch].team === scorerTeam ? s.lastTouch : null;
    const scorer = last ?? null;
    let assist = null;
    if (scorer !== null) {
      const sT = [...mine].reverse().find(t => t.car === scorer);
      const a = [...mine].reverse().find(t => t.car !== scorer && sT && sT.time - t.time <= 5 && t.time <= sT.time);
      if (a) assist = a.car;
      this.add(scorer, 'goals'); if (this.lastShot !== scorer) this.add(scorer, 'shots'); // every goal is also a shot
      if (assist !== null) this.add(assist, 'assists');
    }
    this.goalFrames = this.replayBuf.slice(-600);
    this.emit('goal', { team: scorerTeam, net: e.net, scorer, assist, ownGoal: scorer === null && s.lastTouch >= 0, toucher: s.lastTouch, speed: e.speed, pos: e.pos, score: { ...this.score } });
    if (this.mode.training) { this.trainResults[this.trainIndex] = true; this.emit('trainingResult', { index: this.trainIndex, scored: true }); }
    this.setPhase('goal');
  }
  finish() {
    this.winner = this.score.blue > this.score.orange ? 'blue' : this.score.orange > this.score.blue ? 'orange' : null;
    const pool = this.stats.filter(st => !this.winner || st.team === this.winner);
    const mvp = pool.reduce((b, st) => (!b || st.points > b.points ? st : b), null);
    this.results = { score: { ...this.score }, winner: this.winner, overtime: this.overtime, mvp: mvp ? mvp.car : null, stats: this.stats.map(st => ({ ...st })) };
    this.setPhase('ended'); this.emit('end', this.results);
  }
  clockText() { const t = Math.max(0, this.overtime ? this.clock : Math.ceil(this.clock - 1e-9)); const m = Math.floor(t / 60), sec = Math.floor(t % 60); return (this.overtime ? '+' : '') + m + ':' + String(sec).padStart(2, '0'); }
  countdown() { return this.phase === 'countdown' ? Math.max(1, Math.ceil(T.countdown - this.phaseTime)) : 0; }
}
