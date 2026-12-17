// Fake platforms for the stands, answering from tests/fixtures like the real
// ones answered during discovery (docs/platforms-*.md).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptWebSocket } from './harness.mjs';

export const FIXTURES = join(import.meta.dirname, '..', 'fixtures');
export const fixture = (platform, name) =>
  JSON.parse(readFileSync(join(FIXTURES, platform, name), 'utf8'));
export const uuid = (n) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

const json = (res, value, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
const html = (res, title, cookie) => {
  res.writeHead(200, { 'content-type': 'text/html', ...(cookie ? { 'set-cookie': cookie } : {}) });
  res.end(`<!doctype html><title>${title}</title><p>stand`);
};

/**
 * chatgpt.com: the session token (after a page visit sets the cookie), the list
 * with archive and projects, conversations, signed file links (a new signature
 * each time), sandbox files. `content(fid, req, res, url)` may take over a file
 * download (return true) to drop or refuse it. `pictures` serves images.openai.com:
 * by path, the bytes, whether the chat page may read them (CORS) and their
 * Content-Type (`type`, image/png when not given).
 */
export function fakeChatgpt({
  chats = {},
  files = {},
  history = [],
  archived = [],
  projects = [],
  content,
  pictures,
} = {}) {
  const TOKEN = 'stand-token';
  const state = { conversationReads: 0, links: 0, contents: {}, noAuth: 0 };
  const handler = (req, res, url) => {
    if (url.hostname === 'images.openai.com') {
      const picture = pictures?.[url.pathname];
      if (!picture) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, {
        'content-type': picture.type ?? 'image/png',
        ...(picture.cors ? { 'access-control-allow-origin': '*' } : {}),
      });
      return res.end(picture.bytes);
    }
    const auth = req.headers.authorization === `Bearer ${TOKEN}`;
    if (url.pathname === '/api/auth/session') {
      return json(res, /sess=1/.test(req.headers.cookie ?? '') ? { accessToken: TOKEN } : {});
    }
    if (url.pathname === '/backend-api/estuary/content') {
      const fid = url.searchParams.get('id');
      state.contents[fid] = (state.contents[fid] ?? 0) + 1;
      if (content?.(fid, req, res, url)) return;
      const body = files[fid];
      if (!body) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(body);
    }
    if (url.pathname.startsWith('/backend-api/') && !auth) {
      state.noAuth++;
      return url.pathname === '/backend-api/conversations'
        ? json(res, { items: [] })
        : json(res, { detail: 'Unauthorized' }, 401);
    }
    let m;
    if (url.pathname === '/backend-api/conversations') {
      const all = url.searchParams.get('is_archived') === 'true' ? archived : history;
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      return json(res, {
        items: all.slice(offset, offset + limit),
        total: offset + limit + 1,
        limit,
        offset,
      });
    }
    if (url.pathname === '/backend-api/gizmos/snorlax/sidebar') {
      return json(res, {
        items: projects.map((p) => ({
          gizmo: { gizmo: { id: p.id, display: { name: p.name } } },
          conversations: { items: [] },
        })),
        cursor: null,
      });
    }
    if ((m = /^\/backend-api\/gizmos\/([^/]+)\/conversations$/.exec(url.pathname))) {
      return json(res, { items: projects.find((p) => p.id === m[1])?.chats ?? [], cursor: null });
    }
    if ((m = /^\/backend-api\/conversation\/([^/]+)$/.exec(url.pathname))) {
      state.conversationReads++;
      return chats[m[1]] ? json(res, chats[m[1]]) : json(res, { detail: 'Not found' }, 404);
    }
    if ((m = /^\/backend-api\/files\/download\/([^/]+)$/.exec(url.pathname))) {
      state.links++;
      return json(res, {
        status: 'success',
        download_url: `https://chatgpt.com/backend-api/estuary/content?id=${m[1]}&sig=n${state.links}`,
      });
    }
    if (/^\/backend-api\/conversation\/[^/]+\/interpreter\/download$/.test(url.pathname)) {
      return url.searchParams.get('sandbox_path') === '/mnt/data/fruits.csv'
        ? json(res, {
            status: 'success',
            download_url: '/backend-api/estuary/content?id=sandbox&sig=s',
          })
        : json(res, { status: 'error', error_code: 'file_not_found' });
    }
    return html(res, 'ChatGPT', 'sess=1; Domain=chatgpt.com; Path=/; Secure; SameSite=None');
  };
  return { hosts: ['chatgpt.com', ...(pictures ? ['images.openai.com'] : [])], handler, state };
}

