/**
 * Draws an SVG into a PNG with the page's own renderer: the content script has
 * a DOM, an `Image` and a canvas. The result is a `data:` URL, which every
 * sink can save like any other link.
 *
 * It runs on the chat page, where ChatGPT itself draws these drawings, so the
 * browser is known to render them there. A page whose security policy refused
 * the `data:` image would make `svgToPngDataUrl` throw; the adapter then saves
 * the SVG itself instead (adapter.ts, `drawingSource`).
 */

/** Long side of the PNG: sharp in print and on a large screen, small enough to send between contexts. */
export const PNG_LONG_EDGE = 2000;
/** A tiny drawing is not blown up further than this, or its lines turn into bars. */
const MAX_SCALE = 8;
/** Canvas limits vary by browser; stay well inside them. */
const MAX_EDGE = 8192;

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
 * A white-backed PNG of `svgText` as a `data:` URL. Throws when the SVG does
 * not parse or load.
 *
 * The drawing is given an explicit width and height at the PNG's size, so the
 * browser draws it at full resolution rather than scaling up a small bitmap,
 * and a viewBox from its own size if it had none, so it scales instead of
 * being cropped. It is loaded from a `data:` URL, not a blob URL, so it never
 * leaves the page's own origin and the canvas stays readable.
 */
export async function svgToPngDataUrl(svgText: string, longEdge = PNG_LONG_EDGE): Promise<string> {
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
  // White first: a PNG of a drawing with no background of its own would otherwise be transparent.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size.width, size.height);
  context.drawImage(image, 0, 0, size.width, size.height);
  return canvas.toDataURL('image/png');
}
