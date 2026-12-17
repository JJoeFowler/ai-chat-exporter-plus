/**
 * A small evaluator for the JavaScript expressions ChatGPT writes inside its
 * generative-UI markup: `{x}`, `{i===0 ? 5 : 3}`, ``{`M${x-20} 65`}``,
 * `{["a","b"][i]}`, `{Array.from({length:3})}`, `{Math.pow(j-3,2)*1.1}`,
 * `{arr.map((v,i) => v*i)}` (seen 2026-12-15).
 *
 * It never calls `eval` or `new Function`, which the extension's content
 * security policy forbids. What an expression can reach is an allowlist: the
 * template's scope, a few frozen globals and their own properties, and a
 * listed set of methods on arrays, strings and numbers that only read their
 * value and make a new one. One budget per drawing (`Budget`) bounds the work,
 * the memory and the call depth, so a runaway template is refused instead of
 * stalling the chat page.
 *
 * It works in three steps, each in its own section below: `tokenize` cuts the
 * source into tokens, `parseExpr` builds a syntax tree from them, and
 * `evaluate` walks the tree. Anything outside the supported subset, or past
 * the budget, throws `ExprError`, and so does any error a native method raises
 * on the expression's behalf: callers treat it as "keep this drawing as its
 * source".
 */

/**
 * Thrown for an expression this evaluator does not support or refuses to run.
 * Callers catch it to keep the drawing unchanged; any other error is a bug.
 */
export class ExprError extends Error {
  override name = 'ExprError';
}

/** Any value an expression can produce: whatever JavaScript would give. */
type Value = unknown;
/** The names an expression can see: the template's loop variables, by name. */
type Scope = Record<string, Value>;

/**
 * Property names an expression may never read. Through them, code can reach
 * `Function` (`[].map.constructor`), change shared prototypes, or aim a method
 * at another object (`[].push.call(Math, 1)` would change `Math`).
 */
const BLOCKED = new Set([
  'constructor',
  '__proto__',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  'call',
  'apply',
  'bind',
  'caller',
  'arguments',
]);

/**
 * The inherited methods an expression may call on an array, a string or a
 * number: ones that only read their value and make a new one. Nothing that
 * changes a value in place (`push`, `sort`, `splice`) and nothing that
 * allocates by a count it is given (`repeat`, `padStart`, `fill`). Own data,
 * such as an item, a `length` or `Math.PI`, is read without this list.
 */
const METHODS = {
  array: new Set([
    'at',
    'concat',
    'every',
    'filter',
    'find',
    'findIndex',
    'flat',
    'flatMap',
    'includes',
    'indexOf',
    'join',
    'lastIndexOf',
    'map',
    'reduce',
    'slice',
    'some',
    'toString',
  ]),
  string: new Set([
    'at',
    'charAt',
    'charCodeAt',
    'endsWith',
    'includes',
    'indexOf',
    'lastIndexOf',
    'slice',
    'split',
    'startsWith',
    'substring',
    'toLowerCase',
    'toString',
    'toUpperCase',
    'trim',
    'trimEnd',
    'trimStart',
  ]),
  number: new Set(['toFixed', 'toPrecision', 'toString']),
};

/**
 * How much work one drawing may do. One budget is shared by every expression
 * and loop of a drawing (svg.ts passes it along), so a template cannot get
 * round it by splitting the work into many small expressions.
 */
export interface Budget {
  /** Syntax-tree nodes and loop rounds still allowed. */
  steps: number;
  /** Array items and string characters still allowed to be made. */
  size: number;
  /** How deeply arrow functions are calling each other right now. */
  depth: number;
}

/**
 * A fresh budget: far above what real drawings need (the busiest one seen, a
 * spirograph of 4,000 computed points, used about a tenth of it), far below
 * what stalls a tab.
 */
export const drawingBudget = (): Budget => ({ steps: 2_000_000, size: 2_000_000, depth: 0 });

/** Arrow functions nested deeper than this are refused, long before the call stack runs out. */
const MAX_DEPTH = 64;

/**
 * Brackets, operators and template literals nested deeper than this in one
 * expression are refused while it is parsed: real drawings nest a few levels,
 * and a deeper tree would only exhaust the call stack when it is walked.
 */
const MAX_NESTING = 200;

