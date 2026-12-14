// net.js: the wire format shared by the server and the browser. Game traffic is binary; control messages are JSON.
//  input packet (client → server): [1][firstTick u32][count u8] then count × 6 bytes, the newest ticks last;
//    each input: throttle, steer, pitch, yaw, roll as int8 (×127), then buttons (jump 1, boost 2, powerslide 4).
//    Every packet repeats the last 4 ticks, so a late or lost packet rarely costs an input.
//  snapshot (server → client), about 44 bytes per car, 25 for the ball, 34 for the pads, 24 of header.
import { K } from './sim.js';

export const MSG = { INPUT: 1, SNAPSHOT: 2 };
export const INPUT_REDUNDANCY = 4;
const q8 = v => Math.max(-127, Math.min(127, Math.round(v * 127)));
const uq8 = b => b / 127;

export function encodeInput(inp, view, o) {
  view.setInt8(o, q8(inp.throttle)); view.setInt8(o + 1, q8(inp.steer)); view.setInt8(o + 2, q8(inp.pitch)); view.setInt8(o + 3, q8(inp.yaw)); view.setInt8(o + 4, q8(inp.roll));
  view.setUint8(o + 5, (inp.jump ? 1 : 0) | (inp.boost ? 2 : 0) | (inp.handbrake ? 4 : 0));
}
export function decodeInput(view, o) {
  const b = view.getUint8(o + 5);
  return { throttle: uq8(view.getInt8(o)), steer: uq8(view.getInt8(o + 1)), pitch: uq8(view.getInt8(o + 2)), yaw: uq8(view.getInt8(o + 3)), roll: uq8(view.getInt8(o + 4)), jump: !!(b & 1), boost: !!(b & 2), handbrake: !!(b & 4) };
}
// quantize an input the way the wire does, so the client predicts with exactly what the server will use
export function quantizeInput(inp) { const buf = new DataView(new ArrayBuffer(6)); encodeInput(inp, buf, 0); return decodeInput(buf, 0); }

export function packInputs(firstTick, list) {
  const buf = new ArrayBuffer(6 + list.length * 6), v = new DataView(buf);
  v.setUint8(0, MSG.INPUT); v.setUint32(1, firstTick); v.setUint8(5, list.length);
  list.forEach((inp, i) => encodeInput(inp, v, 6 + i * 6));
  return buf;
}
export function unpackInputs(buf) {
  const v = new DataView(buf); if (v.byteLength < 6 || v.getUint8(0) !== MSG.INPUT) return null;
  const first = v.getUint32(1), n = v.getUint8(5); if (n > 16 || v.byteLength !== 6 + n * 6) return null;
  const out = []; for (let i = 0; i < n; i++) out.push({ tick: first + i, input: decodeInput(v, 6 + i * 6) });
  return out;
}

// ---- quantized physics state ----
const P = 100, VQ = 100, WQ = 1000; // positions and speeds to 1 cm and 1 cm/s; spin to 1 mrad/s
const i16 = x => Math.max(-32767, Math.min(32767, Math.round(x)));
function putVec(v, o, a, s) { v.setInt16(o, i16(a.x * s)); v.setInt16(o + 2, i16(a.y * s)); v.setInt16(o + 4, i16(a.z * s)); return o + 6; }
function getVec(v, o, s) { return { x: v.getInt16(o) / s, y: v.getInt16(o + 2) / s, z: v.getInt16(o + 4) / s }; }
// rotations: "smallest three", the largest component dropped and its index in 2 bits
function putQuat(v, o, q) {
  const c = [q.x, q.y, q.z, q.w]; let m = 0; for (let i = 1; i < 4; i++) if (Math.abs(c[i]) > Math.abs(c[m])) m = i;
  const sgn = c[m] < 0 ? -1 : 1, rest = c.filter((_, i) => i !== m).map(x => x * sgn);
  v.setUint8(o, m); rest.forEach((x, k) => v.setInt16(o + 1 + k * 2, i16(x * 32767 / Math.SQRT1_2))); return o + 7;
}
function getQuat(v, o) {
  const m = v.getUint8(o), r = [0, 1, 2].map(k => v.getInt16(o + 1 + k * 2) * Math.SQRT1_2 / 32767);
  const big = Math.sqrt(Math.max(0, 1 - r[0] * r[0] - r[1] * r[1] - r[2] * r[2])), c = []; let k = 0;
  for (let i = 0; i < 4; i++) c.push(i === m ? big : r[k++]);
  const l = Math.hypot(...c); return { x: c[0] / l, y: c[1] / l, z: c[2] / l, w: c[3] / l };
}
export const CAR_BYTES = 6 + 7 + 6 + 6 + 2 + 1 + 1 + 1 + 1 + 1 + 2 + 1 + 1 + 1 + 2 + 4 + 6; // 49
export const BALL_BYTES = 6 + 7 + 6 + 6 + 1;
const FLAGS = ['demolished', 'jumping', 'hasJumped', 'usedSecond', 'flipping', 'prevJump', 'grounded', 'supersonic', 'boosting', 'unlimited'];
const tk = s => Math.round(s * K.hz);

