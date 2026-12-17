import { describe, expect, it } from 'vitest';
import type { Conversation } from '../../src/model/conversation';
import { closeFences, renderMarkdown, type RenderOptions } from '../../src/render/markdown';
import { LABELS } from './labels';

const base: RenderOptions = {
  labels: LABELS,
  includeThinking: true,
  includeToolCalls: true,
  toolCallDetail: 'compact',
  includeBranches: false,
  exportedAt: new Date('2026-10-13T09:10:00Z'),
  createdSource: 'platform',
  timeZone: 'Asia/Yekaterinburg',
};

const conversation: Conversation = {
  id: 'c1',
  platform: 'claude',
  title: 'How to "export" chats',
  createdAt: '2026-10-13T07:41:00Z',
  updatedAt: '2026-10-13T08:02:00Z',
  url: 'https://claude.ai/chat/c1',
  model: 'claude-opus-5-5',
  messages: [
    {
      id: 'm1',
      role: 'user',
      createdAt: '2026-10-13T07:41:00Z',
      blocks: [{ type: 'text', markdown: 'Save my chats.' }],
      attachments: [
        { id: 'a1', name: 'notes (1).pdf', origin: 'user-upload', source: null },
        { id: 'a2', name: 'chart.png', origin: 'image', source: null },
        { id: 'a3', name: 'data.csv', origin: 'user-upload', source: null },
      ],
    },
    {
      id: 'm2',
      role: 'assistant',
      createdAt: '2026-10-13T07:42:00Z',
      blocks: [
        { type: 'thinking', markdown: 'Plan:\n\n1. search' },
        {
          type: 'web-search',
          query: 'obsidian import',
          results: [{ title: 'Docs [v2]', url: 'https://example.com/a' }],
        },
        {
          type: 'tool-call',
          name: 'Bash',
          label: 'Ran a command',
          input: '{\n  "command": "ls"\n}',
          output: 'a.txt',
        },
        { type: 'text', markdown: 'Here is how:\n\n```js\nconsole.log(1)\n```\n' },
        { type: 'tool-call', name: 'Write', isError: true },
      ],
      attachments: [],
    },
  ],
  branches: [],
};

