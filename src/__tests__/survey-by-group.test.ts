// surveyByGroup edge cases. The main flow and the staff route are in surveyByGroup.test.ts.
import { describe, it, expect } from 'vitest';
import { surveyByGroup } from '@/lib/survey-by-group';
import { GROUP_HEX } from '@/lib/utils';

type Input = Parameters<typeof surveyByGroup>[0];

const GROUPS: Input['groups'] = [
  { id: 'slow', name: 'SUB 2:45' },
  { id: 'fast', name: 'SUB 2:30' },
  { id: 'mid', name: 'SUB 2:35' },
];
// The pack is the part of the synthetic id before the dash: "fast-1" runs in "fast".
const groupOf = (id: string) => id.split('-')[0];
const vote = (athlete_id: string, option_index: number) => ({ athlete_id, option_index });
const run = (p: Partial<Input>) =>
  surveyByGroup({ optionCount: 2, asked: [], responses: [], groupOf, groups: GROUPS, ...p });

describe('surveyByGroup — rows', () => {
  it('nobody asked and nobody answered: no rows', () => {
    expect(run({})).toEqual([]);
  });

  it('leaves out a pack nobody was asked from and nobody answered from', () => {
    expect(run({ asked: ['mid-1'] }).map((g) => g.groupId)).toEqual(['mid']);
  });

  it('returns exactly the public shape, with no athlete ids in it', () => {
    const rows = run({ asked: ['fast-1', 'fast-2'], responses: [vote('fast-1', 1)] });
    expect(rows).toEqual([
      { groupId: 'fast', name: 'SUB 2:30', lane: 1, hex: GROUP_HEX[0], asked: 2, answered: 1, counts: [0, 1], responsePct: 50 },
    ]);
    expect(rows[0]).not.toHaveProperty('who');
  });

  it('gives each pack its own lane and color', () => {
    const rows = run({ asked: ['slow-1', 'mid-1', 'fast-1'] });
    expect(rows.map((g) => [g.groupId, g.lane, g.hex])).toEqual([
      ['fast', 1, GROUP_HEX[0]],
      ['mid', 2, GROUP_HEX[1]],
      ['slow', 3, GROUP_HEX[2]],
    ]);
  });

  it('runners with no pack and runners in a deleted pack share one nameless row', () => {
    const rows = run({
      asked: ['x', 'y'],
      responses: [vote('y', 0)],
      groupOf: (id) => (id === 'x' ? null : 'deleted'),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ groupId: null, name: null, lane: null, asked: 2, answered: 1 });
  });

  it('a pack whose name is null keeps its own row, apart from "no pack"', () => {
    const rows = run({ asked: ['nopack', 'unnamed-1'], groups: [{ id: 'unnamed', name: null }] });
    expect(rows.map((g) => [g.groupId, g.name, g.lane, g.asked])).toEqual([
      ['unnamed', null, null, 1],
      [null, null, null, 1],
    ]);
  });
});

describe('surveyByGroup — counting', () => {
  it('counts an id listed twice in the audience once', () => {
    expect(run({ asked: ['fast-1', 'fast-1'] })[0].asked).toBe(1);
  });

  it('accepts the first and last option and ignores indexes just outside', () => {
    const [g] = run({
      asked: ['fast-1'],
      responses: [vote('fast-1', -1), vote('fast-1', 0), vote('fast-1', 1), vote('fast-1', 2)],
    });
    expect(g.counts).toEqual([1, 1]);
  });

  it('an invalid answer alone does not create a row', () => {
    expect(run({ responses: [vote('fast-1', 2)] })).toEqual([]);
  });

  it('a poll with no options has empty counts and no answers', () => {
    const [g] = run({ optionCount: 0, asked: ['fast-1'], responses: [vote('fast-1', 0)] });
    expect(g).toMatchObject({ asked: 1, answered: 0, counts: [], responsePct: 0 });
  });

  it('does not share counts between packs', () => {
    const rows = run({ asked: ['fast-1', 'mid-1'], responses: [vote('fast-1', 0)] });
    expect(rows.map((g) => g.counts)).toEqual([[1, 0], [0, 0]]);
  });
});

describe('surveyByGroup — responsePct', () => {
  it.each([[1, 33], [2, 67], [3, 100]])('%i of 3 answered → %i', (n, pct) => {
    const asked = ['fast-1', 'fast-2', 'fast-3'];
    expect(run({ asked, responses: asked.slice(0, n).map((id) => vote(id, 0)) })[0].responsePct).toBe(pct);
  });

  it('is 0, not null, when the pack was asked and nobody answered', () => {
    expect(run({ asked: ['fast-1'] })[0].responsePct).toBe(0);
  });

  it('stays at 100 when more people answered than were asked', () => {
    const [g] = run({ asked: ['fast-1'], responses: [vote('fast-1', 0), vote('fast-2', 1)] });
    expect(g).toMatchObject({ asked: 1, answered: 2, counts: [1, 1], responsePct: 100 });
  });
});

describe('surveyByGroup — order', () => {
  it('known lanes, then other packs by name (numbers in number order), then no pack', () => {
    const rows = run({
      asked: ['nopack', 'p10-1', 'p2-1', 'slow-1', 'fast-1'],
      // Names resolveGroup doesn't know (a Hebrew "דבוקה 2" is lane 2 since native#313).
      groups: [...GROUPS, { id: 'p10', name: 'Pack 10' }, { id: 'p2', name: 'Pack 2' }],
    });
    expect(rows.map((g) => g.groupId)).toEqual(['fast', 'slow', 'p2', 'p10', null]);
    expect(rows.map((g) => g.lane)).toEqual([1, 3, null, null, null]);
  });

  it('a pack named in Hebrew takes its lane', () => {
    const rows = run({
      asked: ['p2-1', 'fast-1', 'p10-1'],
      groups: [{ id: 'fast', name: 'SUB 2:30' }, { id: 'p2', name: 'דבוקה 2' }, { id: 'p10', name: 'דבוקה 10' }],
    });
    expect(rows.map((g) => [g.groupId, g.lane])).toEqual([['fast', 1], ['p2', 2], ['p10', null]]);
  });
});
