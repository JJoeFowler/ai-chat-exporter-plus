/**
 * The fixes from the second review of the generative-UI change (pull request
 * #1 on the fork), and from the first test of a real export: where a drawing
 * ends, code that must stay code, a reply cut off mid-block, picture
 * placement by the `ref` ChatGPT really writes, a budget that covers the
 * native calls and the markup built, and the source kept when a drawing
 * cannot be drawn. Each test says what went wrong before.
 */
import { describe, expect, it } from 'vitest';
import { ChatgptAdapter, drawingSource } from '../../../src/adapters/chatgpt/adapter';
import { evalExpr, ExprError, type Budget } from '../../../src/adapters/chatgpt/genui/expr';
import { explicitSize } from '../../../src/adapters/chatgpt/genui/raster';
import { expandTemplate } from '../../../src/adapters/chatgpt/genui/svg';
import { extractGenuiVisuals, genuiPictures } from '../../../src/adapters/chatgpt/genui/visuals';
import { LIGHT_COLORS } from '../../../src/adapters/chatgpt/genui/raster';
import { codeFences } from '../../../src/adapters/chatgpt/text';
import { conversationSchema, type RawGenui } from '../../../src/adapters/chatgpt/schema';
import { toConversation } from '../../../src/adapters/chatgpt/normalize';
import type { Attachment } from '../../../src/model/conversation';
import type { FetchLike } from '../../../src/util/http';
import { chatgptServer, loadConversations, ORIGIN } from './server';

const keyOf = (n: number) => `m:${n}`;

/** One picture entry of a component result, as the API gives it. */
interface Entry {
  url?: string | null;
  title?: string;
  original?: string | null;
  ref?: string;
}

/** Search-picture metadata: one component result per list of entries. */
function results(...lists: Entry[][]): RawGenui {
  const componentResults: Record<string, unknown> = {};
  lists.forEach((list, i) => {
    componentResults[`r${i}`] = {
      state: {
        images: list.map((e) => {
          const ref = /^turn(\d+)(image)(\d+)$/.exec(e.ref ?? '');
          return {
            content_url: e.url ?? null,
            original_content_url:
              e.original === undefined ? 'https://example.org/p.jpg' : e.original,
            title: e.title ?? null,
            refs: ref
              ? [{ turn_index: Number(ref[1]), ref_type: ref[2], ref_index: Number(ref[3]) }]
              : [],
          };
        }),
      },
    };
  });
  return { appData: { opGenui: { componentResults } } } as unknown as RawGenui;
}

/** The SVG of the only drawing taken out of `markup`, or null. */
function onlyDrawing(markup: string): string | null {
  const { visuals } = extractGenuiVisuals(markup, null, keyOf);
  const v = visuals[0]?.visual;
  return visuals.length === 1 && v?.kind === 'drawing' ? v.svg : null;
}

describe('where a drawing ends', () => {
  // A self-closing <svg/> inside a drawing was counted as an opening that
  // never closed, so the drawing never ended and was lost.
  it('does not count a self-closing inner svg as an opening', () => {
    // Arrange: a drawing holding a self-closing svg, then prose.
    const markup = '<svg viewBox="0 0 10 10"><svg x="5" width="10" /><rect/></svg>\n\nAfter.';

    // Act: take it out.
    const { text, visuals } = extractGenuiVisuals(markup, null, keyOf);

    // Assert: one drawing, and the prose after it untouched.
    expect(visuals).toHaveLength(1);
    expect(text.trim()).toMatch(/^!\[Diagram 1\]\(cc-attachment:m:1\)\s+After\.$/);
  });

  // The text "</svg>" in an expression ended the drawing early.
  it('does not end a drawing at a closing tag inside an expression or a quoted value', () => {
    // Arrange: "</svg>" in a text expression and in a quoted attribute.
    const markup =
      '<svg viewBox="0 0 10 10"><title>{"</svg>"}</title><text aria-label="a </svg> b">x</text></svg> end';

    // Act: take it out.
    const svg = onlyDrawing(markup);

    // Assert: one drawing up to the real closing tag, the label's '<' escaped for XML.
    expect(svg).toContain('aria-label="a &lt;/svg> b"');
    expect(svg).toMatch(/<\/text><\/svg>$/);
  });

  // Two drawings in a row stay two, with the text around them exactly as it was.
  it('takes two adjacent drawings and a self-closing top-level svg as they are', () => {
    // Arrange: an empty self-closing svg in prose, then two drawings back to back.
    const markup = 'An icon <svg/> here.\n<svg><rect/></svg><svg><circle/></svg>\nDone.';

    // Act: take them out.
    const { text, visuals } = extractGenuiVisuals(markup, null, keyOf);

    // Assert: two drawings; the self-closing one left in the prose.
    expect(visuals.map((v) => v.key)).toEqual(['m:1', 'm:2']);
    expect(text).toContain('An icon <svg/> here.');
    expect(text).toContain('Done.');
  });
});