/** File ids of the ChatGPT uploads fixture, and stand bytes for them. */
export const chatgptFile = (n) => `file_${String(n).padStart(32, '0')}`;
export function chatgptFiles() {
  return {
    [chatgptFile(2)]: Buffer.concat([Buffer.from('%PDF-1.4 stand pdf '), Buffer.alloc(300000, 7)]),
    [chatgptFile(4)]: Buffer.from('PK stand docx \u0001\u0002', 'latin1'),
    [chatgptFile(1)]: Buffer.from('89504e470d0a1a0a' + 'ab'.repeat(30), 'hex'),
    [chatgptFile(7)]: Buffer.from('89504e470d0a1a0a' + 'cd'.repeat(40), 'hex'),
    sandbox: Buffer.from('name,price\napple,3\npear,4\nplum,5\n'),
  };
}

/** The six ChatGPT fixture chats by id. */
export function chatgptChats() {
  const chats = {};
  for (const name of ['branches', 'uploads', 'image', 'code-file', 'canvas', 'search']) {
    const c = fixture('chatgpt', `conversation-${name}.json`);
    chats[c.conversation_id] = c;
  }
  return chats;
}

const batch = (rpc, payload) => {
  const line = JSON.stringify([
    ['wrb.fr', rpc, JSON.stringify(payload), null, null, null, 'generic'],
  ]);
  return `)]}'\n\n${line.length}\n${line}\n`;
};

/**
 * gemini.google.com: page tokens, batchexecute (history, list in pages linked by
 * a token, Gems, `notebooks` with their chats), GraphQL search over `searchable`,
 * and the file hosts. `listDelay` slows each list page; `images` and `documents`
 * are the file bytes.
 */
export function fakeGemini({
  chats = {},
  pages = null,
  searchable = [],
  listDelay = 0,
  image,
  documents = {},
  notebooks = null,
  /** `(chatId, pageToken) => true` to answer that history page with status 13. */
  historyFails = () => false,
} = {}) {
  const state = { listPages: 0, searches: 0, queries: [], lh3: 0, contribution: 0, history: 0 };
  const handler = (req, res, url) => {
    if (url.hostname === 'lh3.googleusercontent.com') {
      state.lh3++;
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      return res.end(image);
    }
    if (url.hostname === 'contribution.usercontent.google.com') {
      state.contribution++;
      const name = url.searchParams.get('filename');
      res.writeHead(200, {
        'content-disposition': `attachment; filename="${name}"`,
        'content-type': 'application/octet-stream',
      });
      return res.end(documents[name] ?? '');
    }
    if (url.pathname.endsWith('/executeQuery')) {
      state.searches++;
      const q = JSON.parse(url.searchParams.get('variables')).query.toLowerCase();
      state.queries.push(q);
      const found = searchable.filter((h) => h.title.toLowerCase().includes(q)).slice(0, 5);
      const snippets = found.map((h) => ({
        conversation: { conversationId: `c_${h.id}`, title: h.title },
        snippets: [{ timestamp: '2025-03-01T10:00:00Z' }],
      }));
      const answer = [
        {
          data: {
            viewer: {
              rpcs: { searchHistory: snippets.length ? { historySnippets: snippets } : null },
            },
          },
        },
      ];
      return setTimeout(() => json(res, answer), 100);
    }
    if (req.method === 'POST' && url.pathname.endsWith('/batchexecute')) {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const form = new URLSearchParams(raw);
        const rpc = url.searchParams.get('rpcids');
        if (form.get('at') !== 'stand-token') {
          res.writeHead(400);
          return res.end();
        }
        const args = JSON.parse(JSON.parse(form.get('f.req'))[0][0][1]);
        let payload = null;
        let delay = 0;
        if (rpc === 'hNvQHb' && historyFails(args[0].slice(2), args[2])) {
          state.history++;
          const line = JSON.stringify([['wrb.fr', rpc, null, null, null, [13], 'generic']]);
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(`)]}'\n\n${line.length}\n${line}\n`);
        }
        if (rpc === 'hNvQHb') {
          state.history++;
          const history = chats[args[0].slice(2)]?.history ?? [];
          const i = args[2] ? history.findIndex((p) => p[1] === args[2]) + 1 : 0;
          payload = history[i] ?? [[], null];
        }
        if (notebooks && rpc === 'HcT8bb') {
          payload = args[0] === notebooks.bot[0][0] ? notebooks.bot : null;
        } else if (notebooks && rpc === 'CNgdBe' && JSON.stringify(args[4]) === '[2]') {
          payload = notebooks.list;
        } else if (notebooks && rpc === 'MaZiqc' && typeof args[2][3] === 'string') {
          payload = args[2][3] === notebooks.bot[0][0] ? notebooks.chats : [null, null, []];
        } else if (rpc === 'MaZiqc') {
          const id = typeof args[2][5] === 'string' ? args[2][5].slice(2) : null;
          if (id) payload = chats[id]?.meta ?? [null, null, []];
          else if (pages) {
            state.listPages++;
            delay = listDelay;
            const n = args[1] ? Number(String(args[1]).slice(4)) : 0;
            payload = [null, n + 1 < pages.length ? `page${n + 1}` : null, pages[n]];
          } else payload = fixture('gemini', 'conversations-list.json');
        } else if (rpc === 'CNgdBe') {
          payload = args[0] === 1 ? fixture('gemini', 'gems-premade.json') : [null, null, []];
        }
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(batch(rpc, payload));
        }, delay);
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(
      '<!doctype html><title>Gemini</title><script>window.WIZ_global_data = {"SNlM0e":"stand-token","cfb2h":"boq_stand","FdrFJe":"-1"};</script>',
    );
  };
  return {
    hosts: [
      'gemini.google.com',
      'lh3.googleusercontent.com',
      'contribution.usercontent.google.com',
    ],
    handler,
    state,
  };
}

