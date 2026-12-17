import type { RawContentReference, RawSearchEntry } from './schema';

/**
 * Cleans ChatGPT's answer Markdown (docs/platforms-chatgpt.md, section 4). The
 * web app renders a few inline tags; older answers (2025) carry the same marks
 * as private-use characters, `citeturn0search0`, which
 * `content_references` describe.
 */

export interface Source {
  title: string;
  url: string;
  attribution?: string | null | undefined;
}

export interface CleanContext {
  /** Search results of the answer, by `search<N>` (ref type and index). */
  sources: ReadonlyMap<string, Source>;
  references: readonly RawContentReference[];
  /** What a `<WritingBlock>` (canvas) becomes; gets its id, variant and the text inside. */
  writingBlock: (id: string, variant: string | null, inner: string) => string;
}

const MARKER = /([^]*)?([^]*)/g;
const WRITING_BLOCK = /<WritingBlock\b([^>]*)>([\s\S]*?)<\/WritingBlock>/g;
const CITE = /<Cite\s+refs=\{(\[[^\]]*\])\}\s*\/>/g;
const ENTITY = /<Entity\b([^>]*?)\/>/g;
const FILE_CITE = /<FileCite\b[^>]*?\/>/g;
/** `[Download x](sandbox:/mnt/data/x)`: a file made by code, saved as an attachment. */
const SANDBOX_LINK = /\[([^\]]*)\]\(sandbox:([^)\s]+)\)/g;
/** `onClick={() => … ("sandbox:/mnt/data/x")}`: the same file, from a layout button. */
const SANDBOX_QUOTED = /["'`]sandbox:([^"'`\s]+)["'`]/g;
/**
 * The layout of a rich answer (seen 2026-10-16): `<row>` and `<box>` hold
 * `<text>`, `<icon/>` and `<button onClick={…}>`. Attribute values may hold `>`.
 */
const LAYOUT_TAG = /<\/?(?:row|box|text|button|icon)\b(?:[^>"{]|"[^"]*"|\{[^}]*\})*>/g;
const LAYOUT_BLOCK = /^<(row|box)\b/;

function attribute(attributes: string, name: string): string | null {
  return new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1] ?? null;
}

/** `turn0search3` → `search3`: the turn number does not match the results' (seen 2026-10-15). */
export function sourceKey(ref: string): string | null {
  const m = /([a-z_]+?)(\d+)$/i.exec(ref.replace(/^turn\d+/, ''));
  return m ? `${m[1]}${m[2]}` : null;
}

export function sourcesOf(entries: readonly RawSearchEntry[]): Map<string, Source> {
  const out = new Map<string, Source>();
  for (const e of entries) {
    if (!e.ref_id || !e.url) continue;
    const key = `${e.ref_id.ref_type}${e.ref_id.ref_index}`;
    if (!out.has(key)) out.set(key, { title: e.title, url: e.url, attribution: e.attribution });
  }
  return out;
}

function link(source: Source): string {
  const label = source.attribution || source.title || source.url;
  return `[${label.replace(/([\\[\]])/g, '\\$1')}](${source.url})`;
}

function citation(refs: string[], sources: ReadonlyMap<string, Source>): string {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const ref of refs) {
    const key = sourceKey(ref);
    const source = key ? sources.get(key) : undefined;
    if (!source || seen.has(source.url)) continue;
    seen.add(source.url);
    links.push(link(source));
  }
  return links.length ? `(${links.join(', ')})` : '';
}

/** A reference's replacement: its own text if it has one, else links to its pages. */
function referenceText(ref: RawContentReference): string {
  if (ref.alt?.trim()) return ref.alt.trim();
  const links = ref.items.filter((i) => i.url).map((i) => link(i));
  return links.length ? `(${links.join(', ')})` : '';
}

/** Paths of files made by code that an answer links to (`/mnt/data/…`). */
export function sandboxPaths(markdown: string): string[] {
  return [
    ...new Set([
      ...[...markdown.matchAll(SANDBOX_LINK)].map((m) => m[2] as string),
      ...[...markdown.matchAll(SANDBOX_QUOTED)].map((m) => m[1] as string),
    ]),
  ];
}

/** A line that opens a fenced code block: three or more backticks or tildes, then the info string. Layout markup may indent it. */
const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/;

/** A line that could close a fenced code block: only backticks or tildes. */
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;

/** The fence marker a line opens a code block with, or null. A backtick fence's info string cannot hold a backtick. */
function opensFence(line: string): string | null {
  const open = FENCE_OPEN.exec(line);
  if (!open?.[1] || (open[1][0] === '`' && open[2]?.includes('`'))) return null;
  return open[1];
}

/** Whether `line` closes the fence opened by `marker`: the same character, at least as many, and nothing after. */
function closesFence(line: string, marker: string): boolean {
  const close = FENCE_CLOSE.exec(line)?.[1];
  return !!close && close[0] === marker[0] && close.length >= marker.length;
}

/** The `>` markers of a block quote at the start of a line, with the spaces around them. */
const QUOTE_PREFIX = /^(?:[ \t]*>[ \t]?)+/;

/** A fenced code block: where it starts and ends in the text, and the first word of its info string. */
export interface CodeFence {
  /** Offset of the opening fence line. */
  start: number;
  /** Offset just after the closing fence line, or the end of the text when it never closes. */
  end: number;
  /** The language word after the opening fence (`mermaid` in ```` ```mermaid ````), lower case, or empty. */
  language: string;
  /** The text between the fence lines, without the `>` of a block quote. */
  body: string;
  /**
   * Whether the block was closed: by its closing fence, or by the end of the
   * block quote it was in. A reply cut off mid-block leaves it open.
   */
  closed: boolean;
  /**
   * Whether the block stands at the top level of the reply: its fence at the
   * start of a line, not in a block quote, a list item or a layout block
   * (`<row>`, `<box>`). Only such a block is one the page shows drawn.
   */
  topLevel: boolean;
}

