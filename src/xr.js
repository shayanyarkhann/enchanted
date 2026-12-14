// WebXR immersive-ar session (ARCore through Chrome on Android): hit-testing, anchors,
// light estimation, CPU depth occlusion, DOM overlay, tracking state and tap rays.
import * as THREE from 'three';
import { XREstimatedLight } from 'three/addons/XREstimatedLight.js';
import { uploadDepth, occ } from './occlusion.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0), ONE = V(1, 1, 1);
const aborted = () => new DOMException('The AR session ended while it was starting.', 'AbortError');

export async function arSupport() {
  if (!window.isSecureContext) return { ok: false, why: 'insecure' };
  if (!('xr' in navigator)) return { ok: false, why: 'no-webxr' };
  try {
    const ok = await navigator.xr.isSessionSupported('immersive-ar');
    return { ok, why: ok ? '' : 'no-ar' };
  } catch (e) { return { ok: false, why: 'blocked' }; }
}

export class ARSession {
  // cb: { onTap(rayWorld) -> hit kind | null, onEnd(), onNotice(kind) }
  constructor(renderer, scene, overlay, world, cb) {
    this.renderer = renderer; this.scene = scene; this.overlay = overlay; this.world = world; this.cb = cb;
    this.session = null; this.started = false; this.anchor = null; this.reticle = null; this.tracking = true; this.lostT = 0; this.camPos = V();
    this.stableT = 0; this.lastHit = V(); this.darkT = 0; this.lastSurface = null; this.pendingMove = false; this.has = {};
    this.xrLight = null; this.estimating = false;
    this.placeToken = 0; this.placed = false; this.hasRoot = false;
    this.desired = new THREE.Matrix4(); this.anchorOffset = null;
    this._m = new THREE.Matrix4(); this._m2 = new THREE.Matrix4(); this._q = new THREE.Quaternion();
    this._v = V(); this._up = V(); this._ret = { pos: V(), horizontal: false, result: null };
  }

  async start() {
    const full = {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['anchors', 'dom-overlay', 'light-estimation', 'depth-sensing'],
      domOverlay: { root: this.overlay },
      depthSensing: { usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32'] },
    };
    let session;
    try { session = await navigator.xr.requestSession('immersive-ar', full); }
    catch (e) {
      // declined permission, or no user gesture to start from: retrying would not help
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) throw e;
      session = await navigator.xr.requestSession('immersive-ar', { requiredFeatures: ['hit-test'], optionalFeatures: ['anchors', 'dom-overlay', 'light-estimation'], domOverlay: { root: this.overlay } });
    }
    this.session = session; this.started = false;
    // listen for the end straight away: the person (or the system) can end the session while it is still starting
    session.addEventListener('end', () => this._ended(session));
    try {
      await this._setup(session);
    } catch (e) {
      if (this.session !== session) throw aborted();
      this._ended(session);
      session.end().catch(() => {});
      throw e;
    }
    if (this.session !== session) throw aborted();
    this.started = true;
    return this.has;
  }

  async _setup(session) {
    const live = () => { if (this.session !== session) throw aborted(); };
    const feats = session.enabledFeatures ? Array.from(session.enabledFeatures) : null;
    this.has = {
      anchors: feats ? feats.includes('anchors') : (typeof XRFrame !== 'undefined' && 'createAnchor' in XRFrame.prototype),
      depth: feats ? feats.includes('depth-sensing') : false,
      light: feats ? feats.includes('light-estimation') : ('requestLightProbe' in session),
      dom: !!session.domOverlayState,
    };
    if (this.has.depth && session.depthUsage && session.depthUsage !== 'cpu-optimized') this.has.depth = false;
    // one estimated light per session, and only when the session granted light estimation: it asks for
    // the light probe on 'sessionstart', so it has to exist before the renderer takes the session
    if (this.has.light) {
      const xl = this.xrLight = new XREstimatedLight(this.renderer, true);
      xl.remove(xl.directionalLight); // we drive our own shadow-casting key light from it
      xl.addEventListener('estimationstart', () => {
        if (this.xrLight !== xl) return;
        this.scene.add(xl);
        if (xl.environment) { this.scene.environment = xl.environment; this.scene.environmentIntensity = 1; }
        this.estimating = true;
      });
    }
    this.renderer.xr.setReferenceSpaceType('local');
    await this.renderer.xr.setSession(session);
    live();
    this.ref = this.renderer.xr.getReferenceSpace();
    this.viewerSpace = await session.requestReferenceSpace('viewer');
    live();
    this.hitSource = await session.requestHitTestSource({ space: this.viewerSpace });
    live();
    this.transient = null;
    try { if (session.requestHitTestSourceForTransientInput) this.transient = await session.requestHitTestSourceForTransientInput({ profile: 'generic-touchscreen' }); } catch (e) { this.transient = null; }
    live();
    session.addEventListener('selectstart', (e) => { if (this.session === session && e.inputSource && e.inputSource.targetRayMode === 'screen') this.lastSurface = null; });
    session.addEventListener('select', (e) => { if (this.session === session) this.onSelect(e); });
    this.world.mode = 'ar';
    this.world.root.matrixAutoUpdate = false;
    this.world.catcher.visible = true;
    this.world.resetLighting();
    this.anchor = null; this.anchorOffset = null; this.placed = false; this.hasRoot = false; this.stableT = 0; this.world.known = [];
    this.reticle = null; this.lastSurface = null; this.pendingMove = false; this.lostT = 0; this.tracking = true; this.darkT = 0;
    if (!this.has.depth) this.cb.onNotice('no-depth');
    if (!this.has.light) this.cb.onNotice('no-light');
  }

