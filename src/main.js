// Enchanted — boot, modes (intro / AR / 3D preview), UI, render loop, adaptive quality, test hooks.
import * as THREE from 'three';
import { World } from './world.js';
import { occ } from './occlusion.js';
import { ARSession, arSupport } from './xr.js';
import { Preview } from './preview.js';

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const TEST = q.has('test');
const XRTEST = q.has('xrtest'); // emulated-AR harness (tests/helpers/xr-mock.js)
const SPEED = +q.get('speed') || 1;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// ---------- renderer & scene
const W0 = TEST ? +q.get('w') || 540 : innerWidth, H0 = TEST ? +q.get('h') || 720 : innerHeight;
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: TEST || XRTEST });
} catch (e) {
  // three.js needs WebGL 2: without it nothing can be drawn, in AR or in 3D
  if (window.__bootFail) window.__bootFail('This browser can’t draw 3D graphics here (WebGL 2 is unavailable or turned off), so the garden can’t appear. Try an up-to-date Chrome, Edge, Firefox or Safari.', false);
  throw e;
}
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

// ---------- UI helpers (idempotent: the live regions only change, and announce, when the text does)
const ui = {
  hintT: null, hintText: '', hintPhone: false,
  hint(text, secs = 0, phone = false) {
    const h = $('hint');
    if (!text) { clearTimeout(this.hintT); this.hintT = null; this.hintText = ''; h.classList.remove('on'); return; }
    if (text === this.hintText && phone === this.hintPhone && !secs && !this.hintT && h.classList.contains('on')) return;
    clearTimeout(this.hintT); this.hintT = null;
    if (text !== this.hintText) $('hintText').textContent = text;
    this.hintText = text; this.hintPhone = phone;
    h.classList.toggle('noph', !phone); h.classList.add('on');
    if (secs) this.hintT = setTimeout(() => { this.hintT = null; this.hintText = ''; h.classList.remove('on'); }, secs * 1000);
  },
  toastT: null, toastText: '',
  toast(text, secs = 5) {
    const t = $('toast');
    if (!text) { clearTimeout(this.toastT); this.toastT = null; this.toastText = ''; t.classList.remove('on'); return; }
    if (text === this.toastText && !secs && !this.toastT && t.classList.contains('on')) return;
    clearTimeout(this.toastT); this.toastT = null;
    if (text !== this.toastText) t.textContent = text;
    this.toastText = text; t.classList.add('on');
    if (secs) this.toastT = setTimeout(() => { this.toastT = null; this.toastText = ''; t.classList.remove('on'); }, secs * 1000);
  },
  bar(on) { $('bar').classList.toggle('on', on); },
};
const NOTICES = {
  'no-depth': 'This phone can’t sense depth, so the garden always draws in front of real objects.',
  'no-light': 'Light estimation isn’t available here, so the garden uses soft studio light.',
  'dark': 'It’s quite dark. A little more light helps me see the room.',
};
const noticed = new Set();
function onNotice(k) {
  if (noticed.has(k) && k !== 'dark') return;
  noticed.add(k);
  setTimeout(() => { if (mode === 'ar') ui.toast(NOTICES[k], 6); }, noticed.size * 1500);
}

// ---------- world
let mode = 'intro', time = 0, last = -1, scanT = 0, livingHinted = false;
const world = new World(scene, { onPhase });
const preview = new Preview(renderer, scene, camera, world);
const ar = new ARSession(renderer, scene, $('overlay'), world, { onTap: (ray) => tap(ray), onEnd: () => leaveTo('intro'), onNotice });

function onPhase(p) {
  if (p === 'box') {
    applyQuality();
    ui.hint(mode === 'ar' && ar.transient ? 'Tap the box. Or tap the table to move it.' : 'Tap the box', 0);
  } else if (p === 'reveal') { ui.hint(''); }
  else if (p === 'living') {
    if (!livingHinted) { livingHinted = true; ui.hint(mode === 'ar' ? 'Walk around them. Tap the little one, a flower, or the table.' : 'Drag to look around. Tap the little one, a flower, or the table.', 7); }
  } else if (p === 'empty') { scanT = 0; if (mode === 'ar') { ar.rescan(); } }
  updateBar();
}

// the controls stay reachable for as long as a mode is active; the garden actions only while a garden is out
function updateBar() {
  const garden = world.root.visible && (world.phase === 'box' || world.phase === 'reveal' || world.phase === 'living');
  $('bReset').disabled = !garden; $('bNew').disabled = !garden;
}

