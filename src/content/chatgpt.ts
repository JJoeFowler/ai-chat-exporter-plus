import { ChatgptAdapter } from '../adapters/chatgpt/adapter';
import { CodedError } from '../shared/errors';
import { t } from '../shared/i18n';
import { handle } from '../shared/messages';
import { coded, isAlive, listHandlers } from './common';
import { mountPageButton } from './page-button';
import { showPanel } from './panel';

/**
 * Content script for chatgpt.com. Runs the adapter in the page's origin, where it
 * can ask the session for its access token. The same guard as on claude.ai
 * keeps a stale copy from answering after the extension was reloaded.
 */
declare global {
  interface Window {
    __aiChatExporterChatgptAlive?: () => boolean;
  }
}

if (!window.__aiChatExporterChatgptAlive?.()) {
  window.__aiChatExporterChatgptAlive = isAlive;
  const adapter = new ChatgptAdapter(
    (input, init) => fetch(input, init),
    () => location.href,
    location.origin,
    {
      // The words drawings get in the note, in the extension's language like the rest of it.
      visualLabels: {
        diagram: (n) => t('mdDiagram', String(n)),
        preview: t('mdSvgPreview'),
        svgPreview: t('mdSvgPreviewAlt'),
      },
    },
  );

  handle('content', {
    ping: () => ({ platform: 'chatgpt' as const }),
    'conversation:current-id': () => ({ id: adapter.getCurrentConversationId() }),
    'conversation:get': ({ id, options }) => coded(() => adapter.getConversation(id, options)),
    ...listHandlers('chatgpt', adapter),
    // Only Gemini needs search to reach chats its list does not return.
    'conversations:search': () => {
      throw new CodedError('platform-not-ready', 'No chat search on this platform');
    },
    'conversations:search-stop': () => null,
    'conversations:lookup': () => {
      throw new CodedError('platform-not-ready', 'No chat lookup on this platform');
    },
    'projects:list': () => coded(() => adapter.listProjects()),
    'project:get': ({ id }) => coded(() => adapter.getProject(id)),
    'project:current': () => coded(() => adapter.getCurrentProject()),
    'panel:show': (view) => {
      showPanel(view);
      return null;
    },
  });
  mountPageButton(() => adapter.getCurrentConversationId() !== null);
}
