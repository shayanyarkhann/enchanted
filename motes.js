// Glowing motes: an ambient swarm (orbiting the box, then drifting through the garden like
// lazy fireflies) and pooled bursts (reveal spiral, pollen, sparkles, spores, lid dust, dreams).
// Everything is animated analytically on the GPU from seeds and a start time: no per-particle CPU work.
import * as THREE from 'three';
import { OCC_GLSL, occUniforms } from './occlusion.js';
import { shared } from './lily.js';

const K = 8, PER = 140;

const COMMON_V = /* glsl */`
uniform float uTime; uniform vec4 uOccVP;
varying float vA; varying vec3 vCol; varying float vOccZ;
float pxScale(){ return (uOccVP.w > 2.0 ? uOccVP.w : 1000.0) * projectionMatrix[1][1] * 0.5; }
`;
const FRAG = OCC_GLSL + /* glsl */`
varying float vA; varying vec3 vCol; varying float vOccZ;
void main(){
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = pow(1.0 - smoothstep(0.0, 1.0, r), 2.0) * 0.75 + (1.0 - smoothstep(0.0, 0.28, r)) * 0.6;
  a *= vA * occVis(vOccZ);
  if (a < 0.004) discard;
  gl_FragColor = vec4(vCol, a);
  #include <colorspace_fragment>
}`;

