# Changelog

All notable changes to Redline. Versions follow [semantic versioning](https://semver.org/).

## [Unreleased]

## [0.8.0] - 2026-12-23

### Added
- **Thread drafts.** Starting, answering, resolving or reopening a review thread no longer changes the
  site (and reloads the page) each time. It is a draft in your review that you can still edit or
  delete. **Save** (`S`), **Copy** or **Send** writes all drafts to the site together, with one reload,
  before the export is built, so the agent finds them. Drafts survive a reload or a browser restart.
- **Copilot suggestions while you type** (optional, off by default). In the Edit tool, comments, replies and Send
  instructions, GitHub Copilot suggests how to go on, in grey; `Tab` takes it. Turn it on in **⋯**. It needs the
  bridge (0.2.0, in this release) and GitHub's language server, and **sends the text around your caret to
  GitHub**: see [PRIVACY.md](PRIVACY.md) and [bridge/README.md](bridge/README.md#copilot-suggestions-optional).
  `redline-bridge.py copilot status | login | try` does the same from a terminal.
- Buttons show their shortcut (`Ctrl+Enter`), and it works wherever the focus is while a card is open.

### Changed
- An agent that watches a site's threads now sees your side when you save, copy or send, not at once.
- The Send dialog counts thread drafts, and threads waiting on the agent, as part of the review: threads can be sent
  without any other item.
- A thread the site refuses is included in Copy and Send as text, with the site's reason.

## [0.7.0] - 2026-12-23

### Added
- **Copy** is a split button: **▴** picks what it copies (Markdown, plain text or JSON; remembered),
  copies only what is new, or downloads `.md`, `.txt` or `.json`. Plain text is new: the Markdown
  export without its marks. The review list has **Copy text** too.
- Send to a messenger: a review longer than the tool takes in one message (`max_prompt_bytes`,
  default 6000) goes as a file. The message names the file the bridge saved, with your instructions
  when they fit, and the agent reads it. A message the tool refuses as too long is sent the same way.
- **A building guide for your own agent** ([docs/building.md](docs/building.md), with a short
  [AGENTS.md](AGENTS.md)): how the parts fit together, what is safe to change, recipes, and why
  Redline became what it is, so that anyone can have it reshaped to their taste.

### Fixed
- A restored review shows its text edits in the page at once, without a click on an item first.
  The same goes for coming back after the site reloaded the page for a thread.
- After a thread write reloads the page, Redline is back as soon as the page is parsed, not when
  it has finished loading. It answers the site's `review-threads:query` meanwhile, so the site's
  own thread UI no longer shows up in between. A new thread opens at once.
- Edit tool: Up and Down move through the lines of your own new text, across line breaks
  (Shift+Enter) and new paragraphs (Enter). Before, those lines could only be reached with Left
  and Right.

## [0.6.1] - 2026-12-18

### Changed
- Thread badges are now numbered comment pills placed in the margin beside the passage, so they
  no longer cover page text and are easier to spot. Filled with an amber dot: waiting on you; grey:
  resolved. They are focusable (Enter opens the thread), and the review list uses the same look.

## [0.6.0] - 2026-12-17

### Added
- **Review threads** ([standard](docs/review-threads.md), `review-threads/1`): on a local dev page that
  names a thread endpoint (`<link rel="review-threads">`, same origin, `127.0.0.1` / `localhost` only),
  Redline highlights each open thread's passage with a **T** badge, shows the thread (reply, resolve,
  reopen), and lists the page's threads in the review list, those waiting on you first. A comment on
  selected text offers **Thread** or **Review note**. When a write makes the site reload the page,
  Redline comes back with the review and the thread open. Copy and Send point the agent at the open
  threads; replies to a read-only site go out with the export for the agent to apply.
- While you have unsent text in a thread or a comment on a page with threads, Redline sets
  `data-review-busy` on `<html>` so the site's live reload can wait for it.
- A site's own thread UI can step aside while Redline shows the threads (`review-threads:host`,
  `review-threads:query`, `review-threads:release` events).
- `npm run serve:fixtures` serves a stand-in threads site at `/threads.html`.

