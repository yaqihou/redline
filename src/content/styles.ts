// Styles. UI_CSS lives inside our closed shadow root; HIGHLIGHT_CSS must apply
// to the page document (::highlight() targets page text), so it is attached via
// document.adoptedStyleSheets — no <style> element is added to the page DOM.

export const HIGHLIGHT_CSS = `
::highlight(rl-comment) { background-color: rgba(234, 179, 8, 0.22); text-decoration: underline 1.5px rgba(202, 138, 4, 0.9); }
::highlight(rl-delete)  { background-color: rgba(209, 36, 47, 0.08); color: #a40e26; text-decoration: line-through 1.5px #d1242f; }
::highlight(rl-replace) { background-color: rgba(209, 36, 47, 0.07); text-decoration: line-through 1.5px #d1242f; }
::highlight(rl-relate)  { background-color: rgba(130, 80, 223, 0.12); text-decoration: underline dotted 1.5px #8250df; }
::highlight(rl-pending) { background-color: rgba(47, 111, 235, 0.22); }
::highlight(rl-draft)   { background-color: rgba(47, 111, 235, 0.18); }
::highlight(rl-thread) { background-color: rgba(14, 116, 144, 0.13); text-decoration: underline 1.5px rgba(14, 116, 144, 0.75); }
::highlight(rl-thread-active) { background-color: rgba(14, 116, 144, 0.26); text-decoration: underline 2px #0e7490; }
::highlight(rl-flash)   { background-color: rgba(255, 140, 0, 0.45); }
`;

/*
 * Design: one surface style (white, 1px hairline ring, soft shadow), neutral ink
 * and greys, monochrome line icons. Colour is reserved for meaning: amber comment,
 * red edit/delete, green insert, violet relate, blue "what you're pointing at".
 */