/**
 * How many values an array or object stands for: one for itself plus the size
 * of everything it holds, counted once per place it appears, so `[a, a, a]`
 * stands for three times `a`. Cached per object, so working out the size of a
 * new array costs only its own items. Charging this when an array or object is
 * made keeps every value an expression holds within the budget, which bounds
 * the work of a native call that walks it (`JSON.stringify`, `flat`, `join`):
 * shared arrays nested inside each other can no longer stand for far more than
 * was paid for.
 */
const SIZES = new WeakMap<object, number>();
function logicalSize(v: Value): number {
  if (typeof v === 'string') return v.length;
  if (v === null || typeof v !== 'object') return 1;
  const known = SIZES.get(v);
  if (known !== undefined) return known;
  let size = 1;
  for (const item of Array.isArray(v) ? (v as Value[]) : Object.values(v))
    size += logicalSize(item);
  SIZES.set(v, size);
  return size;
}

/**
 * Charges converting `v` to a string or a number, before it happens: an array
 * becomes text by joining everything it holds, so it costs its logical size.
 * Other values convert in constant time.
 */
function chargeCoercion(budget: Budget, v: Value): void {
  if (v !== null && typeof v === 'object') spend(budget, logicalSize(v));
}

/** Spends one step and `size` items or characters; past the budget the drawing is refused. */
export function spend(budget: Budget, size = 0): void {
  budget.steps -= 1;
  budget.size -= size;
  if (budget.steps < 0 || budget.size < 0) throw new ExprError('The drawing needs too much work');
}

/**
 * `Array.from` for one drawing: the length is charged to the budget before
 * anything is allocated, so `Array.from({length: 1e9})` is refused at once.
 */
export function boundedFrom(budget: Budget) {
  return (value: Value, map?: Value): Value[] => {
    if (value === null || value === undefined) throw new ExprError('Array.from needs a value');
    const length =
      typeof value === 'string' || Array.isArray(value)
        ? value.length
        : Number((value as { length?: unknown }).length ?? 0);
    if (!Number.isSafeInteger(length) || length < 0) throw new ExprError('Bad Array.from length');
    spend(budget, length);
    const items = Array.from(value as ArrayLike<Value>);
    if (map === undefined) return items;
    if (typeof map !== 'function') throw new ExprError('Array.from needs a function');
    return items.map((item, index) => (map as (v: Value, i: number) => Value)(item, index));
  };
}

/**
 * The globals an expression can name. `Array`, `Object` and `JSON` are cut
 * down to the harmless functions the drawings use; `window`, `document`,
 * `fetch` and the rest are simply absent, so naming them is an `ExprError`.
 * `Math`, `Number` and `String` are the real ones: with `call`, `apply` and
 * `bind` blocked, all an expression can do with them is read their own
 * constants and call their own functions.
 */
const SAFE_GLOBALS: Scope = Object.freeze({
  Math,
  Number,
  String,
  Boolean,
  parseInt,
  parseFloat,
  isNaN,
  isFinite,
  Infinity,
  NaN,
  undefined,
  Object: Object.freeze({ keys: Object.keys, values: Object.values, entries: Object.entries }),
  JSON: Object.freeze({ stringify: JSON.stringify }),
});

/** Each drawing's globals, made once per budget rather than at every name an expression reads. */
const GLOBALS = new WeakMap<Budget, Scope>();

/** The safe globals with an `Array` whose `from` is charged to this drawing's budget. */
function globalsFor(budget: Budget): Scope {
  let globals = GLOBALS.get(budget);
  if (!globals) {
    globals = Object.freeze({
      ...SAFE_GLOBALS,
      Array: Object.freeze({ from: boundedFrom(budget), isArray: Array.isArray, of: Array.of }),
    });
    GLOBALS.set(budget, globals);
  }
  return globals;
}

// ---------- tokens ----------

/**
 * One token of an expression: a number, a quoted string, an identifier, a
 * template literal (its fixed text pieces and the source of each `${…}`,
 * parsed later), a piece of punctuation, or the end of the input.
 */
type Token =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'id'; v: string }
  | { t: 'tpl'; quasis: string[]; exprs: string[] }
  | { t: 'p'; v: string }
  | { t: 'eof' };

/**
 * Every operator and bracket the parser knows. Longer ones come first, because
 * the tokenizer takes the first one the text starts with: `===` must be tried
 * before `==` and `=`, `...` before `.`, `?.` before `?`.
 */
const PUNCT = [
  '===',
  '!==',
  '...',
  '**',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '=>',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '!',
  '?',
  ':',
  '.',
  ',',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
];

