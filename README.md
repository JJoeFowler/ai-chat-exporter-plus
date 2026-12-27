# CodingCat AI Chat Exporter

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/edkifblojljojogodolgmffacaiahkjk?label=chrome%20web%20store)](https://chromewebstore.google.com/detail/codingcat-ai-chat-exporte/edkifblojljojogodolgmffacaiahkjk)
[![Users](https://img.shields.io/chrome-web-store/users/edkifblojljojogodolgmffacaiahkjk)](https://chromewebstore.google.com/detail/codingcat-ai-chat-exporte/edkifblojljojogodolgmffacaiahkjk)
[![CI](https://github.com/nikolaylosev/ai-chat-exporter/actions/workflows/ci.yml/badge.svg)](https://github.com/nikolaylosev/ai-chat-exporter/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nikolaylosev/ai-chat-exporter)](https://github.com/nikolaylosev/ai-chat-exporter/releases/latest)
[![License: MIT](https://img.shields.io/github/license/nikolaylosev/ai-chat-exporter)](LICENSE)

A Chrome extension that saves your conversations from **claude.ai**, **gemini.google.com**, **grok.com**, **chatgpt.com**, **chat.deepseek.com**, **chat.qwen.ai**, **alice.yandex.ru**, **giga.chat** and **perplexity.ai** to your computer: the chat as a Markdown file, plus every file from the chat in its original format. Each conversation gets its own folder. Projects (Claude, ChatGPT, Grok, Qwen) can be exported with their instructions, files and chats, and Gemini notebooks with their chats. The output is ready to drop into an Obsidian vault.

> **Status:** in development. Claude works: the current chat, all chats or a selection, and projects, with uploads, files the model created and artifacts. Gemini works: the current chat, all chats or a selection, and notebooks, with uploads and generated images. Grok works: the current chat, all chats or a selection, and projects, with uploads, generated images, files the model created and regenerated answers; a Grok Bot's conversation is saved as one chat, with its questions and shopping offers as links. ChatGPT works: the current chat, all chats or a selection (archived chats and project chats included), and projects, with uploads, generated images, files made by code, canvas, branches, and the drawings and image-search pictures of its interactive replies. DeepSeek works: the current chat, all chats or a selection, with reasoning, web search with linked citations, uploads and branches; DeepSeek gives back uploaded documents as they were but images only as a smaller preview, and keeps no file for old uploads. Qwen (Qwen Studio) works: the current chat, all chats or a selection, and projects, with the summary of its thinking, code it ran, web search with linked citations, uploads, generated images and regenerated answers. Alice AI works: the current chat, all chats or a selection, with the summary of its reasoning, web search with linked citations, generated images and uploaded pictures; Alice gives no uploaded documents back, so a note only names them, and its projects and the main chat are not saved yet. GigaChat works: the current chat, all chats or a selection, with web search with linked citations, code it ran, the text it read from files, generated images and uploads; its projects (documents and presentations) and agents are not saved yet. Perplexity works: the current chat, all chats or a selection, and projects with their instructions and chats, with web searches with linked citations, generated images and uploads; Perplexity keeps an uploaded picture re-encoded as JPEG, and a project's files are not saved yet.

> [!IMPORTANT]
> **This is an unofficial, independent project.** It is not affiliated with, endorsed by, or sponsored by Anthropic, Google, xAI, OpenAI, DeepSeek, Alibaba, Yandex, Sber or Perplexity AI. "Claude" is a trademark of Anthropic. "Gemini" is a trademark of Google. "Grok" is a trademark of xAI. "ChatGPT" is a trademark of OpenAI. "DeepSeek" is a trademark of Hangzhou DeepSeek Artificial Intelligence Co., Ltd. "Qwen" is a trademark of Alibaba. "Alice" is a trademark of Yandex. "GigaChat" is a trademark of Sberbank. "Perplexity" is a trademark of Perplexity AI, Inc.
>
> The extension reads your conversations through the same undocumented internal interfaces that the claude.ai, gemini.google.com, grok.com, chatgpt.com, chat.deepseek.com, chat.qwen.ai, alice.yandex.ru, giga.chat and www.perplexity.ai web apps use. These interfaces can change at any time, which may break the extension.
>
> You are responsible for making sure your use of this extension complies with the terms of service of Claude, Gemini, Grok, ChatGPT, DeepSeek, Qwen, Alice AI, GigaChat and Perplexity. The MIT license covers only the code in this repository. It does not grant any rights to use those services or their interfaces.

## Features

- Export the current chat, all chats, or a selected set (search, date filter, checkboxes).
- Save the conversation as Markdown with YAML frontmatter and collapsible callouts for thinking, web search and tool calls; or as an HTML page (opens in any browser, prints to PDF) or JSON.
- Save every file from the chat: your uploads, files the model generated, artifacts, canvases and images.
- Export projects from Claude, ChatGPT and Grok: instructions, the project's own files and all its chats.
- Export Gemini notebooks with all their chats. Their sources are listed by name: Gemini keeps them in NotebookLM and gives no download for them.
- Progress, cancel, and an error report for bulk exports. A dropped connection or a busy service is tried again, and a chat that missed files is exported again next time.
- Keyboard shortcut for the current chat: `Alt+Shift+S` (`Option+Shift+S` on macOS).

Files are saved to `Downloads/AI Chats/<Title> - <YYYY-MM-DD> (<Platform>)/`.

## Privacy

- Everything stays on your computer. The extension has no server, no analytics and no telemetry.
- It talks only to claude.ai, gemini.google.com, grok.com, chatgpt.com, chat.deepseek.com, chat.qwen.ai, alice.yandex.ru, giga.chat, www.perplexity.ai and the file and script domains those sites use, and, if you set it up, to Obsidian's Local REST API plugin on your own computer (its key is kept in Chrome and sent only there).
- It uses your existing browser session. It never sees or stores your password. On ChatGPT it asks the open session for its access token, as the web app does, and keeps it only in memory while the tab is open. On DeepSeek it reads the sign-in token the web app keeps in the page's storage, for each request, and sends it only to chat.deepseek.com; on Qwen likewise, sending it only to chat.qwen.ai. Alice AI, GigaChat and Perplexity need no token.
- The full [privacy policy](PRIVACY.md) says what is read, what is stored in Chrome and where it goes.

## Installation

**Chrome Web Store.** Install it from [its page in the Chrome Web Store](https://chromewebstore.google.com/detail/codingcat-ai-chat-exporte/edkifblojljojogodolgmffacaiahkjk). Chrome updates it by itself.

You can also load it as an unpacked extension: from a release, from a CI build, or built from source.

**Release.** Open the repository's **Releases**, download `ai-chat-exporter-<version>.zip` from the latest one and unzip it. Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the unzipped folder (the one that contains `manifest.json`).

**CI build** of any branch. Every CI run keeps the built extension for 30 days.

1. Open the repository's **Actions** tab and pick the latest successful **CI** run for the branch you want (`main` for the current version).
2. Under **Artifacts**, download `ai-chat-exporter-<commit>` and unzip it.
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the unzipped folder (the one that contains `manifest.json`).

**From source.**

1. Install [Node.js](https://nodejs.org/) 22 or later.
2. Build:
   ```sh
   npm ci
   npm run build
   ```
3. Load the `dist` folder as in step 3 above.

**Then, either way:** into Downloads, a chat with its files and every export of several chats or a project is saved as **one .zip**, and a chat's note alone as one file. So Chrome makes one download per export, and if its **Ask where to save each file before downloading** is on, it asks once. To get the files unpacked straight into a folder of your choice (an Obsidian vault, for one), choose that folder under **Where to save** in the settings: the extension writes into it itself, with no question from Chrome.

To update, replace the folder with a newer build (or pull and run `npm run build` again) and click the reload button on the extension card.

## Usage

- **Save the current chat:** open a conversation on claude.ai, gemini.google.com, grok.com, chatgpt.com, chat.deepseek.com, chat.qwen.ai, alice.yandex.ru, giga.chat or www.perplexity.ai, click the extension icon and choose **Save this chat**, use the round button in the bottom right corner of the chat (its menu saves the chat with its files, its text only, or copies it as Markdown), or press `Alt+Shift+S` (`Option+Shift+S` on macOS). After the shortcut, a small panel in the corner of the chat page shows progress, the result and where it was saved. The icon shows ✓ when the file is saved, ! when something went wrong.
- **Save many chats:** in the popup, choose **Choose chats…**. The export page opens on the platform of the open tab, and a switch at the top changes it. It lists every chat with its dates and project (the Gem on Gemini; archived ChatGPT chats are marked; Gemini's list stops at about 1,000 chats, and **Find more chats with Gemini search** adds older ones through Gemini's own search, which takes several minutes; they appear as they are found and are remembered for the next visit, the next search goes on where the last one stopped, and the page says roughly how many older chats there are; **Add chats from Google Takeout…** reaches every chat: **Open Google Takeout** next to it, export My Activity with only Gemini Apps, as JSON, and pick the .zip or its `MyActivity.json`, which is read on your computer only. Gemini's list is remembered too, so the next visit reads only the newest chats and older ones stay listed, and Gemini chats saved before are listed even if neither the list nor the search has them); search, filter by date (creation date on Claude, Grok, ChatGPT, Qwen and Alice AI, last update on Gemini and DeepSeek, whose lists have no creation dates) and by whether a chat was saved (not saved yet, changed since saved, saved and unchanged; a save that missed files counts as changed), on Gemini by where a chat came from (its list, its search, Google Takeout, or only saved before), by project or Gem (or chats without one), sort (the sort and these choices are remembered for each service; the search box and dates are not), tick the ones you want (or all of them) and click **Save selected**. A long list can be stopped while it loads (**Stop and use these**), to work with the newest chats only. The export goes on in the background if you close the page, and you can cancel it (the chat being saved is finished first). A report in `_reports/` lists anything that failed. If a service keeps refusing because it is asked too often (ChatGPT does this), the export stops with a message; start it again later with **skip unchanged chats** on, and it goes on from where it stopped.
- **Save a project:** on a project page on Claude, ChatGPT, Grok or Qwen, or in a chat inside a project, click **Save project with its chats** in the popup. It goes to `Projects/<Name> (<Platform>)/`: a note with the description, the instructions and links, the project's files in `knowledge/`, and every chat of the project in `chats/`. **Choose projects…** opens the export page on the Projects tab to save several at once.
- **Save a Gemini notebook:** on a notebook page, click **Save notebook with its chats** in the popup. It goes to `Notebooks/<Name> (Gemini)/`: a note listing the sources by name and linking the chats and the notebook in NotebookLM, and every chat of the notebook in `chats/`. The source files are not saved; open the notebook in NotebookLM to get them. **Choose notebooks…** opens the export page on the Notebooks tab.
- **One .zip into Downloads:** a chat with its files, several chats or a project go as one archive (big exports in parts of about 500 MB); unzip it where you want, or save into a folder you choose (below) to skip that.
- **Save with files:** untick it in the popup or on the export page to save only the notes; each note still lists its files by name, and a project's own files are listed the same way.
- **Note format:** in the popup, above the link to the settings: Markdown, an HTML page (opens in any browser, prints to PDF), JSON or a Word document (.docx: the chat's png, jpg and gif images inside the document, other files linked in `files/`; formulas stay text). It applies to every export.
- **Search the archive:** **Search the archive** in the popup opens a page that searches every saved chat of every service at once, on your computer. Choose the folder that holds your exports (an Obsidian vault works too); .zip exports inside it are read without unpacking, so `Downloads/AI Chats` works. The text of the chats' files is searched too: text and code files, Word, Excel and PowerPoint documents (not PDFs yet). Words or a "phrase" (a word finds its other forms too, "tickets" finds "ticket" and "билеты" finds "билетов", in Russian, English and the browser's language when it is German, Spanish, French, Portuguese or Italian; **Word forms** turns that off), filters by service, author (your messages or the AI's replies), project and dates. A second box narrows the results to chats that also mention other words anywhere (`-word` leaves out the chats that have it); the results can be kept to messages or to files, and ordered by date either way or with the chats with most matches first. Each choice of service, author and place shows how many hits it would give. A hit opens the note at its message, with its images and a link back to the chat, or the file's text. The folder is read once and then only changed files are read again.
- **Complete from Google Takeout (Gemini):** Gemini keeps only the visible version of a chat and leaves some files out of its history (a video shows as one frame, some PDFs and audio), while Google Takeout keeps every prompt with its files. **Chats saved already? Add what Gemini's history left out…** on Gemini's tab of the export page opens a page that takes the folder of your saved chats and Takeout (the .zip with all its parts, or the unpacked folder): **Check** shows what each chat would get, **Add them** copies the missing files into each chat's `files/` folder and adds the missing prompts with their answers as a "From Google Takeout" section at the end of the note (Markdown and HTML notes; JSON and Word notes get the files). Running it again changes nothing; a report goes into `_reports/`. Unpack .zip exports into the folder first.
- **Choose messages:** **Choose messages…** in the popup or in the menu of the button on the chat page opens the chat's messages with a box each (Shift-click for a range; **All**, **None**, **Only mine**, **Only AI replies**). Save the chosen ones (with or without their files, in the chat's order) or copy them as Markdown. The note says how many of the chat it holds, and such a copy does not count as the chat's export for skipping or overwriting.
- **Save memory and instructions (Claude, Gemini, Grok, ChatGPT, GigaChat, Perplexity):** the button on the service's tab of the export page saves what it remembers about you and your custom instructions as one note, `Memory and instructions (<Service>).md`, where the chats go (in a vault, beside the service's chats). Claude and Grok keep their memory as one text they write, which the note keeps as it is; Gemini's are the saved instructions of its settings. GigaChat and Grok have no custom instructions; Perplexity shows no list of what it remembers on the free plan, so its note holds the personalization settings. Saved again, it replaces the note; in a vault, your own properties and notes in it are kept.
- **Copy:** the small button next to **Save this chat** puts the chat's Markdown on the clipboard, with its files listed by name, and saves nothing.
- **DeepSeek, Qwen, Alice AI, GigaChat and Perplexity ask first:** the first time, the popup on chat.deepseek.com, chat.qwen.ai, alice.yandex.ru, giga.chat or www.perplexity.ai, or the service's tab of the export page, shows **Allow access**; Chrome then asks whether the extension may read chat.deepseek.com and files.deepseeksvc.com, or chat.qwen.ai and cdn.qwenlm.ai, or alice.yandex.ru, or giga.chat and gc.cdn.giga.chat, or www.perplexity.ai and its two file hosts on Amazon S3. Until you allow it, nothing is read there and the button on the chat page does not appear.
- **Change the shortcut** at `chrome://extensions/shortcuts`. The settings page shows the current one.
- **Files** from the chat go into `files/` next to the note: your uploads in their original format, files the model created, artifacts with their real extension (`artifact-<title>.html`, `.jsx`, `.svg`…) and ChatGPT canvases (`canvas-<title>.md`). The drawings ChatGPT makes in its interactive replies are saved as pictures in the chat's colours (`diagram-01.png`, or the drawing's source as text, `diagram-01.svg.txt`, when it cannot be drawn), and a code block of SVG gets a preview after it; the note shows them where the reply had them, with the drawing's caption. When a service keeps only text extracted from a file (a long text pasted into ChatGPT, an old Claude upload), that text is saved as `<name>.extracted.txt` and marked in the note; Gemini's re-encoded images are marked too, and get the extension of their real format. A file that could not be saved is marked ⚠️ in the note with the reason, and the icon shows an orange !.
- **Straight into Obsidian:** choose your vault's own folder under **Where to save** and tick **This folder is an Obsidian vault**. Chats go into `AI Chats/<service>/` in the vault (the folder can be changed), and files and links follow the vault's settings: files where the vault keeps attachments (in a folder for each chat when that is one shared folder), wikilinks or Markdown links, images shown in the note. Each chat keeps one note: saving it again updates it in place and keeps the properties and tags you added and whatever you write under **My notes** at its end. The result has an **Open in Obsidian** link. Obsidian can be closed; no plugin is needed.
- **Obsidian through its Local REST API plugin:** for a browser that cannot write into a folder, or a vault you would rather not pick as a folder. Install and turn on the **Local REST API** community plugin in Obsidian, choose **Obsidian, through the Local REST API plugin** under **Where to save**, paste the plugin's API key and click **Check the connection** (Chrome asks for access to 127.0.0.1). Chrome must trust the plugin's own certificate (the settings page says how), or turn on the plugin's HTTP server and use `http://127.0.0.1:27123`. Notes, files, links and your additions work as above; Obsidian must be running. The plugin keeps the vault's settings closed by default, so you type the attachment folder and link style in the extension's settings.
- **Where to save:** Chrome's Downloads folder (default), or a folder you choose in the settings, for example `Documents/AI Chats` or a folder in your Obsidian vault. Chrome may not let you pick Documents, Downloads or Desktop themselves; create a folder inside them. Chrome may ask again for access to the folder after a restart: click **Save chat** in the popup and allow it. Brave turns writing into a chosen folder off by default: turn on `brave://flags/#file-system-access-api` (the settings page says so), or save into Downloads.
- **Saving a chat again** makes a new copy, `Chat (2)`, or overwrites the earlier one, as set in the settings. The extension remembers what it saved; the settings page can clear that memory. With **skip unchanged chats**, a bulk export skips chats that have not changed since they were saved, unless a file was missing last time: such a chat is saved again into its earlier folder, which gets the missing files.
- **Settings** (right-click the icon → Options): where to save, folder inside Downloads, platform name in folder names, the save button on chat pages, artifact versions (latest or all), thinking blocks, web searches and tool calls (one line per call or full input and output), branches in Claude, Grok and ChatGPT (only the one you see, or all), saving a chat again, skipping unchanged chats, pause between chats, the report, the shortcut panel.

## Permissions

| Permission                                                                                                         | Why                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `downloads`                                                                                                        | Save files into your Downloads folder                                                                                                    |
| `storage`                                                                                                          | Keep your settings                                                                                                                       |
| `offscreen`                                                                                                        | Turn generated Markdown and ZIP archives into downloadable files, write into the folder you chose (the background worker can do neither) |
| `activeTab`                                                                                                        | See whether the current tab is Claude, Gemini, Grok, ChatGPT, DeepSeek, Qwen, Alice AI, GigaChat or Perplexity when you open the popup   |
| `scripting`                                                                                                        | Load the site helper into a chat tab that was open before the extension was installed or reloaded                                        |
| `notifications`                                                                                                    | Report the result of a keyboard-shortcut export (can be turned off in settings)                                                          |
| `clipboardWrite`                                                                                                   | Put a chat's Markdown on the clipboard when you press Copy in the popup                                                                  |
| `https://claude.ai/*`                                                                                              | Read your conversations through the same requests the claude.ai web app makes, with your existing session                                |
| `https://gemini.google.com/*`                                                                                      | Read your Gemini conversations through the requests the Gemini web app makes, with your existing session                                 |
| `https://lh3.googleusercontent.com/*`, `https://lh3.google.com/*`, `https://contribution.usercontent.google.com/*` | Fetch images and files from Gemini chats when saving into a folder you chose or as a ZIP                                                 |
| `https://www.gstatic.com/*`, `https://gemini.gstatic.com/*`                                                        | Read the Gemini web app's scripts, only to find its chat search again when Gemini renames it                                             |
| `https://grok.com/*`                                                                                               | Read your Grok conversations through the requests the Grok web app makes, with your existing session                                     |
| `https://assets.grok.com/*`                                                                                        | Fetch files and images from Grok chats when saving into a folder you chose or as a ZIP                                                   |
| `https://chatgpt.com/*`                                                                                            | Read your ChatGPT conversations through the requests the ChatGPT web app makes, with your existing session, and fetch their files        |
| `https://images.openai.com/*` (optional)                                                                           | Fetch the pictures from ChatGPT image searches when the chat page cannot read them                                                       |
| `https://chat.deepseek.com/*` (optional)                                                                           | Read your DeepSeek conversations through the requests the DeepSeek web app makes, with your existing session                             |
| `https://files.deepseeksvc.com/*` (optional)                                                                       | Fetch uploads from DeepSeek chats (DeepSeek's file host)                                                                                 |
| `https://chat.qwen.ai/*` (optional)                                                                                | Read your Qwen conversations and projects through the requests the Qwen web app makes, with your existing session                        |
| `https://cdn.qwenlm.ai/*` (optional)                                                                               | Fetch uploads and generated images from Qwen chats (Qwen's file host)                                                                    |
| `https://alice.yandex.ru/*` (optional)                                                                             | Read your Alice AI conversations, with their pictures, through the requests the Alice AI web app makes, with your existing session       |
| `https://giga.chat/*` (optional)                                                                                   | Read your GigaChat conversations through the requests the GigaChat web app makes, with your existing session                             |
| `https://gc.cdn.giga.chat/*` (optional)                                                                            | Fetch uploads and generated images from GigaChat chats (GigaChat's file host)                                                            |
| `https://www.perplexity.ai/*` (optional)                                                                           | Read your Perplexity conversations and projects through the requests the Perplexity web app makes, with your existing session            |
| `https://ppl-ai-file-upload.s3.amazonaws.com/*` (optional)                                                         | Fetch uploads from Perplexity chats (Perplexity's file host on Amazon S3)                                                                |
| `https://user-gen-media-assets.s3.amazonaws.com/*` (optional)                                                      | Fetch generated images from Perplexity chats (Perplexity's image host on Amazon S3)                                                      |
| `https://127.0.0.1/*`, `http://127.0.0.1/*`, `https://localhost/*`, `http://localhost/*` (optional)                | Write into Obsidian through its Local REST API plugin on this computer                                                                   |

The optional ones are asked for only when you first use DeepSeek, Qwen, Alice AI, GigaChat or Perplexity, or set up the Local REST API plugin for the address you type, so the extension keeps working for everyone who never does. You can take them back on the extension's page in `chrome://extensions` (Site access).

More permissions will be added only when a feature needs them, each with its reason here.

## Development

```sh
npm run dev        # build in watch mode with hot reload; load dist/ as above
npm run build      # production build into dist/
npm run check      # type check, lint, format check, tests
npm test           # unit tests only
npm run e2e        # stands: the built extension in Chrome for Testing against fake platforms
npm run icons      # regenerate public/icons from the logo, assets/logo.png
npm run icons:christmas  # the same with a Santa hat; npm run icons brings the usual ones back
```

The repository runs the same checks and the build on every pull request (GitHub Actions).

**Releasing.** The version lives in `package.json`, and the manifest takes it from there.

1. Raise `version` in `package.json` (and `package-lock.json`, for example with `npm version 0.2.0 --no-git-tag-version`) in a pull request, and merge it.
2. Tag the merge on `main` and push the tag:
   ```sh
   git checkout main && git pull
   git tag v0.2.0
   git push origin v0.2.0
   ```

The **Release** workflow checks that the tag matches `package.json` (Chrome accepts only numbers, `vX.Y.Z`), runs the checks, builds, and publishes a GitHub release with `ai-chat-exporter-<version>.zip` and notes generated from the merged pull requests.

Notes on the build:

- **Vite + CRXJS.** CRXJS builds the manifest from TypeScript (`src/manifest.ts`), bundles every entry point it references, and reloads the popup and content scripts during development. A hand-written Vite config would need the same work done by scripts.
- **Saving generated text.** The background service worker cannot create blob URLs, so an offscreen document (`src/offscreen/`) turns Markdown into a blob URL, `chrome.downloads` saves it, and the URL is revoked afterwards. Files that already have a URL on the platform are downloaded from that URL directly.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the extension is built and why.
- [docs/ROADMAP.md](docs/ROADMAP.md): what comes next and in what order.
- [tests/e2e/README.md](tests/e2e/README.md): the stands, end-to-end tests in Chrome against fake platforms (`npm run e2e`).
- What the extension reads from each platform and how, recorded from real traffic: [Claude](docs/platforms-claude.md), [Gemini](docs/platforms-gemini.md), [Grok](docs/platforms-grok.md), [ChatGPT](docs/platforms-chatgpt.md), [DeepSeek](docs/platforms-deepseek.md), [Qwen](docs/platforms-qwen.md), [Alice AI](docs/platforms-alice.md), [GigaChat](docs/platforms-gigachat.md), [Perplexity](docs/platforms-perplexity.md).

## License

[MIT](LICENSE). See the disclaimer above: the license applies to this code only.
