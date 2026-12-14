// sim.js: the shared car-soccer simulation (browser and Node).
// Rapier 3D at a fixed 120 Hz. Reference values are in uu (1 uu = 1 cm); the Meridian Dome is
// about three times the reference size, so every length, speed and acceleration is scaled by
// WORLD_SCALE and times are unchanged. Units here: meters, seconds, +Y up, car nose toward +Z.

export const WORLD_SCALE = 3;
export const UU = 0.01 * WORLD_SCALE;
const TORQUE_SCALE = 2 * Math.PI / 65536 * 1000; // reference torque units -> rad/s²

export const K = {
  hz: 120, dt: 1 / 120,
  gravity: 650 * UU,
  carMass: 180,
  carMaxSpeed: 2300 * UU, supersonicOn: 2200 * UU, supersonicOff: 2100 * UU,
  throttleCurve: [[0, 1600 * UU], [1400 * UU, 160 * UU], [1410 * UU, 0]], // forward speed -> accel
  brake: 3500 * UU, coast: 525 * UU, airThrottle: 66.667 * UU,
  boostGround: 991.667 * UU, boostAir: 1058.333 * UU, boostPerSecond: 33.3,
  sticky: 325 * UU,
  // steering: path curvature (1/m) against forward speed (m/s)
  curvature: [[0, 0.0069 / UU], [500 * UU, 0.00398 / UU], [1000 * UU, 0.00235 / UU], [1500 * UU, 0.001375 / UU], [1750 * UU, 0.0011 / UU], [2300 * UU, 0.00088 / UU]],
  slideTurn: 1.3, gripRate: 30, slideRate: 2.2, yawResponse: 25,
  jumpImpulse: 291.667 * UU, jumpHold: 1458.333 * UU, jumpMinTime: 0.025, jumpMaxTime: 0.2, jumpMinTicks: 3, jumpMaxTicks: 24, doubleJumpWindow: 1.25,
  dodgeDeadzone: 0.5, dodgeSlowSpeed: 100 * UU, dodgeImpulse: 500 * UU, dodgeSideScale: 1.9, dodgeBackScale: 2.5, dodgeBackX: 16 / 15,
  flipTime: 0.65, flipPitch: 260 * TORQUE_SCALE, flipRoll: 224 * TORQUE_SCALE, flipZDampStart: 0.15, flipZDampEnd: 0.21, flipZDamp: 0.35,
  air: { pitch: 130 * TORQUE_SCALE, yaw: 95 * TORQUE_SCALE, roll: 400 * TORQUE_SCALE, dPitch: 30 * TORQUE_SCALE, dYaw: 20 * TORQUE_SCALE, dRoll: 50 * TORQUE_SCALE },
  maxAngSpeed: 5.5,
  autoRollTorque: 80 * TORQUE_SCALE, autoRollForce: 100 * UU,
  autoFlipImpulse: 200 * UU, autoFlipTime: 0.4,
  suspTravel: 0.35, suspStatic: 0.12, suspDampRatio: 0.55,
  demoRespawn: 3,
  kickoffBoost: 33.3,
  // ball against the arena: the reference bounce model (C_R 0.6, mu 0.285, Y 2.0, spin factor A·R = 2.5/R for a solid
  // ball), drag 0.0305 per second, caps 6000 uu/s and 6 rad/s. Ball against a car: no bounce and friction 2.0 in
  // the contact, plus the extra hit impulse below.
  ball: { radius: 3.2, mass: 30, restitution: 0.6, mu: 0.285, Y: 2.0, drag: 0.0305, carFriction: 2.0, maxSpeed: 6000 * UU, maxAng: 6 },
  // extra car-ball impulse: toward the ball from the car's middle, height scaled by 0.35, the forward part cut by 35%,
  // sized by the relative speed (capped at 4600 uu/s) times this curve
  hit: { zScale: 0.35, forwardScale: 0.65, maxRel: 4600 * UU, curve: [[0, 0.65], [500 * UU, 0.65], [2300 * UU, 0.55], [4600 * UU, 0.30]] },
};
// collision groups (membership << 16 | filter): the ball meets cars in the physics engine; its arena bounces are ours
// car bodies against the arena are handled by Car.bodyArena (no solver memory, so a restored state replays exactly);
// the physics engine resolves only car-car and car-ball contacts
const G_ARENA = (0x0001 << 16) | 0x0000, G_CAR = (0x0002 << 16) | 0x0006, G_BALL = (0x0004 << 16) | 0x0002;

