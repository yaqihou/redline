import { describe, expect, it } from 'vitest';
import { applyOps, carryIds, cAt, cAtIns, diffOps, locate, wordLeft, wordRight, type Op } from '../../src/core/editmodel';

const O = 'the quick brown fox jumps';
const roundTrip = (c: string) => expect(applyOps(O, diffOps(O, c))).toBe(c);

describe('diffOps', () => {
  it('no change → no ops', () => expect(diffOps(O, O)).toEqual([]));
  it('insertion of a word', () => {
    const ops = diffOps(O, 'the very quick brown fox jumps');
    expect(ops).toHaveLength(1);
    expect(ops[0].s).toBe(ops[0].e);
    expect(ops[0].t.trim()).toBe('very');
    roundTrip('the very quick brown fox jumps');
  });
  it('deletion of a word', () => {
    const ops = diffOps(O, 'the brown fox jumps');
    expect(ops).toHaveLength(1);
    expect(O.slice(ops[0].s, ops[0].e).trim()).toBe('quick');
    expect(ops[0].t).toBe('');
  });
  it('a typo fix replaces the whole word', () => {
    expect(diffOps('teh cat', 'the cat')).toEqual([{ s: 0, e: 3, t: 'the' }]);
  });
  it('neighbouring word changes merge into one replacement', () => {
    expect(diffOps(O, 'the slow red fox jumps')).toEqual([{ s: 4, e: 15, t: 'slow red' }]);
  });
  it('changes around one short word merge into one replacement', () => {
    const O2 = 'which was absolutely a game changer for me';
    expect(diffOps(O2, 'which was a big help for me')).toEqual([{ s: 10, e: 35, t: 'a big help' }]);
  });
  it('an insertion goes where it was typed (after an identical character)', () => {
    const O3 = 'cools down.';
    expect(diffOps(O3, 'cools down.\n\nMore here.')).toEqual([{ s: 11, e: 11, t: '\n\nMore here.' }]);
    expect(diffOps('a cools down. b', 'a cools down.\n\nMore. b')).toEqual([{ s: 13, e: 13, t: '\n\nMore.' }]);
  });
  it('separate changes stay separate', () => {
    const ops = diffOps(O, 'a quick brown fox leaps');
    expect(ops.map((o) => [O.slice(o.s, o.e), o.t])).toEqual([['the', 'a'], ['jumps', 'leaps']]);
  });
  it('round-trips arbitrary edits', () => {
    for (const c of ['', 'x', 'the quick brown fox jumps!', 'The Quick Brown Fox', 'quick the brown jumps fox', 'the  quick\nbrown fox jumps over']) roundTrip(c);
  });
});

describe('carryIds', () => {
  it('keeps the id of an op that is edited again', () => {
    const old: Op[] = [{ s: 4, e: 9, t: 'slow', id: 'r1' }];
    expect(carryIds(old, [{ s: 4, e: 9, t: 'slower', id: undefined }])[0].id).toBe('r1');
  });
  it('an insertion that grows keeps its id', () => {
    expect(carryIds([{ s: 4, e: 4, t: 'v', id: 'r2' }], [{ s: 4, e: 4, t: 'very ' }])[0].id).toBe('r2');
  });
  it('unrelated ops get no id', () => {
    expect(carryIds([{ s: 0, e: 3, t: 'a', id: 'r1' }], [{ s: 10, e: 15, t: 'x' }])[0].id).toBeUndefined();
  });
});

describe('positions', () => {
  // O = "the quick brown fox jumps"; replace "quick" with "slow", delete "fox ".
  const ops: Op[] = [{ s: 4, e: 9, t: 'slow' }, { s: 16, e: 20, t: '' }];
  const C = applyOps(O, ops); // "the slow brown jumps"
  it('applyOps', () => expect(C).toBe('the slow brown jumps'));
  it('locate: original, inserted, after a deletion', () => {
    expect(locate(ops, 2)).toEqual({ kind: 'orig', o: 2 });
    expect(locate(ops, 4)).toEqual({ kind: 'ins', i: 0, k: 0 });
    expect(locate(ops, 8)).toEqual({ kind: 'ins', i: 0, k: 4 });
    expect(locate(ops, 9)).toEqual({ kind: 'orig', o: 10 });
    expect(locate(ops, 15)).toEqual({ kind: 'orig', o: 16 }); // before the deleted "fox "
    expect(locate(ops, 16)).toEqual({ kind: 'orig', o: 21 }); // "umps"
  });
  it('cAt maps original offsets (deleted text → its position)', () => {
    expect(cAt(ops, 2)).toBe(2);
    expect(cAt(ops, 6)).toBe(4);   // inside replaced "quick"
    expect(cAt(ops, 10)).toBe(9);  // "brown"
    expect(cAt(ops, 18)).toBe(15); // inside deleted "fox "
    expect(cAt(ops, 20)).toBe(15); // "jumps"
    expect(C.slice(cAt(ops, 20))).toBe('jumps');
  });
  it('cAtIns', () => {
    expect(cAtIns(ops, 0, 2)).toBe(6);
    expect(C.slice(cAtIns(ops, 0, 0), cAtIns(ops, 0, 4))).toBe('slow');
  });
  it('word movement', () => {
    expect(wordLeft('the slow brown', 14)).toBe(9);
    expect(wordLeft('the slow brown', 9)).toBe(4);
    expect(wordRight('the slow brown', 3)).toBe(8);
  });
});
