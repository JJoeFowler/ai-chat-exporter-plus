/**
 * Generative-UI replies on chatgpt.com (docs/platforms-chatgpt.md, section 8):
 * drawings written as JSX-flavoured SVG with template blocks, and pictures from
 * an image search kept in the reply's metadata. Before these tests' code, an
 * export lost both: the drawings came out as broken markup and the pictures
 * were dropped. Each test says why the behaviour it checks matters.
 */
import { describe, expect, it } from 'vitest';
import { ChatgptAdapter } from '../../../src/adapters/chatgpt/adapter';
import { evalExpr, ExprError } from '../../../src/adapters/chatgpt/genui/expr';
import { pngSize } from '../../../src/adapters/chatgpt/genui/raster';
import { expandTemplate, genuiSvgToSvg, toValidSvg } from '../../../src/adapters/chatgpt/genui/svg';
import { extractGenuiVisuals, genuiPictures } from '../../../src/adapters/chatgpt/genui/visuals';
import { messageSchema } from '../../../src/adapters/chatgpt/schema';
import type { Message } from '../../../src/model/conversation';
import type { FetchLike } from '../../../src/util/http';
import { chatgptServer, loadConversations, ORIGIN } from './server';

const GENUI = '00000000-0000-4000-8000-000000000060';
const text = (m: Message | undefined) =>
  m?.blocks
    .filter((b) => b.type === 'text')
    .map((b) => b.markdown)
    .join('\n') ?? '';

describe('genui expressions', () => {
  // The drawings compute their own coordinates and labels; if any of these
  // forms fails, the drawing that uses it is left out of the PNG files.
  it('evaluates arithmetic, ternaries, template literals, indexing, Math and arrow functions to their JavaScript values', () => {
    // Arrange: the expressions use names a template block puts in scope.
    const scope = { x: 64, i: 1, j: 0, a: null };

    // Act: evaluate each form the real drawings were seen to use.
    const results = [
      evalExpr('x-20', scope),
      evalExpr('i===0?5:i===1?3:7', scope),
      evalExpr('`M${x-20} 65 l6 -5`', scope),
      evalExpr('["a","b","c"][i+1]', scope),
      evalExpr('Array.from({length:3}).length', scope),
      evalExpr('105-Math.pow(j-2,2)*1.6', scope),
      evalExpr('[1,2,3].map((v,k) => v*k).join(",")', scope),
      evalExpr('2**3**2', scope),
      evalExpr('a ?? 4', scope),
    ];

    // Assert: the same values JavaScript itself gives, including ** being right-associative.
    expect(results).toEqual([44, 3, 'M44 65 l6 -5', 'c', 3, 98.6, '0,2,6', 512, 4]);
  });

  // The markup comes from a model and is not trusted: evaluating it must not
  // be a way to run arbitrary code inside the extension.
  it('throws ExprError when an expression reaches for the Function constructor, a prototype or a page global', () => {
    // Arrange: expressions that would escape a naive evaluator.
    const attempts = ['[].map.constructor("return 1")()', 'x.__proto__', 'window', 'fetch("/")'];

    // Act and Assert: each one is refused with the evaluator's own error.
    for (const src of attempts) expect(() => evalExpr(src, { x: {} }), src).toThrow(ExprError);
  });
});

