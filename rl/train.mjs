// rl/train.mjs: trains the learning bot. Two stages, both on the real simulation:
//   STAGE=bc   imitation: watch the scripted bot play and learn to pick the action it would take
//   STAGE=ppo  self-improvement: PPO against a mix of opponents (scripted bot, practice bot, earlier copies of itself)
// Checkpoints go to rl/ckpt/. Settings by environment variable: ENVS, STEPS, ITERS, SAMPLES, LR, SECONDS, IT0 (first iteration number, to continue a run).
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { parseArenaGLB } from '../sim.js';
import { Bot, ScriptedBot } from '../bots.js';
import { MLP, Adam, softmax, buildObs, nearestAction, OBS_SIZE, ACTIONS, ACTION_REPEAT, LearnedBot } from '../brain.js';
import { Duel } from './env.js';

const env = (k, d) => process.env[k] !== undefined ? +process.env[k] : d;
const STAGE = process.env.STAGE || 'ppo', DIR = new URL('./ckpt/', import.meta.url).pathname;
mkdirSync(DIR, { recursive: true });
await RAPIER.init();
const glb = readFileSync(new URL('../meridian-dome.glb', import.meta.url));
const arena = parseArenaGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const NA = ACTIONS.length, HID = [256, 128];
const load = (name, sizes) => existsSync(DIR + name) ? MLP.fromJSON(JSON.parse(readFileSync(DIR + name))) : new MLP(sizes);
const policy = load('policy.json', [OBS_SIZE, ...HID, NA]), value = load('value.json', [OBS_SIZE, ...HID, 1]);
const save = (tag = '') => { writeFileSync(DIR + 'policy.json', JSON.stringify(policy)); writeFileSync(DIR + 'value.json', JSON.stringify(value)); if (tag) writeFileSync(DIR + `policy-${tag}.json`, JSON.stringify(policy)); };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const deadline = Date.now() + env('SECONDS', 1e9) * 1000;
const shuffle = n => { const a = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

if (STAGE === 'bc') {
  // ---- imitation: the scripted bot drives blue (its controls snapped to the nearest action); we log what it chose
  const N = env('SAMPLES', 120000), envs = Array.from({ length: env('ENVS', 8) }, () => new Duel(RAPIER, arena));
  const X = new Float32Array(N * OBS_SIZE), Y = new Int32Array(N); let n = 0;
  const teachers = envs.map(() => null), t0 = Date.now();
  envs.forEach((e, k) => { e.reset(new ScriptedBot(1, 'pro', k + 7)); teachers[k] = new ScriptedBot(0, 'pro', k + 1); });
  while (n < N && Date.now() < deadline) {
    for (let k = 0; k < envs.length && n < N; k++) {
      const e = envs[k], s = e.sim, teach = teachers[k];
      // the teacher decides each tick; we take its controls at the decision tick as the label
      const want = teach.input(s), a = nearestAction(want, s.cars[0].contacts >= 3);
      X.set(buildObs(s, 0, e.obs), n * OBS_SIZE); Y[n++] = a;
      const r = e.step(a); for (let j = 1; j < ACTION_REPEAT; j++) teach.input(s); // keep the teacher's memory in step
      if (r.done) { e.reset(new ScriptedBot(1, Math.random() < 0.5 ? 'pro' : 'rookie', n)); teachers[k] = new ScriptedBot(0, 'pro', n + 3); }
    }
    if (n % 20000 < envs.length) log(`collected ${n} samples (${(n / ((Date.now() - t0) / 1000)).toFixed(0)}/s)`);
  }
  log(`training on ${n} samples`);
  const opt = new Adam(policy, env('LR', 1e-3)), B = 256, p = new Float32Array(NA);
  for (let ep = 0; ep < env('EPOCHS', 6); ep++) {
    const idx = shuffle(n); let lossSum = 0, correct = 0;
    for (let s0 = 0; s0 + B <= n; s0 += B) {
      const x = new Float32Array(B * OBS_SIZE); for (let r = 0; r < B; r++) x.set(X.subarray(idx[s0 + r] * OBS_SIZE, (idx[s0 + r] + 1) * OBS_SIZE), r * OBS_SIZE);
      const acts = policy.forward(x, B), out = acts.at(-1), g = new Float32Array(B * NA);
      for (let r = 0; r < B; r++) { softmax(out, r * NA, NA, p); const y = Y[idx[s0 + r]]; lossSum -= Math.log(p[y] + 1e-9); let am = 0; for (let j = 0; j < NA; j++) { g[r * NA + j] = (p[j] - (j === y ? 1 : 0)) / B; if (p[j] > p[am]) am = j; } if (am === y) correct++; }
      policy.backward(acts, g, B); opt.step(1);
    }
    log(`epoch ${ep + 1}: loss ${(lossSum / n).toFixed(3)}, agrees with the teacher ${(100 * correct / n).toFixed(1)}%`);
    save();
  }
  save('bc'); process.exit(0);
}

// ---- PPO ----
const NENV = env('ENVS', 16), T = env('STEPS', 128), ITERS = env('ITERS', 1e9), GAMMA = 0.995, LAM = 0.95, CLIP = 0.2, EPOCHS = 3, MB = 512, ENT = env('ENT', 0.005);
const popt = new Adam(policy, env('LR', 1.5e-4)), vopt = new Adam(value, env('LR', 1.5e-4) * 3);
const pool = readdirSync(DIR).filter(f => /^policy-\d+\.json$/.test(f)).map(f => JSON.parse(readFileSync(DIR + f)));
const pickOpponent = (k) => {
  const r = Math.random();
  if (r < 0.45) return new ScriptedBot(1, 'pro', k + Math.floor(Math.random() * 1e6));
  if (r < 0.6) return new ScriptedBot(1, 'rookie', k + Math.floor(Math.random() * 1e6));
  if (r < 0.75) return new Bot(1);
  return pool.length ? new LearnedBot(1, pool[Math.floor(Math.random() * pool.length)], { greedy: false }) : new LearnedBot(1, policy, { greedy: false });
};
const envs = Array.from({ length: NENV }, () => new Duel(RAPIER, arena));
const obs = envs.map((e, k) => Float32Array.from(e.reset(pickOpponent(k))));
const stats = { ep: 0, ret: 0, goalsFor: 0, goalsAgainst: 0, touches: 0, timeouts: 0 }, epRet = new Float64Array(NENV);
const N = NENV * T, OBS = new Float32Array(N * OBS_SIZE), ACT = new Int32Array(N), LOGP = new Float32Array(N), REW = new Float32Array(N), DONE = new Uint8Array(N), VAL = new Float32Array(N);
const pr = new Float32Array(NA);
const IT0 = env("IT0", 0); // resume numbering after an earlier run
for (let it = IT0 + 1; it <= IT0 + ITERS && Date.now() < deadline; it++) {
  const t0 = Date.now();
  // collect: T steps in each environment, batched through the networks
  for (let t = 0; t < T; t++) {
    const x = new Float32Array(NENV * OBS_SIZE); obs.forEach((o, k) => x.set(o, k * OBS_SIZE));
    const logits = policy.forward(x, NENV).at(-1), vals = value.forward(x, NENV).at(-1);
    for (let k = 0; k < NENV; k++) {
      softmax(logits, k * NA, NA, pr); let a = 0, r = Math.random(); for (a = 0; a < NA - 1; a++) { r -= pr[a]; if (r <= 0) break; }
      const i = t * NENV + k; OBS.set(obs[k], i * OBS_SIZE); ACT[i] = a; LOGP[i] = Math.log(pr[a] + 1e-9); VAL[i] = vals[k];
      const res = envs[k].step(a); REW[i] = res.reward; DONE[i] = res.done ? 1 : 0; epRet[k] += res.reward;
      if (res.info.goal === 1) stats.goalsFor++; if (res.info.goal === -1) stats.goalsAgainst++; if (res.info.touch) stats.touches += res.info.touch; if (res.info.timeout) stats.timeouts++;
      if (res.done) { stats.ep++; stats.ret += epRet[k]; epRet[k] = 0; obs[k] = Float32Array.from(envs[k].reset(pickOpponent(k))); } else obs[k] = Float32Array.from(res.obs);
    }
  }
  const tCollect = Date.now() - t0;
  // advantages (GAE)
  const xl = new Float32Array(NENV * OBS_SIZE); obs.forEach((o, k) => xl.set(o, k * OBS_SIZE)); const lastV = value.forward(xl, NENV).at(-1);
  const ADV = new Float32Array(N), RET = new Float32Array(N);
  for (let k = 0; k < NENV; k++) { let g = 0; for (let t = T - 1; t >= 0; t--) { const i = t * NENV + k, nv = t === T - 1 ? lastV[k] : VAL[(t + 1) * NENV + k], nd = DONE[i] ? 0 : 1; const d = REW[i] + GAMMA * nv * nd - VAL[i]; g = d + GAMMA * LAM * nd * g; ADV[i] = g; RET[i] = g + VAL[i]; } }
  let mean = 0, sq = 0; for (let i = 0; i < N; i++) mean += ADV[i]; mean /= N; for (let i = 0; i < N; i++) sq += (ADV[i] - mean) ** 2; const sd = Math.sqrt(sq / N) + 1e-8;
  // update
  let clipFrac = 0, ent = 0, vloss = 0, cnt = 0;
  for (let ep = 0; ep < EPOCHS; ep++) {
    const idx = shuffle(N);
    for (let s0 = 0; s0 + MB <= N; s0 += MB) {
      const x = new Float32Array(MB * OBS_SIZE); for (let r = 0; r < MB; r++) x.set(OBS.subarray(idx[s0 + r] * OBS_SIZE, (idx[s0 + r] + 1) * OBS_SIZE), r * OBS_SIZE);
      const pa = policy.forward(x, MB), lo = pa.at(-1), gp = new Float32Array(MB * NA);
      const va = value.forward(x, MB), vo = va.at(-1), gv = new Float32Array(MB);
      for (let r = 0; r < MB; r++) {
        const i = idx[s0 + r]; softmax(lo, r * NA, NA, pr);
        const a = ACT[i], adv = (ADV[i] - mean) / sd, ratio = Math.exp(Math.log(pr[a] + 1e-9) - LOGP[i]);
        const clipped = (adv > 0 && ratio > 1 + CLIP) || (adv < 0 && ratio < 1 - CLIP); if (clipped) clipFrac++;
        // d(-min(ratio*adv, clip(ratio)*adv))/dlogits: -adv*ratio*(onehot - p) when not clipped; entropy bonus gradient
        let H = 0; for (let j = 0; j < NA; j++) if (pr[j] > 1e-12) H -= pr[j] * Math.log(pr[j]); ent += H;
        for (let j = 0; j < NA; j++) {
          const dlogp = (j === a ? 1 : 0) - pr[j];
          const dH = -pr[j] * (Math.log(pr[j] + 1e-12) + H); // dH/dlogit_j
          gp[r * NA + j] = ((clipped ? 0 : -adv * ratio * dlogp) - ENT * dH) / MB;
        }
        const e = vo[r] - RET[i]; vloss += e * e; gv[r] = e / MB; cnt++;
      }
      policy.backward(pa, gp, MB); popt.step(0.5);
      value.backward(va, gv, MB); vopt.step(1);
    }
  }
  const tAll = Date.now() - t0;
  if (it % 5 === 0 || it === 1) {
    log(`iter ${it}: ${N} steps (${(N / tCollect * 1000).toFixed(0)}/s collect, ${(tAll / 1000).toFixed(1)} s total); episodes ${stats.ep}, mean return ${(stats.ret / Math.max(1, stats.ep)).toFixed(2)}, goals ${stats.goalsFor}-${stats.goalsAgainst}, touches/ep ${(stats.touches / Math.max(1, stats.ep)).toFixed(1)}, timeouts ${stats.timeouts}; entropy ${(ent / cnt).toFixed(2)}, clip ${(clipFrac / cnt).toFixed(2)}, value loss ${(vloss / cnt).toFixed(2)}`);
    Object.assign(stats, { ep: 0, ret: 0, goalsFor: 0, goalsAgainst: 0, touches: 0, timeouts: 0 });
  }
  if (it % 10 === 0) save();
  if (it % 50 === 0) { save(String(it)); pool.push(JSON.parse(JSON.stringify(policy))); if (pool.length > 8) pool.shift(); }
}
save(); log('done');
