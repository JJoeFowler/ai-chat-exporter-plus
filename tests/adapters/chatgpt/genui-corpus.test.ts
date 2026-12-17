/**
 * The stress corpus (tests/fixtures/chatgpt/genui-corpus): every real drawing
 * from a test chat of deliberately elaborate ChatGPT drawings must be turned
 * into plain SVG, every hostile template refused quickly and kept as its
 * source, and every code case left as code. corpus.json says what each file
 * must do and why. The stands draw the same files into PNGs in Chrome
 * (tests/e2e/scenarios/chatgpt-genui.mjs); these tests need no DOM.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { genuiSvgToSvg } from '../../../src/adapters/chatgpt/genui/svg';
import { extractGenuiVisuals } from '../../../src/adapters/chatgpt/genui/visuals';

const DIR = join(import.meta.dirname, '..', '..', 'fixtures', 'chatgpt', 'genui-corpus');
const corpus = JSON.parse(readFileSync(join(DIR, 'corpus.json'), 'utf8')) as {
  drawings: { file: string; expect: 'png' | 'source'; why: string }[];
};
const read = (file: string) => readFileSync(join(DIR, file), 'utf8').trim();
const keyOf = (n: number) => `m:${n}`;

/** Longest a refusal may take: the budget must stop a runaway long before a user would notice. */
const REFUSAL_MS = 3000;

describe('genui stress corpus', () => {
  it.each(corpus.drawings.filter((d) => d.expect === 'png'))(
    '$file becomes plain SVG ($why)',
    ({ file }) => {
      // Arrange: the drawing's markup as the reply had it.
      const markup = read(file);

      // Act: run its template.
      const svg = genuiSvgToSvg(markup);

      // Assert: a single svg root with no template syntax or omit marker left.
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).not.toMatch(/\{[#:/]/);
      expect(svg).not.toContain(String.fromCharCode(0));
    },
  );

  it.each(corpus.drawings.filter((d) => d.expect === 'source'))(
    '$file is refused quickly and kept as its source ($why)',
    ({ file }) => {
      // Arrange: the hostile drawing inside an ordinary reply.
      const markup = read(file);

      // Act: take the visuals out, timing it.
      const started = performance.now();
      const { text, visuals } = extractGenuiVisuals(`Before.\n\n${markup}\n\nAfter.`, null, keyOf);
      const elapsed = performance.now() - started;

      // Assert: one source-only drawing holding the exact markup, the text around it kept, in time.
      expect(visuals).toEqual([
        {
          key: 'm:1',
          visual: {
            kind: 'drawing',
            svg: markup,
            source: markup,
            sourceOnly: true,
            alt: 'Diagram 1',
          },
        },
      ]);
      expect(text).toMatch(/Before\.[\s\S]*!\[Diagram 1\]\(cc-attachment:m:1\)[\s\S]*After\./);
      expect(elapsed).toBeLessThan(REFUSAL_MS);
    },
  );

  // ChatGPT shows a top-level svg code block drawn; its code must stay exact.
  it('keeps the code-block SVG exactly and adds one preview after it', () => {
    // Arrange: the literal-SVG section of the test chat.
    const markup = read('code-block-svg.md');

    // Act: take the visuals out.
    const { text, visuals } = extractGenuiVisuals(markup, null, keyOf);

    // Assert: the code untouched at the start, then a single preview.
    expect(text.startsWith(markup)).toBe(true);
    expect(visuals).toHaveLength(1);
    expect(text).toContain('**Preview:**');
  });

  // GPT's nested-fence test: nothing in it is a visual.
  it('leaves nested fences, inline code and a literal placeholder unchanged', () => {
    // Arrange: the nested-fence section of the test chat.
    const markup = read('nested-fences.md');

    // Act: look for visuals.
    const { text, visuals } = extractGenuiVisuals(markup, null, keyOf);

    // Assert: nothing taken, nothing changed.
    expect(visuals).toEqual([]);
    expect(text).toBe(markup);
  });

  // The page draws ChatGPT's mermaid component; as a mermaid fence, Obsidian and GitHub do too.
  it('turns the mermaid <CodeBlock> into a mermaid code block', () => {
    // Arrange: the component from the test chat.
    const markup = read('mermaid-codeblock.md');

    // Act: process it.
    const { text } = extractGenuiVisuals(markup, null, keyOf);

    // Assert: a mermaid fence holding the flowchart.
    expect(text).toMatch(/```mermaid\nflowchart TB\n/);
    expect(text).not.toContain('<CodeBlock');
  });
});
