// Layout on phone screens, the boot guard's failure messages, and the idle intro.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, ROOT } from './helpers/browser.mjs';

let H;
before(async () => { H = await launch(); });
after(async () => { await H.close(); });

const PHONES = [
  ['small portrait', 320, 568], ['portrait', 360, 640], ['tall portrait', 390, 844],
  ['landscape', 844, 390], ['small landscape', 667, 375],
];
const rect = (app, sel) => app.ev((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }, sel);

for (const [name, w, h] of PHONES) {
  test(`${name} ${w}×${h}: the intro's actions are on screen, the garden controls fit`, async () => {
    const app = await H.open({ query: '', viewport: { width: w, height: h }, mobile: true });
    await app.page.waitForFunction(() => !/Checking/.test(document.getElementById('begin').textContent));
    for (const id of ['#view3d', '#begin']) {
      const r = await rect(app, id);
      assert.ok(r.top >= 0 && r.bottom <= h && r.left >= 0 && r.right <= w, `${id} is fully visible (${JSON.stringify(r)})`);
    }
    // everything else in the card can be scrolled to (nothing is cut off for good)
    const sc = await app.ev(() => { const i = document.getElementById('intro'); i.scrollTop = i.scrollHeight; const f = document.querySelector('.card .fine:last-child').getBoundingClientRect(); return { bottom: f.bottom, vh: innerHeight }; });
    assert.ok(sc.bottom <= sc.vh + 1, 'the last line of the intro can be scrolled into view');
    await app.page.tap('#view3d');
    await app.page.waitForFunction(() => document.getElementById('bar').classList.contains('on'));
    const bar = await rect(app, '#bar'), hint = await rect(app, '#hint');
    assert.ok(bar.top >= 0 && bar.bottom <= h && bar.left >= 0 && bar.right <= w, 'the control bar is on screen');
    assert.ok(hint.bottom <= bar.top, 'the hint sits above the controls');
    assert.deepEqual(app.problems(), []);
    await app.close();
  });
}

test('nothing is drawn behind the intro; drawing starts with the garden', async () => {
  const app = await H.open({ query: '?xrtest', viewport: { width: 360, height: 640 } }); // real render loop
  await app.page.waitForTimeout(300);
  const boot = await app.ev(() => __E.renderer.info.render.frame); // the environment map bake at startup
  await app.page.waitForTimeout(600);
  assert.equal(await app.ev(() => __E.renderer.info.render.frame), boot, 'no frames rendered while the intro covers the canvas');
  await app.page.click('#view3d');
  await app.page.waitForFunction(() => __E.renderer.info.render.frame > 5);
  await app.page.click('#bExit');
  await app.page.waitForTimeout(200);
  const f0 = await app.ev(() => __E.renderer.info.render.frame);
  await app.page.waitForTimeout(500);
  assert.equal(await app.ev(() => __E.renderer.info.render.frame), f0, 'back at the intro, the loop idles again');
  await app.close();
});

// a three.js file that differs from the pinned release by one harmless comment (as a corrupting proxy or a
// compromised CDN would send it): the integrity hashes in index.html make the browser refuse it
const altered = (rel) => (ctx) => ctx.route(new RegExp(`/npm/three@[\\d.]+/${rel.replace(/\./g, '\\.')}$`), (r) => r.fulfill({
  status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' },
  body: `${fs.readFileSync(path.join(ROOT, 'node_modules', 'three', rel), 'utf8')}\n// altered on the way\n`,
}));
const FAILS = {
  'the CDN is unreachable': { init: (ctx) => ctx.route(/cdn\.jsdelivr\.net/, (r) => r.fulfill({ status: 503, body: 'down' })), begin: 'Try again', why: /Check your connection/ },
  'WebGL 2 is unavailable': { init: (ctx) => ctx.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return t === 'webgl2' ? null : g.call(this, t, ...a); }; }), begin: 'The garden can’t grow here', disabled: true, why: /WebGL 2/ },
  'the browser has no import maps': { init: async (ctx) => {
    await ctx.addInitScript(() => { HTMLScriptElement.supports = (t) => t !== 'importmap'; });
    await ctx.route(/\/enchanted\/(index\.html)?$/, async (r) => { const res = await r.fetch(); r.fulfill({ response: res, body: (await res.text()).replace(/<script type="importmap">[\s\S]*?<\/script>/, '') }); });
  }, begin: 'Try again', why: /too old/ },
  'a module fails to evaluate': { init: (ctx) => ctx.route(/\/enchanted\/src\/world\.js$/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: 'export class World { constructor( }' })), begin: 'Try again', why: /couldn’t load/ },
  'three.js arrives altered (the preloaded core)': { init: altered('build/three.core.js'), begin: 'Try again', why: /couldn’t load/, log: /integrity/i },
  'three.js arrives altered (an add-on)': { init: altered('examples/jsm/controls/OrbitControls.js'), begin: 'Try again', why: /couldn’t load/, log: /integrity/i },
};
for (const [name, f] of Object.entries(FAILS)) {
  test(`boot guard: when ${name}, the intro says so instead of hanging`, async () => {
    const app = await H.open({ query: '', viewport: { width: 390, height: 844 }, init: f.init, wait: false });
    await app.page.waitForFunction(() => document.getElementById('why').textContent.length > 0, null, { timeout: 15000 });
    const r = await app.ev(() => ({ begin: document.getElementById('begin').textContent, disabled: document.getElementById('begin').disabled, view3d: document.getElementById('view3d').hidden, why: document.getElementById('why').textContent, booted: !!window.__booted }));
    assert.equal(r.begin, f.begin);
    assert.equal(r.disabled, !!f.disabled);
    assert.equal(r.view3d, true, 'the 3D button is hidden: it could not work');
    assert.match(r.why, f.why);
    assert.equal(r.booted, false);
    if (f.log) assert.ok(app.logs.some((l) => f.log.test(l.text)), `the console says why: ${JSON.stringify(app.logs)}`);
    await app.close();
  });
}
