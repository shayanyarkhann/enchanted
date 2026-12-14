// The garden director: owns the anchored root, lighting rig, grounding (shadow catcher, contact
// shadows, light pool), the box, lilies, creature, motes, and the choreography between them.
import * as THREE from 'three';
import { clamp, lerp, seg, smooth, easeIn, easeOut, damp, radialTexture } from './util.js';
import { withOcclusion } from './occlusion.js';
import { shared, Lilies } from './lily.js';
import { DiscoveryBox, BOX } from './box.js';
import { Creature } from './creature.js';
import { Brain } from './brain.js';
import { Motes } from './motes.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const KEY_COLOR = new THREE.Color('#fff3e8'), KEY_INTENSITY = 2.2, HEMI_INTENSITY = 0.75;
const KEY_DIR = V(0.35, 0.85, 0.4).normalize();

// Free the GPU side of a retired garden: geometry and materials, plus the instance buffers of
// instanced meshes and the bone textures of skeletons, which geometry.dispose() does not cover.
function disposeTree(o) {
  const mats = new Set();
  o.traverse((n) => {
    if (n.isInstancedMesh) n.dispose(); // instanceMatrix / instanceColor buffers
    else if (n.isSkinnedMesh && n.skeleton) n.skeleton.dispose(); // bone texture (shared skeletons dispose safely twice)
    if (n.geometry) n.geometry.dispose();
    for (const m of [n.material, n.customDepthMaterial, n.customDistanceMaterial].flat()) if (m) mats.add(m);
  });
  mats.forEach((m) => m.dispose());
}

export class World {
  constructor(scene, { onPhase = () => {}, mode = 'preview' } = {}) {
    this.scene = scene; this.onPhase = onPhase; this.mode = mode;
    this.root = new THREE.Group(); this.root.visible = false; scene.add(this.root);
    this.content = new THREE.Group(); this.root.add(this.content);
    this.phase = 'empty'; this.tr = 0; this.fx = {}; this.known = [];
    this.seed = (Math.floor(Math.random() * 1e6) % 9973) + 1;
    this._lights(scene);
    this._ground();
    this.box = new DiscoveryBox(); this.content.add(this.box.group);
    this.motes = new Motes(); this.content.add(this.motes.group);
    this._buildLife(this.seed);
  }

  _buildLife(seed) {
    if (this.lilies) { this.content.remove(this.lilies.group); disposeTree(this.lilies.group); }
    if (this.creature) { this.content.remove(this.creature.group); disposeTree(this.creature.group); }
    this.lilies = new Lilies({ seed, bedY: BOX.bedY });
    this.lilies.group.visible = false;
    this.content.add(this.lilies.group);
    this.creature = new Creature(seed);
    this.creature.group.visible = false;
    this.content.add(this.creature.group);
    const env = {
      groundY: (x, z) => this.groundY(x, z),
      walkable: (x, z) => this.walkable(x, z),
      toWorld: (v) => this.root.localToWorld(v),
      lilies: this.lilies, box: this.box, bedY: BOX.bedY,
      emergePoint: V(-0.02, BOX.bedY, -0.03),
      motes: (k, p) => this.motes.burst(k, p),
      boxOpen: () => this.box.tOpen > 2.8,
      onLiving: () => this.setPhase('living'),
    };
    this.brain = new Brain(this.creature, env, seed);
    this.brain.hide();
  }

  _lights(scene) {
    const key = new THREE.DirectionalLight(KEY_COLOR, KEY_INTENSITY);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.radius = 5; key.shadow.blurSamples = 12;
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.0025;
    Object.assign(key.shadow.camera, { left: -0.32, right: 0.32, top: 0.32, bottom: -0.32, near: 0.05, far: 2.5 });
    this.keyTarget = new THREE.Object3D(); this.keyTarget.position.set(0, 0.08, 0); this.root.add(this.keyTarget);
    key.target = this.keyTarget;
    scene.add(key);
    this.key = key;
    this.keyDir = KEY_DIR.clone();
    this.keyDirGoal = this.keyDir.clone();
    this.hemi = new THREE.HemisphereLight('#f2eeff', '#4a3a2e', HEMI_INTENSITY);
    scene.add(this.hemi);
    this.glow = new THREE.PointLight('#ff9fd0', 0, 0.5, 2);
    this.glow.position.set(0, 0.05, 0);
    this.content.add(this.glow);
  }

