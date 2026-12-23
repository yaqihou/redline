# Design — Redline

_Status: v0.3 · 2026-12-09 (§14 send to agent, §15 review threads: 2026-12-17). Decisions and open questions are in §11. v0.1 and v0.2a are implemented; implementation notes are in §12 and §13._

> **Principle:** Redline is a **review** tool, not an annotation tool. Every item must ask for something: a change, a fix or an answer. Marking text up without asking for anything is out of scope.
_Prior art: `docs/research.md`._

## 1. Problem

When I'm iterating on a site with a coding agent (Claude Code etc.), giving feedback on the **rendered page** is slow:

- **Pointing at things** means copying CSS selectors or XPaths from DevTools, or describing them in words ("the second card's subtitle").
- **Editing prose** (blog posts) has no review mode. In Word I'd use Track Changes; in Markdown I'd add inline comments. On a rendered page I have to retype snippets into the prompt.

## 2. Goal

A Chrome extension that puts any page into a **Review Mode** similar to Word's. You annotate elements and suggest text changes directly on the page. The extension keeps a structured review log and exports it, by clipboard or file, as a prompt an agent can act on without ambiguity.

### Non-goals (v1)

- Editing the source files ourselves. The agent does that.
- Real-time collaboration, accounts, or a cloud backend.
- A visual CSS editor (drag to resize, colour pickers).
- Mapping DOM elements to source files. Best-effort hints may come later (§10).

## 3. Users & usage

| Who | How they use it |
|---|---|
| **Human (primary)** | Clicks the extension icon, annotates, clicks **Copy**, pastes into the agent prompt. |
| **AI agent (secondary)** | Receives the structured export. Locates targets by **quoted text** (grep the source) and selectors (via Chrome tools). Later it may pull pending items itself (§10, bridge). |

Typical targets are `localhost`, `*.local` and `file://`, but any http(s) page works.

## 4. Core concepts

- **Session**: one review pass. It can span several pages (URLs) on one origin, e.g. reviewing five blog posts and exporting once.
- **Item**: one numbered review entry. Every item has a **target** (what) and an **intent** (what to do).
- **Target kinds**
  - `element`: a DOM element picked with the mouse.
  - `text`: a text range selected inside the page, which may cross element boundaries.
  - `area`: a dragged rectangle (v1.1).
  - `page`: a general remark with no specific target.
- **Intent kinds**
  - `comment`: note or question (any target)
  - `delete`: remove the selected text (text)
  - `replace`: replace the selected text with new text (text)
  - `insert`: insert new text at a caret position (text, collapsed range)
  - _(No `highlight` intent: it reviews nothing. A text item with a question is a `comment`.)_

Element-level structural requests ("remove this card", "move this above X") are written as an `element` + `comment`. We don't model them as operations.

## 5. UX

### 5.1 Entering / leaving review mode
- Click the toolbar icon or press `Alt+Shift+R` to toggle review mode on the current tab.
- When on, a small **floating toolbar** appears (draggable, bottom-right by default), and the page gets a subtle frame tint so the mode is obvious.
- `Esc` cancels the current tool. A second `Esc`, or the toolbar's ✕, exits review mode. Items are kept.

### 5.2 Toolbar
`[⬚ Element] [𝐓 Text] [💬 Page note] [⬚ Area] | [⏸ Freeze] | [☰ List (n)] [⧉ Copy ▾] [⬇ Download ▾] | [✕]`

### 5.3 Element tool
- Hovering outlines the element under the cursor and shows a label (`tag#id.class · 320×48`).
- `Alt+↑` / `Alt+↓` (or the scroll wheel with Alt held) walks to the parent / first child, because the element you need is often a wrapper.
- Click to pin it. A **popover** opens next to it with a textarea for the comment (`Ctrl+Enter` saves, `Esc` cancels).
- Saved items show a **numbered pin badge** at the element's top-left corner.

### 5.4 Text tool
- Select text normally. A mini action bar appears above the selection:
  `[💬 Comment] [⌫ Delete] [✎ Replace]`
- **Insert**: click once (no selection) while the Text tool is active to place a caret marker, then type the text to insert.
- Each item is rendered **in place, without changing the page DOM**:
  - delete → red strike-through
  - replace → strike-through plus a green "→ new text" bubble
  - insert → green caret mark plus a bubble
  - comment → yellow underline/tint plus a numbered badge
  - Rendering uses the **CSS Custom Highlight API** (`CSS.highlights`) for ranges, and our own Shadow-DOM overlay for badges and bubbles. The page's DOM tree is never edited, so React/Vue/HMR don't fight us.

### 5.5 Freeze
Pauses CSS animations and transitions, `document.getAnimations()` and `<video>`, so you can annotate a frame mid-animation. The animation's progress at that moment is recorded in the item. Pressing it again resumes playback.

### 5.6 Item list (drawer / panel)
- **Default: an in-page drawer** (Shadow DOM) that slides in from the right edge and can be collapsed to a thin tab.
- **Option: Chrome side panel** (`sidePanel` API), chosen in Options → "Item list location". Both views render the same list component. The side panel talks to the content script by message passing.
- The list shows every item, grouped by page.
- Each row can be edited, deleted, reordered or jumped to (scroll + flash).
- A session-level "general remarks" field sits at the top.

### 5.7 Export
Export has two **destinations** and two **formats**, chosen independently:

| | Markdown | JSON |
|---|---|---|
| **Clipboard** (primary, `⧉ Copy`) | ✅ default | ✅ |
| **Download** (`⬇`) | `redline-<host>-<ts>.md` | `redline-<host>-<ts>.json` |

- The default format is set in Options. The toolbar button copies in that format, and a small ▾ menu offers the other format just this once.
- **Export never clears the session.** It only sets `exportedAt` and shows a ✓ "Exported" badge in the list, so the user never sees items vanish and suspects a bug.

### 5.8 Screenshots: evidence attached to an item, not a tool of their own
A screenshot never stands alone. It is an **attachment on an item** (📷 toggle in the popover) and must always come with a target and a request. A page note with a screenshot covers "look at this whole screen".