describe('genui drawings', () => {
  // Without running the blocks, a drawing like the three companion faces has
  // no shapes at all, only template code that no SVG renderer understands.
  it('expandTemplate repeats an #each body per item and keeps only the #if branch whose condition holds', () => {
    // Arrange: a loop over two positions with a different label for the first one.
    const markup =
      '<g>{#each [10,20] as x, i}<circle cx={x} r="2"/>{#if i===0}<text>{x}</text>{:else}<text>last</text>{/if}{/each}</g>';

    // Act: run the blocks and expressions.
    const out = expandTemplate(markup);

    // Assert: two circles at the evaluated positions, each with its own branch's label.
    expect(out).toBe(
      '<g><circle cx="10" r="2"/><text>10</text><circle cx="20" r="2"/><text>last</text></g>',
    );
  });

  // JSX leaves out an attribute whose value is null or false; writing
  // fill="null" instead would paint the shape black.
  it('expandTemplate drops an attribute whose expression is null instead of writing the word null', () => {
    // Arrange: a fill that the drawing switches off with null.
    const markup = '<rect fill={null} x="1"/>';

    // Act: expand it.
    const out = expandTemplate(markup);

    // Assert: the attribute is gone and the rest of the tag is untouched.
    expect(out).toBe('<rect x="1"/>');
  });

  // Browsers ignore JSX names like strokeWidth in standalone SVG, so lines
  // lose their width and dashes; and without the chat page the drawing has
  // no text colour, no font and a percent width that means nothing.
  it('toValidSvg renames JSX attributes to SVG ones and gives the root a namespace, a colour and a font', () => {
    // Arrange: JSX names next to an SVG name that really is camelCase (viewBox).
    const markup =
      '<svg viewBox="0 0 10 10" width="100%"><path strokeWidth="2" strokeDasharray="4 4" className="a"/><text textAnchor="middle">A</text></svg>';

    // Act: make it standalone SVG.
    const svg = toValidSvg(markup);

    // Assert: kebab-case names, viewBox untouched, no percent width, and the page's stand-ins on the root.
    expect(svg).toContain('stroke-width="2"');
    expect(svg).toContain('stroke-dasharray="4 4"');
    expect(svg).toContain('class="a"');
    expect(svg).toContain('text-anchor="middle"');
    expect(svg).toContain('viewBox="0 0 10 10"');
    expect(svg).not.toContain('width="100%"');
    expect(svg).toMatch(
      /<svg[^>]* xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]* color="#1f2937"[^>]* font-family="/,
    );
  });

  // A label computed from the reply's text could hold < or &, which would
  // make the whole drawing invalid XML and lose it.
  it('genuiSvgToSvg escapes markup characters that an expression puts into text', () => {
    // Arrange: an expression whose value contains a less-than sign.
    const markup = '<svg viewBox="0 0 1 1"><text>{"a<b"}</text></svg>';

    // Act: convert the drawing.
    const svg = genuiSvgToSvg(markup);

    // Assert: the character is escaped, so the SVG still parses.
    expect(svg).toContain('<text>a&lt;b</text>');
  });

  // 2000 px keeps a diagram sharp in print; the cap keeps a thumbnail-sized
  // drawing from coming out with lines as thick as bars.
  it('pngSize scales the long side to 2000 px but never more than eight times the drawing size', () => {
    // Arrange: a usual diagram size and a tiny step-by-step thumbnail.
    const usual = { width: 340, height: 220 };
    const tiny = { width: 110, height: 105 };

    // Act: size both.
    const usualSize = pngSize(usual.width, usual.height);
    const tinySize = pngSize(tiny.width, tiny.height);

    // Assert: the usual one reaches 2000 px; the tiny one stops at eight times.
    expect(usualSize).toEqual({ width: 2000, height: 1294 });
    expect(tinySize).toEqual({ width: 880, height: 840 });
  });
});

