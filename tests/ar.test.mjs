// AR mode against an emulated WebXR device (tests/helpers/xr-mock.js): session start and failure
// paths, placement, anchors, taps, occlusion, light estimation, tracking loss, quality, teardown.
// Frames are stepped by hand, so every run sees exactly the same sequence.
// This proves the app's logic against the WebXR API; it is not a substitute for a real phone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './helpers/browser.mjs';

let H;
before(async () => { H = await launch(); });
after(async () => { await H.close(); });

const XW = 360, XH = 640;
const openAR = (cfg = {}, query = '?xrtest') => H.open({ query, viewport: { width: XW, height: XH }, xr: { manual: true, ...cfg } });
const step = (app, n = 1, dt = 1 / 30) => app.ev(([k, d]) => __xrMock.step(k, d), [n, dt]);
const mock = (app, fn, arg) => app.ev(fn, arg);
const settle = (app) => app.page.waitForFunction(() => __E.state().mode !== 'intro' || document.getElementById('why').textContent !== '' || !document.getElementById('begin').disabled);
async function begin(app) {
  await app.page.click('#begin');
  await settle(app);
}
async function beginAndPlace(app) {
  await begin(app);
  assert.equal((await app.state()).mode, 'ar');
  await step(app, 30);
  const s = await app.state();
  assert.equal(s.phase, 'box', 'the box was placed on the table');
  return s;
}
const root = (app) => app.ev(() => __E.world.root.matrix.elements.slice(12, 15).map((v) => +v.toFixed(3)));
const presenting = (app) => app.ev(() => __E.renderer.xr.isPresenting);
const xrViewport = (app) => app.ev(() => __E.renderer.xr.getCamera().cameras[0].viewport.toArray());

test('AR is offered when the device supports it', async () => {
  const app = await openAR();
  await app.page.waitForFunction(() => !document.getElementById('begin').disabled);
  const s = await app.state();
  assert.equal(s.begin, 'Begin');
  assert.equal(s.why, '');
  assert.equal(await app.ev(() => document.getElementById('view3d').className), 'alt');
  await app.close();
});

for (const layers of [false, true]) {
  test(`start, scan and place the box (${layers ? 'XRProjectionLayer' : 'XRWebGLLayer'} path)`, async () => {
    const app = await openAR({ layers });
    await begin(app);
    let s = await app.state();
    assert.equal(s.mode, 'ar');
    assert.equal(s.hint, 'Slowly look around a table or the floor');
    assert.equal(s.bar, true, 'Leave is reachable while scanning');
    assert.equal(s.resetDisabled, true);
    assert.equal(await app.ev(() => document.getElementById('bExit').disabled), false);
    const req = await mock(app, () => __xrMock.state.log.filter((l) => l.startsWith('requestSession')));
    assert.equal(req.length, 1, 'one request with every optional feature');
    assert.match(req[0], /"req":\["hit-test"\].*"anchors".*"dom-overlay".*"light-estimation".*"depth-sensing"/);
    assert.equal(await mock(app, () => !!__xrMock.session.renderState.baseLayer), !layers, 'the intended layer path is exercised');

    await step(app, 2);
    assert.ok(await app.ev(() => document.getElementById('reticle').classList.contains('on')), 'the reticle shows a surface');
    await step(app, 28);
    s = await app.state();
    assert.equal(s.phase, 'box');
    assert.equal(s.ar.placed, true);
    assert.equal(s.ar.anchored, true);
    assert.equal(await mock(app, () => __xrMock.anchorCount()), 1);
    assert.equal(s.hint, 'Tap the box. Or tap the table to move it.');
    assert.equal(s.ar.depthOn, 1, 'depth occlusion is live');
    const vp = await xrViewport(app);
    assert.ok(vp[2] > 100 && vp[3] > 100);
    assert.deepEqual(s.occVP, vp, 'occlusion and point sizes use the real XR viewport');
    assert.deepEqual(app.problems(), []);
    await app.close();
  });
}

