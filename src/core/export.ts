// Markdown + JSON exporters (design §7, §13). Pure: given a session snapshot, return text.

import { stylesInline } from './styles';
import { asciiForm } from './text-quote';
import { threadsMarkdown, type PendingThreadAction, type ThreadsSummary } from './threads';
import type { ElementRef, ElementTarget, Item, Relation, Session, Target } from './types';
import { formatWords, INTENT_ICON, isPoint, RELATION_LABEL, type Format } from './types';

export interface ExportOptions {
  /** ISO timestamp of this export. */
  now: string;
  /** Item ids in the order to list them (document order on the live page). Missing ids keep their `n` order after. */
  order?: string[];
  /** Ids of items that could not be re-anchored on the live page. */
  orphaned?: Set<string>;
  /** Export only these items (e.g. new / changed since the last export). */
  only?: Set<string>;
  /** Review threads on the pages of this review (docs/review-threads.md §6.2): a pointer for the agent. */
  threads?: ThreadsSummary[];
}

/** The person's thread actions to include: all, or with `only`, those not exported yet. */
export function pendingFor(session: Session, opts: ExportOptions): PendingThreadAction[] {
  const all = session.threadActions ?? [];
  return opts.only ? all.filter((a) => !a.exportedAt) : all;
}

export const JSON_EXPORT_VERSION = 2;

export function orderItems(items: Item[], order?: string[]): Item[] {
  const rank = new Map((order ?? []).map((id, i) => [id, i]));
  return [...items].sort((a, b) => {
    // Page notes lead their page.
    const pa = a.target.kind === 'page' ? 0 : 1, pb = b.target.kind === 'page' ? 0 : 1;
    if (pa !== pb && a.page.url === b.page.url) return pa - pb;
    const ra = rank.get(a.id) ?? Infinity;
    const rb = rank.get(b.id) ?? Infinity;
    return ra !== rb ? ra - rb : a.n - b.n;
  });
}

/** Group items by page URL, pages in order of their first item. */
export function groupByPage(items: Item[]): Array<{ url: string; title: string; items: Item[] }> {
  const groups = new Map<string, { url: string; title: string; items: Item[] }>();
  for (const it of items) {
    let g = groups.get(it.page.url);
    if (!g) groups.set(it.page.url, (g = { url: it.page.url, title: it.page.title, items: [] }));
    g.items.push(it);
  }
  return [...groups.values()];
}

export function hostOf(origin: string): string {
  try {
    const u = new URL(origin);
    return u.host || (u.protocol === 'file:' ? 'file' : u.protocol.replace(':', ''));
  } catch {
    return origin || 'page';
  }
}

export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return (u.pathname || '/') + u.search + u.hash;
  } catch {
    return url;
  }
}

const q = (s: string) => `"${s}"`;
/** Proposed text on one line: paragraph breaks as ¶, line breaks as ↵ (explained by breaksLine). */
const qText = (s: string) => q(s.replace(/\n\n/g, '¶').replace(/\n/g, '↵'));
function formatPhrase(f: Format): string {
  const { make, remove } = formatWords(f);
  return [make.length ? `make ${make.join(' + ')}` : '', remove.length ? `remove ${remove.join(' + ')}` : ''].filter(Boolean).join(', ') || 'no change';
}
const formatLines = (f: Format | undefined, label: string) => {
  if (!f) return [];
  const { make, remove } = formatWords(f);
  const out: string[] = [];
  if (make.length) out.push(`- **${label}:** ${make.join(', ')}`);
  if (remove.length) out.push(`- **${label === 'Make' ? 'Remove' : label + ' (remove)'}:** ${remove.join(', ')}`);
  return out;
};
const breaksLine = (s?: string) => (s && s.includes('\n') ? ['- **Breaks:** ¶ = start a new paragraph here, ↵ = line break'] : []);

function code(s: string): string {
  return s.includes('`') ? `\`\` ${s} \`\`` : `\`${s}\``;
}

const context = (prefix: string, mid: string, suffix: string) => `…${prefix}⟦${mid}⟧${suffix}…`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function elRef(r: ElementRef): string {
  return `${code(r.selector)} (${r.tag}${r.textSnippet ? `, ${q(clip(r.textSnippet, 80))}` : ''})`;
}

