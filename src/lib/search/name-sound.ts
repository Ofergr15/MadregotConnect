import { COMMON, KNOWN, SKELETON, SOUNDS } from './name-words';

/**
 * A typed word against a name's word in the OTHER script, by sound: Hebrew typed for a name saved in Latin letters, and
 * Latin typed for a name saved in Hebrew. Never inside one script: there the letters decide (./rank.ts).
 *
 * A copy, step by step, of the app's ios/Madregot/Features/People/NameSound.swift, with the same table of cases
 * (searchNameSound.test.ts). The app filters what the server sends with its own copy, so a change is made in both.
 *
 * The typed word has to be the start of the name's word. Hebrew does not write a and e, so those two may be skipped; i and
 * y need a written י, o and u need a written ו. So "ofir" is אופיר and never עופר, and "tomer" is never תמר. Common names
 * whose Hebrew leaves out an i or an o are in a closed list. What only shares its consonants comes last (`near`), unless
 * both are common names and the text is the other one: Tomer is תומר, so it is not תמר.
 */
export type SoundFit = 'same' | 'sounds' | 'near';
type Word = readonly string[];
/** Which side was typed; `whole` = both words to their end. */
type Way = 'typedHebrew' | 'typedLatin' | 'whole';

const FINALS: Record<string, string> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);
/** No name is this long; a longer word is not looked up. */
const MAX_LENGTH = 40;

/** The closing form of a letter as the ordinary one. */
export const openFinals = (word: Word): string[] => word.map((c) => FINALS[c] ?? c);

const starts = (word: Word, by: Word, at = 0): boolean => at + by.length <= word.length && by.every((c, i) => word[at + i] === c);
const equal = (a: Word, b: Word): boolean => a.length === b.length && starts(a, b);

const knownWords = KNOWN.map(([hebrew, latin]) => ({ hebrew: openFinals([...hebrew]), latin: latin.split(' ').map((l) => [...l]) }));
const common: string[][] = [...COMMON.map((w) => openFinals([...w])), ...knownWords.map((k) => k.hebrew)];

const isHebrew = (word: Word) => word.every((c) => SOUNDS[c] !== undefined || FINALS[c] !== undefined);
const isLatin = (word: Word) => word.every((c) => c >= 'a' && c <= 'z');

/** "x" as "ks", and a doubled consonant once. */
function latinSounds(word: Word): string[] {
  const out: string[] = [];
  for (const c of word) for (const n of c === 'x' ? ['k', 's'] : [c]) if (out[out.length - 1] !== n || VOWELS.has(n)) out.push(n);
  return out;
}

/** Both words lowercased, without accents and niqqud (./rank.ts `words`). null = not this name. */
export function soundFit(typed: Word, name: Word): SoundFit | null {
  if (!typed.length || !name.length || typed.length > MAX_LENGTH || name.length > MAX_LENGTH) return null;
  const typedHebrew = isHebrew(typed) && isLatin(name);
  if (!typedHebrew && !(isLatin(typed) && isHebrew(name))) return null;
  const [hebrew, latin] = typedHebrew ? [typed, name] : [name, typed];
  if (says(hebrew, latin, typedHebrew ? 'typedHebrew' : 'typedLatin')) return says(hebrew, latin, 'whole') ? 'same' : 'sounds';
  return sharesConsonants(typed, name) && !areTwoNames(hebrew, latin, typedHebrew) ? 'near' : null;
}

const says = (hebrew: Word, latin: Word, way: Way) => isKnown(hebrew, latin, way) || fits(hebrew, latin, way);

/** The common names each Latin word is said like. Kept, because one search asks it of every name: 2,000 words at the most. */
const saidLike = new Map<string, string[][]>();
function commonSaid(latin: Word, way: Way): string[][] {
  const key = `${way} ${latin.join('')}`;
  let said = saidLike.get(key);
  if (!said) {
    said = common.filter((c) => says(c, latin, way));
    if (saidLike.size >= 2000) saidLike.clear();
    saidLike.set(key, said);
  }
  return said;
}

/**
 * Both are common names and the Latin one is said like another of them. A Hebrew text of three letters or more stands for
 * every common name it starts.
 */
function areTwoNames(hebrew: Word, latin: Word, typedHebrew: boolean): boolean {
  const own = openFinals(hebrew);
  const isOwn = (c: Word) => equal(c, own) || (typedHebrew && own.length >= 3 && starts(c, own));
  if (!common.some(isOwn)) return false;
  const said = commonSaid(latin, typedHebrew ? 'whole' : 'typedLatin');
  return said.length > 0 && !said.some(isOwn);
}

/** The consonants of the typed word start those of the name; one consonant has to be all of it. */
function sharesConsonants(typed: Word, name: Word): boolean {
  if (typed.length < 2) return false;
  const own = [consonants(name, false), consonants(name, true)];
  return [consonants(typed, false), consonants(typed, true)].some((t) => t.length > 0 && own.some((w) => (t.length >= 2 ? starts(w, t) : equal(w, t))));
}

