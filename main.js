// Enchanted — boot, modes (intro / AR / 3D preview), UI, render loop, adaptive quality, test hooks.
import * as THREE from 'three';
import { World } from './world.js';
import { occ } from './occlusion.js';
import { ARSession, arSupport } from './xr.js';
import { Preview } from './preview.js';

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const TEST = q.has('test');
const XRTEST = q.has('xrtest'); // emulated-AR harness (tools/xrtest.py)
const SPEED = +q.get('speed') || 1;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// ---------- renderer & scene
const W0 = TEST ? +q.get('w') || 540 : innerWidth, H0 = TEST ? +q.get('h') || 720 : innerHeight;
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: TEST || XRTEST });
renderer.setPixelRatio(TEST ? 1 : Math.min(devicePixelRatio, 2));
renderer.setSize(W0, H0);
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.localClippingEnabled = true;
renderer.xr.enabled = true;
renderer.xr.setFramebufferScaleFactor(0.9);
$('stage').appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(48, W0 / H0, 0.01, 40);

// ---------- UI helpers
const ui = {
  hintT: null,
  hint(text, secs = 0, phone = false) {
    clearTimeout(this.hintT);
    const h = $('hint');
    if (!text) { h.classList.remove('on'); return; }
    $('hintText').textContent = text; h.classList.toggle('noph', !phone); h.classList.add('on');
    if (secs) this.hintT = setTimeout(() => h.classList.remove('on'), secs * 1000);
  },
  toastT: null,
  toast(text, secs = 5) {
    clearTimeout(this.toastT);
    const t = $('toast');
    if (!text) { t.classList.remove('on'); return; }
    t.textContent = text; t.classList.add('on');
    if (secs) this.toastT = setTimeout(() => t.classList.remove('on'), secs * 1000);
  },
  bar(on) { $('bar').classList.toggle('on', on); },
};
const NOTICES = {
  'no-depth': 'This phone can’t sense depth, so the garden always draws in front of real objects.',
  'no-light': 'Light estimation isn’t available here, so the garden uses soft studio light.',
  'dark': 'It’s quite dark. A little more light helps me see the room.',
};
const noticed = new Set();
function onNotice(k) { if (noticed.has(k) && k !== 'dark') return; noticed.add(k); setTimeout(() => ui.toast(NOTICES[k], 6), noticed.size * 1500); }

// ---------- world
let mode = 'intro', time = 0, last = performance.now() / 1000, scanT = 0, livingHinted = false;
const world = new World(scene, { onPhase });
const preview = new Preview(renderer, scene, camera, world);
const ar = new ARSession(renderer, scene, $('overlay'), world, { onTap: (ray) => tap(ray), onEnd: () => leaveTo('intro'), onNotice });

function onPhase(p) {
  if (p === 'box') {
    applyQuality();
    ui.hint(mode === 'ar' ? 'Tap the box. Or tap the table to move it.' : 'Tap the box', 0);
    ui.bar(true);
  } else if (p === 'reveal') { ui.hint(''); }
  else if (p === 'living') {
    if (!livingHinted) { livingHinted = true; ui.hint(mode === 'ar' ? 'Walk around them. Tap the little one, a flower, or the table.' : 'Drag to look around. Tap the little one, a flower, or the table.', 7); }
  } else if (p === 'empty') { scanT = 0; if (mode === 'ar') { ar.rescan(); } }
}

function tap(ray) {
  const hit = world.tap(ray);
  if (hit) ui.hint('');
  return hit;
}

