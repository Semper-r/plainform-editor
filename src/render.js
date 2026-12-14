// Draws a Plainform form into a container and connects it to a Session.
// Layout follows the file: page by page, sections in order, components in order.

import { renderMarkdown } from './markdown.js';
import { todayIso } from './core/session.js';

function h(doc, tag, attrs = {}, ...kids) {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

export function mountForm(container, session, { onSubmit, onChange, onNavigate } = {}) {
  const doc = container.ownerDocument;
  const el = (tag, attrs, ...kids) => h(doc, tag, attrs, ...kids);
  let errorSlots = new Map();

  function clearError(id) {
    const slot = errorSlots.get(id);
    if (slot) { slot.textContent = ''; slot.hidden = true; }
  }
  function setError(id, message) {
    const slot = errorSlots.get(id);
    if (slot) { slot.textContent = message; slot.hidden = false; }
  }
  function changed(id) {
    clearError(id);
    if (onChange) onChange();
  }

  function errorSlot(id) {
    const slot = el('p', { class: 'pf-error', id: `pf-err-${id}`, role: 'alert', hidden: true });
    errorSlots.set(id, slot);
    return slot;
  }

  // ---- controls ------------------------------------------------------------

  function otherInput(c, getValue, setValue, visible) {
    const input = el('input', {
      type: 'text', class: 'pf-other', placeholder: 'Please specify', 'aria-label': 'Other, please specify',
      value: getValue(), hidden: !visible,
    });
    input.addEventListener('input', () => { setValue(input.value); changed(c.id); });
    return input;
  }

  function buildControl(c, titleId) {
    const def = c.def;
    const rules = def.validation || {};
    const id = c.id;
    const labelled = titleId ? { 'aria-labelledby': titleId } : { 'aria-label': id };
    const described = { 'aria-describedby': `pf-err-${id}` };
    const wrap = el('div', { class: `pf-control pf-${c.type}`, 'data-id': id });
    const err = errorSlot(id);

    switch (c.type) {
      case 'short_text': {
        const input = el('input', {
          type: 'text', id: `pf-${id}`, value: session.get(id), placeholder: def.placeholder,
          autocomplete: 'off', ...labelled, ...described,
        });
        input.addEventListener('input', () => { session.set(id, input.value); changed(id); });
        wrap.append(input);
        break;
      }
      case 'long_text': {
        const input = el('textarea', {
          id: `pf-${id}`, rows: 5, placeholder: def.placeholder, ...labelled, ...described,
        });
        input.value = session.get(id);
        input.addEventListener('input', () => { session.set(id, input.value); changed(id); });
        wrap.append(input);
        break;
      }
      case 'number': {
        const input = el('input', {
          type: 'number', id: `pf-${id}`, value: session.get(id), placeholder: def.placeholder,
          step: rules.integer ? 1 : 'any', inputmode: rules.integer ? 'numeric' : 'decimal', ...labelled, ...described,
        });
        input.addEventListener('input', () => { session.set(id, input.value); changed(id); });
        wrap.append(input);
        break;
      }
      case 'date': {
        const today = todayIso(session.now());
        const res = (v) => (v === 'today' ? today : v);
        const input = el('input', {
          type: 'date', id: `pf-${id}`, value: session.get(id),
          min: rules.min !== undefined ? res(rules.min) : false,
          max: rules.max !== undefined ? res(rules.max) : false,
          ...labelled, ...described,
        });
        input.addEventListener('input', () => { session.set(id, input.value); changed(id); });
        wrap.append(input);
        break;
      }
      case 'slider': {
        const step = def.step ?? 1;
        const mid = def.from + Math.round(((def.to - def.from) / 2) / step) * step;
        const current = session.get(id);
        const out = el('output', { class: 'pf-slider-value', for: `pf-${id}` });
        const input = el('input', {
          type: 'range', id: `pf-${id}`, min: def.from, max: def.to, step, value: current ?? mid,
          class: current === null ? 'pf-unset' : '', ...labelled, ...described,
        });
        const show = () => { out.textContent = session.get(id) === null ? 'Not set' : String(session.get(id)); };
        const commit = () => {
          session.set(id, Number(input.value));
          input.classList.remove('pf-unset');
          show();
          changed(id);
        };
        input.addEventListener('input', commit);
        input.addEventListener('click', commit);
        show();
        wrap.append(
          el('div', { class: 'pf-slider-row' },
            def.from_label ? el('span', { class: 'pf-slider-end' }, def.from_label) : el('span', { class: 'pf-slider-end' }, String(def.from)),
            input,
            def.to_label ? el('span', { class: 'pf-slider-end' }, def.to_label) : el('span', { class: 'pf-slider-end' }, String(def.to))),
          out);
        break;
      }
      case 'radio': {
        const s = session.get(id);
        const group = el('div', { class: 'pf-options', role: 'radiogroup', ...labelled, ...described });
        const otherBoxes = [];
        c.options.forEach((o, i) => {
          const input = el('input', { type: 'radio', name: `pf-${id}`, value: i, checked: s.index === i });
          const row = el('label', { class: 'pf-option' }, input, el('span', {}, o.label));
          group.append(row);
          if (o.other) {
            const box = otherInput(c, () => session.get(id).other, (v) => { session.get(id).other = v; }, s.index === i);
            otherBoxes.push(box);
            group.append(box);
          }
          input.addEventListener('change', () => {
            session.get(id).index = i;
            otherBoxes.forEach((b) => { b.hidden = !o.other; if (o.other) b.focus(); });
            changed(id);
          });
        });
        wrap.append(group);
        break;
      }
      case 'checkboxes': {
        const s = session.get(id);
        const group = el('div', { class: 'pf-options', role: 'group', ...labelled, ...described });
        c.options.forEach((o, i) => {
          const input = el('input', { type: 'checkbox', value: i, checked: s.indexes.includes(i) });
          group.append(el('label', { class: 'pf-option' }, input, el('span', {}, o.label)));
          let box = null;
          if (o.other) {
            box = otherInput(c, () => session.get(id).other, (v) => { session.get(id).other = v; }, s.indexes.includes(i));
            group.append(box);
          }
          input.addEventListener('change', () => {
            const st = session.get(id);
            if (input.checked) { if (!st.indexes.includes(i)) st.indexes.push(i); } else st.indexes = st.indexes.filter((x) => x !== i);
            if (box) { box.hidden = !input.checked; if (input.checked) box.focus(); }
            changed(id);
          });
        });
        wrap.append(group);
        break;
      }
      case 'dropdown': {
        const s = session.get(id);
        const select = el('select', { id: `pf-${id}`, ...labelled, ...described });
        select.append(el('option', { value: '', disabled: true, selected: s.index === null }, def.placeholder || 'Select…'));
        c.options.forEach((o, i) => select.append(el('option', { value: i, selected: s.index === i }, o.label)));
        const box = otherInput(c, () => session.get(id).other, (v) => { session.get(id).other = v; },
          s.index !== null && c.options[s.index].other);
        select.addEventListener('change', () => {
          const i = select.value === '' ? null : Number(select.value);
          session.get(id).index = i;
          const isOther = i !== null && c.options[i].other;
          box.hidden = !isOther;
          if (isOther) box.focus();
          changed(id);
        });
        wrap.append(select, box);
        break;
      }
      case 'file': {
        const list = el('ul', { class: 'pf-files' });
        const showFiles = () => {
          list.replaceChildren(...session.get(id).map((f) => el('li', {}, `${f.name} (${(f.size / 1000).toFixed(f.size < 100000 ? 1 : 0)} KB)`)));
        };
        const maxFiles = rules.max_files ?? 1;
        const input = el('input', {
          type: 'file', id: `pf-${id}`, multiple: maxFiles > 1,
          accept: rules.accept ? rules.accept.split(',').map((x) => `.${x.trim().replace(/^\./, '')}`).join(',') : false,
          ...labelled, ...described,
        });
        input.addEventListener('change', () => {
          session.set(id, [...input.files].map((f) => ({ name: f.name, size: f.size, type: f.type })));
          showFiles();
          changed(id);
        });
        showFiles();
        wrap.append(input, list);
        break;
      }
      default: break;
    }
    wrap.append(err);
    return wrap;
  }

  // ---- page ------------------------------------------------------------------

  function renderPage() {
    errorSlots = new Map();
    container.replaceChildren();
    const page = session.currentPage;
    const form = el('form', { class: 'pf-form', novalidate: true, 'data-page': page.id });
    form.addEventListener('submit', (e) => { e.preventDefault(); go(); });

    let mdCount = 0;
    for (const section of page.sections) {
      const sec = el('section', { class: 'pf-section', 'data-section': section.id });
      const comps = section.components;
      comps.forEach((comp, i) => {
        if (comp.type === 'markdown') {
          const next = comps[i + 1];
          const titleId = next && next.isControl ? `pf-title-${next.id}` : (comp.def.id ? `pf-md-${comp.def.id}` : `pf-md-${page.index}-${mdCount++}`);
          const div = el('div', { class: 'pf-markdown', id: titleId });
          div.innerHTML = renderMarkdown(comp.def.text);
          sec.append(div);
        } else {
          const prev = comps[i - 1];
          const titleId = prev && prev.type === 'markdown' ? `pf-title-${comp.id}` : null;
          sec.append(buildControl(comp, titleId));
        }
      });
      form.append(sec);
    }

    const actions = el('div', { class: 'pf-actions' });
    if (!session.isFirstPage) {
      actions.append(el('button', {
        type: 'button', class: 'pf-btn pf-secondary',
        onclick: () => { session.back(); renderPage(); if (onChange) onChange(); if (onNavigate) onNavigate(); },
      }, 'Back'));
    }
    actions.append(el('button', { type: 'submit', class: 'pf-btn pf-primary' }, page.def.action.label));
    form.append(actions);
    container.append(form);
  }

  function go() {
    const result = session.advance();
    if (result.errors) {
      let first = null;
      for (const [id, message] of Object.entries(result.errors)) {
        setError(id, message);
        if (!first) first = id;
      }
      // Focus the first control with a problem, in page order.
      const firstEl = [...container.querySelectorAll('.pf-control')].find((c) => {
        const e = c.querySelector('.pf-error');
        return e && !e.hidden;
      });
      if (firstEl) {
        const focusable = firstEl.querySelector('input, select, textarea');
        if (focusable) focusable.focus();
        if (firstEl.scrollIntoView) firstEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
      return;
    }
    if (result.done) {
      if (onSubmit) onSubmit(session);
      return;
    }
    renderPage();
    if (onChange) onChange();
    if (onNavigate) onNavigate();
  }

  renderPage();
  return { render: renderPage, go };
}
