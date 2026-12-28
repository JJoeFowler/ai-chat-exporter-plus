// Chat visuals extract: paste into the DevTools console on an open ChatGPT chat.
// Read-only. Saves a JSON file (chat-visuals-<id>.json) with ONLY the drawings and image
// records from the chat: every <svg>…</svg> block with the layout tags near it, the
// image records (web images and OpenAI's copies), and which messages carry the
// interactive-layout markup. The chat's title and its other text are left out: near a
// drawing, only the tags are kept, and quoted text inside a tag becomes "…".
(async () => {
  const id = location.pathname.match(/\/c\/([\w-]+)/)?.[1];
  if (!id) return console.warn('Open a saved ChatGPT conversation (URL with /c/<id>) first.');
  const { accessToken } = await (await fetch('/api/auth/session')).json();
  const r = await fetch(`/backend-api/conversation/${id}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!r.ok) return console.error('Conversation request failed', r.status);
  const conv = await r.json();

  // Only the whole tags in a piece of markup, without the text between them or in quotes.
  const tagsOnly = (s) =>
    (s.match(/<\/?[A-Za-z](?:[^<>"'`]|"[^"]*"|'[^']*'|`[^`]*`)*>/g) || [])
      .map((tag) => tag.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '"…"'))
      .join('');

  const out = {
    conversationId: id,
    svgs: [],
    imageRecords: [],
    layoutMessages: [],
  };
  const findImageRecords = (obj, path, msgId) => {
    if (!obj || typeof obj !== 'object') return;
    if (obj.original_content_url || obj.content_url) {
      out.imageRecords.push({ messageId: msgId, path, record: obj });
      return;
    }
    for (const [k, v] of Object.entries(obj)) findImageRecords(v, `${path}.${k}`, msgId);
  };

  for (const node of Object.values(conv.mapping)) {
    const m = node.message;
    if (!m) continue;
    const parts = (m.content?.parts || []).filter((p) => typeof p === 'string');
    const text = parts.join('\n');
    if (/<(box|row)\b/.test(text)) {
      out.layoutMessages.push({
        messageId: m.id,
        role: m.author?.role,
        hasFallbackMarkdown: typeof m.metadata?.model_dil_v2?.fallbackMarkdown === 'string',
        fallbackHasSvg: /<svg[\s>]/i.test(m.metadata?.model_dil_v2?.fallbackMarkdown || ''),
        metadataKeys: Object.keys(m.metadata || {}),
      });
    }
    for (const match of text.matchAll(/<svg[\s>][\s\S]*?<\/svg>/gi)) {
      const start = match.index;
      out.svgs.push({
        messageId: m.id,
        role: m.author?.role,
        before: tagsOnly(text.slice(Math.max(0, start - 200), start)),
        svg: match[0],
        after: tagsOnly(text.slice(start + match[0].length, start + match[0].length + 120)),
      });
    }
    findImageRecords(m.metadata, 'metadata', m.id);
    findImageRecords(m.content, 'content', m.id);
  }

  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `chat-visuals-${id.slice(0, 8)}.json`,
  });
  document.body.appendChild(a);
  a.click();
  a.remove();
  console.log(
    `%cSaved chat-visuals-${id.slice(0, 8)}.json: ${out.svgs.length} SVG drawings, ${out.imageRecords.length} image records, ${out.layoutMessages.length} layout messages. Attach that file where it is needed.`,
    'font-weight:bold;color:green',
  );
  return 'done';
})();
