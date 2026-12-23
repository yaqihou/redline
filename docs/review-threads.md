# Review threads — a standard for sites, agents and Redline

_Version 1.0, draft · 2026-12-23 (rev. 4: §6.2 Redline drafts thread actions and writes them together; nothing changes for sites). Format id: `review-threads/1`._

A **review thread** is a conversation anchored to a passage of a page: a person or a coding agent
opens it on some text, the other side answers, and either side resolves or reopens it. Redline's
review items (design §4) are one-shot requests handed to an agent; threads are the other half of
the loop, where the agent asks back and the person answers, and where the conversation outlives
one review pass.

This document says what a site does so that Redline, and any agent, can find its threads, show
them on the rendered page and take part in them. A site that follows it needs no Redline-specific
code; Redline needs no site-specific code.

The keywords MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Overview

```
 sources (private)                         dev server (127.0.0.1)                  browser
 ┌──────────────────────────────┐   build  ┌──────────────────────────────┐  GET   ┌───────────────┐
 │ post.md / post.html          │ ───────▶ │ page with milestones         │ ─────▶ │ Redline       │
 │   <!--THREAD t3-->…<!--/…-->  │          │ <link rel="review-threads">  │        │ (or the site's│
 │ threads/<doc>.json           │ ◀─────── │ thread endpoint (GET / POST) │ ◀───── │  own UI)      │
 └──────────────────────────────┘   CLI    └──────────────────────────────┘  POST  └───────────────┘
            ▲
            │ the same CLI
       coding agent
```

Four parts, each in its own section:

| Part | Who provides it | Section |
|---|---|---|
| **Thread data**: a JSON file per document | the site (stored beside its sources) | §2 |
| **Anchors**: markers in the source, milestones in the served DOM | the site's build (dev builds only) | §3 |
| **The endpoint**: read and write threads over HTTP, same origin | the site's dev server | §4 |
| **The CLI**: the same operations for agents | the site | §5 |

Every write, from the browser or from an agent, goes through **one implementation** on the site
(the CLI, or a library the CLI and the endpoint share). Redline never edits files.

**Privacy.** Threads are working notes. Thread data, source markers, milestones and the endpoint
exist only in the private sources and the local dev view. A production build MUST NOT contain any
of them (§3.4).

## 2. Thread data

### 2.1 Documents and ids

A **document** is the unit a site keeps threads for: usually one post or page. It has a **doc id**
chosen by the site (a slug such as `static-site-notes`), unique within the site, matching
`[a-z0-9][a-z0-9._-]*`.

A **thread id** is `t` followed by a positive integer (`t1`, `t2`, …), unique within its document
and **never reused**, also after a thread is deleted by hand. A thread's full address is
`<doc>#<id>` (`static-site-notes#t3`). Users see the number ("Thread 3").

### 2.2 The file

One JSON file per document, UTF-8, at a place the site chooses outside anything it publishes. The
RECOMMENDED place is `threads/<doc>.json` beside the private sources.

```json
{
 "format": "review-threads/1",
 "doc": "static-site-notes",
 "threads": [
  {
   "id": "t3",
   "quote": "with a build that takes four seconds",
   "prefix": "The blog now rebuilds ",
   "suffix": ", and the log",
   "status": "open",
   "created": "2026-12-17T21:44:00+08:00",
   "messages": [
    { "author": "writer", "kind": "agent", "at": "2026-12-17T21:44:00+08:00",
      "text": "Is \"four seconds\" still true after the image change?" },
    { "author": "Sam", "kind": "human", "at": "2026-12-17T22:05:00+08:00",
      "text": "Say \"in seconds\" instead." }
   ]
  },
  {
   "id": "t5",
   "quote": "The cache hit rate went up to 90%",
   "status": "resolved",
   "created": "2026-12-17T21:44:00+08:00",
   "resolved": { "author": "writer", "kind": "agent", "at": "2026-12-17T22:30:00+08:00" },
   "messages": [
    { "author": "writer", "kind": "agent", "at": "2026-12-17T21:44:00+08:00", "text": "Source for the 90%?" },
    { "author": "Sam", "kind": "human", "at": "2026-12-17T22:06:00+08:00", "text": "Fine to keep." },
    { "author": "writer", "kind": "agent", "at": "2026-12-17T22:30:00+08:00", "text": "Kept as is.", "action": "resolve" }
   ]
  }
 ]
}
```

