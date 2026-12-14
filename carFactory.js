// Procedural car factory for 4 original car-soccer cars.
// Units: meters. +Y up, +Z forward, origin on the ground at hitbox center.
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const V3 = THREE.Vector3;
const PI = Math.PI;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const gauss = (x, c, w) => Math.exp(-(((x - c) / w) ** 2));

// Monotone cubic spline through [x,y] keys
function spline(keys) {
  const n = keys.length, xs = keys.map(k => k[0]), ys = keys.map(k => k[1]);
  const d = [], m = [];
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return x => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

// ---------- geometry helpers ----------
function prep(g) {
  let r = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(r.attributes)) if (!['position', 'normal', 'uv'].includes(k)) r.deleteAttribute(k);
  if (!r.attributes.normal) r.computeVertexNormals();
  if (!r.attributes.uv) r.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(r.attributes.position.count * 2), 2));
  r.groups = [];
  return r;
}
const merge = gs => mergeGeometries(gs.map(prep), false);
function mesh(g, m, name) { const o = new THREE.Mesh(g, m); if (name) o.name = name; o.castShadow = true; o.receiveShadow = true; return o; }

function roundedShape(pts, r = 0, s = 1) {
  const P = pts.map(p => new THREE.Vector2(p[0] * s, p[1]));
  const sh = new THREE.Shape();
  const n = P.length;
  const rr = Array.isArray(r) ? r : P.map(() => r);
  const corner = i => {
    const p = P[i], a = P[(i - 1 + n) % n], b = P[(i + 1) % n];
    const da = a.clone().sub(p), db = b.clone().sub(p);
    const ra = Math.min(rr[i], da.length() / 2, db.length() / 2);
    return [p.clone().add(da.normalize().multiplyScalar(ra)), p, p.clone().add(db.normalize().multiplyScalar(ra))];
  };
  const c0 = corner(0); sh.moveTo(c0[2].x, c0[2].y);
  for (let i = 1; i <= n; i++) { const c = corner(i % n); sh.lineTo(c[0].x, c[0].y); sh.quadraticCurveTo(c[1].x, c[1].y, c[2].x, c[2].y); }
  return sh;
}
function extrude(shape, depth, bevel = 0.004, seg = 2, curveSegments = 10) {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: seg, curveSegments });
  g.translate(0, 0, -depth / 2);
  return toCreasedNormals(g, PI / 5);
}
function tubeGeo(points, r, radial = 10, closed = false) {
  const c = new THREE.CatmullRomCurve3(points.map(p => p.isVector3 ? p : new V3(...p)), closed, 'centripetal');
  return new THREE.TubeGeometry(c, Math.max(8, points.length * 6), r, radial, closed);
}
function capsuleBetween(a, b, r, radial = 10) {
  const A = new V3(...a), B = new V3(...b), len = A.distanceTo(B);
  const g = new THREE.CapsuleGeometry(r, len, 4, radial);
  const q = new THREE.Quaternion().setFromUnitVectors(new V3(0, 1, 0), B.clone().sub(A).normalize());
  g.applyQuaternion(q); g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
  return g;
}
function boxAt(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z); return g;
}
function cylAt(r1, r2, h, seg, axis, x, y, z, open = false) {
  const g = new THREE.CylinderGeometry(r1, r2, h, seg, 1, open);
  if (axis === 'x') g.rotateZ(-PI / 2); else if (axis === 'z') g.rotateX(PI / 2); else if (axis === '-z') g.rotateX(-PI / 2);
  g.translate(x, y, z); return g;
}

// ---------- loft body ----------
// right half ring from bottom center to top center; returns points and the vRef marks indices
function halfRing(s) {
  const pts = []; const P = (x, y) => pts.push([x, y]);
  const hw = s.hw, yb = s.yb, yt = s.yt;
  const H = Math.max(0.001, yt - yb);
  const rs = Math.min(s.rs ?? 0.1, H * 0.42);
  const crown = clamp(s.crown ?? 0, -H * 0.4, H * 0.25);
  const rb = Math.min(s.rb ?? 0.03, H * 0.2);
  const tumble = (s.tumble ?? 0) * Math.min(1, H / (s.tumbleRef ?? H));
  const hwIn = Math.min(s.hwIn ?? hw * 0.6, hw - rb - 0.01);
  const ys1 = yt - crown - rs;
  const ay = Math.min(Math.max(yb, s.archY ?? yb), ys1 - rb - 0.02);
  P(0, yb); P(hwIn * 0.5, yb); P(hwIn, yb); P(hwIn, Math.max(yb, ay));
  const a0 = Math.max(yb, ay);
  for (let i = 0; i <= 5; i++) { const a = -PI / 2 + i / 5 * PI / 2; P(hw - rb + rb * Math.cos(a), a0 + rb + rb * Math.sin(a)); }
  const xs0 = hw, ys0 = a0 + rb, xs1 = hw - tumble;
  const bulge = s.bulge ?? 0;
  for (let i = 1; i <= 6; i++) { const t = i / 6; P(lerp(xs0, xs1, t) + bulge * Math.sin(PI * t), lerp(ys0, Math.max(ys0 + 0.001, ys1), t)); }
  const yS = Math.max(ys0 + 0.001, ys1);
  for (let i = 1; i <= 6; i++) { const a = i / 6 * PI / 2; P(xs1 - rs + rs * Math.cos(a), yS + rs * Math.sin(a)); }
  const xt = xs1 - rs, ytop = yS + rs; // = yt - crown
  for (let i = 1; i <= 8; i++) { const t = i / 8; const x = xt * (1 - t); P(x, ytop + crown * (1 - (x / xt) ** 2)); }
  return pts;
}
const RING_MARKS = { sideBot: 9, sideTop: 15, top0: 21, half: 29 };

function stationList(zR, zF, eR, eF, arches, step = 0.03) {
  const zs = [];
  for (let z = zR; z <= zF + 1e-9; z += step) zs.push(z);
  for (let i = 0; i <= 18; i++) { const t = i / 18 * PI / 2; zs.push(zF - eF + eF * Math.sin(t)); zs.push(zR + eR - eR * Math.sin(t)); }
  for (const a of arches || []) for (let i = 0; i <= 40; i++) { const t = i / 40 * PI; zs.push(a.z - a.R * Math.cos(t)); }
  zs.push(zR, zF);
  const s = zs.filter(z => z >= zR - 1e-9 && z <= zF + 1e-9).sort((a, b) => a - b);
  const out = [];
  for (const z of s) if (!out.length || z - out[out.length - 1] > 0.006) out.push(z);
  out[out.length - 1] = zF; out[0] = zR;
  return out;
}

// end rounding factor: 0 inside, ->1 at extremity (quarter circle)
function endK(z, zR, zF, eR, eF) {
  let kF = 0, kR = 0;
  if (eF > 0 && z > zF - eF) { const u = clamp((z - (zF - eF)) / eF, 0, 1); kF = 1 - Math.sqrt(1 - u * u); }
  if (eR > 0 && z < zR + eR) { const u = clamp(((zR + eR) - z) / eR, 0, 1); kR = 1 - Math.sqrt(1 - u * u); }
  return { kF, kR };
}

function archYAt(z, arches, yb) {
  let y = yb;
  for (const a of arches || []) { const dz = z - a.z; if (Math.abs(dz) < a.R) y = Math.max(y, a.y + Math.sqrt(a.R * a.R - dz * dz)); }
  return y;
}

// Build a loft. o: {zs, section(z), uv:{zR,zF}, caps, jRange:[j0,j1], vRef}
function loft(o) {
  const rings = o.zs.map(z => { const h = halfRing(o.section(z)); const full = h.slice(); for (let j = h.length - 2; j >= 1; j--) full.push([-h[j][0], h[j][1]]); return { z, pts: full, k: h.length - 1 }; });
  const k = rings[0].k, N = 2 * k;
  // v reference from a reference ring
  const ref = halfRing(o.section(o.vRefZ ?? (o.zs[0] + o.zs[o.zs.length - 1]) / 2));
  const cum = [0]; for (let j = 1; j < ref.length; j++) cum.push(cum[j - 1] + Math.hypot(ref[j][0] - ref[j - 1][0], ref[j][1] - ref[j - 1][1]));
  const vR = cum.map(c => 0.5 * c / cum[cum.length - 1]);
  const vOf = j => j <= k ? vR[j] : 1 - vR[N - j];
  const vS0 = vR[RING_MARKS.sideBot], vS1 = vR[RING_MARKS.sideTop];
  const vCap = (j, right) => { const jj = j % N; const v = clamp(vR[jj <= k ? jj : N - jj], vS0, vS1); return right ? v : 1 - v; };
  const L = o.uv.zF - o.uv.zR, uOf = z => (z - o.uv.zR) / L;
  const pos = [], uv = [];
  const push = (x, y, z, u, v) => { pos.push(x, y, z); uv.push(u, v); };
  const j0 = o.jRange ? o.jRange[0] : 0, j1 = o.jRange ? o.jRange[1] : N;
  const off = o.offset || 0;
  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i], B = rings[i + 1];
    for (let j = j0; j < j1; j++) {
      const jn = (j + 1) % N, vj = vOf(j), vn = jn === 0 ? 1 : vOf(jn);
      const a = A.pts[j], b = A.pts[jn], c = B.pts[j], d = B.pts[jn];
      push(a[0], a[1], A.z, uOf(A.z), vj); push(b[0], b[1], A.z, uOf(A.z), vn); push(c[0], c[1], B.z, uOf(B.z), vj);
      push(b[0], b[1], A.z, uOf(A.z), vn); push(d[0], d[1], B.z, uOf(B.z), vn); push(c[0], c[1], B.z, uOf(B.z), vj);
    }
  }
  if (o.caps !== false && !o.jRange) {
    for (const [R, front] of [[rings[rings.length - 1], true], [rings[0], false]]) {
      let cx = 0, cy = 0; R.pts.forEach(p => { cx += p[0]; cy += p[1]; }); cx /= N; cy /= N;
      const u = uOf(R.z);
      for (let j = 0; j < N; j++) {
        const jn = (j + 1) % N, a = R.pts[j], b = R.pts[jn];
        const rt = j < k, vc = rt ? (vS0 + vS1) / 2 : 1 - (vS0 + vS1) / 2, va = vCap(j, rt), vb = vCap(jn === 0 ? N : jn, rt);
        if (front) { push(cx, cy, R.z, u, vc); push(a[0], a[1], R.z, u, va); push(b[0], b[1], R.z, u, vb); }
        else { push(cx, cy, R.z, u, vc); push(b[0], b[1], R.z, u, vb); push(a[0], a[1], R.z, u, va); }
      }
    }
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g = toCreasedNormals(g, o.crease ?? PI / 5);
  if (off) { // push along normals (for shells)
    const p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + n.getX(i) * off, p.getY(i) + n.getY(i) * off, p.getZ(i) + n.getZ(i) * off);
  }
  return { geometry: g, rings, vR, k, N };
}
const ringPt = (rings, j, z) => { // interpolate ring point j at z
  let i = 0; while (i < rings.length - 2 && rings[i + 1].z < z) i++;
  const A = rings[i], B = rings[i + 1], t = clamp((z - A.z) / (B.z - A.z), 0, 1);
  return new V3(lerp(A.pts[j][0], B.pts[j][0], t), lerp(A.pts[j][1], B.pts[j][1], t), z);
};

// ---------- raycast placement ----------
const _ray = new THREE.Raycaster();
function hitOn(target, origin, dir) {
  _ray.set(new V3(...origin), new V3(...dir).normalize());
  const h = _ray.intersectObject(target, true)[0];
  if (!h) { console.warn('miss', origin, dir); return null; }
  const n = h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize();
  return { p: h.point.clone(), n };
}
function orient(obj, p, n, up = new V3(0, 1, 0), inset = 0, tilt = null) {
  if (Math.abs(n.dot(up)) > 0.95) up = new V3(0, 0, 1);
  const m = new THREE.Matrix4().lookAt(p.clone().add(n), p, up);
  obj.quaternion.setFromRotationMatrix(m);
  obj.position.copy(p).addScaledVector(n, -inset);
  if (tilt) obj.rotateX(tilt);
  return obj;
}

// wrap a flat, oriented part onto the curved body surface (local +Z = surface normal)
function conform(obj, target, grid = [9, 5]) {
  obj.updateMatrixWorld(true);
  const m = obj.matrixWorld, inv = m.clone().invert();
  const o = new V3().setFromMatrixPosition(m);
  const ex = new V3(1, 0, 0).transformDirection(m), ey = new V3(0, 1, 0).transformDirection(m), n = new V3(0, 0, 1).transformDirection(m);
  const meshes = []; obj.traverse(c => { if (c.isMesh) meshes.push(c); });
  const bb = new THREE.Box3();
  for (const c of meshes) { if (c === obj) { c.geometry.computeBoundingBox(); bb.union(c.geometry.boundingBox); continue; } c.updateMatrix(); const rel = inv.clone().multiply(c.matrixWorld); c.geometry.applyMatrix4(rel); c.position.set(0, 0, 0); c.quaternion.identity(); c.scale.set(1, 1, 1); if (c.parent !== obj) { c.parent.remove(c); obj.add(c); } c.geometry.computeBoundingBox(); bb.union(c.geometry.boundingBox); }
  const [gx, gy] = grid, H = [];
  const xs = i => lerp(bb.min.x - 0.01, bb.max.x + 0.01, i / (gx - 1)), ys = j => lerp(bb.min.y - 0.01, bb.max.y + 0.01, j / (gy - 1));
  for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
    const org = o.clone().addScaledVector(ex, xs(i)).addScaledVector(ey, ys(j)).addScaledVector(n, 0.5);
    _ray.set(org, n.clone().negate()); _ray.far = 1.2;
    const h = _ray.intersectObject(target, false)[0];
    H.push(h ? 0.5 - h.distance : NaN);
  }
  _ray.far = Infinity;
  const good = H.filter(Number.isFinite); const avg = good.length ? good.reduce((a, b) => a + b, 0) / good.length : 0;
  for (let i = 0; i < H.length; i++) if (!Number.isFinite(H[i])) H[i] = Math.min(...good, avg);
  const h0 = (() => { const i = (gx - 1) / 2, j = (gy - 1) / 2; return H[Math.round(j) * gx + Math.round(i)]; })();
  const hAt = (x, y) => {
    const fi = clamp((x - xs(0)) / (xs(gx - 1) - xs(0)) * (gx - 1), 0, gx - 1.0001), fj = clamp((y - ys(0)) / (ys(gy - 1) - ys(0)) * (gy - 1), 0, gy - 1.0001);
    const i = Math.floor(fi), j = Math.floor(fj), u = fi - i, v = fj - j;
    const a = H[j * gx + i], b = H[j * gx + i + 1], c = H[(j + 1) * gx + i], d = H[(j + 1) * gx + i + 1];
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  };
  for (const c of meshes) { const p = c.geometry.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + hAt(p.getX(i), p.getY(i)) - h0); p.needsUpdate = true; c.geometry.computeBoundingBox(); c.geometry.computeBoundingSphere(); }
  return obj;
}

// ---------- materials ----------
export const TEAMS = {
  blue: { name: 'Blue', paint: '#1d5bff', deep: '#0a1a44', accent: '#8fe3ff', glow: '#4fb6ff', trim: '#0c1426' },
  orange: { name: 'Orange', paint: '#ff6a10', deep: '#3d1404', accent: '#ffd35a', glow: '#ff9a2e', trim: '#24130b' },
};

function makeMaterials(team, car) {
  const T = TEAMS[team];
  const std = (o, name) => { const m = new THREE.MeshStandardMaterial(o); m.name = name; return m; };
  const phy = (o, name) => { const m = new THREE.MeshPhysicalMaterial(o); m.name = name; return m; };
  const tex = liveryTexture(car, T);
  return {
    T,
    paint: phy(Object.assign({ map: tex, color: '#ffffff', metalness: car.paintMetal ?? 0.45, roughness: car.paintRough ?? 0.32, clearcoat: 1, clearcoatRoughness: 0.04 }, tex.userData.normalMap ? { normalMap: tex.userData.normalMap, normalScale: new THREE.Vector2(0.8, 0.8), clearcoatNormalMap: tex.userData.normalMap, clearcoatNormalScale: new THREE.Vector2(0.8, 0.8) } : {}), 'Paint_Livery'),
    paintPlain: phy({ color: car.plainColor?.(T) ?? T.paint, metalness: car.paintMetal ?? 0.45, roughness: car.paintRough ?? 0.32, clearcoat: 1, clearcoatRoughness: 0.04 }, 'Paint'),
    paintDeep: phy({ color: T.deep, metalness: 0.5, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.06 }, 'Paint_Secondary'),
    accent: phy({ color: T.accent, metalness: 0.2, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 }, 'Accent'),
    glass: phy({ color: '#05080c', metalness: 0.35, roughness: 0.03, clearcoat: 1, clearcoatRoughness: 0.0 }, 'Glass'),
    trim: std({ color: '#0c0d0f', metalness: 0.1, roughness: 0.55 }, 'Trim_Black'),
    gloss: phy({ color: '#08090b', metalness: 0.2, roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.05 }, 'Gloss_Black'),
    plastic: std({ color: '#141518', metalness: 0.0, roughness: 0.82 }, 'Plastic_Textured'),
    carbon: phy({ map: carbonTexture(), color: '#ffffff', metalness: 0.3, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 }, 'Carbon'),
    chrome: std({ color: '#e8eaec', metalness: 1, roughness: 0.06 }, 'Chrome'),
    alu: std({ color: '#b9bcc2', metalness: 1, roughness: 0.28 }, 'Aluminium'),
    titanium: phy({ color: '#8a8f99', metalness: 1, roughness: 0.22, iridescence: 0.6, iridescenceIOR: 1.6 }, 'Titanium'),
    darkMetal: std({ color: '#2a2c31', metalness: 0.9, roughness: 0.35 }, 'Dark_Metal'),
    steel: std({ color: '#55585e', metalness: 0.95, roughness: 0.42 }, 'Brake_Steel'),
    rubber: std({ color: '#141414', metalness: 0, roughness: 0.92 }, 'Rubber'),
    rubberSide: std({ color: '#1b1b1c', metalness: 0, roughness: 0.78 }, 'Rubber_Sidewall'),
    rim: std({ color: car.rimColor ?? '#2d3036', metalness: 1, roughness: car.rimRough ?? 0.3 }, 'Rim'),
    rimLip: std({ color: car.rimLipColor ?? '#d9dbde', metalness: 1, roughness: 0.12 }, 'Rim_Lip'),
    caliper: phy({ color: car.caliper?.(T) ?? T.accent, metalness: 0.1, roughness: 0.3, clearcoat: 1 }, 'Caliper'),
    headlight: std({ color: '#ffffff', emissive: '#e9f4ff', emissiveIntensity: 4 }, 'Light_Head'),
    drl: std({ color: '#ffffff', emissive: T.glow, emissiveIntensity: 3.5 }, 'Light_DRL'),
    tail: std({ color: '#ff1a1a', emissive: '#ff1010', emissiveIntensity: 3.5 }, 'Light_Tail'),
    tailDim: std({ color: '#5a0606', emissive: '#7a0303', emissiveIntensity: 1.2 }, 'Light_Tail_Dim'),
    amber: std({ color: '#ffae1a', emissive: '#ff9a00', emissiveIntensity: 2.5 }, 'Light_Indicator'),
    housing: std({ color: '#111317', metalness: 0.8, roughness: 0.25 }, 'Light_Housing'),
    reflector: std({ color: '#c9ced6', metalness: 1, roughness: 0.15 }, 'Light_Reflector'),
    lens: phy({ color: '#ffffff', metalness: 0, roughness: 0.02, transparent: true, opacity: 0.18, clearcoat: 1, depthWrite: false }, 'Lens_Clear'),
    boostCore: std({ color: '#ffffff', emissive: T.glow, emissiveIntensity: 6 }, 'Boost_Core'),
    flame: Object.assign(new THREE.MeshBasicMaterial({ color: T.glow, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }), { name: 'Boost_Flame' }),
    heat: std({ color: '#3b3540', metalness: 1, roughness: 0.3 }, 'Exhaust_Heat'),
    mirror: std({ color: '#f2f4f7', metalness: 1, roughness: 0.02 }, 'Mirror'),
    glassTint: phy({ color: '#0b1118', metalness: 0, roughness: 0.02, transparent: true, opacity: 0.62, depthWrite: false, envMapIntensity: 1.4, specularIntensity: 1 }, 'Glass_Tinted'),
    carpet: std({ color: '#121316', metalness: 0, roughness: 0.95 }, 'Interior_Carpet'),
    interior: std({ color: '#17181c', metalness: 0.05, roughness: 0.7 }, 'Interior_Trim'),
    seatShell: phy({ map: carbonTexture(), color: '#ffffff', metalness: 0.3, roughness: 0.4, clearcoat: 0.6 }, 'Seat_Shell'),
    alcantara: std({ color: '#1d1e22', metalness: 0, roughness: 0.92 }, 'Alcantara'),
    screen: std({ color: '#000000', emissive: T.glow, emissiveIntensity: 1.6 }, 'Screen'),
    cage: phy({ color: car.cageColor?.(T) ?? T.accent, metalness: 0.3, roughness: 0.35, clearcoat: 0.8 }, 'Roll_Cage'),
    harness: std({ color: car.harness?.(T) ?? T.paint, metalness: 0, roughness: 0.8 }, 'Harness'),
    extinguisher: phy({ color: '#c8141a', metalness: 0.2, roughness: 0.3, clearcoat: 1 }, 'Extinguisher'),
    liner: std({ color: '#0e0f11', metalness: 0, roughness: 0.88 }, 'Arch_Liner'),
    discFace: std({ map: discFaceTexture(), color: '#ffffff', metalness: 0.85, roughness: 0.38 }, 'Brake_Disc_Face'),
    perf: std({ map: perforatedTexture(), color: '#ffffff', metalness: 1, roughness: 0.32 }, 'Heat_Shield_Perforated'),
    reverse: std({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.9 }, 'Light_Reverse'),
    badgeChrome: std({ color: '#ffffff', metalness: 1, roughness: 0.12 }, 'Badge_Chrome'),
    hazard: null,
  };
}

function carbonTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d');
  x.fillStyle = '#0d0e10'; x.fillRect(0, 0, 256, 256);
  const s = 16;
  for (let i = 0; i < 256 / s; i++) for (let j = 0; j < 256 / s; j++) {
    const g = x.createLinearGradient(i * s, j * s, i * s + s, j * s + s);
    const odd = (i + j) % 2;
    g.addColorStop(0, odd ? '#1b1d21' : '#0b0c0e'); g.addColorStop(0.5, odd ? '#2a2d33' : '#16181b'); g.addColorStop(1, odd ? '#141619' : '#0a0b0c');
    x.fillStyle = g; x.fillRect(i * s, j * s, s, s);
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(6, 6); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

// ---------- livery texture ----------
// u: 0 rear -> 1 front. v: 0 bottom-center, side, 0.5 top-center (right half), 0.5..1 left half mirrored.
function liveryTexture(car, T) {
  const W = 2048, H = 2048;
  const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
  const m = car._marks; // v marks from body loft
  const L = car.L, zR = car.zR;
  const U = z => (z - zR) / L * W;          // z -> canvas x
  const Y = v => (1 - v) * H;               // v -> canvas y
  // helpers mirrored on both halves: v given for right half (0..0.5); also draws at 1-v
  const band = (v0, v1, z0, z1, col) => { x.fillStyle = col; for (const [a, b] of [[v0, v1], [1 - v1, 1 - v0]]) x.fillRect(U(z0), Y(b), U(z1) - U(z0), Y(a) - Y(b)); };
  const poly = (pts, col) => { // pts [z, v] right half; mirrored
    x.fillStyle = col;
    for (const mir of [false, true]) { x.beginPath(); pts.forEach(([z, v], i) => { const vv = mir ? 1 - v : v; i ? x.lineTo(U(z), Y(vv)) : x.moveTo(U(z), Y(vv)); }); x.closePath(); x.fill(); }
  };
  const line = (pts, col, w) => { x.strokeStyle = col; x.lineWidth = w; x.lineCap = 'round'; for (const mir of [false, true]) { x.beginPath(); pts.forEach(([z, v], i) => { const vv = mir ? 1 - v : v; i ? x.lineTo(U(z), Y(vv)) : x.moveTo(U(z), Y(vv)); }); x.stroke(); } };
  const sideV = f => lerp(m.sideBot, m.sideTop, f); // fraction up the side panel
  const topV = f => lerp(m.top0, 0.5, f);          // fraction from shoulder edge to center
  const text = (str, zc, f, hPx, col, font, stroke) => { // on both sides reading correctly
    for (const right of [true, false]) {
      x.save();
      const vy = right ? sideV(f) : 1 - sideV(f);
      x.translate(U(zc), Y(vy));
      if (right) x.scale(-1, 1); else x.scale(1, -1);
      x.font = `${font || '900'} ${hPx}px "Arial Black", Impact, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
      if (stroke) { x.lineWidth = hPx * 0.12; x.strokeStyle = stroke; x.strokeText(str, 0, 0); }
      x.fillStyle = col; x.fillText(str, 0, 0); x.restore();
    }
  };
  // base
  x.fillStyle = T.paint; x.fillRect(0, 0, W, H);
  // underside / wheel-well / lower corner -> dark
  band(0, m.sideBot - 0.002, zR, zR + L, '#0b0c0e');
  car.livery({ x, band, poly, line, text, sideV, topV, U, Y, T, m, W, H });
  // panel seams: drawn into the livery and into a height map -> normal map (grooves catch the clearcoat)
  const cuts = [];
  const S = { m, sideV, topV,
    cut: pts => cuts.push(pts),
    door: (zf, zr, top = m.top0 - 0.004, bot = 0.05) => { cuts.push([[zf, top], [zf, sideV(bot)], [zr, sideV(bot)], [zr, top]]); },
    hood: (z, f = 0.06, zEnd = car.zF + 0.1) => { cuts.push([[zEnd, topV(f)], [z, topV(f)], [z, 0.5]]); },
    trunk: (z, f = 0.06, zEnd = car.zR - 0.1) => { cuts.push([[zEnd, topV(f)], [z, topV(f)], [z, 0.5]]); },
    vline: (z, f0, f1) => cuts.push([[z, sideV(f0)], [z, sideV(f1)]]),
    flap: (zc, f, w, hgt) => { const a = sideV(f - hgt / 2), b = sideV(f + hgt / 2); cuts.push([[zc - w / 2, a], [zc + w / 2, a], [zc + w / 2, b], [zc - w / 2, b], [zc - w / 2, a]]); },
  };
  if (car.seams) car.seams(S);
  for (const pts of cuts) { line(pts, 'rgba(0,0,0,0.6)', 3.2); }
  for (const pts of cuts) { x.save(); x.translate(0, -2); line(pts, 'rgba(255,255,255,0.10)', 1.2); x.restore(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.name = car.id + '_livery';
  if (cuts.length) {
    const hC = document.createElement('canvas'); hC.width = W; hC.height = H; const hx = hC.getContext('2d');
    hx.fillStyle = '#ffffff'; hx.fillRect(0, 0, W, H); hx.filter = 'blur(2.2px)'; hx.strokeStyle = '#000000'; hx.lineWidth = 6; hx.lineCap = 'round'; hx.lineJoin = 'round';
    for (const pts of cuts) for (const mir of [false, true]) { hx.beginPath(); pts.forEach(([z, v], i) => { const vv = mir ? 1 - v : v; i ? hx.lineTo(U(z), Y(vv)) : hx.moveTo(U(z), Y(vv)); }); hx.stroke(); }
    const hd = hx.getImageData(0, 0, W, H).data, nC = document.createElement('canvas'); nC.width = W; nC.height = H; const nx = nC.getContext('2d'); const out = nx.createImageData(W, H); const od = out.data;
    const k = 2.2 / 255;
    for (let yy = 0; yy < H; yy++) for (let xx = 0; xx < W; xx++) {
      const i = (yy * W + xx) * 4;
      const hl = hd[(yy * W + Math.max(0, xx - 1)) * 4], hr = hd[(yy * W + Math.min(W - 1, xx + 1)) * 4], hu = hd[(Math.max(0, yy - 1) * W + xx) * 4], hb = hd[(Math.min(H - 1, yy + 1) * W + xx) * 4];
      let a = -(hr - hl) * k, b = (hb - hu) * k, cc = 1; const l = Math.hypot(a, b, cc); a /= l; b /= l; cc /= l;
      od[i] = (a * 0.5 + 0.5) * 255; od[i + 1] = (b * 0.5 + 0.5) * 255; od[i + 2] = (cc * 0.5 + 0.5) * 255; od[i + 3] = 255;
    }
    nx.putImageData(out, 0, 0);
    const nt = new THREE.CanvasTexture(nC); nt.colorSpace = THREE.NoColorSpace; nt.anisotropy = 8; nt.name = car.id + '_seams_normal';
    t.userData.normalMap = nt;
  }
  return t;
}

// ---------- small texture generators ----------
const _texCache = new Map();
function tireTextTexture(brand, model, ratio) {
  const key = brand + model + ratio.toFixed(3);
  if (_texCache.has(key)) return _texCache.get(key);
  const S = 2048, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
  const R = S / 2, rIn = ratio * R, mid = (rIn + R) / 2, band = R - rIn;
  x.translate(R, R);
  const arcText = (str, a0, size, weight = 900, spacing = 1.08) => {
    x.font = `${weight} ${size}px "Arial Black", Impact, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    let total = 0; const ws = [...str].map(ch => { const w = x.measureText(ch).width * spacing; total += w; return w; });
    let a = a0 - total / mid / 2;
    [...str].forEach((ch, i) => { const aa = a + ws[i] / mid / 2; x.save(); x.rotate(aa); x.translate(0, -mid); x.fillText(ch, 0, 0); x.restore(); a += ws[i] / mid; });
  };
  x.fillStyle = '#ffffff';
  const big = band * 0.62, small = band * 0.36;
  for (const a of [0, PI]) { arcText(brand, a, big, 900, 1.12); arcText(model, a + PI / 2, small, 800, 1.2); }
  // thin printed rings
  x.strokeStyle = '#ffffff'; x.lineWidth = band * 0.04;
  for (const rr of [rIn + band * 0.1, R - band * 0.1]) { x.beginPath(); x.arc(0, 0, rr, 0, 2 * PI); x.stroke(); }
  const t = new THREE.CanvasTexture(c); t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace; t.name = 'tire_lettering';
  _texCache.set(key, t); return t;
}
function discFaceTexture() {
  if (_texCache.has('disc')) return _texCache.get('disc');
  const S = 1024, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
  const R = S / 2; x.translate(R, R);
  for (let r = R; r > R * 0.48; r -= 2) { const l = 120 + 28 * Math.sin(r * 0.9) + 20 * Math.random(); x.strokeStyle = `rgb(${l},${l + 2},${l + 6})`; x.lineWidth = 2.2; x.beginPath(); x.arc(0, 0, r, 0, 2 * PI); x.stroke(); }
  // inner hat ring
  x.fillStyle = '#5c6068'; x.beginPath(); x.arc(0, 0, R * 0.5, 0, 2 * PI); x.fill();
  // drilled holes (3 staggered rows) + curved slots
  x.fillStyle = '#121315';
  for (let i = 0; i < 36; i++) { const a = i / 36 * 2 * PI; for (const [rr, off] of [[0.64, 0], [0.75, 0.5], [0.86, 0]]) { const aa = a + off * 2 * PI / 36; x.beginPath(); x.arc(Math.cos(aa) * R * rr, Math.sin(aa) * R * rr, R * 0.022, 0, 2 * PI); x.fill(); } }
  x.strokeStyle = '#1b1c1f'; x.lineWidth = R * 0.014; x.lineCap = 'round';
  for (let i = 0; i < 12; i++) { const a = i / 12 * 2 * PI + 0.1; x.beginPath(); x.arc(Math.cos(a) * R * 0.2, Math.sin(a) * R * 0.2, R * 0.62, a + 0.1, a + 0.5); x.stroke(); }
  const t = new THREE.CanvasTexture(c); t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace; t.name = 'brake_disc';
  _texCache.set('disc', t); return t;
}
function perforatedTexture() {
  if (_texCache.has('perf')) return _texCache.get('perf');
  const c = document.createElement('canvas'); c.width = 512; c.height = 128; const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 128); g.addColorStop(0, '#c4c7cc'); g.addColorStop(0.5, '#e9ebee'); g.addColorStop(1, '#b0b3b8'); x.fillStyle = g; x.fillRect(0, 0, 512, 128);
  x.fillStyle = '#141518';
  for (let row = 0; row < 6; row++) for (let i = 0; i < 40; i++) { const px = 8 + i * 12.6 + (row % 2) * 6.3, py = 12 + row * 20.5; x.beginPath(); x.arc(px, py, 4.2, 0, 2 * PI); x.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.wrapS = THREE.RepeatWrapping; t.name = 'perforated';
  _texCache.set('perf', t); return t;
}
// text decal (chrome or painted lettering), local +Z out of the surface
function textDecal(str, w, h, mat, opts = {}) {
  const key = 'decal' + str + (opts.font || '') + (opts.italic ? 'i' : '');
  let tex = _texCache.get(key);
  if (!tex) {
    const c = document.createElement('canvas'); c.width = 1024; c.height = Math.round(1024 * h / w); const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.textAlign = 'center'; x.textBaseline = 'middle';
    let fs = c.height * 0.9; x.font = `${opts.italic ? 'italic ' : ''}${opts.weight || 900} ${fs}px ${opts.font || '"Arial Black", Impact, sans-serif'}`;
    const mw = x.measureText(str).width; if (mw > c.width * 0.96) { fs *= c.width * 0.96 / mw; x.font = `${opts.italic ? 'italic ' : ''}${opts.weight || 900} ${fs}px ${opts.font || '"Arial Black", Impact, sans-serif'}`; }
    if (opts.spacing) x.letterSpacing = opts.spacing + 'px';
    x.fillText(str, c.width / 2, c.height / 2);
    tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.name = 'decal_' + str.replace(/\W/g, '');
    _texCache.set(key, tex);
  }
  const m = mat.clone(); m.map = tex; m.alphaTest = 0.5; m.transparent = false; m.name = (mat.name || 'Decal') + '_' + str.replace(/\W/g, '');
  const g = new THREE.PlaneGeometry(w, h, 8, 2);
  const o = mesh(g, m, 'Badge_Text'); o.castShadow = false; return o;
}

// ---------- wheel ----------
function makeWheel(o, M) {
  const { r, w, rimR, style } = o;
  const hw = w / 2;
  const root = new THREE.Group(); const spin = new THREE.Group(); spin.name = 'Spin'; root.add(spin);
  const toX = g => { g.rotateZ(-PI / 2); return g; }; // lathe Y-axis -> X axis
  // tire carcass
  const lugH = o.lugH ?? 0.022, rb = r - lugH, sh = Math.min(0.07, w * 0.22), ri = rimR * 1.0;
  const prof = [];
  prof.push(new THREE.Vector2(ri, -hw * 0.86));
  for (let i = 1; i <= 8; i++) { const t = i / 8; prof.push(new THREE.Vector2(lerp(ri, rb - sh, t), -hw + sh * 0 - 0.018 * Math.sin(PI * t) + (1 - t) * hw * 0.14 - (1 - t) * 0)); }
  for (let i = 1; i <= 6; i++) { const a = -PI / 2 + i / 6 * PI / 2; prof.push(new THREE.Vector2(rb - sh + sh * Math.cos(a), -hw + sh + sh * Math.sin(a))); }
  for (let i = 1; i <= 6; i++) { const t = i / 6; prof.push(new THREE.Vector2(rb + 0.004 * Math.sin(PI * t), lerp(-hw + sh, hw - sh, t))); }
  for (let i = 1; i <= 6; i++) { const a = i / 6 * PI / 2; prof.push(new THREE.Vector2(rb - sh + sh * Math.cos(a), hw - sh + sh * Math.sin(a))); }
  for (let i = 1; i <= 8; i++) { const t = i / 8; prof.push(new THREE.Vector2(lerp(rb - sh, ri, t), hw + 0.018 * Math.sin(PI * t) - t * hw * 0.14)); }
  const tireG = toX(new THREE.LatheGeometry(prof.reverse(), 96));
  spin.add(mesh(tireG, M.rubberSide, 'Tire'));
  // sidewall rings (outer face)
  const ringG = merge([toX(new THREE.TorusGeometry(lerp(ri, rb, 0.22), 0.006, 6, 96).rotateX(PI / 2).translate(0, hw * 0.93, 0)),
    toX(new THREE.TorusGeometry(lerp(ri, rb, 0.62), 0.004, 6, 96).rotateX(PI / 2).translate(0, hw + 0.012, 0)),
    toX(new THREE.TorusGeometry(lerp(ri, rb, 0.22), 0.006, 6, 96).rotateX(PI / 2).translate(0, -hw * 0.93, 0))]);
  spin.add(mesh(ringG, M.rubberSide, 'Tire_Bead'));
  // tread lugs
  const lugs = [], N = o.lugs ?? 44;
  for (let i = 0; i < N; i++) {
    const ang = i / N * 2 * PI;
    for (const L of o.tread(i, hw, sh)) { // {a, wAx, len, yaw, h}
      const g = new THREE.BoxGeometry(L.wAx, (L.h ?? lugH) + 0.01, L.len);
      g.rotateY(L.yaw || 0);
      g.translate(L.a, rb + ((L.h ?? lugH) + 0.01) / 2 - 0.01 + (L.dr || 0), 0);
      g.rotateX(ang); // around X axis: y,z plane
      lugs.push(g);
    }
  }
  spin.add(mesh(merge(lugs), M.rubber, 'Tire_Tread'));
  // rim barrel + lip
  const face = hw * (o.dish ?? 0.55);
  const barrel = [
    new THREE.Vector2(rimR * 0.93, -hw * 0.86), new THREE.Vector2(rimR * 1.0, -hw * 0.86), new THREE.Vector2(rimR * 1.0, -hw * 0.8),
    new THREE.Vector2(rimR * 0.94, -hw * 0.74), new THREE.Vector2(rimR * 0.9, hw * 0.2), new THREE.Vector2(rimR * 0.94, hw * 0.74),
    new THREE.Vector2(rimR * 1.04, hw * 0.8), new THREE.Vector2(rimR * 1.05, hw * 0.88), new THREE.Vector2(rimR * 1.0, hw * 0.92),
    new THREE.Vector2(rimR * 0.9, hw * 0.9), new THREE.Vector2(rimR * 0.86, face + 0.01)];
  const barrelG = toX(new THREE.LatheGeometry(barrel.reverse(), 72));
  const barrelMesh = mesh(barrelG, o.lipMat ? M[o.lipMat] : M.rimLip, 'Rim_Barrel'); barrelMesh.material = barrelMesh.material.clone(); barrelMesh.material.side = THREE.DoubleSide; barrelMesh.material.name = 'Rim_Barrel';
  spin.add(barrelMesh);
  // inner rim backing (dark) so you can't see through
  spin.add(mesh(cylAt(rimR * 0.9, rimR * 0.9, 0.01, 48, 'x', -hw * 0.6, 0, 0), M.darkMetal, 'Rim_Back'));
  // brake disc + hat
  const discR = rimR * 0.78;
  spin.add(mesh(merge([cylAt(discR, discR, 0.032, 64, 'x', -hw * 0.05, 0, 0), cylAt(discR * 0.45, discR * 0.5, 0.08, 32, 'x', hw * 0.06, 0, 0)]), M.steel, 'Brake_Disc'));
  // drilled holes / slots look: darker ring
  spin.add(mesh(toX(new THREE.TorusGeometry(discR * 0.75, 0.006, 4, 64).rotateX(PI / 2).translate(0, -hw * 0.05 + 0.017, 0)), M.darkMetal, 'Brake_Slots'));
  // drilled + slotted disc faces
  for (const sd of [1, -1]) { const rg = new THREE.RingGeometry(discR * 0.5, discR * 0.985, 64, 1); rg.rotateY(sd * PI / 2); rg.translate(-hw * 0.05 + sd * 0.0165, 0, 0); spin.add(mesh(rg, M.discFace, 'Brake_Disc_Face')); }
  // sidewall lettering (outer face), follows the sidewall bulge
  if (o.brand) {
    const span = (rb - sh) - ri, r0 = ri + span * 0.06, r1 = rb - sh + Math.min(sh * 0.35, 0.025);
    const tex = tireTextTexture(o.brand, o.model || '', r0 / r1);
    if (!M._tireText) { M._tireText = new Map(); }
    let tm = M._tireText.get(tex); if (!tm) { tm = new THREE.MeshStandardMaterial({ color: '#e9e9e6', map: tex, roughness: 0.65, metalness: 0, alphaTest: 0.5 }); tm.name = 'Tire_Lettering'; M._tireText.set(tex, tm); }
    const rg = new THREE.RingGeometry(r0, r1, 160, 3); const p = rg.attributes.position;
    for (let i = 0; i < p.count; i++) { const rr = Math.hypot(p.getX(i), p.getY(i)); const t = clamp(((rb - sh) - rr) / span, -0.4, 1); const bulge = t >= 0 ? 0.018 * Math.sin(PI * t) - t * hw * 0.14 : -sh * (1 - Math.sqrt(Math.max(0, 1 - (t * span / sh) ** 2))); p.setZ(i, hw + bulge + 0.0025); }
    rg.computeVertexNormals(); rg.rotateY(PI / 2);
    // RingGeometry z became x; original x -> -z (reads correctly from outside)
    spin.add(mesh(rg, tm, 'Tire_Lettering'));
  }
  // spokes
  const spokeG = o.spokes(rimR, face, hw);
  spin.add(mesh(spokeG, M.rim, 'Rim_Spokes'));
  // hub + center cap + lug nuts
  const hubR = rimR * (o.hub ?? 0.24);
  const nuts = [], nN = o.nuts ?? 5;
  for (let i = 0; i < nN; i++) { const a = i / nN * 2 * PI; nuts.push(cylAt(0.016, 0.016, 0.03, 6, 'x', face + 0.04, Math.cos(a) * hubR * 0.68, Math.sin(a) * hubR * 0.68)); }
  spin.add(mesh(merge(nuts), M.chrome, 'Lug_Nuts'));
  spin.add(mesh(merge([cylAt(hubR, hubR * 1.02, 0.05, 40, 'x', face + 0.01, 0, 0)]), M.rim, 'Hub'));
  const cap = new THREE.SphereGeometry(hubR * 0.42, 24, 12, 0, 2 * PI, 0, PI / 2); cap.scale(1, 0.45, 1); toX(cap); cap.translate(face + 0.035, 0, 0);
  spin.add(mesh(merge([cap, cylAt(hubR * 0.42, hubR * 0.42, 0.012, 24, 'x', face + 0.03, 0, 0)]), M.accent, 'Center_Cap'));
  // valve stem
  spin.add(mesh(cylAt(0.006, 0.006, 0.03, 8, 'x', face + 0.0, rimR * 0.9, 0), M.chrome, 'Valve'));
  // caliper (static, not spinning)
  const cal = new THREE.Shape(); const c0 = 0.5 * PI - 0.55, c1 = 0.5 * PI + 0.25, rin = discR * 0.62, rout = discR * 1.07;
  cal.absarc(0, 0, rout, c0, c1, false); cal.absarc(0, 0, rin, c1, c0, true);
  const calG = new THREE.ExtrudeGeometry(cal, { depth: 0.085, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 3, curveSegments: 16 });
  calG.translate(0, 0, -0.0425); calG.rotateY(PI / 2); // shape plane XY -> ZY, extrude along X
  // shape x->z: currently shape (x,y) with rotateY(+90): x->-z. arc centered at top
  calG.translate(-hw * 0.05, 0, 0);
  root.add(mesh(calG, M.caliper, 'Caliper'));
  return root;
}

// spoke designs ----
function spokeOrient(g, face) { // shape in (radial, tangential), extruded along +z -> wheel x
  g.applyMatrix4(new THREE.Matrix4().makeBasis(new V3(0, 1, 0), new V3(0, 0, 1), new V3(1, 0, 0)));
  g.translate(face, 0, 0); return g;
}
const SPOKES = {
  split5: (R, face, hw) => { // five split spokes with concave dish
    const gs = [];
    for (let i = 0; i < 5; i++) for (const s of [-1, 1]) {
      const sh = new THREE.Shape();
      const r0 = R * 0.24, r1 = R * 0.93;
      sh.moveTo(r0, s * 0.012); sh.lineTo(r0, s * 0.05); sh.quadraticCurveTo(R * 0.6, s * 0.09, r1, s * 0.13); sh.lineTo(r1, s * 0.085); sh.quadraticCurveTo(R * 0.6, s * 0.045, r0, s * 0.012);
      const g = new THREE.ExtrudeGeometry(sh, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 2, curveSegments: 10 });
      // dish: push spokes outward toward face at rim
      spokeOrient(g, face - 0.035);
      const p = g.attributes.position; for (let k = 0; k < p.count; k++) { const rr = Math.hypot(p.getY(k), p.getZ(k)); p.setX(k, p.getX(k) - 0.05 * Math.max(0, 1 - rr / R) ** 1.5 + 0.0); }
      g.rotateX(i / 5 * 2 * PI); gs.push(g);
    }
    return merge(gs);
  },
  mesh10: (R, face) => { // ten thin straight spokes + ring
    const gs = [];
    for (let i = 0; i < 10; i++) {
      const sh = roundedShape([[R * 0.22, -0.024], [R * 0.93, -0.014], [R * 0.93, 0.014], [R * 0.22, 0.024]], 0.006);
      const g = new THREE.ExtrudeGeometry(sh, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.005, bevelSegments: 2 });
      spokeOrient(g, face - 0.04);
      const p = g.attributes.position; for (let k = 0; k < p.count; k++) { const rr = Math.hypot(p.getY(k), p.getZ(k)); p.setX(k, p.getX(k) + 0.03 * Math.sin(PI * clamp((rr - R * 0.22) / (R * 0.71), 0, 1)) * 0.6); }
      g.rotateX(i / 10 * 2 * PI + 0.1 * 0); gs.push(g);
    }
    return merge(gs);
  },
  beadlock6: (R, face) => { // chunky 6 spoke with cutout windows + beadlock bolt ring
    const gs = [];
    for (let i = 0; i < 6; i++) {
      const sh = roundedShape([[R * 0.2, -0.06], [R * 0.86, -0.1], [R * 0.86, 0.1], [R * 0.2, 0.06]], 0.02);
      const hole = new THREE.Path(); hole.absellipse(R * 0.56, 0, R * 0.14, 0.03, 0, 2 * PI, false); sh.holes.push(hole);
      const g = new THREE.ExtrudeGeometry(sh, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 2, curveSegments: 14 });
      spokeOrient(g, face - 0.06); g.rotateX(i / 6 * 2 * PI); gs.push(g);
    }
    // beadlock ring
    const ring = new THREE.TorusGeometry(R * 0.985, 0.028, 8, 96); ring.scale(1, 1, 0.8); ring.rotateY(PI / 2); ring.translate(face + 0.06 + 0.04, 0, 0); gs.push(ring);
    for (let i = 0; i < 24; i++) { const a = i / 24 * 2 * PI; gs.push(cylAt(0.011, 0.011, 0.022, 6, 'x', face + 0.115, Math.cos(a) * R * 0.985, Math.sin(a) * R * 0.985)); }
    return merge(gs);
  },
  dish8: (R, face, hw) => { // deep dish: recessed 8 spokes + conical dish wall
    const gs = [];
    for (let i = 0; i < 8; i++) {
      const sh = roundedShape([[R * 0.22, -0.035], [R * 0.72, -0.05], [R * 0.72, 0.05], [R * 0.22, 0.035]], 0.012);
      const g = new THREE.ExtrudeGeometry(sh, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 2 });
      spokeOrient(g, face - 0.1); g.rotateX(i / 8 * 2 * PI + PI / 8); gs.push(g);
    }
    // spoke ring at R*0.72
    const ring = new THREE.TorusGeometry(R * 0.72, 0.022, 8, 80); ring.rotateY(PI / 2); ring.translate(face - 0.1, 0, 0); gs.push(ring);
    return merge(gs);
  },
};
// dish wall for deep dish (polished)
function dishWall(R, face, hw) {
  const pts = [new THREE.Vector2(R * 0.72, face - 0.1), new THREE.Vector2(R * 0.74, face - 0.09), new THREE.Vector2(R * 0.92, hw * 0.86), new THREE.Vector2(R * 0.96, hw * 0.9)];
  const g = new THREE.LatheGeometry(pts.reverse(), 72); g.rotateZ(-PI / 2); return g;
}

