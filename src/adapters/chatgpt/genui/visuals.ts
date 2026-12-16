/**
 * Drawings and pictures in ChatGPT's generative-UI replies, which the page
 * shows but the reply's Markdown does not hold as images (seen 2026-12-15;
 * docs/platforms-chatgpt.md, section 8):
 *
 * - `<svg>` drawings written inline in the layout markup, often followed by a
 *   `<caption>`. They become PNG files placed where the drawing was.
 * - pictures from an image search, kept in
 *   `metadata.model_dil_v2.appData.opGenui.componentResults.<id>.state.images`
 *   with OpenAI's copy (`content_url`) and the original (`original_content_url`).
 *   They become image files placed where the image component was, or after the
 *   reply when no component tag is found.
 *
 * Both are marked in the text as `![alt](cc-attachment:<id>)`; the renderer
 * swaps that for the saved file's path. This runs on the reply's raw text,
 * before `cleanAnswer`, because the cleanup strips layout tags line by line
 * and would take the drawings' `<text>` labels with them.
 */
import type { RawGenui } from '../schema';
import { ExprError } from './expr';
import { genuiSvgToSvg, SVG_ELEMENT } from './svg';

/**
 * The link target that the renderer replaces with a saved file's path. The
 * renderer (render/markdown.ts) spells the same scheme out itself, as render/
 * does not import platform code.
 */
export const INLINE_SCHEME = 'cc-attachment:';

/** A drawing taken out of a reply, ready to be drawn into a PNG. */
export interface GenuiDrawing {
  kind: 'drawing';
  /** Plain SVG, ready to render. */
  svg: string;
  /** The caption the page showed under it, or "Diagram N" when it had none. */
  alt: string;
}

/** A picture an image search put in a reply. */
export interface GenuiPicture {
  kind: 'picture';
  /** OpenAI's copy of the picture. */
  url: string;
  /** The picture on its own site, when OpenAI's copy is gone. */
  original: string | null;
  /** The picture's title as plain text, or "Image" when it had none. */
  alt: string;
  /** The file extension to save it under, from the original's URL, else `jpg`. */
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

/**
 * A JSX component tag that shows pictures: `<AsyncImage …/>`, `<ImageGallery …/>`,
 * `<Image …/>`. The name starts with a capital, as JSX components do, and
 * contains `Image`. Its attributes may be quoted strings or `{…}` expressions,
 * either of which can hold a `>`, so they are matched as such. A tag that is not
 * self-closing is taken with everything up to its closing tag.
 */
const PICTURE_TAG =
  /<([A-Z][A-Za-z]*Image[A-Za-z]*)\b(?:[^>"{]|"[^"]*"|\{[^}]*\})*\/?>(?:[\s\S]*?<\/\1>)?/g;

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

/**
 * The pictures the reply's image components resolved to, in order, from the
 * metadata as schema.ts parsed it (`model_dil_v2`). Pictures without any URL
 * are skipped and a picture listed twice is kept once.
 */
export function genuiPictures(genui: RawGenui | null | undefined): GenuiPicture[] {
  const results = genui?.appData?.opGenui?.componentResults ?? {};
  const out: GenuiPicture[] = [];
  const seen = new Set<string>();
  for (const result of Object.values(results)) {
    for (const image of result.state?.images ?? []) {
      const url = image.content_url || image.original_content_url;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const original = image.original_content_url || null;
      const ext = URL_EXTENSION.exec(original ?? '')?.[1]?.toLowerCase() ?? '';
      out.push({
        kind: 'picture',
        url,
        original: original && original !== url ? original : null,
        alt: plain(image.title ?? '') || 'Image',
        extension: PICTURE_EXTENSIONS.includes(ext) ? ext.replace('jpeg', 'jpg') : 'jpg',
      });
    }
  }
  return out;
}

/**
 * The inline image link for a visual, `![alt](cc-attachment:key)`, with the
 * brackets and backslashes of the alt text escaped so it cannot end the link
 * text early.
 */
const link = (alt: string, key: string) =>
  `![${alt.replace(/([\\[\]])/g, '\\$1')}](${INLINE_SCHEME}${key})`;

/**
 * Takes the drawings and pictures out of one reply's markup. `keyOf(n)` names
 * the n-th visual of the message (n from 1) and must be stable for the message.
 *
 * Each drawing, with a caption right after it, becomes a link and the caption
 * in italics; one that cannot be evaluated stays as it was. The pictures all
 * go where the first image component tag stood, as the page showed them
 * there; further such tags are removed, and with no tag they go after the
 * reply, so none is lost.
 */
export function extractGenuiVisuals(
  markup: string,
  genui: RawGenui | null | undefined,
  keyOf: (n: number) => string,
): GenuiVisuals {
  const visuals: GenuiVisuals['visuals'] = [];
  let text = markup;

  if (/<svg[\s>]/i.test(text)) {
    // Rebuild the text piece by piece: the text before each drawing, then its link.
    let out = '';
    let last = 0;
    for (const match of text.matchAll(SVG_ELEMENT)) {
      const start = match.index;
      let end = start + match[0].length;
      let svg: string;
      try {
        svg = genuiSvgToSvg(match[0]);
      } catch (error) {
        // Markup this cannot evaluate stays as it was.
        if (error instanceof ExprError) continue;
        throw error;
      }
      const caption = CAPTION_AFTER.exec(text.slice(end));
      const captionText = caption ? plain(caption[1] ?? '') : '';
      if (caption) end += caption[0].length;
      const key = keyOf(visuals.length + 1);
      const alt = captionText || `Diagram ${visuals.length + 1}`;
      visuals.push({ key, visual: { kind: 'drawing', svg, alt } });
      out += `${text.slice(last, start)}\n\n${link(alt, key)}\n\n${captionText ? `*${captionText}*\n\n` : ''}`;
      last = end;
    }
    text = out + text.slice(last);
  }

  const pictures = genuiPictures(genui);
  if (pictures.length) {
    const keyed = pictures.map((visual) => {
      const key = keyOf(visuals.length + 1);
      visuals.push({ key, visual });
      return link(visual.alt, key);
    });
    // All of them where the first image component stood; else after the reply.
    let placed = false;
    text = text.replace(PICTURE_TAG, () => {
      if (placed) return '';
      placed = true;
      return `\n\n${keyed.join('\n\n')}\n\n`;
    });
    if (!placed) text = `${text.trimEnd()}\n\n${keyed.join('\n\n')}`;
  }

  return { text, visuals };
}
