# Prior Art Review — "Review in Browser"

_Date: 2026-12-08. Quick survey, not exhaustive. Most tools listed are recent (2025–2026) and lightly reviewed; nothing here was installed or tested._

## TL;DR

- **The element-comment half of the idea is a crowded space.** At least a dozen tools let you click an element, write a note, and copy Markdown with a selector for a coding agent.
- **The text-edit half ("Word review mode" for a web page) is barely covered**, and only by separate, narrow tools (Overwrite, EditCopy, Ryker). None of them combines it with element comments.
- **No tool does exactly what Redline set out to do**: a zero-install browser extension with one review session that holds *both* element comments *and* tracked text changes (delete / replace / insert / highlight+comment), exported as one structured document.
- **Recommendation:** build it, and borrow the good ideas below. If you want to check whether an existing tool is "good enough", try **Vibe Annotations** (closest extension) for a day first.

## Closest matches

| Tool | Form | Element comments | Text edits | Agent hand-off | License | Notes |
|---|---|---|---|---|---|---|
| [Agentation](https://github.com/benjitaylor/agentation) | React component (installed in your app) + optional MCP server | ✅ rich (path, classes, bbox, computed styles, a11y, React source) | ❌ (text selection only as a comment target) | Copy Markdown; MCP; Claude Code hook | PolyForm Shield 1.0.0 | Most polished. Needs React 18+ and code changes in the app. Animation freeze. Agents can reply/resolve via MCP. |
| [Vibe Annotations](https://chromewebstore.google.com/detail/gkofobaeeepjopdpahbicefmljcmpeof) ([repo](https://github.com/RaphaelRegnier/vibe-annotations)) | Chrome extension + npm MCP server + Claude Code plugin | ✅ | ❓ ("design tweaks", undefined) | MCP (recommended), copy | PolyForm Shield 1.0.0 | Auto-on for localhost / `*.local` / `*.test` / `file://`. Multi-page batches. |
| [browser-annotations](https://github.com/wiebekaai/browser-annotations) | Chrome **DevTools panel** + agent skill | ✅ + viewport / DPR / source `file:line` | ❌ | Copy Markdown, live send | not stated | Optional element screenshot. Clean Markdown format (see below). |
| [react-grab](https://www.mintlify.com/aidenybai/react-grab/introduction) | npm script / extension | ✅ single element → component + source file | ❌ | Clipboard, local server → Claude Agent SDK, MCP | — | "Grab one element, ask agent now" rather than batch review. |
| Chrome Web Store long tail: [Page Feedback Annotator](https://chromewebstore.google.com/detail/cgmgndbmhjnbfiajfbdkndnbjhkfpmcd), [Element Select](https://chromewebstore.google.com/detail/onghmmlbgpfjdneiadbkmcnkepefklcc), [AI Website Dev Annotator](https://chromewebstore.google.com/detail/dgcnafanfiogafgojelammeehbhcbjlk), [SpotNote](https://chromewebstore.google.com/detail/cadlnpbgjchajdclcffljmaddchicfma), [DevEye](https://chromewebstore.google.com/detail/dpfejbpgmaeiclakmglapgnhmefdbcld), [Feedback Catcher](https://chromewebstore.google.com/detail/fkolfnkggmnonhhkkhefdmlngckjnmgj), [AgentEcho](https://www.producthunt.com/p/agentecho/agentecho), [Click Context](https://chromewebstore.google.com/detail/agknecclmdoghjagcelnlmddkajggikk), [Qursor](https://chromewebstore.google.com/detail/hombhnppflgpncghdihdoclanondbkmf), [AgentEye](https://chromewebstore.google.com/detail/hdjaibfhgookhdhbgoklminmbebonghb) | Chrome extensions | ✅ | mostly ❌ (Page Feedback Annotator has a "Content Edit" mode) | Copy / download Markdown | various | Same core loop. Small differentiators: rectangle-area select, iframe path, freeze animations, PNG screenshots. |

### Text-edit side

| Tool | What it does | Gap vs. our idea |
|---|---|---|
| [Overwrite](https://www.producthunt.com/products/overwrite) | Edit rendered text in place, export JSON of `original → new` per change | Edits only; no comments, no element notes |
| [EditCopy](https://chromewebstore.google.com/detail/editcopy/aijeinpojpmhjmmgnadpkeagbnkmagie) | Edit copy on a live page, export find-and-replace instructions with location context | Same |
| [Ryker](https://chromewebstore.google.com/detail/gohpdgonoaihfjfhhjioaejhnhhjmkkp) | Inline editor for HTML/Markdown pages; exports corrections as agent instructions | Same |
| [Hypothesis](https://web.hypothes.is/) / [W3C Web Annotation model](https://www.w3.org/TR/annotation-model/) | Mature text highlight + comment on any page | Not agent-oriented, no edits, account-based. **But its anchoring design is the one to copy.** |

## Ideas worth borrowing

1. **Multiple redundant anchors per item** (Hypothesis / W3C): `TextQuoteSelector` (exact + prefix + suffix), `TextPositionSelector`, plus a CSS selector. For the agent, the *quoted text* is the most useful anchor: it can `grep` the source for it. Selectors drift; text rarely does.
2. **Prefer stable attributes when building selectors** (Agentation): `id`, `data-testid`, `data-*`, `aria-label`, then semantic tags, and avoid hashed CSS-module classes.
3. **Source hints when cheap** (Agentation, browser-annotations, react-grab): React/Svelte/Vue dev builds leak component names and sometimes `file:line`. Best-effort, optional.
4. **Freeze animations** (Agentation, DevEye): pause CSS animations, Web Animations and videos so moving things can be picked. This matters for *your* use case (polishing animations).
5. **Per-item environment** (browser-annotations): viewport size, DPR, scroll position. Useful for layout and animation bugs.
6. **Multi-page sessions** (Vibe Annotations, browser-annotations): one review spans several blog posts / routes and goes out as one prompt.
7. **Clean, numbered Markdown** (browser-annotations): `## 1. <selector>`, then the comment, then a metadata bullet list. Easy for both humans and LLMs.
8. **Optional agent bridge** (Vibe, Agentation): MCP server so the agent can *pull* pending items and even mark them resolved. That's a natural phase 2. Clipboard is enough for v1.
9. **Area / rectangle select** (Page Feedback Annotator, Agentation): "this whole region looks off" when no single element fits.

## Gaps none of them fill (our differentiators)

- **Track-changes semantics on rendered text**: delete / replace / insert / highlight-with-comment, shown inline with strike-through/insert styling, exported as precise `old → new` operations with surrounding context.
- **One unified review document**: element notes and text edits together, numbered, in reading order.
- **Zero install in the target app**, framework-agnostic, works on localhost *and* any site, and doesn't mutate the page's DOM (safe with React/HMR).
- **Owned and dependency-free**: no PolyForm license, no MCP server needed for the basic loop.
