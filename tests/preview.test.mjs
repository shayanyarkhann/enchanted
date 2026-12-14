// The 3D preview (desktops, phones without AR): the full garden lifecycle with a deterministic clock.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './helpers/browser.mjs';

let H;
before(async () => { H = await launch(); });
after(async () => { await H.close(); });

const W = 360, HT = 480;
const openPreview = async () => {
  const app = await H.open({ query: `?test&w=${W}&h=${HT}`, viewport: { width: W, height: HT } });
  return app;
};
const click = (app, id) => app.ev((i) => document.getElementById(i).click(), id);
const advance = (app, s) => app.ev((x) => __E.advance(x), s);
// fraction of canvas pixels that differ from the corner pixel (the backdrop): is anything drawn?
const drawn = (app) => app.ev(() => {
  __E.render();
  const gl = __E.renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  let n = 0;
  for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - px[0]) + Math.abs(px[i + 1] - px[1]) + Math.abs(px[i + 2] - px[2]) > 24) n++;
  return n / (w * h);
});

test('boots on a desktop without WebXR: explains why, offers the 3D view, loads cleanly', async () => {
  const app = await openPreview();
  const s = await app.state();
  assert.equal(s.mode, 'intro');
  assert.equal(s.begin, 'AR isn’t available here');
  assert.match(s.why, /You can still view the garden in 3D/);
  assert.equal(await app.ev(() => document.getElementById('view3d').className), 'go', '"View in 3D" becomes the primary action');
  assert.deepEqual(H.server.requests.filter((r) => r.status !== 200), [], 'every request is served (no 404 under /enchanted/)');
  assert.deepEqual(app.problems(), []);
  await app.close();
});

test('the whole garden grows: box, reveal, lilies, creature, living — and it is actually drawn', async () => {
  const app = await openPreview();
  await app.ev(() => __E.preview());
  let s = await app.state();
  assert.equal(s.phase, 'empty');
  assert.equal(s.bar, true, 'controls are reachable from the start');
  assert.equal(s.resetDisabled, true, 'nothing to start over yet');
  assert.equal(s.introInert, true);
  await advance(app, 1.2);
  s = await app.state();
  assert.equal(s.phase, 'box');
  assert.equal(s.resetDisabled, false);
  assert.equal(s.hint, 'Tap the box');
  await advance(app, 1.0); // the label waits for the box to finish arriving
  assert.ok(await app.ev(() => document.getElementById('label').classList.contains('on')), 'the "tap to discover" label shows');
  assert.ok(await drawn(app) > 0.05, 'the box and table are drawn');

  assert.equal(await app.ev(() => __E.tapToward([0, 0.03, 0])), 'box');
  await advance(app, 3);
  s = await app.state();
  assert.equal(s.phase, 'reveal');
  assert.ok(s.lilies.growth > 0, 'lilies are growing');
  await advance(app, 6);
  s = await app.state();
  assert.ok(s.lilies.bloom[0] > 0.9, 'the first lily has bloomed');
  assert.equal(s.state, 'emerge', 'the creature climbs out');
  await advance(app, 9);
  s = await app.state();
  assert.equal(s.phase, 'living');
  assert.match(s.hint, /Drag to look around/);
  assert.ok(await drawn(app) > 0.05);
  s = await app.state(); // render counters describe the frame just drawn
  assert.ok(s.verts > 10000 && s.calls > 50 && s.tris > 100000, `a full scene is rendered (${s.verts} verts, ${s.calls} calls, ${s.tris} tris)`);
  assert.deepEqual(app.problems(), []);
  await app.close();
});

test('"Start over" can be pressed at any time and the garden always comes back (never stuck leaving)', async () => {
  const app = await openPreview();
  await app.ev(() => __E.preview());
  await advance(app, 1.2);
  await click(app, 'bReset');
  assert.equal((await app.state()).phase, 'leaving');
  await click(app, 'bReset'); // a second press while leaving: ignored
  await advance(app, 1.0);
  let s = await app.state();
  assert.equal(s.phase, 'empty');
  assert.equal(s.rootVisible, false);
  assert.equal(s.resetDisabled, true, 'nothing to start over while the table is empty');
  assert.equal(await app.ev(() => __E.world.leave('reset')), false, 'leaving an empty table is a no-op');
  await advance(app, 1.0);
  s = await app.state();
  assert.equal(s.phase, 'box', 'a new box arrives');
  assert.equal(s.rootVisible, true);
  await app.close();
});

test('"Discover another" grows a different garden in place', async () => {
  const app = await openPreview();
  await app.ev(() => __E.preview());
  await advance(app, 1.2);
  const seed0 = await app.ev(() => __E.world.seed);
  const creature0 = await app.ev(() => { window.__c0 = __E.world.creature; return __E.world.creature.vertexCount; });
  await click(app, 'bNew');
  await advance(app, 1.1);
  const s = await app.state();
  assert.equal(s.phase, 'box');
  assert.equal(await app.ev(() => __E.world.seed), seed0 + 1);
  assert.ok(await app.ev(() => __E.world.creature !== window.__c0), `a new creature was built (old one had ${creature0} verts)`);
  await app.close();
});

