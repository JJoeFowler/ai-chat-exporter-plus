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
 * and the root element.
 */
import { ExprError, evalExpr, matchBrace } from './expr';

/** The names an expression can see: the variables of the `#each` blocks around it. */
type Scope = Record<string, unknown>;

/**
 * One piece of the markup: plain text, an `{expression}` (with the attribute
 * it is the value of, when it is one), or one of the block tags
 * `{#each …}`, `{#if …}`, `{:else if …}`, `{:else}`, `{/each}`, `{/if}`.
 */
type TemplateToken =
  | { t: 'text'; s: string }
  | { t: 'expr'; src: string; attr: string | null }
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
  | { type: 'expr'; src: string; attr: string | null }
  | { type: 'each'; src: string; item: string; index: string | null; body: TemplateNode[] }
  | { type: 'if'; branches: { src: string | null; body: TemplateNode[] }[] };

/**
 * Marks an attribute whose value came out empty; JSX leaves such attributes
 * out. The null characters cannot occur in real markup, so the marker cannot
 * clash with text.
 */
const OMIT = '\u0000omit\u0000';

/**
 * The drawings inside one message's markup, in order: from `<svg` followed by
 * a space or `>` (so `<svgfoo>` does not match) to the nearest `</svg>`. The
 * drawings seen never nest, so the nearest closing tag is the right one.
 */
export const SVG_ELEMENT = /<svg[\s>][\s\S]*?<\/svg>/g;

