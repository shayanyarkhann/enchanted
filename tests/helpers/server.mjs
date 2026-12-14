// Minimal static file server that mimics GitHub Pages for a *project* site: the repository
// is served under a sub-path (e.g. /enchanted/), so any absolute or wrongly-relative URL
// in the app shows up as a 404 in tests exactly as it would on github.io.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export function startServer({ root, base = '/enchanted/', port = 0, host = '127.0.0.1' } = {}) {
  const absRoot = path.resolve(root);
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let status = 200;
    let file = null;
    if (url.pathname === base.slice(0, -1)) { res.writeHead(301, { Location: base }); res.end(); return; }
    if (!url.pathname.startsWith(base)) status = 404;
    else {
      const rel = decodeURIComponent(url.pathname.slice(base.length)) || 'index.html';
      const candidate = path.resolve(absRoot, rel);
      // never serve outside the root, never serve dot-files/dirs (GitHub Pages does not publish .git)
      if (!candidate.startsWith(absRoot + path.sep) && candidate !== absRoot) status = 404;
      else if (rel.split('/').some((seg) => seg.startsWith('.'))) status = 404;
      else {
        file = fs.existsSync(candidate) && fs.statSync(candidate).isDirectory() ? path.join(candidate, 'index.html') : candidate;
        if (!fs.existsSync(file)) status = 404;
      }
    }
    requests.push({ path: url.pathname, status });
    if (status !== 200) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('404 Not Found'); return; }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const { port: p } = server.address();
      resolve({
        url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${p}${base}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// `node tests/helpers/server.mjs [port]` serves the repository for manual testing.
if (import.meta.url === `file://${process.argv[1]}`) {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
  const s = await startServer({ root, port: +process.argv[2] || 8080 });
  console.log(`Serving ${root} at ${s.url}`);
}
