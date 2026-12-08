// The editor page. It runs in two ways:
//
//   standalone  opened as a file, no server: examples, Open file..., Download.
//   served      opened from the Plainform file server: a file tree on the left; files open
//               read-only, an Edit switch unlocks them, Save writes the file back on the server.
//
// Either way: Plainform text on one side, the working form on the other, and, instead of
// sending the form, a panel with the values that would be recorded.

import { checkFile } from './core/validate.js';
import { Session } from './core/session.js';
import { mountForm } from './render.js';
import { probe, listDir, readFile, writeFile } from './files.js';
import { createTree } from './tree.js';
import customerSurvey from '../examples/customer-survey.plainform.yaml';
import eventSignup from '../examples/event-signup.plainform.yaml';

const EXAMPLES = [
  { name: 'Customer survey (short)', text: customerSurvey },
  { name: 'Event sign-up (every control)', text: eventSignup },
];
const STORE_KEY = 'plainform-editor:text';

const $ = (id) => document.getElementById(id);
const editor = $('editor');
const gutter = $('gutter');
const issuesEl = $('issues');
const formEl = $('form');
const resultsEl = $('results');
const statusEl = $('status');
const titleEl = $('preview-title');
const noteEl = $('preview-note');
const previewPane = document.querySelector('.pane.preview');
const scrollToTop = () => previewPane.scrollTo({ top: 0 });

const state = {
  mode: 'standalone',
  info: null,
  file: null, // served mode: { path, version, baseline }
  editing: false,
};
let lastGood = null; // { model, text }
let timer = null;
let tree = null;

function store(text) { try { localStorage.setItem(STORE_KEY, text); } catch (e) { /* storage may be unavailable */ } }
function loadStored() { try { return localStorage.getItem(STORE_KEY); } catch (e) { return null; } }

const served = () => state.mode === 'served';
const dirty = () => served() && state.file !== null && editor.value !== state.file.baseline;

// -- Editor -----------------------------------------------------------------

function updateGutter(errorLines = new Set(), warnLines = new Set()) {
  const count = editor.value.split('\n').length;
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= count; i++) {
    const d = document.createElement('div');
    d.textContent = String(i);
    if (errorLines.has(i)) d.className = 'has-error';
    else if (warnLines.has(i)) d.className = 'has-warning';
    frag.append(d);
  }
  gutter.replaceChildren(frag);
  gutter.scrollTop = editor.scrollTop;
}

editor.addEventListener('scroll', () => { gutter.scrollTop = editor.scrollTop; });

let escapePressed = false;
editor.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && served()) {
    e.preventDefault();
    if (state.editing) save();
    return;
  }
  if (editor.readOnly) return;
  if (e.key === 'Escape') { escapePressed = true; return; }
  if (e.key === 'Tab' && !e.shiftKey && !escapePressed) {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: en } = editor;
    editor.setRangeText('  ', s, en, 'end');
    editor.dispatchEvent(new Event('input'));
  }
  escapePressed = false;
});

editor.addEventListener('input', () => {
  if (!served()) store(editor.value);
  clearTimeout(timer);
  timer = setTimeout(refresh, 200);
  updateGutter();
  updateFileUi();
});

function jumpToLine(line) {
  const lines = editor.value.split('\n');
  let pos = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
  editor.focus();
  editor.setSelectionRange(pos, pos + (lines[line - 1] || '').length);
  const lh = parseFloat(getComputedStyle(editor).lineHeight) || 20;
  editor.scrollTop = Math.max(0, (line - 4) * lh);
}

// -- Checking and previewing ---------------------------------------------------

function showIssues(issues) {
  issuesEl.replaceChildren();
  if (!issues.length) {
    const ok = document.createElement('p');
    ok.className = 'issues-ok';
    ok.textContent = 'No problems found.';
    issuesEl.append(ok);
    return;
  }
  const list = document.createElement('ul');
  for (const i of issues) {
    const li = document.createElement('li');
    li.className = i.level;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.addEventListener('click', () => jumpToLine(i.line));
    const where = document.createElement('span');
    where.className = 'where';
    where.textContent = `Line ${i.line}`;
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = i.level === 'error' ? 'Error' : 'Warning';
    btn.append(kind, where, document.createTextNode(i.message));
    li.append(btn);
    list.append(li);
  }
  issuesEl.append(list);
}