describe('renderMarkdown', () => {
  it('renders frontmatter, headings, callouts and attachments', () => {
    const md = renderMarkdown(conversation, {
      ...base,
      attachmentPaths: new Map([['a1', 'files/notes (1).pdf']]),
      attachmentErrors: new Map([['a3', 'HTTP 404']]),
    });
    expect(md).toBe(`---
title: "How to \\"export\\" chats"
platform: claude
conversation_id: "c1"
url: "https://claude.ai/chat/c1"
created: 2026-10-13T12:41:00+05:00
updated: 2026-10-13T13:02:00+05:00
created_source: platform
exported: 2026-10-13T14:10:00+05:00
model: "claude-opus-5-5"
project: null
message_count: 2
attachments: 3
tags: [ai-chat, claude]
---

# How to "export" chats

## User · 2026-10-13 12:41

Save my chats.

**Attachments:**
- [notes (1).pdf](files/notes%20%281%29.pdf)
- chart.png
- ⚠️ data.csv — could not download: HTTP 404

## Claude · 2026-10-13 12:42

> [!note]- Thinking
> Plan:
>
> 1. search

> [!info]- Web search: “obsidian import”
> - [Docs \\[v2\\]](https://example.com/a)

> [!abstract]- Tools (2)
> - **Bash**: Ran a command
> - **Write** (error)

Here is how:

\`\`\`js
console.log(1)
\`\`\`
`);
  });

  it('says how long the model thought when the platform says', () => {
    const timed: Conversation = {
      ...conversation,
      messages: [
        {
          id: 't',
          role: 'assistant',
          createdAt: null,
          blocks: [{ type: 'thinking', markdown: 'Hmm.', seconds: 162 }],
          attachments: [],
        },
      ],
    };
    expect(renderMarkdown(timed, base)).toContain('> [!note]- Thinking, 162 s');
  });

  it('says when an answer stopped before it was finished', () => {
    const stopped: Conversation = {
      ...conversation,
      messages: [
        {
          id: 's',
          role: 'assistant',
          createdAt: null,
          blocks: [],
          attachments: [],
          incomplete: true,
        },
      ],
    };
    expect(renderMarkdown(stopped, base)).toContain('*The answer stopped before it was finished.*');
  });

  it('leaves out thinking and tool calls when they are turned off', () => {
    const md = renderMarkdown(conversation, {
      ...base,
      includeThinking: false,
      includeToolCalls: false,
    });
    expect(md).not.toContain('[!note]');
    expect(md).not.toContain('[!info]');
    expect(md).not.toContain('[!abstract]');
    expect(md).toContain('Here is how:');
  });

  it('shows tool input and output in full mode with safe fences', () => {
    const withFence: Conversation = {
      ...conversation,
      messages: [
        {
          id: 'm',
          role: 'assistant',
          createdAt: null,
          blocks: [
            {
              type: 'tool-call',
              name: 'Write',
              label: 'Created a file',
              input: '{"x":1}',
              output: 'has ``` inside',
            },
          ],
          attachments: [],
        },
      ],
    };
    const md = renderMarkdown(withFence, { ...base, toolCallDetail: 'full' });
    expect(md).toContain(`> [!abstract]- Tools (1)
> **Write**: Created a file
>
> \`\`\`json
> {"x":1}
> \`\`\`
>
> \`\`\`\`
> has \`\`\` inside
> \`\`\`\``);
    expect(md).toContain('## Claude\n');
  });

  it('uses the export time when the platform has no date', () => {
    const md = renderMarkdown(
      { ...conversation, createdAt: null },
      { ...base, createdSource: 'export' },
    );
    expect(md).toContain('created: 2026-10-13T14:10:00+05:00\n');
    expect(md).toContain('created_source: export\n');
  });

  it('falls back to Untitled and quotes the project', () => {
    const md = renderMarkdown({ ...conversation, title: '', project: 'Proj: "A"' }, base);
    expect(md).toContain('title: "Untitled"\n');
    expect(md).toContain('# Untitled\n');
    expect(md).toContain('project: "Proj: \\"A\\""\n');
  });

  it('renders other branches only when asked', () => {
    const withBranches: Conversation = {
      ...conversation,
      branches: [
        {
          forkAfterMessageId: 'm1',
          messages: [
            {
              id: 'b1',
              role: 'assistant',
              createdAt: null,
              blocks: [{ type: 'text', markdown: 'Alt answer' }],
              attachments: [],
            },
          ],
        },
        {
          forkAfterMessageId: null,
          messages: [
            {
              id: 'b2',
              role: 'user',
              createdAt: null,
              blocks: [{ type: 'text', markdown: 'Alt start' }],
              attachments: [],
            },
          ],
        },
        {
          forkAfterMessageId: 'b2',
          messages: [
            {
              id: 'b3',
              role: 'assistant',
              createdAt: null,
              blocks: [{ type: 'text', markdown: 'Deep' }],
              attachments: [],
            },
          ],
        },
      ],
    };
    expect(renderMarkdown(withBranches, base)).not.toContain('Other branches');
    const md = renderMarkdown(withBranches, { ...base, includeBranches: true });
    expect(md).toContain(
      '## Other branches\n\n### Branch 2, after message 1\n\n#### Claude\n\nAlt answer\n\n### Branch 3, from the start\n\n#### User\n\nAlt start\n\n### Branch 4, after message 1 of branch 3\n\n#### Claude\n\nDeep\n',
    );
  });
});

