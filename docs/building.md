# Building your own Redline

This guide is written for your coding agent, and for you if you're curious. Redline was made for one
person's way of reviewing. If yours differs, you don't have to adopt it as it is: have your agent
reshape it. MIT-licensed; keep the [license notice](../LICENSE) in copies of the code.

- [Start here](#start-here)
- [How the parts fit together](#how-the-parts-fit-together)
- [What is safe to change](#what-is-safe-to-change)
- [Recipes](#recipes)
- [Why it became what it is](#why-it-became-what-it-is)
- [Building from the idea alone](#building-from-the-idea-alone)

## Start here

**For the person.** Use Redline on a page you really need to review, for ten minutes. Write down what
annoys you and what you reach for that isn't there. Then clone the repository, open your agent in it,
and paste this with your own list:

```text
This is Redline, a Chrome extension for reviewing web pages. I want my own version of it.
Read AGENTS.md and docs/building.md first.

What annoyed me when I used it:
- ...
What I wished it did:
- ...
What I will never use:
- ...

Before changing code, tell me in plain words what you would change, what gets simpler, and what
might break. Ask me about anything that is a matter of taste. Then build it in small steps, and
stop after each one so I can try it.
```

**For the agent.** Taste is the person's to decide: offer options, don't settle it for them. Prefer
removing what they won't use to adding a setting for it; this copy has one user. Work in steps
they can load and try.

## How the parts fit together

```
click the icon ─▶ background.ts ─ injects ─▶ content/index.ts ─▶ content/controller.ts
                                                                    │
      tools make targets                    one list of Items       │   everything else reads it
  editor.ts   (Edit)      ─┐             ┌──────────────────┐       ├─▶ renderer.ts  highlights, badges
  gaps.ts     (Element)    ├─ anchors.ts ─▶ Session.items[] │ ──────┼─▶ preview.ts   edits shown in the page
  controller  (Relate…)   ─┘             └──────────────────┘       ├─▶ drawer.ts    the review list
                                                                    ├─▶ store.ts     save and restore
                                                                    └─▶ core/export.ts ─▶ Copy, Download, Send
```

The type to know is `Item` in [`src/core/types.ts`](../src/core/types.ts): a **target** (where: an
element, a piece of text, a gap, a group, the page), an **intent** (comment, delete, replace,
insert, relate), and what the reviewer wrote.

| File | What it does |
|---|---|
| `src/background.ts` | Service worker: injects the content script, downloads, viewport windows, talks to the bridge |
| `src/content/controller.ts` | Modes, tools, events, toolbar, shortcuts, items. The largest file: search it by method name |
| `src/content/editor.ts` | The Edit tool: its own caret and selection, typing through a hidden textarea |
| `src/core/editmodel.ts` | Turns "original text, edited text" into insert / delete / replace, word by word |
| `src/content/preview.ts` | Shows edits in the page and takes them out again exactly |
| `src/content/anchors.ts`, `src/core/text-quote.ts`, `text-index.ts`, `selector.ts`, `gap.ts` | Describe a place, and find it again after the page changes |
| `src/content/renderer.ts`, `drawer.ts`, `popover.ts`, `styles.ts` | What the reviewer sees |
| `src/core/export.ts` | The Markdown, plain text and JSON the agent gets |
| `src/content/send.ts`, `src/core/send.ts`, `bridge/` | Send to a local agent (optional) |
| `src/content/suggest.ts`, `src/core/suggest.ts` | Copilot suggestions through the bridge (optional) |
| `src/content/threads.ts`, `src/core/threads.ts` | Review threads on sites that offer them (optional) |

[design.md](design.md) has the detail. It grew with the project, so **later sections win**: §5–§10 are
the first plan, §12–§15 describe what was built. Screenshots, the Area tool, Freeze, the side panel
and an options page for templates are in the plan but were never built.

## What is safe to change

**Freely.** Wording, colours, shortcuts, the default tool, snippets, toolbar buttons, the export's text.

**With the tests at your side.**
- **The shape of `Item`.** Saved reviews and the JSON export use it. Add optional fields rather than
  renaming; if the JSON changes meaning, raise `JSON_EXPORT_VERSION`.
- **Anchoring.** Small changes decide whether a note survives a page reload.
- **The thread format.** It is a [standard](review-threads.md) other sites follow. Changing it
  privately breaks them.

**Only if you understand why it is so.**
- **`preview.ts`** only splits the page's text nodes and adds its own; it never moves or replaces the
  page's nodes. Frameworks hold references to them. Every change needs an exact undo.
- **`editor.ts`** doesn't use `contenteditable`. That would let the browser really edit the page, lose
  the original text, and set off the page's own key handlers.
- **Page changes are handled by a throttle, not a debounce.** A page with a ticking clock never goes
  quiet, so a debounce would wait forever.
- **The bridge** treats the prompt as data, never as a shell command. Only its own config decides what
  runs, and every call but the health check needs the token.

## Recipes

| You want | Where to go |
|---|---|
| **Different words for the agent** | `PREAMBLE` and `itemMarkdown` in `core/export.ts`; then `test/unit/export.test.ts` |
| **Your own one-click phrases** | `SNIPPETS` in `content/popover.ts`; `SEND_SNIPPETS` in `core/send.ts` |
| **Another look** | `UI_CSS` (Redline's UI) and `HIGHLIGHT_CSS` (marks on the page) in `content/styles.ts` |
| **Other shortcuts** | `shortcut()` in `content/controller.ts`, and the shortcut lists the reviewer sees: `toggleCheat()`, `public/help.html`, `README.md` |
| **Fewer buttons** | `buildToolbar()` in `content/controller.ts`. Remove the shortcut too |
| **Another export format** | A function in `core/export.ts` next to `toPlainText`, then `ExportFormat`, `FORMAT_LABEL`, `MIME`, `exportAs()` and `openCopyMenu()` in the controller, and `copyFormat` in `content/store.ts` |
| **Another relation** ("put this behind that") | `Relation` and `RELATION_LABEL` in `core/types.ts`, `REQUEST` in `core/export.ts`, `relationsFor()` in the controller |
| **Another field on a note** ("who should do it") | An optional field on `Item`, an input in `content/popover.ts`, `addItem()` and `editItem()` in the controller, a line in `itemMarkdown` |
| **Send to a tool of your own** | Often no code: add a messenger or launcher to the bridge's config ([bridge/README.md](../bridge/README.md)) |
| **Another model for suggestions** (a local one, say) | `Copilot` in `bridge/redline-bridge.py`: keep the answers of `/copilot` and `/complete`, and the extension needs no change but its wording |
| **No Send, or no threads** | Remove their files, then follow the type checker. Threads also reach into `background.ts` (coming back after a reload) and the export |
| **A site that can ask you questions** | Follow [review-threads.md](review-threads.md) on the site's side; Redline needs no change |

For anything larger, follow one existing feature from start to finish first. An element comment is
the simplest: `pickElement()` → `addItem()` → `renderer.ts` → `drawer.ts` → `itemMarkdown`.

**Check it.** `npm run build`, `npm test`, `npm run e2e`. The e2e tests drive a real Chrome with a real
mouse and keyboard on the pages in `test/fixtures/`. If you removed a feature on purpose, remove its
checks too, and say so.

## Why it became what it is

Each step came from using the version before it. If you're about to undo one, this is what you
would be giving up.

| What happened | What it became |
|---|---|
| Pointing at things meant copying selectors, and prose on a web page had no Track Changes | One tool with both: point at elements, and edit text |
| Existing tools did one or the other ([research.md](research.md)) | Built from scratch, borrowing the best ideas, above all anchoring by quote |
| A highlight that asks for nothing piles up unread | Every item must ask for something. There is no plain highlight |
| An agent reads code, not pixels, so when does a picture help? | Only for how something looks or moves. Screenshots were designed, then left out |
| Exporting could have cleared the list, and looked like a bug | An export never deletes anything; it only marks what was sent |
| "Delete this, and anything like it" | Deletions can carry a note |
| Some requests need two places: move this there | The Relate tool |
| More features made it feel heavy | One quiet style, fewer buttons, plain names. Selectors appear only in the export |
| Long replacements covered the page | They fold into a chip that opens as a movable card |
| It was hard to judge an edit away from its sentence | The preview: changes shown in the page, and a clean view |
| Choosing "delete" or "replace" before every edit was tedious | The Edit tool: type, and Redline works out what changed. The first Text tool is now hidden by default |
| Words just typed couldn't be commented on | Comments inside your own new text |
| Copy and paste was the last manual step | Send, through an optional local bridge, so the extension itself needs no extra permission on install |
| Reloading the extension left an old copy running that couldn't save | It notices, steps aside, and says so. The previous review is kept one step back |
| The agent had questions too, and nowhere to ask them | Review threads, as an open standard rather than a private feature |
| Every thread rewrote the source and reloaded the page mid-review | Thread actions are drafts; Save, Copy or Send writes them together |
| An editor with Copilot had spoiled us for plain text boxes | Suggestions while typing, off by default because they send text to GitHub |
| The shortcuts existed, but only in tooltips | Main buttons show their key |

Two habits did most of the work. **Look first, then build:** existing tools were studied to learn from.
**Use it at once:** the best requests came from the first minutes with each version. The tests
passed on versions that were heavy or tedious to use. Only a person could say so.

## Building from the idea alone

You may prefer to share no code at all: another browser, another language, or simply a fresh start.
Give your agent the list below, [research.md](research.md) for what else exists, and
[review-threads.md](review-threads.md) if you want threads. For a separate implementation, keep it
out of `src/`. (Whether that settles a licensing question is one for a lawyer, not for this guide.
Redline's own license already lets you change and reuse the code.)

1. One click puts any page into review mode; leaving it puts the page back exactly as it was.
2. The reviewer types into the page as in a document. Each change is recorded as an insertion,
   deletion or replacement of whole words, never as keystrokes.
3. The reviewer can comment on a passage, on an element, and on the page as a whole.
4. Every note asks for something: a change, a fix or an answer.
5. Each note names its place by the exact words, some words before and after, the element, and the
   nearest heading, in that order of trust.
6. Notes find their place again after the page re-renders. One that can't is listed as "not found",
   never dropped.
7. The changes can be seen in place, both marked and as if accepted.
8. The export is one document that a person can skim and an agent can act on without asking which
   sentence was meant. It asks the agent to apply text edits verbatim, treat comments as requests,
   and answer questions instead of changing code.
9. Exporting never deletes anything. "Only what is new" makes a second round cheap.
10. Nothing leaves the reviewer's computer unless they send it.

Then use your version on something real the same day, and let what annoys you decide what comes next.
