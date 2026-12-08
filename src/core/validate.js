// The Plainform checker: reads a file and reports every problem it finds,
// with a line number and a plain-language message.

import { parseDocument, LineCounter, isMap, isSeq, isPair } from 'yaml';
import { parseCondition, referencedIds, ConditionError, isIsoDate, KEYWORDS } from './conditions.js';

export const SUPPORTED_MAJOR = 1;

const CONTROL_TYPES = [
  'short_text', 'long_text', 'radio', 'checkboxes', 'dropdown',
  'number', 'date', 'slider', 'file',
];
export const COMPONENT_TYPES = ['markdown', ...CONTROL_TYPES];

const COMPONENT_KEYS = {
  markdown: ['type', 'text', 'id'],
  short_text: ['type', 'id', 'placeholder', 'default', 'validation'],
  long_text: ['type', 'id', 'placeholder', 'default', 'validation'],
  radio: ['type', 'id', 'options', 'validation'],
  checkboxes: ['type', 'id', 'options', 'validation'],
  dropdown: ['type', 'id', 'placeholder', 'options', 'validation'],
  number: ['type', 'id', 'placeholder', 'default', 'validation'],
  date: ['type', 'id', 'default', 'validation'],
  slider: ['type', 'id', 'from', 'to', 'step', 'from_label', 'to_label', 'validation'],
  file: ['type', 'id', 'validation'],
};

const VALIDATION_KEYS = {
  short_text: ['required', 'min_length', 'max_length', 'format', 'pattern', 'error_message'],
  long_text: ['required', 'min_length', 'max_length', 'format', 'pattern', 'error_message'],
  radio: ['required', 'error_message'],
  dropdown: ['required', 'error_message'],
  checkboxes: ['required', 'min_selected', 'max_selected', 'error_message'],
  number: ['required', 'min', 'max', 'integer', 'error_message'],
  date: ['required', 'min', 'max', 'error_message'],
  slider: ['required', 'error_message'],
  file: ['required', 'accept', 'max_size', 'max_files', 'error_message'],
};

const FORMATS = ['email', 'url', 'phone'];
const SIZE_RE = /^\d+(\.\d+)?MB$/;
const ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SNAKE_RE = /^[a-z][a-z0-9_]*$/;
const RAW_HTML_RE = /<\/?[A-Za-z][A-Za-z0-9-]*(\s[^<>]*)?\/?>|<!--/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string';

// Turns a path like ['form','page',0,'action'] into "page 1, action" for messages.
function show(v) {
  if (typeof v === 'string') return `"${v}"`;
  return String(v);
}