// ---------- adaptive quality (AR on phones)
const perf = { acc: 0, n: 0, level: 0 };
function applyQuality() {
  const L = perf.level, k = world.key;
  if (L >= 1 && k.shadow.mapSize.x !== 512) { k.shadow.mapSize.set(512, 512); if (k.shadow.map) { k.shadow.map.dispose(); k.shadow.map = null; } k.shadow.radius = 3; }
  if (L >= 2) {
    const fg = world.lilies.fibres.geometry; fg.setDrawRange(0, Math.floor(fg.index.count * 0.5 / 6) * 6);
    world.motes.ambient.geometry.setDrawRange(0, 70);
  }
}
function samplePerf(dt) {
  if (mode !== 'ar') return;
  perf.acc += dt; perf.n++;
  if (perf.acc > 3) {
    const avg = perf.acc / perf.n; perf.acc = 0; perf.n = 0;
    if (avg > 1 / 40 && perf.level < 2) { perf.level++; applyQuality(); }
  }
}

// ---------- per-frame
const camPos = V();
let lostShown = false;
function step(dt, xrFrame) {
  if (mode === 'ar') {
    const r = ar.onFrame(xrFrame, dt);
    if (r) {
      camPos.copy(r.camPos);
      if (!r.tracking && !lostShown) { lostShown = true; ui.toast('Hold still, finding where we were…', 0); }
      if (r.tracking && lostShown) { lostShown = false; ui.toast(''); }
      if (!ar.placed && r.tracking) {
        scanT += dt;
        ui.hint(scanT < 8 ? 'Slowly look around a table or the floor' : scanT < 20 ? 'A surface with some texture, in good light, helps me see' : 'Still looking… try moving a little closer', 0, true);
      }
      $('reticle').classList.toggle('on', !ar.placed && !!r.reticle && r.reticle.horizontal);
    }
  } else if (mode === 'preview') {
    preview.update(dt);
    camPos.copy(camera.position);
    const s = renderer.getDrawingBufferSize(new THREE.Vector2());
    occ.vp.value.set(0, 0, s.x, s.y);
    if (world.phase === 'empty') { scanT += dt; if (scanT > 0.9) { world.place(); } }
  }
  world.update(dt, time, camPos);
  placeLabel();
}

const lp = V();
function placeLabel() {
  const el = $('label');
  const show = world.phase === 'box' && world.box.appearT > 0.9 && world.root.visible;
  if (!show) { el.classList.remove('on'); return; }
  const cam = mode === 'ar' ? renderer.xr.getCamera() : camera;
  lp.set(0, 0.078, 0); world.root.localToWorld(lp); lp.project(cam);
  if (lp.z > 1 || Math.abs(lp.x) > 1.2 || Math.abs(lp.y) > 1.2) { el.classList.remove('on'); return; }
  el.style.left = ((lp.x + 1) / 2) * innerWidth + 'px';
  el.style.top = ((1 - lp.y) / 2) * innerHeight - 8 + 'px';
  el.classList.add('on');
}

function frame(_, xrFrame) {
  const now = performance.now() / 1000, dt = Math.min(0.05, Math.max(0, now - last)) * SPEED;
  last = now; time += dt;
  step(dt, xrFrame);
  renderer.render(scene, camera);
  samplePerf(dt);
}

// ---------- modes
function showOverlay(on) { $('overlay').classList.toggle('off', !on); }
function enterPreview() {
  $('intro').classList.add('gone');
  showOverlay(true);
  mode = 'preview'; scanT = 0; livingHinted = false;
  world.root.visible = false; world.setPhase('empty');
  preview.enter();
  ui.hint('Finding a good spot…');
}
async function startAR() {
  $('why').textContent = '';
  try {
    $('begin').disabled = true; $('begin').textContent = 'Starting…';
    world.root.visible = false; world.setPhase('empty');
    showOverlay(true);
    await ar.start();
    mode = 'ar'; scanT = 0; livingHinted = false;
    $('intro').classList.add('gone');
    ui.hint('Slowly look around a table or the floor', 0, true);
  } catch (e) {
    showOverlay(false);
    $('begin').disabled = false; $('begin').textContent = 'Begin';
    $('why').textContent = e && e.name === 'NotAllowedError'
      ? 'Camera access was declined. Allow camera access for this site in Chrome (lock icon → Permissions), then tap Begin again.'
      : 'AR couldn’t start on this phone' + (e && e.message ? ` (${e.message})` : '') + '. You can still view the garden in 3D.';
  }
}
function leaveTo(where) {
  if (mode === 'preview') preview.exit();
  mode = 'intro';
  world.root.visible = false; world.setPhase('empty');
  ui.hint(''); ui.bar(false); ui.toast(''); $('label').classList.remove('on'); $('reticle').classList.remove('on');
  showOverlay(false);
  $('intro').classList.remove('gone');
  $('begin').textContent = arOK ? 'Begin' : 'AR isn’t available here';
  $('begin').disabled = !arOK;
}