describe('genui visuals in a reply', () => {
  // The reader needs the picture where the reply talked about it, with the
  // caption the page showed under it, not a pile of files after the message.
  it('extractGenuiVisuals replaces a drawing and its caption with an inline link and an italic caption', () => {
    // Arrange: a drawing inside a layout box, followed by its caption.
    const markup =
      'Before\n<box>\n<svg viewBox="0 0 2 2"><rect strokeWidth="1"/></svg>\n<caption>Two squares.</caption>\n</box>\nAfter';

    // Act: take the visuals out of the reply.
    const { text: out, visuals } = extractGenuiVisuals(markup, {}, (n) => `m:visual:${n}`);

    // Assert: one drawing, linked where it was, captioned, with no raw markup left.
    expect(out).toContain('![Two squares.](cc-attachment:m:visual:1)');
    expect(out).toContain('*Two squares.*');
    expect(out).not.toContain('<svg');
    expect(out).not.toContain('<caption');
    expect(visuals).toHaveLength(1);
    expect(visuals[0]?.visual).toMatchObject({ kind: 'drawing', alt: 'Two squares.' });
  });

  // A drawing that cannot be evaluated must not be left in the text: the
  // cleanup after this step strips its <text> labels and leaves broken markup.
  // Taken out as its exact source, it is saved as inert text and linked.
  it('extractGenuiVisuals takes a drawing it cannot evaluate out of the text as a source-only drawing', () => {
    // Arrange: a drawing that calls a function the evaluator does not have.
    const markup = '<svg viewBox="0 0 2 2"><text>{secret()}</text></svg>';

    // Act: take it out.
    const { text: out, visuals } = extractGenuiVisuals(markup, {}, (n) => `m:${n}`);

    // Assert: a link in its place, and the visual holds the markup exactly as written.
    expect(out.trim()).toBe('![Diagram 1](cc-attachment:m:1)');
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
  });

  // OpenAI's copy of a search picture is the one the page showed and the only
  // one the export may fetch; the original is kept for the record. The
  // metadata goes through the zod schema first, as in the adapter.
  it('genuiPictures reads search pictures per component result with the OpenAI copy as the URL', () => {
    // Arrange: a message whose metadata holds one search picture and one component result of another shape.
    const message = messageSchema.parse({
      id: 'm1',
      author: { role: 'assistant' },
      content: { content_type: 'text', parts: ['x'] },
      metadata: {
        model_dil_v2: {
          appData: {
            opGenui: {
              componentResults: {
                a: {
                  state: {
                    images: [
                      {
                        content_url: 'https://images.openai.com/x',
                        original_content_url: 'https://e.org/p.GIF',
                        title: 'A <b>ruler</b>',
                      },
                    ],
                  },
                },
                b: { state: 'not an object' },
              },
            },
          },
        },
      },
    });

    // Act: read the pictures.
    const pictures = genuiPictures(message.metadata.model_dil_v2);

    // Assert: one group with OpenAI's copy, the original kept for the record, a plain-text title, a lowercase extension, and the odd result ignored.
    expect(pictures).toEqual({
      groups: [
        [
          {
            kind: 'picture',
            refs: [],
            picture: {
              kind: 'picture',
              url: 'https://images.openai.com/x',
              original: 'https://e.org/p.GIF',
              alt: 'A ruler',
              extension: 'gif',
            },
          },
        ],
      ],
    });
  });

  // A reply from before generative UI, or one whose metadata ChatGPT changed,
  // must export as before rather than fail.
  it('genuiPictures returns no pictures when the reply has no generative-UI metadata or it has another shape', () => {
    // Arrange: metadata with no model_dil_v2, and with a model_dil_v2 of the wrong type.
    const plainReply = messageSchema.parse({
      id: 'm2',
      author: { role: 'assistant' },
      content: { content_type: 'text', parts: ['x'] },
      metadata: {},
    });
    const oddReply = messageSchema.parse({
      id: 'm3',
      author: { role: 'assistant' },
      content: { content_type: 'text', parts: ['x'] },
      metadata: { model_dil_v2: 'unexpected' },
    });

    // Act: read the pictures of both.
    const fromPlain = genuiPictures(plainReply.metadata.model_dil_v2);
    const fromOdd = genuiPictures(oddReply.metadata.model_dil_v2);

    // Assert: nothing, and no error.
    expect(fromPlain).toEqual({ groups: [] });
    expect(fromOdd).toEqual({ groups: [] });
  });
});

