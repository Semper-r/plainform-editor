import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFile } from '../src/core/validate.js';
import { Session } from '../src/core/session.js';
import { example, formWith } from './helpers.js';

const FIXED = new Date('2026-11-26T03:59:12.345Z');
const session = (text) => {
  const r = checkFile(text);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  return new Session(r.model, { now: () => new Date('2026-11-26T12:00:00') });
};
const survey = () => session(example('customer-survey'));
const signup = () => session(example('event-signup'));
const cols = (s) => Object.fromEntries(s.row(FIXED));

test('routing: the first matching rule wins and the fallback catches the rest', () => {
  const a = survey();
  a.set('age_range', { index: 2, other: '' }); // 61+
  assert.deepEqual(a.advance(), { page: 1 });
  assert.equal(a.currentPage.id, 'seniors');

  const b = survey();
  b.set('age_range', { index: 0, other: '' }); // 18-40
  assert.deepEqual(b.advance(), { page: 2 });
  assert.equal(b.currentPage.id, 'general');
});

test('a required question blocks the page until answered', () => {
  const s = survey();
  const r = s.advance();
  assert.deepEqual(Object.keys(r.errors), ['age_range']);
  assert.equal(s.currentPage.id, 'main');
});

test('submit: true ends the form; the last page sends when go_to is left out', () => {
  const s = signup();
  fillPage1(s);
  assert.deepEqual(s.advance(), { page: 1 });
  fillPage2(s, { guests: '2' });
  assert.deepEqual(s.advance(), { done: true }); // guests 2: submit rule
});

test('routing to a later page, then sending from the last page', () => {
  const s = signup();
  fillPage1(s);
  s.advance();
  fillPage2(s, { guests: '8' });
  assert.deepEqual(s.advance(), { page: 2 });
  assert.equal(s.currentPage.id, 'group_details');
  assert.deepEqual(Object.keys(s.advance().errors), ['consent']); // radio is required
  s.set('consent', { index: 1, other: '' });
  assert.deepEqual(s.advance(), { done: true });
});

test('terms first: Disagree sends the form with almost nothing recorded', () => {
  const text = `plainform: 1.0
form:
  id: terms_form
  title: T
  page:
    - page_id: terms
      section:
        - section_id: s
          component:
            - type: radio
              id: consent
              options:
                - Agree
                - Disagree
              validation:
                required: true
      action:
        label: Next
        go_to:
          - when: consent = "Disagree"
            submit: true
          - page_id: details
    - page_id: details
      section:
        - section_id: d
          component:
            - type: short_text
              id: name
      action:
        label: Send
`;
  const s = session(text);
  s.set('consent', { index: 1, other: '' });
  assert.deepEqual(s.advance(), { done: true });
  assert.deepEqual(Object.entries(cols(s)), [['submitted_at', '2026-11-26T03:59:12Z'], ['consent', 'Disagree'], ['name', '']]);
  const t = session(text);
  t.set('consent', { index: 0, other: '' });
  assert.deepEqual(t.advance(), { page: 1 });
});

test('no matching rule and no fallback advances to the next page', () => {
  const s = survey();
  // seniors page has no go_to: it sends. The first page has a fallback; remove it:
  const text = example('customer-survey').replace('          - page_id: general\n', '');
  const t = session(text);
  t.set('age_range', { index: 0, other: '' });
  assert.deepEqual(t.advance(), { page: 1 });
  assert.equal(s.currentPage.id, 'main');
});

test('going back removes the page from the path and from the results', () => {
  const s = survey();
  s.set('age_range', { index: 2, other: '' });
  s.advance();
  s.set('seniors_feedback', 'Bigger buttons');
  assert.equal(cols(s).seniors_feedback, 'Bigger buttons');
  s.back();
  assert.equal(s.currentPage.id, 'main');
  assert.equal(cols(s).seniors_feedback, ''); // page no longer reached
});

// -- results row --------------------------------------------------------------------------------

