// perf.js: fewer draw calls and triangles with the same picture (Phase 9).
// - Parts that never move against each other are merged into one mesh per material: a car's body, each wheel's
//   spinning parts, each wheel's steering parts. The cars' designs are untouched; only how they are submitted to
//   the GPU changes.
// - Small details (badges, bolts, interior bits, lettering, vents) are merged separately, so a car far from the
//   camera can skip them: at that distance they are a few pixels.
// - Quality levels pick resolution, shadows and the detail distance for the device.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from 'meshoptimizer/meshopt_simplifier.js';
await MeshoptSimplifier.ready;

const layout = g => Object.keys(g.attributes).sort().map(k => `${k}${g.attributes[k].itemSize}${g.attributes[k].normalized ? 'n' : ''}${g.attributes[k].array.constructor.name}`).join(',') + (g.index ? '|i' : '|n') + '|' + Object.keys(g.morphAttributes).length;

// merge the given meshes into one mesh per (material, vertex layout, shadow flags, detail), placed in `parent`'s space
export function mergeMeshes(meshes, parent, { isDetail = () => false, name = 'Merged' } = {}) {
  parent.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(parent.matrixWorld).invert(), groups = new Map();
  for (const m of meshes) {
    if (Array.isArray(m.material) || m.isInstancedMesh || m.isSkinnedMesh || !m.geometry.attributes.position) continue;
    const d = isDetail(m), k = [m.material.uuid, layout(m.geometry), m.castShadow, m.receiveShadow, m.renderOrder, d].join('#');
    if (!groups.has(k)) groups.set(k, { list: [], detail: d }); groups.get(k).list.push(m);
  }
  const out = [], rel = new THREE.Matrix4();
  for (const { list, detail } of groups.values()) {
    if (list.length < 2 && !detail) continue; // a single mesh is already one draw call
    const geoms = list.map(m => {
      const g = m.geometry.clone(); rel.multiplyMatrices(inv, m.matrixWorld); g.applyMatrix4(rel);
      if (rel.determinant() < 0) flipWinding(g); // a mirrored part: three flips it at draw time; baked in, its triangles must turn round
      for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'uv1', 'uv2', 'color', 'tangent'].includes(k)) g.deleteAttribute(k);
      return g;
    });
    const merged = geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false);
    for (const g of geoms) if (g !== merged) g.dispose();
    if (!merged) continue; // layouts that cannot merge stay as they were
    const src = list[0], mesh = new THREE.Mesh(merged, src.material);
    mesh.name = `${name}_${src.material.name || 'mat'}${detail ? '_Detail' : ''}`; mesh.castShadow = src.castShadow; mesh.receiveShadow = src.receiveShadow; mesh.renderOrder = src.renderOrder;
    mesh.userData.detail = detail; mesh.userData.parts = list.length;
    for (const m of list) m.parent.remove(m);
    parent.add(mesh); out.push(mesh);
  }
  return out;
}

function flipWinding(g) {
  if (g.index) { const a = g.index.array; for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; } g.index.needsUpdate = true; return; }
  for (const attr of Object.values(g.attributes)) { const a = attr.array, n = attr.itemSize; for (let i = 0; i < attr.count; i += 3) for (let c = 0; c < n; c++) { const t = a[(i + 1) * n + c]; a[(i + 1) * n + c] = a[(i + 2) * n + c]; a[(i + 2) * n + c] = t; } attr.needsUpdate = true; }
}
const DETAIL_RADIUS = 0.13; // meters: parts smaller than this vanish first with distance
function radiusOf(m) { if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere(); const s = new THREE.Vector3(); m.getWorldScale(s); return m.geometry.boundingSphere.radius * Math.max(s.x, s.y, s.z); }
const meshesUnder = (root, stop) => { const out = []; (function walk(o) { for (const c of o.children) { if (stop(c) || !c.visible) continue; if (c.isMesh && !c.children.length) out.push(c); walk(c); } })(root); return out; }; // hidden things (trigger volumes) and meshes holding other objects stay as they are