function tap(ray) {
  const hit = world.tap(ray);
  if (hit) ui.hint('');
  return hit;
}

// ---------- adaptive quality (AR on phones)
// Chrome runs ARCore sessions at the camera's 30 fps, so the frame interval alone says nothing about
// load: quality only steps down when frames are being dropped below that pace (under ~26 fps).
const SLOW = 1 / 26;
const perf = { acc: 0, n: 0, level: 0 };
function applyQuality() {
  const L = perf.level, k = world.key;
  if (L >= 1 && k.shadow.mapSize.x !== 512) { k.shadow.mapSize.set(512, 512); if (k.shadow.map) { k.shadow.map.dispose(); k.shadow.map = null; } k.shadow.radius = 3; }
  if (L >= 2) {
    const fg = world.lilies.fibres.geometry; fg.setDrawRange(0, Math.floor(fg.index.count * 0.5 / 6) * 6);
    world.motes.ambient.geometry.setDrawRange(0, 70);
  }
}
function samplePerf(interval) {
  if (mode !== 'ar' || !(interval > 0) || interval > 0.25) return; // ignore pauses (backgrounded, permission sheets)
  perf.acc += interval; perf.n++;
  if (perf.acc > 3) {
    const avg = perf.acc / perf.n; perf.acc = 0; perf.n = 0;
    if (avg > SLOW && perf.level < 2) { perf.level++; applyQuality(); }
  }
}

// ---------- per-frame
const camPos = V(), bufSize = new THREE.Vector2();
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
    renderer.getDrawingBufferSize(bufSize);
    occ.vp.value.set(0, 0, bufSize.x, bufSize.y);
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

let cleared = false;
function frame(t, xrFrame) {
  // frame timestamps (not callback times) keep motion even when callbacks run late
  const now = (t > 0 ? t : performance.now()) / 1000;
  const interval = last < 0 ? 0 : now - last;
  last = now;
  if (needsFit && !renderer.xr.isPresenting) fitRenderer();
  // nothing of the scene shows behind the intro: clear once, then idle instead of drawing empty frames
  if (mode === 'intro' && !renderer.xr.isPresenting) {
    if (!cleared) { renderer.clear(); cleared = true; }
    return;
  }
  cleared = false;
  const dt = Math.min(0.05, Math.max(0, interval)) * SPEED;
  time += dt;
  step(dt, xrFrame);
  renderer.render(scene, camera);
  samplePerf(interval);
}

// ---------- modes
function showOverlay(on) { $('overlay').classList.toggle('off', !on); }
function showIntro(on) {
  const el = $('intro');
  el.classList.toggle('gone', !on);
  el.inert = !on; // a hidden intro must not take focus, taps or screen-reader attention
  if (on) { const b = $('begin'); (b.disabled ? $('view3d') : b).focus({ preventScroll: true }); }
  else if (el.contains(document.activeElement)) document.activeElement.blur();
}
function enterPreview() {
  if (mode !== 'intro' || starting) return;
  showIntro(false);
  showOverlay(true);
  mode = 'preview'; scanT = 0; livingHinted = false;
  world.root.visible = false; world.setPhase('empty');
  world.resetLighting();
  preview.enter();
  ui.bar(true); updateBar();
  ui.hint('Finding a good spot…');
}
let starting = false;
async function startAR() {
  if (mode !== 'intro' || starting || !arOK) return;
  starting = true;
  $('why').textContent = '';
  $('begin').disabled = true; $('begin').textContent = 'Starting…';
  try {
    world.root.visible = false; world.setPhase('empty');
    showOverlay(true); // the DOM overlay root has to be displayable when the session starts
    await ar.start();
    mode = 'ar'; scanT = 0; livingHinted = false; lostShown = false;
    showIntro(false);
    ui.bar(true); updateBar();
    ui.hint('Slowly look around a table or the floor', 0, true);
  } catch (e) {
    const name = e && e.name;
    showOverlay(false);
    resetBegin();
    $('why').textContent = name === 'AbortError' ? ''
      : name === 'NotAllowedError' ? 'Camera access was declined. Allow camera access for this site in Chrome (lock icon → Permissions), then tap Begin again.'
      : name === 'SecurityError' ? 'AR has to start from a tap. Tap Begin again.'
      : 'AR couldn’t start on this phone' + (e && e.message ? ` (${e.message})` : '') + '. You can still view the garden in 3D.';
    fitRenderer();
  } finally { starting = false; }
}
function resetBegin() { const b = $('begin'); b.textContent = arOK ? 'Begin' : 'AR isn’t available here'; b.disabled = !arOK; }
function leaveTo(where) {
  if (mode === 'preview') preview.exit();
  mode = 'intro';
  world.root.visible = false; world.setPhase('empty');
  ui.hint(''); ui.bar(false); ui.toast(''); $('label').classList.remove('on'); $('reticle').classList.remove('on');
  lostShown = false;
  showOverlay(false);
  resetBegin();
  showIntro(true);
  fitRenderer();
}

