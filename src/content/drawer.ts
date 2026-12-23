// In-page item list (design §5.6): items grouped by page, edit / delete / jump-to,
// general remarks, export buttons and Clear.

import { humanTarget, quoted } from '../core/describe';
import { groupByPage, itemTitle, pagePath } from '../core/export';
import type { Item, Session } from '../core/types';
import { isNew, isPoint } from '../core/types';
import { h } from './dom';
import { icon } from './icons';
import type { ThreadRow } from './threads';

export interface DrawerHandlers {
  onJump(id: string): void;
  onEdit(id: string): void;
  onDelete(id: string): void;
  onGeneralNote(text: string): void;
  onExport(format: 'md' | 'txt' | 'json', dest: 'copy' | 'download', onlyNew?: boolean): void;
  onClear(): void;
  onClose(): void;
  onThread(id: string): void;
  /** Open a drafted new thread. */
  onDraft(key: string): void;
  /** Write the thread drafts to the site. */
  onSaveThreads(): void;
}

export interface DrawerView {
  session: Session;
  items: Item[];             // already in display order
  currentUrl: string;
  orphaned: Set<string>;
  /** Review threads of this page (docs/review-threads.md), when it has any. */
  threads?: { doc: string; rows: ThreadRow[]; error?: string; /** Drafts Save would write. */ savable: number } | null;
}

function clip(s: string, n = 140) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }

function describe(it: Item): HTMLElement {
  const t = it.target;
  if (it.intent === 'relate') {
    return h('div', { class: 'what' }, humanTarget(t, 50), h('span', { class: 'arrow', text: ' → ' }), it.ref ? humanTarget(it.ref, 50) : '?');
  }
  if (t.kind === 'page') return h('div', { class: 'what muted', text: 'About this page as a whole' });
  if (t.kind !== 'text') return h('div', { class: 'what', text: humanTarget(t, 60) });
  const exact = clip(t.quote.exact, 120);
  switch (it.intent) {
    case 'delete': return h('div', { class: 'what' }, h('del', { text: exact }));
    case 'replace': return h('div', { class: 'what' }, h('del', { text: exact }), ' → ', h('ins', { text: clip(it.newText ?? '', 120) }));
    case 'insert': return h('div', { class: 'what' }, `…${t.quote.prefix.slice(-18)}`, h('ins', { text: '+' + clip(it.newText ?? '', 100) }), `${t.quote.suffix.slice(0, 18)}…`);
    default: return isPoint(t)
      ? h('div', { class: 'what', text: humanTarget(t) })
      : h('div', { class: 'what', text: quoted(exact, 120) });
  }
}


export class Drawer {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private head: HTMLElement;
  private general: HTMLTextAreaElement;
  private clearBtn: HTMLButtonElement;
  private clearArmed = 0;
  private list: HTMLElement;
  private lastSig = '';
  private copyNewBtn!: HTMLButtonElement;

  constructor(private root: ShadowRoot, private hd: DrawerHandlers) {
    this.head = h('div', { class: 'dhead' });
    this.general = h('textarea', { class: 'general', placeholder: 'General remarks for the whole review (optional)…' });
    this.general.addEventListener('input', () => this.hd.onGeneralNote(this.general.value));
    this.list = h('div', { class: 'dlist' });
    // The textarea lives outside the re-rendered list so it never loses focus while typing.
    this.body = h('div', { class: 'dbody' }, this.general, this.list);
    this.clearBtn = h('button', { class: 'btn ghost danger', text: 'Clear', title: 'Remove all items', onclick: () => this.clear() });
    const foot = h('div', { class: 'dfoot' },
      h('button', { class: 'btn primary', 'data-act': 'copy-md', text: 'Copy Markdown', title: 'Copy the review as Markdown (Shift+C)', onclick: () => hd.onExport('md', 'copy') }),
      (this.copyNewBtn = h('button', { class: 'btn', 'data-act': 'copy-new', text: 'Copy new', title: 'Copy only items added or edited since the last export (Shift+N)', onclick: () => hd.onExport('md', 'copy', true) })),
      h('span', { class: 'spacer' }),
      this.clearBtn,
      h('div', { class: 'links' },
        h('button', { 'data-act': 'copy-txt', text: 'Copy text', title: 'Copy as plain text (no Markdown marks)', onclick: () => hd.onExport('txt', 'copy') }),
        h('button', { 'data-act': 'copy-json', text: 'Copy JSON', onclick: () => hd.onExport('json', 'copy') }),
        h('button', { 'data-act': 'dl-md', text: 'Download .md', onclick: () => hd.onExport('md', 'download') }),
        h('button', { 'data-act': 'dl-json', text: 'Download .json', onclick: () => hd.onExport('json', 'download') }),
      ),
    );
    this.el = h('div', { class: 'drawer rl', role: 'complementary', 'aria-label': 'Redline review items' }, this.head, h('div', { class: 'dbody-wrap', style: 'display:contents' }, this.body), foot);
    root.append(this.el);
  }