// ---- one material for many plain parts: color, metalness, roughness (and glow) ride on each vertex ----
// kinds: 'std' (matte or metal parts), 'cc:<coat>:<coatRoughness>' (clearcoated paint-like parts), 'glow' (lamps)
const UBER = new Map();
export function uberMaterial(side = THREE.FrontSide, kind = 'std') {
  const key = side + '|' + kind; if (UBER.has(key)) return UBER.get(key);
  const cc = kind.startsWith('cc:') ? kind.split(':').map(Number) : null;
  const m = cc ? new THREE.MeshPhysicalMaterial({ vertexColors: true, side, clearcoat: cc[1], clearcoatRoughness: cc[2] }) : new THREE.MeshStandardMaterial({ vertexColors: true, side });
  m.name = 'Merged_' + kind;
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 mr;\nvarying vec2 vMR;' + (kind === 'glow' ? '\nattribute vec3 em;\nvarying vec3 vEm;' : ''))
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMR = mr;' + (kind === 'glow' ? '\nvEm = em;' : ''));
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vMR;' + (kind === 'glow' ? '\nvarying vec3 vEm;' : ''))
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vMR.x;').replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vMR.y;');
    if (kind === 'glow') sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = vEm;');
  };
  m.customProgramCacheKey = () => 'merged-' + kind;
  UBER.set(key, m); return m;
}
// which shared material a part can use: none (textures, transparency) or one of the kinds above
function kindOf(m) {
  if (!m || Array.isArray(m) || !(m.type === 'MeshStandardMaterial' || m.type === 'MeshPhysicalMaterial')) return null;
  if (m.map || m.normalMap || m.roughnessMap || m.metalnessMap || m.aoMap || m.emissiveMap || m.alphaMap || m.bumpMap || m.envMap || m.lightMap || m.displacementMap) return null;
  if (m.transparent || m.opacity < 1 || m.alphaTest > 0 || m.vertexColors || m.wireframe || m.flatShading || m.envMapIntensity !== 1) return null;
  const glow = (m.emissive.r + m.emissive.g + m.emissive.b) * m.emissiveIntensity > 0;
  if (m.type === 'MeshPhysicalMaterial') {
    if (m.transmission > 0 || m.sheen > 0 || m.iridescence > 0 || m.anisotropy > 0 || m.specularIntensity !== 1 || m.ior !== 1.5 || m.dispersion > 0 || m.clearcoatMap || m.clearcoatNormalMap || m.clearcoatRoughnessMap) return null;
    if (m.clearcoat > 0) return glow ? null : `cc:${m.clearcoat.toFixed(2)}:${m.clearcoatRoughness.toFixed(2)}`;
  }
  return glow ? 'glow' : 'std';
}
// the meshes directly under `parent` with plain materials become one mesh per (side, detail, shadow flags)
function mergePlain(parent, meshes = parent.children) {
  const groups = new Map();
  for (const m of meshes) {
    const kind = m.isMesh && !m.isInstancedMesh && m.visible && m.geometry.attributes.normal ? kindOf(m.material) : null; if (!kind) continue;
    const k = [m.material.side, kind, !!m.userData.detail, m.castShadow, m.receiveShadow, m.renderOrder].join('#');
    if (!groups.has(k)) groups.set(k, { list: [], kind }); groups.get(k).list.push(m);
  }
  const out = [], rel = new THREE.Matrix4(), inv = new THREE.Matrix4().copy(parent.matrixWorld).invert();
  for (const { list, kind } of groups.values()) {
    if (list.length < 2) continue;
    const geoms = list.map(m => {
      const src = m.geometry, g = new THREE.BufferGeometry(); g.setAttribute('position', src.attributes.position.clone()); g.setAttribute('normal', src.attributes.normal.clone()); if (src.index) g.setIndex(src.index.clone());
      rel.multiplyMatrices(inv, m.matrixWorld); g.applyMatrix4(rel); if (rel.determinant() < 0) flipWinding(g);
      const n = g.attributes.position.count, col = new Float32Array(n * 3), mr = new Float32Array(n * 2), c = m.material.color;
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; mr[i * 2] = m.material.metalness; mr[i * 2 + 1] = m.material.roughness; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('mr', new THREE.BufferAttribute(mr, 2));
      if (kind === 'glow') { const em = new Float32Array(n * 3), e = m.material.emissive, k = m.material.emissiveIntensity; for (let i = 0; i < n; i++) { em[i * 3] = e.r * k; em[i * 3 + 1] = e.g * k; em[i * 3 + 2] = e.b * k; } g.setAttribute('em', new THREE.BufferAttribute(em, 3)); }
      return g;
    });
    const allIndexed = geoms.every(g => g.index), merged = mergeGeometries(allIndexed ? geoms : geoms.map(g => g.index ? g.toNonIndexed() : g), false);
    geoms.forEach(g => g.dispose()); if (!merged) continue;
    const src = list[0], mesh = new THREE.Mesh(merged, uberMaterial(src.material.side, kind));
    mesh.name = parent.name + '_Merged_' + kind.split(':')[0] + (src.userData.detail ? '_Detail' : ''); mesh.castShadow = src.castShadow; mesh.receiveShadow = src.receiveShadow; mesh.renderOrder = src.renderOrder; mesh.userData.detail = !!src.userData.detail;
    for (const m of list) m.parent.remove(m); parent.add(mesh); out.push(mesh);
  }
  return out;
}

