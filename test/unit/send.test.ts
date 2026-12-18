import { describe, expect, it } from 'vitest';
import { composePrompt, rememberInstruction } from '../../src/core/send';

describe('composePrompt', () => {
  const base = { url: 'http://localhost:4321/blog', title: 'Blog' };
  it('puts the instructions before the review', () => {
    expect(composePrompt({ ...base, instructions: ' Plan first. ', review: '# Redline review\n…' }))
      .toBe('Plan first.\n\nThe review follows.\n\n# Redline review\n…\n');
  });
  it('sends the review alone', () => {
    expect(composePrompt({ ...base, review: '# R' })).toBe('# R\n');
  });
  it('sends instructions alone, naming the page', () => {
    expect(composePrompt({ ...base, instructions: 'The header wraps on mobile; fix it.' }))
      .toBe('The header wraps on mobile; fix it.\n\n(About this page: "Blog" http://localhost:4321/blog)\n');
  });
  it('is empty with nothing to send', () => {
    expect(composePrompt({ ...base, instructions: '  ', review: '' })).toBe('');
  });
});

describe('rememberInstruction', () => {
  it('keeps the newest first, no duplicates, at most max', () => {
    expect(rememberInstruction(['a', 'b', 'c'], 'b', 3)).toEqual(['b', 'a', 'c']);
    expect(rememberInstruction(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
    expect(rememberInstruction(['a'], '  ')).toEqual(['a']);
  });
});