/**
 * A number literal: hexadecimal (`0x1F`), or decimal with an optional
 * fraction and exponent (`12`, `1.5`, `.5`, `3e-2`). Anchored at the start of
 * the text still to be read.
 */
const NUMBER = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/;

/** An identifier as JavaScript allows it: a letter, `_` or `$`, then letters, digits, `_` or `$`. */
const IDENTIFIER = /^[A-Za-z_$][\w$]*/;

/**
 * A backslash and what it escapes: a Unicode escape (`\u03c0`, `\u{1F600}`),
 * a hexadecimal one (`\x41`), or any single character. Anchored where a
 * backslash was found, for template literals; `ESCAPE` finds them all.
 */
const ESCAPE_AT = /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/y;
const ESCAPE = new RegExp(ESCAPE_AT.source, 'g');

/**
 * The text an escape stands for, given what follows the backslash: a
 * character by its code for `\u` and `\x`, as in JavaScript, so `'\u03c0'`
 * is π; `\n`, `\t`, `\r` and `\0` as usual; any other character itself. A
 * `\u` or `\x` without its hexadecimal digits is an `ExprError`, so a drawing
 * whose labels cannot be read is kept as its source rather than drawn with
 * the wrong text.
 */
function unescapeChar(escaped: string | undefined): string {
  const code = /^u\{([0-9a-fA-F]+)\}$|^u([0-9a-fA-F]{4})$|^x([0-9a-fA-F]{2})$/.exec(escaped ?? '');
  if (code) {
    const point = Number.parseInt(code[1] ?? code[2] ?? code[3] ?? '', 16);
    if (point > 0x10ffff) throw new ExprError('Bad Unicode escape');
    return String.fromCodePoint(point);
  }
  if (escaped === 'u' || escaped === 'x') throw new ExprError(`Bad \\${escaped} escape`);
  return { n: '\n', t: '\t', r: '\r', '0': '\0' }[escaped ?? ''] ?? escaped ?? '';
}

/**
 * The index of the quote that closes the string opening at `i`. A backslash
 * skips the character after it, so an escaped quote does not end the string.
 */
function skipString(src: string, i: number, quote: string): number {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') j++;
    else if (src[j] === quote) return j;
  }
  throw new ExprError('Unterminated string');
}

/**
 * The index of the backtick that closes the template literal opening at `i`.
 * Each `${…}` inside it is skipped whole, since it can hold backticks and
 * braces of its own.
 */
function skipTemplate(src: string, i: number): number {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') j++;
    else if (src[j] === '`') return j;
    else if (src[j] === '$' && src[j + 1] === '{') j = matchBrace(src, j + 1);
  }
  throw new ExprError('Unterminated template literal');
}

/**
 * Index of the `}` that closes the `{` at `open`, skipping strings and template
 * literals, so a brace inside `"…"` or `` `…` `` does not count. The template
 * code (svg.ts) uses it to find where each `{…}` of the markup ends.
 */
export function matchBrace(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'") i = skipString(src, i, c);
    else if (c === '`') i = skipTemplate(src, i);
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  throw new ExprError('Unbalanced braces');
}

/**
 * The expression's tokens, ending with an `eof` token so the parser can always
 * look one token ahead. Whitespace between tokens is dropped; a character that
 * starts no token is an `ExprError`.
 */
function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    const rest = src.slice(i);
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    // A dot starts a number only when a digit follows it (`.5`); otherwise it is member access.
    const num = NUMBER.exec(rest);
    if (num && /[0-9.]/.test(c)) {
      out.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = IDENTIFIER.exec(rest);
    if (id) {
      out.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = skipString(src, i, c);
      out.push({
        t: 'str',
        v: src.slice(i + 1, end).replace(ESCAPE, (_m, ch: string) => unescapeChar(ch)),
      });
      i = end + 1;
      continue;
    }
    if (c === '`') {
      // Split the template into its fixed text and the source of each ${…}.
      const quasis: string[] = [];
      const exprs: string[] = [];
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '\\') {
          ESCAPE_AT.lastIndex = j;
          const escape = ESCAPE_AT.exec(src);
          s += unescapeChar(escape?.[1]);
          j += escape?.[0].length ?? 2;
        } else if (src[j] === '$' && src[j + 1] === '{') {
          const end = matchBrace(src, j + 1);
          quasis.push(s);
          s = '';
          exprs.push(src.slice(j + 2, end));
          j = end + 1;
        } else s += src[j++];
      }
      if (j >= src.length) throw new ExprError('Unterminated template literal');
      quasis.push(s);
      out.push({ t: 'tpl', quasis, exprs });
      i = j + 1;
      continue;
    }
    // `?.` before a digit is a ternary and a number (`a ? .5 : 1`), as in JavaScript.
    const p = PUNCT.find(
      (op) => src.startsWith(op, i) && !(op === '?.' && /\d/.test(src[i + 2] ?? '')),
    );
    if (!p) throw new ExprError(`Unexpected character ${c}`);
    out.push({ t: 'p', v: p });
    i += p.length;
  }
  out.push({ t: 'eof' });
  return out;
}