// ---- the far version of a car: every part as one simplified mesh with per-vertex color ----
const avgColor = new Map();
function textureColor(tex) { // the average color of a texture, for parts that are drawn from one (the livery)
  if (!tex || !tex.image) return new THREE.Color(1, 1, 1);
  if (avgColor.has(tex.uuid)) return avgColor.get(tex.uuid);
  let c = new THREE.Color(0.5, 0.5, 0.5);
  try { const cv = document.createElement('canvas'); cv.width = cv.height = 8; const x = cv.getContext('2d'); x.drawImage(tex.image, 0, 0, 8, 8); const d = x.getImageData(0, 0, 8, 8).data; let r = 0, g = 0, b = 0; for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; } c = new THREE.Color().setRGB(r / 64 / 255, g / 64 / 255, b / 64 / 255, THREE.SRGBColorSpace); } catch (e) { }
  avgColor.set(tex.uuid, c); return c;
}
// read a texture's pixels once, then look up colors by texture coordinate (linear color, as vertex colors need)
const samplers = new Map();
function samplerOf(tex) {
  if (!tex || !tex.image) return null;
  if (samplers.has(tex.uuid)) return samplers.get(tex.uuid);
  let f = null;
  try {
    const img = tex.image, W = Math.min(512, img.width || 512), H = Math.min(512, img.height || 512), cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, W, H); const d = x.getImageData(0, 0, W, H).data, lin = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const c = i / 255; lin[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
    f = (u, v, out) => { u -= Math.floor(u); v -= Math.floor(v); const px = Math.min(W - 1, (u * W) | 0), py = Math.min(H - 1, ((tex.flipY ? 1 - v : v) * H) | 0), o = (py * W + px) * 4; out[0] = lin[d[o]]; out[1] = lin[d[o + 1]]; out[2] = lin[d[o + 2]]; };
  } catch (e) { f = null; }
  samplers.set(tex.uuid, f); return f;
}
function bakeColor(m) {
  const c = (m.color ? m.color.clone() : new THREE.Color(1, 1, 1));
  if (m.map) c.multiply(textureColor(m.map));
  if (m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) * (m.emissiveIntensity ?? 1) > 0.3) c.copy(m.emissive).multiplyScalar(Math.min(1, m.emissiveIntensity ?? 1));
  if (m.transparent || m.opacity < 1 || m.transmission > 0) c.multiplyScalar(0.3); // glass reads dark from afar
  return c;
}
export function buildFarCar(car, { ratio = 0.04, error = 0.03, name = 'LOD_Far', sloppy = true } = {}) {
  car.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(car.matrixWorld).invert(), rel = new THREE.Matrix4(), v = new THREE.Vector3();
  const pos = [], col = [], mr = [], idx = [];
  car.traverse(o => {
    if (!o.isMesh || o.isInstancedMesh || !o.geometry.attributes.position) return;
    for (let p = o; p && p !== car; p = p.parent) if (!p.visible || p.name === 'Boost_Flame' || p.name === 'Contact_Shadow' || /^LOD_/.test(p.name)) return;
    // lamps and glowing bits are a few pixels at this distance, and the coarse simplifier would smear their colors
    if (o.geometry.attributes.em || [].concat(o.material).some(m => m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) * (m.emissiveIntensity ?? 1) > 0.05)) return;
    const g = o.geometry, P = g.attributes.position, base = pos.length / 3, mats = [].concat(o.material);
    rel.multiplyMatrices(inv, o.matrixWorld); const flip = rel.determinant() < 0;
    const perVertexMr = g.attributes.mr, perVertexCol = g.attributes.color && o.material.vertexColors ? g.attributes.color : null;
    const c0 = bakeColor(mats[0]), sample = mats[0].map && g.attributes.uv ? samplerOf(mats[0].map) : null, UV = g.attributes.uv, tc = [0, 0, 0];
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(rel); pos.push(v.x, v.y, v.z);
      const em = g.attributes.em;
      if (em && em.getX(i) + em.getY(i) + em.getZ(i) > 0.3) col.push(Math.min(1, em.getX(i)), Math.min(1, em.getY(i)), Math.min(1, em.getZ(i)));
      else if (perVertexCol) col.push(perVertexCol.getX(i), perVertexCol.getY(i), perVertexCol.getZ(i));
      else if (sample) { sample(UV.getX(i), UV.getY(i), tc); const k = mats[0].color; col.push(tc[0] * k.r, tc[1] * k.g, tc[2] * k.b); } // the livery's own color at this point
      else col.push(c0.r, c0.g, c0.b);
      if (perVertexMr) mr.push(perVertexMr.getX(i), perVertexMr.getY(i)); else mr.push(mats[0].metalness ?? 0.2, mats[0].roughness ?? 0.6);
    }
    const I = g.index ? g.index.array : null, n = I ? I.length : P.count;
    for (let t = 0; t < n; t += 3) { const a = I ? I[t] : t, b = I ? I[t + 1] : t + 1, c = I ? I[t + 2] : t + 2; if (flip) idx.push(base + a, base + c, base + b); else idx.push(base + a, base + b, base + c); }
  });
  const P = new Float32Array(pos), remap = MeshoptSimplifier.generatePositionRemap(P, 3); // weld seams so the simplifier can collapse across them
  const I0 = new Uint32Array(idx.length); for (let i = 0; i < idx.length; i++) I0[i] = remap[idx[i]];
  const target = Math.max(300, Math.floor(I0.length * ratio / 3) * 3);
  // middle distance: regular simplification (keeps original vertices and their colors); far: 'sloppy' (ignores topology), fine past 50 m
  const [I1] = sloppy ? MeshoptSimplifier.simplifySloppy(I0, P, 3, null, target, error) : MeshoptSimplifier.simplify(I0, P, 3, target, error, ['Prune']); // kept vertices keep their exact colors
  // keep only the vertices still used
  const map = new Int32Array(P.length / 3).fill(-1), np = [], nc = [], nm = [], ni = new Uint32Array(I1.length);
  for (let i = 0; i < I1.length; i++) { const o = I1[i]; if (map[o] < 0) { map[o] = np.length / 3; np.push(P[o * 3], P[o * 3 + 1], P[o * 3 + 2]); nc.push(col[o * 3], col[o * 3 + 1], col[o * 3 + 2]); nm.push(mr[o * 2], mr[o * 2 + 1]); } ni[i] = map[o]; }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(np, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(nc, 3)); geo.setAttribute('mr', new THREE.Float32BufferAttribute(nm, 2));
  geo.setIndex(new THREE.BufferAttribute(ni, 1)); geo.computeVertexNormals(); geo.computeBoundingSphere();
  const far = new THREE.Mesh(geo, uberMaterial(THREE.DoubleSide)); far.name = name; // two-sided: sloppy simplification can leave open edges far.visible = false; far.castShadow = true;
  far.userData.tris = ni.length / 3; far.userData.fromTris = I0.length / 3;
  car.add(far); return far;
}

