import { openFinals, soundFit } from './name-sound';

/**
 * A member's name against the typed text (item 139; question 23). Inside one script the letters decide: "ofir" does not
 * show "Ofer", but i and y are one letter (Itai, Itay). Between Hebrew and Latin letters the sound decides
 * (./name-sound.ts), so אלון finds "Alon" and "alon" finds אלון. Letter case, accents, niqqud, geresh marks and the closing
 * forms of letters are ignored.
 *
 * A copy of the app's rule, ios/Madregot/Features/People/PeopleSearch.swift: the app filters this answer with its own.
 */

/**
 * From the closest: every typed word starts some word of the name (`starts`), is a whole word of it in the other script or
 * with y for i (`same`), starts one that way (`sounds`); the letters are inside it (`contains`); only its consonants are
 * shared, between the scripts (`near`).
 */
export type NameFit = 'starts' | 'same' | 'sounds' | 'contains' | 'near';
const ORDER: NameFit[] = ['starts', 'same', 'sounds', 'contains', 'near'];
const MIN_LETTERS = 2;

/** Lowercase words without accents, niqqud and marks; a hyphen or a maqaf splits. */
const words = (s: string): string[][] => s.normalize('NFKD').replace(/[\u0300-\u036f\u0591-\u05bd\u05bf-\u05c7]/g, '').toLowerCase()
  .split(/[\s\-\u05be]+/).map((w) => [...w.replace(/['"\u2019\u05f3\u05f4.,]/g, '')]).filter((w) => w.length > 0);
const joined = (ws: string[][]) => ws.map((w) => w.join('')).join(' ');
const oneI = (s: string) => s.replace(/y/g, 'i');

/** A typed word against a word of the name, by the letters: as written first, then with y as i. */
function wordFit(typed: string[], own: string[]): NameFit | null {
  const t = typed.join(''), o = own.join('');
  if (o.startsWith(t)) return 'starts';
  return oneI(o) === oneI(t) ? 'same' : oneI(o).startsWith(oneI(t)) ? 'sounds' : null;
}

/** null = it does not answer. */
export function nameFit(name: string | null | undefined, query: string): NameFit | null {
  const typed = words(query), own = words(name || '');
  if (!typed.length || !own.length) return null;
  const typedLetters = typed.map(openFinals), ownLetters = own.map(openFinals);
  const text = joined(typedLetters), whole = joined(ownLetters);
  if (text.length < MIN_LETTERS) return null;
  if (` ${whole}`.includes(` ${text}`)) return 'starts';
  // One letter alone says nothing in the other script.
  const bySound = typed.some((t) => t.length >= 2);
  // Each typed word by its closest word of the name; the text is as close as its farthest word.
  let farthest: number | null = 0;
  for (let t = 0; t < typed.length; t += 1) {
    const each = own.map((n, i) => wordFit(typedLetters[t], ownLetters[i]) ?? (bySound ? soundFit(typed[t], n) : null))
      .filter((f): f is NameFit => f !== null).map((f) => ORDER.indexOf(f));
    if (!each.length) { farthest = null; break; }
    farthest = Math.max(farthest, Math.min(...each));
  }
  if (farthest !== null && ORDER[farthest] !== 'near') return ORDER[farthest];
  return oneI(whole).includes(oneI(text)) ? 'contains' : farthest === null ? null : 'near';
}

/** The order of a list. A whole first or last name, in either script, comes before a longer name that starts with the text. */
const PLACE: Record<NameFit, number> = { same: 1, starts: 2, sounds: 3, contains: 4, near: 5 };
const lettersOf = (s: string) => words(s).map((w) => openFinals(w).join(''));

/**
 * The rows whose name answers, the closest first; equals keep the order they came in. רון: "רון לוי", "Ron Gal", and then
 * "רונית לוי". The app (PeopleSearch.closestFirst) still puts every `starts` first, and orders this answer again.
 */
export function byNameRank<T extends { name?: string | null }>(rows: T[], query: string): T[] {
  const typed = lettersOf(query);
  const place = (name: string, fit: NameFit) => {
    if (fit !== 'starts') return PLACE[fit];
    const own = lettersOf(name);
    return typed.every((t) => own.includes(t)) ? 0 : PLACE.starts;
  };
  return rows.flatMap((row) => { const fit = nameFit(row.name, query); return fit ? [{ row, at: place(row.name || '', fit) }] : []; })
    .sort((a, b) => a.at - b.at).map((r) => r.row);
}