test('the whole garden in AR, then leaving cleans up and the 3D view starts from studio light', async () => {
  const app = await openAR({}, '?xrtest&speed=4');
  await beginAndPlace(app);
  await mock(app, () => __xrMock.tap(0, 0)); // the box is in the middle of the screen
  await step(app, 4);
  assert.equal((await app.state()).phase, 'reveal');
  await step(app, 150);
  let s = await app.state();
  assert.equal(s.phase, 'living');
  assert.equal(s.ar.estimating, true, 'light estimation drives the key light');
  assert.equal(s.light.est, true);
  assert.ok(s.light.hemi < 0.1, `the estimated ambient replaces the studio fill (hemi ${s.light.hemi})`);
  assert.equal(await app.ev(() => !!__E.world.scene.children.find((o) => o.isGroup && o.lightProbe)), true, 'the estimated light probe is in the scene');

  await app.page.click('#bExit');
  await app.page.waitForFunction(() => __E.state().mode === 'intro');
  s = await app.state();
  assert.equal(await presenting(app), false);
  assert.equal(s.ar.session, false);
  assert.equal(await mock(app, () => __xrMock.anchorCount()), 0, 'the anchor was released');
  assert.equal(s.ar.depthOn, 0);
  assert.equal(s.introHidden, false);
  assert.equal(await app.ev(() => document.activeElement.id), 'begin');
  assert.equal(await app.ev(() => !!__E.world.scene.children.find((o) => o.isGroup && o.lightProbe)), false, 'the estimated light left with the session');

  await app.page.click('#view3d');
  await app.page.waitForFunction(() => __E.state().mode === 'preview');
  s = await app.state();
  assert.deepEqual(s.light, { key: 2.2, color: 'fff3e8', hemi: 0.75, est: false });
  assert.deepEqual(app.problems(), []);
  await app.close();
});

test('declined camera permission: a clear message, no second prompt, back to the intro', async () => {
  const app = await openAR({ deny: true });
  await begin(app);
  const s = await app.state();
  assert.equal(s.mode, 'intro');
  assert.match(s.why, /Camera access was declined/);
  assert.equal(s.begin, 'Begin');
  assert.equal(await app.ev(() => document.getElementById('overlay').classList.contains('off')), true);
  assert.equal((await mock(app, () => __xrMock.state.log.filter((l) => l.startsWith('requestSession')))).length, 1);
  await app.close();
});

test('a device that rejects the depth configuration still gets AR, without occlusion', async () => {
  const app = await openAR({ rejectDepthRequest: true });
  await beginAndPlace(app);
  const req = await mock(app, () => __xrMock.state.log.filter((l) => l.startsWith('requestSession')));
  assert.equal(req.length, 2, 'retried once');
  assert.doesNotMatch(req[1], /depth-sensing/);
  const s = await app.state();
  assert.equal(s.ar.has.depth, false);
  assert.equal(s.ar.depthOn, 0);
  await app.page.waitForFunction(() => /can’t sense depth/.test(__E.state().toast), null, { timeout: 5000 });
  assert.deepEqual(app.problems(), []);
  await app.close();
});

test('a start without a user gesture is refused once, with a hint to tap again', async () => {
  const app = await openAR();
  await app.page.waitForFunction(() => !document.getElementById('begin').disabled);
  await app.ev(() => { const o = navigator.xr.requestSession; window.__requests = 0; navigator.xr.requestSession = (...a) => { window.__requests++; return o(...a); }; });
  // the start is not backed by a fresh user gesture (Playwright's own evaluate() carries one, so hide it)
  await app.ev(() => Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: false, hasBeenActive: true } }));
  await app.ev(() => document.getElementById('begin').click());
  await settle(app);
  const s = await app.state();
  assert.equal(s.mode, 'intro');
  assert.equal(s.why, 'AR has to start from a tap. Tap Begin again.');
  assert.equal(await app.ev(() => window.__requests), 1, 'no pointless retry');
  await app.close();
});

test('a session that fails half-way through starting is ended, and AR can start again', async () => {
  const app = await openAR({ failHitTestSource: true });
  await begin(app);
  let s = await app.state();
  assert.equal(s.mode, 'intro');
  assert.match(s.why, /AR couldn’t start on this phone \(emulated hit-test source failure\)/);
  assert.equal(await mock(app, () => !!__xrMock.session), false, 'the half-started session was ended');
  assert.equal(await presenting(app), false);
  assert.equal(await app.ev(() => document.getElementById('overlay').classList.contains('off')), true);
  await mock(app, () => { __xrMock.cfg.failHitTestSource = false; });
  await beginAndPlace(app);
  s = await app.state();
  assert.equal(s.why, '');
  await app.close();
});

test('the session ending while it starts returns quietly to the intro', async () => {
  const app = await openAR({ endOnReferenceSpace: 'viewer' });
  await begin(app);
  await app.page.waitForFunction(() => !document.getElementById('begin').disabled);
  const s = await app.state();
  assert.equal(s.mode, 'intro');
  assert.equal(s.why, '', 'nothing went wrong from the person’s point of view');
  assert.equal(await presenting(app), false);
  await mock(app, () => { __xrMock.cfg.endOnReferenceSpace = null; });
  await beginAndPlace(app);
  await app.close();
});

