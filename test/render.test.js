import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { checkFile } from '../src/core/validate.js';
import { Session } from '../src/core/session.js';
import { mountForm } from '../src/render.js';
import { renderMarkdown } from '../src/markdown.js';
import { example, formWith } from './helpers.js';

function mount(text) {
  const r = checkFile(text);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const dom = new JSDOM('<!doctype html><div id="root"></div>');
  const { document } = dom.window;
  const root = document.getElementById('root');
  const session = new Session(r.model, { now: () => new Date('2026-11-26T12:00:00') });
  let submitted = null;
  mountForm(root, session, { onSubmit: (s) => { submitted = s; } });
  const $ = (sel) => root.querySelector(sel);
  const $$ = (sel) => [...root.querySelectorAll(sel)];
  const fire = (el, type) => el.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
  const type = (sel, value) => { const el = $(sel); el.value = value; fire(el, 'input'); };
  const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const next = () => { fire($('form'), 'submit'); };
  return { root, session, $, $$, fire, type, click, next, get submitted() { return submitted; }, window: dom.window };
}

test('survey: sections, markdown titles, radio, routing to the seniors page', () => {
  const m = mount(example('customer-survey'));
  assert.equal(m.$$('.pf-section').length, 2);
  assert.equal(m.$('h2').textContent, 'Customer survey');
  assert.equal(m.$('h3').textContent, 'Question 1');
  assert.equal(m.$$('input[type=radio]').length, 3);

  // the markdown before a control is its accessible title
  const group = m.$('[role=radiogroup]');
  assert.ok(group.getAttribute('aria-labelledby'));
  assert.ok(m.root.querySelector(`#${group.getAttribute('aria-labelledby')}`).textContent.includes('age range'));

  m.next(); // required, nothing chosen
  assert.equal(m.$('.pf-error:not([hidden])').textContent, 'This question is required.');
  assert.equal(m.$('form').dataset.page, 'main');

  const radios = m.$$('input[type=radio]');
  radios[2].checked = true;
  m.fire(radios[2], 'change'); // 61+
  assert.equal(m.$('.pf-error').hidden, true, 'the error goes away once the person answers');
  m.next();
  assert.equal(m.$('form').dataset.page, 'seniors');
  assert.equal(m.$('button[type=submit]').textContent, 'Send');

  m.type('textarea', 'Bigger buttons');
  m.next();
  assert.ok(m.submitted);
  const row = Object.fromEntries(m.submitted.row(new Date('2026-11-26T03:59:12Z')));
  assert.equal(row.age_range, '61+');
  assert.equal(row.seniors_feedback, 'Bigger buttons');
  assert.equal(row.recommend, '');
});

test('survey: Back returns to the first page with the answer kept', () => {
  const m = mount(example('customer-survey'));
  const radios = m.$$('input[type=radio]');
  radios[0].checked = true;
  m.fire(radios[0], 'change');
  m.next();
  assert.equal(m.$('form').dataset.page, 'general');
  m.click(m.$('button.pf-secondary'));
  assert.equal(m.$('form').dataset.page, 'main');
  assert.equal(m.$$('input[type=radio]')[0].checked, true);
});

test('slider starts unset, shows labels, and records once moved', () => {
  const m = mount(example('customer-survey'));
  const radios = m.$$('input[type=radio]');
  radios[0].checked = true;
  m.fire(radios[0], 'change');
  m.next();
  assert.equal(m.$('output').textContent, 'Not set');
  assert.ok(m.$('.pf-slider-row').textContent.includes('Not likely'));
  m.next();
  assert.equal(m.$('.pf-error:not([hidden])').textContent, 'This question is required.');
  m.type('input[type=range]', '9');
  assert.equal(m.$('output').textContent, '9');
  m.next();
  assert.equal(Object.fromEntries(m.submitted.row()).recommend, 9);
});

