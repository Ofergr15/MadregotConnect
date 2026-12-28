// Backlog 139e: one voice and one spelling in the website's Hebrew. "לא הצלחנו", never "לא הצלחתי"; "תוכנית", never "תכנית".
import { describe, expect, it } from 'vitest';
import he from '../../messages/he.json';

const leaves = (o: object, path = ''): Array<[string, string]> =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[`${path}${k}`, v] as [string, string]] : v && typeof v === 'object' ? leaves(v, `${path}${k}.`) : []));
const all = leaves(he);

describe('the website speaks in one voice', () => {
  it('a failure is ours, in the plural', () => {
    expect(all.filter(([, v]) => v.includes('לא הצלחתי')).map(([k]) => k)).toEqual([]);
  });
  it('a plan has one spelling (the sign-up answers are stored as they are)', () => {
    expect(all.filter(([k, v]) => /תכנית|תכניות/.test(v) && !k.startsWith('traineeSetup.')).map(([k]) => k)).toEqual([]);
  });
  it('taking a member out is named the same on both management pages', () => {
    expect(he.people.soft).toBe(he.entryQueue.removeFromClub);
  });
});