const inEl = (sel?: string) => (sel && sel !== 'body' ? ` (in ${code(sel)})` : '');

const REQUEST: Record<Relation, string> = {
  move: 'Move **From** to the **To** position.',
  swap: 'Swap **From** and **To**.',
  'match-style': 'Restyle **From** to match **To**.',
  link: 'Make **From** a link to **To**.',
  'same-as': 'Make **From** consistent with **To** (see comment).',
};

/** One-line description of any target, used for relation endpoints. */
export function describeTarget(t: Target): string {
  switch (t.kind) {
    case 'element': return `element ${elRef(t)}`;
    case 'page': return 'the page as a whole';
    case 'group': return `${t.elements.length} elements: ${t.elements.map((e) => code(e.selector)).join(', ')}`;
    case 'gap': {
      const parts = [`gap inside ${code(t.parent.selector)}`];
      parts.push(t.prev ? `after ${elRef(t.prev)}` : 'at the start');
      parts.push(t.next ? `before ${elRef(t.next)}` : 'at the end');
      return parts.join(', ');
    }
    case 'text':
      return t.quote.exact
        ? `text ${q(t.quote.exact)} in ${context(t.quote.prefix, t.quote.exact, t.quote.suffix)}${inEl(t.containerSelector)}`
        : `point ${context(t.quote.prefix, '‸', t.quote.suffix)}${inEl(t.containerSelector)}`;
  }
}

function tagSuffix(it: Item): string {
  const s: string[] = [];
  if (it.tags?.question) s.push('❓ Question');
  if (it.tags?.priority === 'must') s.push('‼ Must');
  if (it.tags?.priority === 'nice') s.push('Nice to have');
  return s.length ? ' · ' + s.join(' · ') : '';
}

export function itemTitle(it: Item): string {
  const icon = INTENT_ICON[it.intent];
  const t = it.target;
  if (it.intent === 'relate') return `${icon} ${RELATION_LABEL[it.relation ?? 'move']}`;
  if (t.kind === 'element') return `${icon} Element comment`;
  if (t.kind === 'page') return `${icon} Page note`;
  if (t.kind === 'group') return `${icon} Comment on ${t.elements.length} elements`;
  if (t.kind === 'gap') return `${icon} Insert here`;
  if (it.format && it.intent === 'comment') return `𝐁 Format: ${formatPhrase(it.format)}`;
  if (it.link) return `🔗 ${!it.link.from ? 'Add link' : !it.link.to ? 'Remove link' : 'Change link'}`;
  if (it.paragraph === 'join') return `${icon} Join paragraphs`;
  switch (it.intent) {
    case 'comment': return isPoint(t) ? `${icon} Comment at point` : `${icon} Text comment`;
    case 'delete': return `${icon} Delete text`;
    case 'replace': return `${icon} Replace text`;
    case 'insert': return `${icon} Insert text`;
  }
}

function styleLine(label: string, t: Target | undefined): string[] {
  return t?.kind === 'element' && t.styles ? [`- **${label}:** ${stylesInline(t.styles)}`] : [];
}

function elementLines(t: ElementTarget): string[] {
  return [`- **Target:** ${elRef(t)}`];
}

