/**
 * The club's fourth pack (2.1.2027) on the screens and in the sums that knew three: it is pack 4 by name and colour, it
 * reads pack 3's list, and where nobody is in it there is no empty row.
 */
import { describe, expect, it } from 'vitest';
import { GROUP_HEX, listOfIndex, resolveGroup } from '@/lib/utils';
import { buildBoard, columnOf, type BoardMember, type PeriodRange } from '@/lib/club/numbers-board';
import { CLUB_PACKS, FOURTH_PACK, packOf, packsShown } from '@/lib/club-numbers/compute';
import { buildLineup } from '@/lib/attendance/lineup';

const range = { period: 'week', from: '2026-12-27', to: '2027-01-02' } as unknown as PeriodRange;
const member = (id: string, packIndex: number): BoardMember => ({ id, column: columnOf({ academy: false, online: false, packIndex }) }) as unknown as BoardMember;

describe('who the fourth pack is', () => {
  it('has its own number and colour, and the third list of a plan', () => {
    expect(resolveGroup('דבוקה 4').index).toBe(3);
    expect(new Set(GROUP_HEX.slice(0, 4)).size).toBe(4);
    expect([0, 1, 2, 3, -1].map(listOfIndex)).toEqual([1, 2, 3, 3, null]);
  });
  it('is not the academy level of the same name', () => {
    expect(packOf({ isAcademy: false, bandNumber: null, groupName: 'דבוקה 4' })).toBe(FOURTH_PACK);
    expect(packOf({ isAcademy: true, bandNumber: 4, groupName: null })).not.toBe(FOURTH_PACK);
  });
});

describe('with nobody in it, nothing of it is shown', () => {
  it('club numbers', () => {
    expect(packsShown(false)).not.toContain(FOURTH_PACK);
    expect(packsShown(true)).toEqual([...CLUB_PACKS]);
  });
  it('the board of the month', () => {
    const keys = (members: BoardMember[]) => buildBoard(range, members, []).board.groups.find((g) => g.key === 'club')!.columns.map((c) => c.key);
    expect(keys([member('a', 2)])).toEqual(['pack1', 'pack2', 'pack3']);
    expect(keys([member('a', 2), member('b', 3)])).toEqual(['pack1', 'pack2', 'pack3', 'pack4']);
  });
  it('who is coming to the practice', () => {
    expect(buildLineup([], null).packs).toHaveLength(3);
    expect(buildLineup([], null, 5, 3).packs.map((p) => p.index)).toEqual([0, 1, 2, 3]);
  });
});
