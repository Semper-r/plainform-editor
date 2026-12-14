import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFile } from '../src/core/validate.js';
import { example, formWith, messages } from './helpers.js';

const has = (result, fragment, level = 'error') =>
  assert.ok(messages(result, level).some((m) => m.includes(fragment)),
    `expected a ${level} containing "${fragment}", got:\n${JSON.stringify(result.issues.map((i) => `${i.line}: ${i.message}`), null, 1)}`);
const clean = (result) =>
  assert.deepEqual(result.issues, [], JSON.stringify(result.issues));

test('both example files are valid with no warnings', () => {
  clean(checkFile(example('customer-survey')));
  clean(checkFile(example('event-signup')));
});

// -- file level ---------------------------------------------------------------

test('the first line must be plainform: 1.0', () => {
  const ok = example('customer-survey');
  has(checkFile(ok.replace('plainform: 1.0\n\n', '')), 'must be "plainform: 1.0"');
  has(checkFile(ok.replace('plainform: 1.0', 'plainform: 2.0')), 'reads Plainform 1.x');
  has(checkFile(ok.replace('plainform: 1.0', 'plainform: banana')), 'not a version number');
  has(checkFile(ok.replace('plainform: 1.0', 'plainform: 1.3')), 'newer features', 'warning');
  has(checkFile(`form:\n${ok.split('form:\n')[1]}\nplainform: 1.0\n`), 'must be the first key');
});

test('a file without form: is rejected', () => {
  has(checkFile('plainform: 1.0\nthing: 1\n'), 'needs a "form:" key');
  has(checkFile('plainform: 1.0\nthing: 1\n'), 'Unknown key "thing"');
});

test('plain YAML mistakes are reported with a line number', () => {
  const r = checkFile('plainform: 1.0\nform:\n  id: a: b\n');
  assert.equal(r.ok, false);
  assert.ok(r.issues[0].line >= 1);
});

test('a repeated list key is explained', () => {
  const text = example('customer-survey').replace(
    '        - section_id: about_you',
    '      section:\n        - section_id: about_you');
  has(checkFile(text), 'appears twice');
});

test('tabs for indentation are explained', () => {
  has(checkFile('plainform: 1.0\nform:\n\tid: a\n'), 'tab');
});

// -- structure ------------------------------------------------------------------------

test('form needs id, title and at least one page', () => {
  const base = 'plainform: 1.0\nform:\n';
  has(checkFile(`${base}  title: T\n  page: []\n`), 'needs an "id"');
  has(checkFile(`${base}  id: a\n  page: []\n`), 'needs a "title"');
  has(checkFile(`${base}  id: a\n  title: T\n`), 'at least one page');
});

test('every item announces itself with its first key', () => {
  const ok = example('customer-survey');
  has(checkFile(ok.replace('    - page_id: main\n\n      section:', '    - section:')), 'must start with "page_id:"');
  has(checkFile(ok.replace('        - section_id: intro\n\n          component:', '        - component:')), 'must start with "section_id:"');
  has(checkFile(ok.replace('            - type: markdown\n              text: |\n                ## Customer survey', '            - text: x\n              type: markdown\n              xx: |\n                ## Customer survey')), 'must start with "type:"');
});

test('plural list keys get a helpful hint', () => {
  has(checkFile(example('customer-survey').replace('      section:\n        - section_id: intro', '      sections:\n        - section_id: intro')), 'Use the singular "section"');
});

test('minimum rules: page, section and component lists cannot be empty', () => {
  const r = checkFile('plainform: 1.0\nform:\n  id: a\n  title: T\n  page:\n    - page_id: p\n      section: []\n      action:\n        label: Send\n');
  has(r, 'at least one section');
  const r2 = checkFile('plainform: 1.0\nform:\n  id: a\n  title: T\n  page:\n    - page_id: p\n      section:\n        - section_id: s\n          component: []\n      action:\n        label: Send\n');
  has(r2, 'at least one component');
});

