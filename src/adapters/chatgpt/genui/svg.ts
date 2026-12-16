/**
 * The `<svg>` drawings ChatGPT writes inside its generative-UI markup, made
 * into plain SVG (docs/platforms-chatgpt.md, section 8). The markup is
 * JSX with Svelte-style blocks (seen 2026-12-15):
 *
 *   {#each [64,160,256] as x, i} … {/each}
 *   {#if i===0} … {:else if i===1} … {:else} … {/if}
 *   cx={x}   d={`M${x-20} 65`}   <text>{i}</text>   strokeWidth="2"
 *
 * and it leans on the page around it: `currentColor`, `width="100%"`, the
 * page's font. `genuiSvgToSvg` runs the blocks and expressions and fixes all
 * of that, so the drawing renders on its own. Pure string work: no DOM.
 *
 * The template is handled in three steps: `tokenizeTemplate` cuts the markup
 * into text, `{expression}` and block tokens, `buildTree` nests the blocks,
 * and `render` runs them into plain markup. `toValidSvg` then fixes the names
 * and the root element. One `Budget` covers a whole drawing, every expression
 * and loop round included, and the markup it builds is capped at
 * `MAX_MARKUP` characters.
 */
import {
  boundedFrom,
  drawingBudget,
  ExprError,
  evalExpr,
  matchBrace,
  spend,
  type Budget,
} from './expr';

/** The names an expression can see: the variables of the `#each` blocks around it. */
type Scope = Record<string, unknown>;

/**
 * One piece of the markup: plain text, an `{expression}` (with the attribute
 * it is the value of, when it is one), or one of the block tags
 * `{#each …}`, `{#if …}`, `{:else if …}`, `{:else}`, `{/each}`, `{/if}`.
 */
type TemplateToken =
  | { t: 'text'; s: string }
  | { t: 'expr'; src: string; attr: string | null; quoted: boolean }
  | { t: 'each'; src: string; item: string; index: string | null }
  | { t: 'if'; src: string }
  | { t: 'elseif'; src: string }
  | { t: 'else' }
  | { t: 'endeach' }
  | { t: 'endif' };

/**
 * The markup as a tree: text, an expression, an `#each` with the body it
 * repeats, or an `#if` with its branches in order (the `:else` branch has a
 * null condition).
 */
type TemplateNode =
  | { type: 'text'; s: string }
  | { type: 'expr'; src: string; attr: string | null; quoted: boolean }
  | { type: 'each'; src: string; item: string; index: string | null; body: TemplateNode[] }
  | { type: 'if'; branches: { src: string | null; body: TemplateNode[] }[] };

/**
 * Marks an attribute whose value came out empty; JSX leaves such attributes
 * out. The null characters cannot occur in real markup, so the marker cannot
 * clash with text.
 */
const OMIT = '\u0000omit\u0000';

