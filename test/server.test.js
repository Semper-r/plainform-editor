import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/server.js';

const HTML = '<!doctype html><html><head><style>a{}</style></head><body><script>1</script></body></html>';

function setup({ readonly = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-'));
  const root = path.join(base, 'root');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(root, 'forms/nested'), { recursive: true });
  fs.mkdirSync(path.join(root, '.hidden'));
  fs.mkdirSync(path.join(root, 'empty'));
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(root, 'forms/survey.plainform.yaml'), 'plainform: 1.0\n');
  fs.writeFileSync(path.join(root, 'forms/Äpfel.plainform.yaml'), 'x\n');
  fs.writeFileSync(path.join(root, 'forms/nested/deep.plainform.yaml'), 'deep\n');
  fs.writeFileSync(path.join(root, 'forms/notes.txt'), 'not a form');
  fs.writeFileSync(path.join(root, 'forms/other.yaml'), 'not a form');
  fs.writeFileSync(path.join(root, '.secret.plainform.yaml'), 'hidden');
  fs.writeFileSync(path.join(root, '.hidden/a.plainform.yaml'), 'hidden');
  fs.writeFileSync(path.join(outside, 'leak.plainform.yaml'), 'LEAK');
  fs.symlinkSync(outside, path.join(root, 'link-out'));
  fs.symlinkSync(path.join(outside, 'leak.plainform.yaml'), path.join(root, 'leak.plainform.yaml'));
  fs.symlinkSync(path.join(root, 'forms'), path.join(root, 'link-in'));
  const server = createApp({ root, readonly, html: HTML });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    const origin = `http://127.0.0.1:${port}`;
    const call = async (method, p, { body, headers } = {}) => {
      const r = await fetch(origin + p, { method, body, headers });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: r.status, json, text, headers: r.headers };
    };
    resolve({
      root, outside, call, origin,
      close: () => new Promise((r) => server.close(r)),
    });
  }));
}

const enc = encodeURIComponent;

test('serves the page with a policy that allows only its own inline code', async () => {
  const s = await setup();
  const r = await s.call('GET', '/');
  assert.equal(r.status, 200);
  assert.equal(r.text, HTML);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /style-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal((await s.call('GET', '/healthz')).text, 'ok');
  assert.equal((await s.call('GET', '/nothing')).status, 404);
  await s.close();
});

test('the real built page is accepted (it has the one style and one script block)', async () => {
  const dist = new URL('../dist/plainform-editor.html', import.meta.url);
  const html = fs.readFileSync(dist, 'utf8');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-'));
  const server = createApp({ root: base, html });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(r.status, 200);
  await new Promise((r2) => server.close(r2));
});

test('info reports the read-only setting', async () => {
  const a = await setup();
  assert.deepEqual((await a.call('GET', '/api/info')).json, { app: 'plainform', readonly: false, root: 'root' });
  await a.close();
  const b = await setup({ readonly: true });
  assert.equal((await b.call('GET', '/api/info')).json.readonly, true);
  await b.close();
});

test('the tree shows folders first, then only .plainform.yaml files, and hides dotfiles', async () => {
  const s = await setup();
  const root = (await s.call('GET', '/api/tree')).json;
  assert.deepEqual(root.entries.map((e) => `${e.type}:${e.name}`), ['dir:empty', 'dir:forms', 'dir:link-in']);
  const forms = (await s.call('GET', '/api/tree?path=forms')).json;
  assert.deepEqual(forms.entries.map((e) => `${e.type}:${e.name}`), ['dir:nested', 'file:Äpfel.plainform.yaml', 'file:survey.plainform.yaml']);
  assert.equal((await s.call('GET', '/api/tree?path=forms/nested')).json.entries.length, 1);
  assert.deepEqual((await s.call('GET', '/api/tree?path=empty')).json.entries, []);
  await s.close();
});

test('symlinks that stay inside the root work, symlinks that leave it are invisible', async () => {
  const s = await setup();
  const names = (await s.call('GET', '/api/tree')).json.entries.map((e) => e.name);
  assert.ok(names.includes('link-in'));
  assert.ok(!names.includes('link-out'));
  assert.ok(!names.includes('leak.plainform.yaml'));
  assert.equal((await s.call('GET', '/api/tree?path=link-out')).status, 404);
  assert.equal((await s.call('GET', '/api/file?path=leak.plainform.yaml')).status, 404);
  assert.equal((await s.call('GET', '/api/file?path=link-out/leak.plainform.yaml')).status, 404);
  assert.equal((await s.call('GET', `/api/file?path=${enc('link-in/survey.plainform.yaml')}`)).status, 200);
  await s.close();
});

test('paths cannot climb out of the root', async () => {
  const s = await setup();
  const bad = ['../outside/leak.plainform.yaml', '..', 'forms/../../outside/leak.plainform.yaml', '/etc/passwd',
    'forms/./survey.plainform.yaml', 'forms//survey.plainform.yaml', 'forms\\survey.plainform.yaml',
    '.hidden/a.plainform.yaml', '.secret.plainform.yaml', 'forms/survey.plainform.yaml\0', '%2e%2e/outside'];
  for (const p of bad) {
    for (const route of ['/api/file', '/api/tree']) {
      const r = await s.call('GET', `${route}?path=${enc(p)}`);
      assert.ok(r.status === 400 || r.status === 404, `${route} ${JSON.stringify(p)} gave ${r.status}`);
      assert.ok(!r.text.includes('LEAK'));
    }
  }
  // raw (unencoded) traversal in the URL is normalised away by the URL parser, and still stays inside
  const raw = await s.call('GET', '/api/file?path=../outside/leak.plainform.yaml');
  assert.ok(raw.status >= 400);
  await s.close();
});