function fillPage1(s) {
  s.set('full_name', 'Jane Doe');
  s.set('email', 'jane@example.com');
  s.set('country', { index: 1, other: '' });
}
function fillPage2(s, { guests = '2' } = {}) {
  s.set('guests', guests);
  s.set('arrival', '2026-12-24');
  s.set('age_range', { index: 1, other: '' });
  s.set('interests', { indexes: [0, 2], other: '' });
  s.set('last_event', { index: 1, other: '' });
  s.set('excitement', 7);
}

test('results row: submitted_at first, then one column per control in file order', () => {
  const s = signup();
  fillPage1(s);
  s.advance();
  fillPage2(s);
  s.advance();
  const row = s.row(FIXED);
  assert.deepEqual(row.map(([k]) => k), [
    'submitted_at', 'full_name', 'email', 'country', 'guests', 'arrival', 'age_range',
    'interests', 'last_event', 'excitement', 'ticket', 'group_notes', 'consent']);
  const c = Object.fromEntries(row);
  assert.equal(c.submitted_at, '2026-11-26T03:59:12Z');
  assert.equal(c.full_name, 'Jane Doe');
  assert.equal(c.country, 'Spain');
  assert.equal(c.guests, 2);               // a number
  assert.equal(c.arrival, '2026-12-24');   // a real date
  assert.equal(c.age_range, '41-60');
  assert.equal(c.interests, 'Music,Travel'); // one cell, comma-joined
  assert.equal(c.last_event, 0.5);         // the recorded value, not the label
  assert.equal(c.excitement, 7);
  assert.equal(c.ticket, '');              // not answered
  assert.equal(c.group_notes, '');         // page never reached
  assert.equal(c.consent, '');
});

test('results: an Other answer records the typed text', () => {
  const s = signup();
  s.set('country', { index: 2, other: 'Norway' });
  assert.equal(cols(s).country, 'Norway');
  s.set('country', { index: 2, other: '   ' });
  assert.equal(cols(s).country, '');
});

test('results: checkboxes with an Other option join typed text too', () => {
  const s = session(formWith('- type: checkboxes\n  id: c\n  options:\n    - A\n    - B\n    - label: Else\n      other: true'));
  s.set('c', { indexes: [2, 0], other: 'my thing' });
  assert.equal(cols(s).c, 'A,my thing');
});

test('results: csv quotes cells that need it', () => {
  const s = session(formWith('- type: short_text\n  id: a\n- type: long_text\n  id: b'));
  s.set('a', 'plain');
  s.set('b', 'says "hi", twice\nand a new line');
  assert.equal(s.csv(FIXED), 'submitted_at,a,b\n2026-11-26T03:59:12Z,plain,"says ""hi"", twice\nand a new line"\n');
});

test('results: text that looks like a date or number stays text', () => {
  const s = signup();
  s.set('age_range', { index: 0, other: '' });
  assert.equal(typeof cols(s).age_range, 'string');
});

// -- checking answers ---------------------------------------------------------------------------

const one = (control, setup) => {
  const s = session(formWith(control));
  setup(s);
  return s.validatePage();
};

test('text rules and one custom message', () => {
  const c = '- type: short_text\n  id: e\n  validation:\n    required: true\n    format: email\n    error_message: Please use a real address.';
  assert.deepEqual(one(c, () => {}), { e: 'Please use a real address.' });
  assert.deepEqual(one(c, (s) => s.set('e', 'nope')), { e: 'Please use a real address.' });
  assert.deepEqual(one(c, (s) => s.set('e', 'a@b.co')), {});
});