function consonants(word: Word, vavIsVowel: boolean): string[] {
  const w = openFinals(word);
  while (w.length && 'אהוי'.includes(w[w.length - 1])) w.pop();
  const out: string[] = [];
  for (let i = 0; i < w.length; i += 1) {
    const c = w[i], next = w[i + 1];
    let sound = SKELETON[c] ?? '';
    if (c === 't' && (next === 's' || next === 'z')) { sound = 'c'; i += 1; }
    else if (c === 's' && next === 'h') i += 1;
    else if ((c === 'c' || c === 'k') && next === 'h') { sound = ''; i += 1; }
    else if (vavIsVowel && (c === 'ו' || c === 'v' || c === 'w')) sound = '';
    for (const x of sound) if (out[out.length - 1] !== x) out.push(x);
  }
  return out;
}

/** The typed side is the start of a listed spelling (two letters or more), the name's side is the whole of one. */
function isKnown(hebrew: Word, latin: Word, way: Way): boolean {
  const own = openFinals(hebrew);
  if (own.length < 2 || latin.length < 2) return false;
  return knownWords.some((row) => (way === 'typedHebrew' ? starts(row.hebrew, own) : equal(row.hebrew, own))
    && row.latin.some((l) => (way === 'typedLatin' ? starts(l, latin) : equal(l, latin))));
}

function fits(hebrew: Word, latin: Word, way: Way): boolean {
  const heb = openFinals(hebrew), lat = latinSounds(latin);
  if (!heb.length || !lat.length) return false;
  const closed = FINALS[hebrew[hebrew.length - 1]] !== undefined; // ן ם ך ף ץ: the typed word is whole
  const silentStart = heb[0] === 'א' || heb[0] === 'ע';
  if (silentStart && !VOWELS.has(lat[0])) return false;

  // Every pair of places is tried once, so repeated letters can't make the work grow.
  const tried = new Set<number>();
  // `skipped`: the a or e, not written in Hebrew, that was passed over just before this place.
  const from = (i: number, j: number, skipped: string | null): boolean => {
    if (way !== 'typedLatin') {
      if (i === heb.length) return j === lat.length || (way === 'typedHebrew' && !closed);
    } else if (j === lat.length) {
      // "ofe" is not on its way to אופיר, nor "dana" to דני: the next letter is another vowel.
      return !(skipped !== null && i < heb.length && (heb[i] === 'י' || heb[i] === 'ו'));
    }
    if (i >= heb.length) return false;
    const place = (i * (lat.length + 1) + j) * 3 + (skipped === null ? 0 : skipped === 'a' ? 1 : 2);
    if (tried.has(place)) return false;
    tried.add(place);
    for (const sound of options(heb, i, lat, j, skipped)) {
      const s = [...sound];
      if (starts(lat, s, j) && from(i + 1, j + s.length, null)) return true;
      // Typing stopped inside "sh", "ch", "tz": a letter more completes it.
      const left = lat.length - j;
      if (way === 'typedLatin' && left > 0 && left < s.length && !VOWELS.has(s[0]) && s[0] !== 'y' && starts(s, lat.slice(j))) return true;
    }
    if (i > 0 && i === heb.length - 1 && heb[i] === 'ה' && ['a', 'e', 'ah', 'eh'].includes(lat.slice(j).join(''))) return true;
    if (j >= lat.length || (lat[j] !== 'a' && lat[j] !== 'e') || !(j > 0 || silentStart)) return false;
    // "ae" with nothing written between is two sounds: Michael is not מיכל.
    if (skipped !== null && skipped !== lat[j]) return false;
    return from(i, j + 1, lat[j]);
  };
  return from(0, 0, null);
}

/** The sounds of the letter in its place; '' = not heard there. */
function options(heb: Word, i: number, lat: Word, j: number, skipped: string | null): string[] {
  const c = heb[i];
  if (i === 0) {
    if (c === 'י') return ['yi', 'y', 'i', 'j'];
    if (c === 'ו') return ['v', 'w'];
    return SOUNDS[c] ?? [];
  }
  if (c === 'א' || c === 'ע') {
    // Inside a name it stands beside a vowel: מאור is Maor, not Mor. A closing אל is said "el" (Kamal is `near`): מיכאל is not Michal.
    if (!(j > 0 && (VOWELS.has(lat[j - 1]) || lat[j - 1] === 'y'))) return [];
    if (c === 'א' && i === heb.length - 2 && heb[i + 1] === 'ל') return skipped === 'e' || lat[j] === 'e' ? [''] : [];
    return SOUNDS[c];
  }
  const out = c === 'ו' && skipped !== null ? ['v', 'w'] : [...(SOUNDS[c] ?? [])];
  if (c === 'ז') out.push('s');
  // The surnames in ביץ: -witz, -vich, -vitch.
  if (c === 'ב' && equal(heb.slice(i), ['ב', 'י', 'צ'])) out.push('w');
  if (c === 'צ' && i >= 2 && equal(heb.slice(i - 2), ['ב', 'י', 'צ'])) out.push('ch', 'tch');
  const pair = (c === 'י' || c === 'ו') && c === heb[i - 1];
  // The י of a closing יו in a word of four letters or more: סתיו / Stav, not זיו / Ziv.
  const closing = c === 'י' && heb.length >= 4 && i === heb.length - 2 && heb[i + 1] === 'ו';
  if (pair || closing) out.push('');
  return out;
}