  stop() { if (this.session) this.session.end().catch(() => {}); }

  // the session is over (ended by us, by the person, by the system, or abandoned while starting)
  _ended(session) {
    if (this.session !== session) return;
    const wasStarted = this.started;
    this._dropAnchor(); this.placeToken++;
    if (this.xrLight) { this.scene.remove(this.xrLight); this.xrLight.dispose(); this.xrLight = null; }
    this.estimating = false; this.darkT = 0;
    this.session = null; this.started = false;
    this.hitSource = null; this.transient = null; this.viewerSpace = null;
    this.reticle = null; this.lastSurface = null; this.pendingMove = false; this.placed = false; this.hasRoot = false;
    occ.on.value = 0;
    this.scene.environment = null;
    this.world.setEstimate(null);
    if (wasStarted) this.cb.onEnd();
  }

  _dropAnchor() {
    if (this.anchor && this.anchor.delete) try { this.anchor.delete(); } catch (e) {}
    this.anchor = null; this.anchorOffset = null;
  }

  // re-run placement (after "start over")
  rescan() { this._dropAnchor(); this.placeToken++; this.placed = false; this.stableT = 0; this.pendingMove = false; this.lastSurface = null; }

  _place(frame, hitResult, pos) {
    // face the viewer: the box's front wall (+Z) turns toward the camera
    const yaw = Math.atan2(this.camPos.x - pos.x, this.camPos.z - pos.z);
    const prev = this.hasRoot ? this._m2.copy(this.world.root.matrix) : null;
    this.desired.compose(pos, this._q.setFromAxisAngle(UP, yaw), ONE);
    this.world.root.matrix.copy(this.desired); this.world.root.matrixWorldNeedsUpdate = true;
    // what was learned about the surface stays valid where the new spot shares it
    if (prev) this.world.rebaseKnown(prev, this.desired);
    this.hasRoot = true;
    this._dropAnchor();
    const token = ++this.placeToken;
    if (this.has.anchors) {
      let p = null;
      try {
        p = hitResult && hitResult.createAnchor ? hitResult.createAnchor()
          : frame.createAnchor ? frame.createAnchor(new XRRigidTransform({ x: pos.x, y: pos.y, z: pos.z }, { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }), this.ref) : null;
      } catch (e) { p = null; }
      // anchors resolve a few frames later: one created for an older placement (or session) is let go
      if (p) p.then((a) => {
        if (token !== this.placeToken || !this.session) { try { a.delete(); } catch (e) {} return; }
        this.anchor = a; this.anchorOffset = null;
      }).catch(() => {});
    }
    this.placed = true;
    this.world.place();
  }