  get isOpen() { return this.el.classList.contains('open'); }
  /** Left edge of the open list (things placed in the page's right margin must stay left of it). */
  get left(): number { return this.isOpen ? innerWidth - this.el.offsetWidth : innerWidth; } // (where it ends up: it slides in)
  open() { this.el.classList.add('open'); }
  close() { this.el.classList.remove('open'); }

  private clear() {
    if (!this.clearArmed) {
      this.clearBtn.textContent = 'Click again to clear';
      this.clearArmed = window.setTimeout(() => { this.clearArmed = 0; this.clearBtn.textContent = 'Clear'; }, 3000);
      return;
    }
    clearTimeout(this.clearArmed);
    this.clearArmed = 0;
    this.clearBtn.textContent = 'Clear';
    this.hd.onClear();
  }

  render(v: DrawerView) {
    if (this.general.value !== (v.session.generalNote ?? '') && this.root.activeElement !== this.general) {
      this.general.value = v.session.generalNote ?? '';
    }
    // Only rebuild when something visible changed: pages that mutate constantly
    // trigger frequent refreshes, and rebuilding rows under the pointer eats clicks.
    const sig = JSON.stringify([v.threads, v.currentUrl, v.session.exportedAt, [...v.orphaned], v.items.map((i) => [i.id, i.n, i.intent, i.comment, i.commentOn, i.newText, i.page.url, i.relation, i.tags, i.exportedAt, i.updatedAt])]);
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    const n = v.items.length;
    const fresh = v.items.filter(isNew).length + (v.threads?.savable ?? 0);
    this.copyNewBtn.textContent = `Copy new (${fresh})`;
    this.copyNewBtn.disabled = !fresh;
    const exp = v.session.exportedAt ? new Date(v.session.exportedAt) : null;
    this.head.replaceChildren(...[
      h('span', { class: 'title', text: 'Review' }, h('span', { class: 'muted', text: ` ${n} item${n === 1 ? '' : 's'}` })),
      exp ? h('span', { class: 'exported', title: `Last exported ${exp.toLocaleString()}`, text: `✓ Exported ${exp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` }) : null,
      h('button', { class: 'tb', title: 'Collapse list', onclick: () => this.hd.onClose() }, icon('collapse')),
    ].filter((x): x is HTMLElement => !!x));
    const children: Node[] = [];
    if (v.threads) children.push(this.threadsSection(v.threads));
    if (!n) children.push(h('div', { class: 'empty', text: 'Nothing yet. Select text to comment or suggest an edit, or switch to Element to comment on any part of the page.' }));
    for (const g of groupByPage(v.items)) {
      const here = g.url === v.currentUrl;
      children.push(h('div', { class: 'pagehead' },
        here ? h('span', {}, 'This page · ', h('span', { class: 'path', text: pagePath(g.url) })) : h('a', { href: g.url, target: '_blank', text: `${pagePath(g.url)} — ${g.title || 'untitled'}` })));
      for (const it of g.items) {
        const orphan = v.orphaned.has(it.id);
        const jumpable = here && !orphan && it.target.kind !== 'page';
        const row = h('div', { class: 'item', title: jumpable ? 'Jump to item' : '' },
          h('div', { class: 'n ' + (it.intent === 'comment' ? 'comment' : it.intent === 'insert' ? 'insert' : it.intent === 'relate' ? 'relate' : ''), text: String(it.n) }),
          h('div', { class: 'main' },
            h('div', { class: 'kind' }, itemTitle(it).replace(/^\S+\s/, '').replace(/ · .*$/, ''), v.session.exportedAt && isNew(it) ? h('span', { class: 'newdot', text: 'new', title: 'Not in the last export' }) : null),
            describe(it),
            it.comment ? h('div', { class: 'note', text: it.commentOn ? `On “${it.commentOn}”: ${it.comment}` : it.comment }) : null,
            it.tags?.question || it.tags?.priority ? h('div', { class: 'tagline' }, ...[it.tags.question && 'Question', it.tags.priority === 'must' && 'Must', it.tags.priority === 'nice' && 'Nice to have'].filter((x): x is string => !!x).map((x) => h('span', { class: 'pill', text: x }))) : null,
            here && orphan ? h('div', { class: 'flag', text: '⚠ Not found on this page (still exported)' }) : null,
            !here ? h('div', { class: 'flag', text: 'On another page' }) : null,
          ),
          h('div', { class: 'acts' },
            jumpable ? h('button', { title: 'Jump to', onclick: (e: Event) => { e.stopPropagation(); this.hd.onJump(it.id); } }, icon('jump', 14)) : null,
            h('button', { title: 'Edit', onclick: (e: Event) => { e.stopPropagation(); this.hd.onEdit(it.id); } }, icon('edit', 14)),
            h('button', { title: 'Delete', onclick: (e: Event) => { e.stopPropagation(); this.hd.onDelete(it.id); } }, icon('trash', 14)),
          ),
        );
        row.dataset.id = it.id;
        if (jumpable) row.addEventListener('click', () => this.hd.onJump(it.id));
        children.push(row);
      }
    }
    this.list.replaceChildren(...children);
  }