**When does a screenshot add something that a selector + comment can't?** The agent reads *code*, not pixels. It knows **where** the item is from the selector, but not **what you saw**. Screenshots are worth it when the agent can't reproduce what you saw:

| Case | Why a selector isn't enough |
|---|---|
| **Transient states**: an animation mid-frame, hover/focus, open dropdown, loading flash, layout shift | The DOM at rest doesn't show it, and the agent can't time a capture. (Our Freeze + screenshot is ideal for your animation polishing.) |
| **Purely visual defects**: overlap, clipping, z-index, misalignment, uneven spacing, odd font rendering, contrast | The DOM looks "correct"; the bug exists only in the rendering. Empty space between elements isn't selectable at all, so the **Area** tool + screenshot is the only way to point at it. |
| **Non-DOM content**: `<canvas>`, WebGL, SVG art, video, images | The selector names a box, not what's inside it. |
| **Unreproducible environment**: your viewport/DPR, dark mode, installed fonts, logged-in state, real data | The agent's own browser (if it has one) may render something else. |
| **Before/after evidence** | The agent can compare it with its own screenshot after the fix. |

Rule of thumb, shown as a hint in the UI: *attach a screenshot when the problem is how it **looks** or **moves**, not what it **says** or **is**.* Text edits never need one.

- Capture uses `chrome.tabs.captureVisibleTab`, cropped to the target bbox plus padding. The **item's number badge and outline are burned into the image**, so the picture itself says "#3".
- **Smart default:** the 📷 toggle is pre-checked when the item is created while frozen, or with the Area tool.

## 6. Data model

```ts
interface Session {
  id: string;
  origin: string;                 // http://localhost:4321
  createdAt: string; updatedAt: string;
  generalNote?: string;
  items: Item[];
}

interface Item {
  id: string;                     // stable, short (e.g. "r7")
  n: number;                      // display number
  page: { url: string; title: string };
  target: ElementTarget | TextTarget | AreaTarget | PageTarget;
  intent: 'comment' | 'delete' | 'replace' | 'insert';
  newText?: string;               // replace / insert
  comment?: string;
  screenshot?: { file: string;    // "03.png" — named after the item number
                 path?: string;   // absolute path once saved via chrome.downloads
                 blobKey: string; // IndexedDB key while in the extension
                 cropped: boolean };
  env: { viewport: [number, number]; dpr: number; scrollY: number;
         frozen?: boolean; colorScheme: 'light' | 'dark' };
  createdAt: string;
  status: 'open' | 'resolved';    // for the future agent bridge
}

interface ElementTarget {
  kind: 'element';
  selector: string;               // unique CSS selector, stable attributes preferred
  xpath: string;                  // fallback
  tag: string;
  textSnippet: string;            // trimmed innerText, ≤ 160 chars
  attrs: Record<string, string>;  // id, data-*, aria-label, role, href, src, alt
  bbox: { x: number; y: number; w: number; h: number };  // document coordinates
  nearestHeading?: string;        // "## Why I moved to Astro"
  componentHint?: string;         // React/Vue dev name, best-effort (later)
}

interface TextTarget {
  kind: 'text';
  quote: { exact: string; prefix: string; suffix: string }; // W3C TextQuoteSelector, ~32-char context
  position?: { start: number; end: number };               // offsets in the whitespace-normalised text of <body> (§12)
  containerSelector: string;      // closest block element (p, li, h*, blockquote)
  nearestHeading?: string;
}
```

**Why quotes come first:** for prose, `exact + prefix + suffix` lets the agent find the passage with a plain text search over `.md`, `.mdx` or `.astro` sources. Selectors are for the browser side (re-anchoring and Chrome tools).

## 7. Export format

Use **Markdown with a fixed structure**, plus an optional fenced JSON block (or a separate `.json` download) for exact machine parsing. Humans can read it, and LLMs follow it reliably.

````markdown
# Redline review — localhost:4321 (3 pages, 6 items)

> Review notes captured with Redline on 2026-12-09.
> Text items quote the rendered text exactly; search the sources for the quote
> (markup may differ). Element items give a CSS selector on the live page.
> Apply text edits verbatim; treat comments as requests/questions.

**General remarks:** Tone is too formal across all posts; loosen it up.

## Page: /blog/astro-migration — "Why I moved to Astro"

### 1. ✎ Replace text
- **Old:** "which was absolutely a game changer"
- **New:** "which helped a lot"
- **Context:** …build times dropped to 4s, ⟦which was absolutely a game changer⟧ for my workflow…
- **Under heading:** ## Build speed

### 2. ⌫ Delete text
- **Text:** "As everyone knows, "
- **Context:** …in 2024. ⟦As everyone knows, ⟧static sites are…

### 3. 💬 Element comment
- **Target:** `article > header .hero-title` (h1, "Why I moved to Astro")
- **Comment:** Fade-in is too slow; make it ~300ms and drop the bounce.
- **Env:** 1440×900 @2x, animations frozen

## Page: /blog/second-post — "…"
…

<details><summary>Machine-readable</summary>

```json
{ "version": 1, "items": [ … ] }
```
</details>
````

### 7.1 Screenshots in the export

**Why not base64 inline?** One cropped PNG is ~100–300 KB, which is ~130–400 KB of base64 text, which is tens of thousands of tokens of noise per image. Coding agents also don't decode base64 in a text prompt as an image. Pasting base64 is therefore a bad default.

**Proposal: images live as files; the text refers to them by item number and path.**

1. When an export has screenshots, Redline saves each one with `chrome.downloads` to `~/Downloads/redline/<session-ts>/NN.png` (NN = item number). `chrome.downloads.search` returns the **absolute path** of each file.
2. Markdown and JSON reference that path inside the item:
   ```markdown
   ### 3. 💬 Element comment
   - **Target:** `article > header .hero-title`
   - **Comment:** Fade-in is too slow…
   - **Screenshot:** `/home/me/Downloads/redline/2026-12-09-101500/03.png` (badge #3 marks the target)
   ```
   Claude Code and similar agents open local image paths with their file-read tool and actually *see* the image.