/** A block tag's inside: `#each`, `#if`, `:else` or `/each`, and whatever follows the word. */
const BLOCK_TAG = /^([#:/])(\w+)\s*([\s\S]*)$/;

/** The `if …` after `:else`, which makes it an `{:else if …}`. */
const ELSE_IF = /^if\s+([\s\S]+)$/;

/** The attribute name at the end of the text before an expression, as in `cx=` before `{x}`. */
const ATTRIBUTE_BEFORE = /([\w:-]+)=\s*$/;

/** A key in parentheses at the end of an `#each` head, `(item.id)`, which only matters for re-rendering. */
const EACH_KEY = /\(.*\)\s*$/;

/** A JSX comment, `{/* … *\/}`, which shows nothing. */
const JSX_COMMENT = /^\/\*[\s\S]*\*\/$/;

/** A drawing's markup past this many characters is refused rather than built. */
const MAX_MARKUP = 2_000_000;

/** `{#each}` and `{#if}` blocks nested deeper than this are refused; real drawings nest two or three. */
const MAX_BLOCKS = 64;

/**
 * Where the markup read so far has left off: inside a tag or not, and inside
 * a quoted attribute value (the quote character) or not. A `>` inside a
 * quoted value (`aria-label="a > b"`) does not end the tag.
 */
interface TagState {
  inTag: boolean;
  quote: '"' | "'" | null;
}

/** Moves `state` past one character of plain markup text. */
function stepTag(state: TagState, ch: string): void {
  if (state.quote) {
    if (ch === state.quote) state.quote = null;
  } else if (state.inTag && (ch === '"' || ch === "'")) state.quote = ch;
  else if (ch === '<') state.inTag = true;
  else if (ch === '>') state.inTag = false;
}

/**
 * The parts of an `#each` head, `EXPR as item, index`: the list's expression,
 * the item's name and the index's name (null when there is none). The last
 * ` as ` is the separator, since the expression itself could contain one in a
 * string.
 */
function eachHead(head: string): { src: string; item: string; index: string | null } {
  const at = head.lastIndexOf(' as ');
  if (at < 0) throw new ExprError(`Bad #each: ${head}`);
  const [item, index] = head
    .slice(at + 4)
    .replace(EACH_KEY, '')
    .split(',')
    .map((s) => s.trim());
  if (!item) throw new ExprError(`Bad #each: ${head}`);
  return { src: head.slice(0, at), item, index: index || null };
}

/**
 * The markup's tokens. Text runs up to each `{`, and the matching `}` (found
 * with `matchBrace`, so braces inside strings do not count) ends a block tag
 * or an expression. A `{` with no matching `}` is an `ExprError`, as it is in
 * JSX: the drawing is broken, and finding that out at once keeps the scan
 * linear. A block word this does not know is kept as text.
 *
 * The tag state is followed through the plain text, so an expression knows
 * whether it is an attribute value: unquoted after `name=` inside a tag
 * (`cx={x}`, JSX), or inside a quoted value (`class="a {b}"`, Svelte, where
 * it is part of the text of the value).
 */
function tokenizeTemplate(src: string): TemplateToken[] {
  if (src.length > MAX_MARKUP) throw new ExprError('The drawing is too large');
  const out: TemplateToken[] = [];
  let text = '';
  const state: TagState = { inTag: false, quote: null };
  let i = 0;
  while (i < src.length) {
    const ch = src[i] as string;
    if (ch !== '{') {
      stepTag(state, ch);
      text += ch;
      i++;
      continue;
    }
    const end = matchBrace(src, i);
    const inner = src.slice(i + 1, end).trim();
    if (text) out.push({ t: 'text', s: text });
    if (JSX_COMMENT.test(inner)) {
      text = '';
      i = end + 1;
      continue;
    }
    const block = BLOCK_TAG.exec(inner);
    if (block) {
      const [, sigil, word, rest = ''] = block;
      if (sigil === '#' && word === 'each') out.push({ t: 'each', ...eachHead(rest) });
      else if (sigil === '#' && word === 'if') out.push({ t: 'if', src: rest });
      else if (sigil === ':' && word === 'else') {
        const elseIf = ELSE_IF.exec(rest);
        out.push(elseIf?.[1] ? { t: 'elseif', src: elseIf[1] } : { t: 'else' });
      } else if (sigil === '/' && word === 'each') out.push({ t: 'endeach' });
      else if (sigil === '/' && word === 'if') out.push({ t: 'endif' });
      else out.push({ t: 'text', s: src.slice(i, end + 1) });
    } else if (state.inTag && state.quote) {
      // Inside a quoted value: part of its text, escaped for the quotes around it.
      out.push({ t: 'expr', src: inner, attr: null, quoted: true });
    } else {
      // An attribute value only inside a tag, when the text before it ends with `name=`
      const attr = state.inTag ? (ATTRIBUTE_BEFORE.exec(text)?.[1] ?? null) : null;
      out.push({ t: 'expr', src: inner, attr, quoted: false });
    }
    text = '';
    i = end + 1;
  }
  if (text) out.push({ t: 'text', s: text });
  return out;
}

/**
 * The tokens nested into a tree: an `#each` holds everything up to its
 * `{/each}`, an `#if` holds each branch up to the next `{:else …}` or its
 * `{/if}`. A closing or `:else` tag with nothing open, a block that never
 * closes (a reply cut off mid-drawing), a branch after `{:else}` and blocks
 * nested past `MAX_BLOCKS` are each an `ExprError`, so a broken template is
 * kept as its source rather than drawn wrong.
 */
function buildTree(tokens: TemplateToken[]): TemplateNode[] {
  let k = 0;
  let depth = 0;
  /** Nodes up to, not including, the first token whose kind is in `stops`. */
  const block = (stops: TemplateToken['t'][]): TemplateNode[] => {
    if (++depth > MAX_BLOCKS) throw new ExprError('Blocks nested too deeply');
    const nodes: TemplateNode[] = [];
    for (let tok = tokens[k]; tok && !stops.includes(tok.t); tok = tokens[k]) {
      k++;
      switch (tok.t) {
        case 'text':
          nodes.push({ type: 'text', s: tok.s });
          break;
        case 'expr':
          nodes.push({ type: 'expr', src: tok.src, attr: tok.attr, quoted: tok.quoted });
          break;
        case 'each': {
          const body = block(['endeach']);
          if (tokens[k]?.t !== 'endeach') throw new ExprError('Unclosed {#each}');
          k++;
          nodes.push({ type: 'each', src: tok.src, item: tok.item, index: tok.index, body });
          break;
        }
        case 'if': {
          const branches: { src: string | null; body: TemplateNode[] }[] = [
            { src: tok.src, body: block(['elseif', 'else', 'endif']) },
          ];
          for (let b = tokens[k]; b && b.t !== 'endif'; b = tokens[k]) {
            if (branches.at(-1)?.src === null) throw new ExprError('A branch after {:else}');
            k++;
            branches.push({
              src: b.t === 'elseif' ? b.src : null,
              body: block(['elseif', 'else', 'endif']),
            });
          }
          if (tokens[k]?.t !== 'endif') throw new ExprError('Unclosed {#if}');
          k++;
          nodes.push({ type: 'if', branches });
          break;
        }
        default:
          throw new ExprError(`Unexpected {${tok.t}}`);
      }
    }
    depth--;
    return nodes;
  };
  return block([]);
}

/** Text made safe inside an element: `&`, `<` and `>` as entities. */
const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Text made safe inside a double-quoted attribute value: as for an element, plus `"`. */
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;');
/** `strokeWidth` → `stroke-width`: a dash and the lowercase letter before each capital. */
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CSS properties whose plain numbers have no unit, as React leaves them; others get `px`. */
const UNITLESS = new Set([
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'stop-opacity',
  'flood-opacity',
  'font-weight',
  'line-height',
  'z-index',
  'flex',
  'flex-grow',
  'flex-shrink',
  'order',
  'stroke-width',
  'stroke-miterlimit',
  'stroke-dashoffset',
  'stroke-dasharray',
]);

/**
 * The markup a drawing builds, written piece by piece. Each piece is checked
 * against `MAX_MARKUP` before it is added, so no single piece can take the
 * drawing past it, and every value a piece is made from spends a step of the
 * budget: an array shown many times costs each time it is walked.
 */
class Writer {
  private readonly parts: string[] = [];
  private length = 0;
  constructor(private readonly budget: Budget) {}

  /** Adds `text`, refusing the drawing when it would grow past `MAX_MARKUP`. */
  add(text: string): void {
    if (this.length + text.length > MAX_MARKUP) throw new ExprError('The drawing is too large');
    this.length += text.length;
    this.parts.push(text);
  }

  /**
   * Adds an expression's value as text, the way JSX shows it: an array's items
   * one after another, nothing for null, undefined or false, strings, numbers
   * and booleans as text, each escaped with `escape`. An object has no text
   * form in a drawing (React refuses it too), so it is an `ExprError` rather
   * than a JSON dump of whatever it holds. `separator` goes between the items
   * of an array (a space in an attribute value, as for a class list).
   */
  value(v: unknown, escape: (s: string) => string, separator = ''): void {
    spend(this.budget);
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (i && separator) this.add(separator);
        this.value(item, escape, separator);
      });
    } else if (v === null || v === undefined || v === false) return;
    else if (typeof v === 'string') this.add(escape(v));
    else if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint')
      this.add(String(v));
    else if (typeof v === 'object') throw new ExprError('An object cannot be shown as text');
  }

  /** Everything written so far. */
  toString(): string {
    return this.parts.join('');
  }
}