// a car's save() (see sim.js) to bytes and back
function putCar(v, o, s, f, tick, lastInput) {
  const F = {}; ['boost', 'demolished', 'respawn', 'jumping', 'jumpTimer', 'jumpTicks', 'hasJumped', 'sinceJump', 'usedSecond', 'flipping', 'flipTimer', 'autoFlip', 'prevJump', 'contacts', 'grounded', 'supersonic', 'boosting', 'steerVis', 'lastHitTick', 'unlimited'].forEach((k, i) => F[k] = s.f[i]);
  o = putVec(v, o, s.t, P); o = putQuat(v, o, s.q); o = putVec(v, o, s.v, VQ); o = putVec(v, o, s.w, WQ);
  let fl = 0; FLAGS.forEach((k, i) => { if (F[k]) fl |= 1 << i; }); v.setUint16(o, fl); o += 2;
  v.setUint8(o++, Math.round(F.boost / 100 * 255)); v.setUint8(o++, Math.min(255, F.jumpTicks)); v.setUint8(o++, Math.min(255, tk(F.sinceJump)));
  v.setUint8(o++, Math.min(255, tk(F.flipTimer))); v.setUint8(o++, Math.min(255, tk(Math.max(0, F.autoFlip)))); v.setUint16(o, Math.min(65535, tk(Math.max(0, F.respawn)))); o += 2;
  v.setUint8(o++, F.contacts); v.setInt8(o++, q8(F.steerVis)); v.setInt8(o++, Math.max(-128, Math.min(127, F.lastHitTick - tick)));
  v.setInt8(o++, q8(s.fd.x)); v.setInt8(o++, q8(s.fd.y));
  s.sl.forEach((x, i) => v.setUint8(o + i, Math.round(x / (K.suspTravel + K.suspStatic) * 255) | 0)); o += 4;
  encodeInput(lastInput, v, o); o += 6;
  return o;
}
function getCar(v, o, tick) {
  const t = getVec(v, o, P); o += 6; const q = getQuat(v, o); o += 7; const vel = getVec(v, o, VQ); o += 6; const w = getVec(v, o, WQ); o += 6;
  const fl = v.getUint16(o); o += 2; const F = {}; FLAGS.forEach((k, i) => F[k] = !!(fl & (1 << i)));
  F.boost = v.getUint8(o++) / 255 * 100; F.jumpTicks = v.getUint8(o++); F.jumpTimer = F.jumpTicks * K.dt; F.sinceJump = v.getUint8(o++) * K.dt;
  F.flipTimer = v.getUint8(o++) * K.dt; F.autoFlip = v.getUint8(o++) * K.dt; F.respawn = v.getUint16(o) * K.dt; o += 2;
  F.contacts = v.getUint8(o++); F.steerVis = uq8(v.getInt8(o++)); F.lastHitTick = tick + v.getInt8(o++);
  const fd = { x: uq8(v.getInt8(o++)), y: uq8(v.getInt8(o++)) };
  const sl = [0, 1, 2, 3].map(i => v.getUint8(o + i) / 255 * (K.suspTravel + K.suspStatic)); o += 4;
  const input = decodeInput(v, o); o += 6;
  const f = ['boost', 'demolished', 'respawn', 'jumping', 'jumpTimer', 'jumpTicks', 'hasJumped', 'sinceJump', 'usedSecond', 'flipping', 'flipTimer', 'autoFlip', 'prevJump', 'contacts', 'grounded', 'supersonic', 'boosting', 'steerVis', 'lastHitTick', 'unlimited'].map(k => F[k]);
  return { o, car: { t, q, v: vel, w, f, fd, sl, wc: sl.map((x, i) => x < K.suspTravel + K.suspStatic - 1e-3) }, input };
}