3. **Download as a bundle** (`.zip`: `review.md` + `review.json` + `shots/NN.png`, with relative paths) is for handing a review to an agent on another machine.
4. **Optional, off by default:** `Embed screenshots as base64` in the JSON export, for pipelines that want a single self-contained file.

How the image is tied to its item: the filename number, the path inside the item, **and** the badge burned into the image. All three say "#3", so neither a human nor an agent can mix shots up.

Notes:
- `⟦ ⟧` marks the target inside its context. Those brackets are unlikely to collide with page text.
- Items are grouped by page and listed in document order within each page, which beats creation order.
- The preamble tells the agent how to use the anchors. Users can edit this template in Options.

## 8. Architecture (Manifest V3)

```
┌──────────────── extension ────────────────┐
│ service worker (background.ts)            │  icon click / shortcut → inject; storage; downloads
│   ├─ chrome.scripting.executeScript       │
│   └─ chrome.storage.local  (sessions)     │
│ side panel (panel.html) — item list       │
│ options page — export template, settings  │
└──────────────┬────────────────────────────┘
               │ inject on demand (activeTab)
┌──────────────▼──── content script ─────────┐
│ ReviewController (mode state machine)       │
│  ├─ ElementPicker   (hover/outline/pick)    │
│  ├─ TextTool        (Selection → Range)     │
│  ├─ Anchoring       (build + re-anchor)     │
│  ├─ Renderer        (CSS.highlights +       │
│  │                    Shadow DOM overlay)   │
│  ├─ Freezer         (animations)            │
│  └─ Exporter        (MD / JSON)             │
└─────────────────────────────────────────────┘
```

- **Permissions:** `activeTab`, `scripting`, `storage`, `sidePanel`, `downloads`, `clipboardWrite`. **No broad host permissions** by default.
- **Auto-activate on dev hosts** (advanced setting, **off by default**, tucked under Options → Advanced): asks for the optional host permission (`http://localhost/*`, `http://127.0.0.1/*`, `*.local`, `*.test`) and turns review mode back on after a reload or HMR without another click.
- **UI isolation:** every UI element lives in one closed Shadow-DOM host attached to `document.documentElement`, with the top `z-index`. Page CSS can't leak in, and our CSS can't leak out.
- **Persistence** (Options → "Keep review across reloads"):
  - **Off (default):** each activation starts a fresh session, **but nothing is deleted**. The previous session stays in a one-slot buffer (`chrome.storage.local`, per origin). When it has items, a non-blocking toast offers **"Restore previous review (6 items · exported ✓ / not exported)"**. The buffer is replaced only once the new session gets its first item, or when the user clicks Clear. This is purely a front-end choice: the data is always kept, and "fresh" just means we don't load it unasked.
  - **On:** the session continues across reloads and activations until the user clears it **manually** (the `Clear` button in the list).
  - **Export never clears.** It sets `exportedAt`. The next activation starts fresh (off mode), and the toast mentions the export status.
  - Either way, reloading re-anchors items: try `selector`, then XPath, then a fuzzy text-quote search. Anything that can't be re-anchored is flagged as **orphaned** in the list and still exported.
  - Screenshot blobs live in IndexedDB, not `chrome.storage`, because of size limits.
  - **File cleanup:** files Redline writes to `~/Downloads/redline/<session>/` are tracked by download id. When a session is discarded (cleared, or replaced in the buffer), Redline deletes its files with `chrome.downloads.removeFile` and the empty folder disappears from view. Options → "Delete screenshot files when a session is discarded" is **on** by default. Redline only ever deletes files it created.
- **SPA navigation:** watch `popstate` / `pushState` and a `MutationObserver` (debounced) to re-anchor and re-render.

### Tech stack (proposal)
- **Decided:** TypeScript, bundled with **Vite**. No UI framework: the UI is small, and vanilla TS plus Shadow DOM keeps the bundle tiny.
- Selector generation: a small in-house function (~100 lines) that prefers `id`, `data-testid`, `data-*`, `aria-*` and `nth-of-type`, and avoids hashed classes. (Alternative: vendor the `@medv/finder` library, about 3 KB, MIT.)
- Text-quote anchoring: in-house, following the W3C model. Exact match first, then a prefix/suffix-scored fuzzy fallback.

## 9. Edge cases & feasibility

| Case | Handling |
|---|---|
| `chrome://`, Chrome Web Store, PDF viewer | Extensions cannot inject here. Show "not available on this page". |
| Cross-origin iframes | v1: pick the `<iframe>` itself only. Later: `allFrames` injection plus a frame path. |
| Shadow DOM (open) | Pick through `composedPath()`. Selectors get a `>>>`-style shadow path. Closed roots stay opaque. |
| `<canvas>`, WebGL, video frames | Element/area comment only (+ screenshot later). |
| Text selection across inline elements | Native `Range` handles it. The quote is `range.toString()`, normalized for whitespace. |
| Rendered text ≠ source text (Markdown `**bold**`, smart quotes, CSS `text-transform`) | Export notes "rendered text". Quotes are whitespace-normalized; smart quotes are also given in ASCII form when they differ. The agent does the final match. |
| Duplicate text on page | Prefix/suffix plus position decide which one. Context in the export disambiguates. |
| Overlapping text items | Allowed. Rendered stacked; the list shows both. |
| Page re-renders / HMR | Re-anchor on mutation (debounced). Items never get lost; at worst they become orphaned. |
| Very long pages | Highlights are ranges, not DOM nodes, so they stay cheap. |

Nothing in scope looks infeasible. The hardest parts are **robust re-anchoring after HMR** and **making the text-insert UX feel natural**. Both are prototype-first risks.

## 10. Roadmap

**v0.1 — MVP (prove the loop)**
Element tool + comment, text tool (comment / delete / replace / insert), in-place rendering, in-page drawer list, copy + download in Markdown and JSON, fresh-session default.