export function checkFile(text) {
  const issues = [];
  const lineCounter = new LineCounter();
  let doc;
  try {
    doc = parseDocument(text, { schema: 'core', lineCounter, uniqueKeys: true, prettyErrors: false });
  } catch (e) {
    issues.push({ level: 'error', message: `The file could not be read: ${e.message}`, line: 1 });
    return { data: null, issues, ok: false };
  }

  for (const e of doc.errors) {
    const line = e.linePos && e.linePos[0] ? e.linePos[0].line : 1;
    issues.push({ level: 'error', message: yamlMessage(e), line, source: 'yaml' });
  }
  for (const w of doc.warnings) {
    const line = w.linePos && w.linePos[0] ? w.linePos[0].line : 1;
    issues.push({ level: 'warning', message: yamlMessage(w), line, source: 'yaml' });
  }
  if (doc.errors.length) {
    return { data: null, issues, ok: false };
  }

  const data = doc.toJS({ maxAliasCount: 0 });

  const lineOf = (path, { key = false } = {}) => {
    try {
      if (key && path.length) {
        const parent = path.length === 1 ? doc.contents : doc.getIn(path.slice(0, -1), true);
        const k = path[path.length - 1];
        if (isMap(parent)) {
          const pair = parent.items.find((it) => isPair(it) && it.key && it.key.value === k);
          if (pair && pair.key && pair.key.range) return lineCounter.linePos(pair.key.range[0]).line;
        }
      }
      const node = path.length ? doc.getIn(path, true) : doc.contents;
      if (node && node.range) return lineCounter.linePos(node.range[0]).line;
      // Fall back to the nearest parent that has a position.
      for (let n = path.length - 1; n >= 0; n--) {
        const parent = n === 0 ? doc.contents : doc.getIn(path.slice(0, n), true);
        if (parent && parent.range) return lineCounter.linePos(parent.range[0]).line;
      }
    } catch (e) { /* fall through */ }
    return 1;
  };

  const add = (level, path, message, opts) => {
    issues.push({ level, message, line: lineOf(path, opts), path });
  };
  const error = (path, message, opts) => add('error', path, message, opts);
  const warn = (path, message, opts) => add('warning', path, message, opts);

  const isLiteralBlock = (path) => {
    try { const n = doc.getIn(path, true); return !!n && n.type === 'BLOCK_LITERAL'; } catch (e) { return true; }
  };
  const model = validateData(data, { error, warn, isLiteralBlock });
  issues.sort((a, b) => (a.line - b.line) || (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  const ok = !issues.some((i) => i.level === 'error');
  return { data, model: ok ? model : null, issues, ok };
}

function yamlMessage(e) {
  const code = e.code;
  const msg = e.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '');
  switch (code) {
    case 'DUPLICATE_KEY':
      return 'This key appears twice in the same place. A key can be used only once, so a repeated list key such as "section:" must be written once, with all items under it';
    case 'BAD_INDENT':
      return `The indentation is wrong here (${msg}). Use spaces, and keep items of the same list aligned`;
    case 'TAB_AS_INDENT':
      return 'A tab is used for indentation. YAML only allows spaces';
    case 'MULTILINE_IMPLICIT_KEY':
      return 'A key must be on one line';
    case 'BLOCK_AS_IMPLICIT_KEY':
    case 'IMPOSSIBLE':
      return `This line is not valid YAML (${msg})`;
    default:
      return msg;
  }
}

// ---------------------------------------------------------------------------

function validateData(data, { error, warn, isLiteralBlock }) {
  const model = { form: null, pages: [], controls: [] };

  if (!isObj(data)) {
    error([], 'The file must start with "plainform: 1.0" followed by the "form:" key');
    return model;
  }

  // 1. The first line names the format.
  const keys = Object.keys(data);
  if (!('plainform' in data)) {
    error([], 'The first line of the file must be "plainform: 1.0", which names the format and its version');
  } else {
    if (keys[0] !== 'plainform') error(['plainform'], '"plainform" must be the first key in the file', { key: true });
    const v = data.plainform;
    const text = String(v);
    const major = Number(text.split('.')[0]);
    if (!(isNum(v) || isStr(v)) || !/^\d+(\.\d+)*$/.test(text)) {
      error(['plainform'], `"${text}" is not a version number. Write "plainform: 1.0"`);
    } else if (major !== SUPPORTED_MAJOR) {
      error(['plainform'], `This checker reads Plainform ${SUPPORTED_MAJOR}.x, but the file says ${text}`);
    } else if (text !== '1' && text !== '1.0') {
      warn(['plainform'], `The file says version ${text}. This checker knows version 1.0, so newer features may be reported as errors`);
    }
  }
  for (const k of keys) {
    if (k !== 'plainform' && k !== 'form') {
      error([k], `Unknown key "${k}" at the top of the file. A file has only "plainform:" and "form:"`, { key: true });
    }
  }
  if (!isObj(data.form)) {
    error(['form'], 'The file needs a "form:" key that holds the whole form', { key: true });
    return model;
  }

  const form = data.form;
  model.form = form;
  const ids = new Map(); // id -> description, one namespace across the file

  const registerId = (id, path, what) => {
    if (!isStr(id) || id === '') return false;
    if (!ID_RE.test(id)) {
      error(path, `The ${what} "${id}" can only use letters, digits and underscores, and cannot start with a digit`);
      return false;
    }
    if (KEYWORDS.has(id.toLowerCase())) {
      error(path, `"${id}" is a word used in conditions (and, or, not, is, empty, contains, other, today), so it cannot be used as ${what}`);
      return false;
    }
    if (!SNAKE_RE.test(id)) {
      warn(path, `The ${what} "${id}" would be easier to read in lowercase with underscores, such as "${id.replace(/([A-Z])/g, '_$1').toLowerCase().replace(/^_/, '').replace(/[^a-z0-9_]/g, '_')}"`);
    }
    if (ids.has(id)) {
      error(path, `The ${what} "${id}" is already used (${ids.get(id)}). Ids must be unique across the whole file`);
      return false;
    }
    ids.set(id, what);
    return true;
  };

  // 2. Form
  unknownKeys(form, ['id', 'title', 'page'], ['form'], error, 'the form');
  if (!('id' in form)) error(['form'], 'The form needs an "id", the unique name of the form', { key: true });
  else if (!isStr(form.id) || form.id.trim() === '') error(['form', 'id'], 'The form "id" must be text');
  else registerId(form.id, ['form', 'id'], 'form id');
  if (!('title' in form)) error(['form'], 'The form needs a "title", used as its name in tabs, lists and email subjects', { key: true });
  else if (!isStr(form.title) || form.title.trim() === '') error(['form', 'title'], 'The form "title" must be text');

  if (!Array.isArray(form.page) || form.page.length === 0) {
    error(['form', ...(Array.isArray(form.page) ? ['page'] : 'page' in form ? ['page'] : [])],
      'The form needs "page:" with a list of at least one page. Each page starts with "- page_id: ..."', { key: 'page' in form });
    return model;
  }

  // 3. Pages
  const pageIds = [];
  form.page.forEach((page, pi) => {
    const pPath = ['form', 'page', pi];
    if (!isObj(page)) {
      error(pPath, 'Each page is a group of keys that starts with "page_id:"');
      pageIds.push(null);
      return;
    }
    const first = Object.keys(page)[0];
    if (first !== 'page_id') {
      error(pPath, `Every page must start with "page_id:". This one starts with ${first ? `"${first}"` : 'nothing'}`);
    }
    unknownKeys(page, ['page_id', 'section', 'action'], pPath, error, 'a page');
    if (!('page_id' in page)) {
      pageIds.push(null);
    } else if (!isStr(page.page_id) || page.page_id === '') {
      error([...pPath, 'page_id'], 'The "page_id" must be text');
      pageIds.push(null);
    } else {
      pageIds.push(registerId(page.page_id, [...pPath, 'page_id'], 'page_id') ? page.page_id : null);
    }
  });

  const controls = [];
  const pagesModel = [];

  form.page.forEach((page, pi) => {
    if (!isObj(page)) return;
    const pPath = ['form', 'page', pi];
    const pageModel = { id: pageIds[pi], index: pi, def: page, sections: [] };
    pagesModel.push(pageModel);

    if (!Array.isArray(page.section) || page.section.length === 0) {
      error('section' in page ? [...pPath, 'section'] : pPath,
        'Every page needs "section:" with a list of at least one section. Each section starts with "- section_id: ..."',
        { key: 'section' in page });
    } else {
      page.section.forEach((section, si) => {
        const sPath = [...pPath, 'section', si];
        if (!isObj(section)) {
          error(sPath, 'Each section is a group of keys that starts with "section_id:"');
          return;
        }
        const first = Object.keys(section)[0];
        if (first !== 'section_id') {
          error(sPath, `Every section must start with "section_id:". This one starts with ${first ? `"${first}"` : 'nothing'}`);
        }
        unknownKeys(section, ['section_id', 'component'], sPath, error, 'a section');
        if (!('section_id' in section)) {
          error(sPath, 'The section needs a "section_id" to name it');
        } else if (!isStr(section.section_id) || section.section_id === '') {
          error([...sPath, 'section_id'], 'The "section_id" must be text');
        } else {
          registerId(section.section_id, [...sPath, 'section_id'], 'section_id');
        }
        const sectionModel = { id: section.section_id, def: section, components: [] };
        pageModel.sections.push(sectionModel);

        if (!Array.isArray(section.component) || section.component.length === 0) {
          error('component' in section ? [...sPath, 'component'] : sPath,
            'Every section needs "component:" with a list of at least one component. Each component starts with "- type: ..."',
            { key: 'component' in section });
          return;
        }
        section.component.forEach((comp, ci) => {
          const cPath = [...sPath, 'component', ci];
          const compModel = validateComponent(comp, cPath, { error, warn, registerId, isLiteralBlock });
          if (compModel) {
            compModel.pageIndex = pi;
            sectionModel.components.push(compModel);
            if (compModel.isControl) {
              controls.push(compModel);
            }
          }
        });
      });
    }
  });

  // 4. Actions and routing (after all ids are known)
  const controlById = new Map(controls.filter((c) => c.id).map((c) => [c.id, c]));
  form.page.forEach((page, pi) => {
    if (!isObj(page)) return;
    validateAction(page, pi, ['form', 'page', pi], { error, warn, pageIds, controlById, pageCount: form.page.length });
  });

  model.pages = pagesModel;
  model.controls = controls;
  return model;
}

function unknownKeys(obj, allowed, path, error, what) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) {
      let hint = '';
      if (k === 'label') hint = ' Controls have no "label": the question is a markdown component placed just before the control.';
      else if (k === 'pages' || k === 'sections' || k === 'components') hint = ` Use the singular "${k.slice(0, -1)}".`;
      else if (k === 'option') hint = ' The key is "options".';
      error([...path, k], `Unknown key "${k}" in ${what}. Allowed keys: ${allowed.join(', ')}.${hint}`, { key: true });
    }
  }
}