/** The Gemini fixture chats by id. */
export function geminiChats(names) {
  const chats = {};
  for (const name of names) {
    const c = fixture('gemini', `conversation-${name}.json`);
    chats[c.meta[2][0][0].slice(2)] = c;
  }
  return chats;
}

/**
 * claude.ai: organizations, the chat list, conversations, files by uuid, projects
 * with their documents, files and chats, a cloud session's artifacts and the
 * artifact's published file on its frame host. The sandbox and the timeline stream
 * answer 404, as for a chat without them. `files` maps a file uuid to its bytes.
 */
export function fakeClaude({ chats = {}, list = [], projects = [], files = {}, artifact } = {}) {
  const ORG = '00000000-0000-4000-8000-0000000000a1';
  const state = { files: 0, missing: [] };
  const frameHost = artifact && `${artifact.id}.frame.claudeusercontent.com`;
  const handler = (req, res, url) => {
    if (url.hostname === frameHost) {
      const ok = url.searchParams.get('__frame_t') === 'stand-asset-token';
      res.writeHead(ok ? 200 : 403, {
        'content-type': 'text/html',
        'access-control-allow-origin': '*',
      });
      return res.end(ok ? artifact.html : 'forbidden');
    }
    const path = url.pathname;
    let m;
    if (path === '/api/organizations') return json(res, [{ uuid: ORG }]);
    if ((m = /\/files\/([0-9a-f-]{36})\/contents$/.exec(path))) {
      state.files++;
      if (!files[m[1]]) {
        state.missing.push(path);
        return json(res, { error: 'not found' }, 404);
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(files[m[1]]);
    }
    if (path.endsWith('/chat_conversations_v2')) {
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      return json(res, {
        data: list.slice(offset, offset + limit),
        has_more: offset + limit < list.length,
      });
    }
    if ((m = /\/chat_conversations\/([0-9a-f-]{36})$/.exec(path))) {
      return chats[m[1]] ? json(res, chats[m[1]]) : json(res, { error: 'not found' }, 404);
    }
    if (path.endsWith('/projects_v2')) {
      return json(res, { data: projects.map((p) => p.project), has_more: false });
    }
    if ((m = /\/projects\/([0-9a-f-]{36})(\/[a-z_0-9]+)?$/.exec(path))) {
      const project = projects.find((p) => p.project.uuid === m[1]);
      if (!project) return json(res, { error: 'not found' }, 404);
      if (!m[2]) return json(res, project.project);
      if (m[2] === '/docs') return json(res, project.docs);
      if (m[2] === '/files') return json(res, project.files);
      if (m[2] === '/conversations_v2') return json(res, project.conversations);
    }
    if (artifact && path === `/v1/code/sessions/${artifact.session}`) {
      return json(res, { response_shape: artifact.meta });
    }
    if (artifact && path === `/api/frame/${artifact.id}`) {
      return json(res, {
        ver: artifact.ver,
        history: [artifact.ver],
        files: [{ path: 'index.html', contentType: 'text/html' }],
        assetToken: 'stand-asset-token',
        title: artifact.title,
      });
    }
    if (path.startsWith('/api/') || req.method !== 'GET') {
      // The sandbox file list and the timeline stream: none for these chats.
      state.missing.push(path);
      return json(res, { error: 'not found' }, 404);
    }
    return html(res, 'Claude');
  };
  return { hosts: ['claude.ai', ...(frameHost ? [frameHost] : [])], handler, state };
}

/**
 * grok.com and assets.grok.com: list by page token, conversation, tree, responses,
 * files; with `bots` (agents and transcripts by agent id), Grok Bot's gateway.
 */
export function fakeGrok({ chats = {}, pages = null, assets = {}, bots = null } = {}) {
  const state = { list: 0, conversations: 0, assets: 0, gateway: [] };
  const upgrade = (req, socket, url) => {
    if (!bots || url.pathname !== '/ws/bot/') return socket.destroy();
    state.gateway.push({ origin: req.headers.origin, cookie: req.headers.cookie ?? '' });
    acceptWebSocket(req, socket, (text, send) => {
      const frame = JSON.parse(text);
      if (frame.kind === 'bot_client') {
        return send(JSON.stringify({ connection_id: 'stand', user_id: 'stand' }));
      }
      const { name, args } = frame.params ?? {};
      const answer = (result) => send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }));
      if (frame.method === 'bot.command' && name === 'listAgents') return answer(bots.agents);
      if (frame.method === 'bot.command' && name === 'getAgentTranscript') {
        return answer(bots.transcripts[args.id]?.entries ?? []);
      }
      send(
        JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { message: 'command_rejected' } }),
      );
    });
  };
  const handler = (req, res, url) => {
    if (url.hostname === 'assets.grok.com') {
      state.assets++;
      const key = Object.keys(assets).find((k) => url.pathname.endsWith(k));
      if (!key) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, {
        'content-type': key.endsWith('.jpg') ? 'image/jpeg' : 'application/octet-stream',
        'access-control-allow-origin': 'https://grok.com',
        'access-control-allow-credentials': 'true',
      });
      return res.end(assets[key]);
    }
    let m;
    if (url.pathname === '/rest/app-chat/conversations') {
      state.list++;
      if (!pages) return json(res, fixture('grok', 'conversations-list.json'));
      const n = Number((url.searchParams.get('pageToken') ?? 'p0').slice(1));
      return json(res, {
        conversations: pages[n] ?? [],
        nextPageToken: n + 1 < pages.length ? `p${n + 1}` : null,
      });
    }
    if ((m = /^\/rest\/app-chat\/conversations_v2\/([^/]+)$/.exec(url.pathname))) {
      state.conversations++;
      return chats[m[1]] ? json(res, chats[m[1]].meta) : json(res, {}, 404);
    }
    if ((m = /^\/rest\/app-chat\/conversations\/([^/]+)\/response-node$/.exec(url.pathname))) {
      return json(res, chats[m[1]].nodes);
    }
    if ((m = /^\/rest\/app-chat\/conversations\/([^/]+)\/load-responses$/.exec(url.pathname))) {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const ids = new Set(JSON.parse(raw).responseIds);
        json(res, {
          responses: chats[m[1]].responses.responses.filter((r) => ids.has(r.responseId)),
        });
      });
      return;
    }
    return html(res, 'Grok', 'stand=1; Domain=grok.com; Path=/; Secure; SameSite=None');
  };
  return { hosts: ['grok.com', 'assets.grok.com'], handler, upgrade, state };
}