function refresh() {
  const text = editor.value;
  const result = checkFile(text);
  showIssues(result.issues);
  const errorLines = new Set(result.issues.filter((i) => i.level === 'error').map((i) => i.line));
  const warnLines = new Set(result.issues.filter((i) => i.level === 'warning').map((i) => i.line));
  updateGutter(errorLines, warnLines);

  const errors = result.issues.filter((i) => i.level === 'error').length;
  const warnings = result.issues.length - errors;
  statusEl.className = errors ? 'status bad' : 'status good';
  statusEl.textContent = errors
    ? `${errors} error${errors === 1 ? '' : 's'}${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}`
    : warnings ? `Valid, ${warnings} warning${warnings === 1 ? '' : 's'}` : 'Valid';

  if (result.ok) {
    lastGood = { model: result.model, text };
    startPreview(result.model);
    noteEl.hidden = true;
  } else if (lastGood) {
    noteEl.hidden = false;
    noteEl.textContent = 'There are errors, so this is the last valid version of the form.';
    formEl.classList.add('stale');
  } else {
    formEl.replaceChildren();
    resultsEl.replaceChildren();
    titleEl.textContent = 'No form yet';
    noteEl.hidden = false;
    noteEl.textContent = 'Fix the errors on the left to see the form.';
  }
}

function startPreview(model) {
  formEl.classList.remove('stale');
  resultsEl.hidden = true;
  formEl.hidden = false;
  titleEl.textContent = `${model.form.title}`;
  const session = new Session(model);
  mountForm(formEl, session, {
    onSubmit: (s) => showResults(s, model),
    onNavigate: scrollToTop,
  });
}

// -- Recorded values -------------------------------------------------------------

function button(label, cls, onclick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  b.addEventListener('click', onclick);
  return b;
}

function showResults(session, model) {
  formEl.hidden = true;
  resultsEl.hidden = false;
  resultsEl.replaceChildren();

  const row = session.row();
  const h = document.createElement('h2');
  h.textContent = 'Recorded values';
  const p = document.createElement('p');
  p.className = 'muted';
  p.textContent = 'This is the row a server would store for this submission. Nothing was sent anywhere.';

  const table = document.createElement('table');
  table.className = 'results-table';
  const head = document.createElement('tr');
  for (const label of ['Column', 'Recorded']) {
    const th = document.createElement('th');
    th.textContent = label;
    head.append(th);
  }
  const thead = document.createElement('thead');
  thead.append(head);
  const tbody = document.createElement('tbody');
  for (const [key, value] of row) {
    const tr = document.createElement('tr');
    const k = document.createElement('td');
    k.className = 'key';
    k.textContent = key;
    const v = document.createElement('td');
    if (value === '') { v.className = 'empty'; v.textContent = '(empty)'; } else v.textContent = String(value);
    tr.append(k, v);
    tbody.append(tr);
  }
  table.append(thead, tbody);

  const csv = session.csv();
  const pre = document.createElement('pre');
  pre.className = 'csv';
  pre.textContent = csv;

  const actions = document.createElement('div');
  actions.className = 'pf-actions';
  const copy = button('Copy as CSV', 'pf-btn pf-secondary', async () => {
    try { await navigator.clipboard.writeText(csv); copy.textContent = 'Copied'; } catch (e) { copy.textContent = 'Copy failed'; }
    setTimeout(() => { copy.textContent = 'Copy as CSV'; }, 1500);
  });
  const backBtn = button('Back to the form', 'pf-btn pf-secondary', () => {
    resultsEl.hidden = true;
    formEl.hidden = false;
  });
  const restart = button('Start over', 'pf-btn pf-primary', () => startPreview(model));
  actions.append(backBtn, copy, restart);

  const csvHeading = document.createElement('h3');
  csvHeading.textContent = 'The same row as CSV';
  resultsEl.append(h, p, table, csvHeading, pre, actions);
  scrollToTop();
}