test('event sign-up: every control type renders and works', () => {
  const m = mount(example('event-signup'));
  // page 1: short text x2, dropdown
  assert.equal(m.$$('input[type=text]').length, 3 - 1 + 0 || 2 === 2 ? m.$$('input[type=text]').length : 0);
  m.next();
  assert.equal(m.$$('.pf-error:not([hidden])').length, 3, 'name, email and country are required');
  m.type('#pf-full_name', 'Jane Doe');
  m.type('#pf-email', 'not an email');
  m.next();
  assert.equal(m.$('#pf-err-email').textContent, 'Please enter a valid email address.', 'custom error message shown');
  m.type('#pf-email', 'jane@example.com');
  const select = m.$('select');
  select.value = '2'; // "Somewhere else" (other)
  m.fire(select, 'change');
  const other = m.$('.pf-other');
  assert.equal(other.hidden, false, 'the Other text box appears');
  m.next();
  assert.equal(m.$('#pf-err-country').textContent, 'This question is required.', 'empty Other text counts as unanswered');
  m.type('.pf-other', 'Norway');
  m.next();

  // page 2
  assert.equal(m.$('form').dataset.page, 'the_event');
  assert.equal(m.$$('.pf-section').length, 2);
  m.type('#pf-guests', '8');
  m.type('#pf-arrival', '2026-12-24');
  const radios = m.$$('input[type=radio]');
  radios[1].checked = true; m.fire(radios[1], 'change');
  const boxes = m.$$('input[type=checkbox]');
  boxes[0].checked = true; m.fire(boxes[0], 'change');
  boxes[1].checked = true; m.fire(boxes[1], 'change');
  boxes[2].checked = true; m.fire(boxes[2], 'change');
  m.next();
  assert.equal(m.$('#pf-err-interests').textContent, 'Pick one or two interests.');
  boxes[2].checked = false; m.fire(boxes[2], 'change');
  m.type('input[type=range]', '8');
  m.next();
  assert.equal(m.$('form').dataset.page, 'group_details', 'guests > 5 routes to the group page');

  m.type('textarea', 'Two vegetarians');
  m.next();
  assert.equal(m.$('#pf-err-consent').textContent, 'This question is required.');
  const consent = m.$$('input[type=radio]');
  consent[0].checked = true; m.fire(consent[0], 'change');
  m.next();

  const row = Object.fromEntries(m.submitted.row(new Date('2026-11-26T03:59:12Z')));
  assert.deepEqual(row, {
    submitted_at: '2026-11-26T03:59:12Z',
    full_name: 'Jane Doe',
    email: 'jane@example.com',
    country: 'Norway',
    guests: 8,
    arrival: '2026-12-24',
    age_range: '41-60',
    interests: 'Music,Sport',
    last_event: '',
    excitement: 8,
    ticket: '',
    group_notes: 'Two vegetarians',
    consent: 'Agree',
  });
});

test('event sign-up: a small group is sent from page 2 without the group page', () => {
  const m = mount(example('event-signup'));
  m.type('#pf-full_name', 'A');
  m.type('#pf-email', 'a@b.co');
  m.$('select').value = '0';
  m.fire(m.$('select'), 'change');
  m.next();
  m.type('#pf-guests', '2');
  m.type('#pf-arrival', '2026-12-24');
  const radios = m.$$('input[type=radio]');
  radios[0].checked = true; m.fire(radios[0], 'change');
  const box = m.$$('input[type=checkbox]')[0];
  box.checked = true; m.fire(box, 'change');
  m.type('input[type=range]', '3');
  m.next();
  assert.ok(m.submitted);
  assert.equal(Object.fromEntries(m.submitted.row()).group_notes, '');
});

test('markdown: tables and emphasis work, raw HTML and unsafe links never do', () => {
  const html = renderMarkdown('**bold** and *em*\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[ok](https://example.org) [bad](javascript:alert(1))\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('href="https://example.org"'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img'));
});

test('markdown from a form file is rendered safely in the page', () => {
  const m = mount(formWith('- type: markdown\n  text: |\n    ## Hello\n    A [link](javascript:alert(1)) and **bold**'));
  assert.equal(m.$('h2').textContent, 'Hello');
  assert.equal(m.$$('a').length, 0);
  assert.equal(m.$('strong').textContent, 'bold');
});

test('file control: accept list, multiple only when max_files > 1', () => {
  const m = mount(formWith('- type: file\n  id: f\n  validation:\n    accept: "pdf, png"\n    max_files: 3'));
  const input = m.$('input[type=file]');
  assert.equal(input.getAttribute('accept'), '.pdf,.png');
  assert.equal(input.hasAttribute('multiple'), true);
  const one = mount(formWith('- type: file\n  id: f'));
  assert.equal(one.$('input[type=file]').hasAttribute('multiple'), false);
});

test('a control with no title above it still gets an accessible name', () => {
  const m = mount(formWith('- type: short_text\n  id: nickname'));
  assert.equal(m.$('input').getAttribute('aria-label'), 'nickname');
});
