// A small folder tree: folders open and close, files open the editor. Nothing else.
// Folder contents are loaded when a folder is opened for the first time.

export function createTree({ container, load, onOpen, onError }) {
  const doc = container.ownerDocument;
  const expanded = new Set(); // folder paths that are open
  const fileButtons = new Map(); // file path -> button
  let selected = null;

  const join = (dir, name) => (dir ? `${dir}/${name}` : name);

  const mk = (tag, cls, text) => {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  async function fill(ul, dir) {
    let result;
    try {
      result = await load(dir);
    } catch (e) {
      ul.replaceChildren(mk('li', 'tree-note error', `Could not read this folder: ${e.message}`));
      if (onError) onError(e);
      return;
    }
    ul.replaceChildren();
    if (!result.entries.length) {
      ul.append(mk('li', 'tree-note', dir ? 'No forms or folders here' : 'No forms or folders found'));
      return;
    }
    for (const entry of result.entries) {
      const path = join(dir, entry.name);
      const li = mk('li');
      if (entry.type === 'dir') {
        const btn = mk('button', 'tree-dir');
        btn.type = 'button';
        btn.append(mk('span', 'twisty', '▸'), mk('span', 'name', entry.name));
        const child = mk('ul', 'tree-children');
        child.hidden = true;
        const setOpen = async (open) => {
          btn.setAttribute('aria-expanded', String(open));
          btn.firstChild.textContent = open ? '▾' : '▸';
          child.hidden = !open;
          if (open) {
            expanded.add(path);
            if (!child.dataset.loaded) { child.dataset.loaded = '1'; await fill(child, path); }
          } else {
            expanded.delete(path);
          }
        };
        btn.addEventListener('click', () => setOpen(child.hidden));
        btn.setAttribute('aria-expanded', 'false');
        btn.dataset.path = path;
        li._open = setOpen;
        li.append(btn, child);
      } else {
        const btn = mk('button', 'tree-file');
        btn.type = 'button';
        btn.title = path;
        btn.append(mk('span', 'name', entry.name.replace(/\.plainform\.yaml$/i, '')), mk('span', 'ext', '.plainform.yaml'));
        btn.addEventListener('click', () => onOpen(path));
        fileButtons.set(path, btn);
        if (path === selected) { btn.classList.add('selected'); btn.setAttribute('aria-current', 'true'); }
        li.append(btn);
      }
      ul.append(li);
    }
  }

  const rootUl = mk('ul', 'tree-root');
  container.replaceChildren(rootUl);

  // Opens every folder on the way to `path`, so the file is visible.
  async function reveal(path) {
    const parts = path.split('/');
    let ul = rootUl;
    let dir = '';
    for (let i = 0; i < parts.length - 1; i++) {
      dir = join(dir, parts[i]);
      const li = [...ul.children].find((c) => c.firstChild && c.firstChild.dataset && c.firstChild.dataset.path === dir);
      if (!li) return;
      if (li.lastChild.hidden) await li._open(true);
      else if (!li.lastChild.dataset.loaded) await li._open(true);
      ul = li.lastChild;
    }
  }

  function select(path) {
    if (selected && fileButtons.has(selected)) {
      const old = fileButtons.get(selected);
      old.classList.remove('selected');
      old.removeAttribute('aria-current');
    }
    selected = path;
    const btn = fileButtons.get(path);
    if (btn) { btn.classList.add('selected'); btn.setAttribute('aria-current', 'true'); }
  }

  // Reloads the lists (files may have been added or removed elsewhere), keeping open folders open.
  async function reload() {
    fileButtons.clear();
    await fill(rootUl, '');
    const open = [...expanded].sort((a, b) => a.split('/').length - b.split('/').length);
    expanded.clear();
    for (const dir of open) await reveal(`${dir}/x`);
  }

  return { reload, reveal, select, get selected() { return selected; } };
}
