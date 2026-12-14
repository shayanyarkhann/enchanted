// Static checks: everything the page references exists at the path GitHub Pages will serve, every
// module import resolves, the pinned three.js versions agree, and every module parses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const html = read('index.html');
const importMap = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
const srcFiles = exists('src') ? fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')) : [];

test('index.html references only files that exist, by relative paths', () => {
  const refs = [...html.matchAll(/\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !/^(https?:)?\/\//.test(u));
  assert.ok(refs.includes('src/main.js'), 'the app entry module is referenced');
  for (const r of refs) {
    assert.ok(!r.startsWith('/'), `${r}: root-relative paths break under the /enchanted/ project path`);
    assert.ok(exists(r), `${r} is referenced by index.html but missing`);
  }
});

test('the web app manifest is valid and its icons exist at their declared sizes', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.start_url, './index.html');
  assert.equal(m.scope, './');
  assert.ok(m.icons.length >= 2);
  for (const icon of m.icons) {
    assert.ok(!icon.src.startsWith('/'), `${icon.src} must be relative`);
    const buf = fs.readFileSync(path.join(ROOT, icon.src));
    assert.equal(buf.toString('ascii', 1, 4), 'PNG', `${icon.src} is a PNG`);
    const [w, h] = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    assert.equal(`${w}x${h}`, icon.sizes, `${icon.src} pixel size matches "sizes"`);
    assert.ok(['any', 'maskable', 'monochrome'].includes(icon.purpose || 'any'), `${icon.src}: one purpose per entry`);
  }
});

test('every module import resolves: relative imports to files, bare imports through the import map', () => {
  assert.ok(srcFiles.includes('main.js'), 'the modules live in src/, where index.html loads them from');
  for (const f of srcFiles) {
    const code = read(`src/${f}`);
    for (const m of code.matchAll(/^\s*import\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1];
      if (spec.startsWith('.')) assert.ok(exists(path.join('src', spec)), `src/${f}: ${spec} does not exist`);
      else assert.ok(spec in importMap, `src/${f}: bare import "${spec}" is not in the import map`);
    }
  }
});

test('three.js is pinned to one version everywhere (import map, preloads, devDependency)', () => {
  const pkg = JSON.parse(read('package.json'));
  const want = pkg.devDependencies.three;
  const urls = [...Object.values(importMap), ...[...html.matchAll(/rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1])];
  assert.ok(urls.length >= 5);
  for (const u of urls) assert.match(u, new RegExp(`^https://cdn\\.jsdelivr\\.net/npm/three@${want.replace(/\./g, '\\.')}/`), u);
  // the mapped files exist in that release (checked against the installed package)
  for (const u of urls) {
    const rel = u.split(`three@${want}/`)[1];
    assert.ok(fs.existsSync(path.join(ROOT, 'node_modules', 'three', rel)), `${rel} exists in three@${want}`);
  }
});

test('every module parses', () => {
  for (const f of [...srcFiles.map((s) => `src/${s}`), 'tests/helpers/xr-mock.js']) {
    const r = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: read(f), encoding: 'utf8' });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test('the inline boot guard parses and runs before the app module', () => {
  const guard = html.match(/<script>\n(\/\/ Boot guard[\s\S]*?)<\/script>/);
  assert.ok(guard, 'boot guard present');
  assert.doesNotThrow(() => new Function(guard[1]));
  assert.ok(html.indexOf('// Boot guard') < html.indexOf('<script type="module"'), 'guard is installed first');
  assert.ok(html.indexOf('<script type="importmap">') < html.indexOf('rel="modulepreload"'), 'import map precedes any module fetch');
});