// ---------------------------------------------------------------------------
// Components

function validateComponent(comp, path, { error, warn, registerId, isLiteralBlock }) {
  if (!isObj(comp)) {
    error(path, 'Each component is a group of keys that starts with "type:"');
    return null;
  }
  const keys = Object.keys(comp);
  if (keys[0] !== 'type') {
    error(path, `Every component must start with "type:". This one starts with ${keys[0] ? `"${keys[0]}"` : 'nothing'}`);
  }
  if (!('type' in comp)) return null;
  const type = comp.type;
  if (!COMPONENT_TYPES.includes(type)) {
    error([...path, 'type'], `Unknown component type ${show(type)}. Known types: ${COMPONENT_TYPES.join(', ')}`);
    return null;
  }

  unknownKeys(comp, COMPONENT_KEYS[type], path, error, `a ${type} component`);

  const isControl = type !== 'markdown';
  const model = { type, def: comp, path, isControl, id: undefined };

  // id
  if (isControl) {
    if (!('id' in comp)) {
      error(path, `A ${type} control needs an "id", which names its answer in the results`);
    } else if (!isStr(comp.id) || comp.id === '') {
      error([...path, 'id'], 'The "id" must be text');
    } else if (registerId(comp.id, [...path, 'id'], 'control id')) {
      model.id = comp.id;
    }
  } else if ('id' in comp) {
    if (!isStr(comp.id) || comp.id === '') error([...path, 'id'], 'The "id" must be text');
    else registerId(comp.id, [...path, 'id'], 'markdown id');
  }

  // validation is always last
  if ('validation' in comp && keys[keys.length - 1] !== 'validation') {
    error([...path, 'validation'], '"validation" must be the last key of a component', { key: true });
  }

  switch (type) {
    case 'markdown': checkMarkdown(comp, path, error, isLiteralBlock); break;
    case 'short_text':
    case 'long_text': checkText(comp, path, error); break;
    case 'radio':
    case 'checkboxes':
    case 'dropdown': model.options = checkOptions(comp, path, { error, warn }); break;
    case 'number': checkNumber(comp, path, error); break;
    case 'date': checkDate(comp, path, error); break;
    case 'slider': checkSlider(comp, path, error); break;
    default: break;
  }
  if (type === 'dropdown' && 'placeholder' in comp && !isStr(comp.placeholder)) {
    error([...path, 'placeholder'], 'The "placeholder" must be text');
  }
  if (isControl) checkValidation(comp, type, path, error, warn);
  return model;
}

