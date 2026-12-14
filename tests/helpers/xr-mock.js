// Emulated WebXR 'immersive-ar' device for automated tests (stands in for an ARCore phone).
//
// Injected with Playwright's addInitScript() before any page script runs. It implements the
// subset of WebXR used by three.js r187 (WebXRManager, XREstimatedLight) and by src/xr.js:
//   - navigator.xr.isSessionSupported / requestSession (feature negotiation, permission denial)
//   - XRSession: reference spaces, hit-test sources (viewer + transient touch), render state,
//     animation frames, light probes, select events, end()
//   - XRWebGLLayer that renders straight into the page canvas (so screenshots show the AR frame),
//     or - with { layers: true } - an XRWebGLBinding projection layer like current Chrome exposes
//   - XRFrame: viewer pose, hit-test results against a virtual table top (the plane y = 0),
//     anchors, light estimates and CPU depth images (luminance-alpha, millimetres)
//
// Configure it by defining window.__xrMockConfig in an earlier init script. Drive it from the
// test through window.__xrMock (setViewer, tap, tapElement, setTracking, step, ...).
(() => {
  'use strict';
  const cfg = Object.assign({
    supported: true,            // answer of isSessionSupported('immersive-ar')
    features: ['hit-test', 'anchors', 'dom-overlay', 'light-estimation', 'depth-sensing'], // what the device can grant
    deny: false,                // reject requestSession with NotAllowedError (camera permission declined)
    rejectDepthRequest: false,  // reject any request that mentions depth-sensing (the app must retry without it)
    failHitTestSource: false,   // reject requestHitTestSource (exercises cleanup of a half-started session)
    endOnReferenceSpace: null,  // e.g. 'viewer': the session is ended (by the system) when that space is requested
    requireActivation: true,    // like Chrome: immersive sessions need transient user activation
    layers: false,              // expose XRWebGLBinding.createProjectionLayer (three.js then uses projection layers)
    manual: false,              // frames advance only through __xrMock.step()
    anchorDelayFrames: 0,       // frames before createAnchor() promises resolve
    fovY: 62,                   // vertical field of view of the emulated camera, degrees
    tableRadius: 1.2,           // the virtual table top is a disc of this radius at y = 0
    hitYaw: 0.4,                // hit poses are rotated about +Y like real plane-aligned results
    depthSize: [160, 90],
  }, window.__xrMockConfig || {});

  // ---------------------------------------------------------------- small vector/matrix helpers
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  function quatFromBasis(x, y, z) {
    const [m00, m10, m20] = x, [m01, m11, m21] = y, [m02, m12, m22] = z;
    const tr = m00 + m11 + m22;
    if (tr > 0) { const s = 0.5 / Math.sqrt(tr + 1); return [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]; }
    if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
    if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]; }
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11); return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  // orientation whose -Z axis points from eye toward target
  function lookQuat(eye, target) {
    const z = norm(sub(eye, target));
    let x = cross([0, 1, 0], z); if (Math.hypot(...x) < 1e-6) x = cross([0, 0, 1], z);
    x = norm(x);
    return quatFromBasis(x, cross(z, x), z);
  }
  const yawQuat = (a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
  function rotate(q, v) {
    const [x, y, z, w] = q, [vx, vy, vz] = v;
    const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
    return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx];
  }
  function matFrom(p, q) {
    const [x, y, z, w] = q, x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
    return new Float32Array([1 - (yy + zz), xy + wz, xz - wy, 0, xy - wz, 1 - (xx + zz), yz + wx, 0, xz + wy, yz - wx, 1 - (xx + yy), 0, p[0], p[1], p[2], 1]);
  }
  const conj = (q) => [-q[0], -q[1], -q[2], q[3]];
  function qmul(a, b) {
    return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  }
  function perspective(fovYdeg, aspect, near, far) {
    const f = 1 / Math.tan((fovYdeg * Math.PI) / 360), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  }
  function rigid(p, q) {
    const t = {
      position: { x: p[0], y: p[1], z: p[2], w: 1 },
      orientation: { x: q[0], y: q[1], z: q[2], w: q[3] },
      matrix: matFrom(p, q),
    };
    Object.defineProperty(t, 'inverse', { get: () => { const iq = conj(q); return rigid(mul(rotate(iq, p), -1), iq); } });
    return t;
  }
  // pose of `space` expressed in `base` (both given as world-space {p, q})
  function relative(space, base) {
    const iq = conj(base.q);
    return { p: rotate(iq, sub(space.p, base.p)), q: qmul(iq, space.q) };
  }
  function hitTable(origin, dir) {
    if (dir[1] > -1e-4) return null;
    const t = -origin[1] / dir[1];
    const p = add(origin, mul(dir, t));
    return Math.hypot(p[0], p[2]) <= cfg.tableRadius ? p : null;
  }
  const domErr = (name, msg) => new DOMException(msg, name);

  // ---------------------------------------------------------------- device state
  const S = {
    viewer: { p: [0, 0.42, 0.5], target: [0, 0, 0] },
    tracking: true,
    light: { dir: [0.4, 0.8, 0.45], rgb: [2.4, 2.2, 1.9], sh0: 0.45 },
    occluder: null,               // { x0, y0, x1, y1, depth } in normalised view coords (top-left origin)
    session: null, frames: 0, time: 0,
    anchors: new Set(), pendingAnchors: [], transient: null, sessions: 0,
    log: [],
  };
  const viewerPose = () => ({ p: S.viewer.p.slice(), q: lookQuat(S.viewer.p, S.viewer.target) });

  class Space extends EventTarget { constructor(kind, poseFn) { super(); this._kind = kind; this._pose = poseFn; } }
  const localSpace = () => new Space('local', () => ({ p: [0, 0, 0], q: [0, 0, 0, 1] }));

  // ---------------------------------------------------------------- frames
  class Frame {
    constructor(session, time) { this.session = session; this._time = time; this._active = true; this.trackedAnchors = new Set(S.anchors); }
    _view(aspect) {
      const vp = viewerPose(), rs = this.session.renderState;
      return { eye: 'none', projectionMatrix: perspective(cfg.fovY, aspect, rs.depthNear, rs.depthFar), transform: rigid(vp.p, vp.q), recommendedViewportScale: null, requestViewportScale() {} };
    }
    getViewerPose(ref) {
      if (!this._active) throw domErr('InvalidStateError', 'XRFrame is not active');
      const vp = relative(viewerPose(), ref._pose());
      const size = this.session._size();
      return { transform: rigid(vp.p, vp.q), emulatedPosition: !S.tracking, views: [this._view(size[0] / size[1])] };
    }
    getPose(space, base) {
      if (!this._active) throw domErr('InvalidStateError', 'XRFrame is not active');
      if (!space || !space._pose) return null;
      const r = relative(space._pose(), base._pose());
      return { transform: rigid(r.p, r.q), emulatedPosition: false };
    }
    _results(origin, dir) {
      if (!S.tracking) return [];
      const p = hitTable(origin, dir);
      if (!p) return [];
      const pose = { p, q: yawQuat(cfg.hitYaw) };
      const frame = this;
      return [{
        getPose: (base) => { const r = relative(pose, base._pose()); return { transform: rigid(r.p, r.q), emulatedPosition: false }; },
        createAnchor: () => frame._anchor(pose),
      }];
    }
    getHitTestResults(source) {
      if (!source || source._cancelled) return [];
      const vp = viewerPose();
      return this._results(vp.p, rotate(vp.q, [0, 0, -1]));
    }
    getHitTestResultsForTransientInput(source) {
      if (!source || source._cancelled || !S.transient) return [];
      const t = S.transient;
      return [{ inputSource: t.inputSource, results: this._results(t.origin, t.dir) }];
    }
    createAnchor(transform, space) {
      if (!this._active) return Promise.reject(domErr('InvalidStateError', 'XRFrame is not active'));
      const base = space._pose();
      const p = add(base.p, rotate(base.q, [transform.position.x, transform.position.y, transform.position.z]));
      const o = transform.orientation;
      return this._anchor({ p, q: qmul(base.q, [o.x, o.y, o.z, o.w]) });
    }
    _anchor(pose) {
      if (!this.session._features.includes('anchors')) return Promise.reject(domErr('NotSupportedError', 'anchors not enabled'));
      S.log.push('anchor:create');
      return new Promise((resolve) => {
        const anchor = {
          _pose: { p: pose.p.slice(), q: pose.q.slice() }, _deleted: false,
          delete() { if (!this._deleted) { this._deleted = true; S.anchors.delete(this); S.log.push('anchor:delete'); } },
        };
        anchor.anchorSpace = new Space('anchor', () => anchor._pose);
        S.pendingAnchors.push({ anchor, resolve, due: S.frames + cfg.anchorDelayFrames });
        if (cfg.anchorDelayFrames <= 0) S.flushAnchors();
      });
    }
    getLightEstimate(probe) {
      if (!probe || !this.session._features.includes('light-estimation')) return null;
      const sh = new Float32Array(27);
      sh[0] = sh[1] = sh[2] = S.light.sh0;
      const d = norm(S.light.dir);
      return {
        sphericalHarmonicsCoefficients: sh,
        primaryLightDirection: { x: d[0], y: d[1], z: d[2], w: 0 },
        primaryLightIntensity: { x: S.light.rgb[0], y: S.light.rgb[1], z: S.light.rgb[2], w: 1 },
      };
    }
    getDepthInformation(view) {
      if (!this._active) throw domErr('InvalidStateError', 'XRFrame is not active');
      if (!this.session._features.includes('depth-sensing')) throw domErr('NotSupportedError', 'depth-sensing not enabled');
      if (!S.tracking) return null;
      const [w, h] = cfg.depthSize, data = new Uint16Array(w * h);
      const vp = viewerPose(), size = this.session._size(), tanY = Math.tan((cfg.fovY * Math.PI) / 360), tanX = tanY * size[0] / size[1];
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const u = (i + 0.5) / w, v = (j + 0.5) / h; // normalised view coords, origin top-left
        let depth = 0; // 0 = no data
        const o = S.occluder;
        if (o && u >= o.x0 && u <= o.x1 && v >= o.y0 && v <= o.y1) depth = o.depth;
        else {
          const dirCam = [(2 * u - 1) * tanX, (1 - 2 * v) * tanY, -1];
          const p = hitTable(vp.p, rotate(vp.q, dirCam));
          if (p) depth = -rotate(conj(vp.q), sub(p, vp.p))[2]; // distance along the view axis
          else depth = 4.0;
        }
        data[j * w + i] = Math.min(65535, Math.round(depth * 1000));
      }
      const ident = rigid([0, 0, 0], [0, 0, 0, 1]);
      return { width: w, height: h, data: data.buffer, rawValueToMeters: 0.001, normDepthBufferFromNormView: ident, getDepthInMeters: (x, y) => data[Math.floor(y * h) * w + Math.floor(x * w)] / 1000 };
    }
  }

  // ---------------------------------------------------------------- session
  class Session extends EventTarget {
    constructor(features, init) {
      super();
      this._features = features;
      this.enabledFeatures = Object.freeze(features.slice());
      this.renderState = { baseLayer: null, layers: cfg.layers ? [] : undefined, depthNear: 0.1, depthFar: 1000, inlineVerticalFieldOfView: null };
      this.environmentBlendMode = 'alpha-blend';
      this.interactionMode = 'screen-space';
      this.visibilityState = 'visible';
      this.preferredReflectionFormat = 'srgba8';
      this.inputSources = [];
      this.domOverlayState = features.includes('dom-overlay') && init.domOverlay && init.domOverlay.root ? { type: 'screen' } : null;
      if (features.includes('depth-sensing')) { this.depthUsage = 'cpu-optimized'; this.depthDataFormat = 'luminance-alpha'; }
      this._queue = []; this._nextId = 1; this._raf = 0; this._ended = false; this._hitSources = [];
      this._layerSize = null;
    }
    _size() {
      const l = this.renderState.baseLayer || (this.renderState.layers && this.renderState.layers[0]);
      if (l) return [l.framebufferWidth || l.textureWidth, l.framebufferHeight || l.textureHeight];
      return [innerWidth, innerHeight];
    }
    updateRenderState(s) {
      if (this._ended) throw domErr('InvalidStateError', 'session ended');
      Object.assign(this.renderState, s);
    }
    async requestReferenceSpace(type) {
      if (this._ended) throw domErr('InvalidStateError', 'session ended');
      if (cfg.endOnReferenceSpace === type) { this.end(); throw domErr('InvalidStateError', 'session ended'); }
      if (type === 'viewer') return new Space('viewer', viewerPose);
      if (type === 'local' || type === 'local-floor') return localSpace();
      throw domErr('NotSupportedError', `reference space ${type} not supported`);
    }
    async requestHitTestSource({ space }) {
      if (!this._features.includes('hit-test')) throw domErr('NotSupportedError', 'hit-test not enabled');
      if (cfg.failHitTestSource) throw domErr('OperationError', 'emulated hit-test source failure');
      const src = { _space: space, _cancelled: false, cancel() { this._cancelled = true; } };
      this._hitSources.push(src);
      return src;
    }
    async requestHitTestSourceForTransientInput({ profile }) {
      if (!this._features.includes('hit-test')) throw domErr('NotSupportedError', 'hit-test not enabled');
      return { _profile: profile, _cancelled: false, cancel() { this._cancelled = true; } };
    }
    async requestLightProbe() {
      if (!this._features.includes('light-estimation')) throw domErr('NotSupportedError', 'light-estimation not enabled');
      const probe = new EventTarget();
      probe.probeSpace = localSpace();
      return probe;
    }
    requestAnimationFrame(cb) {
      if (this._ended) return 0;
      const id = this._nextId++;
      this._queue.push({ id, cb });
      if (!cfg.manual && !this._raf) this._raf = window.requestAnimationFrame((t) => { this._raf = 0; this._runFrame(t); });
      return id;
    }
    cancelAnimationFrame(id) { this._queue = this._queue.filter((e) => e.id !== id); }
    _runFrame(t) {
      if (this._ended) return;
      S.frames++; S.time = t;
      S.flushAnchors();
      const frame = new Frame(this, t);
      const batch = this._queue; this._queue = [];
      for (const { cb } of batch) {
        try { cb(t, frame); } catch (e) { S.log.push('frame-error:' + e.message); setTimeout(() => { throw e; }); }
      }
      frame._active = false;
      // a screen tap ends after its last frame: select fires with a frame that is valid during dispatch
      const tr = S.transient;
      if (tr && --tr.frames <= 0) {
        S.transient = null;
        const ef = new Frame(this, t);
        if (tr.select) {
          const ev = new Event('select'); ev.frame = ef; ev.inputSource = tr.inputSource;
          this.dispatchEvent(ev);
        }
        const ee = new Event('selectend'); ee.frame = ef; ee.inputSource = tr.inputSource;
        this.dispatchEvent(ee);
        ef._active = false;
      }
    }
    async end() {
      if (this._ended) return;
      this._ended = true;
      if (this._raf) { window.cancelAnimationFrame(this._raf); this._raf = 0; }
      this._queue = [];
      for (const a of [...S.anchors]) a.delete();
      S.session = null;
      await null;
      this.dispatchEvent(new Event('end'));
    }
  }

  S.flushAnchors = () => {
    const keep = [];
    for (const pa of S.pendingAnchors) {
      if (S.frames >= pa.due || cfg.anchorDelayFrames <= 0) {
        if (S.session) { S.anchors.add(pa.anchor); pa.resolve(pa.anchor); } else pa.resolve(pa.anchor);
      } else keep.push(pa);
    }
    S.pendingAnchors = keep;
  };

  // ---------------------------------------------------------------- layers
  class MockXRWebGLLayer {
    constructor(session, gl, init = {}) {
      const scale = init.framebufferScaleFactor || 1;
      this.framebuffer = null; // null = the canvas' default framebuffer, so the AR frame lands in screenshots
      this.framebufferWidth = Math.max(1, Math.round(gl.drawingBufferWidth * scale));
      this.framebufferHeight = Math.max(1, Math.round(gl.drawingBufferHeight * scale));
      this.antialias = init.antialias !== false;
      this.ignoreDepthValues = false;
    }
    getViewport() { return { x: 0, y: 0, width: this.framebufferWidth, height: this.framebufferHeight }; }
  }
  class MockXRWebGLBinding {
    constructor(session, gl) { this._session = session; this._gl = gl; }
    getReflectionCubeMap() { return null; }
  }
  if (cfg.layers) {
    MockXRWebGLBinding.prototype.createProjectionLayer = function (init = {}) {
      const gl = this._gl, scale = init.scaleFactor || 1;
      const w = Math.max(1, Math.round(gl.drawingBufferWidth * scale)), h = Math.max(1, Math.round(gl.drawingBufferHeight * scale));
      const color = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, color);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      let depth = null;
      if (init.depthFormat) {
        depth = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, depth);
        const stencil = init.depthFormat === gl.DEPTH24_STENCIL8;
        gl.texImage2D(gl.TEXTURE_2D, 0, init.depthFormat, w, h, 0, stencil ? gl.DEPTH_STENCIL : gl.DEPTH_COMPONENT, stencil ? gl.UNSIGNED_INT_24_8 : gl.UNSIGNED_INT, null);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
      return { textureWidth: w, textureHeight: h, ignoreDepthValues: false, fixedFoveation: 0, _color: color, _depth: depth };
    };
    MockXRWebGLBinding.prototype.getViewSubImage = function (layer) {
      return { viewport: { x: 0, y: 0, width: layer.textureWidth, height: layer.textureHeight }, colorTexture: layer._color, depthStencilTexture: layer._depth };
    };
  }
  window.XRWebGLLayer = MockXRWebGLLayer;
  window.XRWebGLBinding = MockXRWebGLBinding;
  if (typeof WebGL2RenderingContext !== 'undefined') WebGL2RenderingContext.prototype.makeXRCompatible = () => Promise.resolve();

  // ---------------------------------------------------------------- navigator.xr
  const xr = new EventTarget();
  xr.isSessionSupported = async (mode) => mode === 'immersive-ar' && !!cfg.supported;
  xr.requestSession = async (mode, init = {}) => {
    if (mode !== 'immersive-ar' || !cfg.supported) throw domErr('NotSupportedError', `${mode} is not supported`);
    if (cfg.requireActivation && navigator.userActivation && !navigator.userActivation.isActive) throw domErr('SecurityError', 'The requested session requires user activation.');
    if (S.session) throw domErr('InvalidStateError', 'An immersive session is already active.');
    S.log.push('requestSession:' + JSON.stringify({ req: init.requiredFeatures || [], opt: init.optionalFeatures || [] }));
    if (cfg.deny) throw domErr('NotAllowedError', 'Permission denied.');
    const wants = [...(init.requiredFeatures || []), ...(init.optionalFeatures || [])];
    if (cfg.rejectDepthRequest && wants.includes('depth-sensing')) throw domErr('NotSupportedError', 'emulated: depth-sensing configuration rejected');
    for (const f of init.requiredFeatures || []) if (!cfg.features.includes(f)) throw domErr('NotSupportedError', `required feature ${f} unavailable`);
    const granted = ['viewer', 'local', ...wants.filter((f) => cfg.features.includes(f))];
    const s = new Session([...new Set(granted)], init);
    S.session = s; S.sessions++;
    return s;
  };
  Object.defineProperty(Navigator.prototype, 'xr', { configurable: true, get: () => xr });

  // ---------------------------------------------------------------- test controls
  window.__xrMock = {
    cfg, state: S,
    get session() { return S.session; },
    get frames() { return S.frames; },
    setViewer(p, target = [0, 0, 0]) { S.viewer = { p: p.slice(), target: target.slice() }; },
    setTracking(on) { S.tracking = !!on; },
    setLight(l) { Object.assign(S.light, l); },
    setOccluder(o) { S.occluder = o; },
    driftAnchors(d) { for (const a of S.anchors) a._pose.p = add(a._pose.p, d); },
    anchorCount() { return S.anchors.size; },
    // screen tap at normalised device coords (-1..1, +y up); lasts `frames` frames, then 'select'
    tap(nx, ny, { frames = 2, select = true } = {}) {
      const vp = viewerPose(), size = S.session ? S.session._size() : [innerWidth, innerHeight];
      const tanY = Math.tan((cfg.fovY * Math.PI) / 360), tanX = tanY * size[0] / size[1];
      const dir = norm(rotate(vp.q, [nx * tanX, ny * tanY, -1]));
      const origin = vp.p.slice();
      const q = lookQuat(origin, add(origin, dir));
      const inputSource = { handedness: 'none', targetRayMode: 'screen', profiles: ['generic-touchscreen'], targetRaySpace: new Space('ray', () => ({ p: origin, q })) };
      S.transient = { inputSource, origin, dir, frames, select };
      if (S.session) { const ev = new Event('selectstart'); ev.inputSource = inputSource; ev.frame = new Frame(S.session, S.time); S.session.dispatchEvent(ev); }
    },
    // a tap on a DOM-overlay element: Chrome first asks the page via 'beforexrselect'
    tapElement(el, nx = 0, ny = -0.8) {
      const ev = new Event('beforexrselect', { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      if (!ev.defaultPrevented) this.tap(nx, ny);
      el.click();
      return !ev.defaultPrevented;
    },
    // manual mode: run n frames of dt seconds each
    step(n = 1, dt = 1 / 30) {
      for (let i = 0; i < n && S.session; i++) { S.session._runFrame((S.time || performance.now()) + dt * 1000); }
      return S.frames;
    },
  };
  window.__xrReady = Promise.resolve();
})();