test('no light estimation: studio light, a notice, and no unhandled errors', async () => {
  const app = await openAR({ features: ['hit-test', 'anchors', 'dom-overlay', 'depth-sensing'] });
  await beginAndPlace(app);
  await step(app, 30);
  const s = await app.state();
  assert.equal(s.ar.has.light, false);
  assert.equal(s.ar.estimating, false);
  assert.equal(s.light.hemi, 0.75);
  await app.page.waitForFunction(() => /Light estimation isn’t available/.test(__E.state().toast), null, { timeout: 5000 });
  assert.deepEqual(app.problems(), []);
  await app.close();
});

test('losing tracking asks the person to hold still, and the notice clears on recovery', async () => {
  const app = await openAR();
  await beginAndPlace(app);
  await mock(app, () => __xrMock.setTracking(false));
  await step(app, 15);
  let s = await app.state();
  assert.equal(s.ar.tracking, false);
  assert.equal(s.toast, 'Hold still, finding where we were…');
  await mock(app, () => __xrMock.setTracking(true));
  await step(app, 2);
  s = await app.state();
  assert.equal(s.ar.tracking, true);
  assert.equal(s.toast, '');
  await app.close();
});

test('tapping the table moves the box; quick moves leave one anchor; a tap on nothing does not move it', async () => {
  const app = await openAR({ anchorDelayFrames: 12 });
  await beginAndPlace(app);
  await step(app, 15); // first anchor resolves
  const p0 = await root(app);
  await mock(app, () => __xrMock.tap(0.5, -0.4));
  await step(app, 4);
  const p1 = await root(app);
  assert.ok(Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) > 0.05, `moved from ${p0} to ${p1}`);
  assert.ok(Math.abs(p1[1]) < 1e-3, 'still on the table top');
  assert.equal((await app.state()).phase, 'box');
  // a second move while the first move's anchor is still pending
  await mock(app, () => __xrMock.tap(-0.5, -0.5));
  await step(app, 4);
  await step(app, 30);
  const s = await app.state();
  assert.equal(await mock(app, () => __xrMock.anchorCount()), 1, 'stale anchors are deleted when they resolve');
  assert.equal(s.ar.anchored, true);
  assert.ok(await app.ev(() => __E.world.known.every((k) => Math.hypot(k.x, k.z) <= 0.31 && k.y === 0)), 'walkable samples were carried into the new spot');
  // a tap that meets no surface (the sky) leaves the box where it is
  const p2 = await root(app), a0 = await app.ev(() => __E.world.box.appearT);
  await mock(app, () => __xrMock.tap(0, 0.95));
  await step(app, 6);
  assert.deepEqual(await root(app), p2);
  assert.ok(await app.ev(() => __E.world.box.appearT) > a0, 'the box was not placed again');
  await app.close();
});

test('"Start over" in AR: the control tap does not reach the scene, the box is placed again', async () => {
  const app = await openAR();
  await beginAndPlace(app);
  const passed = await app.ev(() => __xrMock.tapElement(document.getElementById('bReset')));
  assert.equal(passed, false, 'beforexrselect kept the tap out of the AR scene');
  await step(app, 4);
  assert.equal((await app.state()).phase, 'leaving', 'started over (and did not open the box)');
  await step(app, 32);
  let s = await app.state();
  assert.equal(s.phase, 'empty');
  assert.equal(s.ar.placed, false, 'scanning again');
  await step(app, 30);
  s = await app.state();
  assert.equal(s.phase, 'box');
  assert.equal(await mock(app, () => __xrMock.anchorCount()), 1);
  await app.close();
});

test('adaptive quality: a steady 30 fps camera keeps full quality, dropped frames step it down', async () => {
  const app = await openAR();
  await beginAndPlace(app);
  await step(app, 210, 1 / 30); // 7 s at the camera's pace
  assert.equal((await app.state()).quality, 0, 'no degradation at a steady 30 fps');
  await step(app, 140, 1 / 20); // 7 s at 20 fps
  assert.ok((await app.state()).quality >= 1, 'quality steps down when frames are dropped');
  await app.close();
});

test('leaving while still scanning ends the session', async () => {
  const app = await openAR();
  await mock(app, () => __xrMock.setViewer([0, 0.4, 0.5], [0, 1.4, -1])); // looking up: no surface
  await begin(app);
  await step(app, 20);
  assert.equal((await app.state()).ar.placed, false);
  await app.page.click('#bExit');
  await app.page.waitForFunction(() => __E.state().mode === 'intro');
  assert.equal(await presenting(app), false);
  assert.equal(await mock(app, () => !!__xrMock.session), false);
  await app.close();
});