export const UI_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.rl { font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1f2328; -webkit-font-smoothing: antialiased; }
button { font: inherit; cursor: pointer; border: 0; background: none; color: inherit; }
button:disabled { opacity: .45; cursor: default; }
textarea { font: inherit; color: #1f2328; }
.ic { fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; flex: none; display: block; }
.ic-more path { stroke-width: 3; }
.ic-list path { stroke-width: 1.9; }
.muted { color: #6b7280; }

/* Review-mode frame: a hairline, not a border */
.frame { position: fixed; inset: 0; pointer-events: none; box-shadow: inset 0 0 0 2px rgba(209, 36, 47, 0.28); z-index: 1; }

/* ---- page overlay (viewport coordinates) */
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2; overflow: hidden; }
.hover-box { position: fixed; pointer-events: none; outline: 1.5px solid rgba(47, 111, 235, .9); background: rgba(47, 111, 235, 0.05); border-radius: 3px; display: none; }
.hover-label { position: fixed; pointer-events: none; display: none; background: #1f2328; color: #fff; font: 500 11px/1.2 system-ui, sans-serif; padding: 4px 7px; border-radius: 6px; white-space: nowrap; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 2px 8px rgba(0,0,0,.15); }
.pin-box { position: fixed; pointer-events: none; outline: 1.5px solid rgba(209, 36, 47, .55); outline-offset: 1px; border-radius: 3px; }
.pin-box.comment { outline-color: rgba(202, 138, 4, .7); }
.pin-box.insert { outline-color: rgba(26, 127, 55, .6); }
.pin-box.relate { outline: 1.5px dashed rgba(130, 80, 223, .8); }
.pin-box.draft { outline-width: 2px; background: rgba(47, 111, 235, .06); outline-color: rgba(47, 111, 235, .9); }
.pin-box.draft.relate { outline: 2px dashed rgba(130, 80, 223, .95); background: rgba(130, 80, 223, .07); }
.pin-box.flash { outline: 2.5px solid #ff8c00; background: rgba(255, 140, 0, 0.15); }
.pin-box.group-pending { outline: 2px solid rgba(47, 111, 235, .9); background: rgba(47, 111, 235, 0.08); }
.badge { position: fixed; pointer-events: auto; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: #d1242f; color: #fff; font: 600 10px/18px system-ui, sans-serif; text-align: center; box-shadow: 0 0 0 2px #fff, 0 1px 3px rgba(0,0,0,.25); cursor: pointer; transform: translate(-50%, -60%); transition: transform .12s; }
.badge:hover { transform: translate(-50%, -60%) scale(1.15); }
.badge.comment { background: #ca8a04; }
.badge.edit { background: #d1242f; }
.badge.insert { background: #1a7f37; }
.badge.relate { background: #8250df; }
.badge.orphan { background: #8b949e; }
.bubble { position: fixed; pointer-events: auto; max-width: 280px; max-height: 3.2em; overflow: hidden; padding: 2px 8px; border-radius: 6px; background: #fff; border-left: 2px solid #1a7f37; color: #1f2328; font: 12px/1.4 system-ui, sans-serif; box-shadow: 0 0 0 1px rgba(0,0,0,.07), 0 2px 6px rgba(0,0,0,.08); white-space: pre-wrap; overflow-wrap: anywhere; cursor: pointer; }
.bubble.replace { border-left-color: #d1242f; }
.bubble.chip { white-space: nowrap; max-width: 220px; text-overflow: ellipsis; color: #57606a; }
.bubble.chip:hover { color: #1f2328; box-shadow: 0 0 0 1px rgba(0,0,0,.12), 0 2px 8px rgba(0,0,0,.12); }
.note-card { position: fixed; pointer-events: auto; display: flex; flex-direction: column; width: 300px; max-height: 220px; min-width: 160px; min-height: 64px; resize: both; overflow: hidden; background: #fff; border-radius: 8px; border-left: 3px solid #1a7f37; box-shadow: 0 0 0 1px rgba(0,0,0,.08), 0 6px 20px rgba(0,0,0,.12); font: 12.5px/1.5 system-ui, sans-serif; color: #1f2328; }
.note-card.replace { border-left-color: #d1242f; }
.note-card .nhead { display: flex; align-items: center; gap: 2px; padding: 3px 4px 3px 9px; border-bottom: 1px solid #eaeef2; cursor: grab; user-select: none; touch-action: none; }
.note-card .nhead:active { cursor: grabbing; }
.note-card .nlabel { flex: 1; font-weight: 600; font-size: 11px; color: #57606a; }
.note-card .nhead button { all: unset; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 5px; color: #57606a; cursor: pointer; }
.note-card .nhead button:hover { background: #f3f4f6; color: #1f2328; }
.note-card .nbody { flex: 1; overflow: auto; padding: 6px 10px 10px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; cursor: text; }
.arrows .leader { fill: none; stroke: #8c959f; stroke-width: 1.25; stroke-dasharray: 3 3; }
.caret { position: fixed; pointer-events: none; width: 2px; border-radius: 1px; background: #1a7f37; }
.caret::before { content: ""; position: absolute; left: -3px; top: -3px; width: 8px; height: 2px; border-radius: 1px; background: inherit; }
.caret::after { content: ""; position: absolute; left: -3px; bottom: -1px; width: 8px; height: 2px; border-radius: 1px; background: inherit; }
.caret.comment { background: #ca8a04; }
.caret.relate { background: #8250df; }
.caret.draft { background: #2f6feb; }
.caret.draft.relate { background: #8250df; }
.caret.flash { background: #ff8c00; }
.gap-line { position: fixed; pointer-events: none; background: #1a7f37; border-radius: 2px; box-shadow: 0 0 0 1px #fff; }
.gap-line.relate { background: #8250df; }
.gap-line.hover, .gap-line.draft { background: #2f6feb; }
.gap-line.draft.relate { background: #8250df; }
.gap-line.flash { background: #ff8c00; }
.arrows { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; overflow: visible; }
.arrows .arrow { fill: none; stroke: #8250df; stroke-width: 2; stroke-linecap: round; opacity: .85; filter: drop-shadow(0 0 1px #fff); }
.arrows .arrow.rubber { stroke-dasharray: 5 5; opacity: 1; }

/* ---- surfaces */
.toolbar, .menu, .popover, .actionbar, .groupbar {
  background: #fff; box-shadow: 0 0 0 1px rgba(15, 23, 42, .08), 0 1px 2px rgba(15, 23, 42, .06), 0 8px 24px rgba(15, 23, 42, .10);
}

/* Toolbar */
.toolbar { position: fixed; right: 20px; bottom: 20px; z-index: 5; display: flex; align-items: center; gap: 2px; padding: 4px; border-radius: 12px; user-select: none; max-width: calc(100vw - 16px); }
.toolbar .grip { cursor: grab; width: 18px; height: 30px; display: flex; align-items: center; justify-content: center; }
.toolbar .grip .dot { width: 8px; height: 8px; border-radius: 50%; background: #d1242f; box-shadow: 0 0 0 3px rgba(209, 36, 47, .15); }
.tools { display: flex; gap: 2px; padding: 2px; border-radius: 9px; background: #f3f4f6; }
.tb { display: inline-flex; align-items: center; gap: 6px; height: 30px; min-width: 30px; justify-content: center; padding: 0 8px; border-radius: 7px; white-space: nowrap; color: #4b5563; }
.tools .tb { height: 28px; }
.tb:hover { background: #f3f4f6; color: #1f2328; }
.tools .tb:hover { background: rgba(255,255,255,.7); }
.tb.on { background: #fff; color: #1f2328; font-weight: 600; box-shadow: 0 1px 2px rgba(15,23,42,.12), 0 0 0 1px rgba(15,23,42,.06); }
.tb.list.on { background: #f3f4f6; }
.cheat .guide { margin-top: 10px; border: 0; background: none; color: #2f6feb; font: inherit; font-size: 12px; cursor: pointer; padding: 0; }
.tb.legacy { display: none; }
.tb.legacy.shown { display: inline-flex; }
.edit-layer { position: fixed; inset: 0; pointer-events: none; z-index: 3; overflow: hidden; }
.edit-caret { position: fixed; width: 2px; background: #1f2328; border-radius: 1px; pointer-events: none; }
.edit-caret.blink { animation: rl-blink 1.05s steps(1) infinite; }
@keyframes rl-blink { 0%, 55% { opacity: 1; } 56%, 100% { opacity: 0; } }
.edit-sel { position: fixed; background: rgba(47, 111, 235, .22); pointer-events: none; }
.edit-ghost { position: fixed; pointer-events: none; }
.edit-ghost.inline { color: #8b949e; white-space: pre; }
.edit-ghost.box { max-width: min(440px, calc(100vw - 16px)); padding: 5px 9px; border-radius: 8px; background: #fff; color: #6b7280; white-space: pre-wrap; box-shadow: 0 0 0 1px rgba(15,23,42,.1), 0 4px 14px rgba(15,23,42,.12); }
.ghost-key { display: inline-block; margin-left: 6px; padding: 0 4px; border-radius: 4px; background: #eef0f3; color: #6b7280; font: 500 10px/15px system-ui, sans-serif; letter-spacing: 0; vertical-align: middle; }
.ghost-box { position: absolute; margin: 0; border-style: solid; border-color: transparent; pointer-events: none; overflow: hidden; white-space: pre-wrap; overflow-wrap: break-word; }
.ghost-box .typed { visibility: hidden; }
.ghost-box .ghost { color: #9ca3af; }
.copilotp { width: 360px; }
.copilotp p { margin: 8px 0; color: #4b5563; }
.copilotp .cwarn { padding: 8px 10px; border-radius: 8px; background: #fff7ed; color: #7c2d12; }
.copilotp .cstatus:empty { display: none; }
.copilotp .err { color: #c21b2b; }
.copilotp .code { font: 600 14px ui-monospace, Menlo, monospace; user-select: text; }
.copilotp a, .copilotp .linkish { color: #2f6feb; text-decoration: underline; padding: 0; }
.ime { position: fixed; left: 0; top: 0; width: 2px; height: 1.2em; padding: 0; margin: 0; border: 0; outline: 0; resize: none; overflow: hidden; opacity: 0; pointer-events: none; font-size: 16px; caret-color: transparent; }
.tb.save-threads { display: none; color: #0e7490; font-weight: 600; }
.tb.save-threads.shown { display: inline-flex; }
.tb.preview.on { background: #dafbe1; color: #1a7f37; font-weight: 600; }
.tb.exit { color: #9ca3af; }
/* Split button (Copy ▴): one control with a main part and a menu part, a hairline between them. */
.split { display: inline-flex; align-items: stretch; border-radius: 7px; }
.split:hover { box-shadow: inset 0 0 0 1px #e5e7eb; }
.split .tb { border-radius: 0; }
.split .tb.copy { border-radius: 7px 0 0 7px; padding-right: 7px; }
.split .tb.copy-more { border-radius: 0 7px 7px 0; min-width: 22px; padding: 0 4px; position: relative; }
.split .tb.copy-more::before { content: ''; position: absolute; left: 0; top: 7px; bottom: 7px; width: 1px; background: #e5e7eb; }
.split:hover .tb.copy-more::before { top: 0; bottom: 0; }
.split .tb.copy-more.open { background: #f3f4f6; color: #1f2328; }
.sep { width: 1px; height: 18px; background: #e5e7eb; margin: 0 4px; }
.count { min-width: 18px; height: 18px; line-height: 18px; text-align: center; background: #1f2328; color: #fff; border-radius: 9px; padding: 0 5px; font-size: 10.5px; font-weight: 600; }
.menu { position: fixed; z-index: 7; border-radius: 10px; padding: 4px; min-width: 210px; }
.menu button { display: block; width: 100%; text-align: left; padding: 6px 10px; border-radius: 6px; }
.menu button:hover { background: #f3f4f6; }
.menu .mhead { padding: 6px 10px 2px; font-size: 10.5px; font-weight: 600; letter-spacing: .05em; text-transform: uppercase; color: #9ca3af; }
.menu .msep { height: 1px; background: #f0f1f3; margin: 4px 6px; }

/* Selection action bar */
.actionbar { position: fixed; z-index: 6; display: flex; gap: 1px; padding: 3px; border-radius: 10px; }
.actionbar button { display: inline-flex; align-items: center; gap: 5px; padding: 5px 9px; border-radius: 7px; color: #374151; }
.actionbar button:hover { background: #f3f4f6; color: #1f2328; }
.actionbar button .ic { color: #6b7280; }

/* Popover */
.popover { position: fixed; z-index: 6; width: 320px; border-radius: 12px; padding: 12px; }
.popover .ptitle { font-weight: 600; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.popover .ptitle .muted { font-weight: 400; font-size: 12px; }
.popover .quote { font-size: 12px; color: #6b7280; border-left: 2px solid #e5e7eb; padding: 1px 0 1px 8px; margin: 6px 0 8px; max-height: 52px; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; }
.popover .field + .field { margin-top: 8px; }
.popover label { display: block; font-size: 11.5px; color: #6b7280; margin: 0 0 3px; }
.popover textarea { width: 100%; min-height: 60px; resize: vertical; padding: 7px 9px; border: 1px solid #e5e7eb; border-radius: 8px; outline: none; background: #fff; transition: border-color .12s, box-shadow .12s; }
.popover textarea::placeholder { color: #9ca3af; }
.popover textarea:focus { border-color: #9ca3af; box-shadow: 0 0 0 3px rgba(15, 23, 42, .05); }
.popover .row { display: flex; align-items: center; gap: 4px; margin-top: 10px; }
.popover .row .tags { margin-right: auto; }
.modes { display: flex; gap: 2px; background: #f3f4f6; border-radius: 8px; padding: 2px; margin: 8px 0 2px; flex-wrap: wrap; }
.mode { flex: 1; padding: 4px 8px; border-radius: 6px; font-size: 12px; color: #4b5563; white-space: nowrap; }
.mode:hover { color: #1f2328; }
.mode.on { background: #fff; color: #1f2328; font-weight: 600; box-shadow: 0 1px 2px rgba(15,23,42,.12); }
.snippets { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.tags { display: flex; gap: 3px; }
.chip { font-size: 11.5px; padding: 2px 8px; border-radius: 999px; color: #4b5563; border: 1px solid #e5e7eb; background: #fff; }
.chip:hover { border-color: #d1d5db; color: #1f2328; }
.chip.tag { padding: 2px 7px; color: #6b7280; }
.chip.tag.on { background: #1f2328; border-color: #1f2328; color: #fff; }
.btn { padding: 6px 12px; border-radius: 8px; background: #f3f4f6; color: #1f2328; }
.btn:hover { background: #e9ebee; }
.btn.ghost { background: none; color: #4b5563; }
.btn.ghost:hover { background: #f3f4f6; color: #1f2328; }
.btn.primary { background: #1f2328; color: #fff; font-weight: 500; }
.btn.primary:hover { background: #000; }
.btn.danger { color: #c21b2b; }
.btn .key { margin-left: 7px; font: 500 10.5px/1 system-ui, sans-serif; opacity: .65; }

/* Drawer */
.drawer { position: fixed; top: 0; right: 0; bottom: 0; width: 360px; z-index: 4; background: #fff; display: flex; flex-direction: column; box-shadow: 0 0 0 1px rgba(15,23,42,.06), -12px 0 32px rgba(15,23,42,.08); transform: translateX(100%); transition: transform .18s ease; }
.drawer.open { transform: none; }
.dhead { display: flex; align-items: center; gap: 8px; padding: 12px 10px 10px 16px; }
.dhead .title { font-weight: 600; font-size: 14px; flex: 1; }
.dhead .title .muted { font-weight: 400; font-size: 13px; }
.exported { font-size: 11px; color: #1a7f37; }
.dbody { flex: 1; overflow: auto; padding: 0 16px 16px; }
.general { width: 100%; min-height: 40px; resize: vertical; padding: 7px 9px; border: 1px solid #e5e7eb; border-radius: 8px; outline: none; margin-bottom: 4px; background: #fafafa; }
.general:focus { background: #fff; border-color: #9ca3af; }
.pagehead { font-size: 11px; color: #9ca3af; margin: 14px 0 4px; overflow-wrap: anywhere; }
.pagehead a { color: #2f6feb; }
.pagehead .path { color: #6b7280; }
.item { display: flex; gap: 10px; padding: 8px 6px; margin: 0 -6px; border-radius: 8px; cursor: pointer; }
.item + .item { box-shadow: 0 -1px 0 #f3f4f6; }
.item:hover { background: #f9fafb; box-shadow: none; }
.item .n { flex: none; min-width: 18px; height: 18px; margin-top: 1px; border-radius: 9px; background: #d1242f; color: #fff; font-weight: 600; font-size: 10px; display: flex; align-items: center; justify-content: center; }
.item .n.comment { background: #ca8a04; }
.item .n.insert { background: #1a7f37; }
.item .n.relate { background: #8250df; }
.item .main { flex: 1; min-width: 0; }
.item .kind { font-size: 11px; color: #9ca3af; }
.item .what { overflow-wrap: anywhere; color: #374151; }
.item .what del { color: #a40e26; }
.item .what ins { color: #1a7f37; text-decoration: none; background: rgba(26,127,55,.08); }
.item .what .arrow { color: #8250df; }
.item .note { margin-top: 2px; color: #1f2328; white-space: pre-wrap; overflow-wrap: anywhere; }
.item .flag { font-size: 11px; color: #b45309; margin-top: 3px; }
.item .acts { display: flex; flex-direction: column; gap: 1px; opacity: 0; transition: opacity .12s; }
.item:hover .acts, .item:focus-within .acts { opacity: 1; }
.item .acts button { padding: 3px; border-radius: 5px; color: #6b7280; }
.item .acts button:hover { background: #e9ebee; color: #1f2328; }
.item .newdot { font-size: 10px; font-weight: 600; color: #2f6feb; margin-left: 6px; }
.item .tagline { display: flex; gap: 4px; margin-top: 4px; }
.pill { font-size: 10.5px; padding: 0 6px; border-radius: 999px; background: #f3f4f6; color: #4b5563; }
.empty { color: #9ca3af; text-align: center; padding: 28px 12px; }
.dfoot { border-top: 1px solid #f0f1f3; padding: 10px 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.dfoot .btn { padding: 6px 10px; font-size: 12.5px; }
.dfoot .btn.ghost { padding: 6px 7px; }
.dfoot .spacer { flex: 1; }
.dfoot .links { flex-basis: 100%; display: flex; gap: 14px; padding: 4px 2px 0; }
.dfoot .links button { font-size: 11.5px; color: #6b7280; padding: 0; }
.dfoot .links button:hover { color: #1f2328; text-decoration: underline; }
.popover.wide { width: 348px; }
.sendp { width: 360px; }
.sendp .modes { margin: 0; }
.sendp .trow { display: flex; gap: 4px; align-items: center; }
.sendp select { flex: 1; min-width: 0; font: inherit; color: #1f2328; padding: 6px 8px; border: 1px solid #e5e7eb; border-radius: 8px; background: #fff; outline: none; }
.sendp select:focus { border-color: #9ca3af; }
.sendp .icon-btn { padding: 4px 8px; font-size: 15px; line-height: 1; }
.sendp .tdetail { font-size: 11.5px; margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
.sendp .check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #4b5563; margin: 6px 0 0; }
.sendp .check input { margin: 0; }
.sendp .status { font-size: 12px; margin-top: 8px; min-height: 0; }
.sendp .status:empty { display: none; }
.sendp .err { color: #c21b2b; }
.sendp .linkish { color: #2f6feb; text-decoration: underline; margin-left: 6px; padding: 0; }

/* Review threads (docs/review-threads.md): teal, apart from review items */
.tbadge { position: fixed; pointer-events: auto; display: inline-flex; align-items: center; gap: 3px; height: 20px; padding: 0 7px 0 6px; border-radius: 999px; font: 600 11.5px/1 system-ui, -apple-system, "Segoe UI", sans-serif; white-space: nowrap; cursor: pointer; user-select: none;
  color: #0e7490; background: #eef8fa; box-shadow: inset 0 0 0 1px rgba(14,116,144,.38), 0 1px 2px rgba(15,23,42,.08); transition: background .12s, color .12s, box-shadow .12s, transform .12s; }
.tbadge .ic { stroke-width: 2; }
.tbadge:hover, .tbadge.on { background: #0e7490; color: #fff; box-shadow: 0 2px 8px rgba(14,116,144,.35); }
.tbadge:hover { transform: translateY(-1px); }
.tbadge.on { box-shadow: 0 0 0 3px rgba(14,116,144,.25), 0 2px 8px rgba(14,116,144,.35); }
.tbadge:focus-visible { outline: 2px solid #0e7490; outline-offset: 2px; }
.tbadge.yours { background: #0e7490; color: #fff; box-shadow: 0 1px 3px rgba(14,116,144,.35); }
.tbadge.yours::after { content: ''; width: 6px; height: 6px; margin-left: 1px; border-radius: 50%; background: #f5a524; box-shadow: 0 0 0 1.5px #fff; }
.tbadge.draft { background: #fff; box-shadow: none; outline: 1.5px dashed #0e7490; outline-offset: -1.5px; }
.tbadge.draft:hover, .tbadge.draft.on { background: #0e7490; }
.tbadge.resolved { color: #6b7280; background: #f3f4f6; box-shadow: inset 0 0 0 1px #d1d5db; }
.threadp { width: 340px; max-height: calc(100vh - 16px); display: flex; flex-direction: column; }
.threadp .ptitle { align-items: center; }
.threadp .ptitle-text { flex: 1; }
.threadp .tclose { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 5px; color: #6b7280; }
.threadp .tclose:hover { background: #f3f4f6; color: #1f2328; }
.threadp .quote { border-left-color: #0e7490; }
.tmsgs { overflow: auto; max-height: 260px; display: flex; flex-direction: column; gap: 8px; margin: 2px 0 8px; }
.tmsg { padding: 6px 8px; border-radius: 8px; background: #f6f8fa; }
.tmsg.human { background: #fff7ed; }
.tmsg.pending { outline: 1px dashed #fdba74; }
.tmeta { display: flex; align-items: baseline; gap: 6px; font-size: 11.5px; color: #6b7280; }
.tmeta b { color: #1f2328; font-weight: 600; }
.tmeta time { margin-left: auto; }
.tacts { margin-left: auto; display: flex; gap: 8px; }
.tacts button { font-size: 11.5px; color: #0e7490; padding: 0; }
.tacts button:hover { text-decoration: underline; }
.ttext { white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 2px; }
.taction { font-size: 11.5px; color: #6b7280; font-style: italic; margin-top: 2px; }
.tflag { font-size: 11.5px; color: #b45309; margin: 0 0 6px; }
.threadp textarea { width: 100%; min-height: 54px; resize: vertical; padding: 7px 9px; border: 1px solid #e5e7eb; border-radius: 8px; outline: none; background: #fff; }
.threadp textarea:focus { border-color: #9ca3af; box-shadow: 0 0 0 3px rgba(15, 23, 42, .05); }
.tstatus { font-size: 12px; color: #c21b2b; margin-top: 6px; }
.tstatus:empty { display: none; }
.threads-sec { margin: 10px 0 4px; }
.threads-sec .pagehead { display: flex; gap: 6px; align-items: baseline; }
.tsave { display: flex; align-items: center; gap: 8px; margin: 4px 0 6px; padding: 5px 5px 5px 10px; border-radius: 8px; background: #eef8fa; color: #0e7490; font-size: 12px; }
.tsave span { flex: 1; }
.tsave .btn { padding: 4px 10px; background: #0e7490; color: #fff; font-size: 12px; }
.tsave .btn:hover { background: #155e75; }
.threads-sec .terr { font-size: 11.5px; color: #b45309; }
.item .n.thread { gap: 2px; padding: 0 6px 0 5px; min-width: 0; height: 18px; border-radius: 999px; color: #0e7490; background: #eef8fa; box-shadow: inset 0 0 0 1px rgba(14,116,144,.38); font-size: 10.5px; }
.item .n.thread .ic { stroke-width: 2; }
.item .n.thread.yours { color: #fff; background: #0e7490; box-shadow: none; }
.item .n.thread.yours::after { content: ''; width: 5px; height: 5px; margin-left: 1px; border-radius: 50%; background: #f5a524; }
.item .n.thread.draft { background: #fff; box-shadow: none; outline: 1.5px dashed #0e7490; outline-offset: -1.5px; }
.item .n.thread.resolved { color: #6b7280; background: #f3f4f6; box-shadow: inset 0 0 0 1px #d1d5db; }
.item.resolved .what { color: #9ca3af; }

.popover.wide .mode { flex: 1 1 auto; padding: 4px 6px; }

/* Toasts, hints, group bar, cheat sheet */
.toasts { position: fixed; left: 50%; bottom: 76px; transform: translateX(-50%); z-index: 8; display: flex; flex-direction: column; gap: 6px; align-items: center; }
.toast { display: flex; align-items: center; gap: 10px; background: #1f2328; color: #fff; padding: 7px 8px 7px 12px; border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.2); max-width: 560px; font-size: 12.5px; }
.toast button { color: #93b4ff; font-weight: 600; padding: 2px 4px; }
.toast button.x { color: #9ca3af; font-weight: 400; }
.status { position: fixed; z-index: 5; right: 20px; bottom: 66px; max-width: 380px; background: #fff; color: #4b5563; font-size: 12px; padding: 7px 10px; border-radius: 10px; pointer-events: none; box-shadow: 0 0 0 1px rgba(15,23,42,.08), 0 4px 14px rgba(15,23,42,.08); }
.groupbar { position: fixed; z-index: 6; display: flex; align-items: center; gap: 6px; padding: 3px 3px 3px 10px; border-radius: 10px; font-size: 12.5px; }
.groupbar button { padding: 4px 9px; border-radius: 7px; }
.groupbar button:first-of-type { background: #1f2328; color: #fff; }
.groupbar button:hover { background: #f3f4f6; }
.groupbar button:first-of-type:hover { background: #000; }
.status kbd, .cheat kbd { font: 11px ui-monospace, Menlo, monospace; background: rgba(127,127,127,.18); border-radius: 4px; padding: 0 4px; }
.cheat { position: fixed; z-index: 9; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 460px; max-width: 92vw; background: #1f2328; color: #fff; border-radius: 14px; padding: 18px 20px; box-shadow: 0 16px 48px rgba(0,0,0,.35); }
.cheat h3 { margin: 0 0 8px; font-size: 14px; }
.cheat table { width: 100%; border-collapse: collapse; font-size: 12px; }
.cheat td { padding: 3px 4px; vertical-align: top; }
.cheat td:first-child { white-space: nowrap; width: 1%; padding-right: 12px; }
.cheat .sec td { color: #9ca3af; padding-top: 10px; text-transform: uppercase; font-size: 10px; letter-spacing: .06em; }

@media (max-width: 860px) {
  .toolbar .lbl { display: none; }
  .toolbar { right: 8px; bottom: 8px; }
  .drawer { width: min(360px, 100vw); }
  .status { right: 8px; left: 8px; max-width: none; bottom: 56px; }
}
`;
