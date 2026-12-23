import { describe, expect, it } from 'vitest';
import { toJSON, toMarkdown } from '../../src/core/export';
import {
  alreadyRecorded, endpointFor, isLoopback, parseThreadResponse, parseThreadsDoc, pendingLine, sortThreads, summarize, threadsMarkdown, waitingOn,
  type PendingThreadAction, type Thread,
} from '../../src/core/threads';
import type { Session } from '../../src/core/types';

const msg = (author: string, kind: 'human' | 'agent', text: string, extra = {}) => ({ author, kind, at: '2026-12-17T21:44:00+08:00', text, ...extra });

const body = {
  format: 'review-threads/1',
  doc: 'static-site-notes',
  title: 'Static site notes',
  writable: true,
  owner: 'Sam',
  agent: { list: 'uv run scripts/writing.py review list static-site-notes' },
  extra: 'ignored',
  threads: [
    { id: 't1', quote: 'a passage', status: 'open', created: '2026-12-17T21:44', messages: [msg('writer', 'agent', 'Unclear?')] },
    { id: 't2', quote: 'another', prefix: 'before ', suffix: ' after', status: 'open', created: '2026-12-17T21:44', messages: [msg('writer', 'agent', 'Q'), msg('Sam', 'human', 'A')] },
    { id: 't3', quote: 'done', status: 'resolved', created: '2026-12-17T21:44', resolved: { author: 'writer', kind: 'agent', at: '2026-12-17T22:00' },
      messages: [msg('writer', 'agent', 'Q'), msg('writer', 'agent', '', { action: 'resolve' })] },
    { id: 'x9', status: 'open', messages: [] },                    // bad id: skipped
    { id: 't4', status: 'open', created: '', messages: [msg('writer', 'agent', 'About the page')] }, // a page thread
  ],
};

describe('parseThreadsDoc', () => {
  it('reads a v1 document and skips malformed threads', () => {
    const r = parseThreadsDoc(body);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.doc.doc).toBe('static-site-notes');
    expect(r.doc.writable).toBe(true);
    expect(r.doc.owner).toBe('Sam');
    expect(r.doc.agent?.list).toContain('review list');
    expect(r.doc.threads.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4']);
    expect(r.doc.threads[1].prefix).toBe('before ');
    expect(r.doc.threads[2].messages[1].action).toBe('resolve');
    expect(r.doc.threads[3].quote).toBeUndefined();
  });

  it('refuses other formats and major versions', () => {
    expect(parseThreadsDoc({ ...body, format: 'review-threads/2' })).toEqual({ ok: false, error: 'threads format not supported (review-threads/2)' });
    expect(parseThreadsDoc({ ...body, format: 'something' }).ok).toBe(false);
    expect(parseThreadsDoc(null).ok).toBe(false);
  });

  it('accepts minor revisions of v1 and treats a missing writable as read-only', () => {
    const { writable: _w, ...rest } = body;
    const r = parseThreadsDoc({ ...rest, format: 'review-threads/1.1' });
    expect(r.ok && r.doc.writable).toBe(false);
  });

  it('treats an unknown author kind as not the person', () => {
    const r = parseThreadsDoc({ ...body, threads: [{ id: 't1', status: 'open', messages: [{ author: 'x', at: 'now', text: 'hi', kind: 'robot' }] }] });
    expect(r.ok && r.doc.threads[0].messages[0].kind).toBe('agent');
  });

  it('reads the thread of a write response', () => {
    expect(parseThreadResponse({ ok: true, thread: body.threads[0], rebuild: true })?.id).toBe('t1');
    expect(parseThreadResponse({ ok: true })).toBeNull();
  });
});

describe('derived state', () => {
  const r = parseThreadsDoc(body);
  const threads = r.ok ? r.doc.threads : [];

  it('waiting on: the other side of the last message', () => {
    expect(waitingOn(threads[0])).toBe('human');
    expect(waitingOn(threads[1])).toBe('agent');
    expect(waitingOn(threads[2])).toBeNull();
    expect(waitingOn({ ...threads[0], waiting: 'agent' } as Thread)).toBe('agent'); // the endpoint's word wins
  });

  it('sorts open threads waiting on the person first, resolved last', () => {
    expect(sortThreads(threads).map((t) => t.id)).toEqual(['t1', 't4', 't2', 't3']);
  });

  it('summarises a document for the export', () => {
    expect(summarize(r.ok ? r.doc : (null as never), 'http://127.0.0.1:8766/p.html')).toEqual({
      doc: 'static-site-notes', url: 'http://127.0.0.1:8766/p.html', open: 3, waitingAgent: 1, waitingHuman: 2,
      agentList: 'uv run scripts/writing.py review list static-site-notes',
    });
  });
});