function checkMarkdown(comp, path, error, isLiteralBlock) {
  if (!('text' in comp)) {
    error(path, 'A markdown component needs "text:"');
    return;
  }
  if (!isStr(comp.text)) {
    error([...path, 'text'], 'The markdown "text" must be text. Write it as "text: |" followed by the text on the lines below, indented');
    return;
  }
  if (comp.text.trim() === '') error([...path, 'text'], 'The markdown "text" is empty');
  if (!isLiteralBlock([...path, 'text'])) {
    error([...path, 'text'], 'Markdown text is always written with "text: |" and the text on the lines below, indented, even when it is one line. A plain value breaks on characters such as # and a colon followed by a space');
  }
  if (RAW_HTML_RE.test(comp.text)) {
    error([...path, 'text'], 'Raw HTML is not allowed in markdown text. Use markdown syntax only');
  }
}

function checkText(comp, path, error) {
  if ('placeholder' in comp && !isStr(comp.placeholder)) error([...path, 'placeholder'], 'The "placeholder" must be text');
  if ('default' in comp && !isStr(comp.default)) error([...path, 'default'], 'The "default" must be text. Put quotes around it if it looks like a number');
}

function checkNumber(comp, path, error) {
  if ('placeholder' in comp && !isStr(comp.placeholder)) error([...path, 'placeholder'], 'The "placeholder" must be text');
  if ('default' in comp && !isNum(comp.default)) error([...path, 'default'], 'The "default" of a number control must be a number');
}

