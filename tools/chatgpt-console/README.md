# ChatGPT console scripts

Two read-only scripts for checking what chatgpt.com's internal API returns for a real chat, before or while changing the ChatGPT adapter. They are pasted into the browser's DevTools console on an open chat, so they run with the signed-in user's session and need nothing installed. They are not part of the extension and are never bundled into it.

Neither script changes anything in the account or sends data anywhere but chatgpt.com (or claude.ai) itself. Both work in any Chromium browser, including Chrome and Edge.

## Running one

1. Open the chat to check, so its address is `https://chatgpt.com/c/<id>`.
2. Open DevTools (F12, or Ctrl+Shift+J for the console directly) and go to the Console tab.
3. The first time, the browser refuses a paste and asks for proof that you mean it: type `allow pasting` by hand and press Enter.
4. Paste the whole script and press Enter.

## `chat-api-probe.js`

Answers the question "can the adapter's one request still get the whole chat?", which matters because on 2026-08-21 the ChatGPT page itself switched to reading long chats in sections of at most 100 turns.

For a ChatGPT chat it reads the conversation three ways: the one-request `/backend-api/conversation/{id}` route the adapter uses; the paged `/backend-api/conversations/{id}?num_turns=100&before=<cursor>` route the page uses, followed back to the first turn; and one oversized page, to see the server's limit. For each it reports the HTTP status, the time taken, and counts of messages, words, thinking blocks and every kind of image the adapter has to handle. A deep scan then searches every field of every message, tool output included, for SVG markup, OpenAI file pointers, sandbox files and web image addresses, with a short sample of where each was found. A final verdict line says whether the one-request route returned the whole chat.

For a Claude chat it checks that the conversation endpoint returns the whole tree, with counts of messages, words, files and artifact tool calls.

When it finishes it prints the results as one block of JSON and copies that block to the clipboard. The samples in the deep scan are short pieces of the chat's own data, so look at them before pasting the results anywhere public.

## `chat-visuals-extract.js`

Saves a file named `chat-visuals-<id>.json` (browser download) holding only the visual parts of a ChatGPT chat, as test material for the generative-UI code in `src/adapters/chatgpt/genui/`: every `<svg>` drawing with the layout tags near it, every image record found in a message's metadata or content (search pictures with their `content_url` and `original_content_url`), and a list of the messages that use layout markup, with whether ChatGPT's `fallbackMarkdown` for that message kept the drawing. The chat's title and its other text are left out: near a drawing only the tags are kept, and quoted text inside a tag becomes "…". The drawings, with their labels, and the picture records are still the chat's own content, and the file and its name hold the chat's ID: anonymize them before they go into `tests/fixtures/`, as the rest of the fixtures are.