// -- Served mode: files ----------------------------------------------------------------

const fileStateEl = $('filestate');
const editBtn = $('edit');
const saveBtn = $('save');
const conflictEl = $('conflict');

function setFileState(text, kind = '') {
  fileStateEl.textContent = text;
  fileStateEl.className = `filestate server-only ${kind}`.trim();
}

function updateFileUi() {
  if (!served()) return;
  const f = state.file;
  const pathEl = $('filepath');
  pathEl.textContent = f ? f.path : '';
  pathEl.title = f ? f.path : '';
  const readonly = !!state.info.readonly;
  editBtn.disabled = !f || readonly;
  editBtn.title = readonly ? 'This server is read-only, so files cannot be edited here' : '';
  editBtn.setAttribute('aria-pressed', String(state.editing));
  editBtn.textContent = state.editing ? 'Editing' : 'Edit';
  saveBtn.disabled = !f || !state.editing || !dirty();
  if (!f) { setFileState(''); return; }
  if (dirty()) setFileState('Unsaved changes', 'unsaved');
  else if (fileStateEl.className.includes('saved') || fileStateEl.className.includes('problem')) { /* keep the last message */ }
  else setFileState(readonly ? 'Read-only server' : state.editing ? '' : 'Read-only: press Edit to change it');
}

function setEditing(on) {
  state.editing = on;
  editor.readOnly = !on;
  if (!on && state.file && !fileStateEl.className.includes('problem')) setFileState('Read-only: press Edit to change it');
  if (on && !dirty()) setFileState('');
  updateFileUi();
  if (on) editor.focus();
}

function hideConflict() { conflictEl.hidden = true; }

function showNoFile() {
  state.file = null;
  editor.value = '';
  editor.readOnly = true;
  state.editing = false;
  lastGood = null;
  updateGutter();
  showIssues([]);
  issuesEl.replaceChildren();
  formEl.replaceChildren();
  resultsEl.hidden = true;
  titleEl.textContent = 'No file open';
  statusEl.className = 'status';
  statusEl.textContent = '';
  noteEl.hidden = false;
  noteEl.textContent = 'Choose a form from the list of files on the left.';
  hideConflict();
  updateFileUi();
}

function hashFor(path) { return `#${path.split('/').map(encodeURIComponent).join('/')}`; }
function pathFromHash() {
  const h = location.hash.slice(1);
  if (!h) return null;
  try { return h.split('/').map(decodeURIComponent).join('/'); } catch (e) { return null; }
}

async function openFile(path, { discard = false } = {}) {
  if (!discard && dirty() && !window.confirm('You have unsaved changes in this file. Discard them and open another file?')) {
    return false;
  }
  let file;
  try {
    file = await readFile(path);
  } catch (e) {
    setFileState(`Could not open the file: ${e.message}`, 'problem');
    issuesEl.replaceChildren();
    const p = document.createElement('p');
    p.className = 'issues-ok problem';
    p.textContent = `Could not open ${path}: ${e.message}`;
    issuesEl.append(p);
    return false;
  }
  state.file = { path: file.path, version: file.version, baseline: file.text };
  state.info.readonly = state.info.readonly || file.readonly;
  editor.value = file.text;
  lastGood = null;
  hideConflict();
  setFileState('');
  setEditing(false);
  refresh();
  if (tree) { tree.select(file.path); tree.reveal(file.path).then(() => tree.select(file.path)); }
  const wanted = hashFor(file.path);
  if (location.hash !== wanted) history.pushState(null, '', wanted);
  if (window.matchMedia('(max-width: 1100px)').matches) setSidebar(false);
  updateFileUi();
  return true;
}