function dateOrToday(v) {
  return v === 'today' || isIsoDate(v);
}

function checkDate(comp, path, error) {
  if ('default' in comp && !dateOrToday(comp.default)) {
    error([...path, 'default'], 'The "default" of a date control must be a date like 2026-12-31, or the word today');
  }
}

function checkSlider(comp, path, error) {
  for (const k of ['from', 'to']) {
    if (!(k in comp)) error(path, `A slider needs "${k}:"`);
    else if (!isNum(comp[k])) error([...path, k], `"${k}" must be a number`);
  }
  if (isNum(comp.from) && isNum(comp.to) && comp.from >= comp.to) {
    error([...path, 'to'], '"to" must be larger than "from"');
  }
  if ('step' in comp) {
    if (!isNum(comp.step) || comp.step <= 0) error([...path, 'step'], '"step" must be a number larger than 0');
    else if (isNum(comp.from) && isNum(comp.to) && comp.step > comp.to - comp.from) {
      error([...path, 'step'], '"step" is larger than the whole range of the slider');
    }
  }
  for (const k of ['from_label', 'to_label']) {
    if (k in comp && !isStr(comp[k])) error([...path, k], `"${k}" must be text`);
  }
}

// Returns a list of normalised options: { label, value, other, recorded }
function checkOptions(comp, path, { error, warn }) {
  if (!('options' in comp)) {
    error(path, `A ${comp.type} control needs "options:" with a list of choices`);
    return [];
  }
  if (!Array.isArray(comp.options) || comp.options.length === 0) {
    error([...path, 'options'], '"options" must be a list with at least one choice, each line starting with "- "');
    return [];
  }
  const out = [];
  const labels = new Map();
  const recordedSeen = new Map();
  let others = 0;
  comp.options.forEach((opt, oi) => {
    const oPath = [...path, 'options', oi];
    let label; let value; let other = false;
    if (isStr(opt) || isNum(opt)) {
      label = String(opt);
      value = opt;
      if (isStr(opt) && opt.trim() === '') error(oPath, 'This option is empty');
    } else if (isObj(opt)) {
      const allowed = ['label', 'value', 'other'];
      for (const k of Object.keys(opt)) {
        if (!allowed.includes(k)) {
          error([...oPath, k], `Unknown key "${k}" in an option. Allowed keys: label, value, other. If the option text contains a colon followed by a space, put the whole option in quotes`, { key: true });
        }
      }
      if (!('label' in opt)) {
        error(oPath, 'An option written as a group of keys needs a "label". If you meant a text option containing a colon and a space, put it in quotes');
        return;
      }
      if (!isStr(opt.label) && !isNum(opt.label)) {
        error([...oPath, 'label'], 'The option "label" must be text. Put quotes around words like yes, no, true, false or null');
        return;
      }
      label = String(opt.label);
      if ('other' in opt) {
        if (opt.other !== true) error([...oPath, 'other'], '"other" can only be "true"');
        else other = true;
      }
      if ('value' in opt) {
        if (other) {
          error([...oPath, 'value'], '"value" is not used on an "other" option, because what the person types is recorded');
        } else if (!isStr(opt.value) && !isNum(opt.value)) {
          error([...oPath, 'value'], 'The option "value" must be text or a number. Put quotes around words like yes, no, true, false or null');
        } else {
          value = opt.value;
        }
      }
      if (value === undefined) value = label;
    } else {
      error(oPath, `An option must be text or a group with a "label". ${opt === null ? 'An empty option was found' : typeof opt === 'boolean' ? 'A bare true/false was read as a yes/no value: put quotes around it' : ''}`.trim());
      return;
    }
    if (other) {
      others++;
      if (others > 1) error(oPath, 'A control can have only one "other" option');
    }
    if (labels.has(label.toLowerCase())) {
      error(oPath, `The option "${label}" appears twice`);
    }
    labels.set(label.toLowerCase(), true);
    if (!other) {
      const key = typeof value === 'number' ? `n:${value}` : `s:${String(value).toLowerCase()}`;
      if (recordedSeen.has(key)) {
        error(oPath, `Two options would be recorded as the same value "${value}"`);
      }
      recordedSeen.set(key, true);
      if (comp.type === 'checkboxes' && String(value).includes(',')) {
        warn(oPath, `The recorded value "${value}" contains a comma, which makes the joined results cell ambiguous. Give it a "value" without a comma`);
      }
    }
    out.push({ label, value, other });
  });
  if (out.length === 1) {
    warn([...path, 'options'], 'This control has only one option. That is allowed, but a single choice is rarely what you want');
  }
  return out;
}

