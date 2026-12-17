/**
 * Follow-ups to the generative-UI drawings (#84): an `svg` code block gets a
 * drawn preview only in a generative-UI reply, where ChatGPT draws one, and
 * the words the drawings get in a note come in the note's language.
 */
import { describe, expect, it } from 'vitest';
import { evalExpr } from '../../../src/adapters/chatgpt/genui/expr';
import { extractGenuiVisuals } from '../../../src/adapters/chatgpt/genui/visuals';
import { toConversation } from '../../../src/adapters/chatgpt/normalize';
import { conversationSchema } from '../../../src/adapters/chatgpt/schema';
import type { Message } from '../../../src/model/conversation';

const SVG_BLOCK = '```svg\n<svg viewBox="0 0 10 10"><circle r="5"/></svg>\n```';

/** A chat of one question and one answer, the answer with `metadata`. */
function chat(answer: string, metadata: Record<string, unknown>) {
  return conversationSchema.parse({
    title: 'Icons',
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
          content: { content_type: 'text', parts: ['Make an icon'] },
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
          content: { content_type: 'text', parts: [answer] },
          metadata,
          recipient: 'all',
        },
      },
    },
  });
}

const answerOf = (
  raw: ReturnType<typeof chat>,
  labels?: Parameters<typeof toConversation>[1]['visualLabels'],
) =>
  toConversation(raw, {
    url: 'https://chatgpt.com/c/c1',
    options: { artifactVersions: 'latest' },
    ...(labels ? { visualLabels: labels } : {}),
  }).conversation.messages[1] as Message;

const text = (m: Message) => m.blocks.map((b) => (b.type === 'text' ? b.markdown : '')).join('\n');

describe('svg code block previews', () => {
  it('leaves an svg code block in an ordinary answer as code alone', () => {
    // Arrange: an answer about code, not a generative-UI reply.
    const raw = chat(`Here is the icon:\n\n${SVG_BLOCK}`, {});

    // Act: normalize it.
    const answer = answerOf(raw);

    // Assert: the code is there, with no preview and no drawing file.
    expect(text(answer)).toContain('<circle r="5"/>');
    expect(text(answer)).not.toContain('Preview');
    expect(answer.attachments).toEqual([]);
  });

  it('adds a preview after an svg code block in a generative-UI reply', () => {
    // Arrange: the same block in a reply ChatGPT marks as generative UI.
    const raw = chat(`Here is the icon:\n\n${SVG_BLOCK}`, { model_dil_v2: {} });

    // Act: normalize it.
    const answer = answerOf(raw);

    // Assert: the code, then a preview linking one drawing.
    expect(text(answer)).toMatch(/<circle r="5"\/>[\s\S]*\*\*Preview:\*\*/);
    expect(answer.attachments.map((a) => a.name)).toEqual(['diagram-01.png']);
  });
});

describe('words in the note language', () => {
  const russian = {
    diagram: (n: number) => `Рисунок ${n}`,
    preview: 'Превью',
    svgPreview: 'Превью SVG',
  };

  it('names a drawing without a caption and a preview with the given words', () => {
    // Arrange: a drawing with no caption, then an svg code block.
    const markup = `<svg viewBox="0 0 4 4"><rect width="4" height="4"/></svg>\n\n${SVG_BLOCK}`;

    // Act: take the visuals out with Russian words.
    const { text: out } = extractGenuiVisuals(markup, null, (n) => `m:${n}`, { labels: russian });

    // Assert: the Russian words, and no English ones.
    expect(out).toContain('![Рисунок 1](cc-attachment:m:1)');
    expect(out).toContain('**Превью:**');
    expect(out).toContain('![Превью SVG](cc-attachment:m:2)');
    expect(out).not.toMatch(/Diagram|Preview/);
  });

  it('passes the words from the adapter context to the note', () => {
    // Arrange: a generative-UI reply with a drawing.
    const raw = chat('<svg viewBox="0 0 4 4"><rect width="4" height="4"/></svg>', {
      model_dil_v2: {},
    });

    // Act: normalize it with Russian words.
    const answer = answerOf(raw, russian);

    // Assert: the drawing's link text is Russian.
    expect(text(answer)).toContain('![Рисунок 1](');
  });
});

describe('the evaluator after its globals are made once per drawing', () => {
  it('still reads the globals and charges Array.from to the drawing', () => {
    // Arrange / Act / Assert: globals, and the same budget across expressions.
    expect(evalExpr('Math.max(...Array.from({length: 3}, (_, i) => i))')).toBe(2);
    expect(evalExpr('Array.isArray([1]) && typeof JSON.stringify')).toBe('function');
    const budget = { steps: 1000, size: 10, depth: 0 };
    expect(() => evalExpr('Array.from({length: 50})', {}, budget)).toThrow(/too much work/);
  });
});
