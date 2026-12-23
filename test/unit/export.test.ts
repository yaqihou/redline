import { describe, expect, it } from 'vitest';
import { exportFilename, groupByPage, markdownToPlain, orderItems, toJSON, toMarkdown, toPlainText } from '../../src/core/export';
import type { Item, Session } from '../../src/core/types';

const env = { viewport: [1440, 900] as [number, number], dpr: 2, scrollY: 0, colorScheme: 'light' as const };
const page = { url: 'http://localhost:4321/blog/astro-migration', title: 'Why I moved to Astro' };
const base = { env, createdAt: '2026-12-09T10:00:00.000Z', status: 'open' as const, page };

const items: Item[] = [
  {
    ...base, id: 'r1', n: 1, intent: 'replace', newText: 'which helped a lot',
    target: {
      kind: 'text', containerSelector: 'article > p:nth-of-type(2)', nearestHeading: '## Build speed',
      quote: { exact: 'which was absolutely a game changer', prefix: 'build times dropped to 4s, ', suffix: ' for my workflow' },
      position: { start: 120, end: 155 },
    },
  },
  {
    ...base, id: 'r2', n: 2, intent: 'delete',
    target: { kind: 'text', containerSelector: 'p', quote: { exact: 'As everyone knows, ', prefix: 'in 2024. ', suffix: 'static sites are' } },
  },
  {
    ...base, id: 'r3', n: 3, intent: 'comment', comment: 'Fade-in is too slow; make it ~300ms.',
    target: {
      kind: 'element', selector: 'h1.hero-title', xpath: '/html/body/main/h1', tag: 'h1',
      textSnippet: 'Why I moved to Astro', attrs: {}, bbox: { x: 0, y: 0, w: 100, h: 40 },
    },
  },
  {
    ...base, id: 'r4', n: 4, intent: 'insert', newText: 'really ',
    page: { url: 'http://localhost:4321/blog/second', title: 'Second' },
    target: { kind: 'text', containerSelector: 'p', quote: { exact: '', prefix: 'it is ', suffix: 'fast' } },
  },
  {
    ...base, id: 'r5', n: 5, intent: 'comment', comment: 'Source?',
    target: { kind: 'text', containerSelector: 'p', quote: { exact: '“90% faster”', prefix: 'claims ', suffix: ' builds' } },
  },
];

const session: Session = {
  id: 's1', origin: 'http://localhost:4321', createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:05:00.000Z',
  generalNote: 'Tone is too formal.', items,
};

describe('orderItems / groupByPage', () => {
  it('sorts by the given document order, unknown ids last by n', () => {
    expect(orderItems(items, ['r3', 'r1']).map((i) => i.id)).toEqual(['r3', 'r1', 'r2', 'r4', 'r5']);
  });
  it('groups by page in order of first appearance', () => {
    const g = groupByPage(orderItems(items));
    expect(g.map((p) => [p.title, p.items.length])).toEqual([['Why I moved to Astro', 4], ['Second', 1]]);
  });
});

