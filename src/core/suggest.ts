// Copilot suggestions: what goes to the bridge for a completion. Pure, no DOM.
// Everything built here leaves the computer (the bridge hands it to GitHub), so keep it small.

export const MAX_BEFORE = 4000;
export const MAX_AFTER = 1000;
/** Typed characters before a suggestion is worth asking for. */
const MIN_TYPED = 3;

export interface SuggestContext { before: string; after: string }

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);
const line = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A new sentence starts here: a capital, or a letter of a script without capitals. */
const SENTENCE = /^\s*["'“‘«([]*[\p{Lu}\p{Lo}\p{N}]/u;

/**
 * Editing the page: the page's text around the caret. Only where a sentence can go on freely, at the
 * end of a paragraph or before the next sentence: Copilot has nothing to say in the middle of
 * one, so nothing is sent. What follows is given as the next paragraph, for the same reason.
 */
export function pageContext(title: string, before: string, after: string): SuggestContext | null {
  if (before.trim().length < MIN_TYPED) return null;
  if (after.trim()) {
    if (!SENTENCE.test(after)) return null;
    after = `\n\n${after.trimStart()}`;
  }
  const head = title ? `# ${line(title)}\n\n` : '';
  return { before: head + before.slice(-(MAX_BEFORE - head.length)), after: after.slice(0, MAX_AFTER) };
}

/** Writing in a card: what it is about, then the words so far. */
export function noteContext(title: string, quote: string, label: string, typed: string): SuggestContext | null {
  if (typed.trim().length < MIN_TYPED) return null;
  const head = `# Review of "${clip(line(title), 120)}"\n\n${quote.trim() ? `> ${clip(line(quote), 600)}\n\n` : ''}${label}: `;
  return { before: head + typed.slice(-(MAX_BEFORE - head.length)), after: '' };
}

/** What is left of a suggestion after the person typed `typed` themselves; null when they went another way. */
export function typedInto(suggestion: string, typed: string): string | null {
  return typed && suggestion.startsWith(typed) ? suggestion.slice(typed.length) : null;
}