// a tap on a control in the DOM overlay must not also count as a tap on the AR scene
$('bar').addEventListener('beforexrselect', (e) => e.preventDefault());
$('bReset').addEventListener('click', () => { if (world.leave('reset')) ui.hint(''); });
$('bNew').addEventListener('click', () => { world.leave('rediscover'); });
$('bExit').addEventListener('click', () => { if (mode === 'ar') ar.stop(); else if (mode === 'preview') leaveTo('intro'); });
$('begin').addEventListener('click', startAR);
$('view3d').addEventListener('click', enterPreview);

// taps in preview mode: one finger (or the main mouse button), short and still; a second finger means a pinch
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  down = e.isPrimary && (e.pointerType !== 'mouse' || e.button === 0) ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() } : null;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  const d = down; down = null;
  if (mode !== 'preview' || !d || e.pointerId !== d.id) return;
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 10 && performance.now() - d.t < 450) tap(preview.ray(e.clientX, e.clientY));
});
renderer.domElement.addEventListener('pointercancel', () => { down = null; });

// size: the XR session owns the framebuffer while presenting, so a resize then is applied afterwards
let needsFit = false;
function fitRenderer() {
  if (TEST) return;
  if (renderer.xr.isPresenting) { needsFit = true; return; }
  needsFit = false;
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight);
}
addEventListener('resize', fitRenderer);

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

window.__booted = true; // the boot guard in index.html stands down: the app handles its own errors from here
if (!TEST) renderer.setAnimationLoop(frame);
if (TEST || XRTEST) {
  // deterministic hooks for headless verification: the clock only moves when told to
  window.__E = {
    ready: true,
    preview() { enterPreview(); return mode; },
    advance(sec, h = 1 / 30) { const n = Math.round(sec / h); for (let i = 0; i < n; i++) { time += h; step(h, null); } return `${world.phase}/${world.brain.state}`; },
    render() { renderer.render(scene, camera); return 'ok'; },
    cam(p, l) { preview.idleT = -1e9; camera.position.set(...p); preview.controls.target.set(...l); camera.lookAt(...l); return 'ok'; },
    autocam() { preview.idleT = 3; return 'ok'; },
    tapToward(p) { const t = V(...p); return tap(new THREE.Ray(camera.position.clone(), t.sub(camera.position).normalize())) || 'miss'; },
    state() {
      const c = world.creature, b = world.brain, k = world.key;
      return {
        mode, phase: world.phase, state: b.state, sub: b.sub, rootVisible: world.root.visible, time,
        pos: b.pos.toArray().map((v) => +v.toFixed(3)), yaw: +b.yaw.toFixed(2),
        ar: { placed: !!ar.placed, anchored: !!ar.anchor, has: ar.has, tracking: ar.tracking, estimating: !!ar.estimating, session: !!ar.session, transient: !!ar.transient, pendingMove: !!ar.pendingMove, depthOn: occ.on.value, depthSize: [occ._w, occ._h] },
        occVP: occ.vp.value.toArray(), known: world.known.length,
        light: { key: +k.intensity.toFixed(3), color: k.color.getHexString(), hemi: +world.hemi.intensity.toFixed(3), est: !!world.est },
        lilies: { growth: world.lilies.growth, bloomClock: world.lilies.bloomClock, bloom: world.lilies.heads.map((h) => +h.bloom.toFixed(3)), attract: world.lilies.main.map((s) => +s.attract.toFixed(3)) },
        quality: perf.level, introHidden: $('intro').classList.contains('gone'), introInert: $('intro').inert,
        bar: $('bar').classList.contains('on'), resetDisabled: $('bReset').disabled, newDisabled: $('bNew').disabled,
        hint: ui.hintText, toast: ui.toastText, why: $('why').textContent, begin: $('begin').textContent,
        buildMs: Math.round(c.buildMs), verts: c.vertexCount, calls: renderer.info.render.calls, tris: renderer.info.render.triangles,
      };
    },
    info() { return JSON.stringify(this.state()); },
    world, THREE, camera, renderer, ar, perf, ui,
  };
}
