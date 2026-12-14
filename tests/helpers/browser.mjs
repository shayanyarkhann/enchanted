// Shared harness for the browser tests: one Chromium per test file, the site served the way GitHub
// Pages serves it (under /enchanted/), three.js answered from node_modules instead of the CDN, web
// fonts stubbed. Nothing is fetched from the internet, so the tests are hermetic and repeatable.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const THREE_DIR = path.join(ROOT, 'node_modules', 'three');
const MOCK = fs.readFileSync(path.join(ROOT, 'tests', 'helpers', 'xr-mock.js'), 'utf8');
const { chromium } = createRequire(import.meta.url)('playwright');

// the three.js version the page asks for, read from the import map
export function importMapVersion() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/cdn\.jsdelivr\.net\/npm\/three@([\d.]+)\//);
  return m && m[1];
}

// console noise that is not an app problem (SwiftShader readbacks, the deliberately stubbed fonts)
const NOISE = [/GPU stall due to ReadPixels/, /fonts\.(googleapis|gstatic)\.com/];

export async function launch() {
  const server = await startServer({ root: ROOT });
  const browser = await chromium.launch();
  const version = importMapVersion();
  const cdn = new RegExp(`^https://cdn\\.jsdelivr\\.net/npm/three@${version.replace(/\./g, '\\.')}/(.*)$`);

  // opts: { query, viewport, xr (emulator config or null), mobile, init(ctx) for extra routes/scripts }
  async function open({ query = '', viewport = { width: 540, height: 720 }, xr = null, mobile = false, init = null, wait = true } = {}) {
    const ctx = await browser.newContext({ viewport, ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : {}) });
    await ctx.route(cdn, (route) => {
      const rel = route.request().url().match(cdn)[1];
      const file = path.join(THREE_DIR, rel);
      if (!file.startsWith(THREE_DIR + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
      return route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) });
    });
    await ctx.route(/^https:\/\/fonts\.googleapis\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route(/^https:\/\/fonts\.gstatic\.com\//, (r) => r.fulfill({ status: 404, body: '' }));
    if (xr) await ctx.addInitScript(`window.__xrMockConfig = ${JSON.stringify(xr)};\n${MOCK}`);
    if (init) await init(ctx);
    const page = await ctx.newPage();
    const logs = [];
    page.on('console', (m) => logs.push({ type: m.type(), text: m.text() }));
    page.on('pageerror', (e) => logs.push({ type: 'pageerror', text: `${e.message}\n${e.stack || ''}` }));
    page.on('requestfailed', (r) => logs.push({ type: 'requestfailed', text: r.url() }));
    await page.goto(server.url + query, { waitUntil: 'load' });
    if (wait) await page.waitForFunction(() => window.__booted === true && (!window.__E || window.__E.ready), null, { timeout: 30000 });
    const ev = (fn, arg) => page.evaluate(fn, arg);
    return {
      page, ctx, ev, logs,
      state: () => page.evaluate(() => window.__E.state()),
      // errors and warnings worth failing a test for
      problems: () => logs.filter((l) => (l.type === 'error' || l.type === 'warning' || l.type === 'pageerror' || l.type === 'requestfailed') && !NOISE.some((n) => n.test(l.text))),
      close: () => ctx.close(),
    };
  }

  return {
    server, browser, open,
    close: async () => { await browser.close(); await server.close(); },
  };
}