/** The Grok fixture chats by id. */
export function grokChats(names) {
  const chats = {};
  for (const name of names) {
    const c = fixture('grok', `conversation-${name}.json`);
    chats[c.meta.conversation.conversationId] = c;
  }
  return chats;
}

/**
 * chat.deepseek.com and files.deepseeksvc.com: the page keeps the token in
 * localStorage (`userToken`), the API wants it as a Bearer header and wraps every
 * answer in `{ code, data: { biz_code, biz_data } }`. Files answer without CORS
 * headers, as the real host does: a document by `ty=r`, an image only by `ty=p`.
 */
export function fakeDeepseek({ histories = {}, files = {} } = {}) {
  const TOKEN = 'stand-token';
  const state = { noAuth: 0, fileRequests: [], tokenOnFiles: 0 };
  const wrap = (bizData, bizCode = 0, bizMsg = '') => ({
    code: 0,
    msg: '',
    data: { biz_code: bizCode, biz_msg: bizMsg, biz_data: bizData },
  });
  const handler = (req, res, url) => {
    if (url.hostname === 'files.deepseeksvc.com') {
      if (req.headers.authorization) state.tokenOnFiles++;
      const id = url.searchParams.get('file_id');
      const ty = url.searchParams.get('ty');
      state.fileRequests.push(`${id}:${ty}:${url.searchParams.get('fmt') ?? ''}`);
      const file = files[id];
      const bytes = file && (file.image ? ty === 'p' && file.preview : ty === 'r' && file.bytes);
      if (!bytes) {
        res.writeHead(400, { 'content-type': 'application/octet-stream' });
        return res.end();
      }
      res.writeHead(200, {
        'content-type': file.image ? 'image/jpeg' : 'application/octet-stream',
      });
      return res.end(bytes);
    }
    if (url.pathname.startsWith('/api/')) {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        state.noAuth++;
        return json(res, { code: 40003, msg: 'INVALID_TOKEN', data: null });
      }
      if (url.pathname === '/api/v0/chat_session/fetch_page') {
        const sessions = Object.values(histories).map((h) => h.data.biz_data.chat_session);
        return json(res, wrap({ chat_sessions: sessions, has_more: false }));
      }
      if (url.pathname === '/api/v0/chat/history_messages') {
        const h = histories[url.searchParams.get('chat_session_id')];
        return json(res, h ?? wrap(null, 1, 'invalid chat session id'));
      }
      return json(res, wrap(null, 1, 'unknown'));
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(
      `<!doctype html><title>DeepSeek</title><script>localStorage.setItem('userToken', JSON.stringify({ value: '${TOKEN}', __version: '0' }));</script><p>stand`,
    );
  };
  return { hosts: ['chat.deepseek.com', 'files.deepseeksvc.com'], handler, state };
}

