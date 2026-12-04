import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.webmanifest', '.wasm']);

interface Entry {
  type: string;
  raw: Buffer;
  br?: Buffer;
  gzip?: Buffer;
}

/** Serves the built front end from memory, with an index.html fallback for client-side routes. */
export function createStaticHandler(webDir: string): (request: Request) => Response | null {
  const root = path.resolve(webDir);
  const cache = new Map<string, Entry | null>();

  function load(relative: string): Entry | null {
    const cached = cache.get(relative);
    if (cached !== undefined) return cached;
    const file = path.resolve(root, `.${relative}`);
    let entry: Entry | null = null;
    // Resolved path must stay inside the web root.
    if (file === root || file.startsWith(root + path.sep)) {
      try {
        if (statSync(file).isFile()) {
          const extension = path.extname(file).toLowerCase();
          const raw = readFileSync(file);
          entry = { type: TYPES[extension] ?? 'application/octet-stream', raw };
          if (COMPRESSIBLE.has(extension) && raw.length > 1024) {
            entry.br = brotliCompressSync(raw);
            entry.gzip = gzipSync(raw);
          }
        }
      } catch {
        entry = null;
      }
    }
    cache.set(relative, entry);
    return entry;
  }

  return (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return null;
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return null;
    }
    if (pathname.includes('\0')) return null;

    let entry = pathname === '/' ? null : load(pathname);
    let cacheControl: string;
    if (entry) {
      // Vite fingerprints everything under /assets, so those never change.
      cacheControl = pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
    } else {
      // A missing asset must be a 404, not the app shell.
      if (pathname.startsWith('/assets/') || path.extname(pathname)) return null;
      entry = load('/index.html');
      if (!entry) return null;
      cacheControl = 'no-cache';
    }

    const accepts = request.headers.get('accept-encoding') ?? '';
    const headers = new Headers({ 'Content-Type': entry.type, 'Cache-Control': cacheControl });
    let body: Buffer = entry.raw;
    if (entry.br && /\bbr\b/.test(accepts)) {
      body = entry.br;
      headers.set('Content-Encoding', 'br');
    } else if (entry.gzip && /\bgzip\b/.test(accepts)) {
      body = entry.gzip;
      headers.set('Content-Encoding', 'gzip');
    }
    if (entry.br || entry.gzip) headers.set('Vary', 'Accept-Encoding');
    headers.set('Content-Length', String(body.length));
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers });
  };
}