/** A `style` object's value as CSS: a nonzero number gets `px` unless the property is unitless, as in React. */
function cssValue(prop: string, v: unknown, budget: Budget): string {
  if (typeof v === 'number' && v !== 0 && !UNITLESS.has(prop)) return `${v}px`;
  const out = new Writer(budget);
  out.value(v, (s) => s);
  return out.toString();
}

/**
 * The tree run into plain markup, written to `out`. An expression in text is
 * escaped; inside a quoted attribute value it is escaped for the quotes too;
 * as an unquoted attribute value it is quoted and escaped, a `style` object
 * becomes CSS, and an empty value is marked with `OMIT` so `expandTemplate`
 * drops the attribute. An `#each` renders its body once per item of an array,
 * a string or anything with a `length` (Svelte's `{#each {length: 5} as _, i}`),
 * with the item and its index added to a fresh scope; null or undefined
 * render nothing, as in Svelte. An `#if` renders its first branch whose
 * condition holds. Every expression and loop round spends from `budget`.
 */
function render(nodes: TemplateNode[], scope: Scope, budget: Budget, out: Writer): void {
  for (const n of nodes) {
    if (n.type === 'text') out.add(n.s);
    else if (n.type === 'expr') {
      const v = evalExpr(n.src, scope, budget);
      if (!n.attr) out.value(v, n.quoted ? escAttr : escText);
      else if (v === null || v === undefined || v === false) out.add(OMIT);
      else if (n.attr === 'style' && typeof v === 'object' && !Array.isArray(v)) {
        const css = Object.entries(v as Scope).map(([k, val]) => {
          spend(budget);
          return `${kebab(k)}:${cssValue(kebab(k), val, budget)}`;
        });
        out.add(`"${escAttr(css.join(';'))}"`);
      } else {
        out.add('"');
        out.value(v, escAttr, ' ');
        out.add('"');
      }
    } else if (n.type === 'each') {
      const list = evalExpr(n.src, scope, budget);
      if (list === null || list === undefined) continue;
      const listLike =
        typeof list === 'string' ||
        Array.isArray(list) ||
        (typeof list === 'object' && typeof (list as { length?: unknown }).length === 'number');
      if (!listLike) throw new ExprError('{#each} needs a list');
      const items: unknown[] = Array.isArray(list)
        ? (list as unknown[])
        : boundedFrom(budget)(list);
      for (const [i, item] of items.entries()) {
        spend(budget);
        const inner: Scope = Object.assign(Object.create(null) as Scope, scope, { [n.item]: item });
        if (n.index) inner[n.index] = i;
        render(n.body, inner, budget, out);
      }
    } else {
      const branch = n.branches.find((b) => b.src === null || evalExpr(b.src, scope, budget));
      if (branch) render(branch.body, scope, budget, out);
    }
  }
}