// one play car: body merged by material, wheels merged per moving part; returns the detail meshes to switch by distance
export function optimizeCar(car) {
  car.updateMatrixWorld(true);
  const keepApart = o => /^Wheel_[FR][LR]$/.test(o.name) || o.name === 'Boost_Flame' || o.name === 'Contact_Shadow' || /^LOD_/.test(o.name) || o.isLine || o.isLineSegments; // the nozzles' meshes merge; their empty markers stay
  const before = countMeshes(car);
  const isDetail = () => false; // near cars draw everything: splitting off details would double their draw calls (mid and far versions take over with distance)
  const details = [];
  const body = meshesUnder(car, keepApart);
  details.push(...mergeMeshes(body, car, { isDetail, name: 'Body' }).filter(m => m.userData.detail));
  car.traverse(o => {
    if (!/^Wheel_[FR][LR]$/.test(o.name)) return;
    const spin = o.getObjectByName(o.name + '_Spin');
    if (spin) details.push(...mergeMeshes(meshesUnder(spin, () => false), spin, { isDetail, name: o.name + '_Spin' }).filter(m => m.userData.detail));
    details.push(...mergeMeshes(meshesUnder(o, c => c === spin), o, { isDetail, name: o.name }).filter(m => m.userData.detail));
  });
  // then the plain parts of each moving piece share one material
  car.updateMatrixWorld(true);
  details.push(...mergePlain(car, meshesUnder(car, keepApart)).filter(m => m.userData.detail));
  car.traverse(o => {
    if (!/^Wheel_[FR][LR]$/.test(o.name)) return;
    const spin = o.getObjectByName(o.name + '_Spin');
    if (spin) details.push(...mergePlain(spin, meshesUnder(spin, () => false)).filter(m => m.userData.detail));
    details.push(...mergePlain(o, meshesUnder(o, c => c === spin)).filter(m => m.userData.detail));
  });
  const live = details.filter(m => m.parent); // detail meshes merged again are gone; keep the ones in the car
  const mid = buildFarCar(car, { ratio: 0.15, error: 0.012, name: 'LOD_Mid', sloppy: true }), far = buildFarCar(car, { ratio: 0.035, error: 0.03, name: 'LOD_Far' });
  return { details: live.concat(collect(car, m => m.userData.detail && !live.includes(m))), before, after: countMeshes(car, true), mid: { tris: mid.userData.tris }, far: { tris: far.userData.tris, fromTris: far.userData.fromTris } };
}
const collect = (root, f) => { const out = []; root.traverse(o => { if (o.isMesh && f(o)) out.push(o); }); return out; };
export function countMeshes(root, skipFar = false) { let n = 0, tris = 0; root.traverse(o => { if (o.isMesh && o.visible && !(skipFar && /^LOD_/.test(o.name))) { n++; const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3 * (o.isInstancedMesh ? o.count : 1); } }); return { meshes: n, tris: Math.round(tris) }; }

