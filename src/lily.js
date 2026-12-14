// Procedural Stargazer-style lilies.
// Petals and leaves are curved sheets evaluated in the vertex shader from (u, v), so blooming,
// wind and shivers are continuous deformations; the glowing edge fibres are evaluated on the
// same petal surface so they stay attached to the edges at every stage of the bloom.
import * as THREE from 'three';
import { GLSL_NOISE, rng, clamp, lerp, smooth, seg, noise1 } from './util.js';
import { withOcclusion, OCC_GLSL, occUniforms } from './occlusion.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const C = (hex) => new THREE.Color(hex);

export const shared = {
  uTime: { value: 0 },
  uKeyDir: { value: V(0.35, 1, 0.45).normalize() },
  uKeyCol: { value: C('#ffffff') },
  uGlow: { value: 1 },
};

const PETAL_GLSL = /* glsl */`
uniform float uTime;
attribute vec4 aShape;
attribute vec4 aState;
float pHW(float v, float W){
  v = clamp(v, 0.0, 1.0);
  float s = sin(3.14159265 * pow(v, 0.78));
  return W * (0.16 * (1.0 - v) + 0.84 * pow(max(s, 0.0), 0.9));
}
float pTheta(float v, float be, float rec, float flut){
  float thB = 0.30 * (1.0 - v) - 0.58 * v * v;
  float thO = 0.92 + rec * pow(v, 1.6);
  return mix(thB, thO, be) + flut * v * v;
}
vec3 petalPos(float u, float v, vec4 sh, vec4 st){
  float L = sh.x, W = sh.y, inner = sh.z, seed = sh.w;
  float b = clamp(st.x, 0.0, 1.0);
  float be = b * b * (3.0 - 2.0 * b);
  float flut = st.z * (0.07 * sin(uTime * 2.1 + st.y) + 0.04 * sin(uTime * 3.3 + st.y * 1.7)) + st.w * 0.22 * sin(uTime * 23.0 + st.y);
  float rec = 1.42 + 0.22 * inner + 0.3 * (seed - 0.5);
  vec2 c = vec2(0.0);
  float dv = v / 10.0;
  for (int i = 0; i < 10; i++) {
    float t = pTheta((float(i) + 0.5) * dv, be, rec, flut);
    c += vec2(cos(t), sin(t)) * (L * dv);
  }
  float th = pTheta(v, be, rec, flut);
  vec3 nab = vec3(0.0, -sin(th), cos(th));
  float r0 = 0.0015 + 0.0012 * be;
  float zc = (r0 + c.y) * (1.0 - 0.13 * inner * (1.0 - be));
  float hw = pHW(v, W) * mix(0.62, 1.0, be);
  float x = u * hw;
  float k = mix(1.0 / max(zc, 0.0012), 7.0, be);
  float lat = sin(x * k) / k;
  float inw = (1.0 - cos(x * k)) / k;
  float au = abs(u);
  float off = be * 0.0011 * sin(v * 17.0 + seed * 6.283 + sign(u) * 1.3) * au * au
            - be * 0.0026 * au * au * au * smoothstep(0.25, 1.0, v)
            - be * 0.0010 * exp(-u * u / 0.04) * pow(1.0 - v, 1.3)
            + (1.0 - be) * 0.025 * zc * u;
  return vec3(lat, c.x, zc) - nab * (inw + off);
}
`;

const LEAF_GLSL = /* glsl */`
uniform float uTime;
attribute vec4 aLeaf;
attribute vec4 aLeafSt;
float lTheta(float v, float dr, float wob){ return dr * pow(v, 1.4) + wob * v * v; }
vec3 leafPos(float u, float v, vec4 lf, vec4 st){
  float L = lf.x, W = lf.y, fold = lf.w;
  float open = clamp(st.x, 0.0, 1.0);
  float dr = lf.z * mix(0.25, 1.0, open);
  float wob = st.w * (0.06 * sin(uTime * 1.7 + st.y) + 0.035 * sin(uTime * 2.9 + st.y * 2.3)) + st.z * 0.3 * sin(uTime * 17.0 + st.y);
  vec2 c = vec2(0.0); float dv = v / 8.0;
  for (int i = 0; i < 8; i++) { float t = lTheta((float(i) + 0.5) * dv, dr, wob); c += vec2(cos(t), -sin(t)) * (L * dv); }
  float th = lTheta(v, dr, wob);
  vec3 nup = vec3(0.0, sin(th), cos(th));
  float hw = W * pow(max(sin(3.14159265 * pow(clamp(v, 0.0, 1.0), 0.62)), 0.0), 1.05);
  float x = u * hw;
  float k = mix(1.0 / max(hw * 0.4, 0.0006), 0.5, open);
  float lat = sin(x * k) / k;
  float up = (1.0 - cos(x * k)) / k + fold * abs(x) * open + 0.0006 * sin(v * 9.0 + st.y) * u * u * open;
  return vec3(lat, c.x, c.y) + nup * up;
}
`;

// Shared fragment helpers: thin-surface translucency toward the key light.
const TRANSLUCENT = /* glsl */`
{
  vec3 Lk = normalize((viewMatrix * vec4(uKeyDir, 0.0)).xyz);
  vec3 Vv = normalize(vViewPosition);
  float back = clamp(dot(-normal, Lk), 0.0, 1.0);
  float fwd = pow(clamp(dot(Vv, -Lk), 0.0, 1.0), 3.0);
  outgoingLight += diffuseColor.rgb * uKeyCol * (back * 0.55 + fwd * 0.35) * uTrans;
}
#include <opaque_fragment>`;

