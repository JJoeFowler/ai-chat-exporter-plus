// ChatGPT generative UI in Chrome: every drawing of the stress corpus
// (tests/fixtures/chatgpt/genui-corpus) drawn into a real PNG by the chat page,
// every hostile one kept as its exact source in a .svg.txt, each checked by
// its own file; code left as code with a preview after an svg block; and
// search pictures placed at the image tag that names them (`ref`, as ChatGPT
// writes it), read on the page (CORS allowed) or fetched by the sink (not
// allowed), each named after its bytes, and an HTML answer with no CORS
// marked unavailable rather than saved as a picture.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startStand } from '../harness.mjs';
import { fakeChatgpt, fixture, FIXTURES, uuid } from '../fakes.mjs';

const CORPUS = join(FIXTURES, 'chatgpt', 'genui-corpus');
const corpus = JSON.parse(readFileSync(join(CORPUS, 'corpus.json'), 'utf8'));
const read = (file) => readFileSync(join(CORPUS, file), 'utf8').trim();

/** A tiny real PNG, w × h, all one colour: what images.openai.com answers. */
function png(seed) {
  const bytes = Buffer.from(
    '89504e470d0a1a0a0000000d494844520000000100000001080200000090775' +
      '3de0000000c4944415408d763f8cfc0000003010100c9fe92ef0000000049454e44ae426082',
    'hex',
  );
  return Buffer.concat([bytes, Buffer.from([seed])]);
}

/** One message node of a conversation. */
const node = (n, parent, role, text, metadata = {}) => ({
  id: uuid(n),
  parent: parent === null ? 'client-created-root' : uuid(parent),
  children: [],
  message: {
    id: uuid(n),
    author: { role },
    create_time: 1765800000 + n,
    content: { content_type: 'text', parts: [text] },
    status: 'finished_successfully',
    end_turn: role === 'assistant',
    // Every reply of the corpus is a generative-UI one, as ChatGPT marks them.
    metadata:
      role === 'assistant'
        ? { ...metadata, model_dil_v2: { fallbackMarkdown: '', ...metadata.model_dil_v2 } }
        : metadata,
    recipient: 'all',
  },
});

/** One image component's result: a picture at /stand/<path>, search result image <index> of turn 900. */
const picture = (path, title, original, index) => ({
  state: {
    images: [
      {
        content_url: `https://images.openai.com/stand/${path}`,
        title,
        original_content_url: `https://example.org/${original}`,
        refs: [{ turn_index: 900, ref_type: 'image', ref_index: index }],
      },
    ],
  },
});

/** A chat with one reply per corpus drawing and code case, after one question. */
function corpusChat(id) {
  const replies = [
    ...corpus.drawings.map(
      (d) => `${d.file}:\n\n<box>\n${read(d.file)}\n</box>\n\nEnd of ${d.file}.`,
    ),
    ...corpus.code.map((c) => read(c.file)),
    [
      'Two dogs:',
      '<AsyncImage ref="turn900image0" aspectRatio="3:4"/>',
      'And another:',
      '<AsyncImage ref="turn900image1" aspectRatio="3:4"/>',
      'Not a dog:',
      '<AsyncImage ref="turn900image2" aspectRatio="3:4"/>',
      'The end.',
    ].join('\n\n'),
  ];
  const nodes = [node(0x71, null, 'user', 'Stress test drawings.')];
  replies.forEach((text, i) => {
    const metadata =
      i === replies.length - 1
        ? {
            model_dil_v2: {
              appData: {
                opGenui: {
                  // One component result per picture, as ChatGPT gives them, listed in another order.
                  componentResults: {
                    [uuid(0x7d)]: picture('html', 'HTML page', 'c.jpg', 2),
                    [uuid(0x7e)]: picture('no-cors', 'Not readable', 'b.gif', 1),
                    [uuid(0x7f)]: picture('readable', 'Readable', 'a.jpg', 0),
                  },
                },
              },
            },
          }
        : {};
    nodes.push(node(0x80 + i, i === 0 ? 0x71 : 0x80 + i - 1, 'assistant', text, metadata));
  });
  for (const n of nodes.slice(0, -1)) n.children = [nodes[nodes.indexOf(n) + 1].id];
  const mapping = {
    'client-created-root': { id: 'client-created-root', parent: null, children: [uuid(0x71)] },
  };
  for (const n of nodes) mapping[n.id] = n;
  return {
    title: 'Stress test drawings',
    create_time: 1765800000,
    update_time: 1765800100,
    conversation_id: id,
    current_node: nodes.at(-1).id,
    is_archived: false,
    mapping,
  };
}