/** A block tag's inside: `#each`, `#if`, `:else` or `/each`, and whatever follows the word. */
const BLOCK_TAG = /^([#:/])(\w+)\s*([\s\S]*)$/;

/** The `if …` after `:else`, which makes it an `{:else if …}`. */
const ELSE_IF = /^if\s+([\s\S]+)$/;

/** The attribute name at the end of the text before an expression, as in `cx=` before `{x}`. */
const ATTRIBUTE_BEFORE = /([\w:-]+)=\s*$/;

/** A key in parentheses at the end of an `#each` head, `(item.id)`, which only matters for re-rendering. */
const EACH_KEY = /\(.*\)\s*$/;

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
 * or an expression. A `{` with no matching `}` is kept as text, and so is a
 * block word this does not know, so odd markup passes through unchanged.
 */
function tokenizeTemplate(src: string): TemplateToken[] {
  const out: TemplateToken[] = [];
  let text = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] !== '{') {
      text += src[i++];
      continue;
    }
    let end: number;
    try {
      end = matchBrace(src, i);
    } catch {
      text += src[i++];
      continue;
    }
    const inner = src.slice(i + 1, end).trim();
    if (text) out.push({ t: 'text', s: text });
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
    } else {
      // An attribute value when the text before it ends with `name=`
      const attr = ATTRIBUTE_BEFORE.exec(text)?.[1] ?? null;
      out.push({ t: 'expr', src: inner, attr });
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
 * `{/if}`. A closing or `:else` tag with nothing open is an `ExprError`.
 */
function buildTree(tokens: TemplateToken[]): TemplateNode[] {
  let k = 0;
  /** Nodes up to, not including, the first token whose kind is in `stops`. */
  const block = (stops: TemplateToken['t'][]): TemplateNode[] => {
    const nodes: TemplateNode[] = [];
    for (let tok = tokens[k]; tok && !stops.includes(tok.t); tok = tokens[k]) {
      k++;
      switch (tok.t) {
        case 'text':
          nodes.push({ type: 'text', s: tok.s });
          break;
        case 'expr':
          nodes.push({ type: 'expr', src: tok.src, attr: tok.attr });
          break;
        case 'each': {
          const body = block(['endeach']);
          k++;
          nodes.push({ type: 'each', src: tok.src, item: tok.item, index: tok.index, body });
          break;
        }
        case 'if': {
          const branches: { src: string | null; body: TemplateNode[] }[] = [
            { src: tok.src, body: block(['elseif', 'else', 'endif']) },
          ];
          for (let b = tokens[k]; b && b.t !== 'endif'; b = tokens[k]) {
            k++;
            branches.push({
              src: b.t === 'elseif' ? b.src : null,
              body: block(['elseif', 'else', 'endif']),
            });
          }
          k++;
          nodes.push({ type: 'if', branches });
          break;
        }
        default:
          throw new ExprError(`Unexpected {${tok.t}}`);
      }
    }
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

/**
 * An expression's value as markup text, the way JSX shows it: an array's
 * items joined, nothing for null, undefined or false, and strings, numbers
 * and booleans as text.
 */
function show(v: unknown): string {
  if (Array.isArray(v)) return v.map(show).join('');
  if (v === null || v === undefined || v === false) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  // An object or a function has no sensible text form in a drawing.
  return typeof v === 'object' ? JSON.stringify(v) : '';
}

/**
 * The tree run into plain markup. An expression in text is escaped; as an
 * attribute value it is quoted and escaped, a `style` object becomes CSS, and
 * an empty value is marked with `OMIT` so `expandTemplate` drops the
 * attribute. An `#each` renders its body once per item, with the item and its
 * index added to a fresh scope; an `#if` renders its first branch whose
 * condition holds.
 */
function render(nodes: TemplateNode[], scope: Scope): string {
  let out = '';
  for (const n of nodes) {
    if (n.type === 'text') out += n.s;
    else if (n.type === 'expr') {
      const v = evalExpr(n.src, scope);
      if (!n.attr) out += escText(show(v));
      else if (v === null || v === undefined || v === false) out += OMIT;
      else if (n.attr === 'style' && typeof v === 'object' && !Array.isArray(v)) {
        const css = Object.entries(v as Scope).map(([k, val]) => `${kebab(k)}:${show(val)}`);
        out += `"${escAttr(css.join(';'))}"`;
      } else out += `"${escAttr(Array.isArray(v) ? v.map(show).join(' ') : show(v))}"`;
    } else if (n.type === 'each') {
      const list = evalExpr(n.src, scope);
      const items: unknown[] = Array.isArray(list) ? list : [];
      items.forEach((item, i) => {
        const inner: Scope = Object.assign(Object.create(null) as Scope, scope, { [n.item]: item });
        if (n.index) inner[n.index] = i;
        out += render(n.body, inner);
      });
    } else {
      const branch = n.branches.find((b) => b.src === null || evalExpr(b.src, scope));
      if (branch) out += render(branch.body, scope);
    }
  }
  return out;
}

/**
 * Runs the template blocks and `{expressions}`; what is left holds literal
 * values only. Attributes marked with `OMIT` are removed with the space
 * before them, so `<rect fill={null} x="1"/>` becomes `<rect x="1"/>`.
 */
export function expandTemplate(markup: string): string {
  return render(buildTree(tokenizeTemplate(markup)), {}).replace(
    new RegExp(`\\s[\\w:-]+=\\s*${OMIT}`, 'g'),
    '',
  );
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
 * An opening or self-closing tag: its name, then its attributes (anything up
 * to the closing `>` that is not another `<` or `>`), then an optional `/`.
 * Closing tags (`</g>`) do not match, as they have no attributes to rename.
 */
const TAG = /<([a-zA-Z][\w:-]*)(\s[^<>]*?)?(\/?)>/g;

/**
 * An attribute name inside a tag: a space, then the name, checked to be
 * followed by `=` so words inside a quoted value are left alone.
 */
const ATTRIBUTE_NAME = /(\s)([A-Za-z_][\w:-]*)(?=\s*=)/g;

/** The root `<svg …>` tag with its attributes. */
const SVG_ROOT = /<svg\b([^>]*)>/;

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
 * JSX attribute names to SVG ones; the root gets a namespace, a colour and a
 * font, and loses its percent size. The colour and font are set on the root
 * only when the drawing did not set its own, so nothing it chose is changed.
 */
export function toValidSvg(
  svg: string,
  { ink = DEFAULT_INK, font = DEFAULT_FONT }: SvgOptions = {},
): string {
  const fixed = svg.replace(TAG, (_tag, name: string, attrs = '', close: string) => {
    const renamed = (attrs as string).replace(
      ATTRIBUTE_NAME,
      (_m, sp: string, attr: string) => sp + svgAttributeName(attr),
    );
    return `<${name}${renamed}${close}>`;
  });
  return fixed.replace(SVG_ROOT, (_m, attrs: string) => {
    let a = attrs.replace(PERCENT_SIZE, '');
    if (!/\sxmlns=/.test(a)) a += ' xmlns="http://www.w3.org/2000/svg"';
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