// snapshot: header (24 bytes), the ball, every car, the pads (remaining recharge in tenths of a second)
// header: [2][tick u32][ack u32][lead i16][clock f32][blue u8][orange u8][flags u8][lastTouch i8][phaseTicks u16][touches u16][phase u8]
export const PHASES = ['idle', 'countdown', 'live', 'goal', 'replay', 'timeup', 'ended', 'setup'];
export function packSnapshot(sim, match, ack, lead, lastInputs) {
  const s = sim.save(), n = s.cars.length, buf = new ArrayBuffer(24 + BALL_BYTES + n * CAR_BYTES + s.pads.length), v = new DataView(buf);
  v.setUint8(0, MSG.SNAPSHOT); v.setUint32(1, s.tick); v.setUint32(5, ack >>> 0); v.setInt16(9, Math.max(-32768, Math.min(32767, lead)));
  v.setUint8(23, Math.max(0, PHASES.indexOf(match.phase))); v.setFloat32(11, match.clock); v.setUint8(15, match.score.blue); v.setUint8(16, match.score.orange);
  v.setUint8(17, (match.overtime ? 1 : 0) | (s.goalScored ? 2 : 0) | (s.ball.on ? 4 : 0)); v.setInt8(18, s.lastTouch); v.setUint16(19, Math.min(65535, tk(match.phaseTime))); v.setUint16(21, Math.min(65535, s.touches));
  let o = 24;
  o = putVec(v, o, s.ball.t, P); o = putQuat(v, o, s.ball.q); o = putVec(v, o, s.ball.v, VQ); o = putVec(v, o, s.ball.w, WQ); v.setUint8(o++, 0);
  s.cars.forEach((c, i) => { o = putCar(v, o, c, null, s.tick, lastInputs[i]); });
  s.pads.forEach((t, i) => v.setUint8(o + i, Math.min(255, Math.ceil(t / 12))));
  return buf;
}
export function unpackSnapshot(buf, nCars, nPads) {
  const v = new DataView(buf); if (v.getUint8(0) !== MSG.SNAPSHOT || v.byteLength !== 24 + BALL_BYTES + nCars * CAR_BYTES + nPads) return null;
  const tick = v.getUint32(1), fl = v.getUint8(17);
  const out = { tick, ack: v.getUint32(5), lead: v.getInt16(9), phase: PHASES[v.getUint8(23)], clock: v.getFloat32(11), score: { blue: v.getUint8(15), orange: v.getUint8(16) }, overtime: !!(fl & 1), phaseTime: v.getUint16(19) * K.dt };
  let o = 24;
  const bt = getVec(v, o, P); o += 6; const bq = getQuat(v, o); o += 7; const bv = getVec(v, o, VQ); o += 6; const bw = getVec(v, o, WQ); o += 6; o++;
  const cars = [], inputs = [];
  for (let i = 0; i < nCars; i++) { const r = getCar(v, o, tick); o = r.o; cars.push(r.car); inputs.push(r.input); }
  const pads = []; for (let i = 0; i < nPads; i++) pads.push(v.getUint8(o + i) * 12);
  out.state = { tick, time: tick * K.dt, goalScored: !!(fl & 2), lastTouch: v.getInt8(18), touches: v.getUint16(21), cars, ball: { t: bt, q: bq, v: bv, w: bw, on: !!(fl & 4) }, pads };
  out.inputs = inputs;
  return out;
}
