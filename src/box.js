// The discovery box: a small hexagonal walnut-and-brass keepsake box. Through a frosted oval
// window in its lid, two small eyes peek out and follow you. When tapped, it trembles, the lid
// dissolves into light and the six walls unfold onto the table like petals, revealing a moss bed.
import * as THREE from 'three';
import { GLSL_NOISE, clamp, lerp, seg, smooth, easeOut, easeInOut } from './util.js';
import { withOcclusion } from './occlusion.js';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { shared } from './lily.js';

export const BOX = { R: 0.05, H: 0.04, tw: 0.0035, baseH: 0.004, bedY: 0.0085 };
const { R, H, tw, baseH } = BOX;
const A = R * Math.cos(Math.PI / 6); // apothem
const LID_Y = H + 0.0012; // a hair-thin gap where light leaks out
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const C = (h) => new THREE.Color(h);

// hex corner k sits at angle 30deg + 60k from +Z toward +X, so a flat wall faces +Z (the viewer)
function hexShape(r) {
  const s = new THREE.Shape();
  for (let k = 0; k < 6; k++) {
    const f = Math.PI / 6 + k * Math.PI / 3;
    const x = r * Math.sin(f), y = -r * Math.cos(f); // shape y maps to -z after rotateX(-90deg)
    k ? s.lineTo(x, y) : s.moveTo(x, y);
  }
  s.closePath();
  return s;
}
function hexSlab(r, h, bevel = 0.0006) {
  const g = new THREE.ExtrudeGeometry(hexShape(r - bevel), { depth: h - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2 });
  g.rotateX(-Math.PI / 2); g.translate(0, bevel, 0);
  return g;
}