test('the action is required and comes last', () => {
  const ok = example('customer-survey');
  has(checkFile(ok.replace(/      action:\n        label: Send\n(        go_to:\n          - submit: true\n)?/g, '')), 'needs an "action:"');
  const r = checkFile('plainform: 1.0\nform:\n  id: a\n  title: T\n  page:\n    - page_id: p\n      action:\n        label: Send\n      section:\n        - section_id: s\n          component:\n            - type: markdown\n              text: |\n                hi\n');
  has(r, 'must come last');
});

// -- ids -----------------------------------------------------------------------------------

test('ids are unique across the whole file and well formed', () => {
  const dup = formWith('- type: short_text\n  id: a\n- type: short_text\n  id: a');
  has(checkFile(dup), 'already used');
  const clash = formWith('- type: short_text\n  id: p1');
  has(checkFile(clash), 'already used');
  has(checkFile(formWith('- type: short_text\n  id: has space')), 'letters, digits and underscores');
  has(checkFile(formWith('- type: short_text\n  id: and')), 'word used in conditions');
  has(checkFile(formWith('- type: short_text\n  id: MyName')), 'lowercase with underscores', 'warning');
});

test('controls need an id, markdown may omit it', () => {
  has(checkFile(formWith('- type: short_text')), 'needs an "id"');
  clean(checkFile(formWith('- type: markdown\n  text: |\n    hello')));
  has(checkFile(formWith('- type: markdown\n  id: intro\n  text: |\n    hello\n- type: short_text\n  id: intro')), 'already used');
});

// -- components -----------------------------------------------------------------------------

test('unknown component types and keys', () => {
  has(checkFile(formWith('- type: banana\n  id: a')), 'Unknown component type');
  has(checkFile(formWith('- type: short_text\n  id: a\n  label: Name')), 'no "label"');
  has(checkFile(formWith('- type: long_text\n  id: a\n  lines: 4')), 'Unknown key "lines"');
  has(checkFile(formWith('- type: radio\n  id: a\n  default: x\n  options:\n    - x\n    - y')), 'Unknown key "default"');
});

test('markdown text rules', () => {
  has(checkFile(formWith('- type: markdown')), 'needs "text:"');
  has(checkFile(formWith('- type: markdown\n  text: Hello')), 'always written with "text: |"');
  // "###" after a space starts a YAML comment, so the text silently disappears: this must be an error
  has(checkFile(formWith('- type: markdown\n  text: ### Title')), 'must be text');
  has(checkFile(formWith('- type: markdown\n  text: 5')), 'must be text');
});

test('markdown text is plain markdown: raw HTML is an error', () => {
  has(checkFile(formWith('- type: markdown\n  text: |\n    <b>bold</b>')), 'Raw HTML is not allowed');
  has(checkFile(formWith('- type: markdown\n  text: |\n    <script>x</script>')), 'Raw HTML is not allowed');
  clean(checkFile(formWith('- type: markdown\n  text: |\n    if a < b and c > d then **bold**')));
});

test('validation must be the last key of a component', () => {
  has(checkFile(formWith('- type: short_text\n  id: a\n  validation:\n    required: true\n  placeholder: hi')), 'must be the last key');
});

test('markdown has no validation', () => {
  has(checkFile(formWith('- type: markdown\n  text: |\n    hi\n  validation:\n    required: true')), 'Unknown key "validation"');
});

// -- validation rules ---------------------------------------------------------------------------

test('text validation rules', () => {
  clean(checkFile(formWith('- type: short_text\n  id: a\n  validation:\n    required: true\n    min_length: 2\n    max_length: 5\n    format: email\n    pattern: "^a"\n    error_message: Nope.')));
  has(checkFile(formWith('- type: short_text\n  id: a\n  validation:\n    format: zip')), 'Unknown format');
  has(checkFile(formWith('- type: short_text\n  id: a\n  validation:\n    pattern: "("')), 'not a valid regular expression');
  has(checkFile(formWith('- type: short_text\n  id: a\n  validation:\n    min_length: 9\n    max_length: 3')), 'larger than');
  has(checkFile(formWith('- type: short_text\n  id: a\n  validation:\n    min: 1')), 'not available on a short_text');
});