describe('ChatgptAdapter.getConversation: generative UI', () => {
  const PICTURE = 'https://images.openai.com/static-rsc-4/test-ruler?purpose=fullsize';
  /** The fake chatgpt.com, with images.openai.com answering the picture as `picture` says. */
  const adapterWithPicture = (picture: 'served' | 'blocked') => {
    const server = chatgptServer(loadConversations('conversation-genui'));
    const fetchFn: FetchLike = (url, init) => {
      if (url !== PICTURE) return server.fetchFn(url, init);
      if (picture === 'blocked') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(
        new Response(new Uint8Array([71, 73, 70, 56]), {
          headers: { 'content-type': 'image/gif' },
        }),
      );
    };
    return new ChatgptAdapter(fetchFn, () => `${ORIGIN}/`, ORIGIN, { minGapMs: 0 });
  };

  // Read on the chat page, the picture needs no access to images.openai.com in
  // any sink: this is what lets that host stay optional.
  it('reads a search picture on the chat page into a data: URL when images.openai.com lets the page read it', async () => {
    // Arrange: images.openai.com answers the page's request with a GIF.
    const gpt = adapterWithPicture('served');

    // Act: read the conversation.
    const c = await gpt.getConversation(GENUI);

    // Assert: the picture's source is the GIF itself, not a link to fetch later.
    expect(c.messages[3]?.attachments[0]?.source).toEqual({
      kind: 'url',
      url: 'data:image/gif;base64,R0lGOA==',
    });
  });

  // When the browser blocks the read (no CORS header), the export must not fail:
  // the link still saves into Downloads, and elsewhere once the user allows the host.
  it('falls back to the picture URL when the chat page may not read it', async () => {
    // Arrange: the request fails as a CORS refusal does.
    const gpt = adapterWithPicture('blocked');

    // Act: read the conversation.
    const c = await gpt.getConversation(GENUI);

    // Assert: the picture keeps OpenAI's URL as its source.
    expect(c.messages[3]?.attachments[0]?.source).toEqual({
      kind: 'url',
      url: PICTURE,
      restricted: true,
    });
  });

  const adapter = () => {
    const server = chatgptServer(loadConversations('conversation-genui'));
    return new ChatgptAdapter(server.fetchFn, () => `${ORIGIN}/`, ORIGIN, { minGapMs: 0 });
  };

  // This is the whole path an export takes for such a chat: both kinds of
  // visual become files the note links in place. Tests have no DOM, so the
  // drawing cannot be drawn and must fall back to its source, as it would on
  // a page whose policy blocks the drawing: as plain text, never as an .svg
  // that would open as a live document.
  it('turns a drawing into an inline diagram file (inert source without a DOM) and a search picture into an inline web image', async () => {
    // Arrange: a fake chatgpt.com serving a chat with one drawing and one search picture.
    const gpt = adapter();

    // Act: read the conversation as an export does.
    const c = await gpt.getConversation(GENUI);
    const [, drawingReply, , pictureReply] = c.messages;

    // Assert: the drawing is linked where it was, and its file holds the evaluated, valid SVG.
    expect(text(drawingReply)).toMatch(
      /Here it is\.[\s\S]*!\[Three equal parts, the middle one filled\.\]\(cc-attachment:[^)]+:visual:1\)[\s\S]*Each part is a third\./,
    );
    const drawing = drawingReply?.attachments[0];
    expect(drawing).toMatchObject({
      origin: 'image',
      inline: true,
      name: 'diagram-01.svg.txt',
      mime: 'text/plain',
    });
    expect(drawing?.source).toMatchObject({ kind: 'text', mime: 'text/plain' });
    // The source exactly as the reply wrote it: the template, not the expanded SVG.
    const svg = drawing?.source?.kind === 'text' ? drawing.source.text : '';
    expect(svg).toMatch(/^<svg viewBox="0 0 120 60" width="100%">/);
    expect(svg).toContain('{#each [0,1,2] as i}');
    expect(svg).toContain('strokeWidth="2"');
    expect(svg).toMatch(/<\/svg>$/);

    // Assert: the picture replaces its component tag and is fetched from OpenAI's copy.
    expect(text(pictureReply)).toMatch(
      /!\[A wooden ruler marked in centimetres\]\(cc-attachment:[^)]+\)/,
    );
    expect(text(pictureReply)).not.toContain('AsyncImage');
    expect(pictureReply?.attachments[0]).toMatchObject({
      name: 'web-image-01.gif',
      origin: 'image',
      inline: true,
      source: {
        kind: 'url',
        url: 'https://images.openai.com/static-rsc-4/test-ruler?purpose=fullsize',
      },
    });
  });
});