describe('code fences a reply leaves open', () => {
  it('are closed at the end of the text, with the fence that opened them', () => {
    expect(closeFences('Here:\n```js\nconst a = 1;')).toBe('Here:\n```js\nconst a = 1;\n```');
    expect(closeFences('````md\n```js\nx\n```')).toBe('````md\n```js\nx\n```\n````');
    expect(closeFences('~~~\nx')).toBe('~~~\nx\n~~~');
  });

  it('leave closed fences alone', () => {
    const text = 'a\n```\nb\n```\nc\n````\n```\n````';
    expect(closeFences(text)).toBe(text);
  });

  it('do not swallow the next message', () => {
    const md = renderMarkdown(
      {
        ...conversation,
        messages: [
          {
            ...conversation.messages[0]!,
            blocks: [{ type: 'text', markdown: 'Run:\n```sh\nls' }],
            attachments: [],
          },
          {
            ...conversation.messages[0]!,
            id: 'm9',
            blocks: [{ type: 'text', markdown: 'Next.' }],
            attachments: [],
          },
        ],
      },
      base,
    );
    expect(md).toMatch(/ls\n```\n\n## /);
  });
});

describe('a chat read only partly', () => {
  it('says at the top that its oldest messages are missing', () => {
    const md = renderMarkdown({ ...conversation, incomplete: true }, base);
    expect(md).toMatch(/\n# How to "export" chats\n\n> ⚠️ The oldest messages are missing\.\n/);
    expect(renderMarkdown(conversation, base)).not.toContain('oldest messages');
  });
});

describe('renderMarkdown: inline attachments', () => {
  const withDrawing = (
    attachments: Conversation['messages'][number]['attachments'],
  ): Conversation => ({
    ...conversation,
    messages: [
      {
        id: 'd1',
        role: 'assistant',
        createdAt: '2026-10-13T07:42:00Z',
        blocks: [
          {
            type: 'text',
            markdown: 'Look:\n\n![Two \\[equal\\] parts](cc-attachment:d1:visual:1)\n\nDone.',
          },
        ],
        attachments,
      },
    ],
  });
  const drawing = {
    id: 'd1:visual:1',
    name: 'diagram-01.png',
    origin: 'image' as const,
    source: null,
    inline: true as const,
  };

  // A diagram belongs where the reply discussed it; listing it a second time
  // after the message would only repeat it.
  it('links a saved inline attachment where it was in the text and leaves it out of the file list', () => {
    // Arrange: the drawing was saved under a path with a space in it.
    const paths = new Map([['d1:visual:1', 'files/diagram 01.png']]);

    // Act: render the note.
    const md = renderMarkdown(withDrawing([drawing]), { ...base, attachmentPaths: paths });

    // Assert: an encoded relative link in place, with the escaped alt text kept, and no list entry.
    expect(md).toContain('Look:\n\n![Two \\[equal\\] parts](files/diagram%2001.png)\n\nDone.');
    expect(md).not.toContain('- ![');
  });

  // A file that failed must not leave a dead cc-attachment: link in the note;
  // its description stays readable and the list says what went wrong.
  it('leaves the description of an unsaved inline attachment in italics and lists the failure', () => {
    // Arrange: the download of the drawing failed.
    const errors = new Map([['d1:visual:1', 'HTTP 403']]);

    // Act: render the note.
    const md = renderMarkdown(withDrawing([drawing]), { ...base, attachmentErrors: errors });

    // Assert: plain italic text in place, no internal link, and the file named in the list.
    expect(md).toContain('*[Two [equal] parts]*');
    expect(md).not.toContain('cc-attachment:');
    expect(md).toContain('diagram-01.png');
  });

  // Obsidian shows an image in the note only with its own embed syntax.
  it('embeds a saved inline attachment with ![[path]] in an Obsidian vault with wikilinks', () => {
    // Arrange: a vault that uses wikilinks.
    const options = {
      ...base,
      obsidian: { wiki: true, keepLine: '%% keep %%' },
      attachmentPaths: new Map([['d1:visual:1', 'files/diagram-01.png']]),
    };

    // Act: render the note.
    const md = renderMarkdown(withDrawing([drawing]), options);

    // Assert: the vault's embed in place of the link.
    expect(md).toContain('![[files/diagram-01.png]]');
  });

  // The renderer is shared by every platform: text that merely shows the
  // placeholder syntax, in a message with no such attachment, is not touched.
  it('leaves placeholder-like text alone in a message without that inline attachment', () => {
    // Arrange: the same text, but the message has no inline attachment.
    const paths = new Map([['d1:visual:1', 'files/diagram-01.png']]);

    // Act: render the note.
    const md = renderMarkdown(withDrawing([]), { ...base, attachmentPaths: paths });

    // Assert: the text exactly as written.
    expect(md).toContain('![Two \\[equal\\] parts](cc-attachment:d1:visual:1)');
  });

  // A drawing that could not be drawn is saved as its source in a .svg.txt
  // file: an image embed of a text file would show nothing.
  it('links a saved inline file that is not a picture as an ordinary link', () => {
    // Arrange: the drawing was kept as its source.
    const paths = new Map([['d1:visual:1', 'files/diagram-01.svg.txt']]);

    // Act: render the note.
    const md = renderMarkdown(withDrawing([{ ...drawing, name: 'diagram-01.svg.txt' }]), {
      ...base,
      attachmentPaths: paths,
    });

    // Assert: a plain link, not an image.
    expect(md).toContain('Look:\n\n[Two \\[equal\\] parts](files/diagram-01.svg.txt)\n\nDone.');
  });
});
