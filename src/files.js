// Talks to the Plainform file server (see server/server.js). When the page is opened
// as a plain file, or from a server without this API, probe() returns null and the
// page works in standalone mode.

async function request(url, options) {
  let res;
  try {
    res = await fetch(url, { cache: 'no-store', ...options });
  } catch (e) {
    throw Object.assign(new Error('The server could not be reached'), { status: 0 });
  }
  let data = null;
  try { data = await res.json(); } catch (e) { /* no body */ }
  if (!res.ok) {
    throw Object.assign(new Error((data && data.error) || `The server answered ${res.status}`), { status: res.status });
  }
  return data;
}

export async function probe() {
  if (typeof location !== 'undefined' && location.protocol === 'file:') return null; // opened as a plain file
  try {
    const info = await request('api/info');
    return info && info.app === 'plainform' ? info : null;
  } catch (e) {
    return null;
  }
}

const q = (path) => encodeURIComponent(path);

export const listDir = (path) => request(`api/tree?path=${q(path)}`);
export const readFile = (path) => request(`api/file?path=${q(path)}`);

// version: the version returned when the file was opened (or last saved); null forces the save.
export const writeFile = (path, text, version) =>
  request(`api/file?path=${q(path)}${version === null ? '&force=1' : ''}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...(version === null ? {} : { 'If-Match': `"${version}"` }) },
    body: text,
  });
