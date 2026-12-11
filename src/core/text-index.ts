// Whitespace-normalised view of the text under a root node, with a map from
// each normalised character back to (text node, offset). This is what quotes
// and positions are measured against, so they stay stable across reflows and
// are directly searchable in source files.

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'select', 'svg', 'iframe', 'object', 'canvas', 'video', 'audio']);
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li',
  'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
  'br', 'button', 'label', 'option', 'caption',
]);
const WS = /[\s ​]/;

export interface TextIndex {
  text: string;
  nodes: Text[];
  /** Per normalised char: index into `nodes`, and offset inside that node. */
  nodeOf: Int32Array;
  offOf: Int32Array;
  /** First normalised index produced at-or-after the start of each node. */
  nodeStart: Int32Array;
}

export function closestBlock(node: Node, root?: Node): Element | null {
  let el: Element | null = node.nodeType === 1 ? (node as Element) : node.parentElement;
  while (el && el !== root) {
    if (BLOCK_TAGS.has(el.localName)) return el;
    el = el.parentElement;
  }
  return (root as Element) ?? null;
}

export function buildTextIndex(root: Node, skip?: (el: Element) => boolean): TextIndex {
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, 0x1 | 0x4 /* SHOW_ELEMENT | SHOW_TEXT */, {
    acceptNode(n: Node) {
      if (n.nodeType === 1) {
        const el = n as Element;
        if (SKIP_TAGS.has(el.localName) || (skip && skip(el))) return 2; // FILTER_REJECT: skip subtree
        return 3; // FILTER_SKIP: descend, but don't return elements
      }
      return 1;
    },
  });
  const nodes: Text[] = [];
  const chars: string[] = [];
  const nodeOf: number[] = [];
  const offOf: number[] = [];
  const nodeStart: number[] = [];
  let lastBlock: Element | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    const k = nodes.length;
    nodes.push(t);
    nodeStart.push(chars.length);
    const data = t.data;
    if (!data) continue;
    const hasContent = /[^\s ​]/.test(data);
    if (hasContent) {
      const block = closestBlock(t, root);
      if (lastBlock && block !== lastBlock && chars.length && chars[chars.length - 1] !== ' ') {
        // Virtual separator between blocks with no whitespace in the markup.
        chars.push(' '); nodeOf.push(k); offOf.push(0);
      }
      lastBlock = block;
    }
    for (let i = 0; i < data.length; i++) {
      const c = data[i];
      if (WS.test(c)) {
        if (c === '​') continue;
        if (chars.length && chars[chars.length - 1] !== ' ') { chars.push(' '); nodeOf.push(k); offOf.push(i); }
      } else {
        chars.push(c); nodeOf.push(k); offOf.push(i);
      }
    }
  }
  return {
    text: chars.join(''),
    nodes,
    nodeOf: Int32Array.from(nodeOf),
    offOf: Int32Array.from(offOf),
    nodeStart: Int32Array.from(nodeStart),
  };
}

/** Normalised index for a DOM boundary point (as in Range start/end). */
export function indexAt(ix: TextIndex, container: Node, offset: number): number {
  if (container.nodeType === 3) {
    const k = ix.nodes.indexOf(container as Text);
    if (k !== -1) {
      let i = ix.nodeStart[k];
      while (i < ix.text.length && ix.nodeOf[i] === k && ix.offOf[i] < offset) i++;
      return i;
    }
    // Text node not indexed (e.g. inside a skipped element): treat as a point before/after it.
    return indexBefore(ix, container);
  }
  const child = container.childNodes[offset];
  if (child) return indexBefore(ix, child);
  return indexAfter(ix, container);
}

/** First normalised index of the first indexed text node at or after `node` in document order. */
function indexBefore(ix: TextIndex, node: Node): number {
  for (let k = 0; k < ix.nodes.length; k++) {
    const t = ix.nodes[k];
    if (t === node || node.contains(t) || (node.compareDocumentPosition(t) & 4 /* FOLLOWING */)) return ix.nodeStart[k];
  }
  return ix.text.length;
}

/** First normalised index after everything inside `node`. */
function indexAfter(ix: TextIndex, node: Node): number {
  for (let k = 0; k < ix.nodes.length; k++) {
    const t = ix.nodes[k];
    if (!node.contains(t) && (node.compareDocumentPosition(t) & 4)) return ix.nodeStart[k];
  }
  return ix.text.length;
}

export interface DomPoint { node: Text; offset: number }

/** DOM point at the start of normalised char `i` (or the end of the text when i === length). */
export function pointAt(ix: TextIndex, i: number): DomPoint | null {
  if (!ix.nodes.length) return null;
  if (i < ix.text.length) return { node: ix.nodes[ix.nodeOf[i]], offset: ix.offOf[i] };
  if (ix.text.length === 0) return { node: ix.nodes[0], offset: 0 };
  return pointAfter(ix, ix.text.length - 1);
}

/** DOM point just after normalised char `i`. */
export function pointAfter(ix: TextIndex, i: number): DomPoint {
  return { node: ix.nodes[ix.nodeOf[i]], offset: ix.offOf[i] + 1 };
}

/** Normalised [start, end) for a DOM Range. */
export function rangeToOffsets(ix: TextIndex, range: Range): { start: number; end: number } {
  const start = indexAt(ix, range.startContainer, range.startOffset);
  const end = range.collapsed ? start : indexAt(ix, range.endContainer, range.endOffset);
  return { start, end: Math.max(start, end) };
}

/** DOM Range for normalised [start, end). */
export function offsetsToRange(ix: TextIndex, start: number, end: number): Range | null {
  const doc = ix.nodes[0]?.ownerDocument;
  if (!doc) return null;
  // A point just after a word (before a space or a block boundary) belongs to that word's
  // text: the space may be a virtual separator in the next block.
  const s = end === start && start > 0 && (start >= ix.text.length || ix.text[start] === ' ') && ix.text[start - 1] !== ' '
    ? pointAfter(ix, start - 1)
    : pointAt(ix, start);
  if (!s) return null;
  const r = doc.createRange();
  r.setStart(s.node, s.offset);
  if (end > start) {
    const e = pointAfter(ix, end - 1);
    r.setEnd(e.node, e.offset);
  } else {
    r.collapse(true);
  }
  return r;
}

/** Trim leading/trailing spaces off normalised [start, end) (selections often include them). */
export function trimOffsets(text: string, start: number, end: number): { start: number; end: number } {
  while (start < end && text[start] === ' ') start++;
  while (end > start && text[end - 1] === ' ') end--;
  return { start, end };
}
