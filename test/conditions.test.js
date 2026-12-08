import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCondition, evaluate, ConditionError } from '../src/core/conditions.js';

// A tiny answer store: id -> operand
const ctx = (answers, today = '2026-11-26') => ({ get: (id) => answers[id] ?? null, today });
const t = (v) => ({ kind: 'text', v });
const n = (v) => ({ kind: 'number', v });
const d = (v) => ({ kind: 'date', v });
const list = (...v) => ({ kind: 'list', v: v.map(t) });
const ev = (src, answers, today) => evaluate(parseCondition(src), ctx(answers, today));

test('equality compares text ignoring case', () => {
  assert.equal(ev('age_range = "61+"', { age_range: t('61+') }), true);
  assert.equal(ev('answer = "yes"', { answer: t('Yes') }), true);
  assert.equal(ev('answer <> "yes"', { answer: t('No') }), true);
});

test('numbers compare as numbers, so 10 is larger than 9', () => {
  assert.equal(ev('guests > 9', { guests: n(10) }), true);
  assert.equal(ev('guests >= 5', { guests: n(5) }), true);
  assert.equal(ev('guests < 5', { guests: n(5) }), false);
  assert.equal(ev('guests = 5', { guests: n(5) }), true);
  assert.equal(ev('score > 0.5', { score: n(0.7) }), true);
});

test('dates compare as dates, with the keyword today', () => {
  assert.equal(ev('arrival < today', { arrival: d('2026-11-01') }), true);
  assert.equal(ev('arrival < today', { arrival: d('2026-12-01') }), false);
  assert.equal(ev('arrival >= "2026-12-01"', { arrival: d('2026-12-01') }), true);
  assert.equal(ev('end_date > start_date', { end_date: d('2026-12-10'), start_date: d('2026-12-02') }), true);
  assert.equal(ev('arrival = "2026-12-01"', { arrival: d('2026-12-01') }), true);
});

test('two answers can be compared with each other', () => {
  assert.equal(ev('email = email_confirm', { email: t('a@b.c'), email_confirm: t('A@B.C') }), true);
});

test('and, or, not, brackets and their precedence', () => {
  const a = { a: t('x'), b: n(3), vip: t('yes') };
  assert.equal(ev('a = "x" and b > 2', a), true);
  assert.equal(ev('a = "y" or b > 2', a), true);
  assert.equal(ev('not (a = "x")', a), false);
  assert.equal(ev('guests > 5 and not vip', { guests: n(6) }), true);
  // not binds tightest, then and, then or:  true or (false and false)
  assert.equal(ev('a = "x" or a = "y" and b = 99', a), true);
  assert.equal(ev('(a = "x" or a = "y") and b > 2', a), true);
  assert.equal(ev('(a = "q" or a = "y") and b > 2', a), false);
});

test('is empty / is not empty', () => {
  assert.equal(ev('phone is empty', {}), true);
  assert.equal(ev('phone is empty', { phone: t('  ') }), true);
  assert.equal(ev('phone is not empty', { phone: t('123') }), true);
  assert.equal(ev('phone is not empty', {}), false);
});

test('contains works on checkboxes lists and on text', () => {
  assert.equal(ev('interests contains "Music"', { interests: list('Music', 'Sport') }), true);
  assert.equal(ev('interests contains "music"', { interests: list('Music') }), true);
  assert.equal(ev('interests contains "Travel"', { interests: list('Music') }), false);
  assert.equal(ev('note contains "urgent"', { note: t('This is URGENT') }), true);
});

test('is other is true when the typed Other option was chosen', () => {
  assert.equal(ev('source is other', { source: { kind: 'text', v: 'a podcast', isOther: true } }), true);
  assert.equal(ev('source is other', { source: t('Friend') }), false);
});

test('unanswered questions never match =, always match <>', () => {
  assert.equal(ev('x = "a"', {}), false);
  assert.equal(ev('x <> "a"', {}), true);
  assert.equal(ev('x > 1', {}), false);
});

test('a bare id is true when answered', () => {
  assert.equal(ev('vip', { vip: t('yes') }), true);
  assert.equal(ev('vip', {}), false);
});

test('negative numbers and decimals', () => {
  assert.equal(ev('temp < -5', { temp: n(-10) }), true);
  assert.equal(ev('x = 0.5', { x: n(0.5) }), true);
});

test('unreadable conditions give a clear error', () => {
  for (const bad of ['', 'a =', 'a = = 1', '(a = 1', 'a = 1)', 'a is nothing', 'a = "x', 'a & b', 'and = 1', 'a is not other']) {
    assert.throws(() => parseCondition(bad), ConditionError, bad);
  }
});

test('keywords are matched in any case', () => {
  assert.equal(ev('a = "x" AND b = 1', { a: t('x'), b: n(1) }), true);
});