// ---------- syntax tree ----------

/**
 * A node of the syntax tree: a literal, a name, a template literal, an array or
 * object literal, a spread (`...x`, only inside an array or a call), a unary or
 * binary operation, a ternary (`cond ? a : b`), member access (`a.b`, `a[b]`,
 * `a?.b`), a call, or an arrow function.
 */
type Node =
  | { type: 'lit'; v: Value }
  | { type: 'id'; name: string }
  | { type: 'tpl'; quasis: string[]; exprs: Node[] }
  | { type: 'array'; items: Node[] }
  | { type: 'object'; props: [string, Node][] }
  | { type: 'spread'; arg: Node }
  | { type: 'un'; op: string; arg: Node }
  | { type: 'bin'; op: string; left: Node; right: Node }
  | { type: 'cond'; cond: Node; a: Node; b: Node }
  | { type: 'member'; obj: Node; prop: Node; optional: boolean }
  | { type: 'call'; callee: Node; args: Node[]; optional: boolean }
  | { type: 'arrow'; params: string[]; body: Node };

/**
 * Binary operators by precedence, as in JavaScript: a higher number binds
 * tighter, so `1 + 2 * 3` is `1 + (2 * 3)`. The gaps leave room for levels
 * JavaScript has (bitwise operators) that the drawings do not use.
 */
const BINARY: Record<string, number> = {
  '??': 1,
  '||': 2,
  '&&': 3,
  '==': 6,
  '!=': 6,
  '===': 6,
  '!==': 6,
  '<': 7,
  '>': 7,
  '<=': 7,
  '>=': 7,
  '+': 9,
  '-': 9,
  '*': 10,
  '/': 10,
  '%': 10,
  '**': 11,
};

/**
 * The syntax tree of one expression. Throws `ExprError` for anything outside
 * the supported subset, including text left over after a complete expression,
 * so `a b` is refused rather than read as `a`.
 *
 * The parser is recursive descent: each inner function reads one level of
 * JavaScript's grammar and calls the next tighter level for its operands.
 */
export function parseExpr(src: string): Node {
  if (++nesting > MAX_NESTING) {
    nesting--;
    throw new ExprError('The expression is nested too deeply');
  }
  try {
    return parseTokens(tokenize(src));
  } finally {
    nesting--;
  }
}

/**
 * How deeply the expression being parsed is nested right now: brackets,
 * operators and template literals inside each other. Shared by the nested
 * `parseExpr` calls a template literal makes, and back to 0 once a parse ends.
 */
let nesting = 0;

/** Runs `read` one nesting level deeper, refusing past `MAX_NESTING`. */
function deeper<T>(read: () => T): T {
  if (++nesting > MAX_NESTING) {
    nesting--;
    throw new ExprError('The expression is nested too deeply');
  }
  try {
    return read();
  } finally {
    nesting--;
  }
}

