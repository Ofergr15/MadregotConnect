import { describe, expect, it } from 'vitest';
import { byNameRank, nameFit } from '@/lib/search/rank';

/**
 * Item 139 and question 23: "ofir" does not show "Ofer", and a name saved in the other script is found.
 * THE APP'S TABLE, case by case: ios/MadregotTests/NameSoundTests.swift and MemberMatchTests.swift. The app filters what
 * the server sends with its own copy of the rule, so a case changed here is changed there. Made-up names only.
 */
const finds = (typed: string, name: string) => nameFit(name, typed) !== null;
const ranked = (names: string[], q: string) => byNameRank(names.map((name) => ({ name })), q).map((r) => r.name);

describe('the letters', () => {
  it.each([
    ['Ofir Hadad', 'ofir'], ['Ofir Hadad', 'OF'], ['Ofir Hadad', 'had'], ['Ofir Hadad', 'ofir h'], ['Ofir Hadad', '  ofir   hadad '],
    ['Ofir Hadad', 'hadad ofir'], ['Ofir Hadad', 'had of'], ['אופיר חדד', 'חדד אופיר'], // last name first
    ['José Bar', 'jose'], ['Jose Bar', 'josé'], ['Ido Bar-On', 'on'], ['Ido Bar-On', 'bar on'], ['אופיר חדד', 'אופ'], ['אוֹפִיר חדד', 'אופיר'], ['אופיר חדד', 'אופיר'],
  ])('%s has a word that starts with "%s"', (name, q) => expect(nameFit(name, q)).toBe('starts'));
  it.each([['Tal Zofirman', 'ofir'], ['Ofir Hadad', 'fir'], ['אופיר חדד', 'פיר']])('%s contains "%s"', (name, q) => expect(nameFit(name, q)).toBe('contains'));
  it.each([
    ['Ofer Golan', 'ofir'], ['Dori Pardan', 'ofir'], ['Omer Bar', 'ofir'], ['Ofer Golan', 'אופיר'], ['עופר גולן', 'ofir'],
    ['Ofir Hadad', 'o'], ['Ofir Hadad', ' - '], ['Ofir Hadad', 'hadad ofer'], ['Ofir Hadad', 'adad ofir'], ['', 'ofir'], [null, 'ofir'],
  ])('%s does not answer "%s"', (name, q) => expect(nameFit(name, q)).toBeNull());
  it.each([
    ['dana', 'Dani Gal'], ['dani', 'Dana Gal'], ['gil', 'Gal Bar'], ['gal', 'Gil Bar'], ['michal', 'Michael Gal'], ['ofir', 'Ofer Gal'],
    ['ron', 'Ran Gal'], ['ran', 'Ron Gal'], ['tomer', 'Tamar Gal'], ['tamar', 'Tomer Gal'], ['dina', 'Dana Gal'], ['shira', 'Sharon Gal'], ['יעל', 'רון לוי'], ['אורי', 'יעל ברק'],
  ])('inside one script the letters decide: "%s" is not %s', (typed, name) => expect(finds(typed, name)).toBe(false));
  it.each([['Itai', 'Itay'], ['Dani', 'Dany'], ['Eli', 'Ely'], ['Roi', 'Roy'], ['Maia', 'Maya'], ['Shai', 'Shay'], ['Levi', 'Levy'], ['Lior', 'Lyor']])('i and y are one letter: %s, %s', (one, other) => {
    expect(nameFit(`${other} Demo`, one.toLowerCase())).toBe('same');
    expect(nameFit(`${one} Demo`, other.toLowerCase())).toBe('same');
    expect(ranked([`${other} A`, `${one} B`], one.toLowerCase())).toEqual([`${one} B`, `${other} A`]);
  });
});