function gridGeometry(NU, NV, vMax, winding) {
  const pos = new Float32Array(NU * NV * 3), uv = new Float32Array(NU * NV * 2), idx = [];
  for (let j = 0; j < NV; j++) {
    const v = vMax * Math.pow(j / (NV - 1), 0.92);
    for (let i = 0; i < NU; i++) { const k = j * NU + i; uv[k * 2] = -1 + 2 * i / (NU - 1); uv[k * 2 + 1] = v; }
  }
  for (let j = 0; j < NV - 1; j++) for (let i = 0; i < NU - 1; i++) {
    const a = j * NU + i, b = a + 1, c = a + NU + 1, d = a + NU;
    if (winding === 'petal') idx.push(a, d, c, a, c, b); else idx.push(a, b, c, a, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(V(), 0.1);
  return g;
}

// Fibres: per petal, ~110 hairs, each a 4-segment ribbon billboarded in the vertex shader.
function fibreGeometry(r) {
  const H = 110, SEG = 4, per = (SEG + 1) * 2;
  const root = new Float32Array(H * per * 2), hair = new Float32Array(H * per * 4), rnd = new Float32Array(H * per * 2);
  const idx = [];
  for (let h = 0; h < H; h++) {
    let u, v, len;
    if (h < H * 0.86) { u = (r() < 0.5 ? -1 : 1) * (0.9 + 0.1 * r()); v = 0.05 + 0.92 * Math.pow(r(), 0.85); len = 0.0022 + 0.0055 * Math.pow(r(), 1.6); }
    else { u = (r() - 0.5) * 1.1; v = 0.9 + 0.08 * r(); len = 0.002 + 0.004 * r(); }
    const curl = (r() - 0.5) * 0.5, a = r(), b = r();
    for (let s = 0; s <= SEG; s++) for (let side = 0; side < 2; side++) {
      const k = h * per + s * 2 + side;
      root[k * 2] = u; root[k * 2 + 1] = v;
      hair[k * 4] = len; hair[k * 4 + 1] = curl; hair[k * 4 + 2] = side ? 1 : -1; hair[k * 4 + 3] = s / SEG;
      rnd[k * 2] = a; rnd[k * 2 + 1] = b;
    }
    for (let s = 0; s < SEG; s++) { const k = h * per + s * 2; idx.push(k, k + 1, k + 3, k, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(H * per * 3), 3));
  g.setAttribute('aRoot', new THREE.BufferAttribute(root, 2));
  g.setAttribute('aHair', new THREE.BufferAttribute(hair, 4));
  g.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 2));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(V(), 0.1);
  return g;
}

// scratch for Stem.compute and the per-frame writers (not re-entrant: no per-frame garbage)
const _q = new THREE.Quaternion(), _d = V(), _p = V(), _dir = V(), _axis = V(), _wp = V(), _ref = V(), _Y = V(0, 1, 0);

class Stem {
  constructor(o) {
    Object.assign(this, { S: 26, M: 7, r0: 0.0024, r1: 0.0016, flex: 0.06, bend: 0.3, delay: 0, attract: 0 }, o);
    this.attractDir = V(0, 1, 0);
    this.pts = Array.from({ length: this.S + 1 }, () => V());
    this.T = Array.from({ length: this.S + 1 }, () => V(0, 1, 0));
    this.N = Array.from({ length: this.S + 1 }, () => V(1, 0, 0));
    this.B = Array.from({ length: this.S + 1 }, () => V(0, 0, 1));
    this.g = 0;
  }
  radius(s) { return lerp(this.r0, this.r1, s) * (0.6 + 0.4 * this.g); }
  // Build the centreline for growth g and wind vector w (world-root space).
  compute(g, w, time) {
    this.g = g;
    const q = _q, d = _d, p = _p;
    let dir0 = this.dir0, axis = this.bendAxis;
    if (this.parent) {
      const P = this.parent, i = Math.round(this.at * P.S);
      p.copy(P.pts[i]);
      dir0 = _dir.copy(P.T[i]).lerp(this.out, 0.7).normalize();
      axis = _axis.crossVectors(dir0, _Y).normalize();
      if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
    } else p.copy(this.base);
    const L = this.length * Math.max(g, 1e-4);
    const sway = Math.sin(time * 1.25 + this.phase) * 0.6 + noise1(time * 0.6 + this.phase) * 0.4;
    const swayP = Math.sin(time * 0.93 + this.phase * 1.7);
    const wPerp = _wp.set(-w.z, 0, w.x);
    for (let i = 0; i <= this.S; i++) {
      const s = i / this.S;
      q.setFromAxisAngle(axis, this.bend * s * (1 + 1.4 * (1 - g)));
      d.copy(dir0).applyQuaternion(q);
      d.addScaledVector(w, Math.pow(s, 1.6) * this.flex * sway);
      d.addScaledVector(wPerp, Math.pow(s, 1.6) * this.flex * 0.35 * swayP);
      if (this.attract > 0) d.lerp(this.attractDir, clamp(this.attract * s * s));
      d.normalize();
      this.pts[i].copy(p);
      this.T[i].copy(d);
      p.addScaledVector(d, L / this.S);
    }
    // parallel-transport frames
    const t0 = this.T[0];
    const ref = Math.abs(t0.x) < 0.9 ? _ref.set(1, 0, 0) : _ref.set(0, 0, 1);
    this.N[0].crossVectors(t0, ref).normalize();
    this.B[0].crossVectors(t0, this.N[0]);
    for (let i = 1; i <= this.S; i++) {
      const n = this.N[i].copy(this.N[i - 1]);
      n.addScaledVector(this.T[i], -n.dot(this.T[i])).normalize();
      this.B[i].crossVectors(this.T[i], n);
    }
  }
}

export class Lilies {
  constructor({ seed = 7, bedY = 0.008 } = {}) {
    this.r = rng(seed);
    this.bedY = bedY;
    this.group = new THREE.Group();
    this.growth = 0;
    this.bloomClock = -1;
    this.wind = V(1, 0, 0);
    this.windStrength = 0.5;
    this._plan();
    this._materials();
    this._meshes();
    this.update(0, 0);
  }

  _plan() {
    const r = this.r, y = this.bedY;
    const A = new Stem({ base: V(-0.013, y, -0.006), dir0: V(-0.16, 1, -0.05).normalize(), length: 0.235, bendAxis: V(1, 0, 0), bend: 0.38, delay: 0.0, phase: r() * 9 });
    const B = new Stem({ base: V(0.014, y, -0.009), dir0: V(0.2, 1, -0.06).normalize(), length: 0.195, bendAxis: V(1, 0, 0.25).normalize(), bend: 0.42, delay: 0.08, phase: r() * 9 });
    const Cs = new Stem({ base: V(0.0, y, -0.021), dir0: V(0.03, 1, -0.11).normalize(), length: 0.285, bendAxis: V(1, 0, 0), bend: 0.26, delay: 0.04, r0: 0.0027, phase: r() * 9 });
    const ped = (parent, at, out, length) => new Stem({ parent, at, out: out.normalize(), length, bend: 0.55, r0: 0.0015, r1: 0.0012, S: 10, M: 6, flex: 0.03, phase: r() * 9 });
    const pA = ped(A, 0.58, V(-1, 0.42, 0.25), 0.055);
    const pB = ped(B, 0.52, V(1, 0.35, 0.5), 0.06);
    const pC = ped(Cs, 0.64, V(0.55, 0.55, -1), 0.05);
    this.stems = [A, B, Cs, pA, pB, pC];
    this.main = [A, B, Cs];
    // heads in render order: open flowers first, buds last (fibres only draw for the first N)
    this.heads = [
      { stem: A, kind: 'flower', target: 1.0, delay: 0.0, face: 0.72, L: 0.052, scale: 1.0 },
      { stem: B, kind: 'flower', target: 1.0, delay: 0.5, face: 0.7, L: 0.049, scale: 0.97 },
      { stem: Cs, kind: 'flower', target: 1.0, delay: 1.0, face: 0.62, L: 0.054, scale: 1.0 },
      { stem: pB, kind: 'half', target: 0.5, delay: 1.5, face: 0.35, L: 0.047, scale: 0.92 },
      { stem: pA, kind: 'bud', target: 0.0, later: 45, face: 0.15, L: 0.05, scale: 0.86 },
      { stem: pC, kind: 'bud', target: 0.0, later: 100, face: 0.1, L: 0.046, scale: 0.72 },
    ];
    for (const h of this.heads) { h.bloom = 0; h.shiver = 0; h.twist = r() * Math.PI; h.pos = V(); h.axis = V(0, 1, 0); }
    // leaves along the main stems (spiral, golden angle) + a rosette at the bed
    this.leaves = [];
    const counts = [6, 5, 7];
    this.main.forEach((st, si) => {
      const n = counts[si];
      for (let i = 0; i < n; i++) {
        const s = 0.1 + (0.62 * i) / n + r() * 0.03;
        this.leaves.push({ stem: st, s, phi: i * 2.4 + si * 1.3, tilt: lerp(0.9, 0.55, s), L: lerp(0.052, 0.032, s) * (0.9 + 0.2 * r()), W: lerp(0.0085, 0.0062, s), droop: 0.9 + 0.4 * r(), fold: 0.22, phase: r() * 20 });
      }
    });
    for (let k = 0; k < 6; k++) {
      const phi = k * (Math.PI / 3) + 0.26 + r() * 0.2;
      this.leaves.push({ rosette: true, s: 0.02, phi, tilt: 1.0 + r() * 0.15, rad: 0.011 + 0.004 * r(), L: 0.046 + 0.012 * r(), W: 0.0125 + 0.003 * r(), droop: 1.35 + 0.3 * r(), fold: 0.18, phase: r() * 20 });
    }
    // compute rest pose (full growth, no wind) for head orientations
    const still = V();
    for (const st of this.stems) st.compute(1, still, 0);
    for (const h of this.heads) {
      const st = h.stem, tip = st.pts[st.S], T = st.T[st.S];
      const out = V(tip.x, 0, tip.z); if (out.lengthSq() > 1e-8) out.normalize();
      const faceDir = V().addScaledVector(out, 0.5).add(V(0, 0.55, 0.85)).normalize();
      h.restT = T.clone();
      h.restAxis = T.clone().lerp(faceDir, h.face).normalize();
    }
  }

  _materials() {
    const u = shared;
    const pal = {
      uCBody: { value: C('#cf1559') }, uCEdge: { value: C('#ffd6e9') }, uCStar: { value: C('#dfe35c') }, uCBase: { value: C('#6f9a32') },
      uCSpot: { value: C('#5e0726') }, uCBack: { value: C('#ee93b9') }, uCBud: { value: C('#8db45a') }, uTrans: { value: 0.62 },
    };
    this.pal = pal;
    const petalVaryings = 'varying vec2 vPUV; varying float vPW; varying vec4 vPSh; varying vec4 vPSt;\n';
    this.petalMat = withOcclusion(new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide, roughness: 0.5, sheen: 0.65, sheenRoughness: 0.45, sheenColor: C('#ffc9e2'), specularIntensity: 0.45 }), 'petal', (sh) => {
      Object.assign(sh.uniforms, u, pal);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n' + PETAL_GLSL + 'attribute vec2 aUV;\n' + petalVaryings)
        .replace('#include <beginnormal_vertex>', `
          vec3 pP = petalPos(aUV.x, aUV.y, aShape, aState);
          vec3 pU = petalPos(aUV.x + 0.02, aUV.y, aShape, aState) - petalPos(aUV.x - 0.02, aUV.y, aShape, aState);
          vec3 pV = petalPos(aUV.x, aUV.y + 0.01, aShape, aState) - pP;
          vec3 objectNormal = -normalize(cross(pU, pV));
          vPUV = aUV; vPW = pHW(aUV.y, aShape.y) * mix(0.62, 1.0, smoothstep(0.0, 1.0, aState.x)); vPSh = aShape; vPSt = aState;`)
        .replace('#include <begin_vertex>', 'vec3 transformed = pP;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\n' + GLSL_NOISE + petalVaryings +
          'uniform vec3 uCBody, uCEdge, uCStar, uCBase, uCSpot, uCBack, uCBud, uKeyDir, uKeyCol; uniform float uTime, uGlow, uTrans;\nfloat gBump = 0.0, gStar = 0.0;\n')
        .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float s = abs(vPUV.x), v = vPUV.y, L = vPSh.x, seed = vPSh.w, bl = smoothstep(0.0, 1.0, vPSt.x);
          float edge = smoothstep(0.5, 1.0, s);
          float star = exp(-pow(s / (0.14 + 0.22 * (1.0 - v)), 2.0)) * (1.0 - smoothstep(0.08, 0.62, v));
          vec2 cl = cell2(vec2(vPUV.x * vPW, v * L) / 0.0024 + seed * 31.0);
          float sr = 0.16 + 0.22 * cl.y;
          float mask = (1.0 - smoothstep(0.42, 0.85, s)) * smoothstep(0.06, 0.2, v) * (1.0 - smoothstep(0.5, 0.8, v));
          float spot = (1.0 - smoothstep(sr * 0.72, sr, cl.x)) * mask * step(0.25, fract(cl.y * 7.3));
          gBump = gl_FrontFacing ? spot * 0.22 + (1.0 - smoothstep(0.0, 0.3, v)) * (1.0 - s) * 0.35 * (1.0 - cl.x) * bl : 0.0;
          gStar = star;
          vec3 col;
          if (gl_FrontFacing) {
            col = uCBody * (0.78 + 0.22 * smoothstep(0.1, 0.7, v));
            col = mix(col, uCEdge, edge * 0.88);
            col = mix(col, mix(uCBase, uCStar, smoothstep(0.0, 0.3, v)), star);
            col = mix(col, uCSpot, spot * 0.92 * (1.0 - star * 0.7));
          } else {
            col = mix(uCBack, uCEdge, edge * 0.55);
            col = mix(col, uCBase, (1.0 - smoothstep(0.0, 0.22, v)) * 0.6);
          }
          vec3 bud = mix(uCBud, uCBack * 0.85, smoothstep(0.45, 1.0, v) * 0.55);
          col = mix(bud, col, smoothstep(0.1, 0.6, bl));
          diffuseColor.rgb = col;
        }`)
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n\tnormal = bumpNormal(-vViewPosition, normal, gBump, 0.0007, faceDirection);')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float s = abs(vPUV.x), v = vPUV.y, bl = smoothstep(0.25, 1.0, vPSt.x);
          float fv = vPUV.x * 3.5 + 0.5;
          float vein = 1.0 - smoothstep(0.0, 0.09, abs(fract(fv) - 0.5));
          float pulse = exp(-pow((fract(v * 0.8 - uTime * 0.11 + fract(floor(fv) * 0.37 + vPSh.w)) - 0.5) * 9.0, 2.0));
          vec3 gc = mix(uCEdge, vec3(1.0, 0.93, 0.98), 0.5);
          totalEmissiveRadiance += uGlow * bl * (gc * vein * pulse * 0.24 * (1.0 - s * 0.6) + gc * smoothstep(0.9, 1.0, s) * 0.10 + uCStar * gStar * 0.06);
        }`)
        .replace('#include <opaque_fragment>', TRANSLUCENT);
    });
    this.petalDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    this.petalDepth.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + PETAL_GLSL + 'attribute vec2 aUV;\n')
        .replace('#include <begin_vertex>', 'vec3 transformed = petalPos(aUV.x, aUV.y, aShape, aState);');
    };
    this.petalDepth.customProgramCacheKey = () => 'petalDepth';

    this.fibreMat = new THREE.ShaderMaterial({
      uniforms: Object.assign({ uFibA: { value: C('#f4eaff') }, uFibB: { value: C('#ffd2ee') }, uOpacity: { value: 0.85 } }, u, occUniforms()),
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: PETAL_GLSL + /* glsl */`
        attribute vec2 aRoot; attribute vec4 aHair; attribute vec2 aRnd;
        uniform vec4 uOccVP;
        varying float vA; varying float vT; varying float vR; varying float vOccZ;
        void main(){
          float u = aRoot.x, v = aRoot.y;
          vec3 P = petalPos(u, v, aShape, aState);
          vec3 Pi = petalPos(u * 0.94, v, aShape, aState);
          vec3 Pv = petalPos(u, min(v + 0.012, 0.99), aShape, aState);
          vec3 o = P - Pi; float ol = length(o); o = ol > 1e-7 ? o / ol : vec3(1.0, 0.0, 0.0);
          vec3 T = normalize(Pv - P + vec3(1e-7));
          vec3 N = normalize(cross(o, T) + vec3(1e-7)) * sign(u + 1e-5);
          vec3 d = normalize(o * (0.75 + 0.3 * aRnd.x) + T * (0.15 + 0.5 * aRnd.y) + N * (aRnd.x - 0.45) * 0.7);
          float len = aHair.x * smoothstep(0.3, 0.95, aState.x);
          float t = aHair.w;
          vec3 pos = P + d * len * t + N * aHair.y * len * t * t + o * 0.0004 * sin(uTime * 3.0 + aRnd.x * 30.0) * t * t;
          mat4 mvi = modelViewMatrix * instanceMatrix;
          vec4 mv = mvi * vec4(pos, 1.0);
          vec3 dv = normalize(mat3(mvi) * (d + N * aHair.y * 2.0 * t) + vec3(1e-7));
          vec3 sd = normalize(cross(dv, normalize(mv.xyz)) + vec3(1e-7));
          float px = 2.0 / (projectionMatrix[1][1] * (uOccVP.w > 2.0 ? uOccVP.w : 1000.0));
          float ww = 0.00022 * (1.0 - 0.75 * t);
          float w = max(ww, px * (-mv.z) * 0.7);
          vA = clamp(ww / w, 0.0, 1.0) * smoothstep(0.35, 0.9, aState.x);
          mv.xyz += sd * w * aHair.z;
          vT = t; vR = aRnd.x; vOccZ = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: OCC_GLSL + /* glsl */`
        uniform vec3 uFibA, uFibB; uniform float uGlow, uOpacity;
        varying float vA; varying float vT; varying float vR; varying float vOccZ;
        void main(){
          float a = vA * smoothstep(0.0, 0.12, vT) * (1.0 - smoothstep(0.6, 1.0, vT));
          a *= (0.7 + 0.3 * sin(vR * 40.0 + vT * 3.0)) * uOpacity * occVis(vOccZ);
          if (a < 0.003) discard;
          gl_FragColor = vec4(mix(uFibA, uFibB, vT) * (0.85 + 0.35 * uGlow), a);
          #include <colorspace_fragment>
        }`,
    });

    const leafVaryings = 'varying vec2 vLUV; varying vec4 vLSt;\n';
    this.leafPal = { uLeafA: { value: C('#2b571b') }, uLeafB: { value: C('#6f9d3a') }, uLeafBack: { value: C('#86a866') }, uTrans: { value: 0.45 } };
    this.leafMat = withOcclusion(new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.35, sheen: 0.2, sheenColor: C('#c8f0a0') }), 'leaf', (sh) => {
      Object.assign(sh.uniforms, u, this.leafPal);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n' + LEAF_GLSL + 'attribute vec2 aUV;\n' + leafVaryings)
        .replace('#include <beginnormal_vertex>', `
          vec3 lP = leafPos(aUV.x, aUV.y, aLeaf, aLeafSt);
          vec3 lU = leafPos(aUV.x + 0.03, aUV.y, aLeaf, aLeafSt) - leafPos(aUV.x - 0.03, aUV.y, aLeaf, aLeafSt);
          vec3 lV = leafPos(aUV.x, aUV.y + 0.012, aLeaf, aLeafSt) - lP;
          vec3 objectNormal = normalize(cross(lU, lV));
          vLUV = aUV; vLSt = aLeafSt;`)
        .replace('#include <begin_vertex>', 'vec3 transformed = lP;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\n' + GLSL_NOISE + leafVaryings + 'uniform vec3 uLeafA, uLeafB, uLeafBack, uKeyDir, uKeyCol; uniform float uTrans;\n')
        .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float s = abs(vLUV.x), v = vLUV.y;
          vec3 col = mix(uLeafA, uLeafB, smoothstep(0.2, 1.0, v) * 0.55 + s * 0.25);
          col = mix(col, uLeafB * 1.15, (1.0 - smoothstep(0.0, 0.07, s)) * 0.45);
          col *= 1.0 - (1.0 - smoothstep(0.0, 0.08, abs(fract(vLUV.x * 4.0 + 0.5) - 0.5))) * 0.14;
          col = mix(col, uLeafB * vec3(1.1, 1.15, 0.8), (1.0 - clamp(vLSt.x, 0.0, 1.0)) * 0.5);
          if (!gl_FrontFacing) col = mix(uLeafBack, col, 0.35);
          col *= 0.88 + 0.24 * hash12(vec2(vLSt.y * 13.0, 1.0));
          diffuseColor.rgb = col;
        }`)
        .replace('#include <opaque_fragment>', TRANSLUCENT);
    });
    this.leafDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    this.leafDepth.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + LEAF_GLSL + 'attribute vec2 aUV;\n')
        .replace('#include <begin_vertex>', 'vec3 transformed = leafPos(aUV.x, aUV.y, aLeaf, aLeafSt);');
    };
    this.leafDepth.customProgramCacheKey = () => 'leafDepth';

    this.stemMat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#ffffff'), vertexColors: true, roughness: 0.42, sheen: 0.35, sheenColor: C('#b9e08a'), clearcoat: 0.2 }), 'stem');
    this.filMat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#e2ebc6'), roughness: 0.5, emissive: C('#1d2a08') }), 'fil');
    this.antherMat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#a9431a'), roughness: 0.85, sheen: 1.0, sheenColor: C('#ff9b4d'), emissive: C('#2e0c02') }), 'anther');
    this.styleMat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#d4e3a4'), roughness: 0.45 }), 'style');
    this.stigmaMat = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#7c9b37'), roughness: 0.22, clearcoat: 1.0, clearcoatRoughness: 0.1 }), 'stigma');
  }

  _meshes() {
    const r = this.r, nH = this.heads.length, nP = nH * 6;
    // petals + fibres share instance layout
    const pg = gridGeometry(13, 30, 0.985, 'petal');
    const shape = new Float32Array(nP * 4), state = new Float32Array(nP * 4);
    this.heads.forEach((h, hi) => {
      for (let k = 0; k < 6; k++) {
        const i = hi * 6 + k, inner = k % 2;
        shape.set([h.L * (0.96 + 0.08 * r()) * (inner ? 0.97 : 1.0), inner ? 0.0136 : 0.0114, inner, r()], i * 4);
        state.set([0, r() * 6.28, 0.5, 0], i * 4);
      }
    });
    this.aShape = new THREE.InstancedBufferAttribute(shape, 4);
    this.aState = new THREE.InstancedBufferAttribute(state, 4); this.aState.setUsage(THREE.DynamicDrawUsage);
    pg.setAttribute('aShape', this.aShape); pg.setAttribute('aState', this.aState);
    this.petals = new THREE.InstancedMesh(pg, this.petalMat, nP);
    this.petals.customDepthMaterial = this.petalDepth;
    const fg = fibreGeometry(r);
    fg.setAttribute('aShape', this.aShape); fg.setAttribute('aState', this.aState);
    this.fibres = new THREE.InstancedMesh(fg, this.fibreMat, nP);
    this.fibres.instanceMatrix = this.petals.instanceMatrix; // shared
    this.fibres.renderOrder = 2;

    // stamens and pistils
    const Lf = 0.04;
    const filCurve = new THREE.QuadraticBezierCurve3(V(0, 0, 0), V(0, 0.6 * Lf, 0.0), V(0, Lf, 0.3 * Lf));
    this.filTip = V(0, Lf, 0.3 * Lf);
    const fil = new THREE.TubeGeometry(filCurve, 10, 0.00055, 5, false);
    const anth = new THREE.CapsuleGeometry(0.0011, 0.0046, 3, 7); anth.rotateZ(Math.PI / 2);
    const styleCurve = new THREE.QuadraticBezierCurve3(V(0, 0, 0), V(0, 0.026, 0.002), V(0, 0.047, 0.009));
    this.styleTip = V(0, 0.047, 0.009);
    const style = new THREE.TubeGeometry(styleCurve, 10, 0.0007, 6, false);
    const stig = new THREE.SphereGeometry(0.0016, 12, 8); stig.scale(1, 0.7, 1);
    this.filaments = new THREE.InstancedMesh(fil, this.filMat, nH * 6);
    this.anthers = new THREE.InstancedMesh(anth, this.antherMat, nH * 6);
    this.styles = new THREE.InstancedMesh(style, this.styleMat, nH);
    this.stigmas = new THREE.InstancedMesh(stig, this.stigmaMat, nH);

    // stems: one merged dynamic tube mesh
    let nv = 0; const idx = [];
    for (const st of this.stems) {
      st.v0 = nv;
      for (let i = 0; i < st.S; i++) for (let j = 0; j < st.M; j++) {
        const a = st.v0 + i * st.M + j, b = st.v0 + i * st.M + (j + 1) % st.M, c = a + st.M, d = b + st.M;
        idx.push(a, c, b, b, c, d);
      }
      nv += (st.S + 1) * st.M;
    }
    const sg = new THREE.BufferGeometry();
    this.sPos = new THREE.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.sNor = new THREE.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const col = new Float32Array(nv * 3), base = C('#5b5a2a'), top = C('#4f8a33'), tmp = C('#ffffff');
    for (const st of this.stems) for (let i = 0; i <= st.S; i++) for (let j = 0; j < st.M; j++) {
      const k = st.v0 + i * st.M + j; tmp.copy(base).lerp(top, st.parent ? 1 : smooth(i / st.S * 2.2)); tmp.toArray(col, k * 3);
    }
    sg.setAttribute('position', this.sPos); sg.setAttribute('normal', this.sNor); sg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    sg.setIndex(idx);
    this.stemMesh = new THREE.Mesh(sg, this.stemMat);

    // leaves
    const lg = gridGeometry(9, 22, 1.0, 'leaf');
    const nl = this.leaves.length;
    const lf = new Float32Array(nl * 4), ls = new Float32Array(nl * 4);
    this.leaves.forEach((l, i) => { lf.set([l.L, l.W, l.droop, l.fold], i * 4); ls.set([0, l.phase, 0, 0.5], i * 4); });
    lg.setAttribute('aLeaf', new THREE.InstancedBufferAttribute(lf, 4));
    this.aLeafSt = new THREE.InstancedBufferAttribute(ls, 4); this.aLeafSt.setUsage(THREE.DynamicDrawUsage);
    lg.setAttribute('aLeafSt', this.aLeafSt);
    this.leafMesh = new THREE.InstancedMesh(lg, this.leafMat, nl);
    this.leafMesh.customDepthMaterial = this.leafDepth;

    for (const m of [this.petals, this.fibres, this.filaments, this.anthers, this.styles, this.stigmas, this.stemMesh, this.leafMesh]) {
      m.frustumCulled = false;
      m.castShadow = [this.petals, this.stemMesh, this.leafMesh].includes(m);
      m.receiveShadow = m === this.leafMesh || m === this.stemMesh;
      this.group.add(m);
    }
  }

  setGrowth(g) { this.growth = clamp(g); }

  // back to unopened buds on bare stems (the garden is placed again)
  reset() {
    this.growth = 0; this.bloomClock = -1;
    for (const h of this.heads) { h.bloom = 0; h.shiver = 0; }
    for (const st of this.stems) { st.attract = 0; st.attractDir.set(0, 1, 0); }
  }

  // A stem bends its head toward a point (the creature sniffing it).
  attract(i, target, amount) {
    const st = this.main[i];
    if (!st) return;
    st.attract = amount;
    if (target) st.attractDir.copy(target).sub(st.base).normalize().lerp(V(0, 1, 0), 0.55).normalize();
  }

  poke(hi) { const h = this.heads[hi]; if (h) h.shiver = 1; return h ? h.pos : null; }

  // ray in world-root space -> nearest head index or -1
  pick(ray) {
    let best = -1, bd = Infinity; const c = V();
    this.heads.forEach((h, i) => {
      if (h.gs < 0.3) return;
      c.copy(h.pos).addScaledVector(h.axis, h.bloom > 0.3 ? 0.012 : 0.02);
      const rad = (h.bloom > 0.3 ? 0.045 : 0.02) * h.scale;
      const d = ray.distanceSqToPoint(c);
      if (d < rad * rad) { const t = ray.origin.distanceTo(c); if (t < bd) { bd = t; best = i; } }
    });
    return best;
  }

  update(dt, time) {
    shared.uTime.value = time;
    // gusting wind
    const ws = 0.35 + 0.65 * Math.max(0, noise1(time * 0.23 + 3.1));
    const wa = noise1(time * 0.05 + 7.0) * Math.PI;
    this.windStrength = ws;
    this.wind.set(Math.cos(wa), 0, Math.sin(wa)).multiplyScalar(ws);
    // stems
    for (const st of this.stems) {
      let g;
      if (st.parent) g = smooth(seg(st.parent.g, st.at + 0.1, 1.0));
      else g = smooth(seg(this.growth, st.delay, st.delay + 0.88));
      st.compute(g, this.wind, time);
    }
    this._writeStems();
    // heads (all temporaries preallocated: no per-frame garbage)
    const W = this._w || (this._w = {
      m: new THREE.Matrix4(), pm: new THREE.Matrix4(), fm: new THREE.Matrix4(), am: new THREE.Matrix4(), sm: new THREE.Matrix4(), t: new THREE.Matrix4(),
      rx: new THREE.Matrix4(), s: new THREE.Matrix4(), q: new THREE.Quaternion(), q2: new THREE.Quaternion(), sc: V(),
      R6: Array.from({ length: 6 }, (_, k) => new THREE.Matrix4().makeRotationY(k * Math.PI / 3)),
      R6b: Array.from({ length: 6 }, (_, k) => new THREE.Matrix4().makeRotationY(k * Math.PI / 3 + Math.PI / 6)),
      filT: new THREE.Matrix4().makeTranslation(this.filTip.x, this.filTip.y, this.filTip.z),
      styT: new THREE.Matrix4().makeTranslation(this.styleTip.x, this.styleTip.y, this.styleTip.z),
      tilt: new THREE.Matrix4().makeRotationX(0.06),
    });
    const m = W.m, q = W.q, q2 = W.q2, sc = W.sc, Y = _Y;
    const st4 = this.aState.array;
    let fibreHeads = 0;
    this.heads.forEach((h, hi) => {
      const st = h.stem;
      h.gs = smooth(seg(st.g, 0.5, 1.0)) * h.scale;
      if (this.bloomClock >= 0) {
        if (h.kind === 'bud') h.bloom = 0.97 * smooth(seg(this.bloomClock, h.later, h.later + 14));
        else h.bloom = h.target * smooth(seg(this.bloomClock, h.delay, h.delay + 2.8));
      }
      h.shiver *= Math.exp(-dt * 2.2);
      const tip = st.pts[st.S], T = st.T[st.S];
      q.setFromUnitVectors(h.restT, T);
      h.axis.copy(h.restAxis).applyQuaternion(q);
      // open flowers face more forward as they bloom, buds follow the pedicel
      h.axis.lerp(T, (1 - h.bloom) * 0.5).normalize();
      h.pos.copy(tip);
      q.setFromUnitVectors(Y, h.axis);
      q2.setFromAxisAngle(Y, h.twist);
      q.multiply(q2);
      const s = Math.max(h.gs, 1e-4);
      m.compose(tip, q, sc.set(s, s, s));
      const bl = h.bloom, be = bl * bl * (3 - 2 * bl);
      for (let k = 0; k < 6; k++) {
        const i = hi * 6 + k;
        this.petals.setMatrixAt(i, W.pm.multiplyMatrices(m, W.R6[k]));
        st4[i * 4] = bl; st4[i * 4 + 2] = this.windStrength; st4[i * 4 + 3] = h.shiver;
        // filament k with its anther
        const spread = lerp(0.05, 0.62, be) + 0.06 * Math.sin(k * 2.1);
        const fl = be < 0.12 ? 1e-4 : lerp(0.55, 1.0, be);
        W.fm.multiplyMatrices(m, W.R6b[k]).multiply(W.rx.makeRotationX(spread)).multiply(W.s.makeScale(fl, fl, fl));
        this.filaments.setMatrixAt(i, W.fm);
        const swing = Math.sin(time * 1.7 + k * 1.3 + hi) * 0.25 * this.windStrength;
        W.am.copy(W.fm).multiply(W.filT).multiply(W.t.makeRotationY(swing + 0.3 * Math.sin(k * 3.7)));
        this.anthers.setMatrixAt(i, W.am);
      }
      const ps = be < 0.12 ? 1e-4 : lerp(0.6, 1.0, be);
      W.sm.multiplyMatrices(m, W.tilt).multiply(W.s.makeScale(ps, ps, ps));
      this.styles.setMatrixAt(hi, W.sm);
      this.stigmas.setMatrixAt(hi, W.t.multiplyMatrices(W.sm, W.styT));
      if (bl > 0.25) fibreHeads = hi + 1;
    });
    this.fibres.count = fibreHeads * 6;
    this.aState.needsUpdate = true;
    for (const im of [this.petals, this.filaments, this.anthers, this.styles, this.stigmas]) im.instanceMatrix.needsUpdate = true;
    this._writeLeaves(time);
  }

  _writeStems() {
    const P = this.sPos.array, N = this.sNor.array, off = _d;
    for (const st of this.stems) {
      for (let i = 0; i <= st.S; i++) {
        const s = i / st.S;
        const rad = st.radius(s) * (i === st.S ? 0.75 : 1);
        for (let j = 0; j < st.M; j++) {
          const a = (j / st.M) * Math.PI * 2, k = (st.v0 + i * st.M + j) * 3;
          off.copy(st.N[i]).multiplyScalar(Math.cos(a)).addScaledVector(st.B[i], Math.sin(a));
          P[k] = st.pts[i].x + off.x * rad; P[k + 1] = st.pts[i].y + off.y * rad; P[k + 2] = st.pts[i].z + off.z * rad;
          N[k] = off.x; N[k + 1] = off.y; N[k + 2] = off.z;
        }
      }
    }
    this.sPos.needsUpdate = true; this.sNor.needsUpdate = true;
  }

  _writeLeaves(time) {
    const L = this._wl || (this._wl = { m: new THREE.Matrix4(), X: V(), Y: V(), Z: V(), rr: V(), T: V(), p: V(), sv: V() });
    const { m, X, Y, Z, rr, T, p, sv } = L;
    const ls = this.aLeafSt.array;
    this.leaves.forEach((l, i) => {
      let g, sc, open;
      if (l.rosette) {
        g = smooth(seg(this.growth, 0.0, 0.5));
        rr.set(Math.cos(l.phi), 0, Math.sin(l.phi)); T.set(0, 1, 0);
        p.copy(rr).multiplyScalar(l.rad); p.y = this.bedY - 0.001;
        sc = smooth(seg(g, 0.0, 0.7)); open = smooth(seg(g, 0.25, 1.0));
      } else {
        const st = l.stem, k = Math.min(st.S, Math.round(l.s * st.S));
        g = st.g;
        T.copy(st.T[k]);
        rr.copy(st.N[k]).multiplyScalar(Math.cos(l.phi)).addScaledVector(st.B[k], Math.sin(l.phi));
        p.copy(st.pts[k]).addScaledVector(rr, st.radius(l.s) * 0.7);
        sc = smooth(seg(g, l.s - 0.02, l.s + 0.25)); open = smooth(seg(g, l.s + 0.05, l.s + 0.42));
      }
      Y.copy(T).multiplyScalar(Math.cos(l.tilt)).addScaledVector(rr, Math.sin(l.tilt)).normalize();
      X.crossVectors(rr, T).normalize();
      Z.crossVectors(X, Y).normalize();
      X.crossVectors(Y, Z).normalize();
      m.makeBasis(X, Y, Z).scale(sv.setScalar(Math.max(sc, 1e-4))).setPosition(p);
      this.leafMesh.setMatrixAt(i, m);
      ls[i * 4] = open; ls[i * 4 + 2] = (l.rustle || 0); ls[i * 4 + 3] = this.windStrength;
    });
    this.aLeafSt.needsUpdate = true;
    this.leafMesh.instanceMatrix.needsUpdate = true;
  }
}