// the arena: everything static that is not animated by the game is merged by material
export function optimizeArena(map, keep) {
  const before = countMeshes(map);
  const stop = o => keep(o) || o.isInstancedMesh || o.isLight || o.isCamera;
  mergeMeshes(meshesUnder(map, stop), map, { name: 'Arena' });
  return { before, after: countMeshes(map) };
}

// ---- quality levels ----
export const QUALITY = {
  high: { label: 'High', pixelRatio: 2, shadows: true, midDist: 20, farDist: 50, maxAniso: 8 },
  medium: { label: 'Medium', pixelRatio: 1.5, shadows: true, midDist: 14, farDist: 36, maxAniso: 4 },
  low: { label: 'Low', pixelRatio: 1, shadows: false, midDist: 9, farDist: 24, maxAniso: 1 },
};
// a first guess for this device; the frame-time watcher below moves it down if frames run long
export function autoQuality() {
  const coarse = matchMedia('(pointer: coarse)').matches, mem = navigator.deviceMemory || 8, cores = navigator.hardwareConcurrency || 4;
  if (coarse && (mem <= 2 || cores <= 2)) return 'low'; // touch devices load the lighter map, so most can start at medium; slow frames still step it down
  if (coarse || mem <= 4) return 'medium';
  return 'high';
}
// watches frame times; after a few seconds of slow frames it asks for the next level down (once per level)
export class FrameWatch {
  constructor(onSlow, { budgetMs = 1000 / 50, window = 180 } = {}) { this.onSlow = onSlow; this.budget = budgetMs; this.win = window; this.t = []; this.cool = 0; }
  sample(dtMs) {
    if (this.cool > 0) { this.cool--; return; }
    this.t.push(dtMs); if (this.t.length < this.win) return;
    const sorted = [...this.t].sort((a, b) => a - b), median = sorted[this.t.length >> 1]; this.t = [];
    if (median > this.budget) { this.cool = this.win * 2; this.onSlow(median); }
  }
}