### 2.3 Fields

**File**

| Field | Type | |
|---|---|---|
| `format` | `"review-threads/1"` | REQUIRED. Readers refuse a major version they don't know. |
| `doc` | string | REQUIRED. The doc id. |
| `threads` | Thread[] | REQUIRED, in creation order. |

**Thread**

| Field | Type | |
|---|---|---|
| `id` | string | REQUIRED. `t<n>`, §2.1. |
| `quote` | string | The passage as a reader sees it: reading text, whitespace-normalised (§3.3). REQUIRED for a passage thread; absent for a **page thread** (about the document as a whole, MAY be supported). At least 3 characters. |
| `prefix`, `suffix` | string | OPTIONAL, up to ~32 characters of reading text just before and after the quote (the W3C TextQuoteSelector model Redline already uses). They tell repeated passages apart and help re-find a passage after edits. |
| `status` | `"open"` \| `"resolved"` | REQUIRED. |
| `created` | timestamp | REQUIRED. |
| `resolved` | Author + `at` | Present while `status` is `resolved`: who resolved it and when. |
| `messages` | Message[] | REQUIRED, at least one, oldest first. The first message is the thread's question or comment. |
| `tags` | string[] | OPTIONAL. Free labels; `question` (expects an answer, not a change) and `must` / `nice` match Redline's tags. |

**Message**

| Field | Type | |
|---|---|---|
| `author` | string | REQUIRED. A display name: the person's name, or an agent session's name (`writer`, `cc-2`). |
| `kind` | `"human"` \| `"agent"` | REQUIRED. Decides whose turn it is (§2.4). |
| `at` | timestamp | REQUIRED. |
| `text` | string | The message, plain text (newlines kept; no Markdown rendering is promised). May be empty only when `action` is set. |
| `action` | `"resolve"` \| `"reopen"` | OPTIONAL. The message also changed the status. A status change without words is a message with `action` and empty `text`. |

**Timestamps** are ISO 8601 strings. Writers SHOULD include seconds and a UTC offset
(`2026-12-17T21:44:00+08:00`); readers MUST also accept the minute form without an offset
(`2026-12-17T21:44`) and treat it as local time.

**Unknown fields**: readers ignore them; writers keep them when rewriting a file. Sites can add
their own fields under a prefix (`"x-site-…"`).

### 2.4 Derived state

These are not stored; readers compute them, and the endpoint (§4.2) returns them for convenience.

- **Waiting on**: for an open thread, `agent` if the last message's `kind` is `human`, else
  `human`. ("Waiting on you" in the person's UI, "waiting on the writer" in the agent's list.)
- **Anchored**: whether the passage is still found in the source (§3.2). An open thread that is
  not anchored is **orphaned**: its passage was edited away. It stays listed, flagged.

### 2.5 Rules

- Messages are **append-only**. Nobody edits or deletes another message; a correction is a new
  message.
- Resolving keeps the whole conversation. Threads are not deleted by the operations in §5.
- Thread data is private (§1). It never goes into a published file.

## 3. Anchors

A thread's passage is found in two places: the **source** (so the agent editing the text sees
it, and edits move the anchor along) and the **served DOM** (so Redline can highlight it).

### 3.1 In the source

A site SHOULD wrap each open thread's passage in markers, written in the source format's comment
syntax:

| Source | Start | End |
|---|---|---|
| HTML, Markdown, Astro, Svelte, Vue templates | `<!--THREAD t3-->` | `<!--/THREAD t3-->` |
| MDX, JSX | `{/*THREAD t3*/}` | `{/*/THREAD t3*/}` |
| Other | `THREAD t3` and `/THREAD t3` inside the format's comment | |

```html
<p>The blog now rebuilds <!--THREAD t3-->with a build that takes four seconds<!--/THREAD t3-->, and …</p>
```

Rules:

- The id is the thread id, exactly; matching is case-sensitive, single spaces as shown.
- Each open thread has **one** pair per source file (a document generated from several files,
  e.g. an authoring file and a generated copy, carries the pair in each).
- Pairs MUST NOT overlap or nest. A new thread on a passage that overlaps an anchored one is
  refused; the person selects around it.