describe('Hebrew and Latin letters', () => {
  it('Ofir and Ofer are two names, all eight ways', () => {
    const names = ['Ofir Hadad', 'Ofer Golan', 'אופיר חדד', 'עופר גולן'];
    const shown = (typed: string) => names.filter((n) => finds(typed, n));
    for (const q of ['ofir', 'אופיר', 'ofi']) expect(shown(q), q).toEqual(['Ofir Hadad', 'אופיר חדד']);
    for (const q of ['ofer', 'עופר', 'ofe']) expect(shown(q), q).toEqual(['Ofer Golan', 'עופר גולן']);
  });
  it('how close it is', () => {
    expect([nameFit('Ofir Hadad', 'אופיר'), nameFit('אופיר חדד', 'ofir'), nameFit('אופיר חדד', 'of')]).toEqual(['same', 'same', 'sounds']);
  });
  it.each([
    ['אלון', 'Alon'], ['אורן', 'Oren'], ['איתי', 'Itai'], ['איתי', 'Itay'], ['רועי', 'Roey'], ['רועי', 'Roi'], ['יובל', 'Yuval'],
    ['יונתן', 'Jonathan'], ['מיכל', 'Michal'], ['חיים', 'Chaim'], ['שרה', 'Sarah'], ['אלה', 'Ella'], ['נועה', 'Noa'],
    ['דנה', 'Dana'], ['דני', 'Danny'], ['רון', 'Ron'], ['רן', 'Ran'], ['תומר', 'Tomer'], ['תמר', 'Tamar'],
    ['סתיו', 'Stav'], ['זיו', 'Ziv'], ['אוהד', 'Ohad'], ['יוסף', 'Joseph'], ['מקס', 'Max'], ['לוי', 'Levi'], ['כץ', 'Katz'],
    ['מיכאל', 'Michael'], ['מאור', 'Maor'], ['רעות', 'Reut'], ['מאיה', 'Maya'], ['הורוביץ', 'Horowitz'], ['רבינוביץ', 'Rabinovich'],
    ['פרידמן', 'Friedman'], ['שוורץ', 'Schwartz'], ['גרינברג', 'Greenberg'], ['חדד', 'Hadad'],
    // Hebrew that leaves out an i or an o: the closed list.
    ['דוד', 'David'], ['מרים', 'Miriam'], ['יצחק', 'Itzhak'], ['כהן', 'Cohen'], ['משה', 'Moshe'], ['יעקב', 'Yaakov'],
    ['נעה', 'Noa'], ['עמרי', 'Omri'], ['ענבר', 'Inbar'], ['גלעד', 'Gilad'], ['יהונתן', 'Yonatan'], ['נעם', 'Noam'],
    ['גדעון', 'Gideon'], ['בעז', 'Boaz'], ['הלה', 'Hila'], ['ניקול', 'Nicole'], ['ג׳ון', 'John'],
    // Only the consonants: found, and last.
    ['כמאל', 'Kamal'], ['בילאל', 'Bilal'], ['מסעוד', 'Masoud'], ['יפעה', 'Yifa'], ['ג׳ורג׳', 'George'], ['פנחס', 'Pinhas'], ['סטיב', 'Steve'],
    ['איתן', 'Ethan'], ['ליאור', 'Leor'], ['נצן', 'Nitzan'],
  ])('%s and %s are one name, whichever is typed', (hebrew, latin) => {
    expect(finds(hebrew, `${latin} Demo`)).toBe(true);
    expect(finds(hebrew, `Demo ${latin}`)).toBe(true);
    expect(finds(latin.toLowerCase(), `${hebrew} דמו`)).toBe(true);
    expect(finds(latin.toLowerCase(), `דמו ${hebrew}`)).toBe(true);
  });
  it.each([
    ['רון', 'Ran'], ['רן', 'Ron'], ['תומר', 'Tamar'], ['תמר', 'Tomer'], ['דני', 'Dana'], ['דנה', 'Dani'],
    ['דינה', 'Dana'], ['גיל', 'Gal'], ['גל', 'Gil'], ['לירון', 'Liran'], ['רוני', 'Rina'], ['יעל', 'Yoel'],
    ['יעל', 'Eyal'], ['יואל', 'Yael'], ['דהן', 'Dan'], ['מאיר', 'Mor'],
    ['מיכל', 'Michael'], ['מיכאל', 'Michal'], ['מור', 'Maor'], ['מאור', 'Mor'], ['רות', 'Reut'], ['רעות', 'Ruth'], ['מאיה', 'Mia'],
  ])('%s and %s only look alike', (hebrew, latin) => {
    expect(finds(hebrew, latin)).toBe(false);
    expect(finds(latin.toLowerCase(), hebrew)).toBe(false);
  });
  it('the known limits, written down', () => {
    expect(finds('oran', 'אורן')).toBe(true); // a and e are not written in Hebrew
    expect(finds('עלי', 'Eli') && finds('אלי', 'Ali')).toBe(true);
    expect(finds('dan', 'דנה')).toBe(true); // the start of Dana
    expect([finds('ita', 'איתי'), finds('itai', 'איתי')]).toEqual([false, true]);
    expect(finds('דנה', 'Dan Gal')).toBe(false);
    expect([nameFit('נצן', 'nitzan'), nameFit('ניצן', 'nitzan')]).toEqual(['near', 'same']);
  });
  it('words in any order and either script; one letter says nothing in the other', () => {
    for (const [q, n] of [['גולן עופר', 'Ofer Golan'], ['ofer גולן', 'עופר גולן'], ['עופר ג', 'Ofer Golan'], ['yoch', 'יוחאי'], ['yoc', 'יוחאי']]) expect(finds(q, n), q).toBe(true);
    for (const q of ['עופר ל', 'ע', 'ע ג']) expect(finds(q, 'Ofer Golan'), q).toBe(false);
  });
  it('a long repeating text ends', () => {
    const long = `${'א'.repeat(39)}ב`, vowels = `${'a'.repeat(39)}z`;
    expect([finds(long, vowels), finds(vowels, long), finds('א'.repeat(200), 'Alon')]).toEqual([false, false, false]);
  });
});