export class Motes {
  constructor() {
    this.group = new THREE.Group();
    const N = 120, seeds = new Float32Array(N * 4);
    for (let i = 0; i < N * 4; i++) seeds[i] = Math.random();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    this.uni = Object.assign({ uTime: shared.uTime, uMode: { value: 0 }, uVis: { value: 1 } }, occUniforms());
    this.ambient = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.uni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: COMMON_V + /* glsl */`
        attribute vec4 aSeed; uniform float uMode, uVis;
        void main(){
          vec4 s = aSeed;
          float a = s.x * 6.283 + uTime * (0.25 + 0.4 * s.y) * (s.z > 0.5 ? 1.0 : -1.0);
          float rb = 0.062 + 0.04 * s.w;
          vec3 pBox = vec3(sin(a) * rb, 0.01 + 0.065 * s.z + 0.006 * sin(uTime * 1.3 + s.x * 20.0), cos(a) * rb);
          float b = s.x * 6.283 + uTime * 0.08 * (s.y - 0.5);
          float rr = 0.02 + 0.15 * sqrt(s.w);
          vec3 pG = vec3(sin(b) * rr, 0.02 + 0.3 * s.z, cos(b) * rr) + 0.012 * vec3(sin(uTime * 0.7 + s.y * 30.0), sin(uTime * 0.5 + s.z * 40.0), cos(uTime * 0.6 + s.w * 25.0));
          vec4 mv = modelViewMatrix * vec4(mix(pBox, pG, uMode), 1.0);
          float size = (0.0011 + 0.0016 * s.y) * pxScale() / -mv.z;
          gl_PointSize = max(size, 1.5);
          float tw = 0.5 + 0.5 * sin(uTime * (1.0 + 2.0 * s.w) + s.x * 40.0);
          vA = uVis * (0.3 + 0.7 * tw) * clamp(size / 1.5, 0.3, 1.0) * (uMode < 0.5 ? step(s.y, 0.55) : 1.0);
          vCol = mix(mix(vec3(1.0, 0.84, 0.95), vec3(0.84, 0.8, 1.0), step(0.5, s.y)), vec3(1.0, 0.95, 0.8), step(0.8, s.z));
          vOccZ = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: FRAG,
    }));
    this.ambient.frustumCulled = false;
    this.group.add(this.ambient);

    const M = K * PER, bs = new Float32Array(M * 4), slot = new Float32Array(M);
    for (let i = 0; i < M; i++) { for (let j = 0; j < 4; j++) bs[i * 4 + j] = Math.random(); slot[i] = Math.floor(i / PER); }
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(M * 3), 3));
    bg.setAttribute('aSeed', new THREE.BufferAttribute(bs, 4));
    bg.setAttribute('aSlot', new THREE.BufferAttribute(slot, 1));
    this.bu = Object.assign({
      uTime: shared.uTime,
      uBO: { value: Array.from({ length: K }, () => new THREE.Vector3(0, -10, 0)) },
      uBT: { value: new Array(K).fill(-100) },
      uBK: { value: new Array(K).fill(0) },
    }, occUniforms());
    this.bursts = new THREE.Points(bg, new THREE.ShaderMaterial({
      uniforms: this.bu, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: COMMON_V + /* glsl */`
        attribute vec4 aSeed; attribute float aSlot;
        uniform vec3 uBO[${K}]; uniform float uBT[${K}]; uniform float uBK[${K}];
        vec3 sph(vec4 s){ float z = s.y * 2.0 - 1.0, r = sqrt(max(0.0, 1.0 - z * z)), a = s.x * 6.283; return vec3(sin(a) * r, z, cos(a) * r); }
        void main(){
          int i = int(aSlot + 0.5);
          float k = uBK[i], t = uTime - uBT[i]; vec4 s = aSeed; vec3 p = uBO[i];
          float life = k < 0.5 ? 3.6 : k < 1.5 ? 4.2 : k < 2.5 ? 1.3 : k < 3.5 ? 2.6 : k < 4.5 ? 2.2 : 3.2;
          float u = t / (life * (0.7 + 0.3 * s.w));
          vec3 col = vec3(1.0); float sz = 0.0018, a = 6.283 * s.x, keep = 1.0;
          if (k < 0.5) {
            float r = 0.012 + 0.075 * (1.0 - exp(-t * 1.4)) * s.y, ang = a + t * (1.6 + s.z);
            p += vec3(sin(ang) * r, t * (0.05 + 0.08 * s.z) - 0.01 * t * t, cos(ang) * r);
            col = mix(vec3(1.0, 0.7, 0.88), vec3(1.0, 0.92, 0.7), s.z);
          } else if (k < 1.5) {
            p += vec3(sin(t * 2.0 + a) * 0.012 * s.y, -0.035 * t * (0.6 + 0.6 * s.z), cos(t * 1.7 + a) * 0.012 * s.y) + vec3(sin(a), 0.0, cos(a)) * 0.015 * s.w;
            col = vec3(1.0, 0.74, 0.36); sz = 0.0013; keep = step(s.z, 0.6);
          } else if (k < 2.5) {
            p += sph(s) * 0.045 * (1.0 - exp(-t * 5.0)) + vec3(0.0, 0.01 * t, 0.0);
            col = mix(vec3(1.0, 0.86, 1.0), vec3(0.76, 0.86, 1.0), s.z); sz = 0.0014; keep = step(s.w, 0.55);
          } else if (k < 3.5) {
            p += vec3(sin(a) * 0.02 * s.y * t, 0.03 * t * (0.5 + s.z), cos(a) * 0.02 * s.y * t);
            col = vec3(0.6, 1.0, 0.82); sz = 0.0012; keep = step(s.w, 0.5);
          } else if (k < 4.5) {
            p += sph(s) * 0.07 * (1.0 - exp(-t * 2.5)) * vec3(1.0, 0.5, 1.0) + vec3(0.0, 0.035 * t, 0.0);
            col = vec3(1.0, 0.76, 0.9);
          } else {
            p += vec3(sin(t * 1.5 + a) * 0.006, 0.02 * t, cos(t * 1.3 + a) * 0.006);
            col = vec3(0.82, 0.86, 1.0); sz = 0.0017; keep = step(s.w, 0.04);
          }
          float alive = step(0.0, t) * step(u, 1.0) * (1.0 - smoothstep(0.7, 1.0, u)) * smoothstep(0.0, 0.04, u) * keep;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float size = sz * (0.6 + 0.8 * s.z) * pxScale() / -mv.z;
          gl_PointSize = alive > 0.0 ? max(size, 1.5) : 0.0;
          vA = alive * clamp(size / 1.5, 0.3, 1.0) * (0.6 + 0.4 * sin(t * 9.0 + s.x * 30.0));
          vCol = col; vOccZ = -mv.z;
          gl_Position = alive > 0.0 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: FRAG,
    }));
    this.bursts.frustumCulled = false;
    this.group.add(this.bursts);
    this.next = 0;
  }

  burst(kind, pos) {
    const i = this.next++ % K;
    this.bu.uBO.value[i].copy(pos);
    this.bu.uBT.value[i] = shared.uTime.value;
    this.bu.uBK.value[i] = kind;
  }

  clear() { this.bu.uBT.value.fill(-100); }
}