- Markers sit **between characters of reading text**, never inside a tag, attribute or code
  block.
- **Resolving removes the markers**; the conversation stays in the data. **Reopening re-anchors**
  by finding the stored quote again (§3.3); if it can't be found, the thread reopens orphaned.

Markers are RECOMMENDED, not required. A site MAY keep threads by quote alone (no markers): Redline
then finds the passage by `quote` + `prefix` / `suffix` (§3.2), and the site's `check` (§5)
reports a thread as orphaned when its quote no longer occurs. Markers are what keep a thread on its
passage while an agent rewrites the paragraph around it.

### 3.2 In the served DOM (what Redline looks for)

The **dev build** turns each source marker into an empty **milestone** element:

```html
<p>The blog now rebuilds <span data-review-thread-start="t3"></span>with a build that takes
four seconds<span data-review-thread-end="t3"></span>, and …</p>
```

- Milestones are empty (no text, no children) and SHOULD be `<span>`. Being empty, they work
  across element boundaries: a passage may start in one inline element and end in another.
- The site's **own UI** next to a passage (a numbered badge, a button) MUST carry the attribute
  `data-review-ui` and MUST NOT be the milestone itself. Redline leaves `[data-review-ui]` subtrees
  out of the page's reading text, so a badge's "3" never ends up inside a quote, and quotes stay
  matchable in the source. (A badge right after the end milestone is fine.)
- The passage is the range from just after the start milestone to just before the end milestone.

Redline locates each thread of the document in this order:

1. **Milestones** `data-review-thread-start` / `-end` with the thread's id → exact range.
2. **Quote**: `quote` (with `prefix` / `suffix` to choose among repeats) searched in the page's
   whitespace-normalised reading text, as Redline re-anchors its own text items (design §12 #5).
3. Neither: the thread is shown in the list as **not on this page** (orphaned), never dropped.

A page MAY carry milestones of resolved threads; Redline shows only open threads in the text by
default and lists resolved ones.

### 3.3 Quotes and matching

A `quote` is **reading text**: the characters a reader sees, with tags removed, entities decoded,
`[data-review-ui]` content left out, every run of whitespace (including U+00A0) collapsed to one
space, and trimmed. That is what `Selection.toString()` gives after normalisation, and what
Redline sends.

To anchor a quote in a source (when a thread is created or reopened) the site builds the same
reading text from the source, keeping each character's source offset:

1. Drop comments, tags, and whole `script` / `style` / `svg` blocks; decode entities; collapse
   whitespace as above. (For Markdown, match on the rendered HTML's text mapped back to the
   source, or on the Markdown with its markup characters treated as not-text; the site chooses.)
2. Find the quote. Exactly one hit: anchor there. Several hits: pick the one whose surrounding
   reading text best matches `prefix` / `suffix`; if still tied, refuse ("select a longer
   passage"). No hit: refuse with a message the person can act on ("can't find that passage in
   the source: select within one paragraph").
3. Refuse a span that would contain another thread's marker (§3.1).

Quotes SHOULD stay within one block (paragraph, list item, heading). Redline's UI nudges toward
that but does not enforce it.

### 3.4 Production

A production build MUST:

- drop all markers and keep the text between them;
- emit no milestones, no `data-review-ui` thread UI, no `<link rel="review-threads">` (§4.1);
- publish no thread data and expose no endpoint.

A site SHOULD check this in its release step: the published files contain none of `THREAD t`,
`data-review-thread-`, `rel="review-threads"`.

## 4. The endpoint: how Redline reads and writes

### 4.1 Discovery

A dev page that has threads declares its document's endpoint in `<head>`:

```html
<link rel="review-threads" href="/__dev/api/review-threads?doc=static-site-notes">
```

- `href` is the endpoint for this document, resolved against the page URL. Its origin MUST be
  the page's origin. The site picks the path; Redline uses the URL as given.
- One document per page in this version. (A page that shows several documents, such as an index,
  declares none.)
- A page without the link has no threads as far as Redline is concerned.

### 4.2 Read: `GET <href>`

Response `200`, `Content-Type: application/json`:

```json
{
 "format": "review-threads/1",
 "doc": "static-site-notes",
 "title": "Static site notes",
 "writable": true,
 "owner": "Sam",
 "agent": {
  "list": "uv run scripts/writing.py review list static-site-notes",
  "help": "uv run scripts/writing.py review --help"
 },
 "threads": [ { "...": "as in §2.3, plus:", "anchored": true, "waiting": "human" } ]
}
```

| Field | |
|---|---|
| `format`, `doc`, `threads` | As in the file (§2), resolved threads included. Each thread adds `anchored` and, when open, `waiting` (§2.4). |
| `title` | OPTIONAL. The document's title, for Redline's list. |
| `writable` | REQUIRED. `false`: read-only (Redline shows threads but offers no replies; see §6.3). |
| `owner` | OPTIONAL. The name the endpoint writes as (§4.4). Redline shows "you" for messages by this author with `kind: human`. |
| `agent` | OPTIONAL. Commands an agent runs to work with threads (§5), as text for Redline to put in an export or a Send prompt. Never run by Redline. |

The response SHOULD carry an `ETag`. Redline re-reads with `If-None-Match` when the tab regains
focus, after each of its own writes, and every 5 seconds while its threads list or a thread is
open; `304` means nothing changed.

### 4.3 Write: `POST <href>`

Request: `Content-Type: application/json`, one operation per request.

| `op` | Body fields | Effect |
|---|---|---|
| `add` | `quote`, `prefix?`, `suffix?`, `text`, `tags?` | New thread: anchors the quote in the source (§3.3) and records the first message. |
| `reply` | `id`, `text` | Appends a message. |
| `resolve` | `id`, `text?` | Appends a message with `action: "resolve"` (empty text allowed), sets `status`, removes the markers. |
| `reopen` | `id`, `text?` | Appends a message with `action: "reopen"`, sets `status: open`, re-anchors. |

Response `200`:

```json
{ "ok": true, "thread": { "id": "t10", "...": "the thread after the change, as in §4.2" }, "rebuild": true }
```

- `thread` lets Redline update without another read.
- `rebuild: true` says the change touched the source, so the page will rebuild and reload by
  itself (live reload). Redline keeps its own state across that reload (it already does for
  review items).

Errors: `4xx` with `{ "error": "message for the person" }`. `400` a malformed request, `404` no
such thread, `409` the operation doesn't apply (reply to a resolved thread, resolve twice),
`422` the quote can't be anchored (§3.3; the message says why). Redline shows the message and keeps
what the person typed.

### 4.4 Rules for the server

- **Who writes.** A request carries no author. The endpoint writes every message as the site's
  owner, `kind: "human"`: it is the person's own browser on the person's own machine. (Agents
  write through the CLI, §5, under their own names.)
- **Same origin only.** The endpoint MUST refuse a `POST` whose `Origin` header is not the page's
  origin, or whose `Content-Type` is not `application/json` (which also forces a CORS preflight
  that it doesn't answer). It MUST NOT send `Access-Control-Allow-Origin`. A browser request
  from a Redline content script carries the page's origin, so this check admits Redline and the
  site's own UI and refuses every other site open in the same browser.
- **Loopback, dev only.** The endpoint exists only in the dev server, which listens on a loopback
  address.
- **One writer at a time.** Writes are serialised (a lock around read-modify-write of the data and
  the source), since a person and an agent may write at the same moment.
- **Through the shared implementation.** The endpoint calls the same code (or the CLI) the agent
  uses, so both validate the same way.

### 4.5 Why an endpoint on the site's dev server

| Option | Verdict |
|---|---|
| **Same-origin endpoint on the dev server** (chosen) | The page and its threads come from the same place; no install, no token, no extension permission (a content script may fetch its own page's origin); the site keeps one implementation for its own UI, Redline and agents; works with any dev server that can add a route (Vite, Astro, Eleventy, a Python server). |
| Through the Redline bridge (bridge runs the site's CLI) | Needs the bridge, a token, and a per-site command in its config; the bridge would have to know each site's CLI. Kept as a possible adapter for sites that can't add a route (static file servers), speaking the same JSON (§8). |
| Through Redline's export (the agent applies replies) | Works with nothing running, but a reply waits until the next agent turn, and the person can't see the agent's answer on the page. Kept as the fallback when the endpoint is read-only or missing (§6.3). |

## 5. The CLI: what an agent does

A site SHOULD offer these operations, with these names, on a command of its choosing (shown as
`<review>` below, e.g. `uv run scripts/writing.py review`). They are the same operations as the
endpoint and go through the same code.

```sh
<review> list [<doc>] [--all] [--waiting human|agent] [--json]   # open threads (--all: resolved too)
<review> show <doc> <id> [--json]                                  # one thread, in full
<review> add <doc> --quote "passage as shown on the page" --text "question"
              [--prefix "…"] [--suffix "…"] [--tag question] [--as NAME]
<review> reply <doc> <id> --text "what I changed" [--as NAME]
<review> resolve <doc> <id> [--text "closing note"] [--as NAME]
<review> reopen <doc> <id> [--text "why"] [--as NAME]
<review> check [<doc>] [--json]                                   # markers and data agree
```

| Rule | |
|---|---|
| **Authors** | `--as NAME` writes as agent `NAME` (`kind: agent`); the default is a site-chosen agent name such as `writer`. Writing as the human owner is the endpoint's job, not the CLI default (a site MAY offer `--human` for scripts the person runs). |
| **`--json`** | `list` prints `[thread…]`, each thread as in §4.2 plus `doc` (and `title`). `show`, and `add` / `reply` / `resolve` / `reopen` with `--json`, print the one thread. |
| **Text output** | One block per thread: `<doc> <id> [status] "quote…"`, the messages, then `-> waiting on …`. Easy for a person to read in a terminal and for an agent to read in a transcript. |
| **Exit codes** | `0` done; `1` a refused operation (unknown thread, quote not found, overlap; message on stderr, nothing changed); `check` exits `1` when it finds a problem. |
| **`check`** | Reports markers without a thread, a thread id used twice, open threads with no marker (orphaned), resolved threads that still have markers, and overlapping markers. |
| **Atomic** | An operation changes every file it touches or none (a quote must anchor in every source file of the document before any is written). |

**What an agent should do** (sites put this in their agent guide):

1. Before revising a document, `list <doc> --waiting agent`: act on each, then reply with what
   changed and resolve, or reply with a question and leave it open.
2. Ask the person through a thread on the passage concerned, one question per thread, instead of
   writing notes into the text.
3. After editing, run `check`; re-anchor an orphaned thread with `reopen`, or resolve it with a
   note saying the passage is gone.
4. At the end of a session, report the threads still waiting on the person.

## 6. Threads and Redline's review items

### 6.1 Two models, one surface

Threads and review items stay **two models**:

| | Review item (design §6) | Thread |
|---|---|---|
| What it is | A request for this pass: comment, replace, delete, insert, relate | A conversation about a passage |
| Lives in | The extension, until exported or sent | The site's private sources |
| Who answers | The agent, by changing the source | Either side, by message |
| Life | Exported / sent, then done | Open ↔ resolved, kept |
| Targets | Text, element, gap, group, page | Text passages (and page threads) |

Merging them would put edits (which the agent applies and which then vanish) into a store meant
for conversations, and would make Redline's export depend on a site feature. Instead, Redline
shows both on one surface: threads appear on the page and in the review list beside items, in
their own style and section.

### 6.2 What Redline does on a page with threads

(Behaviour this standard asks of Redline; the implementation is a later step.)

- **Show.** Highlight each open thread's passage (a distinct colour from comment items), with a
  numbered comment badge in the margin; a **Threads** section in the review list, open first, "waiting on you" first.
  Clicking a badge or row opens the thread: quote, messages, Reply, Resolve / Reply and resolve,
  Reopen.
- **Start.** On a page with threads, a comment on a text selection offers two modes: **Thread**
  (an `add` with the quote, prefix and suffix Redline already records; with `writable: false` it
  becomes a pending action, §6.3) and **Review note** (an ordinary review item). Edits (replace,
  delete, insert) and element comments stay review items. If the site refuses the passage (`422`)
  on Save, Redline shows its reason and offers to keep the comment as a review note.
- **Draft first.** What the person does (start, reply, resolve, reopen) is a **draft** in the review.
  Nothing is posted until they press **Save**, **Copy** or **Send**; then Redline posts the drafts one
  request at a time, oldest first, before it builds the export, so the export points at threads the
  agent can read. It reads the endpoint first and skips a draft the site already has. A draft the
  site refuses is kept with the site's reason; with Copy or Send it also goes out as text (§6.3).
  An agent that watches the threads sees nothing until then.
- **Take over.** When Redline shows a page's threads, it dispatches a `review-threads:host` event
  on `document`, and `review-threads:release` when review mode ends. A site's own thread UI MAY
  step aside on `host` (hide its panel, badges and highlights) and come back on `release`, so the
  person doesn't see two. A site UI that starts later than Redline (after a reload, say) dispatches
  `review-threads:query` on `document`; Redline answers with `host` again. Listen for the event
  names only: `detail` is a plain string (`"redline"`), and object details don't cross from an
  extension to the page.
- **Busy hold.** While the person has unsent text in a thread card or in the comment popover on a
  page with threads, Redline sets the attribute `data-review-busy` on `<html>`
  (`document.documentElement`), and removes it when the text is kept, cleared or the card closed.
  It also sets it while it writes drafts and copies or sends, so that several writes cause one reload.
  A site's live reload MUST NOT reload the page while the attribute is present; if a change came in
  meanwhile, it reloads once the attribute is removed (a `MutationObserver` on the attribute, or a
  check before each reload). Its own UI MAY set the same attribute the same way.
- **Reloads.** `add`, `resolve` and `reopen` change the source, so the site usually rebuilds and
  reloads the page. Redline saves the review first and, when the page is back, returns to the same
  review (and the thread that was open): by itself where it may run on the page (with the optional
  `127.0.0.1` permission its bridge uses), else on the next click of its icon, which shows ↻.
- **Export and Send.** The Markdown export adds a short **Threads** section: how many are open and
  waiting on the agent, with the `agent.list` command from §4.2, so the agent knows to look.
  Thread contents are not copied into the export: the agent reads them with the CLI.
- **Network.** Redline reads and writes only the endpoint named by the page's
  `<link rel="review-threads">`, only on the page's own origin, and by default only when that
  origin is a loopback address (`127.0.0.1`, `localhost`, `[::1]`). No extension permission is
  needed. Redline's privacy statement gains one line for this.

### 6.3 Without a writable endpoint

When the page lists threads read-only (`writable: false`, or a later read-only transport), Redline
still lets the person reply, resolve or start threads, as **pending thread actions** kept with the
review. The export and Send then include them:

```markdown
## Thread replies (apply with the site's review command)

- static-site-notes#t3 — reply: "Say 'in seconds' instead."
- static-site-notes#t5 — resolve
- static-site-notes — new thread on "the old theme is gone": "Keep this?"
```

The agent applies them with `reply` / `resolve` / `add` with `--human` (§5: written as the owner, since the person made them) and the next read
shows them as real messages.

## 7. Versioning

- The format id is `review-threads/<major>`. A minor revision of this document only adds
  OPTIONAL fields, operations or attributes; readers ignore what they don't know. A change that
  breaks a reader bumps the major version.
- The endpoint's `format` says which version a site speaks. Redline supports the versions it
  knows and shows "threads format not supported" otherwise.

## 8. Not in version 1

- Several documents on one page, e.g. a "read all parts" page: milestones scoped by a container such as `<article data-review-doc="<doc>">`, one link per document. Until then such a page drops its milestones and declares no link.
- Threads on elements or images (an element anchor like design §6's `ElementTarget`).
- Live push from server to page (Server-Sent Events) instead of polling.
- The bridge as an adapter for sites without a dev server route (same JSON over the bridge).
- Editing or deleting messages, mentions, attachments.

## 9. Checklist for a site

- [ ] Thread data per document in `format: review-threads/1` JSON, outside what you publish (§2).
- [ ] Source markers `<!--THREAD tN-->…<!--/THREAD tN-->`, removed on resolve, restored on reopen (§3.1).
- [ ] Dev build: empty milestones `data-review-thread-start/-end`; any badge marked `data-review-ui` (§3.2).
- [ ] Dev pages: `<link rel="review-threads" href="…">` (§4.1).
- [ ] Dev server: `GET` and `POST` on that URL, same-origin JSON, writes as the owner, serialised (§4).
- [ ] CLI: `list`, `show`, `add`, `reply`, `resolve`, `reopen`, `check`, with `--json` and `--as` (§5).
- [ ] Dev live reload: waits while `<html data-review-busy>` is present, then reloads (§6.2).
- [ ] Production: no markers, milestones, link, data or endpoint; checked at release (§3.4).