async function save({ force = false } = {}) {
  if (!state.file || !state.editing) return;
  const text = editor.value;
  saveBtn.disabled = true;
  try {
    const r = await writeFile(state.file.path, text, force ? null : state.file.version);
    state.file.version = r.version;
    state.file.baseline = text;
    hideConflict();
    setFileState(`Saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, 'saved');
  } catch (e) {
    if (e.status === 409) {
      conflictEl.hidden = false;
      setFileState('Not saved: the file changed on the server', 'problem');
    } else {
      setFileState(`Not saved: ${e.message}`, 'problem');
    }
  }
  updateFileUi();
}

editBtn.addEventListener('click', () => {
  if (!state.editing) { setEditing(true); return; }
  if (dirty()) {
    if (!window.confirm('Stop editing and discard your unsaved changes?')) return;
    editor.value = state.file.baseline;
    hideConflict();
    refresh();
  }
  setEditing(false);
});
saveBtn.addEventListener('click', () => save());
$('conflict-reload').addEventListener('click', () => openFile(state.file.path, { discard: true }));
$('conflict-overwrite').addEventListener('click', () => save({ force: true }));
$('conflict-dismiss').addEventListener('click', hideConflict);

window.addEventListener('beforeunload', (e) => {
  if (dirty()) { e.preventDefault(); e.returnValue = ''; }
});

window.addEventListener('hashchange', () => {
  if (!served()) return;
  const path = pathFromHash();
  if (path && (!state.file || state.file.path !== path)) openFile(path);
  else if (!path && state.file && !dirty()) showNoFile();
});

function setSidebar(open) {
  document.body.classList.toggle('sidebar-closed', !open);
  $('files-toggle').setAttribute('aria-expanded', String(open));
}
$('files-toggle').addEventListener('click', () => setSidebar(document.body.classList.contains('sidebar-closed')));
$('tree-refresh').addEventListener('click', () => tree && tree.reload());

// -- Toolbar (both modes) -------------------------------------------------------------

$('download').addEventListener('click', () => {
  let name;
  if (served() && state.file) name = state.file.path.split('/').pop();
  else {
    const result = checkFile(editor.value);
    const id = result.data && result.data.form && typeof result.data.form.id === 'string' ? result.data.form.id : 'form';
    name = `${id}.plainform.yaml`;
  }
  const blob = new Blob([editor.value], { type: 'text/yaml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('restart').addEventListener('click', () => { if (lastGood) startPreview(lastGood.model); });

// -- Standalone only -------------------------------------------------------------------

const exampleSelect = $('examples');
EXAMPLES.forEach((ex, i) => {
  const o = document.createElement('option');
  o.value = String(i);
  o.textContent = ex.name;
  exampleSelect.append(o);
});
exampleSelect.addEventListener('change', () => {
  if (exampleSelect.value === '') return;
  const ex = EXAMPLES[Number(exampleSelect.value)];
  editor.value = ex.text;
  store(ex.text);
  exampleSelect.value = '';
  lastGood = null;
  refresh();
});

$('open').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  editor.value = await file.text();
  store(editor.value);
  lastGood = null;
  refresh();
  e.target.value = '';
});

// -- Start ---------------------------------------------------------------------------------

async function start() {
  const info = await probe();
  if (info) {
    state.mode = 'served';
    state.info = info;
    document.body.className = 'server';
    $('root-name').textContent = info.root;
    tree = createTree({
      container: $('tree'),
      load: listDir,
      onOpen: (path) => openFile(path),
      onError: (e) => setFileState(`Could not read a folder: ${e.message}`, 'problem'),
    });
    await tree.reload();
    if (window.matchMedia('(max-width: 1100px)').matches) setSidebar(false);
    const path = pathFromHash();
    if (path) await openFile(path);
    else { showNoFile(); setSidebar(true); }
  } else {
    document.body.className = 'standalone';
    editor.value = loadStored() || EXAMPLES[1].text;
    refresh();
  }
}

start();