// tread patterns -> (i, hw, sh) => [{a, wAx, len, yaw}]
const TREADS = {
  street: (i, hw) => { const s = i % 2 ? 1 : -1; return [
    { a: -hw * 0.62, wAx: hw * 0.5, len: 0.05, yaw: 0.35 * s }, { a: 0, wAx: hw * 0.42, len: 0.045, yaw: -0.2 }, { a: hw * 0.62, wAx: hw * 0.5, len: 0.05, yaw: -0.35 * s }]; },
  chevron: (i, hw) => [
    { a: -hw * 0.45, wAx: hw * 0.8, len: 0.038, yaw: 0.55 }, { a: hw * 0.45, wAx: hw * 0.8, len: 0.038, yaw: -0.55 }],
  slick: (i, hw) => [ { a: -hw * 0.4, wAx: hw * 0.7, len: 0.07, yaw: 0 }, { a: hw * 0.4, wAx: hw * 0.7, len: 0.07, yaw: 0 }],
  mud: (i, hw) => { const s = i % 2 ? 1 : -1; return [
    { a: -s * hw * 0.62, wAx: hw * 0.62, len: 0.1, yaw: 0.22 * s, h: 0.045 }, { a: s * hw * 0.2, wAx: hw * 0.62, len: 0.085, yaw: -0.12 * s, h: 0.042 },
    { a: s * hw * 0.92, wAx: hw * 0.16, len: 0.07, yaw: 0, h: 0.03, dr: -0.03 }]; },
};

// ---------- reusable details ----------
function boostNozzle(r, len, M, glowLen = 0.9) {
  const g = new THREE.Group(); g.name = 'Boost_Nozzle';
  // outer heat-tinted shell (pointing -Z)
  const prof = [new THREE.Vector2(r * 0.86, 0), new THREE.Vector2(r, 0.01), new THREE.Vector2(r * 1.02, len * 0.3), new THREE.Vector2(r * 1.12, len * 0.92), new THREE.Vector2(r * 1.18, len), new THREE.Vector2(r * 1.05, len * 1.02), new THREE.Vector2(r * 0.98, len * 0.95), new THREE.Vector2(r * 0.86, len * 0.2)];
  const shell = new THREE.LatheGeometry(prof, 40); shell.rotateX(-PI / 2); // y -> -z
  g.add(mesh(shell, M.titanium, 'Nozzle_Shell'));
  // inner vanes ring + glowing core
  g.add(mesh(cylAt(r * 0.86, r * 0.86, 0.01, 32, 'z', 0, 0, -len * 0.25), M.boostCore, 'Nozzle_Core'));
  const vanes = []; for (let i = 0; i < 8; i++) vanes.push(boxAt(0.006, r * 1.6, 0.05, 0, 0, -len * 0.45, 0, 0, i / 8 * PI));
  g.add(mesh(merge(vanes), M.darkMetal, 'Nozzle_Vanes'));
  // flame (toggleable)
  const fl = new THREE.Group(); fl.name = 'Boost_Flame';
  const cone = new THREE.ConeGeometry(r * 0.8, glowLen, 20, 1, true); cone.rotateX(-PI / 2); cone.translate(0, 0, -len - glowLen / 2 + 0.02);
  const inner = new THREE.ConeGeometry(r * 0.45, glowLen * 0.55, 16, 1, true); inner.rotateX(-PI / 2); inner.translate(0, 0, -len - glowLen * 0.27 + 0.02);
  fl.add(new THREE.Mesh(cone, M.flame)); const im = new THREE.Mesh(inner, M.flame.clone()); im.material.color.set('#fff1d6'); im.material.opacity = 0.55; im.material.name = 'Boost_Flame_Core'; fl.add(im);
  fl.visible = false; g.add(fl);
  return g;
}
function lightUnit(shapePts, round, depth, mats, opts = {}) {
  // local: +Z out of the surface, +Y up. housing + emissive element + clear lens
  const g = new THREE.Group();
  // hollow housing: thin back plate + side walls, so every element inside stays visible through the lens
  const cx = shapePts.reduce((t, p) => t + p[0], 0) / shapePts.length, cy = shapePts.reduce((t, p) => t + p[1], 0) / shapePts.length;
  const hx = Math.max(...shapePts.map(p => Math.abs(p[0] - cx))), hy = Math.max(...shapePts.map(p => Math.abs(p[1] - cy)));
  const fx = 1 - 0.014 / hx, fy = 1 - 0.014 / hy, inner = shapePts.map(p => [cx + (p[0] - cx) * fx, cy + (p[1] - cy) * fy]);
  g.add(mesh(extrude(roundedShape(shapePts, round), 0.012, 0.003).translate(0, 0, 0.004), mats.housing, 'Housing'));
  const wall = roundedShape(shapePts, round); wall.holes.push(roundedShape(inner, Math.max(0.004, round - 0.012)));
  g.add(mesh(extrude(wall, depth - 0.004, 0.003).translate(0, 0, depth / 2), mats.housing, 'Housing_Wall'));
  if (opts.elements) for (const e of opts.elements) g.add(mesh(e.g, e.m, e.name));
  const lensG = extrude(roundedShape(shapePts, round), 0.012, 0.004); lensG.translate(0, 0, depth + 0.004);
  g.add(mesh(lensG, mats.lens, 'Lens'));
  return g;
}
function hexGrille(w, h, cell, M, frameR = 0.04) {
  const g = new THREE.Group(); g.name = 'Grille';
  g.add(mesh(extrude(roundedShape([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], frameR), 0.03, 0.006).translate(0, 0, -0.01), M.trim, 'Grille_Back'));
  const hexes = []; const dx = cell * 1.78, dy = cell * 1.54;
  for (let row = 0, y = -h / 2 + cell * 1.2; y < h / 2 - cell; y += dy, row++)
    for (let x = -w / 2 + cell * 1.2 + (row % 2) * dx / 2; x < w / 2 - cell; x += dx) {
      const c = new THREE.CylinderGeometry(cell, cell, 0.03, 6); c.rotateX(PI / 2); c.rotateZ(PI / 6 + PI / 2); c.translate(x, y, 0.02); hexes.push(c);
    }
  g.add(mesh(merge(hexes), M.darkMetal, 'Grille_Mesh'));
  // frame lip
  const fr = new THREE.Shape(); const o = roundedShape([[-w / 2 - 0.025, -h / 2 - 0.025], [w / 2 + 0.025, -h / 2 - 0.025], [w / 2 + 0.025, h / 2 + 0.025], [-w / 2 - 0.025, h / 2 + 0.025]], frameR + 0.02);
  o.holes.push(roundedShape([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], frameR));
  g.add(mesh(extrude(o, 0.035, 0.008).translate(0, 0, 0.02), M.gloss, 'Grille_Frame'));
  return g;
}
function slatVent(w, d, n, M, angle = 0.5) {
  const g = new THREE.Group(); g.name = 'Vent';
  g.add(mesh(extrude(roundedShape([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]], 0.03), 0.03, 0.006).translate(0, 0, 0.0), M.trim, 'Vent_Back'));
  const sl = []; for (let i = 0; i < n; i++) { const yy = -d / 2 + (i + 0.5) * d / n; sl.push(boxAt(w - 0.03, 0.008, d / n * 1.05, 0, yy, 0.022, -PI / 2 + angle, 0, 0)); }
  g.add(mesh(merge(sl), M.gloss, 'Vent_Slats'));
  return g;
}
function mirrorPod(s, M, paint) {
  const g = new THREE.Group(); g.name = 'Mirror';
  g.add(mesh(capsuleBetween([0, 0, 0], [s * 0.16, 0.05, -0.04], 0.018), M.trim, 'Mirror_Arm'));
  const pod = new THREE.SphereGeometry(0.1, 24, 16); pod.scale(0.95, 0.62, 0.55); pod.translate(s * 0.2, 0.08, -0.05);
  g.add(mesh(pod, paint, 'Mirror_Pod'));
  const gl = new THREE.CircleGeometry(0.08, 24); gl.scale(1.05, 0.62, 1); gl.rotateY(PI); gl.translate(s * 0.2, 0.08, -0.1);
  g.add(mesh(gl, M.mirror, 'Mirror_Glass'));
  return g;
}
function antenna(M, h = 0.55) {
  const g = new THREE.Group(); g.name = 'Antenna';
  g.add(mesh(cylAt(0.025, 0.03, 0.03, 16, 'y', 0, 0.015, 0), M.trim, 'Antenna_Base'));
  g.add(mesh(cylAt(0.004, 0.007, h, 8, 'y', 0, h / 2, 0), M.darkMetal, 'Antenna_Rod'));
  const sock = new THREE.Object3D(); sock.name = 'Socket_AntennaTopper'; sock.position.set(0, h, 0); g.add(sock);
  g.add(mesh(new THREE.SphereGeometry(0.018, 12, 8).translate(0, h, 0), M.accent, 'Antenna_Tip'));
  return g;
}
function wing(span, chord, thick, M, mat) {
  const af = new THREE.Shape(); // airfoil in (z,y), chord along -z
  const N = 16;
  for (let i = 0; i <= N; i++) { const t = i / N, xx = -chord * t, yy = thick * (0.3 + 4 * t * (1 - t) * 0.7) * (1 - t * 0.6); i ? af.lineTo(xx, yy) : af.moveTo(xx, yy); }
  for (let i = N; i >= 0; i--) { const t = i / N; af.lineTo(-chord * t, -thick * 0.25 * Math.sin(PI * t)); }
  const g = new THREE.ExtrudeGeometry(af, { depth: span, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.008, bevelSegments: 2 });
  g.translate(0, 0, -span / 2); g.rotateY(-PI / 2); // span along x, chord trails backwards (-z)
  return mesh(toCreasedNormals(g, PI / 5), mat, 'Wing');
}