/** The syntax tree of an expression's tokens (see `parseExpr`). */
function parseTokens(toks: Token[]): Node {
  /** Index of the next token to read. */
  let k = 0;
  /** The token `offset` places ahead, without reading it. */
  const peek = (offset = 0): Token => toks[k + offset] ?? { t: 'eof' };
  /** Reads the next token. */
  const next = (): Token => toks[k++] ?? { t: 'eof' };
  /** Whether the token `offset` places ahead is the punctuation `v`. */
  const isP = (v: string, offset = 0) => {
    const tok = peek(offset);
    return tok.t === 'p' && tok.v === v;
  };
  /** Reads the punctuation `v`, or throws when something else comes next. */
  const expect = (v: string) => {
    if (!isP(v)) throw new ExprError(`Expected ${v}`);
    next();
  };

  /** Any expression: an arrow function, or else a ternary and everything below it. */
  const expression = (): Node => deeper(() => tryArrow() ?? ternary());

  /**
   * An arrow function, `x => …` or `(a, b) => …`, or null with nothing read
   * when the tokens are not one. `(a, b)` alone is not an arrow function, so
   * this reads ahead to the `=>` and rewinds when it is missing.
   */
  function tryArrow(): Node | null {
    const save = k;
    const first = peek();
    if (first.t === 'id' && isP('=>', 1)) {
      next();
      next();
      return { type: 'arrow', params: [first.v], body: expression() };
    }
    if (!isP('(')) return null;
    next();
    const params: string[] = [];
    while (!isP(')')) {
      const tok = next();
      if (tok.t !== 'id') {
        k = save;
        return null;
      }
      params.push(tok.v);
      if (isP(',')) next();
      else if (!isP(')')) {
        k = save;
        return null;
      }
    }
    next();
    if (!isP('=>')) {
      k = save;
      return null;
    }
    next();
    return { type: 'arrow', params, body: expression() };
  }

  /** `cond ? a : b`, where each branch can be any expression, nested ternaries included. */
  function ternary(): Node {
    const cond = binary(0);
    if (!isP('?')) return cond;
    next();
    const a = expression();
    expect(':');
    return { type: 'cond', cond, a, b: expression() };
  }

  /**
   * A chain of binary operators, read by precedence climbing: operators
   * binding at least as tight as `minPrec` are taken here, looser ones are
   * left for a caller further out.
   */
  function binary(minPrec: number): Node {
    let left = unary();
    for (;;) {
      const tok = peek();
      const prec = tok.t === 'p' ? BINARY[tok.v] : undefined;
      if (tok.t !== 'p' || prec === undefined || prec < minPrec) return left;
      next();
      // ** is right-associative, the rest left-associative
      const right = binary(tok.v === '**' ? prec : prec + 1);
      left = { type: 'bin', op: tok.v, left, right };
    }
  }

  /** A prefix operator (`-x`, `+x`, `!x`, `typeof x`) or, without one, a postfix expression. */
  function unary(): Node {
    return deeper(unaryAt);
  }

  /** `unary` at the current nesting level. */
  function unaryAt(): Node {
    const tok = peek();
    if (tok.t === 'p' && (tok.v === '-' || tok.v === '+' || tok.v === '!')) {
      next();
      return { type: 'un', op: tok.v, arg: unary() };
    }
    if (tok.t === 'id' && tok.v === 'typeof') {
      next();
      return { type: 'un', op: 'typeof', arg: unary() };
    }
    return postfix(primary());
  }

  /**
   * The items of an array literal or the arguments of a call, up to and
   * including `close`, each of them an expression or a `...spread`.
   */
  function list(close: string): Node[] {
    const items: Node[] = [];
    while (!isP(close)) {
      if (isP('...')) {
        next();
        items.push({ type: 'spread', arg: expression() });
      } else items.push(expression());
      if (isP(',')) next();
      else if (!isP(close)) throw new ExprError(`Expected , or ${close}`);
    }
    next();
    return items;
  }

  /**
   * Member access and calls after a primary expression, as many as follow:
   * `a.b`, `a[b]`, `a?.b`, `a?.[b]`, `a(b)`, `a?.(b)`, so `x.map(f).join(",")`
   * reads as one chain.
   */
  function postfix(start: Node): Node {
    let node = start;
    for (;;) {
      if (isP('.') || isP('?.')) {
        const optional = (next() as { v: string }).v === '?.';
        if (isP('(')) {
          next();
          node = { type: 'call', callee: node, args: list(')'), optional };
          continue;
        }
        if (isP('[')) {
          next();
          const prop = expression();
          expect(']');
          node = { type: 'member', obj: node, prop, optional };
          continue;
        }
        const name = next();
        if (name.t !== 'id') throw new ExprError('Expected a property name');
        node = { type: 'member', obj: node, prop: { type: 'lit', v: name.v }, optional };
      } else if (isP('[')) {
        next();
        const prop = expression();
        expect(']');
        node = { type: 'member', obj: node, prop, optional: false };
      } else if (isP('(')) {
        next();
        node = { type: 'call', callee: node, args: list(')'), optional: false };
      } else return node;
    }
  }

  /**
   * The smallest whole expression: a literal, a name, a template literal, a
   * parenthesised expression, or an array or object literal. An object key
   * without a value (`{length}`) is shorthand for `{length: length}`.
   */
  function primary(): Node {
    const tok = next();
    switch (tok.t) {
      case 'num':
      case 'str':
        return { type: 'lit', v: tok.v };
      case 'tpl':
        return { type: 'tpl', quasis: tok.quasis, exprs: tok.exprs.map(parseExpr) };
      case 'id':
        if (tok.v === 'true') return { type: 'lit', v: true };
        if (tok.v === 'false') return { type: 'lit', v: false };
        if (tok.v === 'null') return { type: 'lit', v: null };
        return { type: 'id', name: tok.v };
      case 'p':
        if (tok.v === '(') {
          const e = expression();
          expect(')');
          return e;
        }
        if (tok.v === '[') return { type: 'array', items: list(']') };
        if (tok.v === '{') {
          const props: [string, Node][] = [];
          while (!isP('}')) {
            const key = next();
            if (key.t !== 'id' && key.t !== 'str' && key.t !== 'num')
              throw new ExprError('Bad object key');
            const name = String(key.v);
            if (isP(':')) {
              next();
              props.push([name, expression()]);
            } else props.push([name, { type: 'id', name }]);
            if (isP(',')) next();
            else if (!isP('}')) throw new ExprError('Expected , or }');
          }
          next();
          return { type: 'object', props };
        }
        throw new ExprError(`Unexpected ${tok.v}`);
      default:
        throw new ExprError('Unexpected end of expression');
    }
  }

  const ast = expression();
  if (peek().t !== 'eof') throw new ExprError('Unexpected text after the expression');
  return ast;
}