  private threadsSection(t: NonNullable<DrawerView['threads']>): HTMLElement {
    const open = t.rows.filter((r) => r.status === 'open').length;
    const yours = t.rows.filter((r) => r.waiting === 'human').length;
    const sec = h('div', { class: 'threads-sec' },
      h('div', { class: 'pagehead' }, h('span', { text: `Review threads · ${open} open${yours ? ` · ${yours} waiting on you` : ''}` })),
      t.savable ? h('div', { class: 'tsave' },
        h('span', { text: `${t.savable} draft${t.savable === 1 ? '' : 's'}, not on the site yet` }),
        h('button', { class: 'btn', 'data-act': 'save-threads', text: 'Save to the site', title: 'Write the drafts to the site (S). Copy and Send do it too.', onclick: () => this.hd.onSaveThreads() })) : null,
      t.error ? h('div', { class: 'terr', text: t.error }) : null,
      t.rows.length ? null : h('div', { class: 'muted', text: 'No threads yet. Comment on a passage and choose Thread to start one.' }));
    for (const r of t.rows) {
      const cls = r.drafts ? 'draft' : r.status !== 'open' ? 'resolved' : r.waiting === 'human' ? 'yours' : '';
      const row = h('div', { class: `item thread ${cls}`, title: r.id ? 'Open the thread' : r.key ? 'Edit this draft' : 'Goes to the agent with your next Copy or Send' },
        h('div', { class: `n thread ${cls}` }, icon('comment', 11), h('span', { text: r.id ? String(r.n) : '+' })),
        h('div', { class: 'main' },
          h('div', { class: 'kind', text: !r.id ? (r.drafts ? 'New thread · draft' : 'New thread · sent to the agent') : r.drafts ? 'Your answer is a draft' : r.status !== 'open' ? 'Resolved' : r.waiting === 'human' ? 'Waiting on you' : 'Waiting on the agent' }),
          h('div', { class: 'what', text: r.quote ? quoted(clip(r.quote, 120), 120) : 'About the page as a whole' }),
          r.last ? h('div', { class: 'note', text: clip(r.last, 160) }) : null,
          r.drafts && r.error ? h('div', { class: 'flag', text: `Not saved: ${r.error}` }) : null,
          !r.found && r.status === 'open' ? h('div', { class: 'flag', text: '⚠ Not found on this page' }) : null,
        ),
      );
      if (r.id) { row.dataset.thread = r.id; row.addEventListener('click', () => this.hd.onThread(r.id)); }
      else if (r.key) { const key = r.key; row.dataset.draft = key; row.addEventListener('click', () => this.hd.onDraft(key)); }
      sec.append(row);
    }
    return sec;
  }

  rowRect(id: string): DOMRect | null {
    const row = this.list.querySelector<HTMLElement>(`.item[data-id="${id}"]`);
    return row ? row.getBoundingClientRect() : null;
  }
}