test('only one error_message per validation block, and it must be text', () => {
  has(checkFile(formWith('- type: short_text\n  id: a\n  validation:\n    error_message: 5')), 'must be text');
});

test('number and date rules', () => {
  clean(checkFile(formWith('- type: number\n  id: n\n  validation:\n    min: 1\n    max: 5\n    integer: true\n- type: date\n  id: d\n  validation:\n    min: today\n    max: 2027-01-01')));
  has(checkFile(formWith('- type: number\n  id: n\n  validation:\n    min: 5\n    max: 1')), '"min" is larger');
  has(checkFile(formWith('- type: number\n  id: n\n  default: abc')), 'must be a number');
  has(checkFile(formWith('- type: date\n  id: d\n  validation:\n    min: soon')), 'like 2026-12-31');
  has(checkFile(formWith('- type: date\n  id: d\n  validation:\n    min: 2026-02-31')), 'like 2026-12-31');
});

test('slider', () => {
  clean(checkFile(formWith('- type: slider\n  id: s\n  from: 1\n  to: 10\n  step: 3\n  from_label: Low\n  to_label: High')));
  has(checkFile(formWith('- type: slider\n  id: s\n  from: 1')), 'needs "to:"');
  has(checkFile(formWith('- type: slider\n  id: s\n  from: 5\n  to: 5')), 'larger than "from"');
  has(checkFile(formWith('- type: slider\n  id: s\n  from: 1\n  to: 3\n  step: 0')), 'larger than 0');
  has(checkFile(formWith('- type: slider\n  id: s\n  from: 1\n  to: 3\n  scale: 5')), 'Unknown key "scale"');
});

test('file limits use megabytes', () => {
  clean(checkFile(formWith('- type: file\n  id: f\n  validation:\n    accept: pdf\n    max_size: 5MB\n    max_files: 2')));
  has(checkFile(formWith('- type: file\n  id: f\n  validation:\n    max_size: 5GB')), 'megabytes');
  has(checkFile(formWith('- type: file\n  id: f\n  validation:\n    max_files: 0')), 'whole number');
});

// -- options ---------------------------------------------------------------------------------------