test('only .plainform.yaml files can be opened', async () => {
  const s = await setup();
  assert.equal((await s.call('GET', '/api/file?path=forms/notes.txt')).status, 400);
  assert.equal((await s.call('GET', '/api/file?path=forms/other.yaml')).status, 400);
  assert.equal((await s.call('GET', '/api/file?path=forms')).status, 400);
  assert.equal((await s.call('GET', '/api/file?path=forms/missing.plainform.yaml')).status, 404);
  await s.close();
});

test('reading a file returns its text and a version', async () => {
  const s = await setup();
  const r = (await s.call('GET', `/api/file?path=${enc('forms/Äpfel.plainform.yaml')}`)).json;
  assert.equal(r.text, 'x\n');
  assert.match(r.version, /^\d+-\d+$/);
  assert.equal(r.readonly, false);
  await s.close();
});

test('saving: needs the right version, detects changes made elsewhere, can be forced', async () => {
  const s = await setup();
  const p = 'forms/survey.plainform.yaml';
  const url = `/api/file?path=${enc(p)}`;
  const opened = (await s.call('GET', url)).json;

  assert.equal((await s.call('PUT', url, { body: 'new' })).status, 428, 'no version given');

  const ok = await s.call('PUT', url, { body: 'plainform: 1.0\n# edited\n', headers: { 'If-Match': `"${opened.version}"` } });
  assert.equal(ok.status, 200);
  assert.equal(fs.readFileSync(path.join(s.root, p), 'utf8'), 'plainform: 1.0\n# edited\n');
  assert.notEqual(ok.json.version, opened.version);

  // someone (for example NextExplorer) changes the file on disk
  fs.writeFileSync(path.join(s.root, p), 'changed elsewhere, with a different length');
  const stale = await s.call('PUT', url, { body: 'mine', headers: { 'If-Match': ok.json.version } });
  assert.equal(stale.status, 409);
  assert.equal(fs.readFileSync(path.join(s.root, p), 'utf8'), 'changed elsewhere, with a different length', 'nothing was overwritten');

  const forced = await s.call('PUT', `${url}&force=1`, { body: 'mine' });
  assert.equal(forced.status, 200);
  assert.equal(fs.readFileSync(path.join(s.root, p), 'utf8'), 'mine');
  await s.close();
});

test('saving cannot create files, change other kinds of files, or leave the root', async () => {
  const s = await setup();
  const put = (p, extra = '') => s.call('PUT', `/api/file?path=${enc(p)}&force=1${extra}`, { body: 'X' });
  assert.equal((await put('forms/new.plainform.yaml')).status, 404);
  assert.equal(fs.existsSync(path.join(s.root, 'forms/new.plainform.yaml')), false);
  assert.equal((await put('forms/notes.txt')).status, 400);
  assert.equal((await put('forms/other.yaml')).status, 400);
  assert.equal((await put('../outside/leak.plainform.yaml')).status, 400);
  assert.equal((await put('leak.plainform.yaml')).status, 404);
  assert.equal((await put('link-out/leak.plainform.yaml')).status, 404);
  assert.equal(fs.readFileSync(path.join(s.outside, 'leak.plainform.yaml'), 'utf8'), 'LEAK');
  assert.equal(fs.readFileSync(path.join(s.root, 'forms/notes.txt'), 'utf8'), 'not a form');
  await s.close();
});

test('read-only mode refuses every save', async () => {
  const s = await setup({ readonly: true });
  const r = await s.call('PUT', `/api/file?path=${enc('forms/survey.plainform.yaml')}&force=1`, { body: 'X' });
  assert.equal(r.status, 403);
  assert.equal(fs.readFileSync(path.join(s.root, 'forms/survey.plainform.yaml'), 'utf8'), 'plainform: 1.0\n');
  assert.equal((await s.call('GET', `/api/file?path=${enc('forms/survey.plainform.yaml')}`)).status, 200);
  await s.close();
});

test('a save sent from another website is refused', async () => {
  const s = await setup();
  const url = `/api/file?path=${enc('forms/survey.plainform.yaml')}&force=1`;
  const evil = await s.call('PUT', url, { body: 'X', headers: { Origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  const same = await s.call('PUT', url, { body: 'Y', headers: { Origin: s.origin } });
  assert.equal(same.status, 200);
  await s.close();
});

test('large and non-text bodies are refused', async () => {
  const s = await setup();
  const url = `/api/file?path=${enc('forms/survey.plainform.yaml')}&force=1`;
  const big = await s.call('PUT', url, { body: 'x'.repeat(1_000_001) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  const bin = await s.call('PUT', url, { body: new Uint8Array([0xff, 0xfe, 0xfd]) });
  assert.equal(bin.status, 400);
  assert.equal(fs.readFileSync(path.join(s.root, 'forms/survey.plainform.yaml'), 'utf8'), 'plainform: 1.0\n');
  fs.writeFileSync(path.join(s.root, 'forms/bad.plainform.yaml'), Buffer.from([0xff, 0xfe]));
  assert.equal((await s.call('GET', '/api/file?path=forms/bad.plainform.yaml')).status, 415);
  await s.close();
});

test('other methods are refused; nothing can be deleted or created through the API', async () => {
  const s = await setup();
  const url = `/api/file?path=${enc('forms/survey.plainform.yaml')}`;
  for (const m of ['DELETE', 'POST', 'PATCH']) {
    const r = await s.call(m, url);
    assert.ok(r.status === 405 || r.status === 404, `${m} gave ${r.status}`);
  }
  assert.ok(fs.existsSync(path.join(s.root, 'forms/survey.plainform.yaml')));
  assert.equal((await s.call('POST', '/')).status, 405);
  await s.close();
});