### Changed
- Elements marked `data-review-ui` (a site's own review badges) are no longer part of the text Redline
  quotes and anchors to.

## [0.5.1] - 2026-12-17

### Fixed
- Reloading or updating Redline while a page was in review mode left the old copy running there:
  its next action threw "Extension context invalidated", and it could no longer save. It now notices
  within a moment, restores the page, removes its toolbar and listeners, and says to click the icon
  again (which offers to restore the review). If a save fails this way, it stops at once instead of
  letting you keep editing a review that is no longer saved.
- Starting a new review on a site before restoring the previous one no longer loses the previous one:
  it is kept one step back. **⋯ → Restore a previous review** brings it back at any time (the start-up
  offer is a toast that's easy to miss), and swaps again.

## [0.5.0] - 2026-12-17

### Added
- **Send to agent** (`Shift+S`, toolbar **Send**): hand the review to a coding agent on your computer
  through the new optional [Redline bridge](bridge/README.md) (`bridge/redline-bridge.py`, Python, no
  dependencies). Targets: an agent already running in a tmux pane (pasted, then Enter), a session of a messaging tool you configure,
  or a new agent for the site's project (tmux window or headless). Type instructions for each send, or
  send instructions alone; recent ones are offered again. Choose all items or only new / changed ones.
- Help page: **Send to your agent** section to connect the bridge (port, token). Redline asks for the
  optional permission to reach `http://127.0.0.1` only then.

## [0.4.0] - 2026-12-17

### Added
- Edit: select words in your own new text (an insertion or a replacement) to comment on them, from the
  Comment bar or with `Ctrl+Alt+M`. The comment goes onto that edit, and the export says which words it is about.

## [0.3.0] - 2026-12-10

### Added
- **Edit tool** (`W`, the new default): review by editing the page like a document. Type, select, delete,
  paste; every change becomes a tracked review item (insert / delete / replace), recorded by word.
  Undo / redo with `Ctrl+Z` / `Ctrl+Shift+Z`.
- Edit: `Enter` / `Shift+Enter` for a new paragraph / line break; `Backspace` at a paragraph start
  (or `Delete` at its end) asks to join paragraphs.
- Edit: `Ctrl+K` changes, adds or removes a link; links never navigate while reviewing.
- Edit: `Ctrl+B` / `Ctrl+I` / `Ctrl+U` request bold / italic / underline (or removing it), shown in the page.
- **Preview** (`M`): **Markup** shows insertions in place and deletions struck out, and stays on while
  you use any tool; **Clean** shows the page as if the changes were made (read-only). The page is
  restored exactly when you leave.
- Long proposed text collapses to a chip that opens a movable, resizable card linked to its origin (`O`).
- Right-click cancels like `Esc` while something is open or being picked.
- A help page: opens on first install, from **⋯ → Help & guide**, the shortcut sheet and the extension's Options.

### Changed
- The Text tool is now "legacy" and hidden by default (**⋯ → Show the legacy Text tool**).

## 0.2.0 - 2026-12-09 (before the public repository)

### Added
- **Relate** tool: move, swap, match the style of, link, or make consistent two targets.
- Inserting between elements (edge hover), group comments (`Shift+click`), point comments, page notes (`P`).
- Tags (question, must, nice to have), snippets, keyboard shortcuts with a cheat sheet (`?`).
- Viewport presets (`V`) and "copy only new or changed" (`Shift+N`).

## 0.1.0 - 2026-12-09 (before the public repository)

### Added
- Review mode on any page from the toolbar icon or `Alt+Shift+R` (`activeTab`, no host permissions).
- Element tool and Text tool (comment, delete, replace, insert), drawn over the page without changing it.
- Robust anchoring: CSS selector, XPath, text quote with context, nearest heading.
- Review list; export as Markdown or JSON, by copy or download; restore the previous review.

[0.7.0]: https://github.com/yaqihou/redline/releases/tag/v0.7.0
[0.6.1]: https://github.com/yaqihou/redline/releases/tag/v0.6.1
[0.6.0]: https://github.com/yaqihou/redline/releases/tag/v0.6.0
[0.5.1]: https://github.com/yaqihou/redline/releases/tag/v0.5.1
[0.5.0]: https://github.com/yaqihou/redline/releases/tag/v0.5.0
[0.4.0]: https://github.com/yaqihou/redline/releases/tag/v0.4.0
[0.3.0]: https://github.com/yaqihou/redline/releases/tag/v0.3.0
