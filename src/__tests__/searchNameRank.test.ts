import { describe, expect, it } from 'vitest';
import { byNameRank, nameRank } from '@/lib/search/rank';

// Item 139 (24.12): "ofir" listed people with no relation to it, because only the consonants were
// compared. Now only the typed text counts. The names here are made up. The app's copy of the rule
// has the same cases: MadregotTests/MemberMatchTests.swift.
describe('a name and the typed text', () => {
  it.each([
    ['Ofir Hadad', 'ofir'], ['Ofir Hadad', 'OF'], ['Ofir Hadad', 'had'], ['Ofir Hadad', 'ofir h'], ['Ofir Hadad', '  ofir   hadad '],
    ['Ofir Hadad', 'hadad ofir'], ['Ofir Hadad', 'had of'], ['אופיר חדד', 'חדד אופיר'], // last name first
    ['José Bar', 'jose'], ['Jose Bar', 'josé'], ['Ido Bar-On', 'on'], ['Ido Bar-On', 'bar on'], ['אופיר חדד', 'אופ'], ['אוֹפִיר חדד', 'אופיר'],
  ])('%s has a word that starts with "%s"', (name, q) => expect(nameRank(name, q)).toBe(0));
  it.each([['Tal Zofirman', 'ofir'], ['Ofir Hadad', 'fir'], ['אופיר חדד', 'פיר']])('%s contains "%s"', (name, q) => expect(nameRank(name, q)).toBe(1));
  it.each([
    ['Ofer Golan', 'ofir'], ['Dori Pardan', 'ofir'], ['Omer Bar', 'ofir'], ['Itay Sela', 'itai'],
    ['Ofir Hadad', 'אופיר'], ['אופיר חדד', 'ofir'], // one script does not find the other
    ['Ofir Hadad', 'o'], ['Ofir Hadad', ' - '], ['Ofir Hadad', 'hadad ofer'], ['Ofir Hadad', 'adad ofir'], ['', 'ofir'], [null, 'ofir'],
  ])('%s does not answer "%s"', (name, q) => expect(nameRank(name, q)).toBeNull());
  it('starts first, then contains, each in the order it came', () => {
    const rows = ['Dori Pardan', 'Gil Kofirman', 'Ofer Golan', 'Ofir Hadad', 'Tal Zofirman', 'Yam Ofiri'].map((name) => ({ name }));
    expect(byNameRank(rows, 'ofir').map((r) => r.name)).toEqual(['Ofir Hadad', 'Yam Ofiri', 'Gil Kofirman', 'Tal Zofirman']);
  });
});
