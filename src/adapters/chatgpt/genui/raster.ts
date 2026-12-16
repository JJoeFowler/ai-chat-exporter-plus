/**
 * Draws an SVG into a PNG with the page's own renderer: the content script has
 * a DOM, an `Image` and a canvas. The result is a `data:` URL, which every
 * sink can save like any other link.
 *
 * It runs on the chat page, where ChatGPT itself draws these drawings, so the
 * browser is known to render them there. A page whose security policy refused
 * the `data:` image would make `svgToPngDataUrl` throw; the adapter then saves
 * the source as plain text instead (adapter.ts, `drawingSource`).
 */
import { DEFAULT_INK } from './svg';

/** Long side of the PNG: sharp in print and on a large screen, small enough to send between contexts. */
export const PNG_LONG_EDGE = 2000;
/** A tiny drawing is not blown up further than this, or its lines turn into bars. */
const MAX_SCALE = 8;
/** Canvas limits vary by browser; stay well inside them. */
const MAX_EDGE = 8192;

/** The colours a drawing is drawn in: its `currentColor` and the background behind it. */
export interface DrawingColors {
  ink: string;
  background: string;
}

/** Light: dark grey on white, readable in any light note. */
export const LIGHT_COLORS: DrawingColors = { ink: DEFAULT_INK, background: '#ffffff' };

/** Dark: ChatGPT's dark theme, light grey on its dark grey. */
export const DARK_COLORS: DrawingColors = { ink: '#ececec', background: '#212121' };

/** A computed background that shows nothing: fully transparent, so the colour behind it counts. */
const TRANSPARENT = /^(?:transparent|rgba\(.*,\s*0\))$/;

/**
 * The chat page's own colours, so a drawing looks as it did there: the text
 * colour of the conversation (what `currentColor` was) and the first solid
 * background behind it. Null without a page, or when neither can be read.
 */
export function chatColors(): DrawingColors | null {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return null;
  const main = document.querySelector('main') ?? document.body;
  const ink = getComputedStyle(main).color;
  for (let el: Element | null = main; el; el = el.parentElement) {
    const background = getComputedStyle(el).backgroundColor;
    if (background && !TRANSPARENT.test(background)) return ink ? { ink, background } : null;
  }
  return null;
}

/** A size in pixels or, for a drawing's own size, in its user units. */
export interface PngSize {
  width: number;
  height: number;
}

/**
 * The PNG's size for a drawing of `width` × `height` user units: the long side
 * scaled to `longEdge`, but never more than `MAX_SCALE` times the drawing's own
 * size and never past `MAX_EDGE` on either side. A drawing with no size of its
 * own is taken as 800 × 600, a common default for SVG.
 */
export function pngSize(width: number, height: number, longEdge = PNG_LONG_EDGE): PngSize {
  const w = width > 0 ? width : 800;
  const h = height > 0 ? height : 600;
  const scale = Math.min(longEdge / Math.max(w, h), MAX_SCALE, MAX_EDGE / w, MAX_EDGE / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * The drawing's own size: its viewBox (`min-x min-y width height`, separated
 * by spaces or commas), or else its width and height in user units. A percent
 * width or height says nothing about the drawing, so it counts as none, and a
 * size that cannot be read comes back as 0.
 */
export function drawingSize(svg: Element): PngSize {
  const box = (svg.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (box.length === 4 && box.every(Number.isFinite))
    return { width: box[2] ?? 0, height: box[3] ?? 0 };
  /** A length in user units, or NaN for a missing or percent value. */
  const units = (v: string | null) =>
    v && !v.trim().endsWith('%') ? Number.parseFloat(v) : Number.NaN;
  const width = units(svg.getAttribute('width'));
  const height = units(svg.getAttribute('height'));
  return {
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0,
  };
}

/**
 * A PNG of `svgText` as a `data:` URL, on the `colors` background, with the
 * default ink that `toValidSvg` supplied swapped for `colors.ink` (a colour the
 * drawing chose itself is kept). Throws when the SVG does not parse or load.
 *
 * The drawing is given an explicit width and height at the PNG's size, so the
 * browser draws it at full resolution rather than scaling up a small bitmap,
 * and a viewBox from its own size if it had none, so it scales instead of
 * being cropped. It is loaded from a `data:` URL, not a blob URL, so it never
 * leaves the page's own origin and the canvas stays readable.
 */
export async function svgToPngDataUrl(
  svgText: string,
  colors: DrawingColors = LIGHT_COLORS,
  longEdge = PNG_LONG_EDGE,
): Promise<string> {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.nodeName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length) {
    throw new Error('The drawing is not valid SVG');
  }
  const natural = drawingSize(root);
  const size = pngSize(natural.width, natural.height, longEdge);
  if (!root.getAttribute('viewBox') && natural.width && natural.height) {
    root.setAttribute('viewBox', `0 0 ${natural.width} ${natural.height}`);
  }
  if (root.getAttribute('color') === DEFAULT_INK) root.setAttribute('color', colors.ink);
  root.setAttribute('width', String(size.width));
  root.setAttribute('height', String(size.height));
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;

  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('The drawing did not load as an image'));
    image.src = source;
  });
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas to draw on');
  // The background first: a PNG of a drawing with no background of its own would otherwise be transparent.
  context.fillStyle = colors.background;
  context.fillRect(0, 0, size.width, size.height);
  context.drawImage(image, 0, 0, size.width, size.height);
  return canvas.toDataURL('image/png');
}