/** Width and height from a PNG's header, or null when the bytes are not a PNG. */
function pngSize(bytes) {
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

export default {
  name: 'chatgpt-genui',
  async run(extDir) {
    const small = fixture('chatgpt', 'conversation-genui.json');
    const big = corpusChat(uuid(0x70));
    const readable = png(1);
    const fake = fakeChatgpt({
      chats: { [small.conversation_id]: small, [big.conversation_id]: big },
      pictures: {
        '/static-rsc-4/test-ruler': { bytes: png(2), cors: true },
        '/stand/readable': { bytes: readable, cors: true },
        '/stand/no-cors': { bytes: png(3), cors: false },
        '/stand/html': {
          bytes: Buffer.from('<html>Not found</html>'),
          cors: false,
          type: 'text/html',
        },
      },
    });
    const stand = await startStand({ extDir, ...fake });
    try {
      // The small fixture: its drawing a real PNG, its picture named after its bytes.
      const first = await stand.exportTab(`https://chatgpt.com/c/${small.conversation_id}`);
      assert.equal(first.ok, true);
      assert.equal(first.failedAttachmentCount, 0, 'no file failed');
      let all = stand.files();
      const diagram = all.find((f) => f.endsWith('/files/diagram-01.png'));
      assert.ok(diagram, 'the drawing saved as a PNG');
      const size = pngSize(stand.read(diagram));
      // A 120 × 60 viewBox: scaled up eight times at most, so 960 × 480 (genui/raster.ts).
      assert.ok(
        size && size.width === 960 && size.height === 480,
        `a 960 × 480 PNG, got ${JSON.stringify(size)}`,
      );
      assert.ok(
        stand.read(diagram).length > 2000,
        'the PNG has a drawing in it, not just a background',
      );
      assert.ok(
        all.some((f) => f.endsWith('/files/web-image-01.png')),
        'the .gif-named picture saved as the PNG it is',
      );

      // The corpus: every drawing drawn or kept as its source, as corpus.json says.
      const second = await stand.exportTab(`https://chatgpt.com/c/${big.conversation_id}`);
      assert.equal(second.ok, true);
      // The HTML answer is the one file not saved: marked unavailable, not failed while writing.
      assert.equal(second.failedAttachmentCount, 1, 'only the HTML answer not saved');
      all = stand.files().filter((f) => f.includes('Stress test drawings'));
      const pngs = all.filter((f) => /\/files\/diagram-\d+\.png$/.test(f));
      const sources = all.filter((f) => /\/files\/diagram-\d+\.svg\.txt$/.test(f));
      const drawn = corpus.drawings.filter((d) => d.expect === 'png').length + 1; // and the code block's preview
      const refused = corpus.drawings.filter((d) => d.expect === 'source').length;
      assert.equal(pngs.length, drawn, `${drawn} PNGs, got ${pngs.length}`);
      assert.equal(sources.length, refused, `${refused} sources, got ${sources.length}`);
      for (const path of pngs) {
        const s = pngSize(stand.read(path));
        assert.ok(s && s.width > 0 && s.height > 0, `${path} is a PNG`);
      }
      // Each drawing by its own file (one visual per reply, numbered in reading
      // order): two wrong outcomes can no longer cancel out in the counts, and a
      // refused one is its source exactly as the reply wrote it.
      for (const [i, drawing] of corpus.drawings.entries()) {
        const stem = `/files/diagram-${String(i + 1).padStart(2, '0')}`;
        const suffix = drawing.expect === 'png' ? '.png' : '.svg.txt';
        const path = all.find((f) => f.endsWith(stem + suffix));
        assert.ok(path, `${drawing.file} saved as ${stem}${suffix}`);
        if (drawing.expect === 'source') {
          assert.equal(stand.read(path).toString('utf8'), read(drawing.file), drawing.file);
        }
      }
      // The code block's preview is the drawing after the corpus.
      const preview = `/files/diagram-${String(corpus.drawings.length + 1).padStart(2, '0')}.png`;
      assert.ok(
        all.some((f) => f.endsWith(preview)),
        `the svg block's preview saved as ${preview}`,
      );
      const note = all.find((f) => f.endsWith('.md'));
      const markdown = stand.read(note).toString('utf8');
      assert.match(markdown, /\*\*Preview:\*\*/, 'the svg code block has its preview');
      assert.match(
        markdown,
        /```mermaid\nflowchart TB/,
        'the mermaid component is a mermaid block',
      );
      assert.ok(
        markdown.includes(read('nested-fences.md')),
        'the nested-fence examples are exactly as written',
      );
      // The one placeholder left is the literal example inside the nested-fence code.
      assert.equal(
        markdown.match(/cc-attachment:/g)?.length,
        1,
        'no placeholder left but the code example',
      );

      // Search pictures: one read on the page, one fetched by the sink, both named by their bytes.
      const dogs = all.filter((f) => /\/files\/web-image-\d+\.png$/.test(f));
      assert.equal(dogs.length, 2, 'both pictures saved as .png');
      assert.ok(
        dogs.some((f) => stand.read(f).equals(readable)),
        'the readable picture byte for byte',
      );
      assert.ok(
        dogs.some((f) => stand.read(f).equals(png(3))),
        'the picture the sink fetched byte for byte',
      );
      // Each at the tag that names it by ref, not after the reply.
      assert.match(
        markdown,
        /Two dogs:\s+!\[Readable\]\([^)]+\)\s+And another:\s+!\[Not readable\]\([^)]+\)\s+Not a dog:/,
        'each picture where its image tag was',
      );
      // The HTML answer: no file, and the reason in the note.
      assert.ok(
        !all.some((f) => /\/files\/web-image-\d+\.(?!png$)\w+$/.test(f)),
        'nothing saved under a guessed image name',
      );
      assert.match(markdown, /images\.openai\.com did not return a picture/, 'the reason given');
    } finally {
      await stand.close();
    }
  },
};