// ---------- evaluation ----------

/**
 * The value of a name: from the scope first (loop variables shadow globals,
 * as in JavaScript), then from the safe globals. Own properties only, so a
 * name like `toString` cannot reach `Object.prototype`. `typeof` of an
 * unknown name is "undefined", as in JavaScript, so that case asks first.
 */
function lookup(name: string, scope: Scope, budget: Budget): Value {
  if (Object.prototype.hasOwnProperty.call(scope, name)) return scope[name];
  const globals = globalsFor(budget);
  if (Object.prototype.hasOwnProperty.call(globals, name)) return globals[name];
  throw new ExprError(`Unknown name ${name}`);
}

/** Whether `name` is in the scope or the safe globals, for `typeof name`. */
const known = (name: string, scope: Scope) =>
  Object.prototype.hasOwnProperty.call(scope, name) ||
  Object.prototype.hasOwnProperty.call(SAFE_GLOBALS, name) ||
  name === 'Array';

/**
 * `obj[key]`, from the allowlist: an own property (an item, a `length`,
 * `Math.PI`), or one of the `METHODS` for an array, a string or a number. A
 * property that does not exist at all is undefined, as in JavaScript. Any
 * other inherited property, a blocked name, or a property of null or
 * undefined (unless the access was optional, which `chainLink` handles) is an
 * `ExprError`.
 */
function getProp(obj: Value, key: Value): Value {
  if (obj === null || obj === undefined)
    throw new ExprError(`Cannot read ${String(key)} of ${String(obj)}`);
  const name = String(key);
  if (BLOCKED.has(name)) throw new ExprError(`Blocked property ${name}`);
  if (Object.prototype.hasOwnProperty.call(obj, name)) return (obj as Record<string, Value>)[name];
  const allowed = Array.isArray(obj)
    ? METHODS.array
    : typeof obj === 'string'
      ? METHODS.string
      : typeof obj === 'number'
        ? METHODS.number
        : null;
  if (allowed?.has(name)) return (obj as Record<string, Value>)[name];
  // An inherited property that is not on the list is refused; one that does not exist is undefined, as in JavaScript.
  if (name in Object(obj)) throw new ExprError(`Unsupported property ${name}`);
  return undefined;
}

/**
 * The items `...v` stands for. Only arrays and strings, the iterables a drawing
 * uses; spreading anything else would mean running its own iterator code.
 */
function spreadable(v: Value, budget: Budget): Value[] {
  if (typeof v === 'string' || Array.isArray(v)) {
    spend(budget, v.length);
    return [...v];
  }
  throw new ExprError('Only arrays and strings can be spread');
}

/**
 * What a native call may walk or build, charged before it runs: everything
 * its receiver and its arguments stand for (`logicalSize`), so `flat`,
 * `JSON.stringify` or `join` over a large value is refused before it starts,
 * not after. `join` is the one allowed method whose result can be far larger
 * than what it walks (every item gets the separator), so it is charged its
 * items times the separator's length as well.
 */