// ---------- tiny vector helpers (plain {x,y,z}) ----------
const V = (x = 0, y = 0, z = 0) => ({ x, y, z });
const add = (a, b) => V(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a, b) => V(a.x - b.x, a.y - b.y, a.z - b.z);
const mul = (a, s) => V(a.x * s, a.y * s, a.z * s);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a, b) => V(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = a => Math.hypot(a.x, a.y, a.z);
const norm = (a, fb = V(0, 1, 0)) => { const l = len(a); return l > 1e-9 ? mul(a, 1 / l) : fb; };
const rot = (q, v) => { // rotate v by unit quaternion q
  const ix = q.w * v.x + q.y * v.z - q.z * v.y, iy = q.w * v.y + q.z * v.x - q.x * v.z, iz = q.w * v.z + q.x * v.y - q.y * v.x, iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return V(ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y, iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z, iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x);
};
const unrot = (q, v) => rot({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v);
const table = (t, x) => { if (x <= t[0][0]) return t[0][1]; for (let i = 1; i < t.length; i++) if (x <= t[i][0]) { const [x0, y0] = t[i - 1], [x1, y1] = t[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); } return t[t.length - 1][1]; };
const clampLen = (a, m) => { const l = len(a); return l > m ? mul(a, m / l) : a; };
export const vec = { V, add, sub, mul, dot, cross, len, norm, rot, unrot };

// ---------- arena: read collision, spawns and pads straight from the map GLB ----------
export const COLLISION_NODES = ['Field_Floor', 'Arena_Wall_Solid', 'Arena_Glass', 'Goal_Blue_Interior', 'Goal_Orange_Interior', 'Goal_Blue_Frame', 'Goal_Orange_Frame', 'Goal_Header_Blue', 'Goal_Header_Orange'];
export function parseArenaGLB(buffer) {
  const dv = new DataView(buffer);
  if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('not a GLB file');
  let off = 12, json = null, binOff = 0;
  while (off < dv.byteLength) {
    const clen = dv.getUint32(off, true), type = dv.getUint32(off + 4, true); off += 8;
    if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, off, clen)));
    else if (type === 0x004E4942) binOff = off;
    off += clen;
  }
  const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }, CT = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  const read = i => {
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView], n = NC[a.type], T = CT[a.componentType];
    const start = binOff + (bv.byteOffset || 0) + (a.byteOffset || 0), stride = bv.byteStride || n * T.BYTES_PER_ELEMENT;
    const out = new T(a.count * n);
    if (stride === n * T.BYTES_PER_ELEMENT && start % T.BYTES_PER_ELEMENT === 0) out.set(new T(buffer, start, a.count * n));
    else { const src = new DataView(buffer); for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) { const o = start + k * stride + c * T.BYTES_PER_ELEMENT; out[k * n + c] = T === Float32Array ? src.getFloat32(o, true) : T === Uint32Array ? src.getUint32(o, true) : T === Uint16Array ? src.getUint16(o, true) : src.getUint8(o); } }
    return out;
  };
  const trs = nd => { // column-major 4x4
    if (nd.matrix) return nd.matrix.slice();
    const [tx, ty, tz] = nd.translation || [0, 0, 0], [x, y, z, w] = nd.rotation || [0, 0, 0, 1], [sx, sy, sz] = nd.scale || [1, 1, 1];
    return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0, 2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0, 2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
  };
  const mm = (a, b) => { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
  const verts = [], idx = []; let base = 0;
  const markers = {}, pads = [];
  const want = new Set(COLLISION_NODES);
  const walk = (i, parent, collect, group) => {
    const nd = json.nodes[i], M = mm(parent, trs(nd)), name = nd.name || '';
    const take = collect || want.has(name);
    if (take && nd.mesh !== undefined) for (const pr of json.meshes[nd.mesh].primitives) {
      if (pr.mode !== undefined && pr.mode !== 4) continue;
      const P = read(pr.attributes.POSITION);
      for (let k = 0; k < P.length; k += 3) { const x = P[k], y = P[k + 1], z = P[k + 2]; verts.push(M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14]); }
      const I = pr.indices !== undefined ? read(pr.indices) : Array.from({ length: P.length / 3 }, (_, k) => k);
      for (const k of I) idx.push(base + k);
      base += P.length / 3;
    }
    if (group === 'markers' || group === 'pads') {
      const q = nd.rotation || [0, 0, 0, 1], rec = { name, pos: V(M[12], M[13], M[14]), quat: { x: q[0], y: q[1], z: q[2], w: q[3] }, scale: V(...(nd.scale || [1, 1, 1])), extras: nd.extras || null };
      if (group === 'markers') markers[name] = rec; else if (rec.extras && rec.extras.type) pads.push(rec);
    }
    const childGroup = name === 'Gameplay_Markers' ? 'markers' : name === 'Boost_Pads' ? 'pads' : null;
    for (const c of nd.children || []) walk(c, M, take, childGroup);
  };
  const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const i of json.scenes[json.scene || 0].nodes) walk(i, I4, false, null);
  return { vertices: new Float32Array(verts), indices: new Uint32Array(idx), markers, pads };
}