// consolidate all meshes in a group (recursively) by material into one mesh per material
function consolidate(group, keep = n => false) {
  group.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const buckets = new Map(), kept = [];
  group.traverse(o => {
    if (o === group) return;
    if (keep(o)) { kept.push(o); return; }
    let p = o.parent; while (p && p !== group) { if (keep(p)) return; p = p.parent; }
    if (o.isMesh) {
      const g = o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      if (o.matrixWorld.determinant() < 0) { /* flip winding */ const p2 = g.index ? g.toNonIndexed() : g; const a = p2.attributes.position; for (let i = 0; i < a.count; i += 3) { for (const at of Object.values(p2.attributes)) { const s = at.itemSize; for (let c = 0; c < s; c++) { const t = at.array[(i + 1) * s + c]; at.array[(i + 1) * s + c] = at.array[(i + 2) * s + c]; at.array[(i + 2) * s + c] = t; } } } buckets.has(o.material) || buckets.set(o.material, []); buckets.get(o.material).push(p2); return; }
      if (!buckets.has(o.material)) buckets.set(o.material, []);
      buckets.get(o.material).push(g);
    }
  });
  const out = new THREE.Group(); out.name = group.name;
  for (const [m, gs] of buckets) { const mm = mesh(merge(gs), m, group.name + '_' + m.name); out.add(mm); }
  for (const k of kept) { const wm = k.matrixWorld.clone(); out.add(k); k.matrix.multiplyMatrices(inv, wm); k.matrix.decompose(k.position, k.quaternion, k.scale); }
  return out;
}

// ---------- cabin (greenhouse) v2: painted roof + pillars, masked window frames, tinted glass, interior ----------
// piecewise-linear profile with smoothly filleted corners (box-filter average of width 2r)
function polyY(keys, r = 0.06) {
  const lin = z => {
    if (z <= keys[0][0]) return keys[0][1];
    for (let i = 0; i < keys.length - 1; i++) if (z <= keys[i + 1][0]) { const t = (z - keys[i][0]) / (keys[i + 1][0] - keys[i][0]); return lerp(keys[i][1], keys[i + 1][1], t); }
    return keys[keys.length - 1][1];
  };
  const n = 10;
  return z => { let s = 0; for (let i = 0; i <= n; i++) s += lin(z - r + 2 * r * i / n) * (i === 0 || i === n ? 0.5 : 1); return s / n; };
}
function makeRings(zs, section) {
  return zs.map(z => { const h = halfRing(section(z)); const full = h.slice(); for (let j = h.length - 2; j >= 1; j--) full.push([-h[j][0], h[j][1]]); return { z, pts: full, k: h.length - 1 }; });
}
// point on ring at fractional j and z
function ringPtF(rings, jf, z) {
  const N = rings[0].pts.length; const j0 = Math.floor(jf), t = jf - j0;
  const a = ringPt(rings, ((j0 % N) + N) % N, z), b = ringPt(rings, ((j0 + 1) % N + N) % N, z);
  return a.lerp(b, t);
}
// generic grid sweep: f(u,v) -> [x,y,z]; returns indexed geometry with uv
function sweepGrid(nu, nv, f, closedU = false) {
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { const p = f(i / nu, j / nv); pos.push(p[0], p[1], p[2]); uv.push(i / nu, j / nv); }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// window mask texture in (u = z along cabin, v = j/N) space
function cabinMask(G, N, W) {
  const MW = 2048, MH = 2048;
  const c = document.createElement('canvas'); c.width = MW; c.height = MH; const x = c.getContext('2d');
  const U = z => (z - G.zR) / (G.zF - G.zR) * MW, Yj = j => (1 - j / N) * MH;
  x.fillStyle = '#0a0b0d'; x.fillRect(0, 0, MW, MH);
  // subtle seal tone right at the glass edge
  const rects = []; // [z0,z1,j0,j1(j1 may cross center)]
  for (const [z0, z1] of W.side) rects.push([z0, z1, W.belt, W.top, W.sideR ?? 22]);
  if (W.ws) rects.push([W.ws[0], W.ws[1], 21.25, N - 21.25, W.wsR ?? 40]);
  if (W.rear) rects.push([W.rear[0], W.rear[1], 21.25, N - 21.25, W.rearR ?? 34]);
  const rr = (r, mir) => { const [z0, z1, j0, j1, rad] = r; const ja = mir ? N - j1 : j0, jb = mir ? N - j0 : j1; return [U(z0), Yj(jb), U(z1) - U(z0), Yj(ja) - Yj(jb), rad]; };
  const each = fn => { for (const r of rects) { fn(rr(r, false), r); if (r[3] < N / 2) fn(rr(r, true), r); } };
  // rubber seal outline
  x.fillStyle = '#26282c'; each(([X, Yy, w, h, rad]) => { x.beginPath(); x.roundRect(X - 5, Yy - 5, w + 10, h + 10, rad + 5); x.fill(); });
  // cut glass
  x.globalCompositeOperation = 'destination-out';
  each(([X, Yy, w, h, rad]) => { x.beginPath(); x.roundRect(X, Yy, w, h, rad); x.fill(); });
  x.globalCompositeOperation = 'source-over';
  // ceramic frit dots band along windshield / rear glass edges
  for (const key of ['ws', 'rear']) {
    if (!W[key]) continue;
    const [z0, z1] = W[key], j0 = 21.25, j1 = N - 21.25;
    const X0 = U(z0), X1 = U(z1), Y0 = Yj(j1), Y1 = Yj(j0);
    const band = 46, step = 9;
    x.fillStyle = '#0a0b0d';
    // solid outer band
    x.save(); x.beginPath(); x.roundRect(X0, Y0, X1 - X0, Y1 - Y0, W[key + 'R'] ?? 36); x.clip();
    x.beginPath(); x.rect(X0 - 2, Y0 - 2, X1 - X0 + 4, Y1 - Y0 + 4); x.rect(X0 + band * 0.45, Y0 + band * 0.45, X1 - X0 - band * 0.9, Y1 - Y0 - band * 0.9); x.fill('evenodd');
    for (let px = X0; px < X1; px += step) for (let py = Y0; py < Y1; py += step) {
      const d = Math.min(px - X0, X1 - px, py - Y0, Y1 - py); if (d > band) continue;
      const rad = (1 - d / band) * step * 0.55; if (rad < 0.6) continue;
      x.beginPath(); x.arc(px, py, rad, 0, 2 * PI); x.fill();
    }
    x.restore();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.name = 'cabin_mask';
  return t;
}

function buildCabin(car, M, bodyG, bodyMesh) {
  const G = car.greenhouse;
  let zs = stationList(G.zR, G.zF, G.eR ?? 0.03, G.eF ?? 0.03, null, 0.02);
  const cuts = [G.roof[0], G.roof[1]];
  for (const [a, b] of G.win.side) cuts.push(a, b);
  for (const [a, b] of G.win.paintSide || []) cuts.push(a, b);
  for (const z of cuts) if (z > G.zR && z < G.zF) zs.push(z);
  zs.sort((a, b) => a - b); zs = zs.filter((z, i) => i === 0 || z - zs[i - 1] > 0.004);
  // drop the base under the body surface at the cabin's edge, so nothing pokes out of the shoulders
  const topC = z => { const h = hitOn(bodyMesh, [0, 5, z], [0, -1, 0]); return h ? h.p.y : -9; };
  const section = z => { const s0 = Object.assign({}, G.section(z)); const h = hitOn(bodyMesh, [s0.hw - s0.rb, 5, z], [0, -1, 0]); if (h) s0.yb = Math.min(s0.yb, h.p.y - 0.03); s0.yt = Math.max(s0.yt, s0.yb + 0.02); return s0; };
  const rings = makeRings(zs, section);
  // where the glass emerges from the body (front / rear), to place frame bands and the cowl
  const W = car._win = Object.assign({}, G.win);
  const emerge = (from, to) => { const st = from < to ? 0.004 : -0.004; for (let z = from; (st > 0 ? z < to : z > to); z += st) if (ringPt(rings, k0, z).y > topC(z) + 0.004) return z; return from; };
  const k0 = rings[0].k;
  const zIF = emerge(G.zF, G.zR), zIR = G.capRear ? G.zR : emerge(G.zR, G.zF);
  car._cowlZ = zIF;
  if (W.ws) W.ws = [W.ws[0], Math.min(W.ws[1], zIF - 0.045)];
  if (W.rear) W.rear = [Math.max(W.rear[0], zIR + 0.045), W.rear[1]];
  const k = rings[0].k, N = 2 * k, J0 = 8;
  const inRoof = z => z >= G.roof[0] - 1e-4 && z <= G.roof[1] + 1e-4;
  const isPaint = (zm, jj) => {
    if (jj >= 15) return inRoof(zm) || jj < 21;
    for (const [a, b] of W.paintSide || []) if (zm >= a && zm <= b) return true;
    return false;
  };
  const pos = [], jv = [], cls = [];
  const push = (p, z, j) => { pos.push(p[0], p[1], z); jv.push(j); };
  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i], B = rings[i + 1], zm = (A.z + B.z) / 2;
    for (let j = J0; j < N - J0; j++) {
      const jm = j + 0.5, jj = jm <= k ? jm : N - jm, paint = isPaint(zm, jj);
      const a = A.pts[j], b = A.pts[j + 1], c2 = B.pts[j], d = B.pts[j + 1];
      push(a, A.z, j); push(b, A.z, j + 1); push(c2, B.z, j);
      push(b, A.z, j + 1); push(d, B.z, j + 1); push(c2, B.z, j);
      cls.push(paint, paint);
    }
  }
  // rear cap (for upright cab backs)
  const capTris = [];
  if (G.capRear) {
    const R = rings[0]; let cx = 0, cy = 0, n = 0; for (let j = J0; j <= N - J0; j++) { cx += R.pts[j][0]; cy += R.pts[j][1]; n++; } cx /= n; cy /= n;
    for (let j = J0; j < N - J0; j++) { const a = R.pts[j], b = R.pts[j + 1]; pos.push(cx, cy, R.z, b[0], b[1], R.z, a[0], a[1], R.z); jv.push(k, j + 1, j); cls.push(true); }
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('jv', new THREE.Float32BufferAttribute(jv, 1));
  g = toCreasedNormals(g, PI / 4.5);
  const P = g.attributes.position, Nn = g.attributes.normal, JV = g.attributes.jv;
  const mk = car._marks;
  const split = (want, uvFn, off = 0) => {
    const p = [], n = [], u = [];
    for (let t = 0; t < cls.length; t++) {
      if (cls[t] !== want) continue;
      for (let v = 0; v < 3; v++) {
        const i = t * 3 + v; const nx = Nn.getX(i), ny = Nn.getY(i), nz = Nn.getZ(i);
        p.push(P.getX(i) + nx * off, P.getY(i) + ny * off, P.getZ(i) + nz * off); n.push(nx, ny, nz);
        const uv = uvFn(P.getX(i), P.getY(i), P.getZ(i), JV.getX(i)); u.push(uv[0], uv[1]);
      }
    }
    const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); q.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); q.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    return q;
  };
  const liveryUV = (xx, yy, zz) => { const f = clamp(Math.abs(xx) / (G.roofRefX ?? mk.topX), 0, 1.3); const v = xx >= 0 ? 0.5 - f * (0.5 - mk.top0) : 0.5 + f * (0.5 - mk.top0); return [(zz - car.zR) / car.L, v]; };
  const maskUV = (xx, yy, zz, j) => [(zz - G.zR) / (G.zF - G.zR), j / N];
  const group = new THREE.Group(); group.name = 'Cabin';
  group.add(mesh(split(true, liveryUV), M.paint, 'Roof'));
  M.frame = M.frame || (() => { const m = new THREE.MeshPhysicalMaterial({ map: cabinMask(G, N, W), color: '#ffffff', metalness: 0.2, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05, alphaTest: 0.5, side: THREE.DoubleSide }); m.name = 'Window_Frame'; return m; })();
  group.add(mesh(split(false, maskUV), M.frame, 'Window_Frame'));
  const glass = mesh(split(false, maskUV, -0.007), M.glassTint, 'Glass'); glass.castShadow = false; group.add(glass);
  // cowl panel (black plastic) where the windshield meets the hood
  if (G.win.ws) {
    const zc = zIF, hwC = Math.min(ringPtF(rings, 17.5, zc - 0.05).x, 0.9);
    const cowl = sweepGrid(30, 4, (u, v) => { const xx = lerp(-hwC, hwC, u), e = sstep(0.8, 1, Math.abs(2 * u - 1)), zz = lerp(zc - 0.02 + 0.04 * e, zc + 0.08 - 0.04 * e, v); const h = hitOn(bodyMesh, [xx, 5, zz], [0, -1, 0]); return [xx, (h ? h.p.y : 0) + 0.005 + 0.004 * Math.sin(PI * v), zz]; });
    group.add(mesh(cowl, M.plastic, 'Cowl'));
    const slots = []; for (let i = -6; i <= 6; i++) { const xx = i * hwC / 8.5, zz = zc + 0.035; const h = hitOn(bodyMesh, [xx, 5, zz], [0, -1, 0]); if (h) slots.push(boxAt(hwC / 12, 0.006, 0.03, xx, h.p.y + 0.009, zz)); }
    group.add(mesh(merge(slots), M.trim, 'Cowl_Slots'));
  }
  bodyG.add(group);
  return { rings, k, N, group };
}

// interior: floor, door cards, seats, dash + gauges, steering wheel, cage
function buildInterior(car, M, ctx) {
  const G = car.greenhouse, I = G.interior; if (!I) return;
  const { rings, k } = ctx.gh;
  const g = new THREE.Group(); g.name = 'Interior';
  const topAt = z => ringPt(rings, k, z).y;            // inner roof / glass center height
  const sideAt = (z, j = 10) => ringPtF(rings, j, z);   // side wall point (right side)
  const floorAt = z => { const h = hitOn(ctx.bodyMesh, [0, 5, z], [0, -1, 0]); return (h ? h.p.y : G.section(z).yb + 0.05) + 0.008; };
  const z0 = I.floor[0], z1 = I.floor[1];
  const F = (u, v) => { const z = lerp(z0, z1, u); const hw = sideAt(z, 10).x - 0.025; return [lerp(-hw, hw, v), floorAt(z), z]; };
  g.add(mesh(sweepGrid(24, 2, (u, v) => { const p = F(u, v); return p; }), M.carpet, 'Cabin_Floor'));
  // door cards up to the belt line
  mirror2(s => g.add(mesh(sweepGrid(24, 1, (u, v) => { const z = lerp(z0, z1, u); const top = sideAt(z, (G.win.belt ?? 9.8) + 0.25); const fy = floorAt(z); const x = sideAt(z, 10).x - 0.02; return [s * x, lerp(fy - 0.01, Math.max(fy + 0.02, top.y), v), z]; }), M.interior, 'Door_Card')));
  const fy = floorAt(I.seatZ), Hc = topAt(I.seatZ) - fy, sc = Hc * (I.seatScale ?? 0.82);
  // racing bucket seats
  const prof = [[0.42, 0.0], [0.46, 0.15], [0.12, 0.17], [-0.02, 0.24], [-0.14, 0.98], [-0.3, 1.0], [-0.27, 0.55], [-0.22, 0.08], [-0.1, 0.0]];
  const seatShape = roundedShape(prof.map(p => [p[0] * sc, p[1] * sc]), 0.04 * sc);
  const slot = new THREE.Path(); slot.absellipse(-0.2 * sc, 0.8 * sc, 0.022 * sc, 0.06 * sc, 0, 2 * PI, false); seatShape.holes.push(slot);
  const sw = Math.min(0.46, (sideAt(I.seatZ, 12).x - 0.06) * 0.9) * (I.seatW ?? 1);
  const toSeat = (geo, x) => { geo.applyMatrix4(new THREE.Matrix4().makeBasis(new V3(0, 0, 1), new V3(0, 1, 0), new V3(-1, 0, 0))); geo.translate(x, fy, I.seatZ); return geo; };
  const seatX = I.seatX ?? sw * 0.62;
  const shells = [], pads = [], stripes = [];
  for (const s of I.single ? [0] : [1, -1]) {
    const x = s * seatX;
    shells.push(toSeat(new THREE.ExtrudeGeometry(seatShape, { depth: sw, bevelEnabled: true, bevelThickness: 0.03 * sc, bevelSize: 0.025 * sc, bevelSegments: 3, curveSegments: 6 }).translate(0, 0, -sw / 2), x));
    // cushions (inset)
    const cush = roundedShape([[0.4, 0.06], [0.42, 0.16], [0.1, 0.18], [-0.04, 0.26], [-0.15, 0.86], [-0.2, 0.86], [-0.17, 0.2], [-0.08, 0.06]].map(p => [p[0] * sc, p[1] * sc]), 0.05 * sc);
    pads.push(toSeat(new THREE.ExtrudeGeometry(cush, { depth: sw * 0.55, bevelEnabled: true, bevelThickness: 0.035 * sc, bevelSize: 0.02 * sc, bevelSegments: 3, curveSegments: 6 }).translate(0, 0.02 * sc, -sw * 0.275).translate(0.035 * sc, 0, 0), x));
    stripes.push(toSeat(new THREE.ExtrudeGeometry(roundedShape([[-0.13, 0.3], [-0.06, 0.3], [-0.16, 0.84], [-0.22, 0.84]].map(p => [p[0] * sc, p[1] * sc]), 0.01), { depth: sw * 0.12, bevelEnabled: false }).translate(0.055 * sc, 0, -sw * 0.06), x));
  }
  g.add(mesh(merge(shells), M.seatShell, 'Seat_Shell'));
  g.add(mesh(merge(pads), M.alcantara, 'Seat_Pad'));
  g.add(mesh(merge(stripes), M.accent, 'Seat_Stripe'));
  // dashboard (profile in z-y, extruded across x)
  const dz0 = I.dashZ, dfy = floorAt(dz0);
  // stop the dash well behind the windshield so it never shows through (or pokes out at) the glass foot
  let dz1 = I.dashZ + (I.dashDepth ?? 0.42); while (dz1 > dz0 + 0.12 && Math.min(topAt(dz1), ringPtF(rings, 15.5, dz1).y) < dfy + 0.16) dz1 -= 0.01;
  const dTop = z => Math.min(dfy + Hc * (I.dashH ?? 0.5), topAt(z) - 0.1, ringPtF(rings, 15.5, z).y - 0.07);
  const dp = [[dz0, dfy - 0.01], [dz1, dfy - 0.01]];
  for (let i = 0; i <= 8; i++) { const z = lerp(dz1, dz0, i / 8); dp.push([z, Math.max(dfy + 0.03, dTop(z))]); }
  dp.push([dz0 - 0.03, dTop(dz0) - 0.02]); dp.push([dz0 + 0.02, dfy + Hc * 0.25]);
  const dsh = new THREE.Shape(); dp.forEach((p, i) => i ? dsh.lineTo(p[0], p[1]) : dsh.moveTo(p[0], p[1]));
  let dW = 9; for (let z = dz0; z <= dz1; z += 0.04) dW = Math.min(dW, sideAt(z, 12).x - 0.04);
  const dash = new THREE.ExtrudeGeometry(dsh, { depth: 2 * dW, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 2 });
  dash.translate(0, 0, -dW); dash.applyMatrix4(new THREE.Matrix4().makeBasis(new V3(0, 0, 1), new V3(0, 1, 0), new V3(-1, 0, 0)));
  g.add(mesh(dash, M.interior, 'Dashboard'));
  // gauge binnacle + screens (glowing)
  const wx = I.single ? 0 : seatX * (I.lhd === false ? -1 : 1);
  const by = dTop(dz0 + 0.04);
  g.add(mesh(boxAt(0.24 * Math.min(1, sc / 0.3), 0.07, 0.1, wx, by + 0.02, dz0 + 0.06), M.interior, 'Binnacle'));
  g.add(mesh(boxAt(0.2 * Math.min(1, sc / 0.3), 0.045, 0.004, wx, by + 0.012, dz0 + 0.008, -0.25, 0, 0), M.screen, 'Gauge_Screen'));
  if (!I.single) g.add(mesh(boxAt(0.16, 0.08, 0.004, 0, by - 0.02, dz0 - 0.005, -0.35, 0, 0), M.screen, 'Center_Screen'));
  // steering wheel on a column
  const wr = clamp(0.33 * sc, 0.08, 0.17), wz = dz0 - 0.08 - wr * 0.3, wy = fy + Hc * 0.5;
  const wheelG = []; const tor = new THREE.TorusGeometry(wr, wr * 0.13, 10, 40); tor.rotateY(PI / 2); tor.rotateX(0); // ring in y-z? make in x-y plane facing z
  const ring = new THREE.TorusGeometry(wr, wr * 0.13, 10, 40); // in xy plane, faces z
  ring.scale(1, 0.86, 1);
  wheelG.push(ring, boxAt(wr * 1.6, wr * 0.22, wr * 0.12, 0, -wr * 0.1, 0.01), boxAt(wr * 0.22, wr * 0.7, wr * 0.12, 0, -wr * 0.5, 0.01), cylAt(wr * 0.28, wr * 0.28, wr * 0.2, 20, 'z', 0, -wr * 0.08, 0.02));
  const sWheel = merge(wheelG); sWheel.rotateX(0.38); sWheel.translate(wx, wy, wz);
  g.add(mesh(sWheel, M.alcantara, 'Steering_Wheel'));
  g.add(mesh(capsuleBetween([wx, wy - 0.02, wz + 0.02], [wx, wy - 0.06, dz0 + 0.08], 0.022), M.darkMetal, 'Steering_Column'));
  g.add(mesh(boxAt(wr * 0.4, wr * 0.12, 0.01, wx, wy + wr * 0.86, wz - 0.03, 0.38, 0, 0), M.accent, 'Wheel_Marker'));
  // roll cage
  if (I.cage !== false) {
    const cz = I.seatZ - 0.32 * sc - 0.08, tubes = [];
    const hoop = [], inset = 0.045;
    for (let j = 10; j <= 2 * k - 10; j += 2) { const p = ringPt(rings, j, cz); const c0 = new V3(0, fy + Hc * 0.35, cz); p.add(c0.clone().sub(p).setZ(0).normalize().multiplyScalar(inset)); hoop.push(p); }
    hoop.unshift(new V3(hoop[0].x, floorAt(cz), cz)); hoop.push(new V3(hoop[hoop.length - 1].x, floorAt(cz), cz));
    tubes.push(tubeGeo(hoop, 0.016, 8));
    const hb = hoop[1], ht = hoop[Math.floor(hoop.length / 2)];
    tubes.push(tubeGeo([new V3(-hb.x, hb.y, cz), new V3(hoop[hoop.length - 3].x * 0.5, ht.y - 0.04, cz)], 0.013, 8));
    mirror2(s => { const top = ringPt(rings, s > 0 ? 17 : 2 * k - 17, cz); top.x -= s * inset; top.y -= inset; const back = new V3(top.x * 0.85, floorAt(cz - 0.5) + 0.02, Math.max(G.zR + 0.12, cz - 0.55)); tubes.push(tubeGeo([top, back], 0.014, 8)); });
    // A-pillar bars
    if (I.aBars !== false) mirror2(s => { const pts = []; for (let z = cz; z <= dz0 + 0.05; z += 0.05) { const p = ringPt(rings, s > 0 ? 17 : 2 * k - 17, z); p.x -= s * inset; p.y -= inset * 1.2; pts.push(p); } const end = pts[pts.length - 1].clone(); end.y = dfy + 0.02; end.z = dz0 + 0.04; pts.push(end); tubes.push(tubeGeo(pts, 0.014, 8)); });
    g.add(mesh(merge(tubes), M.cage, 'Roll_Cage'));
  }
  // harness belts on seats
  const belts = [];
  for (const s of I.single ? [0] : [1, -1]) { const x = s * seatX; for (const dx of [-0.07, 0.07]) belts.push(boxAt(0.035 * Math.min(1, sc / 0.3), 0.004, 0.62 * sc, x + dx * Math.min(1, sc / 0.3), fy + 0.6 * sc, I.seatZ - 0.04 * sc, -1.2, 0, 0)); }
  g.add(mesh(merge(belts), M.harness, 'Harness'));
  // extinguisher
  if (I.extinguisher) g.add(mesh(merge([cylAt(0.035, 0.035, 0.22, 16, 'x', 0, floorAt(I.extinguisher) + 0.04, I.extinguisher), cylAt(0.012, 0.012, 0.05, 8, 'x', 0.13, floorAt(I.extinguisher) + 0.04, I.extinguisher)]), M.extinguisher, 'Extinguisher'));
  ctx.bodyG.add(g);
}