/** The DeepSeek fixture chats by id. */
export function deepseekHistories(names) {
  const out = {};
  for (const name of names) {
    const h = fixture('deepseek', `history-${name}.json`);
    out[h.data.biz_data.chat_session.id] = h;
  }
  return out;
}

/**
 * chat.qwen.ai: the token in the page's storage, the paged list, projects and
 * chats from fixtures; cdn.qwenlm.ai serves files by their keyed links and must
 * get no token.
 */
export function fakeQwen({ chats = {}, files = {} } = {}) {
  const TOKEN = 'stand-token';
  const state = { noAuth: 0, fileRequests: [], tokenOnFiles: 0 };
  const ok = (data) => ({ success: true, request_id: 'r', data });
  const all = Object.values(chats).map((c) => c.data);
  const item = (c) => ({
    id: c.id,
    title: c.title,
    created_at: c.created_at,
    updated_at: c.updated_at,
    chat_type: c.chat_type,
    project_id: c.project_id,
    pinned: false,
  });
  const projects = fixture('qwen', 'projects.json').data;
  const handler = (req, res, url) => {
    if (url.hostname === 'cdn.qwenlm.ai') {
      if (req.headers.authorization) state.tokenOnFiles++;
      state.fileRequests.push(url.pathname.split('/').pop());
      const body = url.searchParams.get('key') && files[url.pathname.split('/').pop()];
      if (!body) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(body);
    }
    if (url.pathname.startsWith('/api/v2/')) {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        state.noAuth++;
        return json(res, { success: false, data: { code: 'Unauthorized' } });
      }
      const path = url.pathname.slice('/api/v2'.length);
      const page = Number(url.searchParams.get('page') ?? '1');
      if (path === '/chats/') {
        const project = url.searchParams.get('project_id');
        const items = all.filter((c) => (c.project_id ?? null) === (project ?? null));
        return json(res, ok(page === 1 ? items.map(item) : []));
      }
      if (path === '/chats/pinned') return json(res, ok([]));
      if (path === '/projects/') return json(res, ok(projects));
      const project = projects.find((p) => path.startsWith(`/projects/${p.id}`));
      if (project) {
        return json(
          res,
          ok(path.endsWith('/files') ? { project_id: project.id, files: [] } : project),
        );
      }
      const chat = chats[path.replace(/^\/chats\//, '')];
      if (chat) return json(res, chat);
      return json(res, { success: false, data: { code: 'Not_Found', message: 'Chat not found' } });
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(
      `<!doctype html><title>Qwen</title><script>localStorage.setItem('qwen_access_token_state', JSON.stringify({ version: 1, stateId: 's', token: '${TOKEN}', expiresAt: Date.now() + 9e5, updatedAt: Date.now() }));</script><p>stand`,
    );
  };
  return { hosts: ['chat.qwen.ai', 'cdn.qwenlm.ai'], handler, state };
}

/** The Qwen fixture chats by id. */
export function qwenChats(names) {
  const out = {};
  for (const name of names) {
    const c = fixture('qwen', `chat-${name}.json`);
    out[c.data.id] = c;
  }
  return out;
}