  // per-frame: returns camera position (world) and tracking flag
  onFrame(frame, dt) {
    if (!frame || !this.session || !this.ref) return null;
    const pose = frame.getViewerPose(this.ref);
    const ok = !!pose && !pose.emulatedPosition;
    this.lostT = ok ? 0 : this.lostT + dt;
    this.tracking = this.lostT < 0.35;
    if (pose) { const p = pose.transform.position; this.camPos.set(p.x, p.y, p.z); }

    // centre-screen surface reticle
    this.reticle = null;
    if (this.hitSource && ok) {
      const hits = frame.getHitTestResults(this.hitSource);
      if (hits.length) {
        const hp = hits[0].getPose(this.ref);
        if (hp) {
          const m = this._m.fromArray(hp.transform.matrix), r = this._ret;
          r.pos.setFromMatrixPosition(m);
          r.horizontal = this._up.setFromMatrixColumn(m, 1).normalize().y > 0.9;
          r.result = hits[0];
          this.reticle = r;
        }
      }
    }
    // taps on the real surface (for moving the box before it is opened)
    if (this.transient) {
      const tr = frame.getHitTestResultsForTransientInput(this.transient);
      for (const t of tr) if (t.results.length) {
        const hp = t.results[0].getPose(this.ref);
        if (hp) {
          const ls = this.lastSurface || (this.lastSurface = { pos: V() });
          const p = hp.transform.position;
          ls.pos.set(p.x, p.y, p.z); ls.result = t.results[0]; ls.frame = frame;
        }
      }
    }
    // auto-placement once a steady, horizontal surface at a sensible distance is in view
    if (!this.placed && this.reticle && this.reticle.horizontal) {
      const d = this.reticle.pos.distanceTo(this.camPos), below = this.camPos.y - this.reticle.pos.y;
      const steady = this.reticle.pos.distanceTo(this.lastHit) < 0.03;
      this.lastHit.copy(this.reticle.pos);
      if (d > 0.22 && d < 2.6 && below > 0.12 && steady) this.stableT += dt; else this.stableT = 0;
      if (this.stableT > 0.7) this._place(frame, this.reticle.result, this.reticle.pos);
    }
    // a tap that missed the box: move it to where that same tap met the surface (if it did)
    if (this.pendingMove) {
      const s = this.lastSurface;
      this.pendingMove = false; this.lastSurface = null;
      if (s && this.placed && this.world.phase === 'box') this._place(frame, frame === s.frame ? s.result : null, s.pos);
    }
    // anchor keeps the garden glued to the world as tracking refines
    if (this.anchor && frame.trackedAnchors && frame.trackedAnchors.has(this.anchor)) {
      const ap = frame.getPose(this.anchor.anchorSpace, this.ref);
      if (ap) {
        const am = this._m.fromArray(ap.transform.matrix);
        if (!this.anchorOffset) this.anchorOffset = am.clone().invert().multiply(this.desired);
        this.world.root.matrix.multiplyMatrices(am, this.anchorOffset);
        this.world.root.matrixWorldNeedsUpdate = true;
      }
    }
    // grow the creature's known walkable area from (horizontal) surface samples
    if (this.placed && this.reticle && this.reticle.horizontal && this.world.root.visible) {
      const inv = this._m2.copy(this.world.root.matrix).invert();
      this.world.addKnown(this._v.copy(this.reticle.pos).applyMatrix4(inv));
    }
    // light estimate → key light, and a low-light hint
    if (this.estimating && this.xrLight) {
      const dl = this.xrLight.directionalLight;
      this.world.setEstimate(dl.position, dl.color, dl.intensity);
      const sh = this.xrLight.lightProbe.sh.coefficients[0];
      const lum = 0.2126 * sh.x + 0.7152 * sh.y + 0.0722 * sh.z;
      this.darkT = lum < 0.06 ? this.darkT + dt : 0;
      if (this.darkT > 3) { this.darkT = -30; this.cb.onNotice('dark'); }
    }
    // depth occlusion
    if (this.has.depth && pose) {
      try {
        const di = frame.getDepthInformation(pose.views[0]);
        if (di) uploadDepth(di);
      } catch (e) { this.has.depth = false; occ.on.value = 0; this.cb.onNotice('no-depth'); }
    }
    // where this view lands in the framebuffer (occlusion lookups, point sizes). The renderer has
    // already resolved it for this frame, for an XRWebGLLayer and for a projection layer alike.
    const xc = this.renderer.xr.getCamera().cameras[0];
    if (xc && xc.viewport && xc.viewport.z > 0) occ.vp.value.copy(xc.viewport);
    return { camPos: this.camPos, tracking: this.tracking, reticle: this.reticle };
  }

  onSelect(e) {
    const pose = e.frame.getPose(e.inputSource.targetRaySpace, this.ref);
    if (!pose) return;
    const m = this._m.fromArray(pose.transform.matrix);
    const ray = new THREE.Ray(V().setFromMatrixPosition(m), V(0, 0, -1).transformDirection(m));
    const hit = this.cb.onTap(ray);
    // a tap on the real surface before opening moves the box there
    if (!hit && this.placed && this.world.phase === 'box' && this.transient) this.pendingMove = true;
  }
}