function checkValidation(comp, type, path, error, warn) {
  if (!('validation' in comp)) return;
  const v = comp.validation;
  const vPath = [...path, 'validation'];
  if (!isObj(v)) {
    error(vPath, '"validation" must be a group of rules, such as "required: true"', { key: true });
    return;
  }
  const allowed = VALIDATION_KEYS[type];
  for (const k of Object.keys(v)) {
    if (!allowed.includes(k)) {
      error([...vPath, k], `The rule "${k}" is not available on a ${type} control. Allowed rules: ${allowed.join(', ')}`, { key: true });
    }
  }
  if ('required' in v && typeof v.required !== 'boolean') error([...vPath, 'required'], '"required" must be true or false');
  if ('error_message' in v && !isStr(v.error_message)) error([...vPath, 'error_message'], '"error_message" must be text');

  const wholeNumber = (k) => {
    if (!(k in v)) return;
    if (!isNum(v[k]) || !Number.isInteger(v[k]) || v[k] < 0) error([...vPath, k], `"${k}" must be a whole number, 0 or more`);
  };
  switch (type) {
    case 'short_text':
    case 'long_text':
      wholeNumber('min_length');
      wholeNumber('max_length');
      if (isNum(v.min_length) && isNum(v.max_length) && v.min_length > v.max_length) {
        error([...vPath, 'min_length'], '"min_length" is larger than "max_length"');
      }
      if ('format' in v && !FORMATS.includes(v.format)) {
        error([...vPath, 'format'], `Unknown format ${show(v.format)}. Available formats: ${FORMATS.join(', ')}`);
      }
      if ('pattern' in v) {
        if (!isStr(v.pattern)) error([...vPath, 'pattern'], '"pattern" must be text containing a regular expression');
        else {
          try { new RegExp(v.pattern); } catch (e) {
            error([...vPath, 'pattern'], `The pattern is not a valid regular expression (${e.message.replace(/^Invalid regular expression: /, '')})`);
          }
        }
      }
      break;
    case 'checkboxes': {
      wholeNumber('min_selected');
      wholeNumber('max_selected');
      if (isNum(v.min_selected) && isNum(v.max_selected) && v.min_selected > v.max_selected) {
        error([...vPath, 'min_selected'], '"min_selected" is larger than "max_selected"');
      }
      const count = Array.isArray(comp.options) ? comp.options.length : 0;
      if (isNum(v.min_selected) && count && v.min_selected > count) {
        error([...vPath, 'min_selected'], `"min_selected" is ${v.min_selected} but there are only ${count} options`);
      }
      break;
    }
    case 'number':
      for (const k of ['min', 'max']) {
        if (k in v && !isNum(v[k])) error([...vPath, k], `"${k}" must be a number`);
      }
      if (isNum(v.min) && isNum(v.max) && v.min > v.max) error([...vPath, 'min'], '"min" is larger than "max"');
      if ('integer' in v && typeof v.integer !== 'boolean') error([...vPath, 'integer'], '"integer" must be true or false');
      break;
    case 'date':
      for (const k of ['min', 'max']) {
        if (k in v && !dateOrToday(v[k])) error([...vPath, k], `"${k}" must be a date like 2026-12-31, or the word today`);
      }
      if (isIsoDate(v.min) && isIsoDate(v.max) && v.min > v.max) error([...vPath, 'min'], '"min" is later than "max"');
      break;
    case 'file':
      if ('accept' in v && (!isStr(v.accept) || v.accept.trim() === '')) {
        error([...vPath, 'accept'], '"accept" must be text, such as pdf or "pdf, png"');
      }
      if ('max_size' in v && (!isStr(v.max_size) || !SIZE_RE.test(v.max_size))) {
        error([...vPath, 'max_size'], '"max_size" is written in megabytes, like 5MB');
      }
      if ('max_files' in v && (!isNum(v.max_files) || !Number.isInteger(v.max_files) || v.max_files < 1)) {
        error([...vPath, 'max_files'], '"max_files" must be a whole number, 1 or more');
      }
      break;
    default: break;
  }
}