/**
 * Runs the template blocks and `{expressions}`; what is left holds literal
 * values only. Attributes marked with `OMIT` are removed with the space
 * before them, so `<rect fill={null} x="1"/>` becomes `<rect x="1"/>`.
 */
export function expandTemplate(markup: string, budget: Budget = drawingBudget()): string {
  const out = new Writer(budget);
  render(buildTree(tokenizeTemplate(markup)), {}, budget, out);
  return out.toString().replace(new RegExp(`\\s[\\w:-]+=\\s*${OMIT}`, 'g'), '');
}

/** SVG attributes that really are camelCase; any other camelCase name is JSX for a kebab-case one. */
const SVG_CAMEL = new Set([
  'viewBox',
  'preserveAspectRatio',
  'gradientUnits',
  'gradientTransform',
  'patternUnits',
  'patternContentUnits',
  'patternTransform',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'refX',
  'refY',
  'clipPathUnits',
  'maskUnits',
  'maskContentUnits',
  'spreadMethod',
  'startOffset',
  'textLength',
  'lengthAdjust',
  'pathLength',
  'stdDeviation',
  'baseFrequency',
  'numOctaves',
  'kernelMatrix',
  'kernelUnitLength',
  'tableValues',
  'filterUnits',
  'primitiveUnits',
  'attributeName',
  'attributeType',
  'calcMode',
  'keyTimes',
  'keySplines',
  'keyPoints',
  'repeatCount',
  'repeatDur',
  'diffuseConstant',
  'specularConstant',
  'specularExponent',
  'surfaceScale',
  'targetX',
  'targetY',
  'xChannelSelector',
  'yChannelSelector',
  'limitingConeAngle',
  'pointsAtX',
  'pointsAtY',
  'pointsAtZ',
  'edgeMode',
  'stitchTiles',
  'requiredExtensions',
  'systemLanguage',
]);