for (const id of ['bReset', 'bNew', 'bExit']) $(id).addEventListener('beforexrselect', (e) => e.preventDefault());
$('bReset').addEventListener('click', () => { if (world.phase !== 'leaving') { world.leave('reset'); ui.hint(''); } });
$('bNew').addEventListener('click', () => { if (world.phase !== 'leaving' && world.root.visible) world.leave('rediscover'); });
$('bExit').addEventListener('click', () => { if (mode === 'ar') ar.stop(); else leaveTo('intro'); });
$('begin').addEventListener('click', startAR);
$('view3d').addEventListener('click', enterPreview);

// taps in preview mode
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (mode !== 'preview' || !down) return;
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) < 10 && performance.now() - down.t < 450) tap(preview.ray(e.clientX, e.clientY));
  down = null;
});
addEventListener('resize', () => {
  if (TEST || renderer.xr.isPresenting) return;
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight);
});

// ---------- startup: what can this device do?
let arOK = false;
(async () => {
  if (XRTEST && window.__xrReady) await window.__xrReady;
  const sup = await arSupport();
  arOK = sup.ok;
  const framed = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  const b = $('begin');
  if (sup.ok) { b.disabled = false; b.textContent = 'Begin'; }
  else {
    b.disabled = true; b.textContent = 'AR isn’t available here';
    const v3 = $('view3d'); v3.className = 'go'; b.className = 'alt'; b.parentNode.insertBefore(v3, b);
    $('why').textContent = framed
      ? 'This viewer blocks the camera, so AR can’t start inside it. Open the app’s own link in Chrome on your Android phone, or view it in 3D below.'
      : sup.why === 'insecure' ? 'AR needs a secure (https) link. You can still view it in 3D.'
      : 'AR needs Chrome on an Android phone with Google Play Services for AR. You can still view the garden in 3D.';
  }
})();

if (!TEST) renderer.setAnimationLoop(frame);
if (TEST || XRTEST) {
  // deterministic hooks for headless verification: the clock only moves when told to
  window.__E = {
    ready: true,
    preview() { enterPreview(); return 'ok'; },
    advance(sec, h = 1 / 30) { const n = Math.round(sec / h); for (let i = 0; i < n; i++) { time += h; step(h, null); } return `${world.phase}/${world.brain.state}`; },
    render() { renderer.render(scene, camera); return 'ok'; },
    cam(p, l) { preview.idleT = -1e9; camera.position.set(...p); preview.controls.target.set(...l); camera.lookAt(...l); return 'ok'; },
    autocam() { preview.idleT = 3; return 'ok'; },
    tapToward(p) { const t = V(...p); return tap(new THREE.Ray(camera.position.clone(), t.sub(camera.position).normalize())) || 'miss'; },
    info() {
      const c = world.creature, b = world.brain;
      return JSON.stringify({ mode, ar: { placed: !!ar.placed, anchored: !!ar.anchor, has: ar.has, tracking: ar.tracking, depthOn: occ.on.value, depthSize: [occ._w, occ._h] }, phase: world.phase, state: b.state, sub: b.sub, pos: b.pos.toArray().map((v) => +v.toFixed(3)), yaw: +b.yaw.toFixed(2), buildMs: Math.round(c.buildMs), verts: c.vertexCount, calls: renderer.info.render.calls, tris: renderer.info.render.triangles });
    },
    world, THREE, camera, renderer, ar,
  };
}