// ---------- the car ----------
class Car {
  constructor(sim, spec, index) {
    const R = sim.R; this.sim = sim; this.index = index; this.spec = spec; this.team = spec.team;
    const [L, W, H, , cz] = spec.hitbox;
    const rAvg = spec.wheels.reduce((s, w) => s + w.r, 0) / spec.wheels.length;
    this.dims = { L, W, H, cz }; this.clear = 0.6 * rAvg;
    this.wheels = [];
    for (const w of spec.wheels) for (const s of [1, -1]) this.wheels.push({ name: 'Wheel_' + (w.z > 0 ? 'F' : 'R') + (s > 0 ? 'R' : 'L'), x: s * w.x, z: w.z, r: w.r, front: w.z > 0, mountY: w.r + K.suspTravel, rest: K.suspTravel + K.suspStatic, springLen: K.suspTravel, contact: false, normal: V(0, 1, 0) });
    // springs carry gravity plus the sticky force, so a parked car sits at the ride height its model was built for
    this.k = K.carMass * (K.gravity + K.sticky) / (4 * K.suspStatic);
    this.c = 2 * K.suspDampRatio * Math.sqrt(this.k * K.carMass / 4);
    const hy = (H - this.clear) / 2, comY = this.clear + hy * 0.7;
    const Ix = K.carMass / 12 * (W * W + 4 * hy * hy), Iy = K.carMass / 12 * (W * W + L * L), Iz = K.carMass / 12 * (L * L + 4 * hy * hy);
    this.invI = V(1 / Ix, 1 / Iy, 1 / Iz); this.comLocal = V(0, comY, cz); this.boxC = V(0, this.clear + hy, cz);
    // 26 probe points on the box: corners, edge middles, face middles
    this.probes = []; for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) this.probes.push(V(x * W / 2, this.clear + hy + y * hy, cz + z * L / 2));
    // the box that holds every probe ray, 2 mm larger: when it overlaps nothing fixed, no ray can hit, so the rays are skipped
    this.probeBox = new R.Cuboid(W / 2 + 0.002, hy + 0.002, L / 2 + 0.002);
    const p = spec.spawn.pos, q = spec.spawn.quat;
    this.body = sim.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(p.x, p.y + 0.02, p.z).setRotation(q).setCcdEnabled(true).setAdditionalMassProperties(K.carMass, V(0, comY, cz), V(Ix, Iy, Iz), { x: 0, y: 0, z: 0, w: 1 }).setCanSleep(false));
    this.collider = sim.world.createCollider(R.ColliderDesc.cuboid(W / 2, hy, L / 2).setTranslation(0, this.clear + hy, cz).setDensity(0).setFriction(0.45).setRestitution(0).setCollisionGroups(G_CAR).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS), this.body);
    this.boost = 100; this.unlimited = false; this.lastHitTick = -10;
    this.reset(spec.spawn);
  }
  reset(spawn, boost = this.boost) {
    const b = this.body;
    b.setTranslation({ x: spawn.pos.x, y: spawn.pos.y + 0.02, z: spawn.pos.z }, true); b.setRotation(spawn.quat, true);
    b.setLinvel(V(), true); b.setAngvel(V(), true); b.setEnabled(true);
    Object.assign(this, { boost, demolished: false, respawn: 0, jumping: false, jumpTimer: 0, jumpTicks: 0, hasJumped: false, sinceJump: 0, usedSecond: false, flipping: false, flipTimer: 0, flipDir: { x: 0, y: 0 }, autoFlip: 0, prevJump: false, contacts: 0, grounded: false, supersonic: false, boosting: false, steerVis: 0, input: null });
    for (const w of this.wheels) { w.contact = false; w.springLen = K.suspTravel; }
  }
  pre(inp) {
    if (this.demolished) return;
    const R = this.sim.R, world = this.sim.world, b = this.body, dt = K.dt;
    this.input = inp;
    let q = b.rotation(), p = b.translation();
    const up = rot(q, V(0, 1, 0)), fwd = rot(q, V(0, 0, 1));
    // --- suspension: a raycast and a spring-damper per wheel ---
    const com = b.worldCom(); let v = b.linvel(), w = b.angvel();
    let n = 0, nsum = V(); const down = mul(up, -1);
    // a jump starts from last tick's ground state; while it pushes, the springs give no extra lift
    const edge = inp.jump && !this.prevJump; this.prevJump = inp.jump;
    const jumpStart = edge && this.grounded && !this.jumping, springsOff = jumpStart || this.jumping;
    for (const wh of this.wheels) {
      const mount = add(p, rot(q, V(wh.x, wh.mountY, wh.z)));
      const hit = world.castRayAndGetNormal(new R.Ray(mount, down), wh.rest + wh.r, true, R.QueryFilterFlags.EXCLUDE_DYNAMIC);
      if (hit) {
        const sl = Math.min(Math.max(hit.timeOfImpact - wh.r, 0), wh.rest), x = wh.rest - sl;
        const vp = add(v, cross(w, sub(mount, com)));
        const F = springsOff ? 0 : Math.max(0, this.k * x + this.c * dot(vp, down));
        if (F > 0) b.applyImpulseAtPoint(mul(up, F * dt), mount, true);
        wh.contact = true; wh.springLen = sl; wh.normal = hit.normal; n++; nsum = add(nsum, hit.normal);
      } else { wh.contact = false; wh.springLen = Math.min(wh.rest, wh.springLen + dt * 4); }
    }
    this.contacts = n;
    v = b.linvel(); w = b.angvel();
    const nrm = n ? norm(nsum) : up;
    // jumping counts as airborne from the first tick, so ground control and stickiness let go
    const onGround = n >= 3 && !this.jumping && !jumpStart;
    if (onGround && !this.flipping) { if (this.hasJumped || this.usedSecond) { this.hasJumped = false; this.usedSecond = false; } this.sinceJump = 0; }
    this.grounded = onGround;
    // --- boost ---
    const canBoost = inp.boost && (this.unlimited || this.boost > 0);
    this.boosting = canBoost;
    if (canBoost && !this.unlimited) this.boost = Math.max(0, this.boost - K.boostPerSecond * dt);
    // --- jump, double jump, dodge ---
    if (edge) {
      if (jumpStart) { v = add(v, mul(up, K.jumpImpulse)); this.jumping = true; this.jumpTimer = 0; this.jumpTicks = 0; this.hasJumped = true; this.sinceJump = 0; this.grounded = false; }
      else if (n === 0 && this.bodyTouching() && dot(up, V(0, 1, 0)) < -0.3) { this.autoFlip = K.autoFlipTime; v = add(v, V(0, K.autoFlipImpulse, 0)); }
      else if (!this.usedSecond && (!this.hasJumped || this.sinceJump < K.doubleJumpWindow) && n < 3) {
        const fx = inp.pitch, fy = inp.yaw, mag = Math.hypot(fx, fy);
        if (mag >= K.dodgeDeadzone) v = this.dodge(v, fwd, fx, fy); else v = add(v, mul(up, K.jumpImpulse));
        this.usedSecond = true;
      }
    }
    if (this.jumping) {
      // hold force for whole ticks, the jump tick included: 24 ticks = 0.2 s at 120 Hz
      this.jumpTicks++; this.jumpTimer = this.jumpTicks * dt;
      if ((inp.jump || this.jumpTicks <= K.jumpMinTicks) && this.jumpTicks <= K.jumpMaxTicks) v = add(v, mul(up, K.jumpHold * dt));
      else this.jumping = false;
    }
    if (this.hasJumped && !jumpStart) this.sinceJump += dt;
    // --- ground driving ---
    let wl = unrot(q, w);
    if (this.grounded) {
      const fP = norm(sub(fwd, mul(nrm, dot(fwd, nrm))), fwd), rP = cross(fP, nrm);
      const vF = dot(v, fP), vR = dot(v, rP), aF0 = Math.abs(vF);
      let thr = canBoost ? 1 : inp.throttle, aF = 0;
      if (thr !== 0 && (vF * thr >= 0 || aF0 < 0.05)) aF = thr * table(K.throttleCurve, aF0);
      else if (thr !== 0) aF = -Math.sign(vF) * Math.min(K.brake, aF0 / dt);
      else aF = -Math.sign(vF) * Math.min(K.coast, aF0 / dt);
      if (canBoost) aF += K.boostGround;
      const grip = inp.handbrake ? K.slideRate : K.gripRate, dLat = vR * (Math.exp(-grip * dt) - 1);
      // sticky force: half of gravity on the floor, rising to 1.5 g on a vertical wall, so the springs sit at the same
      // compression on any surface and a car going up a wall at speed does not bounce out of wheel reach
      const sticky = K.sticky + K.gravity * (1 - Math.abs(up.y));
      v = add(v, add(add(mul(fP, aF * dt), mul(rP, dLat)), mul(nrm, -sticky * dt)));
      // steering: yaw rate follows the curvature table for the current speed
      const target = -inp.steer * table(K.curvature, aF0) * vF * (inp.handbrake ? K.slideTurn : 1);
      const wn = dot(w, nrm), blend = 1 - Math.exp(-K.yawResponse * dt);
      w = add(w, mul(nrm, (target - wn) * blend));
      this.steerVis = inp.steer;
      this.flipping = false;
    } else {
      // --- air: throttle, boost, pitch/yaw/roll with damping, flips ---
      if (canBoost) v = add(v, mul(fwd, K.boostAir * dt));
      else if (inp.throttle) v = add(v, mul(fwd, K.airThrottle * inp.throttle * dt));
      let pitchIn = inp.pitch, yawIn = inp.yaw, rollIn = inp.roll;
      if (this.flipping) { this.flipTimer += dt; if (this.flipTimer >= K.flipTime) this.flipping = false; }
      if (this.flipping) { pitchIn = 0; rollIn = 0; }
      const A = K.air;
      const a = V(pitchIn * A.pitch - wl.x * A.dPitch * (1 - Math.abs(pitchIn)), -yawIn * A.yaw - wl.y * A.dYaw * (1 - Math.abs(yawIn)), rollIn * A.roll - wl.z * A.dRoll);
      if (this.flipping) { a.x += this.flipDir.x * K.flipPitch; a.z += this.flipDir.y * K.flipRoll; a.x += wl.x * A.dPitch; a.z += wl.z * A.dRoll; }
      if (this.flipping && this.flipTimer <= K.flipZDampEnd && (v.y < 0 || this.flipTimer < K.flipZDampStart)) v = V(v.x, v.y * Math.pow(1 - K.flipZDamp, dt * 120), v.z);
      wl = add(wl, mul(a, dt));
      w = rot(q, wl);
      this.steerVis *= 0.9;
      // partial wheel contact: roll toward the surface and press onto it
      if (n > 0 && n < 3) { w = add(w, mul(cross(up, nrm), K.autoRollTorque * dt)); v = add(v, mul(nrm, -K.autoRollForce * dt)); }
    }
    if (this.autoFlip > 0) { this.autoFlip -= dt; const wl2 = unrot(q, w); wl2.z = (dot(rot(q, V(1, 0, 0)), V(0, 1, 0)) > 0 ? -1 : 1) * K.maxAngSpeed; /* roll so the car's up swings toward the sky */ w = rot(q, wl2); }
    b.setLinvel(clampLen(v, K.carMaxSpeed), true);
    b.setAngvel(clampLen(w, K.maxAngSpeed), true);
  }
  dodge(v, fwd, fx, fy) {
    let dx = Math.abs(fx) < 0.1 ? 0 : fx, dy = Math.abs(fy) < 0.1 ? 0 : fy; const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
    const f2 = norm(V(fwd.x, 0, fwd.z), V(0, 0, 1)), r2 = V(-f2.z, 0, f2.x);
    const vF = dot(v, f2), ratio = Math.min(1, Math.abs(vF) / K.carMaxSpeed);
    let ix = dx * K.dodgeImpulse, iy = dy * K.dodgeImpulse;
    const backward = Math.abs(vF) < K.dodgeSlowSpeed ? dx < 0 : (dx !== 0 && (dx >= 0) !== (vF >= 0));
    if (backward) ix *= K.dodgeBackX;
    ix *= 1 + ((backward ? K.dodgeBackScale : 1) - 1) * ratio; iy *= 1 + (K.dodgeSideScale - 1) * ratio;
    this.flipping = true; this.flipTimer = 0; this.flipDir = { x: dx, y: dy };
    return add(v, add(mul(f2, ix), mul(r2, iy)));
  }
  bodyTouching() { return this.bodyContact; }
  // the car's box against the arena: a ray from the box centre to each probe point finds any surface the box has
  // entered; the deepest is pushed out and its inward velocity removed by an impulse at that point, with friction
  bodyArena() {
    const R = this.sim.R, world = this.sim.world, b = this.body; this.bodyContact = false;
    let p = b.translation(); const q = b.rotation();
    if (!world.intersectionWithShape(add(p, rot(q, this.boxC)), q, this.probeBox, R.QueryFilterFlags.EXCLUDE_DYNAMIC)) return; // clear of the arena: same result as 26 misses
    // find every probe point that is inside the arena surface
    const find = () => {
      const c = add(p, rot(q, this.boxC)), out = [];
      for (const lp of this.probes) {
        const wp = add(p, rot(q, lp)), d = sub(wp, c), L = len(d), dir = mul(d, 1 / L);
        const hit = world.castRayAndGetNormal(new R.Ray(c, dir), L, true, R.QueryFilterFlags.EXCLUDE_DYNAMIC);
        if (!hit) continue;
        const depth = L - hit.timeOfImpact; if (depth <= 1e-4) continue;
        let n = V(hit.normal.x, hit.normal.y, hit.normal.z); if (dot(n, dir) > 0) n = mul(n, -1);
        out.push({ depth: depth * Math.max(0, -dot(n, dir)), n, at: add(c, mul(dir, hit.timeOfImpact)) });
      }
      return out;
    };
    const pts = find(); if (!pts.length) return;
    this.bodyContact = true;
    // push out: the deepest point along its normal, then once more for whatever is still inside (corners)
    let moved = V();
    for (let k = 0, cur = pts; k < 2 && cur.length; k++) { const d = cur.reduce((a, x) => x.depth > a.depth ? x : a); const m = mul(d.n, d.depth); p = add(p, m); moved = add(moved, m); b.setTranslation(p, true); cur = find(); }
    const all = pts.map(c => ({ ...c, at: add(c.at, moved) }));
    // then the velocities: a few passes of impulses over every contact point (no bounce, friction 0.45)
    const com = add(p, rot(q, this.comLocal));
    const Iinv = x => { const l = unrot(q, x); return rot(q, V(l.x * this.invI.x, l.y * this.invI.y, l.z * this.invI.z)); };
    let v = b.linvel(), w = b.angvel();
    const contacts = all.map(c => ({ ...c, r: sub(c.at, com) }));
    for (let pass = 0; pass < 6; pass++) for (const c of contacts) {
      const vp = add(v, cross(w, c.r)), vn = dot(vp, c.n); if (vn >= 0) continue;
      const kOf = dn => { const rx = cross(c.r, dn); return 1 / K.carMass + dot(cross(Iinv(rx), c.r), dn); };
      const jn = -vn / kOf(c.n); let J = mul(c.n, jn);
      const vt = sub(vp, mul(c.n, vn)), vtl = len(vt);
      if (vtl > 1e-6) { const t = mul(vt, -1 / vtl); J = add(J, mul(t, Math.min(vtl / kOf(t), 0.45 * jn))); }
      v = add(v, mul(J, 1 / K.carMass)); w = add(w, Iinv(cross(c.r, J)));
    }
    b.setLinvel(v, true); b.setAngvel(w, true);
  }
  post() {
    if (this.demolished) { this.respawn -= K.dt; if (this.respawn <= 0) this.sim.respawnCar(this); return; }
    const b = this.body, v = b.linvel(), s = len(v);
    if (s > K.carMaxSpeed) b.setLinvel(mul(v, K.carMaxSpeed / s), true);
    const w = b.angvel(); if (len(w) > K.maxAngSpeed) b.setAngvel(clampLen(w, K.maxAngSpeed), true);
    if (s >= K.supersonicOn) this.supersonic = true; else if (s < K.supersonicOff) this.supersonic = false;
  }
  // full car state, for replays and for rolling back in the netcode
  save() {
    const b = this.body;
    return { t: b.translation(), q: b.rotation(), v: b.linvel(), w: b.angvel(), f: CAR_FIELDS.map(k => this[k]), fd: { ...this.flipDir }, sl: this.wheels.map(w => w.springLen), wc: this.wheels.map(w => w.contact) };
  }
  load(s) {
    const b = this.body;
    CAR_FIELDS.forEach((k, i) => { this[k] = s.f[i]; }); this.flipDir = { ...s.fd };
    this.wheels.forEach((w, i) => { w.springLen = s.sl[i]; w.contact = s.wc[i]; });
    b.setEnabled(!this.demolished); b.setTranslation(s.t, true); b.setRotation(s.q, true); b.setLinvel(s.v, true); b.setAngvel(s.w, true);
  }
  state() {
    const b = this.body;
    return { pos: b.translation(), quat: b.rotation(), vel: b.linvel(), angvel: b.angvel(), boost: this.boost, supersonic: this.supersonic, grounded: this.grounded, contacts: this.contacts, demolished: this.demolished, boosting: this.boosting && !this.demolished };
  }
}

