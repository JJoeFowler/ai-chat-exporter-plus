/* global copy -- the DevTools console's own helper that puts text on the clipboard */
// Chat API probe: paste into the DevTools console on an open ChatGPT or Claude chat.
// Read-only. It uses your own logged-in session and sends nothing anywhere else.
// It prints counts and, for ChatGPT, short samples of what it found: read them before sharing.
// ChatGPT: compares the legacy one-call endpoint with the paged endpoint used since 2026-08-21.
// Claude: checks that the conversation endpoint returns the whole tree.
(async () => {
  const words = (s) => (s.match(/\S+/g) || []).length;
  const textOf = (m) => {
    const c = m?.content;
    if (!c) return '';
    if (Array.isArray(c.parts)) return c.parts.filter((p) => typeof p === 'string').join('\n');
    if (typeof c.text === 'string') return c.text;
    return '';
  };
  // Counts what an exporter has to handle: text, older "thinking" content, and each kind of image.
  const tally = (msgs) => {
    const r = {
      userMsgs: 0,
      assistantMsgs: 0,
      toolMsgs: 0,
      words: 0,
      thinkingMsgs: 0,
      reasoningRecaps: 0,
      openaiImages: 0,
      uploadedImages: 0,
      webImageLinks: 0,
      imageSearchGroups: 0,
      svgBlocks: 0,
    };
    for (const m of msgs) {
      const role = m?.author?.role;
      const ct = m?.content?.content_type || '';
      if (ct === 'thoughts') r.thinkingMsgs++;
      if (ct === 'reasoning_recap') r.reasoningRecaps++;
      // OpenAI-hosted images (generated or uploaded) arrive as sediment:// or file-service:// pointers
      for (const p of m?.content?.parts || []) {
        if (p && typeof p === 'object' && p.content_type === 'image_asset_pointer') {
          if (role === 'user') r.uploadedImages++;
          else r.openaiImages++;
        }
      }
      // Image search results / carousels ride in content_references
      for (const ref of m?.metadata?.content_references || []) {
        if (/image/i.test(ref?.type || '')) r.imageSearchGroups++;
      }
      if (role === 'user') r.userMsgs++;
      else if (role === 'assistant') r.assistantMsgs++;
      else {
        if (role === 'tool') r.toolMsgs++;
        continue;
      }
      const t = textOf(m);
      r.words += words(t);
      r.svgBlocks += (t.match(/```[ \t]*(svg|xml|html)?[^\n]*\n[\s\S]*?<svg[\s>]/gi) || []).length;
      r.webImageLinks += (t.match(/!\[[^\]]*\]\(https?:\/\/[^)]+\)/g) || []).length;
    }
    return r;
  };

  // Deep scan: looks through every field of every message (tool output, metadata, widgets),
  // because images and SVGs can hide outside the visible text.
  const deepScan = (msgs) => {
    const count = (s, re) => (s.match(re) || []).length;
    const d = {
      contentTypes: {},
      authors: {},
      examples: {},
      svgAnywhere: 0,
      openaiFilePointers: 0,
      sandboxFiles: 0,
      webImageUrls: 0,
      imageFieldsInMetadata: 0,
    };
    const note = (key, msg, snippet) => {
      if (!d.examples[key])
        d.examples[key] = {
          role: msg?.author?.role,
          contentType: msg?.content?.content_type,
          snippet: snippet.slice(0, 160),
        };
    };
    for (const m of msgs) {
      const ct = m?.content?.content_type || '(none)';
      d.contentTypes[ct] = (d.contentTypes[ct] || 0) + 1;
      const who = `${m?.author?.role || '?'}${m?.author?.name ? ':' + m.author.name : ''}${m?.recipient && m.recipient !== 'all' ? ' -> ' + m.recipient : ''}`;
      d.authors[who] = (d.authors[who] || 0) + 1;
      const s = JSON.stringify(m)
        .replace(/\\u003c/gi, '<')
        .replace(/\\u003e/gi, '>');
      const tally = (key, re) => {
        const n = count(s, re);
        if (n) {
          d[key] += n;
          const i = s.search(re);
          note(key, m, s.slice(Math.max(0, i - 40), i + 120));
        }
      };
      tally('svgAnywhere', /<svg[\s>]/gi);
      tally('openaiFilePointers', /(file-service|sediment):\/\/[\w-]+/g);
      tally('sandboxFiles', /sandbox:\/mnt\/data\/[^\s"')\]]+/g);
      tally('webImageUrls', /https?:\/\/[^\s"')\]]+\.(png|jpe?g|gif|webp|svg)(\?[^\s"')\]]*)?/gi);
      tally('imageFieldsInMetadata', /"(image_url|image_results|images|thumbnail_url)"\s*:/g);
    }
    return d;
  };

  if (location.hostname.includes('chatgpt.com') || location.hostname.includes('openai.com')) {
    const id = location.pathname.match(/\/c\/([\w-]+)/)?.[1];
    if (!id) return console.warn('Open a saved ChatGPT conversation (URL with /c/<id>) first.');
    const { accessToken } = await (await fetch('/api/auth/session')).json();
    const H = { Authorization: `Bearer ${accessToken}` };
    const report = { conversationId: id };

    // 1) Legacy one-call endpoint: full mapping tree, walk the active branch
    const t0 = performance.now();
    const legacyRes = await fetch(`/backend-api/conversation/${id}`, { headers: H });
    report.legacyStatus = legacyRes.status;
    if (legacyRes.ok) {
      const d = await legacyRes.json();
      const branch = [];
      for (let n = d.current_node; n && d.mapping[n]; n = d.mapping[n].parent)
        if (d.mapping[n].message) branch.unshift(d.mapping[n].message);
      report.legacy = {
        nodesInTree: Object.keys(d.mapping).length,
        ...tally(branch),
        ms: Math.round(performance.now() - t0),
      };
    } else {
      report.legacyError = (await legacyRes.text()).slice(0, 200);
    }

    // 2) Paged endpoint the web app now uses, following start_cursor back to the start
    const t1 = performance.now();
    const pages = [];
    let before = null,
      status = null,
      guard = 0;
    while (guard++ < 400) {
      const url = `/backend-api/conversations/${id}?include_has_versions=true&num_turns=100${before ? `&before=${encodeURIComponent(before)}` : ''}`;
      const r = await fetch(url, { headers: H });
      status = r.status;
      if (!r.ok) {
        report.pagedError = (await r.text()).slice(0, 200);
        break;
      }
      const j = await r.json();
      const p = j.messages ? j : j.conversation || j.data?.conversation || j.data || j;
      if (!Array.isArray(p.messages)) {
        report.pagedShape = Object.keys(p).slice(0, 15);
        break;
      }
      pages.unshift(p.messages);
      if (!p.page_info?.has_previous_page) break;
      before = p.page_info.start_cursor;
      if (!before) {
        report.pagedError = 'has_previous_page but no start_cursor';
        break;
      }
    }
    report.pagedStatus = status;
    const seen = new Map();
    for (const pg of pages)
      for (const it of pg) {
        const m = it.message || it;
        seen.set(it.id || m.id, m);
      }
    report.paged = {
      pages: pages.length,
      ...tally([...seen.values()]),
      ms: Math.round(performance.now() - t1),
    };
    report.deepScan = deepScan([...seen.values()]);
    if (pages[0]?.[0]) report.pagedItemKeys = Object.keys(pages[0][0]).slice(0, 12);

    // 3) Does the paged endpoint accept a big page size? If so, one request can fetch a whole long chat.
    const big = await fetch(
      `/backend-api/conversations/${id}?include_has_versions=true&num_turns=1000`,
      { headers: H },
    );
    // A 422 here only means the server caps the page size; it is not a failure of the probe.
    report.bigPage = { status: big.status };
    if (!big.ok) report.bigPage.note = (await big.text()).slice(0, 200);
    if (big.ok) {
      const j = await big.json();
      const p = j.messages ? j : j.conversation || j.data?.conversation || j.data || j;
      if (Array.isArray(p.messages))
        Object.assign(report.bigPage, {
          items: p.messages.length,
          hasOlderPages: p.page_info?.has_previous_page,
        });
    }

    if (report.legacy && report.paged) {
      report.verdict =
        report.legacy.words >= report.paged.words * 0.98
          ? 'Legacy endpoint returned the whole chat.'
          : `Legacy endpoint is SHORT: ${report.legacy.words} vs ${report.paged.words} words. Paged loading is required.`;
    } else if (!report.legacy) {
      report.verdict = `Legacy endpoint failed (HTTP ${report.legacyStatus}). Paged loading is required.`;
    }
    const out = JSON.stringify(report, null, 2);
    console.log('Chat API probe (ChatGPT) results:\n' + out);
    try {
      copy(out);
      console.log('%cResults copied to the clipboard.', 'font-weight:bold;color:green');
    } catch {
      console.log('Copy the results above by hand: this console has no copy() helper.');
    }
    return 'done';
  }

  if (location.hostname.includes('claude.ai')) {
    const id = location.pathname.match(/\/chat\/([\w-]+)/)?.[1];
    if (!id) return console.warn('Open a Claude chat (URL with /chat/<id>) first.');
    const orgs = await (await fetch('/api/organizations')).json();
    const report = { conversationId: id, orgCount: orgs.length };
    for (const org of orgs) {
      const r = await fetch(
        `/api/organizations/${org.uuid}/chat_conversations/${id}?tree=True&rendering_mode=messages&render_all_tools=true`,
      );
      if (!r.ok) continue;
      const d = await r.json();
      const msgs = d.chat_messages || [];
      let w = 0,
        svg = 0,
        files = 0,
        artifacts = 0;
      for (const m of msgs) {
        const t =
          (m.content || []).map((c) => c.text || c.input?.content || '').join('\n') || m.text || '';
        w += words(t);
        svg += (t.match(/<svg[\s>]/gi) || []).length;
        files += (m.files_v2 || m.files || []).length + (m.attachments || []).length;
        artifacts += (m.content || []).filter(
          (c) => c.type === 'tool_use' && /artifact/.test(c.name || ''),
        ).length;
      }
      Object.assign(report, {
        status: r.status,
        messages: msgs.length,
        words: w,
        svgMentions: svg,
        filesOrAttachments: files,
        artifactToolCalls: artifacts,
        topKeys: Object.keys(d).slice(0, 15),
      });
      break;
    }
    const out = JSON.stringify(report, null, 2);
    console.log('Chat API probe (Claude) results:\n' + out);
    try {
      copy(out);
      console.log('%cResults copied to the clipboard.', 'font-weight:bold;color:green');
    } catch {
      console.log('Copy the results above by hand: this console has no copy() helper.');
    }
    return 'done';
  }

  console.warn('Run this on chatgpt.com or claude.ai.');
})();
