# Redline

**Review any web page like a document, then hand the review to your coding agent.**

Redline is a Chrome extension for the moment you look at a page your agent built and think
"change this word, drop that sentence, make this button match that one". Instead of describing
where things are, you edit the page itself, like a document with tracked changes, and comment on
any element. Redline turns that into a precise Markdown review, with exact quotes, CSS selectors
and context, to paste into Claude Code, Cursor, Codex or any other coding agent.

![Editing a page in Redline: insertions in green, deletions struck out, numbered review items](public/help/edit-markup.png)

## Features

- **Edit the page like a document.** Click into any text and type, delete, select and replace,
  start new paragraphs, change links, make text bold. Every change becomes a tracked review item.
- **Comment on anything.** Pick an element (or a group of them, or the gap between two) and leave a note.
- **Relate two things.** "Move this there", "swap these", "make this match that".
- **See the result.** The **Markup** preview shows changes in place; **Clean** shows the page as if
  they were made. The page is restored exactly when you leave.
- **Export for agents.** Copy or download Markdown (or JSON), written so an agent can find each spot
  in the sources. "Copy only new or changed" makes a second review round easy.
- **Send it straight to your agent** (optional). With the small [Redline bridge](bridge/README.md) running
  on your computer, **Send** hands the review, plus instructions you type for this send, to an agent
  running in tmux (Claude Code, Codex, …), a session of a messaging tool you configure, or a new agent
  for the site's project.
- **Review threads** with your agent. On a local dev site that offers them, Redline shows the
  conversations anchored to passages (question, answer, resolve, reopen) and lets you reply and start new
  ones. Your side stays a draft until you save, copy or send; then it is kept with the site's sources. Any site can offer them: the open standard is in
  [docs/review-threads.md](docs/review-threads.md).
- **Copilot suggestions while you type** (optional, off by default). In the Edit tool and in comments,
  GitHub Copilot suggests how to go on, in grey; `Tab` takes it. It needs the bridge and
  [GitHub's language server](bridge/README.md#copilot-suggestions-optional), and sends the text around
  your caret to GitHub, so you turn it on yourself (**⋯ → Copilot suggestions**).
- **Private by design.** No server, no network requests (except to your own bridge on `127.0.0.1`, if you
  set one up, and to a local dev site's own thread endpoint), no host permissions on install: it runs
  only on the tab where you start it.
  See [PRIVACY.md](PRIVACY.md).

| Clean preview | The review list |
|---|---|
| ![The clean preview](public/help/clean.png) | ![The review list](public/help/list.png) |

## What the export looks like

```markdown
# Redline review — localhost:4321 (1 page, 6 items)

## Page: /blog.html — "Why I moved to Astro"

### 1. ✎ Replace text
- **Old:** "absolutely a game changer"
- **New:** "a big help"
- **Context:** …build times dropped to 4s, which was ⟦absolutely a game changer⟧ for my workflow. I can…
- **In element:** `article.post > p:nth-of-type(3)` (p)
- **Under heading:** ## Build speed

### 4. 𝐁 Format: make bold
- **Text:** "the bundle had grown"
…
```

## Install

Redline is not in the Chrome Web Store yet. To install it:

1. Download `redline-<version>.zip` from the [latest release](https://github.com/yaqihou/redline/releases/latest)
   and unzip it (or [build it from source](#develop)).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped folder.
4. Pin Redline to the toolbar (puzzle icon → pin). A help page opens on first install.

Works in Chrome and other Chromium browsers (Edge, Brave, Arc) with Manifest V3. For `file://` pages,
enable **Allow access to file URLs** in Redline's details.

## Use

1. Open the page to review and click the Redline icon (or press `Alt+Shift+R`).
2. **Edit** (`W`, the default): click into text and edit. `Ctrl+Z` undoes, `Ctrl+Alt+M` comments on a selection.
3. **Element** (`E`): click an element to comment on it; `Shift+click` groups; hover an edge to insert between.
4. **Relate** (`A`): pick something, then where it relates to.
5. **Copy** (`Shift+C`; **▴** picks Markdown, plain text or JSON) and paste into your agent, or **Send** (`Shift+S`) it there with instructions
   (needs the [bridge](bridge/README.md)).

On a page with review threads, a numbered teal comment badge marks each open thread: click it to read, reply,
resolve or reopen. A comment on selected text then offers **Thread** (kept with the site) or
**Review note** (in this review). What you write in threads is a draft you can still change; **Save** (`S`),
Copy or Send writes all drafts to the site at once. The list (`L`) shows the threads above your items.

Press `?` in review mode for all shortcuts, or open **⋯ → Help & guide** for the full guide.

| Key | Action |
|---|---|
| `Alt+Shift+R` | Review mode on / off |
| `W` / `E` / `A` | Edit / Element / Relate |
| `Enter`, `Shift+Enter` | Edit: new paragraph, line break (`Backspace` at a paragraph start joins) |
| `Ctrl+B` / `I` / `U`, `Ctrl+K` | Edit: bold / italic / underline, link |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Edit: undo / redo |
| `Tab` | Take the grey Copilot suggestion, if you turned them on (`Esc`: dismiss) |
| `P` / `L` / `M` / `O` / `V` | Page note / list / preview / open long texts / viewport sizes |
| `Shift+C` / `Shift+N` | Copy the review / copy only new or changed items |
| `Shift+S` | Send to your coding agent, with instructions |
| `S` | Save thread drafts to the site (Copy and Send do it too) |
| `Ctrl+Enter` | Press the main button of the open card: save a comment, start a thread, reply, send |
| `Esc`, right-click | Cancel the current step (right-click only while something is open) |

## Limits

- Chrome doesn't let extensions run on `chrome://` pages, the Web Store or the PDF viewer.
- Text in iframes, canvas or closed shadow DOM can't be edited as text; comment on the element instead.
- The preview is an approximation of the change, not a re-render of your source.
- Items are found again by their text: if the content changes a lot on reload, some are listed as "not found" (their quotes are kept).

## Make it yours

Redline was made for one person's way of reviewing. If yours differs, you don't have to take it as it
is. Try it for ten minutes, note what annoys you and what is missing, then hand this repository and
your list to your coding agent. [docs/building.md](docs/building.md) is written for it: a prompt to
start with, how the parts fit together, what is safe to change, recipes, and why Redline became what
it is. [AGENTS.md](AGENTS.md) has the short version, which many agents read on their own.

## Develop

```bash
npm install
npm run build          # typecheck + Vite builds (content script IIFE + service worker) → dist/
npm test               # unit tests (vitest + happy-dom)
npm run e2e            # end-to-end in Chrome for Testing, real mouse and keyboard (after a build)
npm run serve:fixtures # test pages at http://localhost:4321/blog.html
npm run screenshots    # regenerate the help/README screenshots
npm run package        # build and zip into release/
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for details, and [`docs/design.md`](docs/design.md) for the
design (anchoring, rendering, the edit model) and [`docs/research.md`](docs/research.md) for prior art.

```
public/                 manifest, icons, help page (copied to dist/)
src/background.ts       service worker: inject on click, downloads, help page, requests to the bridge
src/content/            content script: controller (modes, tools, items), editor (Edit tool),
                        preview (in-page markup), renderer (highlights, badges), drawer, popover,
                        send (the Send to agent panel), suggest (Copilot suggestions), threads
src/core/               pure logic, unit-tested: selectors, text index and quotes, edit model, export
bridge/                 optional local bridge (Python, no dependencies): Send to agent → tmux / messenger / new agent;
                        Copilot suggestions
test/unit, test/e2e, test/fixtures
```

## License

[MIT](LICENSE)