function callCost(fn: Value, self: Value, args: Value[]): number {
  let size = logicalSize(self);
  for (const arg of args) size += logicalSize(arg);
  if (fn === Array.prototype.join && Array.isArray(self)) {
    const sep = args[0];
    // A separator that is not a string becomes one; a number is at most 24 characters.
    const sepLength =
      sep === undefined ? 1 : typeof sep === 'string' ? sep.length : 24 * logicalSize(sep);
    size += self.length * sepLength;
  }
  return size;
}

/**
 * Calls a function an expression reached: an allowed method, a safe global or
 * an arrow function. What it may walk is charged first (`callCost`). An error
 * it raises (a RangeError from `(5).toFixed(200)`, a TypeError from
 * `[].reduce(f)`) becomes an `ExprError`, so it costs only this drawing; a
 * string it returns is charged by its length and an array or object by
 * everything it stands for (`logicalSize`).
 */
function callNative(fn: Value, self: Value, args: Value[], budget: Budget): Value {
  if (typeof fn !== 'function') throw new ExprError('Not a function');
  if (fn === Function) throw new ExprError('Blocked function');
  spend(budget, callCost(fn, self, args));
  let result: Value;
  try {
    result = (fn as (...a: Value[]) => Value).apply(self, args);
  } catch (error) {
    if (error instanceof ExprError) throw error;
    throw new ExprError(error instanceof Error ? error.message : 'A function failed');
  }
  if (typeof result === 'string') spend(budget, result.length);
  else if (result !== null && typeof result === 'object') spend(budget, logicalSize(result));
  return result;
}

/** A value used as a number. JavaScript converts it at the operator, as it would here. */
const toNum = (v: Value) => v as number;

/** A binary operator applied to two values already evaluated (not `&&`, `||`, `??`, which short-circuit). */
function binaryOp(op: string, a: Value, b: Value): Value {
  switch (op) {
    case '+':
      return typeof a === 'string' || typeof b === 'string'
        ? String(a) + String(b)
        : toNum(a) + toNum(b);
    case '-':
      return toNum(a) - toNum(b);
    case '*':
      return toNum(a) * toNum(b);
    case '/':
      return toNum(a) / toNum(b);
    case '%':
      return toNum(a) % toNum(b);
    case '**':
      return toNum(a) ** toNum(b);
    case '<':
      return toNum(a) < toNum(b);
    case '>':
      return toNum(a) > toNum(b);
    case '<=':
      return toNum(a) <= toNum(b);
    case '>=':
      return toNum(a) >= toNum(b);
    // Loose equality on purpose: the drawings are written as JavaScript and may use it.
    case '==':
      return a == b;
    case '!=':
      return a != b;
    case '===':
      return a === b;
    case '!==':
      return a !== b;
  }
  throw new ExprError(`Unsupported operator ${op}`);
}

/** Ends an optional chain (`a?.b.c` with `a` null): the rest is skipped and the chain is undefined. */
const SKIP = Symbol('skip');

/** Whether a value is null or undefined, where `?.` stops a chain. */
const isNullish = (v: Value) => v === null || v === undefined;

/**
 * One link of a member/call chain, or `SKIP` when an earlier `?.` met null or
 * undefined: `a?.b.c`, `a?.b()`, `f?.()` and `o.missing?.()` are all undefined
 * then, as in JavaScript. A call's `this` is the object the method was read
 * from, so `[1, 2].join(",")` works.
 */
function chainLink(node: Node, scope: Scope, budget: Budget): Value {
  if (node.type === 'member') {
    const obj = chainLink(node.obj, scope, budget);
    if (obj === SKIP || (node.optional && isNullish(obj))) return SKIP;
    return getProp(obj, evaluate(node.prop, scope, budget));
  }
  if (node.type === 'call') {
    let self: Value;
    let fn: Value;
    if (node.callee.type === 'member') {
      self = chainLink(node.callee.obj, scope, budget);
      if (self === SKIP || (node.callee.optional && isNullish(self))) return SKIP;
      fn = getProp(self, evaluate(node.callee.prop, scope, budget));
    } else {
      fn = chainLink(node.callee, scope, budget);
      if (fn === SKIP) return SKIP;
    }
    if (node.optional && isNullish(fn)) return SKIP;
    const args = node.args.flatMap((a) =>
      a.type === 'spread'
        ? spreadable(evaluate(a.arg, scope, budget), budget)
        : [evaluate(a, scope, budget)],
    );
    return callNative(fn, self, args, budget);
  }
  return evaluate(node, scope, budget);
}

