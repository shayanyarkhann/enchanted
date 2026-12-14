// 3D preview: the same garden on a virtual oak table, for phones without AR, desktops,
// the Claude viewer (which blocks the camera), and for headless testing.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/RoomEnvironment.js';

// The grain repeats across the table, so it has to tile without a seam: every line wobbles a whole
// number of times across the width (its two ends meet), and a line running over the top or bottom
// edge is drawn again on the opposite side.
function woodTexture() {
  const S = 1024, k1 = (2 * Math.PI) / S, k3 = 3 * k1;
  const c = document.createElement('canvas'); c.width = S; c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#7d5c42'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 520; i++) {
    const y = Math.random() * S, a = 0.04 + Math.random() * 0.12, w = 0.6 + Math.random() * 2.4;
    g.strokeStyle = Math.random() < 0.5 ? `rgba(60,38,24,${a})` : `rgba(170,128,92,${a})`;
    g.lineWidth = w;
    for (const oy of [0, -S, S]) {
      if (oy && (y + oy < -12 || y + oy > S + 12)) continue; // a copy only where it reaches into the canvas
      g.beginPath();
      for (let x = 0; x <= S; x += 32) g.lineTo(x, y + oy + Math.sin(x * k1 + i) * 6 + Math.sin(x * k3 + i * 1.7) * 2);
      g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2); t.anisotropy = 4;
  return t;
}

export class Preview {
  constructor(renderer, scene, camera, world) {
    this.renderer = renderer; this.scene = scene; this.camera = camera; this.world = world;
    const pm = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
    this.env = pm.fromScene(room, 0.04).texture;
    room.dispose(); pm.dispose(); // only the baked environment map is kept
    this.fog = new THREE.Fog('#241c2a', 1.1, 2.9);
    const bc = document.createElement('canvas'); bc.width = 4; bc.height = 256;
    const bg = bc.getContext('2d'), gr = bg.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, '#0d0b13'); gr.addColorStop(0.55, '#1c1726'); gr.addColorStop(1, '#251d2b');
    bg.fillStyle = gr; bg.fillRect(0, 0, 4, 256);
    this.bg = new THREE.CanvasTexture(bc); this.bg.colorSpace = THREE.SRGBColorSpace;
    this.table = new THREE.Mesh(new THREE.CircleGeometry(1.6, 96).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.62, color: '#d9c6b5' }));
    this.table.receiveShadow = true;
    this.controls = new OrbitControls(camera, renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.08, minDistance: 0.18, maxDistance: 1.6, maxPolarAngle: Math.PI * 0.47, enablePan: false, rotateSpeed: 0.6 });
    this.controls.target.set(0, 0.08, 0);
    this.controls.enabled = false;
    this.idleT = 0;
    this._tgt = new THREE.Vector3(); this._off = new THREE.Vector3();
    this.controls.addEventListener('start', () => { this.idleT = -1e9; });
    this.controls.addEventListener('end', () => { this.idleT = 0; });
  }

  enter() {
    const s = this.scene;
    s.environment = this.env; s.environmentIntensity = 0.45; s.background = this.bg;
    s.fog = this.fog;
    s.add(this.table);
    this.world.mode = 'preview';
    this.world.root.matrixAutoUpdate = true;
    this.world.root.position.set(0, 0, 0); this.world.root.rotation.set(0, 0, 0);
    this.world.catcher.visible = false;
    this.camera.position.set(0.0, 0.3, 0.46);
    this.controls.target.set(0, 0.06, 0);
    this.controls.enabled = true;
    this.controls.update();
    this.idleT = 0;
    this.active = true;
  }

  exit() {
    const s = this.scene;
    s.environment = null; s.background = null; s.fog = null;
    s.remove(this.table);
    this.controls.enabled = false;
    this.world.catcher.visible = true;
    this.active = false;
  }

  // gentle auto-framing while the person isn't steering: pull back as the garden grows
  update(dt) {
    if (!this.active) return;
    this.idleT += dt;
    const ph = this.world.phase, tr = this.world.tr;
    if (this.idleT > 2.5) {
      const tgt = ph === 'box' ? this._tgt.set(0, 0.04, 0) : this._tgt.set(0, tr > 3 ? 0.135 : 0.05, 0.02);
      const dist = ph === 'box' ? 0.4 : tr > 3 ? 0.84 : 0.48;
      const k = 1 - Math.exp(-dt * 0.8);
      this.controls.target.lerp(tgt, k);
      const off = this._off.copy(this.camera.position).sub(this.controls.target);
      off.setLength(off.length() + (dist - off.length()) * k);
      this.camera.position.copy(this.controls.target).add(off);
    }
    this.controls.update();
  }

  ray(clientX, clientY) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, this.camera);
    return rc.ray;
  }
}
