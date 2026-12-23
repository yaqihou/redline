import { describe, expect, it } from 'vitest';
import { MAX_AFTER, MAX_BEFORE, noteContext, pageContext, typedInto } from '../../src/core/suggest';

describe('what goes to Copilot', () => {
  it('is bounded, and ends at the caret', () => {
    const c = pageContext('T', 'x'.repeat(9000) + 'end', 'Y'.repeat(9000))!;
    expect(c.before.length).toBeLessThanOrEqual(MAX_BEFORE);
    expect(c.before.startsWith('# T\n\n')).toBe(true);
    expect(c.before.endsWith('end')).toBe(true);
    expect(c.after.length).toBe(MAX_AFTER);
  });
  it('is only asked for where a sentence can go on, not in the middle of one', () => {
    expect(pageContext('', 'Static sites are fast and', ', but mine was not.')).toBeNull();
    expect(pageContext('', 'It was fast. And', ' The bundle had grown.')).toEqual({ before: 'It was fast. And', after: '\n\nThe bundle had grown.' });
    expect(pageContext('', '网站很快，', '它没有后端。')?.after).toBe('\n\n它没有后端。');
  });
  it('names the passage a comment is about', () => {
    expect(noteContext('My  post', 'a big\nhelp', 'Comment', 'Too info')).toEqual({ before: '# Review of "My post"\n\n> a big help\n\nComment: Too info', after: '' });
    expect(noteContext('P', '', 'Reply', 'Yes, but')!.before).not.toContain('>');
  });
  it('is not asked for after a letter or two', () => {
    expect(pageContext('T', ' a', 'b')).toBeNull();
    expect(noteContext('T', 'q', 'Comment', '  ')).toBeNull();
  });
});

describe('typedInto', () => {
  it('keeps the rest while the person types the same words', () => {
    expect(typedInto(' is fast', ' i')).toBe('s fast');
    expect(typedInto(' is fast', 'x')).toBeNull();
    expect(typedInto('ab', 'ab')).toBe('');
  });
});
