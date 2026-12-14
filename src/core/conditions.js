// Plainform conditions: parse and evaluate the short spreadsheet-style
// expressions used in `when` (see "Conditions" in the spec).
//
// Grammar (lowest to highest precedence):
//   or    := and ( "or" and )*
//   and   := not ( "and" not )*
//   not   := "not" not | test
//   test  := atom [ (= | <> | < | > | <= | >=) atom
//                 | "contains" atom
//                 | "is" "empty" | "is" "not" "empty" | "is" "other" ]
//   atom  := id | number | "text" | today | "(" or ")"

export const KEYWORDS = new Set([
  'and', 'or', 'not', 'is', 'empty', 'contains', 'other', 'today',
]);

export class ConditionError extends Error {
  constructor(message, pos) {
    super(message);
    this.name = 'ConditionError';
    this.pos = pos ?? 0;
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"') {
      let j = i + 1;
      let out = '';
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\' && j + 1 < src.length) { out += src[j + 1]; j += 2; continue; }
        out += src[j++];
      }
      if (j >= src.length) throw new ConditionError('Text in quotes is missing its closing quote', i);
      tokens.push({ t: 'str', v: out, pos: i });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(src[i + 1] || '') && prevAllowsNumber(tokens))) {
      let j = i + 1;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      const text = src.slice(i, j);
      if (!/^-?\d+(\.\d+)?$/.test(text)) throw new ConditionError(`"${text}" is not a valid number`, i);
      tokens.push({ t: 'num', v: Number(text), pos: i });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      const word = src.slice(i, j);
      const lower = word.toLowerCase();
      if (KEYWORDS.has(lower)) tokens.push({ t: 'kw', v: lower, pos: i });
      else tokens.push({ t: 'id', v: word, pos: i });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      tokens.push({ t: 'op', v: two, pos: i });
      i += 2;
      continue;
    }
    if (c === '=' || c === '<' || c === '>') {
      tokens.push({ t: 'op', v: c, pos: i });
      i++;
      continue;
    }
    if (c === '(') { tokens.push({ t: 'lp', pos: i }); i++; continue; }
    if (c === ')') { tokens.push({ t: 'rp', pos: i }); i++; continue; }
    throw new ConditionError(`Unexpected character "${c}"`, i);
  }
  return tokens;
}

// A "-" starts a negative number only where a value is expected.
function prevAllowsNumber(tokens) {
  const p = tokens[tokens.length - 1];
  return !p || p.t === 'op' || p.t === 'lp' || (p.t === 'kw' && p.v !== 'today' && p.v !== 'empty' && p.v !== 'other');
}

export function parseCondition(src) {
  if (typeof src !== 'string' || src.trim() === '') {
    throw new ConditionError('The condition is empty', 0);
  }
  const tokens = tokenize(src);
  let p = 0;
  const peek = () => tokens[p];
  const isKw = (v) => peek() && peek().t === 'kw' && peek().v === v;

  function parseOr() {
    let left = parseAnd();
    while (isKw('or')) { p++; left = { type: 'or', l: left, r: parseAnd() }; }
    return left;
  }
  function parseAnd() {
    let left = parseNot();
    while (isKw('and')) { p++; left = { type: 'and', l: left, r: parseNot() }; }
    return left;
  }
  function parseNot() {
    if (isKw('not')) { p++; return { type: 'not', e: parseNot() }; }
    return parseTest();
  }
  function parseTest() {
    const left = parseAtom();
    const t = peek();
    if (!t) return left;
    if (t.t === 'op') {
      p++;
      return { type: 'cmp', op: t.v, l: left, r: parseAtom(), pos: t.pos };
    }
    if (isKw('contains')) {
      p++;
      return { type: 'contains', l: left, r: parseAtom(), pos: t.pos };
    }
    if (isKw('is')) {
      p++;
      if (isKw('empty')) { p++; return { type: 'empty', e: left, negate: false, pos: t.pos }; }
      if (isKw('not')) {
        p++;
        if (isKw('empty')) { p++; return { type: 'empty', e: left, negate: true, pos: t.pos }; }
        throw new ConditionError('After "is not" the only possible word is "empty"', peek() ? peek().pos : src.length);
      }
      if (isKw('other')) { p++; return { type: 'other', e: left, pos: t.pos }; }
      throw new ConditionError('After "is" write "empty", "not empty" or "other"', peek() ? peek().pos : src.length);
    }
    return left;
  }
  function parseAtom() {
    const t = peek();
    if (!t) throw new ConditionError('The condition ends too early: a value is missing', src.length);
    p++;
    if (t.t === 'id') return { type: 'ref', id: t.v, pos: t.pos };
    if (t.t === 'num') return { type: 'num', v: t.v };
    if (t.t === 'str') return { type: 'str', v: t.v };
    if (t.t === 'kw' && t.v === 'today') return { type: 'today' };
    if (t.t === 'lp') {
      const e = parseOr();
      if (!peek() || peek().t !== 'rp') throw new ConditionError('A bracket is not closed', peek() ? peek().pos : src.length);
      p++;
      return e;
    }
    if (t.t === 'kw') throw new ConditionError(`"${t.v}" cannot be used here`, t.pos);
    throw new ConditionError('A value is expected here', t.pos);
  }

  const ast = parseOr();
  if (p < tokens.length) {
    const t = tokens[p];
    throw new ConditionError(`Unexpected "${t.v ?? (t.t === 'rp' ? ')' : '(')}"`, t.pos);
  }
  return ast;
}

