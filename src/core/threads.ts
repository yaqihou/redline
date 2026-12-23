// Review threads (docs/review-threads.md): the data a site serves, and the pure logic Redline
// needs to show and take part in them. The DOM and network side is in content/threads.ts.

export const THREADS_FORMAT = 'review-threads/1';

export type AuthorKind = 'human' | 'agent';

export interface ThreadMessage {
  author: string;
  kind: AuthorKind;
  at: string;
  text: string;
  action?: 'resolve' | 'reopen';
}

export interface Thread {
  id: string;
  /** Absent: a page thread (about the document as a whole). */
  quote?: string;
  prefix?: string;
  suffix?: string;
  status: 'open' | 'resolved';
  created: string;
  resolved?: { author: string; kind: AuthorKind; at: string };
  messages: ThreadMessage[];
  tags?: string[];
  /** Endpoint only (§4.2): whether the passage is still found in the source. */
  anchored?: boolean;
  /** Endpoint only (§4.2): whose turn it is on an open thread. */
  waiting?: AuthorKind;
}

export interface ThreadsDoc {
  format: string;
  doc: string;
  title?: string;
  writable: boolean;
  owner?: string;
  agent?: { list?: string; help?: string };
  threads: Thread[];
}

/**
 * A reply, resolve, reopen or new thread made in Redline and not written to the site yet: a draft
 * until the person saves, copies or sends (§6.2), or for good when the endpoint can't take it (§6.3).
 */
export interface PendingThreadAction {
  op: 'add' | 'reply' | 'resolve' | 'reopen';
  /** Names the draft in the UI (absent in reviews saved before 0.8). */
  key?: string;
  /** Where to write it: the endpoint the page named. Absent when the site is read-only. */
  endpoint?: string;
  /** The page it was made on (for the export's pointer to its threads). */
  page?: string;
  tags?: string[];
  /** Why the site didn't take it, at the last attempt. */
  error?: string;
  doc: string;
  id?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  text?: string;
  at: string;
  /** Last time it went out in an export or a send. */
  exportedAt?: string;
}

/** Not handed over yet, neither to the site nor to the agent as text. */
export const isDraft = (a: PendingThreadAction) => !a.exportedAt;

const norm = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * Whether the site already has this draft: it was written, but the page went away before Redline
 * could note it. Writing it again would post the same words twice.
 */
export function alreadyRecorded(threads: Thread[], a: PendingThreadAction): boolean {
  if (a.op === 'add') {
    return threads.some((t) => t.status === 'open' && norm(t.quote) === norm(a.quote) && t.messages[0]?.kind === 'human' && norm(t.messages[0].text) === norm(a.text));
  }
  const t = threads.find((x) => x.id === a.id);
  const last = t?.messages[t.messages.length - 1];
  if (!t || !last || last.kind !== 'human' || norm(last.text) !== norm(a.text)) return false;
  return a.op === 'reply' ? !last.action : last.action === a.op;
}

export const isThreadId = (s: unknown): s is string => typeof s === 'string' && /^t[1-9]\d*$/.test(s);

/** "t3" → "3". */
export const threadNumber = (id: string) => id.replace(/^t/, '');

/** Whose turn it is on an open thread: the other side of the last message (§2.4). */
export function waitingOn(t: Thread): AuthorKind | null {
  if (t.status !== 'open') return null;
  if (t.waiting === 'human' || t.waiting === 'agent') return t.waiting;
  const last = t.messages[t.messages.length - 1];
  if (!last) return 'agent';
  return last.kind === 'human' ? 'agent' : 'human';
}

function str(v: unknown): v is string { return typeof v === 'string'; }

function parseMessage(m: unknown): ThreadMessage | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  if (!str(o.author) || !str(o.at)) return null;
  const msg: ThreadMessage = {
    author: o.author,
    kind: o.kind === 'human' ? 'human' : 'agent', // unknown: not the person
    at: o.at,
    text: str(o.text) ? o.text : '',
  };
  if (o.action === 'resolve' || o.action === 'reopen') msg.action = o.action;
  return msg;
}

function parseThread(t: unknown): Thread | null {
  if (!t || typeof t !== 'object') return null;
  const o = t as Record<string, unknown>;
  if (!isThreadId(o.id) || (o.status !== 'open' && o.status !== 'resolved') || !Array.isArray(o.messages)) return null;
  const messages = o.messages.map(parseMessage).filter((m): m is ThreadMessage => !!m);
  const th: Thread = { id: o.id, status: o.status, created: str(o.created) ? o.created : '', messages };
  if (str(o.quote) && o.quote.trim()) th.quote = o.quote;
  if (str(o.prefix)) th.prefix = o.prefix;
  if (str(o.suffix)) th.suffix = o.suffix;
  if (o.resolved && typeof o.resolved === 'object') {
    const r = o.resolved as Record<string, unknown>;
    if (str(r.author) && str(r.at)) th.resolved = { author: r.author, kind: r.kind === 'human' ? 'human' : 'agent', at: r.at };
  }
  if (Array.isArray(o.tags)) th.tags = o.tags.filter(str);
  if (typeof o.anchored === 'boolean') th.anchored = o.anchored;
  if (o.waiting === 'human' || o.waiting === 'agent') th.waiting = o.waiting;
  return th;
}

