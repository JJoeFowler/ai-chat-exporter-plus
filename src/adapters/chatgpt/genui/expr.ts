/**
 * A small evaluator for the JavaScript expressions ChatGPT writes inside its
 * generative-UI markup: `{x}`, `{i===0 ? 5 : 3}`, ``{`M${x-20} 65`}``,
 * `{["a","b"][i]}`, `{Array.from({length:3})}`, `{Math.pow(j-3,2)*1.1}`,
 * `{arr.map((v,i) => v*i)}` (seen 2026-12-15).
 *
 * It never calls `eval` or `new Function`, which the extension's content
 * security policy forbids. Only the scope, a few safe globals and their own
 * methods can be reached; prototype plumbing is blocked.
 *
 * It works in three steps, each in its own section below: `tokenize` cuts the
 * source into tokens, `parseExpr` builds a syntax tree from them, and
 * `evaluate` walks the tree. Anything outside the supported subset throws
 * `ExprError`, which callers treat as "leave this drawing as it was".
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
 * Property names an expression may never read or set. Through them, code can
 * reach `Function` (`[].map.constructor`) or change shared prototypes, which
 * would let a model-written expression build and run code of its own.
 */
const BLOCKED = new Set([
  'constructor',
  '__proto__',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

/**
 * The only globals an expression can name, frozen so it cannot change them.
 * `Array`, `Object` and `JSON` are cut down to the harmless functions the
 * drawings use; `window`, `document`, `fetch` and the rest are simply absent,
 * so naming them is an `ExprError`.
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
  Array: Object.freeze({
    from: Array.from.bind(Array),
    isArray: Array.isArray,
    of: Array.of.bind(Array),
  }),
  Object: Object.freeze({ keys: Object.keys, values: Object.values, entries: Object.entries }),
  JSON: Object.freeze({ stringify: JSON.stringify }),
});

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

/** A backslash and the character it escapes, inside a quoted string. */
const ESCAPE = /\\(.)/g;

/** The character an escape like `\n` stands for; any other escaped character stands for itself. */
const unescapeChar = (ch: string | undefined): string =>
  ({ n: '\n', t: '\t', r: '\r', '0': '\0' })[ch ?? ''] ?? ch ?? '';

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
          s += unescapeChar(src[j + 1]);
          j += 2;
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
    const p = PUNCT.find((op) => src.startsWith(op, i));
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
  const toks = tokenize(src);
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
  const expression = (): Node => tryArrow() ?? ternary();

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
 * name like `toString` cannot reach `Object.prototype`.
 */
function lookup(name: string, scope: Scope): Value {
  if (Object.prototype.hasOwnProperty.call(scope, name)) return scope[name];
  if (Object.prototype.hasOwnProperty.call(SAFE_GLOBALS, name)) return SAFE_GLOBALS[name];
  throw new ExprError(`Unknown name ${name}`);
}

/**
 * `obj[key]`, refusing a blocked name and, like JavaScript, a property of
 * null or undefined (unless the access was optional, which `evaluate` handles).
 */
function getProp(obj: Value, key: Value): Value {
  if (obj === null || obj === undefined)
    throw new ExprError(`Cannot read ${String(key)} of ${String(obj)}`);
  const name = String(key);
  if (BLOCKED.has(name)) throw new ExprError(`Blocked property ${name}`);
  return (obj as Record<string, Value>)[name];
}

/**
 * The items `...v` stands for. Only arrays and strings, the iterables a drawing
 * uses; spreading anything else would mean running its own iterator code.
 */
function spreadable(v: Value): Value[] {
  if (typeof v === 'string' || Array.isArray(v)) return [...v];
  throw new ExprError('Only arrays and strings can be spread');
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

/**
 * The value of a syntax tree in `scope`, with JavaScript's meaning for every
 * node. A call's `this` is the object the method was read from, so
 * `[1, 2].join(",")` works; an arrow function becomes a real function that
 * evaluates its body in a new scope holding its parameters.
 */
function evaluate(node: Node, scope: Scope): Value {
  switch (node.type) {
    case 'lit':
      return node.v;
    case 'id':
      return lookup(node.name, scope);
    case 'tpl':
      return node.quasis.reduce((s, q, i) => {
        const e = node.exprs[i];
        return s + q + (e ? String(evaluate(e, scope)) : '');
      }, '');
    case 'array':
      return node.items.flatMap((it) =>
        it.type === 'spread' ? spreadable(evaluate(it.arg, scope)) : [evaluate(it, scope)],
      );
    case 'object': {
      const o: Scope = {};
      for (const [key, v] of node.props) {
        if (BLOCKED.has(key)) throw new ExprError(`Blocked key ${key}`);
        o[key] = evaluate(v, scope);
      }
      return o;
    }
    case 'spread':
      throw new ExprError('Spread outside a list');
    case 'un': {
      const v = evaluate(node.arg, scope);
      if (node.op === '-') return -toNum(v);
      if (node.op === '+') return +toNum(v);
      if (node.op === '!') return !v;
      return typeof v;
    }
    case 'bin': {
      if (node.op === '&&') return evaluate(node.left, scope) && evaluate(node.right, scope);
      if (node.op === '||') return evaluate(node.left, scope) || evaluate(node.right, scope);
      if (node.op === '??') return evaluate(node.left, scope) ?? evaluate(node.right, scope);
      return binaryOp(node.op, evaluate(node.left, scope), evaluate(node.right, scope));
    }
    case 'cond':
      return evaluate(node.cond, scope) ? evaluate(node.a, scope) : evaluate(node.b, scope);
    case 'member': {
      const obj = evaluate(node.obj, scope);
      if (node.optional && (obj === null || obj === undefined)) return undefined;
      return getProp(obj, evaluate(node.prop, scope));
    }
    case 'call': {
      let fn: Value;
      let self: Value;
      if (node.callee.type === 'member') {
        self = evaluate(node.callee.obj, scope);
        if (node.optional && (self === null || self === undefined)) return undefined;
        fn = getProp(self, evaluate(node.callee.prop, scope));
      } else fn = evaluate(node.callee, scope);
      if (typeof fn !== 'function') throw new ExprError('Not a function');
      if (fn === Function) throw new ExprError('Blocked function');
      const args = node.args.flatMap((a) =>
        a.type === 'spread' ? spreadable(evaluate(a.arg, scope)) : [evaluate(a, scope)],
      );
      return (fn as (...a: Value[]) => Value).apply(self, args);
    }
    case 'arrow':
      return (...vals: Value[]) => {
        const inner: Scope = Object.assign(Object.create(null) as Scope, scope);
        node.params.forEach((p, i) => (inner[p] = vals[i]));
        return evaluate(node.body, inner);
      };
  }
}

/**
 * The value of one expression's source, with `scope` holding the names the
 * template gave it, such as `{ x: 64, i: 0 }` inside `{#each [64, …] as x, i}`.
 * Throws `ExprError` for anything it does not support or refuses to run.
 */
export function evalExpr(src: string, scope: Scope = {}): Value {
  return evaluate(parseExpr(src), scope);
}
