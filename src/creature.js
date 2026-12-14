// The creature: an original little axolotl-like lily sprite.
// Body = smooth signed-distance model (cm units) polygonised with surface nets at load time,
// skinned to a small skeleton. Eyes, lids and feathery glowing gills are separate meshes
// parented to the head bone; a translucent rippling fin runs along the back and tail.
import * as THREE from 'three';
import { GLSL_NOISE, rng, clamp, lerp } from './util.js';
import { withOcclusion, OCC_GLSL, occUniforms } from './occlusion.js';
import { shared } from './lily.js';

const CM = 0.01;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const C = (h) => new THREE.Color(h);

const PALETTES = [
  { base: '#9aa4ff', dorsal: '#5d49d4', belly: '#f6def6', speck: '#2f1a6e', glow: '#8ff1ff', gillA: '#ff4fa8', gillB: '#ffe3f3', rim: '#c9b8ff' },
  { base: '#c4a2ff', dorsal: '#7f45c9', belly: '#ffe2ee', speck: '#41145c', glow: '#ffb8f2', gillA: '#ff4f86', gillB: '#ffe6ef', rim: '#e6c4ff' },
  { base: '#90d2ff', dorsal: '#4672dc', belly: '#e9f6ff', speck: '#1b2f70', glow: '#b6fff0', gillA: '#ff6fc2', gillB: '#fff0fb', rim: '#bfe6ff' },
];

function smin(a, b, k) { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; }
function sdE(x, y, z, cx, cy, cz, rx, ry, rz) {
  const px = (x - cx) / rx, py = (y - cy) / ry, pz = (z - cz) / rz;
  const k0 = Math.sqrt(px * px + py * py + pz * pz);
  const qx = px / rx, qy = py / ry, qz = pz / rz;
  const k1 = Math.sqrt(qx * qx + qy * qy + qz * qz) + 1e-9;
  return (k0 * (k0 - 1)) / k1;
}
function capT(x, y, z, ax, ay, az, bx, by, bz, r1, r2) {
  const bax = bx - ax, bay = by - ay, baz = bz - az, pax = x - ax, pay = y - ay, paz = z - az;
  const t = clamp((pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz));
  const dx = pax - bax * t, dy = pay - bay * t, dz = paz - baz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - lerp(r1, r2, t);
}

function makeSDF(P) {
  const hw = P.hw, te = P.tailEnd;
  return (x, y, z) => {
    const ax = Math.abs(x);
    let d = sdE(x, y, z, 0, 2.1, 4.2, hw, 1.42, 1.9);
    d = smin(d, sdE(x, y, z, 0, 1.94, 5.32, hw * 0.74, 1.0, 1.08), 0.6);
    d = smin(d, sdE(ax, y, z, hw * 0.83, 2.12, 3.35, 0.55, 0.62, 0.6), 0.45);
    d = smin(d, sdE(x, y, z, 0, 1.78, 1.2, 1.42, 1.2, 2.6), 0.95);
    d = smin(d, sdE(x, y, z, 0, 1.6, -1.8, 1.22, 1.1, 1.6), 0.8);
    d = smin(d, capT(x / 0.62, y, z, 0, 1.6, -2.4, 0, 1.42, -te, 1.05, 0.14) * 0.62, 0.6);
    let fl = capT(ax, y, z, 1.05, 1.3, 2.4, 2.0, 0.82, 2.75, 0.55, 0.44);
    fl = smin(fl, capT(ax, y, z, 2.0, 0.82, 2.75, 2.25, 0.34, 3.05, 0.44, 0.36), 0.25);
    fl = smin(fl, sdE(ax, y, z, 2.32, 0.27, 3.22, 0.52, 0.24, 0.56), 0.2);
    d = smin(d, fl, 0.45);
    let bl = capT(ax, y, z, 1.0, 1.2, -1.6, 1.95, 0.82, -1.45, 0.6, 0.47);
    bl = smin(bl, capT(ax, y, z, 1.95, 0.82, -1.45, 2.25, 0.32, -1.15, 0.47, 0.39), 0.25);
    bl = smin(bl, sdE(ax, y, z, 2.32, 0.26, -1.0, 0.54, 0.24, 0.6), 0.2);
    d = smin(d, bl, 0.45);
    return d;
  };
}