function itemMarkdown(it: Item, orphaned: boolean): string[] {
  const L: string[] = [`### ${it.n}. ${itemTitle(it)}${tagSuffix(it)}`];
  const t = it.target;
  const comment = () => {
    if (!it.comment) return;
    const on = it.commentOn && (it.intent === 'insert' || it.intent === 'replace') ? it.commentOn : '';
    L.push(on ? `- **Comment on ${q(on)} (in the new text):** ${it.comment}` : `- **Comment:** ${it.comment}`);
  };
  const heading = (h?: string) => { if (h) L.push(`- **Under heading:** ${h}`); };
  const env = () => { const [w, h] = it.env.viewport; L.push(`- **Env:** ${w}×${h} @${it.env.dpr}x, ${it.env.colorScheme}`); };

  if (it.intent === 'relate') {
    L.push(`- **Request:** ${REQUEST[it.relation ?? 'move']}`);
    L.push(`- **From:** ${describeTarget(t)}`);
    L.push(`- **To:** ${it.ref ? describeTarget(it.ref) : '(missing)'}`);
    comment();
    if (it.relation === 'match-style' || it.relation === 'same-as') {
      L.push(...styleLine('From styles', t), ...styleLine('To styles', it.ref));
    }
    heading(t.kind === 'element' || t.kind === 'text' || t.kind === 'gap' ? t.nearestHeading : undefined);
  } else if (t.kind === 'page') {
    comment();
    env();
  } else if (t.kind === 'element') {
    L.push(...elementLines(t));
    comment();
    heading(t.nearestHeading);
    L.push(...styleLine('Styles', t));
    L.push(`- **XPath:** ${code(t.xpath)}`);
    env();
  } else if (t.kind === 'group') {
    L.push('- **Targets:**');
    for (const e of t.elements) L.push(`  - ${elRef(e)}`);
    comment();
    heading(t.elements[0]?.nearestHeading);
    env();
  } else if (t.kind === 'gap') {
    L.push(`- **Where:** inside ${elRef(t.parent)}`);
    L.push(`- **After:** ${t.prev ? elRef(t.prev) : '(start of the container)'}`);
    L.push(`- **Before:** ${t.next ? elRef(t.next) : '(end of the container)'}`);
    if (it.comment) L.push(`- **Request:** ${it.comment}`);
    heading(t.nearestHeading);
  } else {
    const { exact, prefix, suffix } = t.quote;
    if (it.format && it.intent === 'comment') {
      L.push(`- **Text:** ${q(exact)}`, ...formatLines(it.format, 'Make'));
    } else if (it.link) {
      L.push(`- **Link text:** ${q(exact)}`);
      if (!it.link.from) L.push(`- **Make it a link to:** ${it.link.to}`);
      else if (!it.link.to) L.push(`- **Remove the link** (keep the text). It points to: ${it.link.from}`);
      else L.push(`- **Old address:** ${it.link.from}`, `- **New address:** ${it.link.to}`);
    } else if (it.paragraph === 'join') {
      L.push('- **Request:** remove the paragraph break here, so this paragraph continues the previous one');
    } else switch (it.intent) {
      case 'replace': L.push(`- **Old:** ${q(exact)}`, `- **New:** ${qText(it.newText ?? '')}`, ...breaksLine(it.newText), ...formatLines(it.format, 'Format the new text')); break;
      case 'delete': L.push(`- **Text:** ${q(exact)}`); break;
      case 'insert': L.push(`- **Insert:** ${qText(it.newText ?? '')}`, ...breaksLine(it.newText), ...formatLines(it.format, 'Format the new text')); break;
      case 'comment': if (exact) L.push(`- **Text:** ${q(exact)}`); break;
    }
    if (exact && asciiForm(exact) !== exact) L.push(`- **ASCII form:** ${q(asciiForm(exact))}`);
    comment();
    L.push(exact ? `- **Context:** ${context(prefix, exact, suffix)}` : `- **At:** ${context(prefix, '‸', suffix)}`);
    if (t.containerSelector && t.containerSelector !== 'body') L.push(`- **In element:** ${code(t.containerSelector)}${t.containerTag ? ` (${t.containerTag})` : ''}`);
    heading(t.nearestHeading);
  }
  if (orphaned) L.push(`- **Note:** could not be re-located on the page when exported; the anchors above are as captured.`);
  return L;
}

export const PREAMBLE = [
  'Review notes captured with Redline on {date}.',
  'Text items quote the rendered text exactly (whitespace collapsed); search the sources for the quote',
  '(markup may differ). Element items give a CSS selector on the live page.',
  'Apply text edits verbatim; treat comments as requests. Items marked ❓ are questions: answer them',
  'instead of changing code. ⤳ items relate two targets (From → To).',
];