// ---- boost pads: 100-odd small meshes drawn as a handful of instanced meshes ----
// Each original part stays in the scene graph (hidden) so it keeps its place and any animation of its parents; the
// game toggles and scales a stand-in with the same visible/scale API, and sync() copies that into the instances.
export function instanceParts(meshes, parent) {
  const groups = new Map(), proxies = [];
  for (const m of meshes) { const k = m.geometry.uuid + '|' + m.material.uuid; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  const ims = [];
  for (const list of groups.values()) {
    const im = new THREE.InstancedMesh(list[0].geometry, list[0].material, list.length); im.name = (list[0].material.name || 'Part') + '_Instances';
    im.frustumCulled = false; im.castShadow = list[0].castShadow; im.receiveShadow = list[0].receiveShadow; parent.add(im); ims.push(im);
    list.forEach((m, i) => {
      const p = { mesh: m, im, i, shown: m.visible, s: 1, get visible() { return this.shown; }, set visible(v) { this.shown = v; }, scale: { setScalar: v => { p.s = v; } } };
      m.visible = false; m.userData.proxy = p; proxies.push(p);
    });
  }
  const M = new THREE.Matrix4(), S = new THREE.Matrix4(), Z = new THREE.Matrix4().makeScale(0, 0, 0), inv = new THREE.Matrix4();
  return {
    proxies, ims,
    sync() {
      parent.updateMatrixWorld(); inv.copy(parent.matrixWorld).invert();
      for (const p of proxies) {
        let shown = p.shown; for (let o = p.mesh.parent; o && shown; o = o.parent) if (!o.visible) shown = false;
        if (shown) M.multiplyMatrices(inv, p.mesh.matrixWorld).multiply(S.makeScale(p.s, p.s, p.s)); else M.copy(Z);
        p.im.setMatrixAt(p.i, M);
      }
      for (const im of ims) { im.instanceMatrix.needsUpdate = true; }
    },
  };
}

// ---- fewer triangles in far scenery (the trees around the stadium): same vertices, fewer of them ----
export function simplifyGeometry(geo, ratio = 0.35, error = 0.05) {
  const g = geo.index ? geo : mergeVerticesSimple(geo);
  const P = g.attributes.position.array, I = new Uint32Array(g.index.array);
  const [out] = MeshoptSimplifier.simplify(I, P instanceof Float32Array ? P : new Float32Array(P), 3, Math.max(36, Math.floor(I.length * ratio / 3) * 3), error, []);
  const res = g.clone(); res.setIndex(new THREE.BufferAttribute(out, 1)); res.userData.fromTris = I.length / 3; res.userData.tris = out.length / 3;
  return res;
}
function mergeVerticesSimple(geo) { const g = geo.clone(); const n = g.attributes.position.count, idx = new Uint32Array(n); for (let i = 0; i < n; i++) idx[i] = i; g.setIndex(new THREE.BufferAttribute(idx, 1)); return g; }
