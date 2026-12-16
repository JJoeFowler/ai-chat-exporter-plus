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
import { codeFences, WRITING_BLOCK } from '../text';
import { matchBrace } from './expr';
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
   * The drawing exactly as the reply wrote it: the template for a generative-UI
   * drawing, the code for an svg code block. What is saved, as inert text,
   * when the drawing cannot be made into a PNG.
   */
  source: string;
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

/** Outside a drawing, the start of one: `<svg` followed by a space, `/` or `>` (so `<svgfoo>` does not match). */
const SVG_OPEN = /<svg(?=[\s/>])/g;

/**
 * Inside a drawing, the next thing that matters to where it ends: a comment,
 * a CDATA section, a closing `</svg>`, an opening `<svg`, any other tag, or a
 * `{` that starts a template expression.
 */
const INSIDE_SVG = /<!--|<!\[CDATA\[|<\/svg\s*>|<svg(?=[\s/>])|<[A-Za-z]|\{/g;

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

/**
 * The `ref` of an image component, `ref="turn773278image0"` (or as a JSX
 * string): the search result it shows, matched against each picture's `refs`.
 * This is how ChatGPT writes its image tags (seen 2026-12-16).
 */
const PICTURE_REF = /\bref=(?:"([^"]*)"|\{\s*["'`]([^"'`]*)["'`]\s*\})/;

/** The `index={n}` of an image component: which picture of the one list it shows, when it has no `ref`. */
const PICTURE_INDEX = /\bindex=\{\s*(\d+)\s*\}/;

/**
 * Picture file extensions that are kept as the first guess when the original's
 * URL ends in one: the ones `util/image-type.ts` can confirm from the bytes. SVG
 * is not among them: a picture is never saved as an .svg, which would open as a
 * live document.
 */
const PICTURE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'];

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

/**
 * One entry of an image component's list, kept in its place so that
 * `index={n}` always means the n-th entry the reply had: a picture to save
 * (it has an OpenAI copy), a plain link to its original (it has only that),
 * or nothing at all (it has neither).
 */
export type PictureSlot = (
  { kind: 'picture'; picture: GenuiPicture } | { kind: 'link'; markdown: string } | { kind: 'none' }
) & {
  /** The search results it is, as the reply's image tags name them (`turn773278image0`). */
  refs: string[];
};

/** What a reply's image search found: each component result's list, every entry in its place. */
export interface GenuiPictures {
  groups: PictureSlot[][];
}

/**
 * The pictures the reply's image components resolved to, from the metadata as
 * schema.ts parsed it (`model_dil_v2`), kept per component result and in
 * order, entries without an OpenAI copy included (`PictureSlot`). Only
 * OpenAI's copy (`content_url` on images.openai.com) is ever downloaded; a
 * picture without one becomes a plain link to its original, so nothing here
 * reaches any other host.
 */
export function genuiPictures(genui: RawGenui | null | undefined): GenuiPictures {
  const results = genui?.appData?.opGenui?.componentResults ?? {};
  const out: GenuiPictures = { groups: [] };
  for (const result of Object.values(results)) {
    const images = result.state?.images;
    if (!images?.length) continue;
    out.groups.push(
      images.map((image): PictureSlot => {
        const original = image.original_content_url || null;
        const alt = plain(image.title ?? '') || 'Image';
        const url = image.content_url ?? '';
        const refs = image.refs.flatMap((r) =>
          r.turn_index !== null &&
          r.turn_index !== undefined &&
          r.ref_type &&
          r.ref_index !== null &&
          r.ref_index !== undefined
            ? [`turn${r.turn_index}${r.ref_type}${r.ref_index}`]
            : [],
        );
        if (!isPictureUrl(url)) {
          return original && /^https?:\/\//i.test(original)
            ? { kind: 'link', markdown: `[${linkText(alt)}](<${original}>)`, refs }
            : { kind: 'none', refs };
        }
        const ext = URL_EXTENSION.exec(original ?? '')?.[1]?.toLowerCase() ?? '';
        return {
          kind: 'picture',
          refs,
          picture: {
            kind: 'picture',
            url,
            original: original && original !== url ? original : null,
            alt,
            extension: PICTURE_EXTENSIONS.includes(ext) ? ext.replace('jpeg', 'jpg') : 'jpg',
          },
        };
      }),
    );
  }
  return out;
}

/**
 * ChatGPT's `<CodeBlock language="…">` tags as fenced code blocks, so the code
 * reads as code in every note (and a `mermaid` block is drawn by Obsidian and
 * GitHub). The fence is longer than any backtick run inside the code. Only
 * the line break right after the opening tag and the one before the closing
 * tag (with its indentation) are dropped; the code's own spacing is kept. A
 * tag inside code (a fenced or inline example of the component) is left as
 * written.
 */