// Naive surface nets with Newton projection onto the surface and SDF-gradient normals.
function surfaceNets(f, b0, b1, cell) {
  const nx = Math.ceil((b1[0] - b0[0]) / cell) + 1, ny = Math.ceil((b1[1] - b0[1]) / cell) + 1, nz = Math.ceil((b1[2] - b0[2]) / cell) + 1;
  const F = new Float32Array(nx * ny * nz);
  let i = 0;
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) F[i++] = f(b0[0] + x * cell, b0[1] + y * cell, b0[2] + z * cell);
  const id = (x, y, z) => x + nx * (y + ny * z);
  const cx = nx - 1, cy = ny - 1, cz = nz - 1;
  const cid = (x, y, z) => x + cx * (y + cy * z);
  const cv = new Int32Array(cx * cy * cz).fill(-1);
  const pos = [];
  const CO = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const ED = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float32Array(8);
  for (let z = 0; z < cz; z++) for (let y = 0; y < cy; y++) for (let x = 0; x < cx; x++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) { v[c] = F[id(x + CO[c][0], y + CO[c][1], z + CO[c][2])]; if (v[c] < 0) mask |= 1 << c; }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of ED) {
      if ((v[a] < 0) === (v[b] < 0)) continue;
      const t = v[a] / (v[a] - v[b]);
      sx += CO[a][0] + (CO[b][0] - CO[a][0]) * t; sy += CO[a][1] + (CO[b][1] - CO[a][1]) * t; sz += CO[a][2] + (CO[b][2] - CO[a][2]) * t; n++;
    }
    cv[cid(x, y, z)] = pos.length / 3;
    pos.push(b0[0] + (x + sx / n) * cell, b0[1] + (y + sy / n) * cell, b0[2] + (z + sz / n) * cell);
  }
  const idx = [];
  const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d); };
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const p0 = F[id(x, y, z)] < 0;
    if (x < cx && y > 0 && z > 0 && y < cy && z < cz && p0 !== (F[id(x + 1, y, z)] < 0))
      quad(cv[cid(x, y - 1, z - 1)], cv[cid(x, y, z - 1)], cv[cid(x, y, z)], cv[cid(x, y - 1, z)], !p0);
    if (y < cy && z > 0 && x > 0 && z < cz && x < cx && p0 !== (F[id(x, y + 1, z)] < 0))
      quad(cv[cid(x - 1, y, z - 1)], cv[cid(x - 1, y, z)], cv[cid(x, y, z)], cv[cid(x, y, z - 1)], !p0);
    if (z < cz && x > 0 && y > 0 && x < cx && y < cy && p0 !== (F[id(x, y, z + 1)] < 0))
      quad(cv[cid(x - 1, y - 1, z)], cv[cid(x, y - 1, z)], cv[cid(x, y, z)], cv[cid(x - 1, y, z)], !p0);
  }
  // project onto the surface, normals from the gradient
  const h = cell * 0.2, nrm = new Float32Array(pos.length);
  const grad = (x, y, z, o) => { o[0] = f(x + h, y, z) - f(x - h, y, z); o[1] = f(x, y + h, z) - f(x, y - h, z); o[2] = f(x, y, z + h) - f(x, y, z - h); return o; };
  const g = [0, 0, 0];
  for (let k = 0; k < pos.length; k += 3) {
    for (let it = 0; it < 2; it++) {
      const d = f(pos[k], pos[k + 1], pos[k + 2]); grad(pos[k], pos[k + 1], pos[k + 2], g);
      const l2 = g[0] * g[0] + g[1] * g[1] + g[2] * g[2] + 1e-12, s = (d * 2 * h) / l2;
      pos[k] -= g[0] * s; pos[k + 1] -= g[1] * s; pos[k + 2] -= g[2] * s;
    }
    grad(pos[k], pos[k + 1], pos[k + 2], g);
    const l = Math.hypot(g[0], g[1], g[2]) + 1e-12;
    nrm[k] = g[0] / l; nrm[k + 1] = g[1] / l; nrm[k + 2] = g[2] / l;
  }
  return { pos: new Float32Array(pos), nrm, idx };
}

function taperedTube(pts, sides, r0, r1) {
  const curve = new THREE.CatmullRomCurve3(pts);
  const N = 14, P = [], Nn = [], I = [], fr = curve.computeFrenetFrames(N, false);
  for (let i = 0; i <= N; i++) {
    const t = i / N, c = curve.getPointAt(t), r = lerp(r0, r1, Math.pow(t, 0.8));
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * Math.PI * 2, n = V().addScaledVector(fr.normals[i], Math.cos(a)).addScaledVector(fr.binormals[i], Math.sin(a));
      P.push(c.x + n.x * r, c.y + n.y * r, c.z + n.z * r); Nn.push(n.x, n.y, n.z);
    }
  }
  for (let i = 0; i < N; i++) for (let j = 0; j < sides; j++) { const a = i * sides + j, b = i * sides + (j + 1) % sides; I.push(a, a + sides, b, b, a + sides, b + sides); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(Nn, 3)); g.setIndex(I);
  return { g, curve };
}

