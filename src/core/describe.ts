// Plain-language names for targets, for the UI (hover labels, popovers, list).
// Selectors and XPaths stay in the export, where an agent needs them; people
// see "button “Subscribe”" or "heading “Build speed”".

import type { ElementRef, Target } from './types';

const KIND: Record<string, string> = {
  a: 'link', button: 'button', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  p: 'paragraph', li: 'list item', ul: 'list', ol: 'list', dl: 'list', img: 'image', picture: 'image', svg: 'icon',
  video: 'video', audio: 'audio', canvas: 'canvas', iframe: 'embed', input: 'field', textarea: 'text box', select: 'dropdown',
  label: 'label', form: 'form', nav: 'navigation', header: 'header', footer: 'footer', main: 'main content',
  section: 'section', article: 'article', aside: 'sidebar', figure: 'figure', figcaption: 'caption', table: 'table',
  tr: 'table row', td: 'cell', th: 'column header', blockquote: 'quote', pre: 'code block', code: 'code',
  hr: 'divider', span: 'text', em: 'text', strong: 'text', b: 'text', i: 'text', small: 'text',
};

const ROLE_KIND: Record<string, string> = {
  button: 'button', link: 'link', heading: 'heading', img: 'image', navigation: 'navigation', dialog: 'dialog',
  tab: 'tab', tablist: 'tabs', menu: 'menu', menuitem: 'menu item', listitem: 'list item', list: 'list', banner: 'header',
};

export function clipText(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
}

/** The last whole words of `s`, at most ~n characters. */
function tailWords(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  const cut = t.slice(-n);
  const sp = cut.indexOf(' ');
  return sp >= 0 && sp < cut.length - 1 ? cut.slice(sp + 1) : cut;
}
function headWords(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const sp = cut.lastIndexOf(' ');
  return sp > 0 ? cut.slice(0, sp) : cut;
}

export const quoted = (s: string, n = 40) => `“${clipText(s, n)}”`;

type Named = Pick<ElementRef, 'tag' | 'textSnippet'> & { attrs?: Record<string, string> };

/** "button “Subscribe”", "heading “Build speed”", "image “Team photo”", "box". */
export function humanElement(e: Named, n = 40): string {
  const a = e.attrs ?? {};
  const kind = ROLE_KIND[a.role ?? ''] ?? KIND[e.tag] ?? 'box';
  const name = a['aria-label'] || a.alt || a.title || e.textSnippet || '';
  return name.trim() ? `${kind} ${quoted(name, n)}` : kind;
}

/** Plain-language description of any target. */
export function humanTarget(t: Target, n = 40): string {
  switch (t.kind) {
    case 'element': return humanElement(t, n);
    case 'text':
      if (t.quote.exact) return quoted(t.quote.exact, n);
      if (t.quote.prefix.trim()) return `the spot after ${quoted('…' + tailWords(t.quote.prefix, 30), n)}`;
      return `the spot before ${quoted(headWords(t.quote.suffix, 30) + '…', n)}`;
    case 'gap':
      if (t.prev && t.next) return `between ${humanElement(t.prev, 24)} and ${humanElement(t.next, 24)}`;
      if (t.prev) return `after ${humanElement(t.prev, n)}`;
      if (t.next) return `before ${humanElement(t.next, n)}`;
      return `inside ${humanElement(t.parent, n)}`;
    case 'group': return `${t.elements.length} elements: ${t.elements.slice(0, 3).map((e) => humanElement(e, 18)).join(', ')}${t.elements.length > 3 ? ', …' : ''}`;
    case 'page': return 'this page';
  }
}