/**
 * The fenced code blocks of `markdown`, in order, at the top level and in
 * block quotes, list items and layout blocks. As in CommonMark, a block ends
 * only at a line of the same character at least as long as the one that
 * opened it, so a ```` ``` ```` inside a ```` ```` ```` block is content, not
 * a new block; a block in a quote also ends where the quote does; and a block
 * left open runs to the end of the text.
 */
export function codeFences(markdown: string): CodeFence[] {
  const fences: CodeFence[] = [];
  let open: {
    marker: string;
    start: number;
    language: string;
    lines: string[];
    quoted: boolean;
    topLevel: boolean;
  } | null = null;
  let layout = 0;
  let at = 0;
  const finish = (end: number, closed: boolean) => {
    if (!open) return;
    fences.push({
      start: open.start,
      end: Math.min(end, markdown.length),
      language: open.language,
      body: open.lines.join('\n'),
      closed,
      topLevel: open.topLevel,
    });
    open = null;
  };
  for (const line of markdown.split('\n')) {
    const next = at + line.length + 1;
    const quote = QUOTE_PREFIX.exec(line)?.[0] ?? '';
    const inner = line.slice(quote.length);
    if (open) {
      if (open.quoted && !quote) finish(at, true);
      else {
        if (closesFence(open.quoted ? inner : line, open.marker)) finish(next, true);
        else open.lines.push(open.quoted ? inner : line);
        at = next;
        continue;
      }
    }
    const marker = opensFence(inner);
    if (marker) {
      const info = inner.slice(inner.indexOf(marker) + marker.length);
      open = {
        marker,
        start: at,
        language: info.trim().split(/\s+/)[0]?.toLowerCase() ?? '',
        lines: [],
        quoted: Boolean(quote),
        topLevel: !quote && layout === 0 && line.startsWith(marker),
      };
    } else {
      for (const tag of line.match(LAYOUT_TAG) ?? []) {
        if (tag.startsWith('</')) {
          if (LAYOUT_BLOCK.test(tag.replace('</', '<'))) layout = Math.max(0, layout - 1);
        } else if (LAYOUT_BLOCK.test(tag) && !tag.endsWith('/>')) layout++;
      }
    }
    at = next;
  }
  finish(markdown.length, false);
  return fences;
}

/**
 * An inline code span on one line: a backtick run, then anything up to the
 * same run (a `` `<CodeBlock>` `` example). Kept to one line so that the
 * backticks of template literals in layout markup cannot pair up across lines.
 */
