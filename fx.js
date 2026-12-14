// fx.js: game effects. One pool of GPU points serves boost trails, landing dust, wall sparks and hit flashes;
// bursts are a flash plus shards (demolitions and goals); streaks are drawn around a supersonic car.
export class Effects {
  constructor(THREE, scene, max = 3000) {
    this.T = THREE; this.scene = scene; this.max = max; this.next = 0; this.bursts = [];
    const n = max;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.col = new Float32Array(n * 4);
    this.size = new Float32Array(n); this.base = new Float32Array(n); this.grow = new Float32Array(n);
    this.life = new Float32Array(n); this.maxLife = new Float32Array(n); this.grav = new Float32Array(n); this.drag = new Float32Array(n); this.alpha0 = new Float32Array(n);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('col', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 400 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'attribute float size; attribute vec4 col; varying vec4 vC; uniform float uScale; void main(){ vC = col; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = size * uScale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'varying vec4 vC; void main(){ float d = length(gl_PointCoord - 0.5); float a = vC.a * smoothstep(0.5, 0.05, d); if (a < 0.003) discard; gl_FragColor = vec4(vC.rgb * a, a); }',
    });
    this.points = new THREE.Points(g, this.mat); this.points.frustumCulled = false; this.points.name = 'Effects_Particles'; scene.add(this.points);
    this.geo = g;
    this.burstGeo = new THREE.IcosahedronGeometry(1, 3); this.shardGeo = new THREE.TetrahedronGeometry(0.24);
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(); this._s = new THREE.Vector3(); this._p = new THREE.Vector3();
  }
  emit(x, y, z, vx, vy, vz, r, g, b, a, size, life, opts = {}) {
    const i = this.next; this.next = (this.next + 1) % this.max;
    this.pos.set([x, y, z], i * 3); this.vel.set([vx, vy, vz], i * 3); this.col.set([r, g, b, a], i * 4);
    this.base[i] = size; this.size[i] = size; this.grow[i] = opts.grow || 0; this.life[i] = life; this.maxLife[i] = life;
    this.grav[i] = opts.gravity || 0; this.drag[i] = opts.drag || 0; this.alpha0[i] = a;
  }
  // boost exhaust from a nozzle: dir is the car's backward direction, carVel its velocity
  trail(p, dir, carVel, color, supersonic) {
    for (let k = 0; k < 2; k++) {
      const j = () => (Math.random() - 0.5) * 2.2;
      this.emit(p.x, p.y, p.z, carVel.x * 0.35 + dir.x * 14 + j(), carVel.y * 0.35 + dir.y * 14 + j(), carVel.z * 0.35 + dir.z * 14 + j(),
        color.r, color.g, color.b, supersonic ? 0.9 : 0.7, supersonic ? 0.85 : 0.65, 0.32 + Math.random() * 0.12, { grow: 1.6, drag: 2.5 });
    }
  }
  dust(p, n, strength = 1) {
    const c = 0.55;
    for (let k = 0; k < 14 * strength; k++) {
      const a = Math.random() * Math.PI * 2, s = 3 + Math.random() * 6 * strength;
      // spread along the surface: two directions perpendicular to n
      const t1 = Math.abs(n.y) < 0.9 ? { x: -n.z, y: 0, z: n.x } : { x: 1, y: 0, z: 0 }, l = Math.hypot(t1.x, t1.y, t1.z);
      const u = { x: t1.x / l, y: t1.y / l, z: t1.z / l }, w = { x: n.y * u.z - n.z * u.y, y: n.z * u.x - n.x * u.z, z: n.x * u.y - n.y * u.x };
      const vx = (u.x * Math.cos(a) + w.x * Math.sin(a)) * s + n.x * 2, vy = (u.y * Math.cos(a) + w.y * Math.sin(a)) * s + n.y * 2, vz = (u.z * Math.cos(a) + w.z * Math.sin(a)) * s + n.z * 2;
      this.emit(p.x, p.y + 0.2, p.z, vx, vy, vz, c, c * 0.95, c * 0.88, 0.32, 0.9, 0.7 + Math.random() * 0.4, { grow: 3, drag: 3 });
    }
  }
  sparks(p, n, vel, count = 22) {
    for (let k = 0; k < count; k++) {
      const s = 6 + Math.random() * 14;
      const vx = vel.x * 0.4 + n.x * s * 0.6 + (Math.random() - 0.5) * s, vy = vel.y * 0.4 + n.y * s * 0.6 + (Math.random() - 0.5) * s, vz = vel.z * 0.4 + n.z * s * 0.6 + (Math.random() - 0.5) * s;
      this.emit(p.x, p.y, p.z, vx, vy, vz, 2.4, 1.3, 0.35, 1, 0.22, 0.35 + Math.random() * 0.3, { gravity: 19.5 });
    }
  }
  // a hit: a quick flash at the contact, bigger for harder hits
  flash(p, strength, color = { r: 1.6, g: 1.7, b: 2 }) {
    const s = Math.min(1, strength);
    this.emit(p.x, p.y, p.z, 0, 0, 0, color.r, color.g, color.b, 0.9, 2 + 6 * s, 0.16 + 0.1 * s, { grow: 4 });
    for (let k = 0; k < 6 + 14 * s; k++) { const d = this.rand3(), sp = 6 + 18 * s; this.emit(p.x, p.y, p.z, d.x * sp, d.y * sp, d.z * sp, color.r, color.g, color.b, 0.8, 0.3, 0.25, { drag: 4 }); }
  }
  rand3() { let x, y, z, l; do { x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 1e-4); l = Math.sqrt(l); return { x: x / l, y: y / l, z: z / l }; }
  // a burst in a team's colour: demolitions (size 1) and goals (size about 3)
  burst(p, team, size = 1) {
    const T = this.T, col = new T.Color(team === 'blue' ? '#5fb0ff' : '#ff8a3a'), g = new T.Group(); g.position.copy(p); g.name = 'Burst';
    const core = new T.Mesh(this.burstGeo, new T.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.8), transparent: true, opacity: 0.85, blending: T.AdditiveBlending, depthWrite: false }));
    const shards = new T.InstancedMesh(this.shardGeo, new T.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.5) }), 28); shards.frustumCulled = false;
    const vel = []; for (let i = 0; i < 28; i++) { const d = this.rand3(); d.y = Math.abs(d.y) * 0.8 + 0.2; const s = (12 + Math.random() * 16); vel.push({ x: d.x * s, y: d.y * s, z: d.z * s }); }
    g.scale.setScalar(Math.sqrt(size)); g.add(core, shards); this.scene.add(g);
    this.bursts.push({ g, core, shards, vel, t: 0, life: 0.9 * Math.sqrt(size) });
  }
  // speed lines around a supersonic car: a set of lines parented to the car, redrawn each frame
  makeStreaks(holder, hitbox) {
    const T = this.T, n = 14, pos = new Float32Array(n * 6), g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3).setUsage(T.DynamicDrawUsage));
    const lines = new T.LineSegments(g, new T.LineBasicMaterial({ color: '#dff2ff', transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending }));
    lines.frustumCulled = false; lines.name = 'Supersonic_Streaks'; holder.add(lines);
    const seeds = Array.from({ length: n }, () => ({ a: Math.random() * Math.PI * 2, r: 0.6 + Math.random() * 0.6, z: Math.random(), sp: 0.8 + Math.random() * 0.6 }));
    return { lines, pos, seeds, hb: hitbox, op: 0 };
  }
  updateStreaks(s, on, dt, t) {
    s.op += ((on ? 0.55 : 0) - s.op) * (1 - Math.exp(-8 * dt)); s.lines.material.opacity = s.op; s.lines.visible = s.op > 0.01;
    if (!s.lines.visible) return;
    const { width: W, height: H, length: L } = s.hb;
    s.seeds.forEach((q, i) => {
      const ph = (q.z + t * 2.2 * q.sp) % 1, x = Math.cos(q.a) * W * q.r, y = H * 0.5 + Math.sin(q.a) * H * q.r * 0.9, z0 = L * 0.6 - ph * L * 2.2;
      s.pos.set([x, y, z0, x, y, z0 - 1.4 - q.sp], i * 6);
    });
    s.lines.geometry.attributes.position.needsUpdate = true;
  }
  update(dt, camera, viewportH) {
    this.mat.uniforms.uScale.value = viewportH / (2 * Math.tan(camera.fov * Math.PI / 360));
    const n = this.max, P = this.pos, Vv = this.vel;
    for (let i = 0; i < n; i++) {
      if (this.life[i] <= 0) { if (this.col[i * 4 + 3] !== 0) this.col[i * 4 + 3] = 0; continue; }
      this.life[i] -= dt; const k = Math.max(0, this.life[i] / this.maxLife[i]);
      const d = Math.exp(-this.drag[i] * dt);
      Vv[i * 3] *= d; Vv[i * 3 + 1] = Vv[i * 3 + 1] * d - this.grav[i] * dt; Vv[i * 3 + 2] *= d;
      P[i * 3] += Vv[i * 3] * dt; P[i * 3 + 1] += Vv[i * 3 + 1] * dt; P[i * 3 + 2] += Vv[i * 3 + 2] * dt;
      this.size[i] = this.base[i] * (1 + this.grow[i] * (1 - k)); this.col[i * 4 + 3] = this.alpha0[i] * k;
    }
    const a = this.geo.attributes; a.position.needsUpdate = a.col.needsUpdate = a.size.needsUpdate = true;
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i]; b.t += dt; const k = b.t / b.life;
      if (k >= 1) { this.removeBurst(b); this.bursts.splice(i, 1); continue; }
      b.core.scale.setScalar(1 + 4.2 * Math.sqrt(k)); b.core.material.opacity = Math.max(0, 0.85 * (1 - b.t / (0.36 * b.life)));
      b.vel.forEach((v, j) => { this._p.set(v.x * b.t, v.y * b.t - 9.75 * b.t * b.t, v.z * b.t); this._q.setFromEuler(this._e.set(b.t * 9 + j, b.t * 7, j)); this._s.setScalar(1 - k); b.shards.setMatrixAt(j, this._m.compose(this._p, this._q, this._s)); });
      b.shards.instanceMatrix.needsUpdate = true;
    }
  }
  removeBurst(b) { this.scene.remove(b.g); b.core.material.dispose(); b.shards.material.dispose(); b.shards.dispose(); }
  clear() { this.bursts.forEach(b => this.removeBurst(b)); this.bursts.length = 0; this.life.fill(0); for (let i = 3; i < this.col.length; i += 4) this.col[i] = 0; }
  live() { let n = 0; for (let i = 0; i < this.max; i++) if (this.life[i] > 0) n++; return n; }
}
