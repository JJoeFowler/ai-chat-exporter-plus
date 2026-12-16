/**
 * Drawings and pictures in ChatGPT's generative-UI replies, which the page
 * shows but the reply's Markdown does not hold as images (seen 2026-12-15;
 * docs/platforms-chatgpt.md, section 8):
 *
 * - `<svg>` drawings written inline in the layout markup, often followed by a
 *   `<caption>`. They become PNG files placed where the drawing was.
 * - a code block marked `svg` at the top level of a reply, which the page
 *   shows drawn, with a toggle to its code. The code stays and a preview of
 *   it follows the block.
 * - pictures from an image search, kept in
 *   `metadata.model_dil_v2.appData.opGenui.componentResults.<id>.state.images`
 *   with OpenAI's copy (`content_url`) and the original (`original_content_url`).
 *   They become image files placed where their image component was, or after
 *   the reply when that cannot be told.
 *
 * Code is never touched: an `<svg>` or an image tag inside a fenced code block
 * or an inline code span is an example to keep, not a visual. ChatGPT's own
 * `<CodeBlock language="…">` tag becomes a fenced code block first, so its
 * contents are protected the same way.
 *
 * Each visual is marked in the text as `![alt](cc-attachment:<id>)`; the
 * renderer swaps that for the saved file's path. This runs on the reply's raw
 * text, before `cleanAnswer`, because the cleanup strips layout tags line by
 * line and would take the drawings' `<text>` labels with them.
 */
import type { RawGenui } from '../schema';
import { codeFences } from '../text';
import { genuiSvgToSvg, toValidSvg } from './svg';

/**
 * The link target that the renderer replaces with a saved file's path. The
 * renderer (render/markdown.ts) spells the same scheme out itself, as render/
 * does not import platform code.
 */
export const INLINE_SCHEME = 'cc-attachment:';

/** Where search pictures are read from: OpenAI's own copies, and nowhere else. */
export const PICTURE_ORIGIN = 'https://images.openai.com';

/** A drawing taken out of a reply, ready to be drawn into a PNG. */
export interface GenuiDrawing {
  kind: 'drawing';
  /** Plain SVG, ready to render; or, when `sourceOnly`, the drawing's markup exactly as the reply had it. */
  svg: string;
  /**
   * The template could not be run (something unsupported, broken or too
   * costly): the source is saved as inert text, never drawn or opened as SVG.
   */
  sourceOnly?: true;
  /** The caption the page showed under it, or "Diagram N" when it had none. */
  alt: string;
}

/** A picture an image search put in a reply. */
export interface GenuiPicture {
  kind: 'picture';
  /** OpenAI's copy of the picture, always on images.openai.com (`isPictureUrl`). */
  url: string;
  /** The picture on its own site: kept for the record, never fetched. */
  original: string | null;
  /** The picture's title as plain text, or "Image" when it had none. */
  alt: string;
  /** A first guess at the file extension, from the original's URL, else `jpg`; the adapter corrects it from the bytes. */
  extension: string;
}

/** Either kind of visual. */
export type GenuiVisual = GenuiDrawing | GenuiPicture;

/** What `extractGenuiVisuals` gives back for one reply. */
export interface GenuiVisuals {
  /** The reply's text with every visual replaced by an inline image link. */
  text: string;
  /** In order of appearance; `key` is unique within the message. */
  visuals: { key: string; visual: GenuiVisual }[];
}

/**
 * A `<caption>` directly after a drawing, with only whitespace between them;
 * the caption's inner text is the first group. Anchored, as it is tried on the
 * text right after each drawing.
 */
const CAPTION_AFTER = /^\s*<caption\b[^>]*>([\s\S]*?)<\/caption>/;

/** The start of a drawing: `<svg` followed by a space or `>` (so `<svgfoo>` does not match). */
const SVG_START = /<svg[\s>]/g;

/** An opening `<svg` or a closing `</svg>`, counted to find where a drawing with drawings inside it ends. */
const SVG_TAG = /<svg[\s>]|<\/svg>/g;

/**
 * ChatGPT's code block component, `<CodeBlock language="mermaid">…</CodeBlock>`:
 * its attributes (group 1) and its code (group 2).
 */
const CODE_BLOCK_TAG = /<CodeBlock\b((?:[^>"{]|"[^"]*"|\{[^}]*\})*)>([\s\S]*?)<\/CodeBlock>/g;

/** The `language` of a `<CodeBlock>`, quoted (`language="svg"`) or as a JSX string (`language={"svg"}`). */
const CODE_BLOCK_LANGUAGE = /\blanguage=(?:"([^"]*)"|\{\s*["'`]([^"'`]*)["'`]\s*\})/;