function woodMat(key, { dissolve = false, inlay = false, light = false } = {}) {
  const u = { uDissolve: { value: 0 }, uWoodA: { value: C(light ? '#8a6343' : '#24150c') }, uWoodB: { value: C(light ? '#b48b5e' : '#57341d') }, uGlowCol: { value: C('#ffb8de') } };
  const mat = new THREE.MeshPhysicalMaterial({ roughness: light ? 0.6 : 0.4, clearcoat: light ? 0.15 : 0.75, clearcoatRoughness: 0.2 });
  withOcclusion(mat, key, (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vObj; varying vec2 vUv2;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvObj = position; vUv2 = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GLSL_NOISE + 'varying vec3 vObj; varying vec2 vUv2; uniform float uDissolve; uniform vec3 uWoodA, uWoodB, uGlowCol; float gInlay = 0.0; float gDis = 1.0;\n')
      .replace('#include <color_fragment>', `#include <color_fragment>
      {
        ${dissolve ? 'float dn = vnoise(vObj * 650.0) * 0.7 + vnoise(vObj * 2100.0) * 0.3; if (dn < uDissolve) discard; gDis = uDissolve > 0.001 ? smoothstep(uDissolve, uDissolve + 0.07, dn) : 1.0;' : ''}
        vec3 p = vObj * ${light ? '0.35' : '1.0'};
        float n = fbm(p * vec3(60.0, 420.0, 60.0));
        float g = sin(p.y * 900.0 + n * 9.0 + sin(p.x * 80.0) * 1.5);
        float rings = smoothstep(-0.2, 1.0, g) * 0.55 + n * 0.45;
        vec3 col = mix(uWoodA, uWoodB, rings) * (0.85 + 0.3 * vnoise(p * vec3(30.0, 2000.0, 30.0)));
        ${inlay ? `vec2 q = abs(vUv2 - vec2(0.0, ${(H / 2).toFixed(5)})) - vec2(${(R / 2 - 0.0045).toFixed(5)}, ${(H / 2 - 0.0045).toFixed(5)});
        gInlay = 1.0 - smoothstep(0.00035, 0.0007, abs(max(q.x, q.y)));
        col = mix(col, vec3(0.72, 0.52, 0.26), gInlay);` : ''}
        diffuseColor.rgb = col;
      }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = mix(roughnessFactor, 0.3, gInlay);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n\tmetalnessFactor = mix(metalnessFactor, 1.0, gInlay);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += uGlowCol * (1.0 - gDis) * 2.5;');
  });
  mat.userData.u = u;
  return mat;
}

function dissolvable(mat, key) {
  const u = { uDissolve: { value: 0 }, uGlowCol: { value: C('#ffb8de') } };
  withOcclusion(mat, key, (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vObj;').replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvObj = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + GLSL_NOISE + 'varying vec3 vObj; uniform float uDissolve; uniform vec3 uGlowCol; float gDis = 1.0;\n')
      .replace('#include <color_fragment>', '#include <color_fragment>\n\t{ float dn = vnoise(vObj * 650.0) * 0.7 + vnoise(vObj * 2100.0) * 0.3; if (dn < uDissolve) discard; gDis = uDissolve > 0.001 ? smoothstep(uDissolve, uDissolve + 0.07, dn) : 1.0; }')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += uGlowCol * (1.0 - gDis) * 2.5;');
  });
  mat.userData.u = u;
  return mat;
}

export class DiscoveryBox {
  constructor() {
    this.group = new THREE.Group();
    this.body = new THREE.Group(); this.group.add(this.body);
    this.tOpen = -1; this.appearT = 0;
    this.uReveal = { value: 0 }; this.uSpore = { value: 0.25 }; this.uHeave = { value: new THREE.Vector4(0, 0, 0, 0) };
    this._build();
  }

  _build() {
    const wood = woodMat('wood');
    const woodPanel = woodMat('woodPanel', { inlay: true });
    const brass = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#c39a55'), metalness: 1, roughness: 0.3, clearcoat: 0.3 }), 'brass');
    this.mats = { wood, woodPanel, brass };

    // base plate inside the walls
    const base = new THREE.Mesh(hexSlab(R - tw - 0.0004, baseH), wood);
    this.body.add(base);

    // moss bed: hex-bounded mound with spores, can heave where the creature pushes up
    this.moss = new THREE.Mesh(this._mossGeo(), this._mossMat());
    this.body.add(this.moss);

    // velvet with gold filigree for the inner faces of the walls
    const velvet = withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#1a1440'), roughness: 0.9, sheen: 1, sheenColor: C('#8072ff'), sheenRoughness: 0.45 }), 'velvet', (sh) => {
      Object.assign(sh.uniforms, { uReveal: this.uReveal, uTime: shared.uTime });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vUv2;').replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvUv2 = uv;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vUv2; uniform float uReveal, uTime; float gPat = 0.0;\n')
        .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 p = vec2((vUv2.x - 0.5) * 1.25, vUv2.y + 0.2);
          float ang = atan(p.x, p.y), rr = length(p);
          float rays = (1.0 - smoothstep(0.0, 0.07, abs(fract(ang / 0.19 + 0.5) - 0.5))) * smoothstep(0.3, 0.45, rr) * (1.0 - smoothstep(0.9, 1.0, rr));
          float arcs = (1.0 - smoothstep(0.0, 0.012, abs(rr - 0.58))) + (1.0 - smoothstep(0.0, 0.01, abs(rr - 0.95)));
          vec2 b = abs(vUv2 - 0.5);
          float border = 1.0 - smoothstep(0.0, 0.012, abs(max(b.x * 1.0, b.y) - 0.44));
          gPat = clamp(max(max(rays * 0.75, arcs), border), 0.0, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.66, 0.36), gPat * 0.8);
        }`)
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n\tmetalnessFactor = mix(metalnessFactor, 0.9, gPat * 0.8);')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          { vec2 p = vec2((vUv2.x - 0.5) * 1.25, vUv2.y + 0.2);
            totalEmissiveRadiance += vec3(1.0, 0.72, 0.5) * gPat * uReveal * (0.35 + 0.25 * sin(uTime * 1.6 - length(p) * 9.0)); }`);
    });

    // six walls hinged at their bottom outer edge
    const w = R - 0.0006, bev = 0.0005;
    const rect = new THREE.Shape(); rect.moveTo(-w / 2 + bev, bev); rect.lineTo(w / 2 - bev, bev); rect.lineTo(w / 2 - bev, H - bev); rect.lineTo(-w / 2 + bev, H - bev); rect.closePath();
    const panelGeo = new THREE.ExtrudeGeometry(rect, { depth: tw - 2 * bev, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 2 });
    panelGeo.translate(0, 0, -tw + bev);
    const velvetGeo = new THREE.PlaneGeometry(w - 0.004, H - 0.005); velvetGeo.rotateY(Math.PI); velvetGeo.translate(0, H / 2, -tw - 0.00015);
    const postGeo = new THREE.CylinderGeometry(0.002, 0.002, H + 0.002, 14); postGeo.translate(w / 2, (H + 0.002) / 2, -tw / 2);
    const finialGeo = new THREE.SphereGeometry(0.0026, 14, 10); finialGeo.translate(w / 2, H + 0.0035, -tw / 2);
    const trimGeo = new THREE.BoxGeometry(w - 0.002, 0.0014, tw + 0.0006); trimGeo.translate(0, H - 0.0004, -tw / 2);
    const brassGeo = mergeGeometries([postGeo, finialGeo, trimGeo]);
    this.panels = [];
    for (let k = 0; k < 6; k++) {
      const phi = k * Math.PI / 3;
      const hinge = new THREE.Group();
      hinge.position.set(Math.sin(phi) * A, 0, Math.cos(phi) * A);
      hinge.rotation.y = phi;
      const p = new THREE.Group(); hinge.add(p);
      for (const [g, m] of [[panelGeo, woodPanel], [velvetGeo, velvet], [brassGeo, brass]]) p.add(new THREE.Mesh(g, m));
      this.body.add(hinge);
      this.panels.push(p);
    }
    this.velvet = velvet;

    // lid: slab, plinth, oval glass window with brass rim, and the peeking eyes below the glass
    this.lid = new THREE.Group(); this.lid.position.y = LID_Y; this.body.add(this.lid);
    const lidWood = woodMat('lidWood', { dissolve: true });
    const lidBrass = dissolvable(new THREE.MeshPhysicalMaterial({ color: C('#c39a55'), metalness: 1, roughness: 0.28 }), 'lidBrass');
    const glass = dissolvable(new THREE.MeshPhysicalMaterial({ color: C('#e9e2ff'), roughness: 0.32, metalness: 0, transparent: true, opacity: 0.32, clearcoat: 1, clearcoatRoughness: 0.15, depthWrite: false }), 'glass');
    this.lidMats = [lidWood, lidBrass, glass];
    const lidT = 0.005;
    this.lid.add(new THREE.Mesh(hexSlab(R + 0.0016, lidT), lidWood));
    const plinth = new THREE.Mesh(hexSlab(R * 0.64, 0.0026, 0.0005), lidWood); plinth.position.y = lidT - 0.0004; this.lid.add(plinth);
    const top = lidT + 0.0022;
    const ex = 0.0185, ez = 0.0135;
    const pts = []; for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; pts.push(V(Math.cos(a) * ex, 0, Math.sin(a) * ez)); }
    const rim = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), 64, 0.0011, 8, true), lidBrass); rim.position.y = top; this.lid.add(rim);
    const dome = new THREE.SphereGeometry(1, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2); dome.scale(ex, 0.0055, ez);
    const glassMesh = new THREE.Mesh(dome, glass); glassMesh.position.y = top; glassMesh.renderOrder = 3; this.lid.add(glassMesh);
    // dark cavity with a soft magenta glow, and two eyes
    const cav = new THREE.CircleGeometry(1, 40); cav.rotateX(-Math.PI / 2); cav.scale(ex * 0.98, 1, ez * 0.98);
    this.cavityMat = dissolvable(new THREE.MeshPhysicalMaterial({ color: C('#0c0816'), roughness: 1, emissive: C('#3a0f3a'), emissiveIntensity: 1 }), 'cavity');
    const cavity = new THREE.Mesh(cav, this.cavityMat); cavity.position.y = top + 0.0003; this.lid.add(cavity);
    this.lidMats.push(this.cavityMat);
    const eyeMat = dissolvable(new THREE.MeshPhysicalMaterial({ color: C('#07040c'), roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05, emissive: C('#2a1050'), emissiveIntensity: 0.6 }), 'peekEye');
    const sparkMat = new THREE.MeshBasicMaterial({ color: C('#ffffff') });
    this.lidMats.push(eyeMat);
    this.eyes = [];
    for (const sx of [-1, 1]) {
      const e = new THREE.Group(); e.position.set(sx * 0.0052, top + 0.0012, 0.001);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.0029, 18, 12), eyeMat);
      const spark = new THREE.Mesh(new THREE.SphereGeometry(0.00065, 8, 6), sparkMat);
      e.add(ball); e.add(spark);
      this.lid.add(e);
      this.eyes.push({ g: e, ball, spark });
    }
    this.blink = 0; this.nextBlink = 1.5;

    // seam of light between the lid and the walls
    const seamPts = []; for (let k = 0; k <= 6; k++) { const f = Math.PI / 6 + k * Math.PI / 3; seamPts.push(V(Math.sin(f) * (R - 0.0022), H + 0.0006, Math.cos(f) * (R - 0.0022))); }
    this.seamMat = new THREE.MeshBasicMaterial({ color: C('#ffc6e6'), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
    const seam = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(seamPts, false, 'catmullrom', 0), 60, 0.0006, 5, false), this.seamMat);
    this.body.add(seam); this.seam = seam;

    this.body.traverse((o) => { if (o.isMesh) { o.castShadow = [wood, woodPanel, lidWood].includes(o.material); o.receiveShadow = true; } });
    this.proxy = new THREE.Sphere(V(0, H * 0.6, 0), 0.075);
  }

  _mossGeo() {
    const NR = 16, NS = 54, inner = A - tw - 0.0006;
    const pos = [], idx = [];
    const hexR = (psi) => { const s = Math.PI / 3; const d = ((psi % s) + s) % s - s / 2; return inner / Math.cos(d); };
    const h = (x, z, f) => baseH + 0.0042 * Math.pow(Math.max(0, 1 - f * f), 0.7) + 0.0007 * (Math.sin(x * 900) * Math.cos(z * 760) + Math.sin((x + z) * 1500) * 0.5);
    pos.push(0, h(0, 0, 0), 0);
    for (let i = 1; i <= NR; i++) {
      const f = i / NR;
      for (let j = 0; j < NS; j++) {
        const psi = j / NS * Math.PI * 2, rr = f * hexR(psi);
        const x = Math.sin(psi) * rr, z = Math.cos(psi) * rr;
        pos.push(x, i === NR ? baseH + 0.0004 : h(x, z, f), z);
      }
    }
    for (let j = 0; j < NS; j++) idx.push(0, 1 + j, 1 + (j + 1) % NS);
    for (let i = 1; i < NR; i++) for (let j = 0; j < NS; j++) {
      const a = 1 + (i - 1) * NS + j, b = 1 + (i - 1) * NS + (j + 1) % NS, c = a + NS, d = b + NS;
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }

  _mossMat() {
    return withOcclusion(new THREE.MeshPhysicalMaterial({ color: C('#4d6b25'), roughness: 0.95, sheen: 1, sheenColor: C('#c6ec86'), sheenRoughness: 0.6 }), 'moss', (sh) => {
      Object.assign(sh.uniforms, { uSpore: this.uSpore, uHeave: this.uHeave, uTime: shared.uTime });
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vObj; uniform vec4 uHeave;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvec2 dh = position.xz - uHeave.xz; transformed.y += uHeave.w * exp(-dot(dh, dh) / 0.00012); vObj = transformed;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + GLSL_NOISE + 'varying vec3 vObj; uniform float uSpore, uTime; float gMoss = 0.0;\n')
        .replace('#include <color_fragment>', `#include <color_fragment>
        { float n = fbm(vObj * 520.0); gMoss = n;
          vec3 c = mix(vec3(0.09, 0.15, 0.03), vec3(0.32, 0.42, 0.1), n);
          c = mix(c, vec3(0.45, 0.5, 0.16), smoothstep(0.62, 0.8, fbm(vObj * 180.0 + 4.0)) * 0.5);
          diffuseColor.rgb = c; }`)
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n\tnormal = bumpNormal(-vViewPosition, normal, vnoise(vObj * 3500.0) * 0.6 + gMoss * 0.4, 0.0012, faceDirection);')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        { vec2 cl = cell2(vObj.xz * 900.0);
          float tw = 0.5 + 0.5 * sin(uTime * (1.5 + cl.y * 3.0) + cl.y * 40.0);
          totalEmissiveRadiance += vec3(0.55, 1.0, 0.8) * (1.0 - smoothstep(0.05, 0.14, cl.x)) * step(0.55, cl.y) * tw * uSpore; }`);
    });
  }

  reset() {
    this.tOpen = -1; this.appearT = 0;
    this.lid.visible = true;
    for (const m of this.lidMats) m.userData.u.uDissolve.value = 0;
    this.lid.position.y = LID_Y; this.lid.rotation.set(0, 0, 0);
    for (const p of this.panels) p.rotation.x = 0;
    this.uReveal.value = 0; this.uSpore.value = 0.25; this.uHeave.value.set(0, 0, 0, 0);
    this.body.rotation.set(0, 0, 0);
    for (const e of this.eyes) e.g.visible = true;
  }

  // ray in box-local space
  hit(ray) { return this.tOpen < 0 && ray.intersectsSphere(this.proxy); }

  open() { if (this.tOpen < 0) this.tOpen = 0; }

  // camWorld: camera position in world space
  update(dt, time, camWorld) {
    // arrival: rise and settle
    this.appearT += dt;
    const a = this.appearT;
    const s = a < 0.9 ? Math.max(1e-4, 1 + 1.15 * Math.pow(seg(a, 0, 0.9) - 1, 3) + 0.15 * Math.sin(seg(a, 0, 0.9) * Math.PI)) : 1;
    this.body.scale.setScalar(s);
    this.body.rotation.y = (1 - easeOut(seg(a, 0, 1.1))) * -1.2;

    // idle breath of the seam glow
    const breath = 0.5 + 0.5 * Math.sin(time * 1.9);
    let seamGlow = 0.35 + 0.35 * breath;

    // eyes under the glass: track the viewer, blink now and then
    if (this.lid.visible) {
      this.nextBlink -= dt;
      if (this.nextBlink < 0) { this.blink = 0.16; this.nextBlink = 1.8 + Math.random() * 3.5; }
      this.blink = Math.max(0, this.blink - dt);
      const lidOpen = this.blink > 0 ? 0.12 : 1;
      for (const e of this.eyes) {
        e.g.lookAt(camWorld);
        e.ball.scale.set(1, lidOpen, 1);
        e.spark.position.set(-0.0011, 0.0013 * lidOpen, 0.0024);
        e.spark.visible = lidOpen > 0.5;
      }
    }

    const t = this.tOpen;
    if (t >= 0) {
      this.tOpen += dt;
      // anticipation: tremble
      const tr = seg(t, 0, 0.95);
      const amp = t < 0.95 ? 0.035 * Math.sin(tr * Math.PI) : 0;
      this.body.rotation.x = amp * Math.sin(t * 31);
      this.body.rotation.z = amp * Math.sin(t * 27 + 1.3);
      seamGlow = lerp(seamGlow, 2.2, smooth(seg(t, 0, 0.9)));
      for (const e of this.eyes) e.g.visible = t < 0.75;
      // lid lifts and dissolves into light
      const lift = easeOut(seg(t, 0.9, 1.9));
      this.lid.position.y = LID_Y + 0.024 * lift;
      this.lid.rotation.x = 0.1 * lift; this.lid.rotation.z = -0.06 * lift;
      const dis = smooth(seg(t, 1.3, 2.3));
      for (const m of this.lidMats) m.userData.u.uDissolve.value = dis;
      this.lid.visible = dis < 0.999;
      // walls unfold one after another, land on the table and bounce once
      this.panels.forEach((p, k) => {
        const u = seg(t, 1.75 + k * 0.08, 2.75 + k * 0.08);
        const land = 1 - Math.pow(1 - u, 3);
        const after = Math.max(0, t - (2.75 + k * 0.08));
        const bounce = after > 0 ? 0.09 * Math.exp(-after * 7) * Math.abs(Math.sin(after * 13)) : 0;
        p.rotation.x = (Math.PI / 2) * land - bounce;
      });
      seamGlow *= 1 - seg(t, 1.8, 2.6);
      this.uReveal.value = smooth(seg(t, 2.1, 3.6));
      this.uSpore.value = lerp(0.25, 1.0, smooth(seg(t, 2.3, 3.8)));
    }
    this.seamMat.opacity = Math.min(1, seamGlow);
    this.seam.visible = seamGlow > 0.01;
    this.cavityMat.emissiveIntensity = 0.7 + 0.5 * breath;
  }
}