test('options: plain, label/value and other', () => {
  clean(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - Under 18\n    - label: Happy\n      value: 0.7\n    - label: Other\n      other: true')));
});

test('options: problems', () => {
  has(checkFile(formWith('- type: radio\n  id: r')), 'needs "options:"');
  has(checkFile(formWith('- type: radio\n  id: r\n  options: []')), 'at least one choice');
  has(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - value: 1')), 'needs a "label"');
  has(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - Not sure: ask me')), 'needs a "label"');
  has(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - yes\n    - true')), 'bare true/false');
  has(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - label: A\n      value: true\n    - B')), 'must be text or a number');
  has(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - A\n    - a')), 'appears twice');
  has(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - label: A\n      value: x\n    - label: B\n      value: X')), 'same value');
  has(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - label: A\n      other: true\n    - label: B\n      other: true')), 'only one "other"');
  has(checkFile(formWith('- type: radio\n  id: r\n  options:\n    - label: A\n      other: true\n      value: x')), 'not used on an "other"');
});

test('a single option is allowed but warns', () => {
  const r = checkFile(formWith('- type: checkboxes\n  id: c\n  options:\n    - Only one'));
  assert.equal(r.ok, true);
  has(r, 'only one option', 'warning');
});

test('checkboxes: a comma in a recorded value warns, min/max_selected', () => {
  has(checkFile(formWith('- type: checkboxes\n  id: c\n  options:\n    - A\n    - "Paris, France"')), 'comma', 'warning');
  has(checkFile(formWith('- type: checkboxes\n  id: c\n  options:\n    - A\n    - B\n  validation:\n    min_selected: 3')), 'only 2 options');
  has(checkFile(formWith('- type: checkboxes\n  id: c\n  options:\n    - A\n    - B\n  validation:\n    min_selected: 2\n    max_selected: 1')), 'larger than');
  has(checkFile(formWith('- type: radio\n  id: c\n  options:\n    - A\n    - B\n  validation:\n    min_selected: 1')), 'not available on a radio');
});

test('dropdown placeholder', () => {
  clean(checkFile(formWith('- type: dropdown\n  id: d\n  placeholder: Pick\n  options:\n    - A\n    - B')));
  has(checkFile(formWith('- type: radio\n  id: d\n  placeholder: Pick\n  options:\n    - A\n    - B')), 'Unknown key "placeholder"');
});

// -- routing ---------------------------------------------------------------------------------------------

const survey = (goTo) => example('customer-survey').replace(
  '        go_to:\n          - when: age_range = "61+"\n            page_id: seniors\n          - page_id: general\n', goTo);

test('go_to: valid rules', () => {
  clean(checkFile(survey('        go_to:\n          - when: age_range = "61+"\n            submit: true\n          - page_id: general\n')));
});

test('go_to: each rule has exactly one destination', () => {
  has(checkFile(survey('        go_to:\n          - when: age_range = "61+"\n            page_id: seniors\n            submit: true\n')), 'exactly one destination');
  has(checkFile(survey('        go_to:\n          - when: age_range = "61+"\n')), 'needs a destination');
  has(checkFile(survey('        go_to:\n          - submit: false\n')), 'can only be "true"');
});

test('go_to: pages must exist and can only lead forward', () => {
  has(checkFile(survey('        go_to:\n          - page_id: nowhere\n')), 'no page with the page_id "nowhere"');
  has(checkFile(survey('        go_to:\n          - page_id: main\n')), 'back to the page it is on');
  const back = example('customer-survey').replace(
    '        go_to:\n          - submit: true\n\n    - page_id: general',
    '        go_to:\n          - page_id: main\n\n    - page_id: general');
  has(checkFile(back), 'only lead to a later page');
});

test('go_to: fallback rule position', () => {
  has(checkFile(survey('        go_to:\n          - page_id: general\n          - when: age_range = "61+"\n            page_id: seniors\n')), 'can never be reached', 'warning');
  has(checkFile(survey('        go_to:\n          - page_id: seniors\n          - page_id: general\n')), 'Only one is useful');
});

test('conditions: unknown ids, bad syntax, wrong types', () => {
  const when = (c) => survey(`        go_to:\n          - when: ${c}\n            page_id: general\n`);
  has(checkFile(when('agerange = "61+"')), 'no input control has that id');
  has(checkFile(when('age_range = ')), 'cannot be read');
  has(checkFile(when('age_range > "abc"')), 'compares numbers and dates only');
  has(checkFile(when('age_range is other')), 'can never be true');
  clean(checkFile(when('\'age_range = "a: b"\'')));
});

test('conditions: ordering on a text control is an error; unreachable id warns', () => {
  const text = formWith('- type: short_text\n  id: name\n', {
    action: '        label: Next\n        go_to:\n          - when: name > 3\n            page_id: p2\n',
    extra: '    - page_id: p2\n      section:\n        - section_id: s2\n          component:\n            - type: short_text\n              id: later\n      action:\n        label: Send\n',
  });
  has(checkFile(text), 'compares numbers and dates only');
  const later = text.replace('name > 3', 'later = "x"');
  has(checkFile(later), 'asked on a later page', 'warning');
});

test('conditions: a date cannot be compared with a number', () => {
  const text = formWith('- type: date\n  id: arrival\n', {
    action: '        label: Next\n        go_to:\n          - when: arrival > 5\n            page_id: p2\n',
    extra: '    - page_id: p2\n      section:\n        - section_id: s2\n          component:\n            - type: markdown\n              text: |\n                x\n      action:\n        label: Send\n',
  });
  has(checkFile(text), 'cannot compare a date with a number');
});

test('every issue has a line number inside the file', () => {
  const text = example('customer-survey').replace('page_id: seniors', 'page_id: nowhere');
  const r = checkFile(text);
  const lines = text.split('\n').length;
  for (const i of r.issues) assert.ok(i.line >= 1 && i.line <= lines);
  const bad = r.issues.find((i) => i.message.includes('nowhere'));
  assert.equal(text.split('\n')[bad.line - 1].trim(), 'page_id: nowhere');
});