/**
 * The value of a syntax tree in `scope`, with JavaScript's meaning for every
 * node. Each node spends a step of the budget, and each string it builds is
 * charged by its length. An arrow function becomes a real function that
 * evaluates its body in a new scope holding its parameters, refused past
 * `MAX_DEPTH` nested calls.
 */
function evaluate(node: Node, scope: Scope, budget: Budget): Value {
  spend(budget);
  switch (node.type) {
    case 'lit':
      return node.v;
    case 'id':
      return lookup(node.name, scope, budget);
    case 'tpl': {
      const text = node.quasis.reduce((s, q, i) => {
        const e = node.exprs[i];
        if (!e) return s + q;
        const v = evaluate(e, scope, budget);
        chargeCoercion(budget, v);
        return s + q + String(v);
      }, '');
      spend(budget, text.length);
      return text;
    }
    case 'array': {
      const items = node.items.flatMap((it) =>
        it.type === 'spread'
          ? spreadable(evaluate(it.arg, scope, budget), budget)
          : [evaluate(it, scope, budget)],
      );
      spend(budget, logicalSize(items));
      return items;
    }
    case 'object': {
      const o: Scope = {};
      for (const [key, v] of node.props) {
        if (BLOCKED.has(key)) throw new ExprError(`Blocked key ${key}`);
        o[key] = evaluate(v, scope, budget);
      }
      spend(budget, logicalSize(o));
      return o;
    }
    case 'spread':
      throw new ExprError('Spread outside a list');
    case 'un': {
      if (node.op === 'typeof' && node.arg.type === 'id' && !known(node.arg.name, scope))
        return 'undefined';
      const v = evaluate(node.arg, scope, budget);
      if (node.op === '-' || node.op === '+') chargeCoercion(budget, v);
      if (node.op === '-') return -toNum(v);
      if (node.op === '+') return +toNum(v);
      if (node.op === '!') return !v;
      return typeof v;
    }
    case 'bin': {
      if (node.op === '&&')
        return evaluate(node.left, scope, budget) && evaluate(node.right, scope, budget);
      if (node.op === '||')
        return evaluate(node.left, scope, budget) || evaluate(node.right, scope, budget);
      if (node.op === '??')
        return evaluate(node.left, scope, budget) ?? evaluate(node.right, scope, budget);
      const left = evaluate(node.left, scope, budget);
      const right = evaluate(node.right, scope, budget);
      // `===` and `!==` compare without converting; every other operator may turn an array into text.
      if (node.op !== '===' && node.op !== '!==') {
        chargeCoercion(budget, left);
        chargeCoercion(budget, right);
      }
      const v = binaryOp(node.op, left, right);
      if (typeof v === 'string') spend(budget, v.length);
      return v;
    }
    case 'cond':
      return evaluate(node.cond, scope, budget)
        ? evaluate(node.a, scope, budget)
        : evaluate(node.b, scope, budget);
    case 'member':
    case 'call': {
      const v = chainLink(node, scope, budget);
      return v === SKIP ? undefined : v;
    }
    case 'arrow':
      return (...vals: Value[]) => {
        if (++budget.depth > MAX_DEPTH) throw new ExprError('Calls nested too deeply');
        try {
          const inner: Scope = Object.assign(Object.create(null) as Scope, scope);
          node.params.forEach((p, i) => (inner[p] = vals[i]));
          return evaluate(node.body, inner, budget);
        } finally {
          budget.depth--;
        }
      };
  }
}

/**
 * The value of one expression's source, with `scope` holding the names the
 * template gave it, such as `{ x: 64, i: 0 }` inside `{#each [64, …] as x, i}`,
 * and `budget` the drawing's shared budget (a fresh one when the expression
 * stands alone). Throws `ExprError` for anything it does not support, refuses
 * to run or cannot afford; a native error the expression caused is turned
 * into one too, so a drawing never fails the export it is part of.
 */
export function evalExpr(src: string, scope: Scope = {}, budget: Budget = drawingBudget()): Value {
  try {
    return evaluate(parseExpr(src), scope, budget);
  } catch (error) {
    if (error instanceof ExprError) throw error;
    throw new ExprError(error instanceof Error ? error.message : String(error));
  }
}
