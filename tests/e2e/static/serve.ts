// A plain static file server for the static gallery build (npm run build:static): no API, no proxy, nothing but the
// files in apps/viewer/dist (or STATIC_DIR) on 127.0.0.1:STATIC_PORT (default 4395). Any /api request answers 404 and
// is logged, so the e2e can show the build never needs a server. Paths without a file fall back to index.html.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.env.STATIC_DIR ?? fileURLToPath(new URL('../../../apps/viewer/dist/', import.meta.url)));
const port = Number(process.env.STATIC_PORT ?? 4395);
const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.png': 'image/png' };
createServer(async (request, response) => {
  const path = decodeURIComponent((request.url ?? '/').split('?')[0]);
  if (path.startsWith('/api/')) { console.error('API request to the static gallery: ' + path); response.writeHead(404).end(); return; }
  let target = resolve(join(root, path === '/' ? 'index.html' : '.' + path));
  if (target !== root && !target.startsWith(root + sep)) { response.writeHead(404).end(); return; }
  try { if (!(await stat(target)).isFile()) target = join(root, 'index.html'); }
  catch { target = path.startsWith('/data/') || path.startsWith('/assets/') ? '' : join(root, 'index.html'); }
  if (!target) { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'content-type': types[extname(target)] ?? 'application/octet-stream' }).end(await readFile(target));
}).listen(port, '127.0.0.1', () => console.log('static gallery on http://127.0.0.1:' + port + ' from ' + root));