// ---------------------------------------------------------------------------
// Page actions and routing

function validateAction(page, pi, pPath, ctx) {
  const { error, warn, pageIds, controlById, pageCount } = ctx;
  const aPath = [...pPath, 'action'];
  if (!isObj(page.action)) {
    error('action' in page ? aPath : pPath,
      'Every page needs an "action:" with the button, written after the sections. For example: action: then label: Next',
      { key: 'action' in page });
    return;
  }
  const action = page.action;
  const keys = Object.keys(page);
  if (keys[keys.length - 1] !== 'action') {
    error(aPath, 'The "action" is the page\'s button and must come last on the page, after the sections', { key: true });
  }
  unknownKeys(action, ['label', 'go_to'], aPath, error, 'an action');
  if (!('label' in action)) error(aPath, 'The action needs a "label", the text of the button, such as Next or Send');
  else if (!isStr(action.label) || action.label.trim() === '') error([...aPath, 'label'], 'The button "label" must be text');

  if (!('go_to' in action)) return;
  if (!Array.isArray(action.go_to) || action.go_to.length === 0) {
    error([...aPath, 'go_to'], '"go_to" must be a list of rules, each line starting with "- "', { key: true });
    return;
  }
  let fallbackAt = -1;
  action.go_to.forEach((rule, ri) => {
    const rPath = [...aPath, 'go_to', ri];
    if (!isObj(rule)) {
      error(rPath, 'Each rule is a group of keys: an optional "when", then "page_id" or "submit: true"');
      return;
    }
    unknownKeys(rule, ['when', 'page_id', 'submit'], rPath, error, 'a go_to rule');
    const hasPage = 'page_id' in rule;
    const hasSubmit = 'submit' in rule;
    if (hasPage && hasSubmit) {
      error(rPath, 'A rule has exactly one destination: either "page_id" or "submit: true", not both');
    } else if (!hasPage && !hasSubmit) {
      error(rPath, 'A rule needs a destination: "page_id: ..." to go to a page, or "submit: true" to send the form');
    }
    if (hasSubmit && rule.submit !== true) {
      error([...rPath, 'submit'], '"submit" can only be "true"');
    }
    if (hasPage) {
      if (!isStr(rule.page_id)) {
        error([...rPath, 'page_id'], 'The "page_id" must be text');
      } else {
        const target = pageIds.indexOf(rule.page_id);
        if (target === -1) {
          error([...rPath, 'page_id'], `There is no page with the page_id "${rule.page_id}"`);
        } else if (target <= pi) {
          error([...rPath, 'page_id'], target === pi
            ? 'A rule cannot lead back to the page it is on'
            : `A rule can only lead to a later page, and "${rule.page_id}" comes earlier in the file`);
        }
      }
    }
    if (!('when' in rule)) {
      if (fallbackAt === -1) fallbackAt = ri;
      else error(rPath, 'There is already a rule without "when" (the fallback). Only one is useful, and it should come last');
    } else {
      if (fallbackAt !== -1) {
        warn(rPath, 'This rule comes after the fallback rule (the one without "when"), so it can never be reached');
      }
      checkWhen(rule.when, [...rPath, 'when'], pi, { error, warn, controlById });
    }
  });
  if (fallbackAt !== -1 && fallbackAt !== action.go_to.length - 1) {
    warn([...aPath, 'go_to', fallbackAt], 'The fallback rule (the one without "when") should be the last rule, because rules are checked from top to bottom');
  }
}