export class Creature {
  constructor(seed = 1) {
    const r = rng(seed * 9973 + 17);
    this.r = r;
    this.pal = PALETTES[seed % PALETTES.length];
    this.P = { hw: 2.05 + 0.25 * r(), tailEnd: 8.6 + 0.8 * r(), scale: (0.94 + 0.12 * r()) * 0.84 };
    this.personality = { curiosity: 0.45 + 0.55 * r(), energy: 0.4 + 0.6 * r(), shyness: 0.6 * r() };
    this.group = new THREE.Group();
    this.clip = new THREE.Plane(V(0, 1, 0), 10); // keeps everything visible until emergence moves it
    this.u = { glow: { value: 0.6 }, flare: { value: 0 } };
    this.sdf = makeSDF(this.P);
    this._buildBody();
    this._buildEyes();
    this._buildGills();
    this._buildFin();
    this.group.scale.setScalar(this.P.scale);
    this.group.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; o.castShadow = o === this.mesh || o === this.fin; } });
  }

  // first surface point along a ray from origin o in direction d (cm space)
  _surface(o, d) {
    let t = 0;
    for (let i = 0; i < 80; i++) { const p = V().copy(o).addScaledVector(d, t), s = this.sdf(p.x, p.y, p.z); if (s < 0.002) return p; t += Math.max(s, 0.01); }
    return V().copy(o).addScaledVector(d, t);
  }
  _normal(p) {
    const h = 0.01, f = this.sdf;
    return V(f(p.x + h, p.y, p.z) - f(p.x - h, p.y, p.z), f(p.x, p.y + h, p.z) - f(p.x, p.y - h, p.z), f(p.x, p.y, p.z + h) - f(p.x, p.y, p.z - h)).normalize();
  }
  _surfaceFrom(center, dir) { // march inward from outside
    const d = dir.clone().normalize(), o = center.clone().addScaledVector(d, 6);
    return this._surface(o, d.clone().negate());
  }

  _buildBody() {
    const pal = this.pal, te = this.P.tailEnd;
    const t0 = performance.now();
    const mesh = surfaceNets(this.sdf, [-3.2, -0.2, -te - 0.6], [3.2, 3.9, 7.0], 0.1);
    this.buildMs = performance.now() - t0;
    const nV = mesh.pos.length / 3;
    // skeleton (joint positions in cm, rest pose)
    const J = {
      pelvis: [0, 1.65, -1.2], spine: [0, 1.75, 0.4], chest: [0, 1.85, 1.9], head: [0, 1.95, 3.0],
      tail1: [0, 1.6, -2.6], tail2: [0, 1.55, -2.6 - (te - 2.6) * 0.27], tail3: [0, 1.5, -2.6 - (te - 2.6) * 0.53], tail4: [0, 1.45, -2.6 - (te - 2.6) * 0.77],
      FLu: [1.05, 1.3, 2.4], FLl: [2.0, 0.82, 2.75], FRu: [-1.05, 1.3, 2.4], FRl: [-2.0, 0.82, 2.75],
      BLu: [1.0, 1.2, -1.6], BLl: [1.95, 0.82, -1.45], BRu: [-1.0, 1.2, -1.6], BRl: [-1.95, 0.82, -1.45],
    };
    const ends = {
      pelvis: J.spine, spine: J.chest, chest: J.head, head: [0, 2.0, 6.3], tail1: J.tail2, tail2: J.tail3, tail3: J.tail4, tail4: [0, 1.42, -te],
      FLu: J.FLl, FLl: [2.32, 0.3, 3.2], FRu: J.FRl, FRl: [-2.32, 0.3, 3.2], BLu: J.BLl, BLl: [2.32, 0.28, -1.0], BRu: J.BRl, BRl: [-2.32, 0.28, -1.0],
    };
    const parent = { pelvis: 'root', spine: 'pelvis', chest: 'spine', head: 'chest', tail1: 'pelvis', tail2: 'tail1', tail3: 'tail2', tail4: 'tail3', FLu: 'chest', FLl: 'FLu', FRu: 'chest', FRl: 'FRu', BLu: 'pelvis', BLl: 'BLu', BRu: 'pelvis', BRl: 'BRu' };
    const sig = { pelvis: 1.3, spine: 1.3, chest: 1.25, head: 1.6, tail1: 0.95, tail2: 0.9, tail3: 0.85, tail4: 0.8, FLu: 0.55, FLl: 0.48, FRu: 0.55, FRl: 0.48, BLu: 0.58, BLl: 0.5, BRu: 0.58, BRl: 0.5 };
    const names = Object.keys(J);
    const bones = { root: new THREE.Bone() };
    const list = [bones.root];
    for (const n of names) { bones[n] = new THREE.Bone(); bones[n].name = n; list.push(bones[n]); }
    for (const n of names) {
      const p = parent[n], pj = p === 'root' ? [0, 0, 0] : J[p];
      bones[n].position.set((J[n][0] - pj[0]) * CM, (J[n][1] - pj[1]) * CM, (J[n][2] - pj[2]) * CM);
      bones[p].add(bones[n]);
    }
    // skin weights by distance to bone segments
    const si = new Uint16Array(nV * 4), sw = new Float32Array(nV * 4);
    const segD = (p, a, b) => capT(p[0], p[1], p[2], a[0], a[1], a[2], b[0], b[1], b[2], 0, 0);
    const w = new Float32Array(names.length);
    for (let k = 0; k < nV; k++) {
      const p = [mesh.pos[k * 3], mesh.pos[k * 3 + 1], mesh.pos[k * 3 + 2]];
      const limbMask = clamp((Math.abs(p[0]) - 0.75) / 0.5);
      names.forEach((n, j) => {
        const d = segD(p, J[n], ends[n]);
        let ww = Math.exp(-Math.pow(d / sig[n], 2));
        const isLimb = n.length === 3;
        if (isLimb) ww *= limbMask * (p[1] < 1.6 ? 1 : 0.2);
        else ww *= 1 - 0.85 * limbMask * (p[1] < 1.3 ? 1 : 0);
        w[j] = ww;
      });
      const order = [...w.keys()].sort((a, b) => w[b] - w[a]).slice(0, 4);
      let tot = 0; for (const j of order) tot += w[j];
      order.forEach((j, q) => { si[k * 4 + q] = j + 1; sw[k * 4 + q] = tot > 0 ? w[j] / tot : (q === 0 ? 1 : 0); });
      if (tot <= 0) si[k * 4] = names.indexOf('spine') + 1;
    }
    const g = new THREE.BufferGeometry();
    const P = new Float32Array(nV * 3); for (let k = 0; k < P.length; k++) P[k] = mesh.pos[k] * CM;
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(mesh.nrm, 3));
    g.setAttribute('aRest', new THREE.BufferAttribute(mesh.pos, 3));
    g.setAttribute('aRestN', new THREE.BufferAttribute(mesh.nrm.slice(), 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    g.setIndex(mesh.idx.length > 65535 * 3 ? mesh.idx : mesh.idx);
    this.vertexCount = nV;

    const u = this.u, pc = (k) => ({ value: C(pal[k]) });
    const uni = { uC1: pc('base'), uC2: pc('dorsal'), uC3: pc('belly'), uC4: pc('speck'), uGlowC: pc('glow'), uRimC: pc('rim'), uGlow: u.glow, uTime: shared.uTime, uKeyDir: shared.uKeyDir, uKeyCol: shared.uKeyCol, uTrans: { value: 0.3 } };
    this.skinUniforms = uni;
    const mat = withOcclusion(new THREE.MeshPhysicalMaterial({ roughness: 0.4, clearcoat: 0.5, clearcoatRoughness: 0.28, sheen: 0.45, sheenRoughness: 0.5, sheenColor: C(pal.rim), clippingPlanes: [this.clip] }), 'skin', (sh) => {
      Object.assign(sh.uniforms, uni);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aRest; attribute vec3 aRestN; varying vec3 vRest; varying vec3 vRestN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvRest = aRest; vRestN = aRestN;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\n' + GLSL_NOISE + 'varying vec3 vRest; varying vec3 vRestN; uniform vec3 uC1, uC2, uC3, uC4, uGlowC, uRimC, uKeyDir, uKeyCol; uniform float uGlow, uTime, uTrans; float gDots = 0.0; float gSpk = 0.0;\n')
        .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec3 p = vRest, n = normalize(vRestN);
          float dors = smoothstep(-0.15, 0.75, n.y), bel = smoothstep(0.1, -0.65, n.y);
          vec3 col = mix(uC1, uC2, dors * 0.85);
          col = mix(col, uC3, bel);
          col = mix(col, uC2 * 0.9, smoothstep(-2.6, -8.5, p.z) * 0.35);
          col *= 0.92 + 0.16 * fbm(p * 1.7);
          vec2 sp = cell3(p * 2.4 + 11.0);
          float spk = (1.0 - smoothstep(0.18 + 0.14 * sp.y, 0.3 + 0.14 * sp.y, sp.x)) * step(0.35, sp.y) * smoothstep(0.0, 0.5, dors) * smoothstep(4.6, 3.2, p.z);
          col = mix(col, uC4, spk * 0.75); gSpk = spk;
          // blush and smile
          vec3 q = vec3(abs(p.x), p.y, p.z);
          col = mix(col, vec3(1.0, 0.55, 0.72), (1.0 - smoothstep(0.0, 0.5, length(q - vec3(1.25, 1.85, 4.95)))) * 0.55);
          float my = 1.66 + 0.17 * pow(p.x / 1.15, 2.0);
          float mouth = (1.0 - smoothstep(0.03, 0.065, abs(p.y - my))) * (1.0 - smoothstep(1.0, 1.2, abs(p.x))) * smoothstep(0.15, 0.4, n.z) * step(4.8, p.z);
          col = mix(col, vec3(0.16, 0.06, 0.24), mouth);
          float nos = 1.0 - smoothstep(0.05, 0.09, length(q - vec3(0.34, 2.28, 6.3)));
          col = mix(col, uC2 * 0.5, nos * 0.8);
          // bioluminescent freckles along the flanks
          vec2 dc = cell3(p * 1.25 + 3.0);
          float flank = smoothstep(0.35, 0.75, abs(n.x)) * (1.0 - bel) * step(-7.8, p.z) * step(p.z, 4.0);
          gDots = (1.0 - smoothstep(0.1, 0.2, dc.x)) * step(0.45, dc.y) * flank;
          col = mix(col, uGlowC, gDots * 0.5);
          diffuseColor.rgb = col;
        }`)
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n\tnormal = bumpNormal(-vViewPosition, normal, vnoise(vRest * 9.0) * 0.6 + vnoise(vRest * 23.0) * 0.4 + gSpk * 0.4, 0.00006, faceDirection);')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float wave = 0.55 + 0.45 * sin(vRest.z * 0.9 + uTime * 2.2);
          totalEmissiveRadiance += uGlowC * gDots * wave * uGlow * 2.4;
          vec3 Vv = normalize(vViewPosition);
          float fr = pow(1.0 - clamp(abs(dot(normal, Vv)), 0.0, 1.0), 3.0);
          totalEmissiveRadiance += uRimC * fr * (0.18 + 0.25 * uGlow);
        }`)
        .replace('#include <opaque_fragment>', `{
          vec3 Lk = normalize((viewMatrix * vec4(uKeyDir, 0.0)).xyz); vec3 Vv = normalize(vViewPosition);
          float back = clamp(dot(-normal, Lk), 0.0, 1.0); float fwd = pow(clamp(dot(Vv, -Lk), 0.0, 1.0), 3.0);
          outgoingLight += diffuseColor.rgb * uKeyCol * (back * 0.3 + fwd * 0.4) * uTrans;
        }
        #include <opaque_fragment>`);
    });
    this.skinMat = mat;
    const sk = new THREE.SkinnedMesh(g, mat);
    sk.add(bones.root);
    bones.root.updateMatrixWorld(true);
    sk.bind(new THREE.Skeleton(list));
    sk.castShadow = true; sk.receiveShadow = true;
    this.group.add(sk);
    this.mesh = sk; this.bones = bones; this.J = J; this.boneNames = names;
  }

  _buildEyes() {
    const pal = this.pal;
    const headJ = V(...this.J.head);
    const er = 0.64;
    const eyeMat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#06040c'), roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.04, clippingPlanes: [this.clip] }), 'eye', (sh) => {
      Object.assign(sh.uniforms, { uIris: { value: C(pal.glow).lerp(C(pal.dorsal), 0.45) }, uGlow: this.u.glow });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vEyeN;').replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvEyeN = normalize(position);');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vEyeN; uniform vec3 uIris; uniform float uGlow; float gSpark = 0.0;\n')
        .replace('#include <color_fragment>', `#include <color_fragment>
        { float c = vEyeN.z; float ang = atan(vEyeN.y, vEyeN.x);
          float iris = smoothstep(0.5, 0.58, c) * (1.0 - smoothstep(0.79, 0.83, c));
          float low = smoothstep(0.1, -0.75, vEyeN.y);
          vec3 col = vec3(0.02, 0.012, 0.04);
          col = mix(col, uIris * (0.35 + 0.75 * low + 0.06 * sin(ang * 18.0)), iris);
          diffuseColor.rgb = col; }`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        { float c = vEyeN.z; float iris = smoothstep(0.5, 0.58, c) * (1.0 - smoothstep(0.79, 0.83, c));
          float low = smoothstep(0.1, -0.75, vEyeN.y);
          totalEmissiveRadiance += uIris * iris * (0.12 + 0.35 * low) * (0.6 + 0.6 * uGlow);
          float sp = dot(normal, normalize(vec3(-0.36, 0.46, 0.81)));
          float sp2 = dot(normal, normalize(vec3(0.34, -0.22, 0.91)));
          totalEmissiveRadiance += vec3(1.0) * (smoothstep(0.968, 0.98, sp) * 2.4 + smoothstep(0.994, 0.997, sp2) * 1.4); }`);
    });
    const lidMat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C(pal.dorsal).lerp(C(pal.base), 0.35), roughness: 0.45, sheen: 0.5, sheenColor: C(pal.rim), clearcoat: 0.4, clippingPlanes: [this.clip] }), 'lid');
    this.eyeMats = [eyeMat, lidMat];
    const ball = new THREE.SphereGeometry(er * CM, 28, 20);
    const upper = new THREE.SphereGeometry(er * 1.08 * CM, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    const lower = new THREE.SphereGeometry(er * 1.06 * CM, 24, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
    this.eyes = [];
    for (const sx of [1, -1]) {
      const dir = V(0.6 * sx, 0.24, 0.78).normalize();
      const sp = this._surfaceFrom(V(0, 2.1, 4.3), dir);
      const n = this._normal(sp);
      const c = sp.clone().addScaledVector(n, -er * 0.42);
      const socket = new THREE.Group();
      socket.position.copy(c).sub(headJ).multiplyScalar(CM);
      // socket faces forward-outward slightly; lids rotate about its X axis
      socket.lookAt(socket.position.clone().add(V(0.25 * sx, 0.1, 1)));
      const eye = new THREE.Mesh(ball, eyeMat);
      const up = new THREE.Mesh(upper, lidMat), lo = new THREE.Mesh(lower, lidMat);
      socket.add(eye); socket.add(up); socket.add(lo);
      this.bones.head.add(socket);
      this.eyes.push({ socket, eye, up, lo, side: sx });
    }
    this.setLids(0, 0);
  }

  // blink 0 = open, 1 = closed; squint 0..1 (happy) raises the lower lid
  setLids(blink, squint) {
    for (const e of this.eyes) {
      e.up.rotation.x = lerp(-1.3, Math.PI / 2 + 0.05, blink);
      e.lo.rotation.x = lerp(0.95, -0.32, Math.max(squint, blink * 0.35));
    }
  }

  _buildGills() {
    const pal = this.pal, headJ = V(...this.J.head);
    const stalkMat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C(pal.gillA), roughness: 0.4, sheen: 0.6, sheenColor: C(pal.gillB), emissive: C(pal.gillA), emissiveIntensity: 0.35, clippingPlanes: [this.clip] }), 'gill');
    this.gillMat = stalkMat;
    const filUni = Object.assign({ uA: { value: C(pal.gillA) }, uB: { value: C(pal.gillB) }, uGlow: this.u.glow, uFlare: this.u.flare, uTime: shared.uTime }, occUniforms());
    this.filMat = new THREE.ShaderMaterial({
      uniforms: filUni, transparent: true, depthWrite: false, side: THREE.DoubleSide, clipping: true, clippingPlanes: [this.clip],
      vertexShader: /* glsl */`
        #include <common>
        #include <clipping_planes_pars_vertex>
        attribute vec3 aDir; attribute vec4 aHair; uniform vec4 uOccVP; uniform float uTime, uFlare;
        varying float vT; varying float vA; varying float vOccZ;
        void main(){
          float t = aHair.w, len = aHair.x * (1.0 + 0.25 * uFlare);
          vec3 d = normalize(aDir + vec3(0.0, -0.35 * t, 0.0));
          vec3 pos = position + d * len * t + vec3(0.0, 0.0, 0.0006 * sin(uTime * 4.0 + aHair.y * 20.0) * t);
          vec4 mv = modelViewMatrix * vec4(pos, 1.0);
          vec3 dv = normalize(mat3(modelViewMatrix) * d);
          vec3 sd = normalize(cross(dv, normalize(mv.xyz)) + vec3(1e-7));
          float px = 2.0 / (projectionMatrix[1][1] * (uOccVP.w > 2.0 ? uOccVP.w : 1000.0));
          float ww = 0.00019 * (1.0 - 0.7 * t);
          float w = max(ww, px * (-mv.z) * 0.8);
          vA = clamp(ww / w, 0.0, 1.0);
          mv.xyz += sd * w * aHair.z;
          vT = t; vOccZ = -mv.z;
          vec4 mvPosition = mv;
          #include <clipping_planes_vertex>
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: OCC_GLSL + /* glsl */`
        #include <clipping_planes_pars_fragment>
        uniform vec3 uA, uB; uniform float uGlow, uFlare; varying float vT; varying float vA; varying float vOccZ;
        void main(){
          #include <clipping_planes_fragment>
          float a = vA * (1.0 - smoothstep(0.65, 1.0, vT)) * (0.55 + 0.25 * uGlow) * occVis(vOccZ);
          if (a < 0.004) discard;
          gl_FragColor = vec4(mix(uA, uB, smoothstep(0.25, 1.0, vT)) * (0.8 + 0.3 * uGlow + 0.35 * uFlare), a);
          #include <colorspace_fragment>
        }`,
    });
    this.gills = [];
    const r = this.r;
    const specs = [[0.62, -0.42, 1.75], [0.08, -0.52, 2.0], [-0.42, -0.4, 1.6]];
    for (const sx of [1, -1]) specs.forEach(([up, back, len], gi) => {
      const dir = V(sx, up, back).normalize();
      const sp = this._surfaceFrom(V(0, 2.05, 3.6), dir);
      const L = len * (0.92 + 0.16 * r());
      // stalk in gill space: +Y outward along the gill, curving back (-Z) and slightly up
      const pts = [V(0, 0, 0), V(0, 0.45 * L, -0.08 * L), V(0, 0.8 * L, -0.24 * L), V(0, L, -0.42 * L)].map((p) => p.multiplyScalar(CM));
      const { g: sg, curve } = taperedTube(pts, 7, 0.15 * CM, 0.045 * CM);
      const stalk = new THREE.Mesh(sg, stalkMat);
      // filaments along the stalk
      const NF = 40, SEG = 3, per = (SEG + 1) * 2;
      const P = new Float32Array(NF * per * 3), D = new Float32Array(NF * per * 3), Hh = new Float32Array(NF * per * 4), I = [];
      for (let f = 0; f < NF; f++) {
        const t = 0.12 + 0.86 * (f / (NF - 1)), c = curve.getPointAt(t), tg = curve.getTangentAt(t);
        const side = f % 2 ? 1 : -1;
        const out = V().crossVectors(tg, V(0, 0, 1)).normalize().multiplyScalar(side).add(V(0, 0, -0.35)).addScaledVector(tg, 0.45 + 0.3 * r()).normalize();
        const flen = (0.14 + 0.3 * Math.pow(Math.sin(t * Math.PI), 0.7)) * CM * (0.7 + 0.6 * r());
        for (let s = 0; s <= SEG; s++) for (let q = 0; q < 2; q++) {
          const k = f * per + s * 2 + q;
          P.set([c.x, c.y, c.z], k * 3); D.set([out.x, out.y, out.z], k * 3);
          Hh.set([flen, r(), q ? 1 : -1, s / SEG], k * 4);
        }
        for (let s = 0; s < SEG; s++) { const k = f * per + s * 2; I.push(k, k + 1, k + 3, k, k + 3, k + 2); }
      }
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.BufferAttribute(P, 3)); fg.setAttribute('aDir', new THREE.BufferAttribute(D, 3)); fg.setAttribute('aHair', new THREE.BufferAttribute(Hh, 4)); fg.setIndex(I);
      const fil = new THREE.Mesh(fg, this.filMat); fil.renderOrder = 2;
      const gill = new THREE.Group();
      gill.position.copy(sp).sub(headJ).multiplyScalar(CM);
      // orient: local +Y along dir, local -Z toward the creature's back
      const Y = dir.clone(), Zb = V(0, 0, 1).addScaledVector(Y, -Y.z).normalize(), X = V().crossVectors(Y, Zb).normalize();
      gill.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, V().crossVectors(X, Y)));
      gill.add(stalk); gill.add(fil);
      this.bones.head.add(gill);
      this.gills.push({ g: gill, rest: gill.quaternion.clone(), side: sx, idx: gi, ax: 0, vx: 0, az: 0, vz: 0, phase: r() * 10 });
    });
  }

  _buildFin() {
    // dorsal ridge + tail fin, skinned to the same skeleton
    const te = this.P.tailEnd, f = this.sdf, N = 64;
    const cols = [];
    for (let i = 0; i <= N; i++) {
      const z = lerp(2.4, -te + 0.15, i / N);
      let yT = 4.5; while (yT > 0 && f(0, yT, z) > 0) yT -= 0.02;
      const dorsalH = z > -1.8 ? 0.16 * clamp((2.4 - z) / 1.5) : lerp(0.16, 0.72, clamp((-1.8 - z) / 3.2)) * (1 - Math.pow(clamp((-te * 0.75 - z) / (te * 0.25)), 2) * 0.85);
      cols.push({ z, y: yT - 0.06, h: Math.max(0.02, dorsalH), s: i / N, top: true });
    }
    for (let i = 0; i <= N / 2; i++) {
      const z = lerp(-3.0, -te + 0.15, i / (N / 2));
      let yB = -0.5; while (yB < 3 && f(0, yB, z) > 0) yB += 0.02;
      const h = 0.5 * Math.sin(Math.PI * clamp((-3.0 - z) / (te - 3.0))) + 0.04;
      cols.push({ z, y: yB + 0.06, h, s: i / (N / 2), top: false });
    }
    const P = [], UV = [], SI = [], SW = [], I = [];
    const J = this.J, names = this.boneNames;
    const chain = ['pelvis', 'spine', 'chest', 'tail1', 'tail2', 'tail3', 'tail4'];
    const weightsAt = (z) => {
      const w = chain.map((n) => Math.exp(-Math.pow((z - J[n][2]) / 1.1, 2)) * (n === 'chest' && z < 1.5 ? 0.3 : 1));
      const order = [0, 1, 2, 3, 4, 5, 6].sort((a, b) => w[b] - w[a]).slice(0, 4);
      const tot = order.reduce((s, j) => s + w[j], 0) || 1;
      return order.map((j) => [names.indexOf(chain[j]) + 1, w[j] / tot]);
    };
    const addStrip = (arr) => {
      const base = P.length / 3;
      arr.forEach((c) => {
        for (let r = 0; r < 3; r++) {
          const fr = r / 2, y = c.top ? c.y + c.h * fr : c.y - c.h * fr;
          P.push(0, y * CM, c.z * CM); UV.push(c.s, fr);
          const ws = weightsAt(c.z);
          for (let q = 0; q < 4; q++) { SI.push(ws[q] ? ws[q][0] : 0); SW.push(ws[q] ? ws[q][1] : 0); }
        }
      });
      for (let i = 0; i < arr.length - 1; i++) for (let r = 0; r < 2; r++) {
        const a = base + i * 3 + r, b = a + 1, c = a + 3, d = c + 1;
        I.push(a, c, b, b, c, d);
      }
    };
    addStrip(cols.filter((c) => c.top)); addStrip(cols.filter((c) => !c.top));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aFin', new THREE.Float32BufferAttribute(UV, 2));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4)); g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(SW, 4));
    g.setIndex(I); g.computeVertexNormals();
    const pal = this.pal;
    const mat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C(pal.base).lerp(C('#ffffff'), 0.25), roughness: 0.35, transparent: true, side: THREE.DoubleSide, depthWrite: false, clearcoat: 0.6, clippingPlanes: [this.clip] }), 'fin', (sh) => {
      Object.assign(sh.uniforms, { uTime: shared.uTime, uGlow: this.u.glow, uEdge: { value: C(pal.gillB) }, uGC: { value: C(pal.glow) } });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aFin; varying vec2 vFin; uniform float uTime;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvFin = aFin; transformed.x += 0.0012 * aFin.y * sin(aFin.x * 18.0 - uTime * 5.0);');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vFin; uniform float uTime, uGlow; uniform vec3 uEdge, uGC;\n')
        .replace('#include <color_fragment>', `#include <color_fragment>
          { float ray = 1.0 - smoothstep(0.0, 0.18, abs(fract(vFin.x * 46.0) - 0.5));
            diffuseColor.rgb = mix(diffuseColor.rgb, uEdge, smoothstep(0.5, 1.0, vFin.y) * 0.6);
            diffuseColor.a = (0.28 + 0.4 * smoothstep(0.55, 1.0, vFin.y) + ray * 0.18) * (1.0 - smoothstep(0.96, 1.0, vFin.x) * 0.5); }`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += uGC * smoothstep(0.75, 1.0, vFin.y) * (0.25 + 0.35 * uGlow) * (0.6 + 0.4 * sin(vFin.x * 20.0 - uTime * 3.0));`);
    }, 'alpha');
    this.finMat = mat;
    const fin = new THREE.SkinnedMesh(g, mat);
    fin.bind(this.mesh.skeleton, this.mesh.bindMatrix);
    fin.renderOrder = 1;
    this.group.add(fin);
    this.fin = fin;
  }

  // emergence clipping: hide everything below world-space plane (normal up, through point)
  setClip(point, normal) { if (point) this.clip.setFromNormalAndCoplanarPoint(normal, point); else this.clip.set(V(0, 1, 0), 1e3); }

  // world-root-space spheres for tap tests
  proxies() {
    const out = [], hp = V(), bp = V();
    this.bones.head.getWorldPosition(hp); this.bones.spine.getWorldPosition(bp);
    out.push({ c: hp, r: 0.03 * this.P.scale }, { c: bp, r: 0.028 * this.P.scale });
    return out;
  }
}