/** A run of backticks, to choose a fence longer than any inside the code. */
const BACKTICKS = /`+/g;

/**
 * An inline code span on one line: a backtick run, then anything up to the
 * same run (a `` `<svg>` `` example). Kept to one line so that the backticks
 * of template literals inside a drawing cannot pair up across drawings.
 */
const INLINE_CODE = /(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g;

/**
 * A JSX component tag that shows pictures: `<AsyncImage …/>`, `<ImageGallery …/>`,
 * `<Image …/>`, a capitalised name containing `Image`. Its attributes (group 2)
 * may be quoted strings or `{…}` expressions, either of which can hold a `>`.
 * A self-closing tag ends at its `/>`; any other runs to its own closing tag,
 * so a self-closing tag can never swallow the text up to a later one.
 */
const PICTURE_TAG =
  /<((?=[A-Z])[A-Za-z]*Image[A-Za-z]*)\b((?:[^>"{]|"[^"]*"|\{[^}]*\})*?)(?:\/>|>(?:[\s\S]*?<\/\1>)?)/g;

/** The `index={n}` of an image component: which picture of the reply's list it shows. */
const PICTURE_INDEX = /\bindex=\{\s*(\d+)\s*\}/;

/** Picture file extensions that are kept when the original's URL ends in one. */
const PICTURE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'];

/**
 * A file extension at the end of a URL's path: a dot and three or four letters
 * or digits, followed by the query, the fragment or the end.
 */
const URL_EXTENSION = /\.([a-z0-9]{3,4})(?:[?#]|$)/i;

/** Any tag, to take markup out of a caption or a title. */
const ANY_TAG = /<[^>]*>/g;

/** Text without tags and with its whitespace collapsed, for a caption or a title used as link text. */
const plain = (s: string) => s.replace(ANY_TAG, '').replace(/\s+/g, ' ').trim();

/** Whether `value` is an address on images.openai.com with no user name or password in it. */
export function isPictureUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === PICTURE_ORIGIN && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Link text with its brackets and backslashes escaped, so it cannot end the link text early. */
const linkText = (s: string) => s.replace(/([\\[\]])/g, '\\$1');

/** The inline image link for a visual: `![alt](cc-attachment:key)`. */
const link = (alt: string, key: string) => `![${linkText(alt)}](${INLINE_SCHEME}${key})`;

/** What a reply's image search found: pictures to save, per component, and links for the rest. */
export interface GenuiPictures {
  /** Each component result's pictures, in order; only ones with an OpenAI copy. */
  groups: GenuiPicture[][];
  /** Pictures with no OpenAI copy: a plain link to where they came from, never fetched. */
  links: string[];
}

/**
 * The pictures the reply's image components resolved to, from the metadata as
 * schema.ts parsed it (`model_dil_v2`), kept per component result. Only
 * OpenAI's copy (`content_url` on images.openai.com) is ever downloaded; a
 * picture without one becomes a plain link to its original, so nothing here
 * reaches any other host.
 */
export function genuiPictures(genui: RawGenui | null | undefined): GenuiPictures {
  const results = genui?.appData?.opGenui?.componentResults ?? {};
  const out: GenuiPictures = { groups: [], links: [] };
  for (const result of Object.values(results)) {
    const group: GenuiPicture[] = [];
    for (const image of result.state?.images ?? []) {
      const original = image.original_content_url || null;
      const alt = plain(image.title ?? '') || 'Image';
      const url = image.content_url ?? '';
      if (!isPictureUrl(url)) {
        if (original && /^https?:\/\//i.test(original))
          out.links.push(`[${linkText(alt)}](<${original}>)`);
        continue;
      }
      const ext = URL_EXTENSION.exec(original ?? '')?.[1]?.toLowerCase() ?? '';
      group.push({
        kind: 'picture',
        url,
        original: original && original !== url ? original : null,
        alt,
        extension: PICTURE_EXTENSIONS.includes(ext) ? ext.replace('jpeg', 'jpg') : 'jpg',
      });
    }
    if (group.length) out.groups.push(group);
  }
  return out;
}

/**
 * ChatGPT's `<CodeBlock language="…">` tags as fenced code blocks, so the code
 * reads as code in every note (and a `mermaid` block is drawn by Obsidian and
 * GitHub). The fence is longer than any backtick run inside the code.
 */
function codeBlockTags(markup: string): string {
  return markup.replace(CODE_BLOCK_TAG, (_m, attrs: string, code: string) => {
    const language = CODE_BLOCK_LANGUAGE.exec(attrs);
    const longest = Math.max(2, ...[...code.matchAll(BACKTICKS)].map((r) => r[0].length));
    const fence = '`'.repeat(longest + 1);
    const body = code.replace(/^\n+/, '').replace(/\s+$/, '');
    return `\n\n${fence}${language?.[1] ?? language?.[2] ?? ''}\n${body}\n${fence}\n\n`;
  });
}

/** Where code sits in the text: its fenced blocks and its inline code spans, as [start, end) offsets. */
function codeRanges(text: string): [number, number][] {
  const fences = codeFences(text).map((f): [number, number] => [f.start, f.end]);
  const spans = [...text.matchAll(INLINE_CODE)]
    .map((m): [number, number] => [m.index, m.index + m[0].length])
    .filter(([start]) => !fences.some(([a, b]) => start >= a && start < b));
  return [...fences, ...spans];
}

