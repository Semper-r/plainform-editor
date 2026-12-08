// Plainform file server.
//
// Serves the editor page and a tiny API that does three things only:
//   list the folders and .plainform.yaml files under one root folder,
//   read one such file, and save changes to one that already exists.
// It cannot create, rename, move or delete anything, and it never leaves the root folder.
// There is no login: it is meant to sit behind a private network such as a tailnet.
//
// Settings (environment variables):
//   PLAINFORM_ROOT      folder to browse           (default /data)
//   PLAINFORM_READONLY  1 or true: refuse all saves
//   PORT                                           (default 8080)
//   HOST                                           (default 0.0.0.0)
//   PLAINFORM_HTML      path of the editor page    (default ../dist/plainform-editor.html)

import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EXTENSION = '.plainform.yaml';
export const MAX_BYTES = 1_000_000;
const MAX_ENTRIES = 5000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const sha256 = (s) => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;

// The page is one file with one inline <style> and one inline <script>. Instead of allowing
// all inline code, the Content-Security-Policy allows exactly these two blocks, by hash.
function contentSecurityPolicy(html) {
  const style = html.match(/<style>([\s\S]*?)<\/style>/);
  const script = html.match(/<script>([\s\S]*)<\/script>\s*<\/body>/);
  if (!style || !script) throw new Error('The editor page does not have the expected <style> and <script> blocks');
  return [
    "default-src 'none'",
    `script-src ${sha256(script[1])}`,
    `style-src ${sha256(style[1])}`,
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

// Turns the `path` the browser sends ("forms/a.plainform.yaml", or "" for the root)
// into a list of safe name segments, or throws.
function segmentsOf(rel) {
  if (rel === '' || rel === undefined || rel === null) return [];
  if (typeof rel !== 'string' || rel.length > 1024 || rel.includes('\0') || rel.includes('\\') || rel.startsWith('/')) {
    throw new HttpError(400, 'Invalid path');
  }
  const parts = rel.split('/');
  for (const p of parts) {
    if (p === '' || p === '.' || p === '..' || p.startsWith('.')) throw new HttpError(400, 'Invalid path');
  }
  return parts;
}

export function createApp({ root, readonly = false, html }) {
  const csp = contentSecurityPolicy(html);
  const realRootPromise = fs.realpath(root);

  async function resolveInside(parts) {
    const realRoot = await realRootPromise;
    const target = path.join(realRoot, ...parts);
    let real;
    try { real = await fs.realpath(target); } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new HttpError(404, 'Not found');
      throw e;
    }
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new HttpError(404, 'Not found');
    return { real, realRoot };
  }

  const versionOf = (st) => `${Math.trunc(st.mtimeMs)}-${st.size}`;

  async function listDir(rel) {
    const parts = segmentsOf(rel);
    const { real, realRoot } = await resolveInside(parts);
    const st = await fs.stat(real);
    if (!st.isDirectory()) throw new HttpError(400, 'Not a folder');
    const dirents = await fs.readdir(real, { withFileTypes: true });
    const entries = [];
    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (entries.length >= MAX_ENTRIES) break;
      let kind = d.isDirectory() ? 'dir' : d.isFile() ? 'file' : null;
      if (d.isSymbolicLink()) {
        try {
          const r = await fs.realpath(path.join(real, d.name));
          if (r !== realRoot && !r.startsWith(realRoot + path.sep)) continue; // points outside the root
          const s = await fs.stat(r);
          kind = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null;
        } catch (e) { continue; }
      }
      if (kind === 'file' && !d.name.toLowerCase().endsWith(EXTENSION)) continue;
      if (kind) entries.push({ name: d.name, type: kind });
    }
    entries.sort((a, b) =>
      (a.type === b.type ? 0 : a.type === 'dir' ? -1 : 1) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    return { path: parts.join('/'), entries };
  }

  async function fileTarget(rel) {
    const parts = segmentsOf(rel);
    if (!parts.length || !parts[parts.length - 1].toLowerCase().endsWith(EXTENSION)) {
      throw new HttpError(400, `Only ${EXTENSION} files can be opened`);
    }
    const { real } = await resolveInside(parts);
    const st = await fs.stat(real);
    if (!st.isFile()) throw new HttpError(404, 'Not found');
    return { parts, real, st };
  }

  async function readFile(rel) {
    const { parts, real, st } = await fileTarget(rel);
    if (st.size > MAX_BYTES) throw new HttpError(413, 'The file is too large');
    const buf = await fs.readFile(real);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) {
      throw new HttpError(415, 'The file is not valid UTF-8 text');
    }
    return { path: parts.join('/'), text, version: versionOf(st), readonly };
  }

  async function writeFile(rel, body, { ifMatch, force }) {
    if (readonly) throw new HttpError(403, 'This server is read-only');
    const { parts, real, st } = await fileTarget(rel); // the file must already exist
    if (!force) {
      if (!ifMatch) throw new HttpError(428, 'A version is required to save');
      if (ifMatch !== versionOf(st)) throw new HttpError(409, 'The file changed on the server after it was opened');
    }
    // Written in place, so the file keeps its owner and permissions.
    await fs.writeFile(real, body);
    const after = await fs.stat(real);
    return { path: parts.join('/'), version: versionOf(after) };
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) { reject(new HttpError(413, 'The file is too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  const baseHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  };
  const sendJson = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const method = req.method;

    if (url.pathname === '/' || url.pathname === '/index.html') {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      res.writeHead(200, { ...baseHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'Cache-Control': 'no-cache' });
      res.end(method === 'HEAD' ? undefined : html);
      return;
    }
    if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }
    if (!url.pathname.startsWith('/api/')) throw new HttpError(404, 'Not found');

    if (url.pathname === '/api/info' && method === 'GET') {
      sendJson(res, 200, { app: 'plainform', readonly, root: path.basename(await realRootPromise) || '/' });
      return;
    }
    if (url.pathname === '/api/tree' && method === 'GET') {
      sendJson(res, 200, await listDir(url.searchParams.get('path') ?? ''));
      return;
    }
    if (url.pathname === '/api/file' && method === 'GET') {
      sendJson(res, 200, await readFile(url.searchParams.get('path')));
      return;
    }
    if (url.pathname === '/api/file' && method === 'PUT') {
      // A web page on another site must not be able to save into your files.
      const origin = req.headers.origin;
      if (origin) {
        let ok = false;
        try { ok = new URL(origin).host === req.headers.host; } catch (e) { /* not a URL */ }
        if (!ok) throw new HttpError(403, 'Cross-site request refused');
      }
      const body = await readBody(req);
      try { new TextDecoder('utf-8', { fatal: true }).decode(body); } catch (e) { throw new HttpError(400, 'The text is not valid UTF-8'); }
      const result = await writeFile(url.searchParams.get('path'), body, {
        ifMatch: req.headers['if-match'] ? String(req.headers['if-match']).replace(/^"|"$/g, '') : null,
        force: url.searchParams.get('force') === '1',
      });
      sendJson(res, 200, result);
      return;
    }
    throw new HttpError(url.pathname === '/api/file' || url.pathname === '/api/tree' ? 405 : 404, 'Not found');
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) { res.destroy(); return; }
      if (err instanceof HttpError) sendJson(res, err.status, { error: err.message });
      else { console.error(err); sendJson(res, 500, { error: 'Something went wrong on the server' }); }
    });
  });
}

// ---------------------------------------------------------------------------
// Run as a program

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = process.env.PLAINFORM_ROOT || '/data';
  const readonly = /^(1|true|yes)$/i.test(process.env.PLAINFORM_READONLY || '');
  const htmlPath = process.env.PLAINFORM_HTML || path.join(here, '../dist/plainform-editor.html');
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';
  if (!fsSync.existsSync(root) || !fsSync.statSync(root).isDirectory()) {
    console.error(`PLAINFORM_ROOT "${root}" is not a folder`);
    process.exit(1);
  }
  const html = fsSync.readFileSync(htmlPath, 'utf8');
  createApp({ root, readonly, html }).listen(port, host, () => {
    console.log(`Plainform editor on http://${host}:${port}  (folder: ${root}${readonly ? ', read-only' : ''})`);
    console.log('Note: there is no login. Keep this on a private network (for example a tailnet) and never expose it to the internet.');
  });
}