// All answer ids a condition refers to.
export function referencedIds(ast, out = []) {
  if (!ast) return out;
  switch (ast.type) {
    case 'ref': out.push(ast); break;
    case 'or': case 'and': case 'cmp': case 'contains':
      referencedIds(ast.l, out); referencedIds(ast.r, out); break;
    case 'not': referencedIds(ast.e, out); break;
    case 'empty': case 'other': referencedIds(ast.e, out); break;
    default: break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Evaluation
//
// ctx.get(id) returns an operand: { kind, v, isOther } or null (unanswered).
//   kind: 'number' | 'text' | 'date' | 'list'  (list: v is an array of operands)
// ctx.today is an ISO date "YYYY-MM-DD".

const isEmptyOperand = (o) =>
  !o || o.v === null || o.v === undefined ||
  (o.kind === 'text' && String(o.v).trim() === '') ||
  (o.kind === 'list' && o.v.length === 0);

function operand(node, ctx) {
  switch (node.type) {
    case 'num': return { kind: 'number', v: node.v };
    case 'str': return { kind: 'text', v: node.v, literal: true };
    case 'today': return { kind: 'date', v: ctx.today };
    case 'ref': return ctx.get(node.id) || null;
    default: return { kind: 'bool', v: evaluateNode(node, ctx) };
  }
}

const lower = (v) => String(v).toLowerCase();

function equal(a, b) {
  if (a.kind === 'list') {
    return a.v.length === 1 && equal(a.v[0], b);
  }
  if (b.kind === 'list') return equal(b, a);
  if (a.kind === 'number' && b.kind === 'number') return a.v === b.v;
  if (isDateLike(a, b)) return a.v === b.v;
  return lower(a.v) === lower(b.v);
}

function isDateLike(a, b) {
  const aDate = a.kind === 'date' || (a.literal && isIsoDate(a.v));
  const bDate = b.kind === 'date' || (b.literal && isIsoDate(b.v));
  return (a.kind === 'date' || b.kind === 'date') && aDate && bDate;
}

function compareOrder(op, a, b) {
  let x; let y;
  if (a.kind === 'number' && b.kind === 'number') { x = a.v; y = b.v; }
  else if (isDateLike(a, b)) { x = a.v; y = b.v; }
  else return false; // ordering on text is a checker error; at run time it is just false
  switch (op) {
    case '<': return x < y;
    case '>': return x > y;
    case '<=': return x <= y;
    case '>=': return x >= y;
    default: return false;
  }
}

function truthy(o) {
  if (!o) return false;
  if (o.kind === 'bool') return o.v;
  return !isEmptyOperand(o);
}

export function evaluateNode(node, ctx) {
  switch (node.type) {
    case 'or': return evaluateNode(node.l, ctx) || evaluateNode(node.r, ctx);
    case 'and': return evaluateNode(node.l, ctx) && evaluateNode(node.r, ctx);
    case 'not': return !evaluateNode(node.e, ctx);
    case 'cmp': {
      const a = operand(node.l, ctx);
      const b = operand(node.r, ctx);
      if (node.op === '=' || node.op === '<>') {
        if (isEmptyOperand(a) || isEmptyOperand(b)) return node.op === '<>';
        const eq = equal(a, b);
        return node.op === '=' ? eq : !eq;
      }
      if (isEmptyOperand(a) || isEmptyOperand(b)) return false;
      return compareOrder(node.op, a, b);
    }
    case 'contains': {
      const a = operand(node.l, ctx);
      const b = operand(node.r, ctx);
      if (isEmptyOperand(a) || isEmptyOperand(b)) return false;
      if (a.kind === 'list') return a.v.some((item) => lower(item.v) === lower(b.v));
      return lower(a.v).includes(lower(b.v));
    }
    case 'empty': {
      const o = operand(node.e, ctx);
      const empty = isEmptyOperand(o);
      return node.negate ? !empty : empty;
    }
    case 'other': {
      const o = operand(node.e, ctx);
      return !!(o && o.isOther);
    }
    default:
      return truthy(operand(node, ctx));
  }
}

export function evaluate(ast, ctx) {
  return !!evaluateNode(ast, ctx);
}