// flat ribbon trim stuck to the cabin surface between fractional j's (both sides)
function cabinStrip(gh, jA, jB, zA, zB, off, matName, M, n = 40) {
  const gs = [];
  for (const s of [1, -1]) gs.push(sweepGrid(n, 1, (u, v) => { const z = lerp(zA, zB, u); const jf = lerp(jA, jB, v); const p = ringPtF(gh.rings, s > 0 ? jf : gh.N - jf, z); const q = ringPtF(gh.rings, s > 0 ? jf + 0.05 : gh.N - jf - 0.05, z + 0.01); const nrm = new V3(s, 0.25, 0).normalize(); return [p.x + nrm.x * off, p.y + nrm.y * off, z]; }));
  return mesh(merge(gs), M[matName], 'Trim');
}
// wiper lying on the windshield: blade follows the glass across j at fixed z
function wiperOn(gh, M, z, jFrom, jTo, side = 1) {
  const pts = []; for (let i = 0; i <= 10; i++) { const jf = lerp(jFrom, jTo, i / 10); const zz = z + (i / 10) * 0.06 * side; const p = ringPtF(gh.rings, jf, zz); p.y += 0.016; pts.push(p); }
  const g = new THREE.Group(); g.name = 'Wiper';
  g.add(mesh(tubeGeo(pts, 0.008, 6), M.trim, 'Wiper_Blade'));
  const arm = pts.map((p, i) => p.clone().add(new V3(0, 0.012, -0.012)));
  g.add(mesh(tubeGeo(arm.filter((_, i) => i % 2 === 0), 0.007, 6), M.gloss, 'Wiper_Arm'));
  g.add(mesh(cylAt(0.022, 0.022, 0.02, 12, 'y', pts[0].x, pts[0].y - 0.006, pts[0].z - 0.02), M.gloss, 'Wiper_Pivot'));
  return g;
}

// new aero mirror: arm blade + tapered housing + framed glass + indicator
function aeroMirror(s, M, housingMat, size = 1) {
  const g = new THREE.Group(); g.name = 'Mirror';
  const w = 0.2 * size, h = 0.11 * size, d = 0.1 * size;
  g.add(mesh(extrude(roundedShape([[0, -0.012], [0.02, -0.014], [0.16 * size, 0.036 * size], [0.16 * size, 0.058 * size], [0.135 * size, 0.058 * size], [0, 0.012]], 0.008), 0.016 * size, 0.005).scale(s, 1, 1).translate(0, 0, -0.01), M.gloss, 'Mirror_Arm'));
  const hs = extrude(roundedShape([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], [0.03 * size, 0.045 * size, 0.045 * size, 0.03 * size]), d, 0.02 * size, 4, 12);
  const p = hs.attributes.position; for (let i = 0; i < p.count; i++) { const t = clamp((p.getZ(i) + d / 2) / d, 0, 1.3); const f = 1 - 0.28 * t * t; p.setXY(i, p.getX(i) * f + (1 - f) * w * 0.15, p.getY(i) * (1 - 0.18 * t * t)); }
  hs.computeVertexNormals(); hs.scale(s, 1, 1); hs.translate(s * 0.25 * size, 0.06 * size, -0.03);
  g.add(mesh(hs, housingMat, 'Mirror_Housing'));
  const bez = roundedShape([[-w / 2 + 0.008, -h / 2 + 0.008], [w / 2 - 0.008, -h / 2 + 0.008], [w / 2 - 0.008, h / 2 - 0.008], [-w / 2 + 0.008, h / 2 - 0.008]], 0.03 * size);
  bez.holes.push(roundedShape([[-w / 2 + 0.018, -h / 2 + 0.018], [w / 2 - 0.018, -h / 2 + 0.018], [w / 2 - 0.018, h / 2 - 0.018], [-w / 2 + 0.018, h / 2 - 0.018]], 0.022 * size));
  g.add(mesh(extrude(bez, 0.01, 0.002).translate(s * 0.25 * size, 0.06 * size, -0.03 - d / 2 - 0.016), M.gloss, 'Mirror_Bezel'));
  const gl = new THREE.ShapeGeometry(roundedShape([[-w / 2 + 0.018, -h / 2 + 0.018], [w / 2 - 0.018, -h / 2 + 0.018], [w / 2 - 0.018, h / 2 - 0.018], [-w / 2 + 0.018, h / 2 - 0.018]], 0.022 * size), 8); gl.rotateY(PI); gl.translate(s * 0.25 * size, 0.06 * size, -0.03 - d / 2 - 0.012);
  g.add(mesh(gl, M.mirror, 'Mirror_Glass'));
  g.add(mesh(extrude(roundedShape([[-w * 0.38, -0.006], [w * 0.38, -0.006], [w * 0.38, 0.006], [-w * 0.38, 0.006]], 0.005), 0.02, 0.002).rotateX(-PI / 2 + 0.3).translate(s * 0.27 * size, 0.06 * size + h / 2 - 0.006, -0.06), M.amber, 'Mirror_Indicator'));
  return g;
}

// wheel-arch liner: ribbed black plastic shell under the arch + inner wall
function archLiner(a, xIn, xOut, yb, M, s) {
  const R = a.R - 0.006;
  const thMin = Math.asin(clamp((yb + 0.012 - a.y) / R, -1, 1));
  const g = sweepGrid(48, 3, (u, v) => { const th = lerp(thMin, PI - thMin, u); return [s * lerp(xIn, xOut, v), a.y + R * Math.sin(th), a.z + R * Math.cos(th)]; });
  const wall = sweepGrid(48, 1, (u, v) => { const th = lerp(thMin, PI - thMin, u); const rr = lerp(R, 0.02, v); return [s * (xIn + 0.004), a.y + Math.max(yb - a.y + 0.012, rr * Math.sin(th)), a.z + rr * Math.cos(th)]; });
  return [mesh(g, M.liner, 'Arch_Liner'), mesh(wall, M.liner, 'Arch_Wall')];
}

// ---------- generic car assembly ----------
function buildBody(car, M) {
  const arches = car.wheels.map(w => ({ z: w.z, y: w.r, R: w.archR }));
  const archesUnique = arches.filter((a, i) => arches.findIndex(b => b.z === a.z) === i);
  const zs = stationList(car.zR, car.zF, car.eR, car.eF, archesUnique);
  const section = z => car.section(z, archYAt(z, archesUnique, -9));
  const body = loft({ zs, section, uv: { zR: car.zR, zF: car.zF }, vRefZ: car.vRefZ });
  return body;
}

