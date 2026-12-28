/**
 * One programme for the academy (drawing 156): the coach's text, taken apart into a text for each level. Pure.
 *
 * "רמות 6 ו־7" over some days = those days for both. What stands before the first level, or under "כל הרמות", is for all of them:
 * "בכל שלישי: חימום 2, שחרור 1.5" goes into every level's Tuesday, the warm-up before its workout and the rest after it.
 * What could not be placed is said (`notRead`), never dropped quietly.
 */

export interface LevelText { levels: number[]; text: string }
export interface ProgrammeText { parts: LevelText[]; /** Lines for all levels. */ common: string[] }
/** One day of a level: what to read, and the number that is not legible in it ("1?"). */
export interface DayText { day: number; text: string; said: string | null }

const NUMBERS = String.raw`\d{1,2}(?!\d)(?:\s*(?:,\s*ו?[-־–]?|ו[-־–]?|/|\+|&|and|עד|[-–־])\s*\d{1,2}(?!\d))*`;
const HEAD = new RegExp(String.raw`^[\s#*•]*[לב]?(?:רמה|רמות|דבוקה|דבוקות|levels?|packs?)\s*[:\-–]?\s*(${NUMBERS})(?![:.]\d)\s*[*]*\s*(?:[:\-–—]\s*)?(.*)$`, 'i');
const ALL = /^[\s#*•]*(?:ל?כל\s+ה?(?:רמות|דבוקות)|all\s+levels)\s*[:\-–]?\s*(.*)$/i;

/** "6 ו־7" → 6, 7; "6-8" → 6, 7, 8. */
export function levelNumbers(text: string): number[] {
  const out: number[] = [];
  const found = [...text.matchAll(/\d{1,2}/g)];
  found.forEach((m, i) => {
    const n = Number(m[0]);
    const before = found[i - 1];
    const between = before ? text.slice(before.index! + before[0].length, m.index!).trim() : '';
    if (before && /^(?:[-–־]|עד)$/.test(between)) for (let k = Number(before[0]) + 1; k < n; k++) out.push(k);
    out.push(n);
  });
  return [...new Set(out)];
}

export function splitLevels(text: string): ProgrammeText {
  const parts: LevelText[] = [];
  const common: string[] = [];
  let into: LevelText | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const all = ALL.exec(raw);
    const head = all ? null : HEAD.exec(raw);
    if (all) into = null;
    if (head) {
      into = { levels: levelNumbers(head[1]), text: '' };
      parts.push(into);
    }
    const line = (all ? all[1] : head ? head[2] : raw).trim();
    if (!line) continue;
    if (into) into.text += `${into.text ? '\n' : ''}${line}`;
    else common.push(line);
  }
  return { parts, common };
}

// ── the days ───────────────────────────────────────────────────────────────────────────

const DAY = String.raw`(?:יום\s+)?(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)`;
/** "ראשון 10 קל, שלישי 8×800": a day after a comma begins a line of its own. "שני" is a number too, so only before a digit or a word of a run. */
const NEXT_DAY = new RegExp(String.raw`[,;.]\s*(?=(?:ו[-־]?)?${DAY}\s*[:\-–]?\s*(?:\d|קל|קלה|ארוכה|ריצה|ריצת|מנוחה|חופש|טמפו|חימום|פארטלק|פרטלק|אינטרוולים)(?!\s*ק["״']?מ))`, 'g');
export const oneDayALine = (text: string): string => text.replace(NEXT_DAY, '\n');

const EACH_DAY = new RegExp(String.raw`^\s*ב?כל\s+(?:יום\s+)?(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)\s*[:\-–,]?\s*(.+)$`);
const DAY_NO: Record<string, number> = { ראשון: 0, שני: 1, שלישי: 2, רביעי: 3, חמישי: 4, שישי: 5, שבת: 6 };
const WARM = /(?<![\u0590-\u05FF])ה?חימום(?![\u0590-\u05FF])/;
const COOL = /(?<![\u0590-\u05FF])ה?(?:שחרור|צינון|קולדאון)(?![\u0590-\u05FF])/;
/** The plan's own title: "תוכנית אקדמיה, שבוע 3-9.1". */
const TITLE = /^(?:ה?תוכנית|ה?תכנית|שבוע|אקדמיה)[^\d]*(?:\d{1,2}(?:[./]\d{1,2})?(?:\s*[-–]\s*\d{1,2}(?:[./]\d{1,2})?)?(?:[./]\d{2,4})?)?\s*$/;

export interface ForAll { before: Map<number, string[]>; after: Map<number, string[]>; notRead: string[] }
/** The lines for all levels: a warm-up and a cool-down of a day are placed; of anything else it is only said that it is there. */
export function forAllLevels(common: string[]): ForAll {
  const out: ForAll = { before: new Map(), after: new Map(), notRead: [] };
  const put = (to: Map<number, string[]>, day: number, what: string) => to.set(day, [...(to.get(day) ?? []), what]);
  for (const line of common) {
    if (TITLE.test(line)) continue;
    const m = EACH_DAY.exec(line);
    const pieces = m ? m[2].split(/[,;]|\s\+\s/).map((p) => p.trim()).filter(Boolean) : [];
    if (!m || !pieces.length || !pieces.every((p) => (WARM.test(p) || COOL.test(p)) && !p.includes('?'))) { out.notRead.push(line); continue; }
    for (const p of pieces) put(WARM.test(p) ? out.before : out.after, DAY_NO[m[1]], p);
  }
  return out;
}

const HEBREW_DAY = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
/** Stands for a number nobody could read, so that the rest of the day is read as always. Taken out again (questions.ts). */
export const UNREAD_KM = 47;
/** "1?" by itself: a length. Not a part of a set ("8×?00") or of a pace ("4:?0"), whose reading would be a guess. */
const UNREAD = /(?<![\d:.,×xX*?])(?:\d{0,2}\?+\d{0,2})(?![\d:.×xX*?])(?:\s*(?:ק["״']?מ|km))?/i;

/**
 * The days of one level's text, each with what is for all levels in it. `days` / `before`: as the plan reader took the text apart
 * (lib/ai/parser readDays). Two workouts of one day stay two.
 */
export function daysToRead(days: Array<{ day: number; content: string }>, before: string, all: ForAll, isRest: (content: string) => boolean): { read: DayText[]; notRead: string[] } {
  const notRead = before ? before.split('\n').map((l) => l.trim()).filter((l) => l && !TITLE.test(l)) : [];
  const read: DayText[] = [];
  const done = new Set<number>();
  for (const { day, content } of days) {
    const body = content.replace(/\s*[,;]\s*$/, '').trim();
    if (!body || isRest(body)) continue;
    const token = UNREAD.exec(body);
    const rest = token ? body.replace(token[0], `${UNREAD_KM} ק״מ`) : body;
    if (rest.includes('?')) { notRead.push(`${HEBREW_DAY[day]} ${body}`); continue; }
    // Of a day with two workouts, the first has the warm-up.
    const first = !done.has(day);
    done.add(day);
    const warm = first && !WARM.test(body) ? all.before.get(day) ?? [] : [];
    const cool = first && !COOL.test(body) ? all.after.get(day) ?? [] : [];
    read.push({ day, text: `${HEBREW_DAY[day]}: ${[...warm, rest, ...cool].join(', ')}`, said: token ? token[0].replace(/\s.*$/, '') : null });
  }
  return { read, notRead };
}