test('leaving mid-garden and coming back starts fresh (no stale bloom, bent stems or old lighting)', async () => {
  const app = await openPreview();
  await app.ev(() => __E.preview());
  await advance(app, 1.2);
  await app.ev(() => __E.tapToward([0, 0.03, 0]));
  await advance(app, 14);
  await app.ev(() => __E.world.lilies.attract(0, new __E.THREE.Vector3(0.05, 0.02, 0.05), 0.5));
  // as if an AR light estimate had been left behind
  await app.ev(() => __E.world.setEstimate(new __E.THREE.Vector3(1, 0.2, 0), new __E.THREE.Color(0.7, 0.4, 0.2), 1));
  let s = await app.state();
  assert.ok(s.lilies.bloom[0] > 0.9);
  await click(app, 'bExit');
  s = await app.state();
  assert.equal(s.mode, 'intro');
  assert.equal(s.introHidden, false);
  assert.equal(s.introInert, false);
  assert.equal(s.bar, false);
  assert.equal(await app.ev(() => document.activeElement.id), 'view3d', 'focus returns to the primary action');

  await app.ev(() => __E.preview());
  await advance(app, 1.2);
  await app.ev(() => __E.tapToward([0, 0.03, 0]));
  await advance(app, 4);
  s = await app.state();
  assert.equal(s.phase, 'reveal');
  assert.deepEqual(s.lilies.bloom, [0, 0, 0, 0, 0, 0], 'buds are closed while the stems regrow');
  assert.deepEqual(s.lilies.attract, [0, 0, 0], 'no stem is still bent toward the old creature');
  assert.deepEqual(s.light, { key: 2.2, color: 'fff3e8', hemi: 0.75, est: false }, 'studio light, not a leftover estimate');
  await app.close();
});

test('a sniff cut short by a tap lets the stem spring back', async () => {
  const app = await openPreview();
  await app.ev(() => __E.preview());
  await advance(app, 1.2);
  await app.ev(() => __E.tapToward([0, 0.03, 0]));
  await advance(app, 18);
  assert.equal((await app.state()).phase, 'living');
  await app.ev(() => __E.world.brain.go('sniff', { stem: 0 }));
  let att = 0;
  for (let i = 0; i < 40 && att < 0.2; i++) { await advance(app, 0.25); att = (await app.state()).lilies.attract[0]; }
  assert.ok(att >= 0.2, `the creature pulls the stem while sniffing (attract ${att})`);
  await app.ev(() => __E.world.brain.onTap());
  assert.equal((await app.state()).state, 'happy');
  await advance(app, 2.5);
  assert.equal((await app.state()).lilies.attract[0], 0, 'released after the interruption');
  await app.close();
});

test('the hidden intro cannot be focused or tapped while the garden is showing', async () => {
  const app = await openPreview();
  await app.ev(() => document.getElementById('view3d').focus());
  await app.ev(() => __E.preview());
  const r = await app.ev(() => { const b = document.getElementById('view3d'); b.focus(); return { focused: document.activeElement === b, inert: document.getElementById('intro').inert }; });
  assert.deepEqual(r, { focused: false, inert: true });
  await app.close();
});

test('taps open the box; a pinch (second finger) does not count as a tap', async () => {
  const app = await openPreview();
  await app.ev(() => __E.preview());
  await advance(app, 1.2);
  await app.ev(() => __E.cam([0, 0.3, 0.46], [0, 0.04, 0]));
  const at = await app.ev(() => { const v = new __E.THREE.Vector3(0, 0.03, 0).project(__E.camera); const r = __E.renderer.domElement.getBoundingClientRect(); return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height }; });
  // two fingers down on the box, then up: a pinch, not a tap
  await app.ev(({ x, y }) => {
    const c = __E.renderer.domElement, o = { clientX: x, clientY: y, bubbles: true, pointerType: 'touch' };
    c.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 1, isPrimary: true }));
    c.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 2, isPrimary: false }));
    c.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerId: 2, isPrimary: false }));
    c.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerId: 1, isPrimary: true }));
  }, at);
  assert.equal((await app.state()).phase, 'box', 'the pinch left the box closed');
  await app.page.mouse.click(at.x, at.y);
  assert.equal((await app.state()).phase, 'reveal', 'a real click on the box opens it');
  await app.close();
});

test('the table\'s wood grain tiles without a seam (the texture repeats across the table)', async () => {
  const app = await openPreview();
  await app.ev(() => __E.preview());
  // where the texture wraps, its last column meets its first: they should differ no more than
  // ordinary neighbouring columns do (a seam showed as about 16 times more)
  const m = await app.ev(() => {
    const t = __E.world.scene.children.find((o) => o.isMesh && o.material && o.material.map && o.geometry.type === 'CircleGeometry');
    const c = t.material.map.image, W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data;
    const col = (a, b) => { let s = 0; for (let y = 0; y < H; y++) for (let k = 0; k < 3; k++) s += Math.abs(d[(y * W + a) * 4 + k] - d[(y * W + b) * 4 + k]); return s / (H * 3); };
    let inner = 0, n = 0;
    for (let x = 8; x < W - 8; x += 16) { inner += col(x, x + 1); n++; }
    return { repeats: t.material.map.wrapS === __E.THREE.RepeatWrapping, wrap: col(W - 1, 0), inner: inner / n };
  });
  assert.equal(m.repeats, true);
  assert.ok(m.wrap < 2 * m.inner, `the wrap joins like any two neighbouring columns (wrap ${m.wrap.toFixed(3)}, neighbours ${m.inner.toFixed(3)})`);
  await app.close();
});