export function buildCar(def, team = 'blue') {
  const car = Object.assign({}, def);
  car.L = car.zF - car.zR;
  // compute marks first (needs body v ref)
  const zs0 = [car.zR, car.zF];
  const ref = halfRing(car.section(car.vRefZ ?? 0, -9));
  const cum = [0]; for (let j = 1; j < ref.length; j++) cum.push(cum[j - 1] + Math.hypot(ref[j][0] - ref[j - 1][0], ref[j][1] - ref[j - 1][1]));
  const vR = cum.map(c => 0.5 * c / cum[cum.length - 1]);
  car._marks = { sideBot: vR[RING_MARKS.sideBot], sideTop: vR[RING_MARKS.sideTop], top0: vR[RING_MARKS.top0], vR, topX: ref[RING_MARKS.top0][0] };
  const M = makeMaterials(team, car);
  const root = new THREE.Group(); root.name = car.name;
  const bodyG = new THREE.Group(); bodyG.name = 'Body'; root.add(bodyG);
  const body = buildBody(car, M);
  const bodyMesh = mesh(body.geometry, M.paint, 'Body_Shell'); bodyG.add(bodyMesh);
  // underbody tray
  bodyG.add(mesh(boxAt(car.trayW ?? 1.4, 0.04, car.L * 0.78, 0, car.trayY ?? 0.24, (car.zF + car.zR) / 2), M.plastic, 'Underbody'));
  // cabin / greenhouse
  bodyG.updateMatrixWorld(true);
  let gh = null;
  if (car.greenhouse) gh = buildCabin(car, M, bodyG, bodyMesh);
  // wheel-arch liners
  { const arches = car.wheels.map(w => ({ z: w.z, y: w.r, R: w.archR })).filter((a, i, A) => A.findIndex(b => b.z === a.z) === i);
    for (const a of arches) { const sec = car.section(a.z); for (const s of [1, -1]) for (const m of archLiner(a, sec.hwIn ?? 0.6, sec.hw - 0.02, sec.yb, M, s)) {
      // keep the liner under the bodywork: clip any vertex that would poke through the fender top
      const P = m.geometry.attributes.position;
      for (let i = 0; i < P.count; i++) { _ray.set(new V3(P.getX(i), 6, P.getZ(i)), new V3(0, -1, 0)); const h = _ray.intersectObject(bodyMesh, true)[0]; if (h && P.getY(i) > h.point.y - 0.015) P.setY(i, h.point.y - 0.015); }
      P.needsUpdate = true; m.geometry.computeVertexNormals(); bodyG.add(m); } } }
  bodyG.updateMatrixWorld(true);
  const ctx = { car, M, body, gh, bodyMesh, bodyG, root, conform: o => conform(o, bodyMesh), stick: (o, org, dir, inset, up) => { const h = hitOn(bodyMesh, org, dir); if (!h) return null; orient(o, h.p, h.n, up || new V3(0, 1, 0), inset); conform(o, bodyMesh); bodyG.add(o); return h; }, hit: (o, d) => hitOn(bodyMesh, o, d), hitAny: (o, d) => hitOn(bodyG, o, d), orient, mesh, merge, extrude, roundedShape, tubeGeo, capsuleBetween, boxAt, cylAt, ringPt, lightUnit, hexGrille, slatVent, mirrorPod, aeroMirror, wiperOn, cabinStrip, ringPtF, polyY, sweepGrid, antenna, boostNozzle, wing, THREE, V3, PI, lerp, clamp, textDecal,
    badge: (str, w, h, mat, org, dir, opts = {}) => ctx.stick(textDecal(str, w, h, mat, opts), org, dir, -(opts.lift ?? 0.003), opts.up),
    emblem: (pts, size, outer, inner, org, dir, opts = {}) => { const g = new THREE.Group(); g.name = 'Emblem';
      const sh = roundedShape(pts.map(q => [q[0] * size, q[1] * size]), 0.004);
      g.add(mesh(extrude(sh, 0.01, 0.003).translate(0, 0, 0.005), outer, 'Emblem_Chrome'));
      if (inner) g.add(mesh(extrude(roundedShape(pts.map(q => [q[0] * size * 0.62, q[1] * size * 0.62 + (opts.dy ?? 0) * size]), 0.003), 0.006, 0.002).translate(0, 0, 0.011), inner, 'Emblem_Inlay'));
      if (opts.base) g.add(mesh(extrude(roundedShape(opts.base.map(q => [q[0] * size, q[1] * size]), 0.02 * size), 0.006, 0.002), M.gloss, 'Emblem_Base'));
      return ctx.stick(g, org, dir, -0.002, opts.up); },
    handle: (org, dir, len = 0.16, mat = M.gloss) => { const g = new THREE.Group(); g.name = 'Door_Handle';
      g.add(mesh(extrude(roundedShape([[-len / 2 - 0.02, -0.024], [len / 2 + 0.02, -0.024], [len / 2 + 0.02, 0.024], [-len / 2 - 0.02, 0.024]], 0.022), 0.004, 0.001), M.trim, 'Handle_Recess'));
      g.add(mesh(extrude(roundedShape([[-len / 2, -0.011], [len / 2, -0.011], [len / 2, 0.011], [-len / 2, 0.011]], 0.01), 0.012, 0.004).translate(0, 0.004, 0.006), mat, 'Handle_Bar'));
      return ctx.stick(g, org, dir, -0.001); } };
  // wheels
  const wheelsG = new THREE.Group(); wheelsG.name = 'Wheels'; root.add(wheelsG);
  for (const w of car.wheels) for (const s of [1, -1]) {
    const wh = makeWheel({ r: w.r, w: w.w, rimR: w.rimR, style: car.rimStyle, spokes: SPOKES[car.rimStyle], tread: TREADS[car.tread], lugs: car.lugs, lugH: car.lugH, brand: car.tireBrand ?? 'PITCHGRIP', model: car.tireModel ?? 'CS-01  RACE', nuts: car.nuts, dish: car.dish, hub: car.hub, lipMat: car.lipMat }, M);
    if (car.rimStyle === 'dish8') wh.getObjectByName('Spin').add(mesh(dishWall(w.rimR, w.w / 2 * (car.dish ?? 0.55), w.w / 2), M.chrome, 'Rim_Dish'));
    const name = (w.z > 0 ? 'F' : 'R') + (s > 0 ? 'R' : 'L');
    wh.name = 'Wheel_' + name; wh.getObjectByName('Spin').name = 'Wheel_' + name + '_Spin';
    wh.position.set(s * w.x, w.r, w.z);
    if (s < 0) wh.rotation.y = PI;
    wheelsG.add(wh);
  }
  // car-specific details
  car.details(ctx);
  if (gh) buildInterior(car, M, ctx);
  if (gh && car._win.ws) { const W = car._win, zW = W.ws[1] - 0.03, N = gh.N;
    const sets = W.wipers === 'single' ? [[N / 2 - 6.5, N / 2 + 6.5]] : [[22.4, N / 2 - 0.4], [N / 2 + 0.2, N - 22.6]];
    for (const [a, b] of sets) bodyG.add(wiperOn(gh, M, zW, a, b, -1));
    if (W.rearWiper) bodyG.add(wiperOn(gh, M, W.rear[0] + 0.05, N / 2 - 3.5, N / 2 + 1.5, 1)); }
  // sockets
  for (const [n, p] of Object.entries(car.sockets || {})) { const o = new THREE.Object3D(); o.name = 'Socket_' + n; o.position.set(...p); root.add(o); }
  // consolidate body into material meshes, keep boost nozzles (flame toggles) & antenna sockets
  const keepNames = ['Boost_Nozzle', 'Antenna', 'Lights_Brake'];
  const merged = consolidate(bodyG, o => keepNames.includes(o.name));
  root.remove(bodyG); root.add(merged); merged.name = 'Body';
  // hitbox (excl. antenna + flames)
  const box = new THREE.Box3();
  root.updateMatrixWorld(true);
  root.traverse(o => { if (o.isMesh && o.visible) { let p = o, skip = false; while (p) { if (p.name === 'Antenna' || p.name === 'Boost_Flame') skip = true; p = p.parent; } if (!skip) box.expandByObject(o); } });
  const hb = car.hitbox;
  root.userData = { car: car.name, role: car.role, team, units: 'meters', forward: '+Z', up: '+Y', hitbox: { length: hb[0], width: hb[1], height: hb[2], centerY: hb[3] ?? hb[2] / 2, centerZ: hb[4] ?? 0 }, bounds: { min: box.min.toArray().map(v => +v.toFixed(3)), max: box.max.toArray().map(v => +v.toFixed(3)) } };
  let tris = 0; root.traverse(o => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
  root.userData.triangles = Math.round(tris);
  return root;
}

// =====================================================================
// CAR DEFINITIONS
// =====================================================================
const mirror2 = (f) => { f(1); f(-1); };

// ---------------- 1. KESTREL: compact all-rounder ----------------
const KESTREL = {
  id: 'kestrel', name: 'Kestrel', role: 'Compact all-rounder',
  blurb: 'Short wheelbase, tall blunt nose and a high roof. Balanced weight for dribbling and quick recoveries.',
  zR: -1.95, zF: 1.95, eR: 0.26, eF: 0.34, vRefZ: 0,
  hitbox: [4.05, 2.12, 1.52, 0.76, 0],
  rimStyle: 'split5', tread: 'street', lugs: 46, lugH: 0.02, nuts: 5, dish: 0.5, rimColor: '#2b2e34', rimRough: 0.25,
  wheels: [{ z: 1.24, x: 0.86, r: 0.405, w: 0.32, rimR: 0.27, archR: 0.47 }, { z: -1.24, x: 0.86, r: 0.405, w: 0.32, rimR: 0.27, archR: 0.47 }],
  trayY: 0.22,
  section(z) {
    const { kF, kR } = endK(z, this.zR, this.zF, this.eR, this.eF);
    const yt = spline([[-1.95, 1.04], [-1.3, 1.11], [0.3, 1.11], [1.1, 1.08], [1.6, 1.0], [1.95, 0.93]])(z) - kF * 0.14 - kR * 0.07;
    const yb = 0.215 + kF * 0.08 + kR * 0.09;
    let hw = 1.0 + 0.025 * gauss(z, -1.24, 0.6) + 0.015 * gauss(z, 1.24, 0.5) - 0.04 * sstep(1.2, 1.95, z) - kF * 0.24 - kR * 0.19;
    const crown = 0.045 - kF * 0.03;
    return { hw, yb, yt, crown, tumble: 0.05, tumbleRef: 0.85, rs: 0.13 - kF * 0.03, rb: 0.05, hwIn: 0.6, archY: archYAt(z, [{ z: 1.24, y: 0.405, R: 0.47 }, { z: -1.24, y: 0.405, R: 0.47 }], yb), bulge: 0.018 };
  },
  greenhouse: {
    zR: -1.74, zF: 0.66, eR: 0.05, eF: 0.04,
    roof: [-1.42, 0.08], vRefZ: -0.6,
    section(z) {
      const bF = z => spline([[-1.95, 1.04], [-1.3, 1.11], [0.3, 1.11], [1.1, 1.08]])(z) - 0.06, base = bF(z);
      const top = polyY([[-1.74, bF(-1.74) - 0.03], [-1.58, 1.35], [-1.42, 1.485], [-0.4, 1.505], [0.08, 1.49], [0.66, bF(0.66) - 0.03]], 0.06)(z);
      const hw = 0.9 - 0.05 * sstep(0.0, 0.62, z) - 0.04 * sstep(-1.2, -1.72, z);
      return { hw, yb: base, yt: Math.max(base + 0.02, top), crown: 0.03, tumble: 0.1, tumbleRef: 0.4, rs: 0.06, rb: 0.01, hwIn: hw * 0.6 };
    },
    win: { belt: 10.2, top: 14.55, side: [[-0.56, 0.7], [-1.24, -0.68]], paintSide: [[-1.8, -1.3]], ws: [0.13, 0.585], rear: [-1.685, -1.47], rearWiper: true },
    interior: { floor: [-1.55, 0.3], seatZ: -0.4, dashZ: 0.1, dashDepth: 0.42, extinguisher: -1.05 },
  },
  seams(S) { S.door(0.68, -0.6); S.door(-0.6, -1.3); S.hood(0.76, 0.07); S.trunk(-1.8, 0.07); S.vline(1.64, 0.02, 0.5); S.vline(-1.68, 0.02, 0.5); S.flap(-1.5, 0.78, 0.15, 0.1); },
  livery({ band, poly, line, text, sideV, topV, T, x, U, Y }) {
    // two-tone: deep lower, crisp sweep line
    poly([[-1.95, sideV(0)], [1.95, sideV(0)], [1.95, sideV(0.28)], [0.6, sideV(0.32)], [-0.4, sideV(0.42)], [-1.95, sideV(0.5)]], T.deep);
    line([[1.95, sideV(0.3)], [0.6, sideV(0.34)], [-0.4, sideV(0.44)], [-1.95, sideV(0.52)]], T.accent, 10);
    // offset double racing stripe over the top
    band(topV(0.55), topV(0.78), -1.95, 1.95, T.deep);
    band(topV(0.82), topV(0.9), -1.95, 1.95, T.accent);
    text('07', -0.05, 0.62, 230, '#ffffff', '900', T.deep);
    text('KESTREL', -1.45, 0.62, 70, T.accent, '800');
  },
  details(c) {
    const { M, hit, orient, mesh, merge, roundedShape, extrude, V3 } = c;
    // headlights: angular eyes on the front face
    mirror2(s => {
      const h = hit([s * 0.6, 0.66, 3], [0, 0, -1]); if (!h) return;
      const pts = [[-0.24, -0.07], [0.2, -0.1], [0.27, 0.06], [-0.2, 0.09]].map(p => [p[0] * s, p[1]]);
      const els = [
        { g: extrude(roundedShape([[-0.2, 0.045], [0.21, 0.025], [0.24, 0.055], [-0.18, 0.075]].map(p => [p[0] * s, p[1]]), 0.01), 0.012, 0.003).translate(0, 0, 0.03), m: M.drl, name: 'DRL' },
        { g: merge([0.0, 0.12].map(xx => c.cylAt(0.042, 0.042, 0.02, 24, 'z', s * (xx - 0.07), -0.025, 0.03))), m: M.headlight, name: 'Projector' },
        { g: merge([0.0, 0.12].map(xx => new c.THREE.TorusGeometry(0.048, 0.008, 8, 24).translate(s * (xx - 0.07), -0.025, 0.038))), m: M.chrome, name: 'Projector_Ring' },
      ];
      const u = c.lightUnit(pts, 0.03, 0.05, M, { elements: els });
      orient(u, h.p, h.n, new V3(0, 1, 0), 0.022); c.conform(u); c.bodyG.add(u);
    });
    // lower intake grille
    { const h = hit([0, 0.4, 3], [0, 0, -1]); const g = c.hexGrille(0.95, 0.2, 0.022, M, 0.06); orient(g, h.p, h.n, new V3(0, 1, 0), 0.02); c.conform(g); c.bodyG.add(g); }
    // side intakes beside grille
    mirror2(s => { const h = hit([s * 0.72, 0.36, 3], [0, 0, -1]); const g = c.hexGrille(0.22, 0.14, 0.018, M, 0.04); orient(g, h.p, h.n, new V3(0, 1, 0), 0.02); c.conform(g); c.bodyG.add(g);
      // fog light
      const f = hit([s * 0.72, 0.52, 3], [0, 0, -1]); const fl = c.lightUnit([[-0.08, -0.03], [0.08, -0.03], [0.08, 0.03], [-0.08, 0.03]], 0.02, 0.03, M, { elements: [{ g: extrude(roundedShape([[-0.07, -0.02], [0.07, -0.02], [0.07, 0.02], [-0.07, 0.02]], 0.015), 0.01, 0.002).translate(0, 0, 0.03), m: M.headlight, name: 'Fog' }] }); orient(fl, f.p, f.n, new V3(0, 1, 0), 0.015); c.conform(fl); c.bodyG.add(fl); });
    // front splitter
    c.bodyG.add(mesh(extrude(roundedShape([[-0.85, -0.12], [0.85, -0.12], [0.8, 0.1], [-0.8, 0.1]], 0.08), 0.03, 0.006).rotateX(-PI / 2).translate(0, 0.25, 1.86), M.carbon, 'Splitter'));
    // hood vents
    mirror2(s => { const h = hit([s * 0.42, 3, 0.95], [0, -1, 0]); const v = c.slatVent(0.32, 0.26, 6, M); orient(v, h.p, h.n, new V3(0, 0, 1), 0.012); c.conform(v); c.bodyG.add(v); });
    // taillights: wrap units on rear face
    mirror2(s => {
      const h = hit([s * 0.68, 0.84, -3], [0, 0, 1]); if (!h) return;
      const pts = [[-0.22, -0.05], [0.2, -0.07], [0.24, 0.07], [-0.2, 0.06]].map(p => [-p[0] * s, p[1]]);
      const els = [
        { g: extrude(roundedShape([[-0.2, -0.035], [0.19, -0.05], [0.22, 0.05], [-0.18, 0.04]].map(p => [-p[0] * s, p[1]]), 0.02), 0.01, 0.003).translate(0, 0, 0.03), m: M.tailDim, name: 'Tail_Base' },
        { g: merge([-0.13, -0.025, 0.08].map(xx => c.boxAt(0.092, 0.018, 0.01, -s * xx, 0.016, 0.04))), m: M.tail, name: 'Tail_LED' },
        { g: c.tubeGeo(roundedShape([[-0.2, -0.035], [0.19, -0.05], [0.22, 0.05], [-0.18, 0.04]].map(p => [-p[0] * s, p[1]]), 0.02).getPoints(10).slice(0, -1).map(p => new V3(p.x, p.y, 0.043)), 0.0065, 8, true), m: M.tail, name: 'Tail_Outline' },
        { g: c.boxAt(0.085, 0.022, 0.01, -s * 0.1, -0.022, 0.04), m: M.reverse, name: 'Reverse_Light' },
      ];
      const u = c.lightUnit(pts, 0.03, 0.05, M, { elements: els }); orient(u, h.p, h.n, new V3(0, 1, 0), 0.022); c.conform(u); c.bodyG.add(u);
    });
    // rear diffuser + boost
    c.bodyG.add(mesh(merge([c.boxAt(1.3, 0.03, 0.5, 0, 0.24, -1.72, -0.25, 0, 0), ...[-0.45, -0.15, 0.15, 0.45].map(xx => c.boxAt(0.015, 0.12, 0.45, xx, 0.22, -1.72, -0.25, 0, 0))]), M.carbon, 'Diffuser'));
    mirror2(s => { const n = c.boostNozzle(0.09, 0.22, M); n.position.set(s * 0.3, 0.42, -1.86); c.bodyG.add(n); });
    // roof spoiler overhanging the hatch, on two pylons
    { const w = c.wing(1.24, 0.36, 0.05, M, M.paintPlain); w.position.set(0, 1.53, -1.3); w.rotation.x = 0.1; c.bodyG.add(w);
      c.bodyG.add(mesh(merge([-1, 1].map(s => extrude(roundedShape([[-0.44, -0.1], [0.04, -0.04], [0.04, 0.06], [-0.44, 0.08]], 0.03), 0.02, 0.004).rotateY(-PI / 2).translate(s * 0.62, 1.53, -1.3))), M.carbon, 'Spoiler_Endplates'));
      c.bodyG.add(mesh(merge([-0.38, 0.38].map(xx => c.boxAt(0.03, 0.1, 0.16, xx, 1.48, -1.38))), M.gloss, 'Spoiler_Pylons')); }
    // mirrors
    mirror2(s => { const p = c.ringPt(c.gh.rings, s > 0 ? 9 : 2 * c.gh.k - 9, 0.38); const m = c.aeroMirror(s, M, M.paintPlain); m.position.copy(p).add(new V3(s * 0.02, 0, 0)); c.bodyG.add(m); });
    // pillars & trim
    const gr = c.gh.rings, k = c.gh.k;
    mirror2(s => {
      const J = j => s > 0 ? j : 2 * k - j;
      // door handle
      const dh = hit([s * 3, 0.9, -0.5], [-s, 0, 0]); if (dh) { const g = mesh(extrude(roundedShape([[-0.08, -0.012], [0.08, -0.012], [0.08, 0.012], [-0.08, 0.012]], 0.01), 0.012, 0.004), M.gloss, 'Door_Handle'); orient(g, dh.p, dh.n, new V3(0, 1, 0), -0.004); c.conform(g); c.bodyG.add(g); }
      // side skirt vent behind front wheel
      const sv = hit([s * 3, 0.5, 0.62], [-s, 0, 0]); if (sv) { const v = c.slatVent(0.22, 0.14, 3, M, 0.6); orient(v, sv.p, sv.n, new V3(0, 1, 0), 0.015); c.conform(v); c.bodyG.add(v); }
    });
    // rear-door handles, badges, emblem
    mirror2(s => c.handle([s * 3, 0.9, -1.18], [-s, 0, 0], 0.15));
    c.badge('KESTREL', 0.5, 0.07, M.badgeChrome, [0, 0.66, -3], [0, 0, 1], { spacing: 30 });
    c.badge('K-1', 0.14, 0.05, M.badgeChrome, [-0.56, 0.66, -3], [0, 0, 1], { italic: true });
    c.emblem([[0, -0.6], [0.95, 0.35], [0.55, 0.45], [0, 0.0], [-0.55, 0.45], [-0.95, 0.35]], 0.07, M.badgeChrome, M.accent, [0, 0.6, 3], [0, 0, -1], { base: [[-1.15, -0.8], [1.15, -0.8], [1.15, 0.65], [-1.15, 0.65]], dy: 0.05 });
    // antenna
    { const a = c.antenna(M); a.position.set(0.35, 1.5, -1.05); a.rotation.x = -0.2; c.bodyG.add(a); }
  },
  sockets: { Topper: [0, 1.52, -0.5], Boost: [0, 0.38, -2.0] },
};

// ---------------- 2. ARROWHEAD: long flat striker ----------------
const ARROW_FW = { z: 1.55, x: 0.9, r: 0.375, w: 0.3, rimR: 0.27, archR: 0.43 };
const ARROW_RW = { z: -1.42, x: 0.88, r: 0.405, w: 0.38, rimR: 0.29, archR: 0.465 };
const ARROWHEAD = {
  id: 'arrowhead', name: 'Arrowhead', role: 'Long flat striker',
  blurb: 'Long, low wedge with a wide flat nose. Big contact patch up front for powerful shots and aerials.',
  zR: -2.36, zF: 2.36, eR: 0.22, eF: 0.42, vRefZ: 0,
  hitbox: [4.75, 2.22, 1.16, 0.58, 0],
  rimStyle: 'mesh10', tread: 'chevron', lugs: 52, lugH: 0.016, nuts: 5, dish: 0.62, rimColor: '#c9ccd2', rimRough: 0.18, rimLipColor: '#1a1c20', lipMat: 'gloss',
  caliper: T => T.accent,
  wheels: [ARROW_FW, ARROW_RW],
  trayY: 0.2, trayW: 1.6,
  section(z) {
    const { kF, kR } = endK(z, this.zR, this.zF, this.eR, this.eF);
    const yt = spline([[-2.36, 0.93], [-1.42, 0.95], [-0.7, 0.86], [0.5, 0.78], [1.3, 0.72], [1.9, 0.6], [2.36, 0.47]])(z) - kF * 0.07 - kR * 0.04;
    const crown = spline([[-2.36, -0.03], [-1.42, -0.12], [-0.6, -0.02], [0.4, -0.02], [1.2, -0.16], [1.6, -0.2], [2.1, -0.12], [2.36, -0.05]])(z) * (1 - kF * 0.5);
    const yb = 0.17 + kF * 0.04 + kR * 0.1;
    const hw = 1.08 + 0.03 * gauss(z, -1.42, 0.55) + 0.015 * gauss(z, 1.55, 0.5) - 0.02 * sstep(1.8, 2.36, z) - kF * 0.12 - kR * 0.16;
    return { hw, yb, yt, crown, tumble: 0.08, tumbleRef: 0.7, rs: 0.1, rb: 0.035, hwIn: 0.62, archY: archYAt(z, [{ z: ARROW_FW.z, y: ARROW_FW.r, R: ARROW_FW.archR }, { z: ARROW_RW.z, y: ARROW_RW.r, R: ARROW_RW.archR }], yb), bulge: 0.012 };
  },
  greenhouse: {
    zR: -1.07, zF: 0.96, eR: 0.05, eF: 0.04,
    roof: [-0.7, 0.04], vRefZ: -0.3,
    section(z) {
      const bF = z => spline([[-2.36, 0.93], [-1.42, 0.95], [-0.7, 0.86], [0.5, 0.78], [1.3, 0.72]])(z) - 0.05, base = bF(z);
      const top = polyY([[-1.07, bF(-1.07) - 0.03], [-0.7, 1.1], [-0.25, 1.14], [0.04, 1.125], [0.96, bF(0.96) - 0.03]], 0.08)(z);
      const hw = 0.8 - 0.1 * sstep(0.1, 0.92, z) - 0.08 * sstep(-0.5, -1.05, z);
      return { hw, yb: base, yt: Math.max(base + 0.02, top), crown: 0.03, tumble: 0.14, tumbleRef: 0.32, rs: 0.06, rb: 0.01, hwIn: hw * 0.6 };
    },
    win: { belt: 10.2, top: 14.55, side: [[-0.56, 1.0]], paintSide: [[-1.1, -0.62]], ws: [0.09, 0.88], rear: [-1.0, -0.75], wipers: 'single' },
    interior: { floor: [-0.95, 0.45], seatZ: -0.32, dashZ: 0.18, dashDepth: 0.4, single: true, seatW: 1.25, aBars: true },
  },
  seams(S) { S.door(0.97, -0.6); S.hood(1.08, 0.1); S.trunk(-1.12, 0.14); S.vline(1.98, 0.02, 0.45); S.vline(-2.0, 0.02, 0.5); },
  livery({ band, poly, line, text, sideV, topV, T }) {
    // black hood center + roof, angular arrow graphic on the side
    band(topV(0.62), 0.5, 0.3, 2.36, '#0c0d10');
    band(topV(0.92), 0.5, -2.36, 2.36, T.deep);
    poly([[2.3, sideV(0.15)], [0.2, sideV(0.15)], [-0.6, sideV(0.7)], [-1.1, sideV(0.7)], [-0.3, sideV(0.05)], [2.3, sideV(0.05)]], T.deep);
    poly([[1.6, sideV(0.22)], [0.35, sideV(0.22)], [-0.35, sideV(0.68)], [-0.55, sideV(0.68)], [0.15, sideV(0.17)], [1.6, sideV(0.17)]], T.accent);
    line([[2.36, sideV(0.98)], [-2.36, sideV(0.98)]], T.accent, 6);
    text('11', 0.48, 0.52, 170, '#ffffff', '900', '#0c0d10');
  },
  details(c) {
    const { M, hit, orient, mesh, merge, roundedShape, extrude, V3 } = c;
    // slim slit headlights high on the corners
    mirror2(s => {
      const h = hit([s * 0.62, 0.86, 3.5], [0, -0.3, -1]); if (!h) return;
      const pts = [[-0.28, -0.05], [0.22, -0.068], [0.27, 0.035], [-0.25, 0.06]].map(p => [p[0] * s, p[1]]);
      const els = [{ g: extrude(roundedShape([[-0.25, 0.026], [0.22, 0.006], [0.245, 0.024], [-0.235, 0.046]].map(p => [p[0] * s, p[1]]), 0.008), 0.01, 0.002).translate(0, 0, 0.032), m: M.drl, name: 'DRL' }];
      for (const xx of [-0.15, -0.04, 0.07]) { const X = s * xx, Y = -0.024 + xx * -0.04;
        els.push({ g: c.cylAt(0.034, 0.03, 0.02, 28, 'z', X, Y, 0.018), m: M.reflector, name: 'Projector_Bowl' });
        els.push({ g: c.cylAt(0.022, 0.022, 0.012, 28, 'z', X, Y, 0.034), m: M.headlight, name: 'Projector_Lens' });
        els.push({ g: new THREE.TorusGeometry(0.03, 0.0045, 8, 28).translate(X, Y, 0.036), m: M.chrome, name: 'Projector_Ring' }); }
      const u = c.lightUnit(pts, 0.022, 0.045, M, { elements: els }); orient(u, h.p, h.n, new V3(0, 1, 0), 0.018); c.conform(u); c.bodyG.add(u);
    });
    // wide flat front intake
    { const h = hit([0, 0.3, 3.5], [0, 0, -1]); const g = c.hexGrille(1.25, 0.14, 0.018, M, 0.05); orient(g, h.p, h.n, new V3(0, 1, 0), 0.02); c.conform(g); c.bodyG.add(g); }
    // big splitter + canards
    c.bodyG.add(mesh(extrude(roundedShape([[-1.05, -0.2], [1.05, -0.2], [0.95, 0.12], [-0.95, 0.12]], 0.1), 0.035, 0.008).rotateX(-PI / 2).translate(0, 0.19, 2.22), M.carbon, 'Splitter'));
    mirror2(s => { c.bodyG.add(mesh(extrude(roundedShape([[0, 0], [0.18, 0.02], [0.2, 0.06], [0.02, 0.05]], 0.015), 0.012, 0.003).rotateY(PI / 2).rotateZ(-s * 0.25).translate(s * 0.98, 0.4, 2.1), M.carbon, 'Canard')); });
    // hood: twin extractor vents near the front + NACA-style
    mirror2(s => { const h = hit([s * 0.42, 3, 1.5], [0, -1, 0]); const v = c.slatVent(0.3, 0.28, 7, M, 0.7); orient(v, h.p, h.n, new V3(0, 0, 1), 0.012); c.conform(v); c.bodyG.add(v); });
    // engine deck louvers behind cabin
    { const h = hit([0, 3, -1.55], [0, -1, 0]); const v = c.slatVent(1.0, 0.6, 9, M, 0.9); orient(v, h.p, h.n, new V3(0, 0, 1), 0.012); c.conform(v); c.bodyG.add(v); }
    // full-width light bar at rear
    { const h = hit([0, 0.74, -3], [0, 0, 1]); const u = c.lightUnit([[-0.8, -0.03], [0.8, -0.03], [0.8, 0.03], [-0.8, 0.03]], 0.025, 0.04, M, { elements: [{ g: extrude(roundedShape([[-0.78, -0.014], [0.78, -0.014], [0.78, 0.014], [-0.78, 0.014]], 0.012), 0.008, 0.002).translate(0, 0, 0.03), m: M.tail, name: 'Tail_Bar' }] }); orient(u, h.p, h.n, new V3(0, 1, 0), 0.018); c.conform(u); c.bodyG.add(u); }
    // rear diffuser (big)
    c.bodyG.add(mesh(merge([c.boxAt(1.6, 0.03, 0.5, 0, 0.25, -2.14, -0.3, 0, 0), ...[-0.65, -0.38, 0.38, 0.65].map(xx => c.boxAt(0.016, 0.1, 0.46, xx, 0.24, -2.14, -0.3, 0, 0))]), M.carbon, 'Diffuser'));
    // single big center boost nozzle
    { const n = c.boostNozzle(0.12, 0.24, M, 1.2); n.position.set(0, 0.44, -2.3); c.bodyG.add(n); }
    // wing on swan-neck struts
    { const w = c.wing(1.9, 0.44, 0.055, M, M.carbon); w.position.set(0, 1.2, -1.72); w.rotation.x = 0.14; c.bodyG.add(w);
      c.bodyG.add(mesh(merge([-1, 1].map(s => extrude(roundedShape([[-0.52, -0.16], [0.06, -0.08], [0.06, 0.08], [-0.52, 0.12]], 0.03), 0.022, 0.004).rotateY(-PI / 2).translate(s * 0.95, 1.2, -1.72))), M.carbon, 'Wing_Endplates'));
      c.bodyG.add(mesh(merge([-0.42, 0.42].map(xx => extrude(roundedShape([[-0.2, -0.3], [0.0, -0.3], [-0.02, 0.0], [-0.16, 0.0]], 0.02), 0.024, 0.004).rotateY(-PI / 2).translate(xx, 1.19, -1.8))), M.darkMetal, 'Wing_Struts')); }
    // side intakes (on flanks ahead of rear wheel)
    mirror2(s => { const h = hit([s * 3, 0.55, -0.62], [-s, 0, 0]); if (!h) return; const g = c.hexGrille(0.42, 0.2, 0.02, M, 0.05); orient(g, h.p, h.n, new V3(0, 1, 0), 0.02); c.conform(g); c.bodyG.add(g); });
    // mirrors, pillars
    const gr = c.gh.rings, k = c.gh.k;
    mirror2(s => {
      const J = j => s > 0 ? j : 2 * k - j;
      const m = c.aeroMirror(s, M, M.carbon); m.position.copy(c.ringPt(gr, J(9), 0.7)).add(new V3(s * 0.02, 0, 0)); c.bodyG.add(m);
      // side skirt blade
      c.bodyG.add(mesh(extrude(roundedShape([[-1.0, 0], [0.9, 0], [0.9, 0.05], [-1.0, 0.02]], 0.01), 0.06, 0.008).rotateY(PI / 2).translate(s * 1.07, 0.15, 0.06), M.carbon, 'Skirt'));
    });
    { const a = c.antenna(M, 0.5); a.position.set(-0.3, 1.13, -0.5); a.rotation.x = -0.25; c.bodyG.add(a); }
    mirror2(s => c.handle([s * 3, 0.74, -0.3], [-s, 0, 0], 0.14));
    c.badge('A R R O W H E A D', 0.6, 0.045, M.badgeChrome, [0, 0.84, -3.5], [0, 0, 1]);
    c.emblem([[0, 1], [0.7, -0.6], [0, -0.25], [-0.7, -0.6]], 0.075, M.badgeChrome, M.accent, [0, 3, 2.0], [0, -1, 0], { up: new V3(0, 0, 1), dy: 0.08 });
  },
  sockets: { Topper: [0, 1.16, -0.3], Boost: [0, 0.44, -2.5] },
};

// ---------------- 3. BASTION: heavy bruiser ----------------
const BAS_W = { r: 0.57, w: 0.44, rimR: 0.33, archR: 0.64 };
const BASTION = {
  id: 'bastion', name: 'Bastion', role: 'Heavy bruiser',
  blurb: 'Lifted cab-and-bed brawler on huge mud tires. Tall, heavy hitbox built to take and land demos.',
  zR: -2.18, zF: 2.12, eR: 0.12, eF: 0.16, vRefZ: -0.05,
  hitbox: [4.55, 2.72, 2.05, 1.02, 0],
  rimStyle: 'beadlock6', tread: 'mud', lugs: 30, lugH: 0.045, nuts: 6, dish: 0.48, rimColor: '#1b1c1f', rimRough: 0.45, rimLipColor: '#1b1c1f', hub: 0.28,
  caliper: T => T.paint,
  paintRough: 0.4,
  wheels: [{ z: 1.38, x: 1.09, ...BAS_W }, { z: -1.38, x: 1.09, ...BAS_W }],
  trayY: 0.6, trayW: 1.5,
  section(z) {
    const { kF, kR } = endK(z, this.zR, this.zF, this.eR, this.eF);
    const yt = spline([[-2.18, 1.34], [-0.7, 1.36], [0.6, 1.38], [1.6, 1.37], [2.12, 1.33]])(z) - kF * 0.05 - kR * 0.03;
    const yb = 0.6 + kF * 0.05 + kR * 0.05;
    const hw = 0.99 - kF * 0.1 - kR * 0.08 + 0.01 * gauss(z, 0, 1);
    return { hw, yb, yt, crown: 0.03, tumble: 0.025, tumbleRef: 0.7, rs: 0.07, rb: 0.03, hwIn: 0.76, archY: archYAt(z, [{ z: 1.38, y: 0.57, R: 0.64 }, { z: -1.38, y: 0.57, R: 0.64 }], yb), bulge: 0.01 };
  },
  greenhouse: {
    zR: -0.72, zF: 0.74, eR: 0.04, eF: 0.04, capRear: true,
    roof: [-0.73, 0.24], vRefZ: -0.2,
    section(z) {
      const base = 1.31;
      const top = polyY([[-0.72, 1.97], [-0.55, 1.99], [0.22, 1.99], [0.74, base - 0.01]], 0.05)(z);
      const hw = 0.9 - 0.03 * sstep(0.2, 0.72, z);
      return { hw, yb: base, yt: Math.max(base + 0.02, top), crown: 0.025, tumble: 0.06, tumbleRef: 0.65, rs: 0.05, rb: 0.01, hwIn: hw * 0.6 };
    },
    win: { belt: 10.2, top: 14.55, side: [[-0.62, -0.15], [-0.05, 0.8]], ws: [0.285, 0.68] },
    interior: { floor: [-0.64, 0.45], seatZ: -0.26, dashZ: 0.3, dashDepth: 0.36, seatScale: 0.72 },
  },
  seams(S) { S.door(0.74, -0.12, S.m.top0 - 0.004, 0.45); S.door(-0.12, -0.7, S.m.top0 - 0.004, 0.45); S.hood(0.82, 0.05); S.cut([[-0.8, S.sideV(0.45)], [-0.8, S.m.top0], [-0.8, 0.5]]); S.trunk(-2.05, 0.04); },
  livery({ band, poly, line, text, sideV, topV, T, x, U, Y }) {
    // black lower cladding + bold block number + hood stripe
    band(0, sideV(0.42), -2.18, 2.12, '#121316');
    band(sideV(0.42), sideV(0.5), -2.18, 2.12, T.accent);
    band(topV(0.7), 0.5, 0.75, 2.12, T.deep);
    text('88', 0.05, 0.74, 190, '#ffffff', '900', '#121316');
  },
  details(c) {
    const { M, hit, orient, mesh, merge, roundedShape, extrude, V3, THREE } = c;
    // fender flares (black plastic pods) with bolts
    for (const w of c.car.wheels) mirror2(s => {
      const sh = new THREE.Shape(); const R0 = w.archR - 0.005, R1 = w.archR + 0.15, a0 = 0.12 * PI, a1 = 0.88 * PI;
      sh.absarc(0, 0, R1, a0, a1, false); sh.absarc(0, 0, R0, a1, a0, true);
      const g = new THREE.ExtrudeGeometry(sh, { depth: 0.5, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.035, bevelSegments: 4, curveSegments: 40 });
      g.translate(0, 0, -0.25); g.rotateY(PI / 2); g.translate(s * 1.08, w.r, w.z);
      c.bodyG.add(mesh(g, M.plastic, 'Fender_Flare'));
      const bolts = []; for (let i = 0; i <= 8; i++) { const a = lerp(a0 + 0.08, a1 - 0.08, i / 8); bolts.push(cylAt(0.018, 0.018, 0.02, 6, 'x', s * (1.08 + 0.29), w.r + Math.sin(a) * (R1 - 0.05), w.z + Math.cos(a) * (R1 - 0.05))); }
      c.bodyG.add(mesh(merge(bolts), M.chrome, 'Flare_Bolts'));
      // mud flap behind the rear wheels
      if (w.z < 0) c.bodyG.add(mesh(c.boxAt(0.44, 0.34, 0.02, s * 1.08, 0.5, w.z - w.archR - 0.06), M.rubber, 'Mud_Flap'));
    });
    // flat tall grille with vertical bars + square headlights
    { const h = hit([0, 1.02, 3], [0, 0, -1]); const g = new THREE.Group();
      g.add(mesh(extrude(roundedShape([[-0.62, -0.2], [0.62, -0.2], [0.62, 0.2], [-0.62, 0.2]], 0.05), 0.04, 0.008), M.trim, 'Grille_Back'));
      const bars = []; for (let i = -6; i <= 6; i++) bars.push(c.boxAt(0.035, 0.36, 0.04, i * 0.09, 0, 0.03));
      bars.push(c.boxAt(1.2, 0.035, 0.045, 0, 0, 0.035));
      g.add(mesh(merge(bars), M.darkMetal, 'Grille_Bars'));
      g.add(mesh(extrude(roundedShape([[-0.13, -0.045], [0.13, -0.045], [0.13, 0.045], [-0.13, 0.045]], 0.02), 0.012, 0.004).translate(0, 0, 0.062), M.badgeChrome, 'Grille_Badge_Plate'));
      { const t = textDecal('BASTION', 0.22, 0.05, M.gloss, { spacing: 12 }); t.position.z = 0.071; g.add(t); }
      orient(g, h.p, h.n, new V3(0, 1, 0), 0.02); c.conform(g); c.bodyG.add(g); }
    mirror2(s => { const h = hit([s * 0.8, 1.04, 3], [0, 0, -1]); const els = [
      { g: c.cylAt(0.07, 0.07, 0.02, 32, 'z', 0, 0, 0.03), m: M.headlight, name: 'Head' },
      { g: new THREE.TorusGeometry(0.105, 0.012, 8, 32).translate(0, 0, 0.035), m: M.drl, name: 'Halo' },
      { g: c.cylAt(0.11, 0.115, 0.03, 32, 'z', 0, 0, 0.012), m: M.reflector, name: 'Reflector' }];
      const u = c.lightUnit([[-0.14, -0.14], [0.14, -0.14], [0.14, 0.14], [-0.14, 0.14]], 0.04, 0.05, M, { elements: els }); orient(u, h.p, h.n, new V3(0, 1, 0), 0.022); c.conform(u); c.bodyG.add(u); });
    // bull bar + skid plate + winch
    { const tb = []; const y0 = 0.7, z0 = 2.22;
      tb.push(c.tubeGeo([[-0.75, y0, z0 - 0.1], [-0.72, y0 + 0.35, z0], [-0.4, y0 + 0.5, z0 + 0.04], [0.4, y0 + 0.5, z0 + 0.04], [0.72, y0 + 0.35, z0], [0.75, y0, z0 - 0.1]], 0.045, 12));
      tb.push(c.tubeGeo([[-0.75, y0, z0 - 0.1], [-0.2, y0 - 0.05, z0 + 0.03], [0.2, y0 - 0.05, z0 + 0.03], [0.75, y0, z0 - 0.1]], 0.045, 12));
      for (const xx of [-0.3, 0.3]) tb.push(c.tubeGeo([[xx, y0 - 0.05, z0 + 0.03], [xx, y0 + 0.5, z0 + 0.04]], 0.035, 10));
      c.bodyG.add(mesh(merge(tb), M.darkMetal, 'Bull_Bar'));
      c.bodyG.add(mesh(merge([c.cylAt(0.08, 0.08, 0.5, 20, 'x', 0, y0 + 0.02, z0 - 0.06), c.boxAt(0.6, 0.12, 0.1, 0, y0 - 0.06, z0 - 0.08)]), M.gloss, 'Winch'));
      c.bodyG.add(mesh(c.boxAt(1.2, 0.03, 0.9, 0, 0.55, 1.75, -0.2, 0, 0), M.alu, 'Skid_Plate'));
      // tow hooks
      mirror2(s => c.bodyG.add(mesh(new THREE.TorusGeometry(0.05, 0.016, 8, 16, PI * 1.4).rotateY(PI / 2).translate(s * 0.55, 0.62, 2.16), M.accent, 'Tow_Hook')));
    }
    // hood scoop / bulge
    { const h = hit([0, 3, 1.25], [0, -1, 0]); const g = new THREE.Group(); g.add(mesh(extrude(roundedShape([[-0.35, -0.35], [0.35, -0.35], [0.28, 0.35], [-0.28, 0.35]], 0.08), 0.1, 0.03), M.paintPlain, 'Hood_Bulge')); const v = c.slatVent(0.4, 0.3, 6, M); v.position.z = 0.06; g.add(v); orient(g, h.p, h.n, new V3(0, 0, 1), 0.0); c.conform(g); c.bodyG.add(g); }
    // tonneau cover over the bed + spare tire
    { c.bodyG.add(mesh(extrude(roundedShape([[-0.85, -0.68], [0.85, -0.68], [0.85, 0.68], [-0.85, 0.68]], 0.06), 0.04, 0.01).rotateX(-PI / 2).translate(0, 1.36, -1.42), M.plastic, 'Tonneau'));
      const ribs = []; for (let i = 0; i < 7; i++) ribs.push(c.boxAt(1.68, 0.012, 0.02, 0, 1.39, -0.86 - i * 0.19)); c.bodyG.add(mesh(merge(ribs), M.trim, 'Tonneau_Ribs')); }
    // roll bar behind the cab with light bar
    { const rb = []; mirror2(s => rb.push(c.tubeGeo([[s * 0.88, 1.36, -0.95], [s * 0.86, 1.95, -0.98], [s * 0.7, 2.1, -1.0]], 0.045, 12)));
      rb.push(c.tubeGeo([[-0.7, 2.1, -1.0], [0.7, 2.1, -1.0]], 0.045, 12)); mirror2(s => rb.push(c.tubeGeo([[s * 0.86, 1.9, -0.98], [s * 0.86, 1.4, -1.85]], 0.035, 10)));
      c.bodyG.add(mesh(merge(rb), M.gloss, 'Roll_Bar'));
      const pods = [], lenses = []; for (let i = -2; i <= 2; i++) { pods.push(c.boxAt(0.2, 0.16, 0.12, i * 0.25, 2.2, -0.98)); lenses.push(c.cylAt(0.06, 0.06, 0.02, 24, 'z', i * 0.25, 2.2, -0.915)); }
      c.bodyG.add(mesh(merge(pods), M.gloss, 'Light_Pods')); c.bodyG.add(mesh(merge(lenses), M.headlight, 'Light_Pod_LED')); }
    // roof marker lights
    { const mk = []; for (const xx of [-0.3, 0, 0.3]) { const h = c.hitAny([xx, 4, 0.1], [0, -1, 0]); if (h) mk.push(c.boxAt(0.08, 0.022, 0.04, xx, h.p.y + 0.008, 0.1)); } if (mk.length) c.bodyG.add(mesh(merge(mk), M.amber, 'Roof_Markers')); }
    { const g = new THREE.Group(); g.name = 'Rear_Window'; const W2 = 0.55, H2 = 0.15;
      const fr = roundedShape([[-W2 - 0.03, -H2 - 0.03], [W2 + 0.03, -H2 - 0.03], [W2 + 0.03, H2 + 0.03], [-W2 - 0.03, H2 + 0.03]], 0.06); fr.holes.push(roundedShape([[-W2, -H2], [W2, -H2], [W2, H2], [-W2, H2]], 0.04));
      g.add(mesh(extrude(fr, 0.012, 0.004).translate(0, 0, 0.006), M.gloss, 'Rear_Window_Frame'));
      g.add(mesh(new THREE.ShapeGeometry(roundedShape([[-W2, -H2], [W2, -H2], [W2, H2], [-W2, H2]], 0.04), 8).translate(0, 0, 0.003), M.glass, 'Rear_Window_Glass'));
      g.add(mesh(merge([-0.19, 0.19].map(xx => c.boxAt(0.022, H2 * 2, 0.01, xx, 0, 0.008))), M.gloss, 'Rear_Window_Divider'));
      g.add(mesh(c.boxAt(0.1, 0.012, 0.006, 0, -H2 + 0.03, 0.012), M.chrome, 'Rear_Window_Latch'));
      g.rotation.y = PI; g.position.set(0, 1.72, -0.722); c.bodyG.add(g); }
    // taillights: vertical stacks on rear corners
    mirror2(s => { const h = hit([s * 0.84, 1.08, -3], [0, 0, 1]); const els = [
      { g: extrude(roundedShape([[-0.05, -0.17], [0.05, -0.17], [0.05, 0.04], [-0.05, 0.04]], 0.02), 0.01, 0.002).translate(0, 0, 0.03), m: M.tail, name: 'Tail' },
      { g: extrude(roundedShape([[-0.05, 0.07], [0.05, 0.07], [0.05, 0.17], [-0.05, 0.17]], 0.02), 0.01, 0.002).translate(0, 0, 0.03), m: M.amber, name: 'Indicator' }];
      const u = c.lightUnit([[-0.08, -0.2], [0.08, -0.2], [0.08, 0.2], [-0.08, 0.2]], 0.03, 0.05, M, { elements: els }); orient(u, h.p, h.n, new V3(0, 1, 0), 0.022); c.conform(u); c.bodyG.add(u); });
    // rear bumper (steel) + twin boost stacks
    c.bodyG.add(mesh(c.boxAt(2.0, 0.18, 0.22, 0, 0.7, -2.18), M.darkMetal, 'Rear_Bumper'));
    mirror2(s => { const n = c.boostNozzle(0.1, 0.22, M, 1.0); n.position.set(s * 0.5, 0.92, -2.2); c.bodyG.add(n); });
    // mirrors (big towing style), pillars
    const gr = c.gh.rings, k = c.gh.k;
    mirror2(s => {
      const J = j => s > 0 ? j : 2 * k - j;
      const m = c.aeroMirror(s, M, M.trim); m.scale.setScalar(1.35); m.position.copy(c.ringPt(gr, J(9), 0.6)).add(new V3(s * 0.02, 0.0, 0)); c.bodyG.add(m);
      // rock slider / step
      c.bodyG.add(mesh(merge([c.boxAt(0.12, 0.08, 1.5, s * 1.02, 0.6, 0.0), c.boxAt(0.06, 0.12, 0.06, s * 0.98, 0.66, 0.5), c.boxAt(0.06, 0.12, 0.06, s * 0.98, 0.66, -0.5)]), M.darkMetal, 'Rock_Slider'));
      const dh = hit([s * 3, 1.2, -0.55], [-s, 0, 0]); if (dh) { const g = mesh(extrude(roundedShape([[-0.1, -0.015], [0.1, -0.015], [0.1, 0.015], [-0.1, 0.015]], 0.012), 0.015, 0.004), M.chrome, 'Door_Handle'); orient(g, dh.p, dh.n, new V3(0, 1, 0), -0.005); c.conform(g); c.bodyG.add(g); }
      c.handle([s * 3, 1.2, 0.02], [-s, 0, 0], 0.2, M.chrome);
    });
    c.badge('BASTION', 1.05, 0.14, M.gloss, [0, 1.06, -3.5], [0, 0, 1], { spacing: 40 });
    c.badge('4x4  HD', 0.2, 0.045, M.badgeChrome, [0.62, 0.88, -3.5], [0, 0, 1]);
    // snorkel on right A pillar
    c.bodyG.add(mesh(merge([c.tubeGeo([[0.97, 1.0, 0.95], [1.0, 1.3, 0.78], [0.96, 1.9, 0.62], [0.9, 2.02, 0.6]], 0.055, 14), c.boxAt(0.14, 0.14, 0.18, 0.9, 2.04, 0.62, -0.2)]), M.plastic, 'Snorkel'));
    { const a = c.antenna(M, 0.6); a.position.set(-0.92, 1.38, 0.9); c.bodyG.add(a); }
  },
  sockets: { Topper: [0, 2.02, 0.0], Boost: [0, 0.92, -2.45] },
};

// ---------------- 4. THUNDERCLAP: wide muscle ----------------
const TC_F = { z: 1.58, x: 0.98, r: 0.42, w: 0.34, rimR: 0.29, archR: 0.49 };
const TC_R = { z: -1.48, x: 1.0, r: 0.47, w: 0.44, rimR: 0.31, archR: 0.54 };
const THUNDERCLAP = {
  id: 'thunderclap', name: 'Thunderclap', role: 'Wide muscle car',
  blurb: 'Long hood, wide hips and a supercharger poking through. Heavy, planted and fast in a straight line.',
  zR: -2.42, zF: 2.5, eR: 0.2, eF: 0.22, vRefZ: 0,
  hitbox: [4.95, 2.42, 1.48, 0.74, 0.04],
  rimStyle: 'dish8', tread: 'slick', lugs: 40, lugH: 0.014, nuts: 5, dish: 0.45, rimColor: '#c7a24a', rimRough: 0.2, hub: 0.26,
  caliper: T => '#d11a1a',
  wheels: [TC_F, TC_R],
  trayY: 0.22, trayW: 1.6,
  section(z) {
    const { kF, kR } = endK(z, this.zR, this.zF, this.eR, this.eF);
    const yt = spline([[-2.42, 1.12], [-2.1, 1.11], [-1.5, 1.1], [-0.5, 1.08], [0.3, 1.1], [1.58, 1.12], [2.2, 1.08], [2.5, 1.04]])(z) - kF * 0.09 - kR * 0.06;
    const crown = spline([[-2.42, 0.0], [-1.5, -0.05], [-0.4, 0.02], [0.6, 0.0], [1.6, -0.03], [2.5, 0.0]])(z);
    const yb = 0.24 + kF * 0.1 + kR * 0.1;
    const hw = 1.08 + 0.1 * gauss(z, -1.48, 0.62) + 0.06 * gauss(z, 1.58, 0.55) - 0.02 * sstep(1.9, 2.5, z) - kF * 0.1 - kR * 0.12;
    return { hw, yb, yt, crown, tumble: 0.04, tumbleRef: 0.8, rs: 0.1, rb: 0.04, hwIn: 0.66, archY: archYAt(z, [{ z: TC_F.z, y: TC_F.r, R: TC_F.archR }, { z: TC_R.z, y: TC_R.r, R: TC_R.archR }], yb), bulge: 0.02 };
  },
  greenhouse: {
    zR: -2.02, zF: 0.06, eR: 0.04, eF: 0.04,
    roof: [-1.02, -0.4], vRefZ: -0.8,
    section(z) {
      const bF = z => spline([[-2.42, 1.12], [-1.5, 1.1], [-0.5, 1.08], [0.3, 1.1]])(z) - 0.05, base = bF(z);
      const top = polyY([[-2.02, bF(-2.02) - 0.03], [-1.2, 1.385], [-1.02, 1.44], [-0.4, 1.45], [0.06, bF(0.06) - 0.03]], 0.07)(z);
      const hw = 0.86 - 0.05 * sstep(-0.4, 0.02, z) - 0.12 * sstep(-1.2, -2.0, z);
      return { hw, yb: base, yt: Math.max(base + 0.02, top), crown: 0.03, tumble: 0.12, tumbleRef: 0.34, rs: 0.06, rb: 0.01, hwIn: hw * 0.6 };
    },
    win: { belt: 10.2, top: 14.55, side: [[-0.92, 0.1], [-1.5, -1.02]], paintSide: [[-2.1, -1.56]], ws: [-0.355, -0.02], rear: [-1.94, -1.07] },
    interior: { floor: [-1.65, -0.2], seatZ: -0.88, dashZ: -0.34, dashDepth: 0.3 },
  },
  seams(S) { S.door(0.16, -1.02); S.hood(0.18, 0.1); S.trunk(-2.08, 0.08); S.vline(2.18, 0.02, 0.6); S.vline(-2.12, 0.02, 0.5); },
  livery({ band, poly, line, text, sideV, topV, T }) {
    // twin over-the-top stripes
    band(topV(0.55), topV(0.76), -2.42, 2.5, '#f4f4f2');
    band(topV(0.86), 0.5 + 0.0, -2.42, 2.5, '#f4f4f2');
    band(topV(0.5), topV(0.53), -2.42, 2.5, T.deep); band(topV(0.78), topV(0.81), -2.42, 2.5, T.deep);
    // hockey-stick side stripe
    poly([[1.95, sideV(0.78)], [-0.9, sideV(0.78)], [-1.05, sideV(0.62)], [-1.15, sideV(0.22)], [-1.25, sideV(0.22)], [-1.17, sideV(0.7)], [-0.98, sideV(0.9)], [1.95, sideV(0.9)]], '#f4f4f2');
    text('V8', 0.7, 0.45, 120, '#f4f4f2', '900', T.deep);
  },
  details(c) {
    const { M, hit, orient, mesh, merge, roundedShape, extrude, V3, THREE } = c;
    // quad round headlights in a recessed full-width grille
    { const h = hit([0, 0.72, 3.5], [0, 0, -1]); const g = new THREE.Group();
      g.add(mesh(extrude(roundedShape([[-0.98, -0.16], [0.98, -0.16], [0.98, 0.16], [-0.98, 0.16]], 0.08), 0.05, 0.01), M.trim, 'Grille_Back'));
      const bars = []; for (let i = -2; i <= 2; i++) bars.push(c.boxAt(1.05, 0.02, 0.03, 0, i * 0.055, 0.03)); g.add(mesh(merge(bars), M.chrome, 'Grille_Bars'));
      const rim = new THREE.Shape(); const o = roundedShape([[-1.02, -0.2], [1.02, -0.2], [1.02, 0.2], [-1.02, 0.2]], 0.1); o.holes.push(roundedShape([[-0.98, -0.16], [0.98, -0.16], [0.98, 0.16], [-0.98, 0.16]], 0.08)); g.add(mesh(extrude(o, 0.05, 0.01).translate(0, 0, 0.025), M.chrome, 'Grille_Surround'));
      mirror2(s => { for (const xx of [0.62, 0.82]) {
        g.add(mesh(c.cylAt(0.085, 0.085, 0.04, 32, 'z', s * xx, 0, 0.03), M.reflector, 'Head_Bucket'));
        g.add(mesh(c.cylAt(0.05, 0.05, 0.02, 32, 'z', s * xx, 0, 0.05), M.headlight, 'Head_LED'));
        g.add(mesh(new THREE.TorusGeometry(0.07, 0.01, 8, 32).translate(s * xx, 0, 0.055), M.drl, 'Head_Halo'));
        g.add(mesh(new THREE.SphereGeometry(0.088, 24, 12, 0, 2 * PI, 0, PI / 2).scale(1, 1, 0.3).rotateX(PI / 2).translate(s * xx, 0, 0.05), M.lens, 'Head_Lens')); } });
      // emblem: original bolt badge
      const bolt = new THREE.Shape(); [[0.0, 0.09], [0.05, 0.01], [0.015, 0.01], [0.04, -0.09], [-0.05, 0.0], [-0.012, 0.0], [-0.03, 0.09]].forEach((p, i) => i ? bolt.lineTo(...p) : bolt.moveTo(...p));
      g.add(mesh(extrude(bolt, 0.015, 0.003).translate(0, 0, 0.06), M.accent, 'Badge'));
      orient(g, h.p, h.n, new V3(0, 1, 0), 0.01); c.bodyG.add(g); }
    // chin spoiler + lower intakes
    c.bodyG.add(mesh(extrude(roundedShape([[-1.0, -0.12], [1.0, -0.12], [0.95, 0.06], [-0.95, 0.06]], 0.06), 0.03, 0.008).rotateX(-PI / 2).translate(0, 0.3, 2.38), M.gloss, 'Chin_Spoiler'));
    mirror2(s => { const h = hit([s * 0.55, 0.45, 3.5], [0, 0, -1]); const g = c.hexGrille(0.36, 0.1, 0.016, M, 0.04); orient(g, h.p, h.n, new V3(0, 1, 0), 0.02); c.conform(g); c.bodyG.add(g); });
    // supercharger through the hood + scoop
    { const h = hit([0, 3, 0.95], [0, -1, 0]); const g = new THREE.Group();
      g.add(mesh(extrude(roundedShape([[-0.28, -0.42], [0.28, -0.42], [0.28, 0.42], [-0.28, 0.42]], 0.1), 0.12, 0.02).translate(0, 0, 0.04), M.alu, 'Blower_Case'));
      const ribs = []; for (let i = -3; i <= 3; i++) ribs.push(c.boxAt(0.012, 0.7, 0.08, i * 0.07, 0, 0.1)); g.add(mesh(merge(ribs), M.chrome, 'Blower_Ribs'));
      g.add(mesh(extrude(roundedShape([[-0.24, -0.2], [0.24, -0.2], [0.24, 0.2], [-0.24, 0.2]], 0.04), 0.08, 0.015).translate(0, 0.05, 0.19), M.chrome, 'Scoop_Base'));
      // wedge scoop: side profile (forward=y, up=z) extruded across x
      const sp = roundedShape([[-0.26, 0], [0.24, 0], [0.24, 0.2], [0.14, 0.21], [-0.26, 0.07]], [0.02, 0.02, 0.03, 0.06, 0.05]);
      const sg = new THREE.ExtrudeGeometry(sp, { depth: 0.5, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.015, bevelSegments: 3, curveSegments: 8 });
      sg.translate(0, 0, -0.25); sg.applyMatrix4(new THREE.Matrix4().makeBasis(new V3(0, 1, 0), new V3(0, 0, 1), new V3(1, 0, 0))); sg.translate(0, 0.02, 0.23);
      g.add(mesh(sg, M.paintPlain, 'Scoop'));
      g.add(mesh(c.boxAt(0.46, 0.03, 0.15, 0, 0.255, 0.33), M.trim, 'Scoop_Mouth'));
      const flaps = []; for (let i = -2; i <= 2; i++) flaps.push(c.boxAt(0.075, 0.008, 0.12, i * 0.085, 0.27, 0.33, 0.5, 0, 0)); g.add(mesh(merge(flaps), M.chrome, 'Scoop_Flaps'));
      orient(g, h.p, h.n, new V3(0, 0, 1), 0.0); c.conform(g); c.bodyG.add(g); }
    // hood pins
    mirror2(s => { const h = hit([s * 0.72, 3, 1.95], [0, -1, 0]); c.bodyG.add(mesh(c.cylAt(0.025, 0.025, 0.012, 16, 'y', h.p.x, h.p.y + 0.004, h.p.z), M.chrome, 'Hood_Pin')); });
    // taillights: wide horizontal bars with segmented LEDs
    { const h = hit([0, 0.84, -3.5], [0, 0, 1]); const els = [{ g: extrude(roundedShape([[-0.74, -0.05], [0.74, -0.05], [0.74, 0.05], [-0.74, 0.05]], 0.03), 0.01, 0.002).translate(0, 0, 0.03), m: M.tailDim, name: 'Tail_Base' }];
      const segs = []; for (let i = -6; i <= 6; i++) if (Math.abs(i) > 1) segs.push(c.boxAt(0.095, 0.06, 0.01, i * 0.115, 0, 0.04)); els.push({ g: merge(segs), m: M.tail, name: 'Tail_Segments' });
      els.push({ g: c.boxAt(0.2, 0.05, 0.012, 0, 0, 0.04), m: M.accent, name: 'Rear_Badge' });
      const u = c.lightUnit([[-0.78, -0.075], [0.78, -0.075], [0.78, 0.075], [-0.78, 0.075]], 0.04, 0.05, M, { elements: els }); orient(u, h.p, h.n, new V3(0, 1, 0), 0.022); c.conform(u); c.bodyG.add(u); }
    // ducktail lip
    c.bodyG.add(mesh(extrude(roundedShape([[-0.82, -0.05], [0.82, -0.05], [0.78, 0.05], [-0.78, 0.05]], 0.04), 0.03, 0.01).rotateX(-PI / 2 + 0.35).translate(0, 1.115, -2.3), M.gloss, 'Ducktail_Lip'));
    // rear valance + quad boost
    c.bodyG.add(mesh(c.boxAt(1.7, 0.16, 0.12, 0, 0.36, -2.36), M.gloss, 'Rear_Valance'));
    mirror2(s => { for (const xx of [0.38, 0.62]) { const n = c.boostNozzle(0.065, 0.18, M, 0.8); n.position.set(s * xx, 0.4, -2.38); c.bodyG.add(n); } });
    // side exhaust pipes along the rockers
    mirror2(s => { const X = s * 1.13, Y = 0.3;
      c.bodyG.add(mesh(merge([c.cylAt(0.055, 0.055, 1.62, 32, 'z', X, Y, 0.03), c.cylAt(0.055, 0.055, 0.14, 24, 'x', s * 1.075, Y, 0.84), new THREE.SphereGeometry(0.055, 24, 12).translate(X, Y, 0.84),
        c.cylAt(0.07, 0.07, 0.05, 32, 'z', X, Y, -0.66), c.cylAt(0.07, 0.07, 0.05, 32, 'z', X, Y, 0.72),
        c.cylAt(0.064, 0.058, 0.16, 32, 'z', X, Y, -0.86, true), c.cylAt(0.068, 0.068, 0.012, 32, 'z', X, Y, -0.945)]), M.chrome, 'Side_Pipe'));
      c.bodyG.add(mesh(merge([c.cylAt(0.052, 0.052, 0.01, 28, 'z', X, Y, -0.9), new THREE.TorusGeometry(0.06, 0.006, 8, 32).translate(X, Y, -0.948)]), M.trim, 'Side_Pipe_Tip'));
      const sh = new THREE.CylinderGeometry(0.079, 0.079, 1.2, 48, 1, true, (s > 0 ? PI / 2 : 3 * PI / 2) - 1.3, 2.6); sh.rotateX(PI / 2); sh.translate(X, Y, 0.03);
      const uv = sh.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.33, uv.getY(i) * 13);
      M.perf.map.wrapT = THREE.RepeatWrapping; M.perf.side = THREE.DoubleSide; c.bodyG.add(mesh(sh, M.perf, 'Heat_Shield'));
      const cl = []; for (const zz of [-0.5, 0.03, 0.56]) { const b = new THREE.CylinderGeometry(0.083, 0.083, 0.03, 48, 1, true, (s > 0 ? PI / 2 : 3 * PI / 2) - 1.45, 2.9); b.rotateX(PI / 2); b.translate(X, Y, zz); cl.push(b); cl.push(c.boxAt(0.012, 0.03, 0.026, X + s * 0.003, Y + 0.085, zz)); }
      c.bodyG.add(mesh(merge(cl), M.darkMetal, 'Heat_Shield_Clamps'));
      c.bodyG.add(mesh(merge([-0.42, 0.48].map(zz => c.boxAt(0.1, 0.022, 0.04, s * 1.07, Y + 0.02, zz))), M.darkMetal, 'Side_Pipe_Brackets')); });
    // mirrors, pillars
    const gr = c.gh.rings, k = c.gh.k;
    mirror2(s => {
      const J = j => s > 0 ? j : 2 * k - j;
      const m = c.aeroMirror(s, M, M.paintPlain); m.position.copy(c.ringPt(gr, J(9), -0.12)).add(new V3(s * 0.02, 0, 0)); c.bodyG.add(m);
      const dh = hit([s * 3, 0.98, -0.4], [-s, 0, 0]); if (dh) { const g = mesh(extrude(roundedShape([[-0.08, -0.012], [0.08, -0.012], [0.08, 0.012], [-0.08, 0.012]], 0.01), 0.012, 0.004), M.chrome, 'Door_Handle'); orient(g, dh.p, dh.n, new V3(0, 1, 0), -0.004); c.conform(g); c.bodyG.add(g); }
      // fuel cap
      if (s > 0) { const fc = hit([3, 0.95, -1.95], [-1, 0, 0]); if (fc) { const g = mesh(c.cylAt(0.07, 0.07, 0.015, 24, 'z', 0, 0, 0), M.chrome, 'Fuel_Cap'); orient(g, fc.p, fc.n, new V3(0, 1, 0), -0.004); c.conform(g); c.bodyG.add(g); } }
    });
    { const a = c.antenna(M, 0.55); a.position.set(0.7, 1.1, -2.05); c.bodyG.add(a); }
    c.badge('THUNDERCLAP', 0.56, 0.06, M.badgeChrome, [0, 1.0, -3.5], [0, 0, 1], { italic: true });
  },
  sockets: { Topper: [0, 1.45, -0.7], Boost: [0, 0.4, -2.6] },
};


export const CARS = [KESTREL, ARROWHEAD, BASTION, THUNDERCLAP];
