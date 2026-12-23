import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { serveEnka } from '../../../src/web/server/enka.mjs';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { REPO_ROOT } from '../../lib/shared/repo.mjs';

const MIME_TYPES = {
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const { options } = parseCliArgs(process.argv.slice(2), {
  options: ['dir', 'base', 'port'],
  usage: 'node tools/scripts/dev/serve-dist.mjs [--dir=<path>] [--base=/] [--port=5175]',
});

const root = resolve(REPO_ROOT, options.dir ?? 'src/web/dist');
const base = options.base ?? '/';
const port = Number(options.port ?? '5175');

if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(base)) {
  throw new Error('Base must be / or a slash-delimited path ending in /.');
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405);
      response.end();
      return;
    }
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (base !== '/' && pathname === base.slice(0, -1)) {
      response.writeHead(308, { Location: base });
      response.end();
      return;
    }
    if (!pathname.startsWith(base)) {
      response.writeHead(404);
      response.end();
      return;
    }
    const relPath = pathname.slice(base.length) || 'index.html';
    const enka = /^api\/enka\/(\d{9,10})$/.exec(relPath);
    if (enka) {
      await serveEnka(request, response, enka[1]);
      return;
    }
    if (relPath.split(/[\\/]/).some(part => part.startsWith('.'))) {
      response.writeHead(404);
      response.end();
      return;
    }
    const target = resolve(root, relPath);
    if (!target.startsWith(root + sep)) {
      response.writeHead(404);
      response.end();
      return;
    }
    let bytes;
    try {
      bytes = await readFile(target);
    } catch {
      response.writeHead(404);
      response.end();
      return;
    }
    const isLicenseFile = relPath.startsWith('licenses/') && /(?:^|\/)LICENSE$/.test(relPath);
    const contentType = MIME_TYPES[extname(target)] ?? (isLicenseFile ? 'text/plain; charset=utf-8' : undefined);
    if (!contentType) {
      response.writeHead(404);
      response.end();
      return;
    }
    const cacheControl = relPath.startsWith('assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': bytes.length,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : bytes);
  } catch {
    response.writeHead(400);
    response.end();
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Static validation server: http://127.0.0.1:${server.address().port}${base}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close();
    server.closeAllConnections();
  });
}