**v0.2a — done (§13)**
Delete with notes, point comments, element gap insert, group comments, Relate tool, page notes, tags, snippets, keyboard shortcuts, viewport presets, copy-new-only, captured styles, container element on text items.

**v0.2 — polish (remaining)**
Screenshots as item attachments (saved files + path references + cleanup, §5.8 / §7.1). Area (rectangle) tool. Freeze animations. Side-panel option. Opt-in persistence. Opt-in auto-activate on dev hosts. Keyboard parent/child walking. Export template and snippets in Options.

**v0.3 — richer context**
Zip bundle export. Base64-embed option. Framework hints (React fiber `_debugSource` / component name, Vue `__vueParentComponent`, Svelte `__svelte_meta`).

**v1.x — AI-native bridge** _(the dual-intent half)_
A tiny local bridge so the agent can **pull** items and **mark them resolved**, which then shows ✓ on the page:
- Option A: an MCP server on `127.0.0.1` that the extension talks to over HTTP.
- Option B: a native-messaging host plus a CLI (`rib list`, `rib resolve r7`).
- Plus an agent skill or slash command: "/review-pull: fetch and apply open browser review items".

## 11. Decisions & open questions

### Decided (2026-12-09)
| # | Topic | Decision |
|---|---|---|
| 1 | Name | **Redline** (working; alternatives below) |
| 2 | Highlight | **Dropped.** It's a review tool, so every item asks for something. |
| 3 | Item list | **In-page drawer by default**, side panel as an option |
| 4 | Export | Clipboard **and** download, each in **Markdown or JSON**, user's choice; default format in Options |
| 5 | Persistence | **Fresh session by default.** Opt-in "keep until manually cleared". |
| 6 | Auto-activate on dev hosts | Opt-in, **hidden under Advanced**, off by default |
| 7 | Tooling | **Vite + TypeScript** |
| 8 | Screenshots | v0.2. Saved as files, referenced by item number + absolute path, badge burned in. Base64 only as an opt-in JSON embed (§7.1). |

Round 2 (2026-12-09):
| # | Topic | Decision |
|---|---|---|
| 9 | Name check | **Redline** is final. Still check the Chrome Web Store for clashes before publishing. |
| 10 | Refresh safety | One-slot buffer + "Restore previous review" toast; export only marks `exportedAt` and never clears |
| 11 | Copy + screenshots | Copy saves the screenshot files as a side effect so the paths are real; Redline deletes them when the session is discarded |
| 12 | Screenshots | An **attachment on an item**, not a standalone tool. The standalone `📷 Shot` button is dropped; the **Area** tool moves up to v0.2 because "the empty space between things" needs it. |