describe('toMarkdown', () => {
  const md = toMarkdown(session, { now: '2026-12-09T10:15:00.000Z', orphaned: new Set(['r5']) });

  it('has the header, preamble and general remarks', () => {
    expect(md).toMatch(/^# Redline review — localhost:4321 \(2 pages, 5 items\)\n/);
    expect(md).toContain('> Review notes captured with Redline on 2026-12-09.');
    expect(md).toContain('**General remarks:** Tone is too formal.');
    expect(md).toContain('## Page: /blog/astro-migration — "Why I moved to Astro"');
    expect(md).toContain('## Page: /blog/second — "Second"');
  });

  it('renders each intent', () => {
    expect(md).toContain([
      '### 1. ✎ Replace text',
      '- **Old:** "which was absolutely a game changer"',
      '- **New:** "which helped a lot"',
      '- **Context:** …build times dropped to 4s, ⟦which was absolutely a game changer⟧ for my workflow…',
      '- **In element:** `article > p:nth-of-type(2)`',
      '- **Under heading:** ## Build speed',
    ].join('\n'));
    expect(md).toContain('### 2. ⌫ Delete text\n- **Text:** "As everyone knows, "\n- **Context:** …in 2024. ⟦As everyone knows, ⟧static sites are…');
    expect(md).toContain('### 3. 💬 Element comment\n- **Target:** `h1.hero-title` (h1, "Why I moved to Astro")\n- **Comment:** Fade-in is too slow; make it ~300ms.');
    expect(md).toContain('- **Env:** 1440×900 @2x, light');
    expect(md).toContain('### 4. ⁺ Insert text\n- **Insert:** "really "\n- **At:** …it is ⟦‸⟧fast…');
  });

  it('adds ASCII forms and orphan notes', () => {
    expect(md).toContain('- **ASCII form:** ""90% faster""');
    expect(md).toMatch(/### 5\.[^#]*\*\*Note:\*\* could not be re-located/);
  });

  it('handles an empty session', () => {
    const e = toMarkdown({ ...session, items: [], generalNote: undefined }, { now: '2026-12-09T10:15:00.000Z' });
    expect(e).toContain('(0 pages, 0 items)');
    expect(e).toContain('_No items._');
  });
});

describe('toPlainText', () => {
  it('drops Markdown marks and keeps the structure', () => {
    const txt = toPlainText(session, { now: '2026-12-09T10:15:00.000Z' });
    expect(txt).not.toMatch(/\*\*|^#|^> |`/m);
    expect(txt.split('\n')[0]).toMatch(/^Redline review — /);
    expect(txt).toMatch(/^- Comment: /m);
  });
  it('converts inline marks, links and quotes', () => {
    expect(markdownToPlain('## Page: /a\n> quoted **bold** `code` [x](http://y) _em_')).toBe('Page: /a\nquoted bold code x (http://y) em');
    expect(markdownToPlain('```bash\n# a comment, not a heading\n```')).toBe('# a comment, not a heading');
  });
});

describe('toJSON', () => {
  it('is parseable, versioned and complete', () => {
    const j = JSON.parse(toJSON(session, { now: '2026-12-09T10:15:00.000Z', order: ['r2', 'r1'], orphaned: new Set(['r5']) }));
    expect(j.version).toBe(2);
    expect(j.tool).toBe('redline');
    expect(j.session.origin).toBe('http://localhost:4321');
    expect(j.session.generalNote).toBe('Tone is too formal.');
    expect(j.pages).toHaveLength(2);
    expect(j.items.map((i: Item) => i.id)).toEqual(['r2', 'r1', 'r3', 'r4', 'r5']);
    expect(j.items[4].orphaned).toBe(true);
    expect(j.items[0].orphaned).toBeUndefined();
    expect(j.items[1].target.quote.exact).toBe('which was absolutely a game changer');
  });
});

describe('exportFilename', () => {
  it('uses host and a local timestamp', () => {
    expect(exportFilename('http://localhost:4321', 'md', new Date(2026, 11, 9, 10, 5, 7))).toBe('redline-localhost-4321-20261209-100507.md');
    expect(exportFilename('file://', 'json', new Date(2026, 0, 2, 3, 4, 5))).toBe('redline-file-20260102-030405.json');
  });
});

describe('v0.2a export kinds', () => {
  const el = (selector: string, snippet: string, styles?: Record<string, string>) => ({
    kind: 'element' as const, selector, xpath: '/x', tag: 'div', textSnippet: snippet, attrs: {}, bbox: { x: 0, y: 0, w: 1, h: 1 }, styles,
  });
  const extra: Item[] = [
    {
      ...base, id: 'r10', n: 10, intent: 'delete', comment: 'Delete similar ones too.', tags: { priority: 'must' },
      target: { kind: 'text', containerSelector: 'p', quote: { exact: 'really', prefix: 'it is ', suffix: ' fast' } },
    },
    {
      ...base, id: 'r11', n: 11, intent: 'comment', comment: 'New paragraph here.', tags: { question: true },
      target: { kind: 'text', containerSelector: 'p', quote: { exact: '', prefix: 'end of one. ', suffix: 'Start of two' } },
    },
    {
      ...base, id: 'r12', n: 12, intent: 'insert', comment: 'Add a card about images.',
      target: {
        kind: 'gap', axis: 'x',
        parent: { selector: 'div.grid', xpath: '/g', tag: 'div', textSnippet: 'Speed Size DX' },
        prev: { selector: 'div[data-testid="dx"]', xpath: '/g/3', tag: 'div', textSnippet: 'DX' },
      },
    },
    {
      ...base, id: 'r13', n: 13, intent: 'comment', comment: 'Same radius for all.',
      target: { kind: 'group', elements: [el('button.a', 'A'), el('button.b', 'B')] },
    },
    {
      ...base, id: 'r14', n: 14, intent: 'relate', relation: 'match-style',
      target: el('button.cta', 'Subscribe', { font: '400 15px system-ui', radius: '8px' }),
      ref: el('button.primary', 'Save', { font: '600 15px system-ui', radius: '4px' }),
    },
    {
      ...base, id: 'r15', n: 15, intent: 'relate', relation: 'move',
      target: { kind: 'text', containerSelector: 'p', quote: { exact: 'Second sentence.', prefix: 'First. ', suffix: ' Third.' } },
      ref: { kind: 'text', containerSelector: 'p', quote: { exact: '', prefix: 'Intro: ', suffix: 'First.' } },
    },
  ];
  const s: Session = { ...session, items: extra, generalNote: undefined };
  const md = toMarkdown(s, { now: '2026-12-09T10:15:00.000Z' });

  it('delete with a comment and tags', () => {
    expect(md).toContain('### 10. ⌫ Delete text · ‼ Must\n- **Text:** "really"\n- **Comment:** Delete similar ones too.');
    expect(md).toContain('**Must fix:** #10');
  });
  it('text items name their container element', () => {
    expect(md).toContain('- **At:** …end of one. ⟦‸⟧Start of two…\n- **In element:** `p`');
  });
  it('point comment', () => {
    expect(md).toContain('### 11. 💬 Comment at point · ❓ Question\n- **Comment:** New paragraph here.\n- **At:** …end of one. ⟦‸⟧Start of two…');
    expect(md).toContain('**Questions for you:** #11');
  });
  it('gap insert', () => {
    expect(md).toContain([
      '### 12. ⁺ Insert here',
      '- **Where:** inside `div.grid` (div, "Speed Size DX")',
      '- **After:** `div[data-testid="dx"]` (div, "DX")',
      '- **Before:** (end of the container)',
      '- **Request:** Add a card about images.',
    ].join('\n'));
  });
  it('group comment', () => {
    expect(md).toContain('### 13. 💬 Comment on 2 elements\n- **Targets:**\n  - `button.a` (div, "A")\n  - `button.b` (div, "B")\n- **Comment:** Same radius for all.');
  });
  it('relations with styles', () => {
    expect(md).toContain('### 14. ⤳ Match style\n- **Request:** Restyle **From** to match **To**.\n- **From:** element `button.cta` (div, "Subscribe")\n- **To:** element `button.primary` (div, "Save")');
    expect(md).toContain('- **From styles:** font: 400 15px system-ui · radius: 8px\n- **To styles:** font: 600 15px system-ui · radius: 4px');
    expect(md).toContain('### 15. ⤳ Move\n- **Request:** Move **From** to the **To** position.\n- **From:** text "Second sentence." in …First. ⟦Second sentence.⟧ Third.… (in `p`)\n- **To:** point …Intro: ⟦‸⟧First.… (in `p`)');
  });
  it('exports only new items when asked', () => {
    const m = toMarkdown(s, { now: '2026-12-09T10:15:00.000Z', only: new Set(['r12']) });
    expect(m).toContain('(1 page, 1 new or changed item of 6)');
    expect(m).toContain('### 12.');
    expect(m).not.toContain('### 10.');
    const j = JSON.parse(toJSON(s, { now: 'x', only: new Set(['r12']) }));
    expect(j.subset).toBe('new-or-changed');
    expect(j.items).toHaveLength(1);
    expect(j.session.itemCount).toBe(6);
  });
});

describe('page notes', () => {
  it('lead their page and render as Page note', () => {
    const note: Item = { ...base, id: 'r20', n: 20, intent: 'comment', comment: 'Feels cramped on mobile.', target: { kind: 'page' } };
    const s: Session = { ...session, items: [items[0], note], generalNote: undefined };
    const md = toMarkdown(s, { now: '2026-12-09T10:15:00.000Z', order: ['r1'] });
    expect(md.indexOf('### 20. 💬 Page note')).toBeLessThan(md.indexOf('### 1.'));
    expect(md).toContain('### 20. 💬 Page note\n- **Comment:** Feels cramped on mobile.\n- **Env:** 1440×900 @2x, light');
  });
});

describe('toMarkdown: edit-tool items', () => {
  const t = (exact: string) => ({ kind: 'text' as const, containerSelector: 'p', quote: { exact, prefix: 'a ', suffix: ' b' } });
  const s2: Session = {
    ...session,
    generalNote: undefined,
    items: [
      { ...base, id: 'e1', n: 1, intent: 'insert', newText: '\n\nA new paragraph.\nSecond line', target: t('') },
      { ...base, id: 'e2', n: 2, intent: 'delete', paragraph: 'join', target: t('') },
      { ...base, id: 'e3', n: 3, intent: 'comment', link: { from: 'https://a.example/', to: 'https://b.example/' }, target: t('the docs') },
      { ...base, id: 'e4', n: 4, intent: 'comment', link: { from: '', to: 'https://c.example/' }, target: t('HTML') },
      { ...base, id: 'e5', n: 5, intent: 'comment', link: { from: 'https://d.example/', to: '' }, target: t('here') },
      { ...base, id: 'e6', n: 6, intent: 'comment', format: { bold: true, underline: false }, target: t('key point') },
      { ...base, id: 'e7', n: 7, intent: 'insert', newText: 'Note:', format: { italic: true }, target: t('') },
      { ...base, id: 'e8', n: 8, intent: 'insert', newText: 'with a much faster setup', comment: 'Is this true for Windows too?', commentOn: 'much faster setup', target: t('') },
      { ...base, id: 'e9', n: 9, intent: 'replace', newText: 'Markup', comment: 'Our product name.', target: t('Markdown') },
    ],
  };
  const md = toMarkdown(s2, { now: '2026-12-09T10:15:00.000Z' });
  it('shows paragraph and line breaks on one line, with a legend', () => {
    expect(md).toContain('- **Insert:** "¶A new paragraph.↵Second line"');
    expect(md).toContain('¶ = start a new paragraph here, ↵ = line break');
  });
  it('join paragraphs', () => {
    expect(md).toContain('### 2. ⌫ Join paragraphs');
    expect(md).toContain('remove the paragraph break here');
  });
  it('change / add / remove link', () => {
    expect(md).toContain('### 3. 🔗 Change link');
    expect(md).toContain('- **Old address:** https://a.example/');
    expect(md).toContain('- **New address:** https://b.example/');
    expect(md).toContain('### 4. 🔗 Add link');
    expect(md).toContain('- **Make it a link to:** https://c.example/');
    expect(md).toContain('### 5. 🔗 Remove link');
  });
  it('formatting of page text and of new text', () => {
    expect(md).toContain('### 6. 𝐁 Format: make bold, remove underline');
    expect(md).toContain('- **Make:** bold');
    expect(md).toContain('- **Remove:** underline');
    expect(md).toContain('- **Format the new text:** italic');
  });
  it('comment on part of the new text, and on the whole edit', () => {
    expect(md).toContain('- **Insert:** "with a much faster setup"\n- **Comment on "much faster setup" (in the new text):** Is this true for Windows too?');
    expect(md).toContain('- **New:** "Markup"\n- **Comment:** Our product name.');
  });
});