/** Read an endpoint's GET response (§4.2). Unknown fields are ignored; a malformed thread is skipped. */
export function parseThreadsDoc(json: unknown): { ok: true; doc: ThreadsDoc } | { ok: false; error: string } {
  if (!json || typeof json !== 'object') return { ok: false, error: 'not a threads document' };
  const o = json as Record<string, unknown>;
  if (!str(o.format) || !o.format.startsWith('review-threads/')) return { ok: false, error: 'not a threads document' };
  if (o.format.split('/')[1]?.split('.')[0] !== '1') return { ok: false, error: `threads format not supported (${o.format})` };
  if (!str(o.doc) || !Array.isArray(o.threads)) return { ok: false, error: 'threads document without doc or threads' };
  const doc: ThreadsDoc = {
    format: o.format,
    doc: o.doc,
    writable: o.writable === true,
    threads: o.threads.map(parseThread).filter((t): t is Thread => !!t),
  };
  if (str(o.title)) doc.title = o.title;
  if (str(o.owner)) doc.owner = o.owner;
  if (o.agent && typeof o.agent === 'object') {
    const a = o.agent as Record<string, unknown>;
    doc.agent = {};
    if (str(a.list)) doc.agent.list = a.list;
    if (str(a.help)) doc.agent.help = a.help;
  }
  return { ok: true, doc };
}

/** One thread from a write response (§4.3). */
export function parseThreadResponse(json: unknown): Thread | null {
  if (!json || typeof json !== 'object') return null;
  return parseThread((json as Record<string, unknown>).thread);
}

/** Loopback origins Redline talks to by default (§6.2). */
export function isLoopback(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return url.protocol === 'http:' || url.protocol === 'https:'
    ? host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host)
    : false;
}

/**
 * The endpoint named by a page's `<link rel="review-threads">`, if Redline may use it: same
 * origin as the page, and a loopback address (§4.1, §6.2). Null otherwise.
 */
export function endpointFor(pageUrl: string, href: string | null | undefined): URL | null {
  if (!href) return null;
  try {
    const page = new URL(pageUrl);
    const url = new URL(href, page);
    if (url.origin !== page.origin || !isLoopback(url)) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

/** Open threads first, those waiting on the person first, then by number. */
export function sortThreads(threads: Thread[]): Thread[] {
  const rank = (t: Thread) => (t.status !== 'open' ? 2 : waitingOn(t) === 'human' ? 0 : 1);
  return [...threads].sort((a, b) => rank(a) - rank(b) || Number(threadNumber(a.id)) - Number(threadNumber(b.id)));
}

export interface ThreadsSummary {
  doc: string;
  url: string;
  open: number;
  waitingAgent: number;
  waitingHuman: number;
  agentList?: string;
}

export function summarize(d: ThreadsDoc, url: string): ThreadsSummary {
  const open = d.threads.filter((t) => t.status === 'open');
  return {
    doc: d.doc,
    url,
    open: open.length,
    waitingAgent: open.filter((t) => waitingOn(t) === 'agent').length,
    waitingHuman: open.filter((t) => waitingOn(t) === 'human').length,
    agentList: d.agent?.list,
  };
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ↵ ').trim();
const q = (s: string) => `"${oneLine(s).replace(/"/g, "'")}"`;

/** A pending action as one Markdown list line (§6.3). */
export function pendingLine(a: PendingThreadAction): string {
  const line = actionLine(a);
  return a.error ? `${line} (the site did not take it: ${oneLine(a.error)})` : line;
}

function actionLine(a: PendingThreadAction): string {
  const where = a.id ? `${a.doc}#${a.id}` : a.doc;
  switch (a.op) {
    case 'add': return `- ${where} — new thread on ${q(a.quote ?? '')}${a.tags?.length ? ` [${a.tags.join(', ')}]` : ''}: ${q(a.text ?? '')}`;
    case 'reply': return `- ${where} — reply: ${q(a.text ?? '')}`;
    case 'resolve': return `- ${where} — resolve${a.text?.trim() ? ` with: ${q(a.text)}` : ''}`;
    case 'reopen': return `- ${where} — reopen${a.text?.trim() ? ` with: ${q(a.text)}` : ''}`;
  }
}

/**
 * The export's Threads section (§6.2, §6.3): a pointer to the threads waiting on the agent (their
 * contents stay with the site), and the person's thread actions the site hasn't recorded yet.
 */
export function threadsMarkdown(summaries: ThreadsSummary[], pending: PendingThreadAction[]): string {
  const lines: string[] = [];
  const shown = summaries.filter((s) => s.open);
  if (shown.length) {
    lines.push('## Review threads', '');
    for (const s of shown) {
      const parts = [`${s.open} open`, s.waitingAgent ? `${s.waitingAgent} waiting on you` : '', s.waitingHuman ? `${s.waitingHuman} waiting on the reviewer` : ''].filter(Boolean);
      lines.push(`- **${s.doc}** (${s.url}): ${parts.join(', ')}.${s.agentList ? ` Read them with \`${s.agentList}\`.` : ''}`);
    }
    lines.push('', 'Answer a thread in the thread (reply, or resolve once done), not in the page text.', '');
  }
  if (pending.length) {
    lines.push('## Thread replies (apply with the site\'s review command)', '',
      'Made in the browser while the site could not record them. Write them as the reviewer (the human owner).', '');
    for (const a of pending) lines.push(pendingLine(a));
    lines.push('');
  }
  return lines.join('\n');
}