export function toMarkdown(session: Session, opts: ExportOptions): string {
  const all = orderItems(session.items, opts.order);
  const items = opts.only ? all.filter((i) => opts.only!.has(i.id)) : all;
  const pages = groupByPage(items);
  const host = hostOf(session.origin);
  const out: string[] = [];
  const count = opts.only
    ? `${plural(items.length, 'new or changed item')} of ${session.items.length}`
    : plural(items.length, 'item');
  out.push(`# Redline review — ${host} (${plural(pages.length, 'page')}, ${count})`);
  out.push('');
  const date = opts.now.slice(0, 10);
  for (const line of PREAMBLE) out.push(`> ${line.replace('{date}', date)}`);
  if (opts.only) out.push('> Only items added or edited since the previous export are listed; earlier ones were sent before.');
  out.push('');
  if (session.generalNote?.trim() && !opts.only) {
    out.push(`**General remarks:** ${session.generalNote.trim()}`, '');
  }
  const questions = items.filter((i) => i.tags?.question).map((i) => `#${i.n}`);
  const musts = items.filter((i) => i.tags?.priority === 'must').map((i) => `#${i.n}`);
  if (questions.length) out.push(`**Questions for you:** ${questions.join(', ')}`);
  if (musts.length) out.push(`**Must fix:** ${musts.join(', ')}`);
  if (questions.length || musts.length) out.push('');
  const threads = threadsMarkdown(opts.threads ?? [], pendingFor(session, opts));
  if (threads) out.push(threads);
  for (const p of pages) {
    out.push(`## Page: ${pagePath(p.url)} — ${q(p.title || 'untitled')}`, '');
    for (const it of p.items) out.push(...itemMarkdown(it, opts.orphaned?.has(it.id) ?? false), '');
  }
  if (!items.length && !threads) out.push(opts.only ? '_Nothing new since the last export._' : '_No items._', '');
  return out.join('\n').replace(/\n+$/, '\n');
}

/**
 * The Markdown export as plain text, for places that show Markdown syntax literally (an email,
 * a chat, a ticket): headings, bold, quotes and code marks go, the structure (lines, "- " lists) stays.
 */
export function toPlainText(session: Session, opts: ExportOptions): string {
  return markdownToPlain(toMarkdown(session, opts));
}

export function markdownToPlain(md: string): string {
  const out: string[] = [];
  let fence = false;
  for (const line of md.split('\n')) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    if (fence) { out.push(line); continue; }
    let l = line;
    const hm = /^(#{1,6})\s+(.*)$/.exec(l);
    if (hm) l = hm[2];
    l = l.replace(/^>\s?/, '');
    l = l.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1');
    l = l.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, '$1$2');
    l = l.replace(/``\s(.+?)\s``/g, '$1').replace(/`([^`]+)`/g, '$1');
    l = l.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
    out.push(l);
  }
  return out.join('\n');
}

export function toJSON(session: Session, opts: ExportOptions): string {
  const all = orderItems(session.items, opts.order);
  const items = (opts.only ? all.filter((i) => opts.only!.has(i.id)) : all).map((it) =>
    opts.orphaned?.has(it.id) ? { ...it, orphaned: true } : it,
  );
  const pages = groupByPage(items).map((p) => ({ url: p.url, title: p.title }));
  const doc = {
    version: JSON_EXPORT_VERSION,
    tool: 'redline',
    exportedAt: opts.now,
    subset: opts.only ? 'new-or-changed' : undefined,
    session: {
      id: session.id,
      origin: session.origin,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      itemCount: session.items.length,
      generalNote: session.generalNote || undefined,
    },
    pages,
    items,
    threads: opts.threads?.length || pendingFor(session, opts).length
      ? { documents: opts.threads ?? [], pending: pendingFor(session, opts) }
      : undefined,
  };
  return JSON.stringify(doc, null, 2) + '\n';
}

export function exportFilename(origin: string, ext: 'md' | 'json' | 'txt', now: Date, suffix = ''): string {
  const host = hostOf(origin).replace(/[^a-zA-Z0-9.-]+/g, '-');
  const p = (n: number) => String(n).padStart(2, '0');
  const ts = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `redline-${host}-${ts}${suffix}.${ext}`;
}