/** JSX names whose SVG name is not just the kebab-case form. */
const RENAMED: Record<string, string> = { className: 'class', xlinkHref: 'href', htmlFor: 'for' };

/** A lowercase letter followed by a capital: the sign of a camelCase name. */
const CAMEL_CASE = /[a-z][A-Z]/;

/** The SVG name for an attribute the markup wrote in JSX: renamed, left as it is, or made kebab-case. */
const svgAttributeName = (name: string) =>
  RENAMED[name] ?? (SVG_CAMEL.has(name) || !CAMEL_CASE.test(name) ? name : kebab(name));

/**
 * An opening or self-closing tag: its name, then its attributes, then an
 * optional `/`. A quoted value is taken whole, so a `>` inside one (a title
 * like "a > b") does not end the tag. Closing tags (`</g>`) do not match, as
 * they have no attributes to rename.
 */
const TAG = /<([a-zA-Z][\w:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

/**
 * One whole attribute: a space, its name, then its quoted value kept as it
 * is. Matching the value too means a word inside it that looks like an
 * attribute (`aria-label="use strokeWidth=2"`) is never renamed.
 */
const ATTRIBUTE_NAME = /(\s)([A-Za-z_][\w:-]*)(\s*=\s*(?:"[^"]*"|'[^']*'))/g;

/** The root `<svg …>` tag with its attributes, including quoted values that hold a `>`. */
const SVG_ROOT = /<svg\b((?:[^<>"']|"[^"]*"|'[^']*')*)>/;

/** An `&` that does not start an entity such as `&amp;` or `&#38;`; JSX allows it, XML does not. */
const BARE_AMPERSAND = /&(?!#?\w+;)/g;

/** A `width` or `height` given in percent, which only meant something inside the chat column. */
const PERCENT_SIZE = /\s(width|height)="[\d.]*%"/g;

/** How a drawing that stands on its own should look in place of the chat page. */
export interface SvgOptions {
  /** What `currentColor` was on the page: the colour of its text. */
  ink?: string;
  /** The page's font, which a drawing on its own would not have. */
  font?: string;
}

/** Dark grey for `currentColor`: readable on the white background the PNG gets. */
export const DEFAULT_INK = '#1f2937';
/** A system sans-serif stack, close to the chat page's font; without it SVG text falls back to Times. */
export const DEFAULT_FONT =
  'system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';

/**
 * JSX attribute names to SVG ones, any bare `&` escaped, and any `<` inside a quoted value; the root gets a
 * namespace (and the xlink one when `xlink:` is used), a colour and a font,
 * and loses its percent size. The colour and font are set on the root only
 * when the drawing did not set its own, so nothing it chose is changed.
 */
export function toValidSvg(
  svg: string,
  { ink = DEFAULT_INK, font = DEFAULT_FONT }: SvgOptions = {},
): string {
  const fixed = svg
    .replace(BARE_AMPERSAND, '&amp;')
    .replace(TAG, (_tag, name: string, attrs = '', close: string) => {
      // A `<` inside a quoted value is fine in JSX and HTML but not in XML.
      const renamed = (attrs as string).replace(
        ATTRIBUTE_NAME,
        (_m, sp: string, attr: string, value: string) =>
          sp + svgAttributeName(attr) + value.replace(/</g, '&lt;'),
      );
      return `<${name}${renamed}${close}>`;
    });
  return fixed.replace(SVG_ROOT, (_m, attrs: string) => {
    let a = attrs.replace(PERCENT_SIZE, '');
    if (!/\sxmlns=/.test(a)) a += ' xmlns="http://www.w3.org/2000/svg"';
    if (/\sxlink:/.test(fixed) && !/\sxmlns:xlink=/.test(a))
      a += ' xmlns:xlink="http://www.w3.org/1999/xlink"';
    if (!/\scolor=/.test(a)) a += ` color="${ink}"`;
    if (!/\sfont-family=/.test(a)) a += ` font-family="${font}"`;
    return `<svg${a}>`;
  });
}

/**
 * A GenUI drawing as plain SVG: the template run, then the names and the root
 * fixed. Throws `ExprError` for markup it cannot evaluate, which callers take
 * as a sign to keep the drawing as it was.
 */
export function genuiSvgToSvg(markup: string, options?: SvgOptions): string {
  return toValidSvg(expandTemplate(markup), options);
}
