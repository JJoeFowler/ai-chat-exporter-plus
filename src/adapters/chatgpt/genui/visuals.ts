/**
 * Drawings in ChatGPT's generative-UI replies, which the page shows but the
 * reply's Markdown does not hold as images (seen 2026-12-15;
 * docs/platforms-chatgpt.md, section 8):
 *
 * - `<svg>` drawings written inline in the layout markup, often followed by a
 *   `<caption>`. They become PNG files placed where the drawing was.
 * - a code block marked `svg` at the top level of a reply, which the page
 *   shows drawn, with a toggle to its code. The code stays and a preview of
 *   it follows the block.
 *
 * Code is never touched: an `<svg>` inside a fenced code block, an inline code
 * span or a canvas is an example to keep, not a visual. ChatGPT's own
 * `<CodeBlock language="…">` tag becomes a fenced code block first
 * (`codeBlockTags` in ../text), so its contents are protected the same way.
 *
 * Each visual is marked in the text as `![alt](cc-attachment:<id>)`; the
 * renderer swaps that for the saved file's path. This runs on the reply's raw
 * text, before `cleanAnswer`, because the cleanup strips layout tags line by
 * line and would take the drawings' `<text>` labels with them.
 */
import { codeBlockTags, codeFences, codeRanges } from '../text';
import { matchBrace } from './expr';
import { genuiSvgToSvg, toValidSvg } from './svg';

/**
 * The link target that the renderer replaces with a saved file's path. The
 * renderer (render/markdown.ts) spells the same scheme out itself, as render/
 * does not import platform code.
 */
export const INLINE_SCHEME = 'cc-attachment:';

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

/** What `extractGenuiVisuals` gives back for one reply. */
/** The words the extractor writes into a note, in the note's language. */
export interface VisualLabels {
  /** Link text for a drawing without a caption: "Diagram 3". */
  diagram: (n: number) => string;
  /** The line before the preview of an `svg` code block: "Preview". */
  preview: string;
  /** Link text for that preview when it has no caption: "SVG preview". */
  svgPreview: string;
}

/** English, for tests and anything that runs without the extension's strings. */
export const ENGLISH_VISUAL_LABELS: VisualLabels = {
  diagram: (n) => `Diagram ${n}`,
  preview: 'Preview',
  svgPreview: 'SVG preview',
};

/** How one reply's visuals are taken out. */
export interface VisualOptions {
  /**
   * Whether a top-level `svg` code block also gets a drawn preview. ChatGPT
   * draws one only in a generative-UI reply; in any other answer the block is
   * just code, and adding a picture would change what the reply showed.
   */
  previews?: boolean;
  labels?: VisualLabels;
}

export interface GenuiVisuals {
  /** The reply's text with every visual replaced by an inline image link. */
  text: string;
  /** In order of appearance; `key` is unique within the message. */
  visuals: { key: string; visual: GenuiDrawing }[];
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

/** Any tag, to take markup out of a caption. */
const ANY_TAG = /<[^>]*>/g;

/** Text without tags and with its whitespace collapsed, for a caption used as link text. */
const plain = (s: string) => s.replace(ANY_TAG, '').replace(/\s+/g, ' ').trim();

/** Link text with its brackets and backslashes escaped, so it cannot end the link text early. */
const linkText = (s: string) => s.replace(/([\\[\]])/g, '\\$1');

/** The inline image link for a visual: `![alt](cc-attachment:key)`. */
const link = (alt: string, key: string) => `![${linkText(alt)}](${INLINE_SCHEME}${key})`;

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
 * Takes the drawings out of one reply's markup. `keyOf(n)` names
 * the n-th visual of the message (n from 1) and must be stable for the message.
 *
 * Each drawing, with a caption right after it, becomes a link and the caption
 * in italics; one whose template cannot be run is still taken out, as a
 * source-only drawing (`sourceOnly`), so the cleanup never mangles it. A
 * top-level `svg` code block keeps its code, followed by a preview of it when
 * `previews` is on (a generative-UI reply). `labels` are the words it writes.
 */
export function extractGenuiVisuals(
  markup: string,
  keyOf: (n: number) => string,
  { previews = true, labels = ENGLISH_VISUAL_LABELS }: VisualOptions = {},
): GenuiVisuals {
  const visuals: GenuiVisuals['visuals'] = [];
  const add = (visual: GenuiDrawing) => {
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
        const alt = captionText || labels.diagram(visuals.length + 1);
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
  for (const fence of previews ? codeFences(text) : []) {
    if (!fence.closed || !fence.topLevel) continue;
    if (fence.language !== 'svg' || !/<svg[\s>]/.test(fence.body)) continue;
    const caption = CAPTION_AFTER.exec(text.slice(fence.end));
    edits.push({
      start: fence.end,
      end: fence.end + (caption?.[0].length ?? 0),
      make: () => {
        const captionText = caption ? plain(caption[1] ?? '') : '';
        const alt = captionText || labels.svgPreview;
        // Plain SVG as written: no template is run, its braces are CSS, not expressions.
        const source = fence.body.trim();
        const key = add({ kind: 'drawing', svg: toValidSvg(source), source, alt });
        return `\n**${linkText(labels.preview)}:**\n\n${link(alt, key)}\n\n${captionText ? `*${captionText}*\n\n` : ''}`;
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

  return { text, visuals };
}