it('the closest name first, equals in the order they came', () => {
  expect(ranked(['נצן בר', 'Gil Nitzani', 'ניצן בר', 'Nitzan Bar'], 'nitzan')).toEqual(['Nitzan Bar', 'ניצן בר', 'Gil Nitzani', 'נצן בר']);
  expect(ranked(['Gil Kofirman', 'Ofir Hadad', 'Ofer Golan', 'אופיר חדד'], 'ofir')).toEqual(['Ofir Hadad', 'אופיר חדד', 'Gil Kofirman']);
  expect(ranked(['Dori Pardan', 'Gil Kofirman', 'Ofer Golan', 'Ofir Hadad', 'Tal Zofirman', 'Yam Ofiri'], 'ofir')).toEqual(['Ofir Hadad', 'Yam Ofiri', 'Gil Kofirman', 'Tal Zofirman']);
  expect(ranked(['Ofir Hadad'], ' ')).toEqual([]);
});

it('a whole first or last name in either script comes before a longer name', () => {
  expect(ranked(['רונית לוי', 'Ron Gal', 'רון לוי', 'Gil Ron'], 'רון')).toEqual(['רון לוי', 'Ron Gal', 'Gil Ron', 'רונית לוי']);
  expect(ranked(['Ronit Levi', 'רון גל', 'Ron Levi'], 'ron')).toEqual(['Ron Levi', 'רון גל', 'Ronit Levi']);
  expect(ranked(['רון לויתן', 'Ron Levi', 'לוי רון'], 'רון לוי')).toEqual(['לוי רון', 'Ron Levi', 'רון לויתן']);
  // Still being typed: nobody's whole name, so the typed script first.
  expect(ranked(['Ronit Levi', 'רונית לוי'], 'רוני')[0]).toBe('רונית לוי');
  // Only the consonants are shared: last, after the longer names too.
  expect(ranked(['נצן בר', 'Gil Nitzani'], 'nitzan')).toEqual(['Gil Nitzani', 'נצן בר']);
});