describe('code that stays code', () => {
  // The CodeBlock conversion ran before the code ranges were known, so a
  // literal example of the component inside a fence or inline code was
  // turned into a fence inside the fence.
  it('converts a real CodeBlock but leaves fenced and inline examples of it alone', () => {
    // Arrange: a real component, a fenced TSX example of it, and an inline one.
    const markup = [
      '<CodeBlock language="mermaid">',
      '  A --> B',
      '</CodeBlock>',
      '',
      '```tsx',
      '<CodeBlock language="mermaid">A --> B</CodeBlock>',
      '```',
      '',
      'Inline: `<CodeBlock language="js">x</CodeBlock>` here.',
    ].join('\n');

    // Act: process the reply.
    const { text } = extractGenuiVisuals(markup, null, keyOf);

    // Assert: the real one a mermaid block with its indentation kept; both examples as written.
    expect(text).toContain('```mermaid\n  A --> B\n```');
    expect(text).toContain('```tsx\n<CodeBlock language="mermaid">A --> B</CodeBlock>\n```');
    expect(text).toContain('`<CodeBlock language="js">x</CodeBlock>`');
  });

  // A reply stopped inside a top-level svg block put the preview inside the
  // unclosed fence, where its image link was literal code.
  it('gives no preview to an svg code block that never closes', () => {
    // Arrange: a stopped answer: an svg block with a complete drawing, no closing fence.
    const markup = 'Here:\n\n```svg\n<svg viewBox="0 0 10 10"><rect/></svg>\n';

    // Act: process the reply.
    const { text, visuals } = extractGenuiVisuals(markup, null, keyOf);

    // Assert: no visual, no preview; the code as it was.
    expect(visuals).toEqual([]);
    expect(text).not.toContain('Preview');
    expect(text).toContain('<svg viewBox="0 0 10 10"><rect/></svg>');
  });

  // Only a block at the top level is one the page draws; one in a list, a
  // quote or a layout block is an example.
  it('marks fences as closed and top level only when they are', () => {
    // Arrange: a top-level block, one in a list item, one in a quote, one in a box, one left open.
    const markdown = [
      '```svg',
      'a',
      '```',
      '- item',
      '  ```svg',
      '  b',
      '  ```',
      '> ```svg',
      '> c',
      '> ```',
      '<box>',
      '```svg',
      'd',
      '```',
      '</box>',
      '```svg',
      'e',
    ].join('\n');

    // Act: find the fences.
    const fences = codeFences(markdown).map((f) => [f.body.trim(), f.closed, f.topLevel]);

    // Assert: only the first is both; the quoted one's body has no '>'.
    expect(fences).toEqual([
      ['a', true, true],
      ['b', true, false],
      ['c', true, false],
      ['d', true, false],
      ['e', false, true],
    ]);
  });
});