function checkWhen(when, path, pageIndex, { error, warn, controlById }) {
  if (!isStr(when)) {
    error(path, '"when" must be text, such as: when: age_range = "61+". If it contains a colon followed by a space, wrap the whole expression in single quotes');
    return;
  }
  let ast;
  try {
    ast = parseCondition(when);
  } catch (e) {
    if (e instanceof ConditionError) {
      error(path, `This condition cannot be read: ${e.message}${e.pos !== undefined ? ` (at character ${e.pos + 1} of "${when}")` : ''}`);
      return;
    }
    throw e;
  }
  walk(ast);

  function control(node) {
    return node && node.type === 'ref' ? controlById.get(node.id) : undefined;
  }
  function walk(n) {
    if (!n) return;
    switch (n.type) {
      case 'ref': {
        const c = controlById.get(n.id);
        if (!c) {
          error(path, `The condition refers to "${n.id}", but no input control has that id. Check for a typo`);
        } else if (c.pageIndex > pageIndex) {
          warn(path, `The condition uses "${n.id}", which is asked on a later page, so it will always be unanswered here`);
        }
        break;
      }
      case 'or': case 'and': walk(n.l); walk(n.r); break;
      case 'not': walk(n.e); break;
      case 'cmp': {
        walk(n.l); walk(n.r);
        if (n.op !== '=' && n.op !== '<>') checkOrdering(n);
        break;
      }
      case 'contains': {
        walk(n.l); walk(n.r);
        const c = control(n.l);
        if (c && !['checkboxes', 'short_text', 'long_text', 'radio', 'dropdown'].includes(c.type)) {
          error(path, `"contains" cannot be used on "${c.id}", a ${c.type} control`);
        }
        break;
      }
      case 'empty': walk(n.e); break;
      case 'other': {
        walk(n.e);
        const c = control(n.e);
        if (n.e.type !== 'ref') error(path, '"is other" must follow the id of a control');
        else if (c && !(c.options || []).some((o) => o.other)) {
          error(path, `"${c.id}" has no option marked "other: true", so "is other" can never be true`);
        }
        break;
      }
      default: break;
    }
  }
  function checkOrdering(n) {
    for (const side of [n.l, n.r]) {
      if (side.type === 'str' && !isIsoDate(side.v)) {
        error(path, `"${n.op}" compares numbers and dates only. "${side.v}" is text, so use = or <> instead`);
        return;
      }
      const c = control(side);
      if (c && ['short_text', 'long_text', 'file', 'checkboxes'].includes(c.type)) {
        error(path, `"${n.op}" compares numbers and dates only, but "${c.id}" is a ${c.type} control`);
        return;
      }
    }
    // a date control compared against a plain text literal
    const [a, b] = [n.l, n.r];
    const dateSide = [a, b].find((s) => control(s)?.type === 'date' || s.type === 'today');
    const otherSide = dateSide === a ? b : a;
    if (dateSide && otherSide.type === 'num') {
      error(path, `"${n.op}" cannot compare a date with a number`);
    }
  }
}