Round 3 (2026-12-09, v0.2a sprint):
| # | Topic | Decision |
|---|---|---|
| 15 | Two-anchor relations | **First-class** (`intent: 'relate'` + `relation` + `ref`): move, swap, match style, link, make consistent. This revises §4 ("structural requests are comments") for requests that need a second location; everything else stays a comment. |
| 16 | Replace-everywhere / format changes | **No new tools.** Write them as comments. |
| 17 | New paragraph / split / join | **Point comments** (a comment on a collapsed text target), not a special operation. |
| 18 | Element gaps | Anchored by **parent + previous + next sibling** (like a quote's prefix/suffix), never by index. |
| 19 | Page notes | A dedicated `page` target, separate from element comments and from the session-wide General remarks. |
| 20 | Preview of applied edits | **Postponed.** The agent's real result is what matters. |
| 21 | Technical identifiers in the UI | **Export only.** People see plain names (button “Subscribe”, heading “Build speed”); selectors and XPaths go to the agent. |
| 22 | Text-tool clicks | **Only on text.** Empty space and images do nothing (revises #17's "no dead clicks" add-on). |

### Still open
_(none right now)_

## 12. Implementation notes (v0.1, 2026-12-09)

Decisions made while building v0.1. None reopens §11; they fill gaps the design left open.

| # | Topic | What v0.1 does | Why |
|---|---|---|---|
| 1 | Default tool | Activation turns the **Text** tool on. | Prose review is the main use; Element is one click away. |
| 2 | Re-activation in the same tab | Starts a **fresh** session too; the previous one is offered by the Restore toast (it is in the slot). | Follows §8 literally; §5.1's "items are kept" holds because nothing is deleted. |
| 3 | Text coordinates | Quotes and `position` are measured on the **whitespace-normalised text of `<body>`** (runs collapsed to one space, a virtual space between block elements, `script`/`style`/etc. skipped), not on a container's text. | One coordinate space for re-anchoring and for document order across items. `containerSelector` still names the block. |
| 4 | Quote trimming | Comment and replace trim surrounding spaces; **delete keeps them** ("As everyone knows, "). | Deleting the space matters for the result; replacing usually doesn't. |
| 5 | Re-anchoring | Exact match scored by prefix/suffix + position hint → same on case/typography-folded text → prefix…suffix search when the quote itself was edited. Runs on DOM mutation, **throttled to 250 ms** (not debounced, so a ticking clock can't starve it). | §8 order (selector → XPath → quote) for elements; quotes for text. |
| 6 | Page styles | `::highlight()` rules and the Element tool's crosshair cursor go in **`document.adoptedStyleSheets`**; the shadow UI uses a constructed stylesheet too. | No `<style>` element in the page DOM, and both work under a strict CSP `style-src`. |
| 7 | Text tool vs. links | Clicks don't follow links or submit forms while the Text tool is on. A drag that **starts on a link** (or other draggable) is driven by Redline via `caretPositionFromPoint` + `setBaseAndExtent`. | Chrome turns such a drag into a link drag, so link text couldn't be selected; `-webkit-user-drag: none` did not help. |
| 8 | Markdown export | Element items also list **XPath** and **Env** (viewport, DPR, colour scheme). Insert items use `**At:** …prefix⟦‸⟧suffix…`. A `**Note:**` line marks items that couldn't be re-located. The optional `<details>` JSON block is **not** embedded; JSON is its own export. | Keeps the Markdown short; nothing is lost because JSON export exists. |
| 9 | Downloads | The service worker calls `chrome.downloads.download` with a base64 `data:` URL (UTF-8 safe), `conflictAction: uniquify`. | Service workers have no `URL.createObjectURL`. |
| 10 | Clipboard | `navigator.clipboard.writeText`, falling back to `execCommand('copy')` from a textarea in the shadow root. | Works on insecure origins (LAN IPs) too. |
| 11 | Permissions (v0.1) | `activeTab`, `scripting`, `storage`, `downloads`, `clipboardWrite`. `sidePanel` waits for v0.2. | Least privilege for what ships. |
| 12 | Clear | Two-click confirm in the drawer ("Click again to clear"); delete has an Undo toast. | No blocking browser dialogs. |
| 13 | Toolbar badge | The action icon shows the item count while review mode is on. | Cheap feedback that the mode is on in this tab. |
| 14 | Build guard | `scripts/check-dist.mjs` fails the build if a Unicode noncharacter (e.g. U+FFFF) is in `dist/*.js`. | Bundlers emit a `\uFFFF` regex escape literally, and Chrome then refuses to inject the file ("isn't UTF-8 encoded"). |

Known limits in v0.1: no cross-frame picking (iframes are opaque), open shadow roots aren't pierced
for selectors, items inside nested scroll containers reposition on scroll but aren't scrolled into
view by "jump" beyond `scrollIntoView`, and `Alt+↑/↓` parent/child walking is v0.2.

## 13. v0.2a additions (2026-12-09)

Everything below is implemented and covered by unit and e2e tests.

### Tools and interactions
| Feature | How it works |
|---|---|
| **Delete with a note** | Delete opens a one-line popover; Enter confirms (empty note is fine). Snippets include "Delete similar ones too". |
| **Point comment** | Clicking between words opens a popover with **💬 Comment here** and **⁺ Insert text**. It opens in the mode you used last (Comment first). The action bar also has **⁺ Insert** (after the selection). |
| **Clicks only on text** | In the Text tool, a click opens the point popover only when it lands on a line of text (where the cursor is an I-beam). Margins, gaps between paragraphs and images do nothing; a one-time hint points to the Element tool. (Revised in §13.1; the first v0.2a build commented on whatever element was clicked.) |
| **Element gap insert** | In the Element tool, hovering within ~10 px of a block's leading or trailing edge shows an insertion line. The edge follows the sibling flow: horizontal for grid/flex rows, vertical otherwise. Clicking it asks "What should be inserted here?". |
| **Group comment** | Shift+click elements to collect them (blue outlines + group bar). Enter or a plain click comments on all of them. |
| **Relate tool** (`A`) | Pick the source by clicking an element or selecting text, then click the destination: an element, an edge gap, or a point in the text. A dashed arrow follows the pointer. Then pick a verb. Verbs on offer depend on the destination: **gap** → Move; **point** → Move, Link; **element** → Swap (if the source is an element), Match style, Make consistent, Link, Move. Saved relations draw a curved purple arrow. Starting from a selection (`A`) or a hovered element returns you to that tool afterwards. |
| **Page note** (`P`) | A comment about the page as a whole. Listed first in its page's group and in the export. |
| **Tags** | ❓ Question, and ‼ Must or Nice to have, on every popover. The export summarises "Questions for you" and "Must fix". |
| **Snippets** | One-click comment phrases (general, delete and point sets). Hard-coded for now; editable in Options later. |
| **Keyboard** | With a selection: `C` comment · `D` delete · `R` replace · `I` insert after · `A` relate. Anywhere: `T` / `E` / `A` tools · `P` page note · `L` list · `Shift+C` copy · `Shift+N` copy new · `V` viewports · `?` cheat sheet. Shortcuts are off while typing; Redline asks its closed shadow root for focus, because `composedPath()` stops at the host. |
| **Viewport presets** (⋯ menu, `V`) | Mobile 375, Tablet 768, Desktop 1280. The tab moves into a **popup window** of that inner size (popups can be narrower than normal windows), with one correction pass for the frame size. "Back to the normal window" returns it to its original window and index. The document is never reloaded, so the review survives. The toolbar goes icon-only below 860 px. |

### Data and export
- New target kinds: `gap { parent, prev?, next?, axis }`, `group { elements[] }`, `page {}`. Items gain `relation`, `ref`, `tags`, `updatedAt` and `exportedAt`.
- Element targets carry **captured styles**: a compact computed-style summary (display, font, colour, background, padding, margin, border, radius, shadow, gap, size). "Make it bigger" then comes with the current value, and Match style lists both sides.
- Text targets add **`containerTag` / `containerXpath`**. The Markdown shows **In element:** `selector` (tag) on every text item, so an agent can narrow its search when rendered text differs from the source or the quote is duplicated.
- **Copy new / changed only** (`Shift+N`, menu, drawer): exports items without `exportedAt`, or edited after it. Full copy is unchanged, for anyone keeping a full history. Each export stamps `exportedAt` on the items it included.
- JSON export `version: 2`, with `subset: "new-or-changed"` and `session.itemCount` for partial exports.

### 13.1 Polish after first use (2026-12-09)

Feedback from the first hands-on session with v0.2a, and what changed:

| Problem | Change |
|---|---|
| The relate source outline stayed put while scrolling; the destination had no outline; the popover showed selectors. | A renderer-owned **draft** (`Renderer.setDraft`: source, destination, pointer) is re-measured every frame from live anchors, like saved items. The source and destination are both outlined; a text source previews the exact drop caret while hovering; the relate popover keeps clear of the source (`PopoverSpec.avoid`). The element-comment, gap and point popovers use the same draft, so their outlines follow scrolling too. |
| Developer details (selectors, `div.card` labels, sizes) in hints and popovers. | `core/describe.ts`: `humanElement` / `humanTarget` give plain names from role, aria-label, alt and text. Used by the hover label, gap label, popovers, relate hint and drawer. The export is unchanged. |
| The UI felt heavy compared with v0.1. | One surface style (white, hairline ring, soft shadow) and neutral ink; colour is kept for meaning (amber comment, red edit, green insert, violet relate, blue pointing). Emoji replaced by monochrome line icons (`content/icons.ts`, built with `createElementNS`). Toolbar: red dot, a segmented Text / Element / Relate group, page note, list with count, Copy, **⋯** (export variants, viewport, shortcuts), close; ▾ / ▭ / ? buttons folded into ⋯. Popover: no emoji titles, a single field needs no label, snippets show only while the comment is empty (4 at most), tags are small toggles in the footer, the keyboard hint is the Save tooltip. Action bar is light. Drawer: plain descriptions, muted kind line, row actions on hover, secondary exports as text links. Thinner frame, outlines and badges. |
| Clicking empty space opened a point popover that seemed to swallow typing. | `textAt(x, y)`: the caret from `caretPositionFromPoint` counts only if the point is inside one of that text node's line boxes (±2 px). |
| Reaching for Esc while the hand is on the mouse. | **Right-click cancels, like Esc**, but only while something is in progress: a menu, popover, selection bar, relate pick, group, or the Element / Relate tool. One step per right-click, and the page's context menu is suppressed only then. With nothing open (or just the Text tool idle) the page keeps its normal context menu. A popover with typed text pulses instead of discarding it, so a stray right-click loses nothing; Esc still discards. Right-clicks inside Redline's own UI are left alone (paste etc. in the textarea). |
| A long replacement or insertion was drawn in full next to its origin and covered the page. | Proposed text up to 48 characters on one line is still shown in full. Longer text becomes a **chip** (`→ first words… ⤢`, full text in its tooltip). Clicking the chip opens a **note card**. The card scrolls inside and is 300×220 by default, and it can be resized from its corner. The header (`#n Replace with`, go-to-origin, edit, collapse) drags it. The card keeps its offset from the origin, so it still scrolls with it, and it is clamped to the viewport sideways. Once moved, a dashed leader line links it to its origin; a double-click on the header snaps it back. `O` opens or collapses all of them. Open state, offset and size are kept per item for the session only. They are not saved and not exported. |

### 13.2 Preview: edits in the page (2026-12-10)

The next request was a view closer to a word processor, where an insertion squeezes in and pushes the rest along and a replacement strikes out the old text next to the new. **Preview** (toolbar eye button, `M`) cycles through three states: **Markup → Clean → off**.

| | Markup | Clean |
|---|---|---|
| Inserted / replacement text | In the page, green and underlined; it reflows like real text | In the page, plain, inheriting the page's font |
| Deleted / replaced text | Struck out (the existing highlight) | Hidden |
| Gap inserts ("a 4th card here") | Dashed green placeholder block with the description, in the flow | Dashed grey placeholder |
| Notes / chips for proposed text | Hidden (the text is in the page) | Hidden |

**This is the one place Redline writes to the page DOM** (§5.4 otherwise holds). `content/preview.ts` makes it undoable exactly:

- **Splitting:** text nodes are only split with `splitText`. The page's own node keeps the left part, so framework references stay valid. Undo appends the right part back and removes the split-off node.
- **Inserting:** proposed text lives in `<redline-ins>` elements whose text sits in a closed shadow root. It takes part in layout but is not in the page's light-DOM text, so anchoring, `textContent` and the page's own scripts don't see it.
- **Clean view:** deleted text is isolated into its own text node and emptied; undo puts the data back.
- **Undo order:** every change pushes an undo, and `remove()` runs them in reverse. The e2e test checks that `body.innerHTML` is byte-identical after markup → clean → off.
- **Re-anchoring:** it always happens against the real page. `Controller.rebuild()` takes the preview out, re-anchors, and puts it back. That runs on page mutations (throttled, so a ticking clock doesn't break the preview) and on every item change. Mutation records caused by the preview itself are discarded with `takeRecords()`.

**Markup stays on while reviewing** (revised the same day). Markup changes neither the page's light-DOM text (split nodes concatenate to the same text, and inserted text is in shadow DOM) nor its element selectors. Selectors and XPaths count same-tag siblings only (`:nth-of-type`, `tag[n]`), and gaps skip `redline-ins`. So every tool keeps working on it, and new edits show up in the page as soon as they are saved.
- On page mutations, markup is left in place unless the page touched what it changed (`Preview.disturbedBy`: a split text node changed, or an inserted node removed). Rebuilding on every tick would break a text selection being made.
- **Clean is read-only:** it hides page text, so it turns the tool off. Picking a tool returns to markup, and leaving clean restores the tool.
- Esc turns the tool off first, then the preview. Clicking inserted text opens its item in any tool; it is never picked as an element or used as a relate destination.

**Not covered:**
- Relations ("move" / "swap").
- Element-level changes.
- Resolved items.

### 13.3 Edit tool: review by editing (2026-12-10)

The next step was a mode that feels like a word processor: select, delete and type directly in the page, with every change tracked automatically. That removes the Text tool's "pick comment / delete / replace / insert first" step. Decisions:

| Decision | Detail |
|---|---|
| **Edit (`W`) is the default tool** | It forces the Markup preview on. Element and Relate keep working beside it, and Markup stays on when you switch to them. |
| **The Text tool becomes legacy** | It is hidden by default. **⋯ → Show the legacy Text tool** stores `{ legacyText: true }` in `chrome.storage.local` (`redline:prefs`) and shows it next to Edit. |
| **A virtual editor, not `contenteditable`** | The page is never edited, so frameworks don't fight it, the original text stays for anchoring and exact restore, and page key handlers don't fire. Instead, `content/editor.ts`: draws its own caret and selection; takes keystrokes in a hidden textarea in our shadow root (IME, paste and dead keys work; the host already stops key events from reaching the page); and maps clicks with `caretPositionFromPoint(x, y, { shadowRoots })`, so clicks inside our inserted text land in it. |
| **Model: segments and ops** (`core/editmodel.ts`, pure, unit-tested) | A *segment* is a run of page text in one block element, as offsets in the normalised text index. Its original text O never changes. The edits are ops `{s, e, t}` on O: insert (s = e), delete (t = ''), replace. They are read back from the review items, so items stay the single source of truth. A keystroke edits C = O + ops. The new ops come from a **word-level diff** of O and C, with neighbouring changes merged across whitespace, and they inherit the ids of the old ops they overlap. The AI therefore gets "replace 'Markdown' with 'Markup'", not "insert 'u', delete 'd', …", and editing an edit again updates the same item. An undone edit that carried a comment becomes a plain comment rather than vanishing. |
| **Undo / redo** | Snapshots of `session.items` plus the caret, 200 deep. Typing and deleting merge into one step while you keep going (within 1.2 s of the same kind). |
| **Comments** | A selection shows a small bar (Comment, Relate), and `Ctrl+Alt+M` comments on the selection, or at the caret (a point comment). Clicking a badge still opens the item. While Edit is on, plain edits without a comment show no number badge: the markup shows them, and a badge would sit on the caret. A selection inside the reviewer's own new text (one insertion, or a replacement's new text) has no page offsets, so it comments on that edit item instead: the bar offers only Comment, and the selected words are kept as `commentOn` (dropped when they cover the whole new text, or are retyped away). The export reads *Comment on "…" (in the new text)*. |
| **Keys** | With the caret in the text, letters type. `Esc` puts the caret away, and single-key shortcuts work again. |
| **Points at block ends** | `offsetsToRange` now resolves a point just after a word (before a space or a block boundary) into that word's text node. Otherwise text typed at the end of a paragraph would anchor into the next block. |
| **Focus** | The hidden textarea takes focus only on the reviewer's own action (click, selection, undo). A re-render, e.g. from a ticking page, never takes it: that would collapse a selection mid-drag. The 2nd and 3rd clicks of a double or triple click don't collapse the word or line selection the browser just made. |

**Paragraphs and links** (added the same day):

| Feature | Behaviour |
|---|---|
| **Enter** | Inserts `"\n\n"`, a paragraph break; **Shift+Enter** inserts `"\n"`, a line break. In the preview, a break inside inserted text is a pilcrow (markup only) plus a block-level gap element, so the following text starts a new paragraph. The page's block element is not really split. The exporter writes breaks on one line as `¶` / `↵`, with a legend line. |
| **Backspace at a paragraph start / Delete at its end** | The first press creates a **join** item: `intent: 'delete'`, `paragraph: 'join'`, a point at the start of the second paragraph. It is exported as "Join paragraphs: remove the paragraph break here". Markup shows a struck-out red `¶` there. The next press goes on deleting in the neighbouring paragraph. **Enter** at the start of a joined paragraph removes the join. Replacing a selection across paragraphs joins what is left of them. Join items are not text ops, so the editor's ops ignore them. |
| **Ctrl+K** | Opens **Edit link** when the caret or selection is in an `a[href]`, prefilled with its address (empty removes the link), or **Add link** on selected plain text. The result is `intent: 'comment'` with `link: { from, to }` on the link's text, exported as Change / Add / Remove link with the old and new addresses. Clicking a link in Edit never navigates. |

Mapping inside inserted text now goes through `Preview.insertionPoint / insertionOffset / insertionRanges`, because one insertion can span several text nodes around its paragraph breaks.

**Formatting**:
- **Keys:** Ctrl+B / Ctrl+I / Ctrl+U toggle against what the text looks like now (computed style). Toggling already-bold text records "remove bold".
- **Page text:** the change is a `comment` item with `format: { bold?: boolean; italic?; underline? }` (true = apply, false = remove), exported as "𝐁 Format: make bold" with Make / Remove lines. The same keys on the same text toggle that item (it goes away when empty).
- **Inside your own inserted text:** the format goes onto that insert / replace item ("Format the new text: italic").
- **Preview:** it really wraps the text in a `<redline-fmt>` element. Its styles are set through CSSOM, so a strict CSP doesn't block them; markup adds a faint blue tint.
- **The no-move invariant still holds.** Each text node is split so that the formatted part is a node we created. When the part starts the node, `splitText(0)` leaves the page's node in place, empty. Only our node goes into the wrapper; undo unwraps, then merges back.
- **Editing continues as normal.** The wrapper is not "ours" for indexing, so its text stays page text: anchoring, the caret and selection work through it, and gaps skip it.
- **Fix:** leaving the preview from Clean no longer brings Edit back, since Edit would turn Markup on again.

Not yet:
- Showing the IME composition text in place (it appears on commit, as expected).

## 14. Send to agent (2026-12-17)

Copy and paste was the last manual step between a review and the agent. **Send** (`Shift+S`, toolbar)
hands the review to a coding agent on the same computer, through a small local bridge that ships in
this repository (`bridge/redline-bridge.py`). It follows a familiar local-helper pattern (the browser posts
to 127.0.0.1 with a token, the helper's config decides what runs). It ships with Redline so users
get it with the extension, and its targets are chosen per site (any project, not one fixed folder).

| Decision | Why |
|---|---|
| **A local HTTP bridge, not native messaging** | Native messaging needs a host manifest per browser and extension id; a localhost server with a token needs nothing installed, works from a terminal too, and can be socket-activated by systemd (`install-service`). |
| **Requests from the service worker, optional host permission** | Content scripts can't reach 127.0.0.1 (CORS, local network access). The service worker can, with `http://127.0.0.1/*`, which is *optional*: asked for on the help page's **Connect** (permissions can only be requested from an extension page, on a click), so installing Redline still needs no host permissions. The bridge also answers CORS for `chrome-extension://` origins. |
| **The browser names a target; the bridge owns the commands** | `pane:%3`, `msg:<messenger>:<id>`, `launch:<name>`. Commands come from the bridge and its config. The prompt is data: a tmux paste buffer or one argv entry, never a shell string. Requests with a web `Origin` are refused, every call but `/health` needs the token. |
| **Targets: running agent, messenger, new agent** | Most of the time an agent is already working on the site's code in tmux: paste there (bracketed paste, so newlines don't submit; then Enter, optional). *Messengers* are configured CLIs that list agent sessions as JSON and message one (generic, so any such tool fits). Launchers start a new agent in the site's project folder (tmux window or headless). |
| **Site → project folder in the bridge's config** | `projects: [{match, dir}]` (glob on the URL). It gives launchers their folder and marks panes working inside it (★, preselected). The extension remembers the last target per site. |
| **Instructions per send** | The panel has an instructions field (with recent ones and a few phrases as chips). It goes before the review ("Make a plan first", "Only answer the questions"), or alone ("Instructions only") as a new request about the page. Composed in `core/send.ts` (pure, tested). |
| **Same scope and bookkeeping as Copy** | All items or only new / changed; a successful send marks items exported, so "new only" works across Copy and Send. |
| **Paste the whole prompt, keep a copy** | Pasting a file path would make the agent ask to read outside its project. The full prompt (and the JSON export) is also written to the job folder, outside any repository. |

## 15. Review threads (2026-12-17)

Review items are one-shot requests. **Review threads** are the other half of the loop: the agent asks
back, the person answers, and the conversation is kept with the site. Redline defines the standard
([review-threads.md](review-threads.md), `review-threads/1`) and takes part in it; any site that
follows it gets threads Redline can show, with no site-specific code on either side.

| Decision | Why |
|---|---|
| **Two models on one surface** | Items live in the extension until exported; threads live with the site's sources. They share the page (own teal highlight and **T** badges) and the list (a Threads section above the items), not a data model (standard §6.1). |
| **The site's own endpoint, same origin, loopback only** | The page names it (`<link rel="review-threads">`). A content script may fetch its own page's origin, so no permission, token or bridge is needed; restricting it to `127.0.0.1` / `localhost` and the page's origin keeps the privacy promise narrow. Writes carry the page origin, which the site checks (standard §4.4). |
| **Milestones, then the quote** | Empty `data-review-thread-start/-end` elements give the exact range across inline elements; `quote` + `prefix` / `suffix` re-find it otherwise (`findQuote`, as for items). `data-review-ui` subtrees (a site's badge) are left out of the text index, so they never end up in a quote. |
| **Comment → Thread or Review note** | On a page with threads, the text comment popover has both modes; the last one used is the default. A refused thread (the site can't anchor the passage) shows the site's reason and offers to keep it as a review note. |
| **Draft first** (2026-12-23) | Every thread action is a draft on the session (`threadActions`, with the endpoint it goes to). Save, Copy, Download and Send go through `Controller.handOff()`: hold the site's reload, `ThreadsView.flush()` posts the drafts, then the export is built and delivered, then the hold ends and the page reloads once. Writing at once reloaded the page in the middle of a review. Before posting, the endpoint is read and a draft it already has is skipped (`alreadyRecorded`), in case an earlier attempt was cut short. |
| **Reloads** | `add` / `resolve` / `reopen` change the source and the site reloads the page. Before the drafts are written, Redline saves the review and asks the service worker to resume it; on the next load the worker re-injects the content script with the session id and thread (`window.__redlineResume`), which restores that review quietly, opens the thread that was open, and repeats the message the reload took away. Without permission to run on the page unasked, the icon shows ↻ and one click resumes. |
| **Busy hold** | While a thread card or the comment popover holds unsent text, `data-review-busy` on `<html>` asks the site's live reload to wait (standard §6.2). An attribute, not an event: it crosses the isolated world and a late-starting reload script can read it. Updated on every input in our shadow root, and when the popover or card closes or sends. |
| **Take-over events** | `review-threads:host` / `release` on `document`, and `review-threads:query` for a site UI that starts later. Plain-string details: object details don't cross worlds. |
| **Read-only sites** | Replies, resolves and new threads become pending actions on the session (`threadActions`), shown in the card and exported for the agent to apply. |
| **Export** | A short "Review threads" section (counts, the site's `agent.list` command) and any pending actions; thread contents stay with the site. JSON gains `threads`. |

Polling: the endpoint is read again on focus, after each write, and every 5 s while a thread card or
the list is open (`If-None-Match` / `304`). `scripts/threads-fixture.mjs` is a stand-in site for the
e2e tests (`/threads.html`, read-only `/threads-ro.html`).

## 16. Copilot suggestions (2026-12-23)

Off by default. When on, a pause while typing asks for a continuation, shown in grey; `Tab` takes it.

| Decision | Why |
|---|---|
| **GitHub's language server, run by the bridge** | It is GitHub's supported way for other editors, and handles sign-in, tokens and the model. An extension can't start a program; the bridge already exists, is local and needs a token. Redline never sees the GitHub credentials. |
| **The person turns it on, after reading what is sent** | It is the one feature that sends page text off the computer. The panel (**⋯**) says what and to whom, before any request. The choice is a preference for all sites. |
| **Little context** (`core/suggest.ts`) | Page title, at most 4,000 characters before the caret (the paragraph as edited, the page's own text before it) and 1,000 after. For a comment: the passage and the last message. |
| **Not in the middle of a sentence** | Tried with the real server: with text after the caret on the same line it returns nothing. So nothing is sent there. Before a new sentence, what follows is given as the next paragraph, and it answers. |
| **Grey text** | In a text box: a copy of it laid on top, its typed part invisible. In the page: in place at the end of a paragraph when it fits on the line, else in a box under the caret, since our layer can't move the page's text. |
| **Taking one is an ordinary edit** | It goes through `replaceSelection()` as its own undo step, so the item, the preview and the export need nothing new. |
| **One message when it fails** | Then quiet until the next review, rather than an error at every pause. |

The server's first answer takes seconds (it has to start), so Redline asks for its status when review mode
starts; later ones took 0.3 to 0.7 s. `test/fixtures/fake-copilot.py` stands in for it in the e2e tests.