describe('template attributes', () => {
  // A '>' inside a quoted value made the tokenizer think the tag had ended,
  // so a later {expression} lost its quotes and the XML did not parse.
  it('quotes an attribute expression after a quoted value holding ">"', () => {
    // Arrange: the mixed case from the review.
    const markup = '<svg aria-label="a > b" width={100} viewBox="0 0 100 100"></svg>';

    // Act: run the template.
    const out = expandTemplate(markup);

    // Assert: a quoted width, the label untouched.
    expect(out).toBe('<svg aria-label="a > b" width="100" viewBox="0 0 100 100"></svg>');
  });

  // Inside a quoted value an expression is part of the text (Svelte), and a
  // quote in its value used to end the attribute early.
  it('escapes an expression inside a quoted value for the quotes around it', () => {
    // Arrange: an expression whose value holds a double quote.
    const markup = '<text class="a {\'say "hi"\'}">x</text>';

    // Act: run the template.
    const out = expandTemplate(markup);

    // Assert: the quote escaped inside the value.
    expect(out).toBe('<text class="a say &quot;hi&quot;">x</text>');
  });

  // An unmatched { was kept as text, which cost a scan to the end of the
  // markup for every one; in JSX it is an error anyway.
  it('refuses a { with no matching }, quickly', () => {
    // Arrange: thirty thousand unmatched braces.
    const markup = `<svg>${'{'.repeat(30_000)}</svg>`;

    // Act: run it, timed.
    const started = performance.now();
    const run = () => expandTemplate(markup);

    // Assert: refused, in well under a second.
    expect(run).toThrow(ExprError);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('the budget covers native calls and the markup built', () => {
  /** A budget small enough to see what a step costs. */
  const small = (size: number): Budget => ({ steps: 1_000_000, size, depth: 0 });

  // join puts the separator between every pair of items: the result could be
  // far bigger than anything paid for, and was built before it was charged.
  it('charges join for its items times its separator before it runs', () => {
    // Arrange: a thousand items and a long separator, in a budget of 100,000.
    const scope = { items: Array.from({ length: 1000 }, () => 0), sep: 'x'.repeat(1000) };

    // Act / Assert: refused, though the inputs alone fit.
    expect(() => evalExpr('items.join(sep)', scope, small(100_000))).toThrow(ExprError);
  });

  // String(array) and `${array}` join the array too, with no method call.
  it('charges turning an array into text in a template literal or an operator', () => {
    // Arrange: an array standing for 50,000 values.
    const scope = { big: Array.from({ length: 50_000 }, () => 1) };

    // Act / Assert: each conversion refused in a budget of 10,000.
    expect(() => evalExpr('`${big}`', scope, small(10_000))).toThrow(ExprError);
    expect(() => evalExpr('big + ""', scope, small(10_000))).toThrow(ExprError);
    expect(() => evalExpr('big === big', scope, small(10_000))).not.toThrow();
  });

  // A shared array shown many times was rendered without spending anything.
  it('charges each item each time an array is shown', () => {
    // Arrange: one array of 1,000 items shown 1,000 times in text and in an attribute.
    const text =
      '{#each Array.from({length: 1000}) as _}<text>{Array.from({length: 1000}, () => 1)}</text>{/each}';
    const attribute =
      '{#each Array.from({length: 1000}) as _}<g class={[1,2,3,4,5,6,7,8]}/>{/each}';

    // Act / Assert: the first is over the steps of a small budget; the second fits.
    expect(() =>
      expandTemplate(`<svg>${text}</svg>`, { steps: 100_000, size: 10_000_000, depth: 0 }),
    ).toThrow(ExprError);
    expect(expandTemplate(`<svg>${attribute}</svg>`)).toContain('<g class="1 2 3 4 5 6 7 8"/>');
  });

  // The size check ran before each node, so the last one could take the
  // markup past the cap; and an object was shown as a JSON dump of all it held.
  it('refuses a last node past the markup cap, and an object shown as text', () => {
    // Arrange: one expression that builds 2,000,001 characters; an object in text.
    const huge = '<svg>{Array.from({length: 2000001}, () => "x").join("")}</svg>';
    const object = '<svg><text>{({a: 1})}</text></svg>';

    // Act / Assert: both refused.
    expect(() => expandTemplate(huge, { steps: 50_000_000, size: 50_000_000, depth: 0 })).toThrow(
      'too large',
    );
    expect(() => expandTemplate(object)).toThrow(ExprError);
  });

  // Deep nesting exhausted the call stack while parsing, not the budget.
  it('refuses expressions and blocks nested too deeply', () => {
    // Arrange: 5,000 nested brackets, and 100 nested #if blocks.
    const brackets = `${'('.repeat(5000)}1${')'.repeat(5000)}`;
    const blocks = `<svg>${'{#if true}'.repeat(100)}x${'{/if}'.repeat(100)}</svg>`;

    // Act / Assert: both are ExprErrors.
    expect(() => evalExpr(brackets)).toThrow('nested too deeply');
    expect(() => expandTemplate(blocks)).toThrow('nested too deeply');
  });
});

describe('search pictures in their places', () => {
  // ChatGPT writes <AsyncImage ref="turn773278image0"/>, one component result
  // per picture (seen 2026-12-16). Only `index` was read, so every picture
  // went to the end of the reply.
  it('places each picture at the image tag that names it by ref', () => {
    // Arrange: three tags with prose between, three component results, listed in another order.
    const markup = [
      'A tiny dog:',
      '<AsyncImage ref="turn773278image0" aspectRatio="3:4" maxWidth="160px"/>',
      'A collie:',
      '<AsyncImage ref="turn773278image1" aspectRatio="3:4" maxWidth="160px"/>',
      'A shiba:',
      '<AsyncImage ref="turn269364image1" aspectRatio="3:4" maxWidth="160px"/>',
      'The end.',
    ].join('\n');
    const genui = results(
      [{ url: 'https://images.openai.com/s', title: 'Shiba', ref: 'turn269364image1' }],
      [{ url: 'https://images.openai.com/t', title: 'Tiny', ref: 'turn773278image0' }],
      [{ url: 'https://images.openai.com/c', title: 'Collie', ref: 'turn773278image1' }],
    );

    // Act: take the visuals out.
    const { text } = extractGenuiVisuals(markup, genui, keyOf);

    // Assert: each picture after its own line of prose, none at the end.
    expect(text).toMatch(
      /A tiny dog:\s+!\[Tiny\]\([^)]+\)\s+A collie:\s+!\[Collie\]\([^)]+\)\s+A shiba:\s+!\[Shiba\]\([^)]+\)\s+The end\.$/,
    );
  });

  // Entries without an OpenAI copy were dropped from the list, so `index`
  // pointed at the wrong picture and a link-only entry went to the end.
  it('keeps every entry in its place, links and gaps included, and reuses an entry shown twice', () => {
    // Arrange: a gap, a link-only entry and a picture; the picture's tag twice.
    const markup =
      'Gap <AsyncImage index={0}/> link <AsyncImage index={1}/> pic <AsyncImage index={2}/> again <AsyncImage index={2}/> end';
    const genui = results([
      { url: null, original: null, title: 'Gone' },
      { url: null, original: 'https://example.org/only.jpg', title: 'Only' },
      { url: 'https://images.openai.com/p', title: 'Pic' },
    ]);

    // Act: take the visuals out.
    const { text, visuals } = extractGenuiVisuals(markup, genui, keyOf);

    // Assert: nothing for the gap, the link at its tag, the picture at both of its tags and nowhere else.
    expect(visuals).toHaveLength(1);
    expect(text).toMatch(/^Gap\s+link\s+\[Only\]\(<https:\/\/example\.org\/only\.jpg>\)\s+pic/);
    expect(text.match(/!\[Pic\]\(cc-attachment:m:1\)/g)).toHaveLength(2);
    expect(text).toMatch(/end$/);
  });

  // With several lists and no ref, `index` cannot say which list it means:
  // nothing is guessed, and every entry goes after the reply.
  it('appends every entry when an index tag could mean either list', () => {
    // Arrange: two lists, one of only a link.
    const genui = results(
      [{ url: 'https://images.openai.com/a', title: 'A' }],
      [{ url: null, original: 'https://example.org/b.jpg', title: 'B' }],
    );

    // Act: take the visuals out.
    const { text } = extractGenuiVisuals('One <AsyncImage index={0}/> two', genui, keyOf);

    // Assert: the tag gone, both entries after the reply in list order.
    expect(text).toMatch(
      /^One\s+two\s+!\[A\]\(cc-attachment:m:1\)\s+\[B\]\(<https:\/\/example\.org\/b\.jpg>\)$/,
    );
  });

  it('reads the refs of each picture from the metadata', () => {
    // Arrange / Act: one entry with a ref.
    const slots = genuiPictures(
      results([{ url: 'https://images.openai.com/a', ref: 'turn5image2' }]),
    ).groups.flat();

    // Assert: the ref as the tags spell it.
    expect(slots.map((s) => s.refs)).toEqual([['turn5image2']]);
  });
});

describe('a drawing kept as its source', () => {
  const attachment = (): Attachment => ({
    id: 'd',
    name: 'diagram-01.png',
    mime: 'image/png',
    origin: 'image',
    source: null,
    inline: true,
  });

  // The fallback saved the expanded SVG, which can be far bigger than the
  // template, and charged nothing for it.
  it('saves the template as written, charged against the room left', async () => {
    // Arrange: a refused drawing whose expanded form would differ from its source.
    const ref = {
      svg: '<svg>expanded</svg>',
      source: '<svg>{#each x as y}{/each}</svg>',
      sourceOnly: true as const,
    };
    const a = attachment();

    // Act: fill in its source with plenty of room.
    const used = await drawingSource(a, ref, LIGHT_COLORS, 1000);

    // Assert: the template, as inert text, its JSON size charged.
    expect(a).toMatchObject({ name: 'diagram-01.svg.txt', mime: 'text/plain' });
    expect(a.source).toEqual({ kind: 'text', text: ref.source, mime: 'text/plain' });
    expect(used).toBe(JSON.stringify(ref.source).length);
  });

  it('marks the drawing unavailable when even its source does not fit', async () => {
    // Arrange: a source bigger than the room left.
    const a = attachment();

    // Act: fill in its source with 10 characters of room.
    const used = await drawingSource(
      a,
      { svg: '', source: 'x'.repeat(100), sourceOnly: true },
      LIGHT_COLORS,
      10,
    );

    // Assert: nothing carried, unavailable with a reason.
    expect(used).toBe(0);
    expect(a).toMatchObject({ source: null, note: 'unavailable' });
  });
});

describe('the viewport a drawing asks for', () => {
  /** An element with just these attributes. */
  const el = (attrs: Record<string, string>) =>
    ({ getAttribute: (name: string) => attrs[name] ?? null }) as unknown as Element;

  // The viewBox always won, so a 300 × 100 viewport over a square viewBox
  // came out square.
  it('uses absolute width and height, converting units, and nothing relative', () => {
    // Arrange / Act / Assert: pixels, centimetres, and relative or missing sizes.
    expect(explicitSize(el({ width: '300', height: '100px' }))).toEqual({
      width: 300,
      height: 100,
    });
    expect(explicitSize(el({ width: '2.54cm', height: '1in' }))).toEqual({ width: 96, height: 96 });
    expect(explicitSize(el({ width: '100%', height: '100' }))).toBeNull();
    expect(explicitSize(el({ width: '10em', height: '10em' }))).toBeNull();
    expect(explicitSize(el({ width: '300' }))).toBeNull();
  });
});

describe('a read that saves no files', () => {
  // Copying a chat or listing its messages drew every drawing and downloaded
  // every picture, though neither saves a file.
  it('neither draws nor downloads when prepareVisualFiles is off', async () => {
    // Arrange: an adapter that records every request for a picture.
    const server = chatgptServer(loadConversations('conversation-genui'));
    const asked: string[] = [];
    const fetchFn: FetchLike = (url, init) => {
      if (url.startsWith('https://images.openai.com')) asked.push(url);
      return server.fetchFn(url, init);
    };
    const gpt = new ChatgptAdapter(fetchFn, () => `${ORIGIN}/`, ORIGIN, { minGapMs: 0 });

    // Act: read the conversation without preparing files.
    const c = await gpt.getConversation('00000000-0000-4000-8000-000000000060', {
      artifactVersions: 'latest',
      prepareVisualFiles: false,
    });

    // Assert: no picture requested, no sources filled in, the names still given.
    expect(asked).toEqual([]);
    const files = c.messages.flatMap((m) => m.attachments).filter((a) => a.inline);
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((a) => a.source === null)).toBe(true);
  });
});