/** Whether the text at `offset` is inside one of the code ranges. */
const inCode = (ranges: [number, number][], offset: number) =>
  ranges.some(([from, to]) => offset >= from && offset < to);

/**
 * The end of the drawing that starts at `start`, counting any drawings nested
 * inside it, or -1 when it never closes (a reply cut off mid-drawing).
 */
function svgEnd(text: string, start: number): number {
  SVG_TAG.lastIndex = start;
  let depth = 0;
  for (let m = SVG_TAG.exec(text); m; m = SVG_TAG.exec(text)) {
    depth += m[0] === '</svg>' ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
  }
  return -1;
}

/** One change to make to the reply's text: replace [start, end) with what `make` returns. */
interface Edit {
  start: number;
  end: number;
  make: () => string;
}

/**
 * Takes the drawings and pictures out of one reply's markup. `keyOf(n)` names
 * the n-th visual of the message (n from 1) and must be stable for the message.
 *
 * Each drawing, with a caption right after it, becomes a link and the caption
 * in italics; one whose template cannot be run is still taken out, as a
 * source-only drawing (`sourceOnly`), so the cleanup never mangles it. A
 * top-level `svg` code block keeps its code, followed by a preview of it.
 * Each picture goes where its image component stood (`index={n}` of the one
 * component result seen so far); pictures that cannot be placed that way go
 * after the reply, so none is lost.
 */
export function extractGenuiVisuals(
  markup: string,
  genui: RawGenui | null | undefined,
  keyOf: (n: number) => string,
): GenuiVisuals {
  const visuals: GenuiVisuals['visuals'] = [];
  const add = (visual: GenuiVisual) => {
    const key = keyOf(visuals.length + 1);
    visuals.push({ key, visual });
    return key;
  };
  let text = codeBlockTags(markup);

  // Drawings in the markup, and previews after top-level svg code blocks, in reading order.
  const edits: Edit[] = [];
  const code = codeRanges(text);
  let after = 0;
  for (const match of text.matchAll(SVG_START)) {
    const start = match.index;
    if (start < after || inCode(code, start)) continue;
    const close = svgEnd(text, start);
    if (close < 0) continue;
    const source = text.slice(start, close);
    const caption = CAPTION_AFTER.exec(text.slice(close));
    const end = close + (caption?.[0].length ?? 0);
    after = end;
    edits.push({
      start,
      end,
      make: () => {
        const captionText = caption ? plain(caption[1] ?? '') : '';
        const alt = captionText || `Diagram ${visuals.length + 1}`;
        let drawing: GenuiDrawing;
        try {
          drawing = { kind: 'drawing', svg: genuiSvgToSvg(source), alt };
        } catch {
          // Any failure costs this drawing only, never the chat: its source is kept as text.
          drawing = { kind: 'drawing', svg: source, sourceOnly: true, alt };
        }
        const key = add(drawing);
        return `\n\n${link(alt, key)}\n\n${captionText ? `*${captionText}*\n\n` : ''}`;
      },
    });
  }
  for (const fence of codeFences(text)) {
    if (fence.language !== 'svg' || !/<svg[\s>]/.test(fence.body)) continue;
    const caption = CAPTION_AFTER.exec(text.slice(fence.end));
    edits.push({
      start: fence.end,
      end: fence.end + (caption?.[0].length ?? 0),
      make: () => {
        const captionText = caption ? plain(caption[1] ?? '') : '';
        const alt = captionText || 'SVG preview';
        // Plain SVG as written: no template is run, its braces are CSS, not expressions.
        const key = add({ kind: 'drawing', svg: toValidSvg(fence.body.trim()), alt });
        return `\n**Preview:**\n\n${link(alt, key)}\n\n${captionText ? `*${captionText}*\n\n` : ''}`;
      },
    });
  }
  edits.sort((a, b) => a.start - b.start);
  let out = '';
  let last = 0;
  for (const edit of edits) {
    out += text.slice(last, edit.start) + edit.make();
    last = edit.end;
  }
  text = out + text.slice(last);

  // Pictures: each at its own image component when that can be told, the rest after the reply.
  const { groups, links } = genuiPictures(genui);
  const keys = new Map<GenuiPicture, string>();
  for (const picture of groups.flat()) keys.set(picture, add(picture));
  const indexed = groups.length === 1 ? (groups[0] ?? []) : [];
  const shown = new Set<GenuiPicture>();
  const pictureCode = codeRanges(text);
  text = text.replace(PICTURE_TAG, (tag: string, _name: string, attrs: string, offset: number) => {
    if (inCode(pictureCode, offset) || !keys.size) return tag;
    const picture = indexed[Number(PICTURE_INDEX.exec(attrs)?.[1])];
    if (!picture || shown.has(picture)) return '';
    shown.add(picture);
    return `\n\n${link(picture.alt, keys.get(picture) ?? '')}\n\n`;
  });
  const rest = [
    ...[...keys].filter(([picture]) => !shown.has(picture)).map(([p, key]) => link(p.alt, key)),
    ...links,
  ];
  if (rest.length) text = `${text.trimEnd()}\n\n${rest.join('\n\n')}`;

  return { text, visuals };
}