  // light estimate from AR (world-space direction toward the light, linear color, intensity);
  // setEstimate(null) when there is none: the rig eases back to its own soft studio light
  setEstimate(dir, color, intensity) {
    if (!dir) { this.est = null; this.keyDirGoal.copy(KEY_DIR); return; }
    const e = this.est || (this.est = { color: new THREE.Color(), intensity: 1 });
    e.color.copy(color); e.intensity = intensity;
    const d = this.keyDirGoal.copy(dir).normalize();
    if (d.y < 0.45) { d.y = 0.45; d.normalize(); } // keep shadows readable and on the table
  }

  // the studio rig as it is before any estimate (on entering a mode, so nothing carries over)
  resetLighting() {
    this.est = null;
    this.key.color.copy(KEY_COLOR); this.key.intensity = KEY_INTENSITY;
    this.hemi.intensity = HEMI_INTENSITY;
    this.keyDir.copy(KEY_DIR); this.keyDirGoal.copy(KEY_DIR);
  }

  _ground() {
    const occ = (m, k) => withOcclusion(m, k, null, 'alpha');
    this.catcher = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.2).rotateX(-Math.PI / 2), occ(new THREE.ShadowMaterial({ opacity: 0.3, depthWrite: false }), 'catcher'));
    this.catcher.receiveShadow = true; this.catcher.position.y = 0.0002; this.catcher.renderOrder = -1;
    this.root.add(this.catcher);
    const blobTex = radialTexture([[0, 'rgba(0,0,0,0.62)'], [0.42, 'rgba(0,0,0,0.3)'], [1, 'rgba(0,0,0,0)']]);
    const blob = (size, op, key) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), occ(new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: op }), key)); m.position.y = 0.0004; m.renderOrder = -1; this.content.add(m); return m; };
    this.boxBlob = blob(0.14, 0.75, 'blobA');
    this.panelBlob = blob(0.25, 0.0, 'blobB');
    this.critBlob = blob(0.075, 0.0, 'blobC');
    const poolTex = radialTexture([[0, 'rgba(255,190,226,0.95)'], [0.35, 'rgba(255,150,210,0.35)'], [1, 'rgba(255,140,200,0)']]);
    this.pool = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.44).rotateX(-Math.PI / 2), occ(new THREE.MeshBasicMaterial({ map: poolTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.2 }), 'pool'));
    this.pool.position.y = 0.0006; this.pool.renderOrder = -1; this.content.add(this.pool);
    const ringTex = radialTexture([[0, 'rgba(255,200,235,0)'], [0.74, 'rgba(255,200,235,0)'], [0.86, 'rgba(255,225,245,0.9)'], [1, 'rgba(255,200,235,0)']]);
    this.ring = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), occ(new THREE.MeshBasicMaterial({ map: ringTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }), 'ring'));
    this.ring.position.y = 0.0008; this.ring.renderOrder = -1; this.content.add(this.ring);
    for (const m of [this.boxBlob, this.panelBlob, this.critBlob, this.pool, this.ring]) m.frustumCulled = false;
  }

  setPhase(p) { if (this.phase !== p) { this.phase = p; this.onPhase(p); } }

  groundY(x, z) {
    const r = Math.hypot(x, z), open = smooth(seg(this.box.tOpen, 2.6, 3.0));
    if (r < BOX.R * 0.78) return BOX.bedY - 0.0005;
    if (r < BOX.R * 0.87 + BOX.H) return BOX.tw * open;
    return 0;
  }

  walkable(x, z) {
    const r = Math.hypot(x, z);
    if (r > 0.3) return false;
    if (this.mode !== 'ar') return r < 0.26;
    if (r < 0.1) return true;
    for (const p of this.known) if ((p.x - x) ** 2 + (p.z - z) ** 2 < 0.0025) return true;
    return false;
  }

  // surface sample in root-local space (AR only): grows the creature's safe walking area
  addKnown(p) {
    if (Math.abs(p.y) > 0.015 || this.known.length > 400) return;
    for (const q of this.known) if ((q.x - p.x) ** 2 + (q.z - p.z) ** 2 < 0.0004) return;
    this.known.push(p.clone().setY(0));
  }

  // the garden moved (from root matrix `from` to `to`): carry the known samples into the new frame,
  // keeping only those that still lie on the new spot's surface and within walking reach
  rebaseKnown(from, to) {
    const m = new THREE.Matrix4().copy(to).invert().multiply(from), p = V();
    this.known = this.known.filter((k) => {
      p.copy(k).applyMatrix4(m);
      if (Math.abs(p.y) > 0.015 || Math.hypot(p.x, p.z) > 0.31) return false;
      k.set(p.x, 0, p.z);
      return true;
    });
  }

  // call after the root transform has been set (by the AR anchor or the preview)
  // (also when a garden is placed again: everything starts from a closed box, nothing carries over)
  place() {
    this.root.visible = true;
    this.content.scale.setScalar(1);
    this.box.reset();
    this.tr = 0; this.fx = {}; this.leaveT = 0;
    this.lilies.group.visible = false; this.lilies.reset();
    this.brain.reset();
    this.motes.uni.uMode.value = 0; this.motes.clear();
    this.glow.intensity = 0;
    this.ringT = 0;
    this.setPhase('box');
  }

  startReveal() { if (this.phase === 'box') { this.box.open(); this.tr = 0; this.fx = {}; this.setPhase('reveal'); } }

  // nothing to leave while already leaving, or while no garden is out (the root is hidden)
  leave(next) { if (this.phase === 'leaving' || !this.root.visible) return false; this.leaveT = 0; this.leaveNext = next; this.motes.burst(4, V(0, 0.08, 0)); this.motes.burst(2, V(0, 0.05, 0)); this.setPhase('leaving'); return true; }

  tap(rayWorld) {
    if (!this.root.visible) return null;
    this.root.updateMatrixWorld(true);
    const rl = rayWorld.clone().applyMatrix4(this.root.matrixWorld.clone().invert());
    if (this.phase === 'box') return this.box.hit(rl) ? (this.startReveal(), 'box') : null;
    if (this.phase !== 'living' && this.phase !== 'reveal') return null;
    if (this.creature.group.visible) for (const p of this.creature.proxies()) if (rayWorld.distanceSqToPoint(p.c) < p.r * p.r) { this.brain.onTap(); return 'creature'; }
    const hi = this.lilies.pick(rl);
    if (hi >= 0) {
      const pos = this.lilies.poke(hi).clone();
      this.motes.burst(1, pos); this.motes.burst(2, pos);
      const st = this.lilies.heads[hi].stem, main = st.parent || st;
      this.brain.onFlower(this.lilies.main.indexOf(main), pos);
      return 'flower';
    }
    const pt = V();
    if (rl.intersectPlane(new THREE.Plane(V(0, 1, 0), 0), pt) && Math.hypot(pt.x, pt.z) < 0.32 && Math.hypot(pt.x, pt.z) > 0.06) {
      this.motes.burst(2, pt.clone().setY(0.004));
      this.brain.onPoint(pt);
      return 'point';
    }
    return null;
  }

  update(dt, time, camWorld) {
    shared.uTime.value = time;
    this.root.updateMatrixWorld(true);
    const T = this._t || (this._t = { cam: V(), kt: V(), n: V(), c: V() });
    const camLocal = this.root.worldToLocal(T.cam.copy(camWorld));
    const once = (k, f) => { if (!this.fx[k]) { this.fx[k] = 1; f(); } };

    // lighting follows the (smoothed) estimate, and eases back to the studio rig without one
    this.keyDir.lerp(this.keyDirGoal, 1 - Math.exp(-dt * 1.5)).normalize();
    if (this.est) {
      this.key.color.copy(this.est.color);
      this.key.intensity = damp(this.key.intensity, clamp(this.est.intensity, 0.4, 3.2), 2, dt);
      this.hemi.intensity = damp(this.hemi.intensity, 0.0, 2, dt);
    } else {
      this.key.color.lerp(KEY_COLOR, 1 - Math.exp(-2 * dt));
      this.key.intensity = damp(this.key.intensity, KEY_INTENSITY, 2, dt);
      this.hemi.intensity = damp(this.hemi.intensity, HEMI_INTENSITY, 2, dt);
    }
    const kt = T.kt; this.keyTarget.getWorldPosition(kt);
    this.key.position.copy(kt).addScaledVector(this.keyDir, 1.0);
    shared.uKeyDir.value.copy(this.keyDir);
    shared.uKeyCol.value.copy(this.key.color).multiplyScalar(this.key.intensity / 2.2);

    if (!this.root.visible) return;
    this.box.update(dt, time, camWorld);
    // arrival ripple
    if (this.ringT != null && this.ringT < 1.6) {
      this.ringT += dt;
      const u = seg(this.ringT, 0.1, 1.5);
      this.ring.scale.setScalar(lerp(0.05, 0.36, easeOut(u)));
      this.ring.material.opacity = 0.9 * Math.sin(u * Math.PI);
    } else this.ring.material.opacity = 0;

    const pulse = 0.5 + 0.5 * Math.sin(time * 1.9);
    let poolOp = 0.16 + 0.1 * pulse;
    if (this.phase === 'reveal' || this.phase === 'living') {
      this.tr += dt;
      const t = this.tr;
      if (this.box.tOpen > 1.35) once('lid', () => this.motes.burst(4, V(0, BOX.H + 0.012, 0)));
      if (t > 2.3) once('burst', () => { this.motes.burst(0, V(0, BOX.bedY + 0.004, 0)); this.motes.burst(0, V(0, BOX.bedY + 0.01, 0)); });
      if (t > 2.4) this.lilies.group.visible = true;
      this.lilies.setGrowth(smooth(seg(t, 2.5, 6.6)));
      if (t > 5.6) this.lilies.bloomClock = t - 5.6;
      this.motes.uni.uMode.value = smooth(seg(t, 3.0, 7.5));
      const peak = smooth(seg(t, 2.0, 3.0)) * (1 - 0.65 * smooth(seg(t, 4.0, 10.0)));
      this.glow.intensity = 0.05 * peak + 0.012 * pulse * smooth(seg(t, 6, 10));
      poolOp = lerp(poolOp, 0.95, peak);
      if (t > 8.4 && this.brain.state === 'hidden') this.brain.startEmerge();
    } else this.glow.intensity = 0;
    if (this.phase === 'leaving') {
      this.leaveT += dt;
      const s = 1 - easeIn(seg(this.leaveT, 0, 0.8));
      this.content.scale.setScalar(Math.max(s, 1e-3));
      if (this.leaveT > 0.95) {
        this.seed += 1;
        this._buildLife(this.seed);
        if (this.leaveNext === 'rediscover') this.place();
        else { this.root.visible = false; this.content.scale.setScalar(1); this.setPhase('empty'); }
        return;
      }
    }
    this.pool.material.opacity = poolOp;
    const open = smooth(seg(this.box.tOpen, 1.8, 3.2));
    this.boxBlob.material.opacity = lerp(0.75, 0.5, open);
    this.panelBlob.material.opacity = 0.32 * open;

    if (this.lilies.group.visible) this.lilies.update(dt, time);
    this.brain.update(dt, time, camLocal, camWorld);
    // emergence clip plane: nothing of the creature shows below the moss while it pushes up
    if (this.brain.state === 'emerge' && this.brain.sink > 0.0005) {
      const n = T.n.set(0, 1, 0).transformDirection(this.root.matrixWorld);
      this.creature.setClip(this.root.localToWorld(T.c.set(0, BOX.bedY - 0.0004, 0)), n);
    } else this.creature.setClip(null);
    // contact shadow follows the creature
    const cv = this.creature.group.visible && this.brain.sink < 0.01;
    this.critBlob.material.opacity = damp(this.critBlob.material.opacity, cv ? 0.55 : 0, 6, dt);
    this.critBlob.position.set(this.brain.pos.x + Math.sin(this.brain.yaw) * 0.006, this.brain.gy + 0.0005, this.brain.pos.z + Math.cos(this.brain.yaw) * 0.006);
    this.critBlob.rotation.y = this.brain.yaw;
  }
}