test('text: length, pattern and formats', () => {
  const c = (rules) => `- type: short_text\n  id: x\n  validation:\n${rules}`;
  assert.ok(one(c('    min_length: 3'), (s) => s.set('x', 'ab')).x);
  assert.ok(one(c('    max_length: 3'), (s) => s.set('x', 'abcd')).x);
  assert.deepEqual(one(c('    min_length: 3'), () => {}), {}); // optional and empty: fine
  assert.ok(one(c('    pattern: "^[A-Z]+$"'), (s) => s.set('x', 'abc')).x);
  assert.deepEqual(one(c('    pattern: "^[A-Z]+$"'), (s) => s.set('x', 'ABC')), {});
  assert.deepEqual(one(c('    format: url'), (s) => s.set('x', 'https://example.org/a')), {});
  assert.ok(one(c('    format: url'), (s) => s.set('x', 'example.org')).x);
  assert.deepEqual(one(c('    format: phone'), (s) => s.set('x', '+41 44 123 45 67')), {});
  assert.ok(one(c('    format: phone'), (s) => s.set('x', 'call me')).x);
});

test('number: min, max, integer', () => {
  const c = '- type: number\n  id: n\n  validation:\n    min: 1\n    max: 10\n    integer: true';
  assert.ok(one(c, (s) => s.set('n', '0')).n);
  assert.ok(one(c, (s) => s.set('n', '11')).n);
  assert.ok(one(c, (s) => s.set('n', '2.5')).n);
  assert.deepEqual(one(c, (s) => s.set('n', '10')), {});
  assert.deepEqual(one(c, () => {}), {});
});

test('date: min and max, with today', () => {
  const c = '- type: date\n  id: d\n  validation:\n    min: today\n    max: 2027-06-30';
  assert.ok(one(c, (s) => s.set('d', '2026-11-25')).d); // yesterday
  assert.deepEqual(one(c, (s) => s.set('d', '2026-11-26')), {}); // today is allowed
  assert.ok(one(c, (s) => s.set('d', '2027-07-01')).d);
});

test('checkboxes: required, min_selected, max_selected', () => {
  const c = '- type: checkboxes\n  id: c\n  options:\n    - A\n    - B\n    - C\n  validation:\n    min_selected: 1\n    max_selected: 2';
  assert.ok(one(c, () => {}).c);                                  // optional but min_selected 1
  assert.deepEqual(one(c, (s) => s.set('c', { indexes: [0], other: '' })), {});
  assert.ok(one(c, (s) => s.set('c', { indexes: [0, 1, 2], other: '' })).c);
});

test('slider: required needs the handle to be touched', () => {
  const c = '- type: slider\n  id: s\n  from: 1\n  to: 10\n  validation:\n    required: true';
  assert.ok(one(c, () => {}).s);
  assert.deepEqual(one(c, (s) => s.set('s', 1)), {});
});

test('file: type, size in MB and count', () => {
  const c = '- type: file\n  id: f\n  validation:\n    accept: pdf\n    max_size: 1MB\n    max_files: 1';
  const f = (name, size) => ({ name, size, type: '' });
  assert.deepEqual(one(c, (s) => s.set('f', [f('a.pdf', 900_000)])), {});
  assert.ok(one(c, (s) => s.set('f', [f('a.png', 10)])).f);
  assert.ok(one(c, (s) => s.set('f', [f('a.pdf', 1_100_000)])).f);
  assert.ok(one(c, (s) => s.set('f', [f('a.pdf', 1), f('b.pdf', 1)])).f);
  assert.deepEqual(one(c, () => {}), {});
});

test('required: radio, dropdown, long text', () => {
  assert.ok(one('- type: radio\n  id: r\n  options:\n    - A\n    - B\n  validation:\n    required: true', () => {}).r);
  assert.ok(one('- type: dropdown\n  id: r\n  options:\n    - A\n    - B\n  validation:\n    required: true', () => {}).r);
  assert.ok(one('- type: long_text\n  id: r\n  validation:\n    required: true', (s) => s.set('r', '   ')).r);
});

test('defaults pre-fill text, number and date', () => {
  const s = session(formWith('- type: short_text\n  id: a\n  default: hello\n- type: number\n  id: b\n  default: 3\n- type: date\n  id: c\n  default: today'));
  assert.equal(cols(s).a, 'hello');
  assert.equal(cols(s).b, 3);
  assert.equal(cols(s).c, '2026-11-26');
});
