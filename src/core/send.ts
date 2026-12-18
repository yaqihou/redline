// Send to agent (design §14): the prompt the bridge delivers. Pure, no DOM.

export interface PromptParts {
  /** What the reviewer typed for this send ("Make a plan first, don't change code yet"). */
  instructions?: string;
  /** The Markdown export, or '' / undefined to send the instructions alone. */
  review?: string;
  url: string;
  title: string;
}

/** Instructions first (they frame the review), then the review; instructions alone name the page. */
export function composePrompt(p: PromptParts): string {
  const ins = p.instructions?.trim() ?? '';
  const review = p.review?.trim() ?? '';
  if (ins && review) return `${ins}\n\nThe review follows.\n\n${review}\n`;
  if (review) return `${review}\n`;
  if (ins) return `${ins}\n\n(About this page: ${p.title ? `"${p.title}" ` : ''}${p.url})\n`;
  return '';
}

/** Built-in phrases for the instructions field. */
export const SEND_SNIPPETS = [
  'Make a plan first and wait for my go before changing code.',
  'Only answer the questions (❓); do not change code.',
  'Apply the text edits verbatim, then summarize what you changed.',
  'Check the result in the browser when you are done.',
];

/** Remember up to `max` recent instructions, newest first, without duplicates. */
export function rememberInstruction(list: string[], text: string, max = 6): string[] {
  const t = text.trim();
  if (!t) return list;
  return [t, ...list.filter((x) => x !== t)].slice(0, max);
}