function codeBlockTags(markup: string): string {
  const code = codeRanges(markup);
  return markup.replace(
    CODE_BLOCK_TAG,
    (match: string, attrs: string, body: string, offset: number) => {
      if (inCode(code, offset)) return match;
      const language = CODE_BLOCK_LANGUAGE.exec(attrs);
      const longest = Math.max(2, ...[...body.matchAll(BACKTICKS)].map((r) => r[0].length));
      const fence = '`'.repeat(longest + 1);
      const lines = body.replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '');
      return `\n\n${fence}${language?.[1] ?? language?.[2] ?? ''}\n${lines}\n${fence}\n\n`;
    },
  );
}

/**
 * Where code sits in the text, as [start, end) offsets in order: its fenced
 * blocks (in block quotes and list items too), its inline code spans, and its
 * canvases (`<WritingBlock>`), whose content is saved as a file of its own and
 * must reach it exactly as written, SVG and image tags included.
 */
function codeRanges(text: string): [number, number][] {
  const canvases = [...text.matchAll(WRITING_BLOCK)].map((m): [number, number] => [
    m.index,
    m.index + m[0].length,
  ]);
  const fences = codeFences(text)
    .map((f): [number, number] => [f.start, f.end])
    .filter(([start]) => !canvases.some(([a, b]) => start >= a && start < b));
  const outside = [...canvases, ...fences];
  const spans = [...text.matchAll(INLINE_CODE)]
    .map((m): [number, number] => [m.index, m.index + m[0].length])
    .filter(([start]) => !outside.some(([a, b]) => start >= a && start < b));
  return [...outside, ...spans].sort((a, b) => a[0] - b[0]);
}

/** Whether the text at `offset` is inside one of the code ranges. */
const inCode = (ranges: [number, number][], offset: number) =>
  ranges.some(([from, to]) => offset >= from && offset < to);

/** Where a tag ends (just after its `>`, and whether it closed itself with `/>`), or how scanning goes on. */
type TagEnd =
  | { end: number; selfClosing: boolean }
  /** Not a tag: a `<` came first. Scanning goes on from there. */
  | { resume: number }
  /** A quoted value never closes: nothing after it can be told apart. */
  | { stop: true };

/**
 * Finds every complete top-level drawing in `text`, `<svg …>` to its own
 * `</svg>`, outside the `code` ranges, in one pass. Tags are read whole, so a
 * `>` or `</svg>` inside a quoted attribute value, a `{…}` expression, a
 * comment or a CDATA section never ends a drawing, a self-closing `<svg … />`
 * inside one does not count as an opening, and two drawings in a row stay
 * two. Openings and closings are paired like brackets; one that never closes
 * (a reply cut off mid-drawing) is skipped, and a complete drawing inside it
 * still counts. Each character is read a bounded number of times: a `{` with
 * no matching `}` turns expression reading off for the rest of the text, and
 * a quote that never closes ends the scan.
 */