describe('after the closeout review', () => {
  // A canvas's content went through visual extraction before it was saved, so
  // an HTML canvas holding an SVG was saved with a placeholder in place of it.
  it('saves a code canvas holding an SVG exactly, and draws nothing from it', () => {
    // Arrange: a reply with an HTML canvas holding an SVG, and no writing_blocks override.
    const html = '<html><body><svg viewBox="0 0 10 10"><circle r="5"/></svg></body></html>';
    const raw = conversationSchema.parse({
      title: 'Canvas',
      create_time: 1,
      update_time: 2,
      conversation_id: 'c1',
      current_node: 'a',
      mapping: {
        root: { id: 'root', parent: null, children: ['u'] },
        u: {
          id: 'u',
          parent: 'root',
          children: ['a'],
          message: {
            id: 'u',
            author: { role: 'user' },
            content: { content_type: 'text', parts: ['Make a page'] },
            metadata: {},
            recipient: 'all',
          },
        },
        a: {
          id: 'a',
          parent: 'u',
          children: [],
          message: {
            id: 'a',
            author: { role: 'assistant' },
            content: {
              content_type: 'text',
              parts: [`Here:\n\n<WritingBlock id="c" variant="html">${html}</WritingBlock>`],
            },
            metadata: {},
            recipient: 'all',
          },
        },
      },
    });

    // Act: normalize it.
    const { conversation } = toConversation(raw, {
      url: 'https://chatgpt.com/c/c1',
      options: { artifactVersions: 'latest' },
    });

    // Assert: one canvas file holding the SVG as written, and no drawing.
    const attachments = conversation.messages.flatMap((m) => m.attachments);
    expect(attachments).toHaveLength(1);
    const canvas = attachments[0]?.source;
    expect(canvas?.kind === 'text' ? canvas.text : '').toContain(
      '<svg viewBox="0 0 10 10"><circle r="5"/></svg>',
    );
    expect(attachments.some((a) => a.name.startsWith('diagram-'))).toBe(false);
  });

  // \u and \x escapes were read as the letter after the backslash, so π
  // became "u03c0" in a drawn label with no sign that anything was wrong.
  it('decodes Unicode and hexadecimal escapes, and refuses a malformed one', () => {
    // Arrange / Act / Assert: a quoted string, a template literal, a code point, and a broken escape.
    expect(evalExpr(String.raw`'\u03c0 \x41'`)).toBe('π A');
    expect(evalExpr('`\\u{1F600} ${1}`')).toBe('😀 1');
    expect(() => evalExpr(String.raw`'\uZZ'`)).toThrow(ExprError);
    const { visuals } = extractGenuiVisuals(
      String.raw`<svg><text>{'\uZZ'}</text></svg>`,
      null,
      keyOf,
    );
    expect(visuals[0]?.visual).toMatchObject({ kind: 'drawing', sourceOnly: true });
  });
});
