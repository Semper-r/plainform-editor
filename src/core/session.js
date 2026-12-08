// A Session holds one person's answers to one form, follows the routing
// rules from page to page, checks answers against their validation rules,
// and produces the results row described in "Results format" in the spec.

import { parseCondition, evaluate, isIsoDate } from './conditions.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MB = 1_000_000;

export function todayIso(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function resolveDate(v, today) {
  return v === 'today' ? today : v;
}

function validFormat(format, value) {
  switch (format) {
    case 'email': return EMAIL_RE.test(value);
    case 'url':
      try { const u = new URL(value); return u.protocol === 'http:' || u.protocol === 'https:'; } catch (e) { return false; }
    case 'phone': return /^[+()\d\s.-]+$/.test(value) && (value.match(/\d/g) || []).length >= 6;
    default: return true;
  }
}

function extensionOf(name) {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

export class Session {
  // model: the `model` returned by checkFile()
  constructor(model, { now = () => new Date() } = {}) {
    this.model = model;
    this.now = now;
    this.pages = model.pages;
    this.controls = model.controls;
    this.byId = new Map(this.controls.map((c) => [c.id, c]));
    this.state = new Map();
    this.path = [0];
    this.conditionCache = new Map();
    for (const c of this.controls) this.state.set(c.id, this.initialState(c));
  }

  initialState(c) {
    const def = c.def;
    switch (c.type) {
      case 'short_text':
      case 'long_text': return def.default ?? '';
      case 'number': return def.default !== undefined ? String(def.default) : '';
      case 'date': return def.default !== undefined ? resolveDate(def.default, todayIso(this.now())) : '';
      case 'slider': return null; // the handle starts unset
      case 'radio':
      case 'dropdown': return { index: null, other: '' };
      case 'checkboxes': return { indexes: [], other: '' };
      case 'file': return [];
      default: return null;
    }
  }

  get currentIndex() { return this.path[this.path.length - 1]; }
  get currentPage() { return this.pages[this.currentIndex]; }
  get isFirstPage() { return this.path.length === 1; }

  set(id, value) { this.state.set(id, value); }
  get(id) { return this.state.get(id); }

  reached(pageIndex) { return this.path.includes(pageIndex); }

  // The value that would be recorded for a control, or null if unanswered
  // (or if its page was never reached).
  recorded(id) {
    const c = this.byId.get(id);
    if (!c || !this.reached(c.pageIndex)) return null;
    const s = this.state.get(id);
    const options = c.options || [];
    switch (c.type) {
      case 'short_text':
      case 'long_text': return s.trim() === '' ? null : s;
      case 'number': {
        if (String(s).trim() === '') return null;
        const n = Number(s);
        return Number.isFinite(n) ? n : null;
      }
      case 'date': return s === '' ? null : s;
      case 'slider': return s;
      case 'radio':
      case 'dropdown': {
        if (s.index === null || !options[s.index]) return null;
        const o = options[s.index];
        if (o.other) return s.other.trim() === '' ? null : s.other;
        return o.value;
      }
      case 'checkboxes': {
        const out = [];
        [...s.indexes].sort((a, b) => a - b).forEach((i) => {
          const o = options[i];
          if (!o) return;
          if (o.other) { if (s.other.trim() !== '') out.push(s.other); } else out.push(o.value);
        });
        return out.length ? out : null;
      }
      case 'file': return s.length ? s.map((f) => f.name) : null;
      default: return null;
    }
  }

  isOtherChosen(id) {
    const c = this.byId.get(id);
    if (!c || !this.reached(c.pageIndex)) return false;
    const s = this.state.get(id);
    const options = c.options || [];
    if (c.type === 'radio' || c.type === 'dropdown') return s.index !== null && !!options[s.index]?.other;
    if (c.type === 'checkboxes') return s.indexes.some((i) => options[i]?.other);
    return false;
  }

  // Operand for the condition evaluator.
  operand(id) {
    const c = this.byId.get(id);
    if (!c) return null;
    const v = this.recorded(id);
    if (v === null) return null;
    const isOther = this.isOtherChosen(id);
    switch (c.type) {
      case 'number':
      case 'slider': return { kind: 'number', v };
      case 'date': return { kind: 'date', v };
      case 'checkboxes':
        return { kind: 'list', v: v.map((x) => ({ kind: typeof x === 'number' ? 'number' : 'text', v: x })), isOther };
      case 'file': return { kind: 'list', v: v.map((x) => ({ kind: 'text', v: x })) };
      case 'radio':
      case 'dropdown':
        return { kind: typeof v === 'number' && !isOther ? 'number' : 'text', v, isOther };
      default: return { kind: 'text', v };
    }
  }

  conditionContext() {
    return { get: (id) => this.operand(id), today: todayIso(this.now()) };
  }

  matches(when) {
    let ast = this.conditionCache.get(when);
    if (!ast) { ast = parseCondition(when); this.conditionCache.set(when, ast); }
    return evaluate(ast, this.conditionContext());
  }

  // -- Checking answers ----------------------------------------------------

  // Returns { controlId: message } for the controls on the given page.
  validatePage(pageIndex = this.currentIndex) {
    const problems = {};
    const today = todayIso(this.now());
    for (const c of this.controls) {
      if (c.pageIndex !== pageIndex) continue;
      const msg = this.validateControl(c, today);
      if (msg) problems[c.id] = msg;
    }
    return problems;
  }

  validateControl(c, today) {
    const rules = c.def.validation || {};
    const custom = rules.error_message;
    const fail = (fallback) => custom || fallback;
    const value = this.recorded(c.id);
    // `recorded` reads null for an unreached page; the current page is always reached.
    const empty = value === null;
    if (empty) {
      return rules.required ? fail(c.type === 'checkboxes' ? 'Please choose at least one option.' : 'This question is required.') : this.emptyCountRules(c, rules, fail);
    }
    switch (c.type) {
      case 'short_text':
      case 'long_text': {
        if (rules.min_length !== undefined && value.length < rules.min_length) return fail(`Please enter at least ${rules.min_length} characters.`);
        if (rules.max_length !== undefined && value.length > rules.max_length) return fail(`Please enter no more than ${rules.max_length} characters.`);
        if (rules.format && !validFormat(rules.format, value.trim())) {
          const names = { email: 'an email address', url: 'a web address starting with http:// or https://', phone: 'a phone number' };
          return fail(`Please enter ${names[rules.format]}.`);
        }
        if (rules.pattern && !new RegExp(rules.pattern).test(value)) return fail('This answer is not in the expected format.');
        return null;
      }
      case 'number': {
        if (rules.integer && !Number.isInteger(value)) return fail('Please enter a whole number.');
        if (rules.min !== undefined && value < rules.min) return fail(`Please enter a number of ${rules.min} or more.`);
        if (rules.max !== undefined && value > rules.max) return fail(`Please enter a number of ${rules.max} or less.`);
        return null;
      }
      case 'date': {
        if (!isIsoDate(value)) return fail('Please enter a valid date.');
        if (rules.min !== undefined && value < resolveDate(rules.min, today)) return fail(`Please choose a date on or after ${resolveDate(rules.min, today)}.`);
        if (rules.max !== undefined && value > resolveDate(rules.max, today)) return fail(`Please choose a date on or before ${resolveDate(rules.max, today)}.`);
        return null;
      }
      case 'checkboxes': {
        if (rules.min_selected !== undefined && value.length < rules.min_selected) return fail(`Please choose at least ${rules.min_selected}.`);
        if (rules.max_selected !== undefined && value.length > rules.max_selected) return fail(`Please choose no more than ${rules.max_selected}.`);
        return null;
      }
      case 'file': {
        const files = this.state.get(c.id);
        const maxFiles = rules.max_files ?? 1;
        if (files.length > maxFiles) return fail(`Please upload no more than ${maxFiles} file${maxFiles === 1 ? '' : 's'}.`);
        if (rules.accept) {
          const allowed = rules.accept.split(',').map((x) => x.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
          if (files.some((f) => !allowed.includes(extensionOf(f.name)))) return fail(`Please upload a file of type: ${allowed.join(', ')}.`);
        }
        if (rules.max_size) {
          const limit = parseFloat(rules.max_size) * MB;
          if (files.some((f) => f.size > limit)) return fail(`Each file must be ${rules.max_size} or smaller.`);
        }
        return null;
      }
      default: return null;
    }
  }

  // min_selected can also fail when nothing at all is chosen and the control is optional.
  emptyCountRules(c, rules, fail) {
    if (c.type === 'checkboxes' && rules.min_selected && rules.min_selected > 0) {
      return fail(`Please choose at least ${rules.min_selected}.`);
    }
    return null;
  }

  // -- Moving between pages --------------------------------------------------

  // Checks the current page and, if it is fine, follows the routing.
  // Returns { errors } or { done: true } or { page: index }.
  advance() {
    const errors = this.validatePage();
    if (Object.keys(errors).length) return { errors };
    const action = this.currentPage.def.action;
    const last = this.currentIndex === this.pages.length - 1;
    for (const rule of action.go_to || []) {
      let hit = true;
      if ('when' in rule) {
        try { hit = this.matches(rule.when); } catch (e) { hit = false; }
      }
      if (!hit) continue;
      if (rule.submit === true) return { done: true };
      const target = this.pages.findIndex((p) => p.id === rule.page_id);
      if (target > this.currentIndex) { this.path.push(target); return { page: target }; }
    }
    if (last) return { done: true };
    const next = this.currentIndex + 1;
    this.path.push(next);
    return { page: next };
  }

  back() {
    if (this.path.length > 1) this.path.pop();
  }

  // -- Results ---------------------------------------------------------------

  // One row: submitted_at, then one cell per control in file order.
  row(at = this.now()) {
    const cells = [['submitted_at', at.toISOString().replace(/\.\d{3}Z$/, 'Z')]];
    for (const c of this.controls) {
      const v = this.recorded(c.id);
      let cell = '';
      if (v === null) cell = '';
      else if (Array.isArray(v)) cell = v.join(',');
      else cell = v;
      cells.push([c.id, cell]);
    }
    return cells;
  }

  csv(at) {
    const cells = this.row(at);
    const esc = (v) => {
      const s = String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return `${cells.map(([k]) => esc(k)).join(',')}\n${cells.map(([, v]) => esc(v)).join(',')}\n`;
  }
}