function svgDrawings(text: string, code: [number, number][]): [number, number][] {
  const pairs: [number, number][] = [];
  const open: number[] = [];
  let braces = true;

  /** Skips a `{…}` expression starting at `at`; returns where to go on from. */
  const skipBraces = (at: number): number => {
    if (!braces) return at + 1;
    try {
      return matchBrace(text, at) + 1;
    } catch {
      braces = false;
      return at + 1;
    }
  };

  /** The end of the tag whose name ends just before `from`. */
  const tagEnd = (from: number): TagEnd => {
    for (let j = from; j < text.length; j++) {
      const c = text[j];
      const afterEquals = /=\s*$/.test(text.slice(Math.max(from, j - 8), j));
      if ((c === '"' || c === "'") && afterEquals) {
        const close = text.indexOf(c, j + 1);
        if (close < 0) return { stop: true };
        j = close;
      } else if (c === '{' && (afterEquals || /\s/.test(text[j - 1] ?? ''))) j = skipBraces(j) - 1;
      else if (c === '>') return { end: j + 1, selfClosing: text[j - 1] === '/' };
      else if (c === '<') return { resume: j };
    }
    return { stop: true };
  };

  let i = 0;
  let codeAt = 0;
  scan: while (i < text.length) {
    if (!open.length) {
      SVG_OPEN.lastIndex = i;
      const m = SVG_OPEN.exec(text);
      if (!m) break;
      while (codeAt < code.length && (code[codeAt]?.[1] ?? 0) <= m.index) codeAt++;
      const range = code[codeAt];
      if (range && m.index >= range[0]) {
        i = range[1];
        continue;
      }
      const tag = tagEnd(m.index + 4);
      if ('stop' in tag) break;
      if ('resume' in tag) i = tag.resume;
      else {
        if (!tag.selfClosing) open.push(m.index);
        i = tag.end;
      }
      continue;
    }
    INSIDE_SVG.lastIndex = i;
    const m = INSIDE_SVG.exec(text);
    if (!m) break;
    const at = m.index;
    const token = m[0];
    switch (true) {
      case token === '<!--':
      case token === '<![CDATA[': {
        const close = text.indexOf(token === '<!--' ? '-->' : ']]>', at + token.length);
        if (close < 0) break scan;
        i = close + 3;
        break;
      }
      case token === '{':
        i = skipBraces(at);
        break;
      case token.startsWith('</'): {
        const start = open.pop();
        if (start !== undefined) pairs.push([start, at + token.length]);
        i = at + token.length;
        break;
      }
      default: {
        const tag = tagEnd(at + token.length);
        if ('stop' in tag) break scan;
        if ('resume' in tag) i = tag.resume;
        else {
          if (token === '<svg' && !tag.selfClosing) open.push(at);
          i = tag.end;
        }
      }
    }
  }
  // The outermost complete drawings: a pair inside another is part of it.
  pairs.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const pair of pairs) if (!out.length || pair[0] >= (out.at(-1)?.[1] ?? 0)) out.push(pair);
  return out;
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
  for (const [start, close] of svgDrawings(text, codeRanges(text))) {
    const source = text.slice(start, close);
    const caption = CAPTION_AFTER.exec(text.slice(close));
    const end = close + (caption?.[0].length ?? 0);
    edits.push({
      start,
      end,
      make: () => {
        const captionText = caption ? plain(caption[1] ?? '') : '';
        const alt = captionText || `Diagram ${visuals.length + 1}`;
        let drawing: GenuiDrawing;
        try {
          drawing = { kind: 'drawing', svg: genuiSvgToSvg(source), source, alt };
        } catch {
          // Any failure costs this drawing only, never the chat: its source is kept as text.
          drawing = { kind: 'drawing', svg: source, source, sourceOnly: true, alt };
        }
        const key = add(drawing);
        return `\n\n${link(alt, key)}\n\n${captionText ? `*${captionText}*\n\n` : ''}`;
      },
    });
  }
  // Only a finished block at the top level is one the page draws; an unfinished one stays code.
  for (const fence of codeFences(text)) {
    if (!fence.closed || !fence.topLevel) continue;
    if (fence.language !== 'svg' || !/<svg[\s>]/.test(fence.body)) continue;
    const caption = CAPTION_AFTER.exec(text.slice(fence.end));
    edits.push({
      start: fence.end,
      end: fence.end + (caption?.[0].length ?? 0),
      make: () => {
        const captionText = caption ? plain(caption[1] ?? '') : '';
        const alt = captionText || 'SVG preview';
        // Plain SVG as written: no template is run, its braces are CSS, not expressions.
        const source = fence.body.trim();
        const key = add({ kind: 'drawing', svg: toValidSvg(source), source, alt });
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
  const { groups } = genuiPictures(genui);
  const keys = new Map<GenuiPicture, string>();
  for (const slot of groups.flat())
    if (slot.kind === 'picture') keys.set(slot.picture, add(slot.picture));
  /** The markdown a slot shows as: its saved picture, its link, or nothing. */
  const shown = (slot: PictureSlot) =>
    slot.kind === 'picture'
      ? link(slot.picture.alt, keys.get(slot.picture) ?? '')
      : slot.kind === 'link'
        ? slot.markdown
        : '';
  /** Each search result's entry, by the name the image tags use for it. */
  const byRef = new Map<string, PictureSlot>();
  for (const slot of groups.flat())
    for (const ref of slot.refs) if (!byRef.has(ref)) byRef.set(ref, slot);
  // `index` alone does not say which list it means, so it is used only when there is one.
  const indexed = groups.length === 1 ? (groups[0] ?? []) : [];
  const placed = new Set<PictureSlot>();
  const pictureCode = codeRanges(text);
  text = text.replace(PICTURE_TAG, (tag: string, _name: string, attrs: string, offset: number) => {
    if (inCode(pictureCode, offset) || !groups.length) return tag;
    const ref = PICTURE_REF.exec(attrs);
    const slot = ref
      ? byRef.get(ref[1] ?? ref[2] ?? '')
      : indexed[Number(PICTURE_INDEX.exec(attrs)?.[1])];
    if (!slot) return '';
    // The same entry shown twice links to the same file twice.
    placed.add(slot);
    const markdown = shown(slot);
    return markdown ? `\n\n${markdown}\n\n` : '';
  });
  const rest = groups
    .flat()
    .filter((slot) => !placed.has(slot))
    .map(shown)
    .filter(Boolean);
  if (rest.length) text = `${text.trimEnd()}\n\n${rest.join('\n\n')}`;

  return { text, visuals };
}