const INLINE_CODE = /(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g;

/**
 * Where code sits in the text, as [start, end) offsets in order: its fenced
 * blocks, its inline code spans, and its canvases (`<WritingBlock>`), whose
 * content is saved as a file of its own and must reach it exactly as written.
 */
export function codeRanges(text: string): [number, number][] {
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
export const inCode = (ranges: [number, number][], offset: number) =>
  ranges.some(([from, to]) => offset >= from && offset < to);

/**
 * ChatGPT's code block component, `<CodeBlock language="mermaid">…</CodeBlock>`
 * (seen 2026-12-15): its attributes (group 1) and its code (group 2).
 */
const CODE_BLOCK_TAG = /<CodeBlock\b((?:[^>"{]|"[^"]*"|\{[^}]*\})*)>([\s\S]*?)<\/CodeBlock>/g;

/** The `language` of a `<CodeBlock>`, quoted (`language="svg"`) or as a JSX string (`language={"svg"}`). */
const CODE_BLOCK_LANGUAGE = /\blanguage=(?:"([^"]*)"|\{\s*["'`]([^"'`]*)["'`]\s*\})/;

/** A run of backticks, to choose a fence longer than any inside the code. */
const BACKTICKS = /`+/g;

/**
 * ChatGPT's `<CodeBlock language="…">` tags as fenced code blocks, so the code
 * reads as code in every note (and a `mermaid` block is drawn by Obsidian and
 * GitHub). The fence is longer than any backtick run inside the code. Only
 * the line break right after the opening tag and the one before the closing
 * tag (with its indentation) are dropped; the code's own spacing is kept. A
 * tag inside code (a fenced or inline example of the component) is left as
 * written.
 */
export function codeBlockTags(markup: string): string {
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
 * A rich answer's layout as plain Markdown: the tags go, the text in them stays,
 * each line of a `<row>` or `<box>` a paragraph of its own (unindented, or it
 * would read as code). Code blocks are left exactly as they are, inside a
 * layout block too, and a fence closes only at a matching fence, so a
 * ```` ``` ```` example inside a ```` ```` ```` block stays part of it.
 */
export function flattenLayout(markdown: string): string {
  let depth = 0;
  let fence: string | null = null;
  const out: string[] = [];
  for (const line of markdown.split('\n')) {
    if (fence) {
      const closes = closesFence(line, fence);
      out.push(closes && depth > 0 ? line.trimStart() : line);
      if (closes) fence = null;
      continue;
    }
    const marker = opensFence(line);
    if (marker) {
      fence = marker;
      // Inside a layout block the fence is indented like the markup; unindented it stays a fence.
      out.push(depth > 0 ? line.trimStart() : line);
      continue;
    }
    const tags = line.match(LAYOUT_TAG);
    if (!tags && depth === 0) {
      out.push(line);
      continue;
    }
    const inside = depth > 0;
    for (const tag of tags ?? []) {
      if (tag.startsWith('</')) {
        if (LAYOUT_BLOCK.test(tag.replace('</', '<'))) depth = Math.max(0, depth - 1);
      } else if (LAYOUT_BLOCK.test(tag) && !tag.endsWith('/>')) depth++;
    }
    const text = line.replace(LAYOUT_TAG, '').trim();
    if (inside || depth > 0) {
      if (text) out.push('', text, '');
    } else out.push(text);
  }
  return out.join('\n');
}

export function cleanAnswer(markdown: string, ctx: CleanContext): string {
  let out = flattenLayout(codeBlockTags(markdown));
  // Only marks are replaced: other references (code blocks) point at real Markdown.
  for (const ref of ctx.references) {
    if (ref.matched_text.includes('')) {
      out = out.split(ref.matched_text).join(referenceText(ref));
    }
  }
  out = out
    .replace(WRITING_BLOCK, (_m, attributes: string, inner: string) => {
      const id = attribute(attributes, 'id') ?? '';
      return ctx.writingBlock(id, attribute(attributes, 'variant'), inner);
    })
    .replace(CITE, (_m, refs: string) => {
      try {
        return citation(JSON.parse(refs) as string[], ctx.sources);
      } catch {
        return '';
      }
    })
    .replace(ENTITY, (_m, attributes: string) => attribute(attributes, 'value') ?? '')
    .replace(FILE_CITE, '')
    .replace(MARKER, (_m, kind: string, body: string) => {
      if (kind === 'cite') return citation(body.split(''), ctx.sources);
      if (kind === 'entity') {
        // `["organization","Statistics Iceland","…"]`: the name is the second item.
        try {
          const value = (JSON.parse(body) as unknown[])[1];
          return typeof value === 'string' ? value : '';
        } catch {
          return '';
        }
      }
      return '';
    })
    .replace(SANDBOX_LINK, '$1');
  return out
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