const CAR_FIELDS = ['boost', 'demolished', 'respawn', 'jumping', 'jumpTimer', 'jumpTicks', 'hasJumped', 'sinceJump', 'usedSecond', 'flipping', 'flipTimer', 'autoFlip', 'prevJump', 'contacts', 'grounded', 'supersonic', 'boosting', 'steerVis', 'lastHitTick', 'unlimited'];
// the arena's collision mesh in square tiles (by triangle centre). Every arena contact is a query (rays, shape and
// point tests), and a query over the tiles finds exactly the triangles one big mesh would, so play is unchanged; a
// server can build a new room's arena tile by tile instead of stalling every other match on its thread for 160 ms.
export function arenaChunks(arena, n = +(globalThis.process?.env?.ARENA_TILES || 1)) { // ARENA_TILES=2: 4 tiles, shorter room-start stalls (about 25 ms) for about 15% more CPU in play
  if (arena._chunks) return arena._chunks;
  const Vt = arena.vertices, I = arena.indices; let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < Vt.length; i += 3) { x0 = Math.min(x0, Vt[i]); x1 = Math.max(x1, Vt[i]); z0 = Math.min(z0, Vt[i + 2]); z1 = Math.max(z1, Vt[i + 2]); }
  const cells = Array.from({ length: n * n }, () => []);
  for (let t = 0; t < I.length; t += 3) {
    const cx = (Vt[I[t] * 3] + Vt[I[t + 1] * 3] + Vt[I[t + 2] * 3]) / 3, cz = (Vt[I[t] * 3 + 2] + Vt[I[t + 1] * 3 + 2] + Vt[I[t + 2] * 3 + 2]) / 3;
    const gx = Math.min(n - 1, Math.floor((cx - x0) / (x1 - x0 + 1e-9) * n)), gz = Math.min(n - 1, Math.floor((cz - z0) / (z1 - z0 + 1e-9) * n));
    cells[gz * n + gx].push(t);
  }
  arena._chunks = cells.filter(c => c.length).map(tris => {
    const map = new Map(), verts = [], idx = new Uint32Array(tris.length * 3);
    tris.forEach((t, k) => { for (let j = 0; j < 3; j++) { const o = I[t + j]; let m = map.get(o); if (m === undefined) { m = verts.length / 3; map.set(o, m); verts.push(Vt[o * 3], Vt[o * 3 + 1], Vt[o * 3 + 2]); } idx[k * 3 + j] = m; } });
    return { vertices: new Float32Array(verts), indices: idx };
  });
  return arena._chunks;
}