describe('endpointFor (same origin, loopback only)', () => {
  it('accepts a relative href on a loopback page', () => {
    expect(endpointFor('http://127.0.0.1:8766/posts/a.html', '/__dev/api/review-threads?doc=a')?.href)
      .toBe('http://127.0.0.1:8766/__dev/api/review-threads?doc=a');
    expect(endpointFor('http://localhost:4321/a', 'api#x')?.href).toBe('http://localhost:4321/api');
    expect(endpointFor('http://[::1]:3000/a', '/t')).not.toBeNull();
  });

  it('refuses another origin, a non-loopback site, and nonsense', () => {
    expect(endpointFor('http://127.0.0.1:8766/a', 'http://127.0.0.1:9999/t')).toBeNull();
    expect(endpointFor('http://127.0.0.1:8766/a', 'https://evil.example/t')).toBeNull();
    expect(endpointFor('https://example.com/a', '/t')).toBeNull();
    expect(endpointFor('file:///tmp/a.html', 'x.json')).toBeNull();
    expect(endpointFor('http://127.0.0.1/a', null)).toBeNull();
  });

  it('knows loopback hosts', () => {
    expect(isLoopback(new URL('http://127.0.0.2:1/'))).toBe(true);
    expect(isLoopback(new URL('http://localhost.example.com/'))).toBe(false);
    expect(isLoopback(new URL('http://10.0.0.1/'))).toBe(false);
  });
});

describe('alreadyRecorded', () => {
  const a = (o: Partial<PendingThreadAction>): PendingThreadAction => ({ op: 'add', doc: 'd', at: 'x', ...o });
  const human = { author: 'Sam', kind: 'human' as const, at: 'x' };
  const t: Thread = { id: 't1', quote: 'the old  theme', status: 'open', created: 'x', messages: [{ ...human, text: 'Keep this?' }] };
  it('recognises a draft the site already has', () => {
    expect(alreadyRecorded([t], a({ quote: 'the old theme', text: 'Keep this?' }))).toBe(true);
    expect(alreadyRecorded([t], a({ quote: 'the old theme', text: 'Another point' }))).toBe(false);
    const r = { ...t, messages: [...t.messages, { ...human, text: 'Yes' }] };
    expect(alreadyRecorded([r], a({ op: 'reply', id: 't1', text: 'Yes' }))).toBe(true);
    expect(alreadyRecorded([r], a({ op: 'resolve', id: 't1', text: 'Yes' }))).toBe(false);
  });
  it('an agent saying the same words is not our draft', () => {
    const r: Thread = { ...t, messages: [...t.messages, { author: 'writer', kind: 'agent', at: 'x', text: 'Yes' }] };
    expect(alreadyRecorded([r], a({ op: 'reply', id: 't1', text: 'Yes' }))).toBe(false);
  });
});

describe('export', () => {
  const pending = [
    { op: 'reply' as const, doc: 'static-site-notes', id: 't3', text: 'Say "in seconds"\ninstead.', at: '2026-12-17T22:00:00Z' },
    { op: 'resolve' as const, doc: 'static-site-notes', id: 't5', at: '2026-12-17T22:01:00Z', exportedAt: '2026-12-17T22:02:00Z' },
    { op: 'add' as const, doc: 'static-site-notes', quote: 'the old theme', text: 'Keep this?', at: '2026-12-17T22:03:00Z' },
  ];

  it('writes one line per pending action', () => {
    expect(pendingLine(pending[0])).toBe(`- static-site-notes#t3 — reply: "Say 'in seconds' ↵ instead."`);
    expect(pendingLine({ ...pending[1], error: 'already resolved' })).toContain('(the site did not take it: already resolved)');
    expect(pendingLine(pending[1])).toBe('- static-site-notes#t5 — resolve');
    expect(pendingLine(pending[2])).toBe('- static-site-notes — new thread on "the old theme": "Keep this?"');
  });

  it('points the agent at open threads, and lists pending actions', () => {
    const md = threadsMarkdown([{ doc: 'd', url: 'http://127.0.0.1/p', open: 2, waitingAgent: 1, waitingHuman: 1, agentList: 'tool review list d' }], pending);
    expect(md).toContain('## Review threads');
    expect(md).toContain('- **d** (http://127.0.0.1/p): 2 open, 1 waiting on you, 1 waiting on the reviewer. Read them with `tool review list d`.');
    expect(md).toContain("## Thread replies (apply with the site's review command)");
    expect(threadsMarkdown([{ doc: 'd', url: 'u', open: 0, waitingAgent: 0, waitingHuman: 0 }], [])).toBe('');
  });

  const session: Session = { id: 's1', origin: 'http://127.0.0.1:8766', createdAt: 'x', updatedAt: 'x', items: [], threadActions: pending };
  const threads = [{ doc: 'static-site-notes', url: 'http://127.0.0.1:8766/p', open: 9, waitingAgent: 0, waitingHuman: 9 }];

  it('adds the threads section to the Markdown export, even with no items', () => {
    const md = toMarkdown(session, { now: '2026-12-17T22:10:00Z', threads });
    expect(md).toContain('9 open, 9 waiting on the reviewer');
    expect(md).toContain('static-site-notes#t5 — resolve');
    expect(md).not.toContain('_No items._');
  });

  it('"new only" leaves out actions already exported', () => {
    const md = toMarkdown(session, { now: 'n', only: new Set(), threads });
    expect(md).toContain('static-site-notes#t3 — reply');
    expect(md).not.toContain('#t5');
  });

  it('carries threads in the JSON export', () => {
    const j = JSON.parse(toJSON(session, { now: 'n', threads }));
    expect(j.threads.documents[0].doc).toBe('static-site-notes');
    expect(j.threads.pending).toHaveLength(3);
    expect(JSON.parse(toJSON({ ...session, threadActions: [] }, { now: 'n' })).threads).toBeUndefined();
  });
});
