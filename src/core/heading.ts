// "Under heading" context: the last h1–h6 that starts before the target.

export function nearestHeading(node: Node, skip?: (el: Element) => boolean): string | undefined {
  const doc = node.ownerDocument ?? (node as Document);
  const headings = Array.from(doc.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter((h) => !(skip && skip(h)));
  let found: Element | undefined;
  for (const h of headings) {
    // h precedes node, or contains it (the target is inside the heading).
    const rel = h.compareDocumentPosition(node);
    if (h === node || rel & 4 /* node FOLLOWS h */ || rel & 16 /* node CONTAINED BY h */) found = h;
    else break;
  }
  if (!found) return undefined;
  const level = Number(found.localName[1]);
  const text = (found.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return `${'#'.repeat(level)} ${text.length > 120 ? text.slice(0, 119) + '…' : text}`;
}