// ---------- the simulation ----------
export class Sim {
  // R: the initialised Rapier module. arena: parseArenaGLB(...) result. cars: [{id, team, hitbox, wheels:[{x,z,r}], spawn:{pos,quat}}]
  constructor(R, arena, cars, opts = {}) {
    this.R = R; this.K = K; this.time = 0; this.tick = 0; this.events = [];
    this.world = new R.World(V(0, -K.gravity, 0));
    this.world.timestep = K.dt;
    this.arenaData = arena;
    // opts.lazyArena: build the arena one tile per buildArenaStep() call (a server room); otherwise all of it now
    this.arenaColliders = []; this.arenaQueue = arenaChunks(arena).slice();
    if (!opts.lazyArena) while (!this.buildArenaStep());
    this.queue = new R.EventQueue(true);
    this.cars = cars.map((c, i) => new Car(this, c, i));
    this.byCollider = new Map(this.cars.map(c => [c.collider.handle, c]));
    const bs = (arena.markers.Ball_Spawn && arena.markers.Ball_Spawn.pos) || V(0, K.ball.radius, 0);
    this.ballSpawn = V(bs.x, Math.max(bs.y, K.ball.radius), bs.z);
    if (opts.ball !== false) {
      const B = K.ball, vol = 4 / 3 * Math.PI * B.radius ** 3;
      this.ball = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(this.ballSpawn.x, this.ballSpawn.y, this.ballSpawn.z).setCcdEnabled(true).setLinearDamping(B.drag).setCanSleep(false));
      this.ballCollider = this.world.createCollider(R.ColliderDesc.ball(B.radius).setDensity(B.mass / vol).setRestitution(0).setFriction(B.carFriction).setFrictionCombineRule(R.CoefficientCombineRule.Max).setCollisionGroups(G_BALL), this.ball);
    }
    // boost pads and goal volumes come from the map's own markers
    this.pads = (arena.pads || []).map((p, i) => { const x = p.extras; return { i, name: p.name, pos: p.pos, big: x.type === 'big', r: x.pickup_radius, h: x.pickup_height, amount: x.amount, respawn: x.respawn_s, active: true, ticks: 0 }; });
    this.goals = ['Blue', 'Orange'].map(t => { const m = arena.markers['Goal_Trigger_' + t]; return m ? { net: t.toLowerCase(), pos: m.pos, half: mul(m.scale, 0.5) } : null; }).filter(Boolean);
    this.goalScored = false; this.lastTouch = -1; this.touches = 0;
  }
  step(inputs) {
    for (const c of this.cars) c.pre(inputs[c.index] || NO_INPUT);
    for (const c of this.cars) { c.vPre = c.body.linvel(); c.pPre = c.body.translation(); c.qPre = c.body.rotation(); c.ssPre = c.supersonic; }
    const ballP0 = this.ball && this.ball.translation(); this.ballVPre = this.ball && this.ball.linvel();
    this.world.step(this.queue);
    this.queue.drainCollisionEvents((h1, h2, started) => { if (!started) return; const a = this.byCollider.get(h1), b = this.byCollider.get(h2); if (a && b) { this.tryDemo(a, b); this.tryDemo(b, a); } });
    for (const c of this.cars) if (!c.demolished) c.bodyArena();
    for (const c of this.cars) c.post();
    if (this.ball && this.ball.isEnabled()) {
      const touchers = this.cars.filter(c => !c.demolished && this.touching(c));
      // free flight moves like the reference engine (v += a·dt, then x += v·dt); the physics engine's substeps
      // would put the ball 0.375·g·dt² higher each tick. A car pushing the ball keeps the engine's answer.
      if (!touchers.length) this.ball.setTranslation(add(ballP0, mul(this.ball.linvel(), K.dt)), true);
      for (const c of touchers) this.carBallHit(c);
      this.ballArena(ballP0);
      const B = K.ball, v = this.ball.linvel(), w = this.ball.angvel();
      if (len(v) > B.maxSpeed) this.ball.setLinvel(clampLen(v, B.maxSpeed), true);
      if (len(w) > B.maxAng) this.ball.setAngvel(clampLen(w, B.maxAng), true);
      this.checkGoal();
    }
    this.updatePads();
    this.time += K.dt; this.tick++;
  }
  touching(c) { let t = false; this.world.contactPair(c.collider, this.ballCollider, m => { for (let i = 0; i < m.numContacts(); i++) if (m.contactDist(i) < 0.05) t = true; }); return t; }
  // the extra hit impulse, from velocities before this tick's solve; at most every other tick per car
  carBallHit(c) {
    if (this.tick <= c.lastHitTick + 1) return;
    const H = K.hit, bp = this.ball.translation(), cp = c.body.worldCom();
    const rel = sub(this.ballVPre, c.vPre), relSpeed = Math.min(len(rel), H.maxRel);
    if (relSpeed <= 0) return;
    const fwd = rot(c.qPre, V(0, 0, 1));
    let dir = norm(V(bp.x - cp.x, (bp.y - cp.y) * H.zScale, bp.z - cp.z));
    dir = norm(sub(dir, mul(fwd, dot(dir, fwd) * (1 - H.forwardScale))));
    const added = mul(dir, relSpeed * table(H.curve, relSpeed));
    this.ball.setLinvel(add(this.ball.linvel(), added), true);
    c.lastHitTick = this.tick; this.lastTouch = c.index; this.touches++;
    this.events.push({ type: 'hit', car: c.index, relSpeed, added, pos: bp, time: this.time + K.dt });
  }
  // ball against the arena: the first touch along this tick's path (tested every 0.8 m, so a fast ball cannot pass
  // through a post), then the reference bounce
  ballArena(p0) {
    const B = K.ball, p1 = this.ball.translation(), d = sub(p1, p0), n = Math.max(1, Math.ceil(len(d) / 0.8));
    for (let i = 1; i <= n; i++) {
      const c = add(p0, mul(d, i / n)), hit = this.surfaceNear(c);
      if (hit) { this.bounce(c, hit); return; }
    }
  }
  buildArenaStep() {
    const c = this.arenaQueue.shift(), R = this.R;
    // no mesh-topology flags: they only shape solver contacts, and the arena never meets the solver (queries only); they cost 60% more build time
    if (c) this.arenaColliders.push(this.world.createCollider(R.ColliderDesc.trimesh(c.vertices, c.indices).setFriction(0.6).setRestitution(0).setCollisionGroups(G_ARENA)));
    return this.arenaQueue.length === 0;
  }
  get arenaReady() { return this.arenaQueue.length === 0; }
  surfaceNear(c) {
    // the nearest point on any fixed surface (the arena tiles are the only fixed colliders)
    const pr = this.world.projectPoint(c, false, this.R.QueryFilterFlags.EXCLUDE_DYNAMIC | this.R.QueryFilterFlags.EXCLUDE_SENSORS); if (!pr) return null;
    const off = sub(c, pr.point), dd = len(off);
    return dd < K.ball.radius && dd > 1e-6 ? { n: mul(off, 1 / dd), dd } : null;
  }
  bounce(c, hit) {
    const B = K.ball; let v = this.ball.linvel(), w = this.ball.angvel(), pos = c;
    for (let pass = 0; pass < 2 && hit; pass++) { // a second pass settles corners, where two surfaces touch
      const n = hit.n;
      pos = add(pos, mul(n, B.radius - hit.dd));
      const vn = dot(v, n), vPerp = mul(n, Math.min(vn, 0)), vPara = sub(v, mul(n, vn));
      const s = add(vPara, mul(cross(n, w), B.radius)), sl = len(s);
      const dPerp = mul(vPerp, -(1 + B.restitution));
      const dPara = sl > 1e-6 ? mul(s, -Math.min(1, B.Y * len(vPerp) / sl) * B.mu) : V();
      w = add(w, mul(cross(dPara, n), 2.5 / B.radius));
      v = add(v, add(dPerp, dPara));
      hit = this.surfaceNear(pos); if (hit && dot(hit.n, n) > 0.999) hit = null;
    }
    this.ball.setTranslation(pos, true); this.ball.setLinvel(v, true); this.ball.setAngvel(w, true);
  }
  checkGoal() {
    if (this.goalScored) return;
    const b = this.ball.translation();
    for (const g of this.goals) {
      if (Math.abs(b.x - g.pos.x) <= g.half.x && Math.abs(b.y - g.pos.y) <= g.half.y && Math.abs(b.z - g.pos.z) <= g.half.z) {
        this.goalScored = true;
        this.events.push({ type: 'goal', net: g.net, scorer: g.net === 'blue' ? 'orange' : 'blue', lastTouch: this.lastTouch, speed: len(this.ball.linvel()), pos: b, time: this.time + K.dt });
        return;
      }
    }
  }
  // pads: a car's middle inside the pickup cylinder takes an active pad unless its boost is full
  updatePads() {
    for (const p of this.pads) if (!p.active && --p.ticks <= 0) { p.active = true; this.events.push({ type: 'pad', pad: p.i, active: true, time: this.time + K.dt }); }
    for (const c of this.cars) {
      if (c.demolished || c.unlimited || c.boost >= 100) continue;
      const m = c.body.worldCom();
      for (const p of this.pads) {
        if (!p.active) continue;
        const dy = m.y - p.pos.y;
        if (dy < 0 || dy > p.h || Math.hypot(m.x - p.pos.x, m.z - p.pos.z) > p.r) continue;
        c.boost = Math.min(100, c.boost + p.amount); p.active = false; p.ticks = Math.round(p.respawn * K.hz);
        this.events.push({ type: 'pad', pad: p.i, active: false, car: c.index, time: this.time + K.dt });
        if (c.boost >= 100) break;
      }
    }
  }
  tryDemo(att, vic) {
    if (!(att.ssPre || att.supersonic) || att.demolished || vic.demolished) return;
    // velocities from before this tick's solve: afterwards the hit has already slowed the attacker
    const pa = att.pPre || att.body.translation(), pv = vic.pPre || vic.body.translation(), va = att.vPre || att.body.linvel(), vv = vic.vPre || vic.body.linvel();
    const d = norm(sub(pv, pa)), fwd = rot(att.qPre || att.body.rotation(), V(0, 0, 1));
    if (dot(fwd, d) > 0.5 && dot(sub(va, vv), d) > 0) {
      vic.demolished = true; vic.respawn = K.demoRespawn; vic.body.setEnabled(false);
      // the solver already pushed back the attacker this tick; a demolition goes straight through
      att.body.setLinvel(va, true);
      this.events.push({ type: 'demolition', attacker: att.index, victim: vic.index, pos: pv, time: this.time + K.dt });
    }
  }
  respawnCar(car) {
    const m = this.arenaData.markers, team = car.team === 'blue' ? 'Blue' : 'Orange';
    const spots = Object.keys(m).filter(k => k.startsWith('Respawn_' + team)).sort();
    const s = spots.length ? m[spots[car.index % spots.length]] : car.spec.spawn;
    car.reset({ pos: s.pos, quat: s.quat }, 33.3);
    this.events.push({ type: 'respawn', car: car.index, time: this.time });
  }
  // kickoff: cars on their spawns with a third of a tank, every pad back, the ball on its spot
  resetAll(boost = K.kickoffBoost) {
    for (const c of this.cars) { c.reset(c.spec.spawn, boost); c.lastHitTick = -10; }
    for (const p of this.pads) { p.active = true; p.ticks = 0; }
    this.resetBall();
  }
  resetBall() {
    if (this.ball) { this.ball.setEnabled(true); this.ball.setTranslation(this.ballSpawn, true); this.ball.setLinvel(V(), true); this.ball.setAngvel(V(), true); }
    this.goalScored = false; this.lastTouch = -1; this.touches = 0;
  }
  // the whole simulation as plain data: restore it and the same inputs give the same ticks again
  save() {
    const b = this.ball;
    return { tick: this.tick, time: this.time, goalScored: this.goalScored, lastTouch: this.lastTouch, touches: this.touches, cars: this.cars.map(c => c.save()),
      ball: b ? { t: b.translation(), q: b.rotation(), v: b.linvel(), w: b.angvel(), on: b.isEnabled() } : null, pads: this.pads.map(p => p.active ? 0 : p.ticks) };
  }
  load(s) {
    Object.assign(this, { tick: s.tick, time: s.time, goalScored: s.goalScored, lastTouch: s.lastTouch, touches: s.touches });
    this.cars.forEach((c, i) => c.load(s.cars[i]));
    if (this.ball && s.ball) { const b = this.ball; b.setEnabled(s.ball.on !== false); b.setTranslation(s.ball.t, true); b.setRotation(s.ball.q, true); b.setLinvel(s.ball.v, true); b.setAngvel(s.ball.w, true); }
    this.pads.forEach((p, i) => { p.ticks = s.pads[i]; p.active = !s.pads[i]; });
    this.events.length = 0;
  }
  ballState() { return this.ball ? { pos: this.ball.translation(), quat: this.ball.rotation(), vel: this.ball.linvel() } : null; }
}
export const NO_INPUT = Object.freeze({ throttle: 0, steer: 0, pitch: 0, yaw: 0, roll: 0, jump: false, boost: false, handbrake: false });

// car spec from a carFactory definition (wheels mirrored left/right, hitbox in meters)
export function carSpec(def, team, spawn) {
  return { id: def.id, team, hitbox: def.hitbox, wheels: def.wheels.map(w => ({ x: w.x, z: w.z, r: w.r })), spawn };
}
