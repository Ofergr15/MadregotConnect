/**
 * The words of `one_line_reader_new` (lib/academy/one-line-reader.ts): ../quick-words.ts, where they are explained, and the
 * rules added since. The app has the same ones in ACPQuickWords.swift, name by name, and both are tested on one table of lines
 * (src/__tests__/fixtures/quick-text-lines-new.json; the app's copy is quick-text-lines.json). A rule changed here is changed there too.
 *
 * A line that a NEW rule touched is asked about, whatever it became (`askAboutNew`), except the four shapes in `sure`.
 */

import type { QuickSentence } from '../quick-words';
import { BARE_RE, CLOCK_RE, LENGTH_RE, cleanClocks, clockSec, matchedUnit, normalizeQuick, readWork, restStart, splitOutside, unitLength } from '../quick-text';

/** What a new rule touched, and whether it is one of the four shapes that need no question. */
interface Touched { text: string; sure: boolean }
type Asked = Omit<QuickSentence, 'text'> & { touched: Touched[] };
type Rule = [pattern: string, to: string];

/** {B} and {E}: no letter beside. A digit is fine: "20min". */
const TOKENS: Rule[] = [
  // A rule that was not in the reader before: what it touches is asked about.
  ['{NEW}', ''],
  // The same, where it has one meaning.
  ['{SURE}', ''],
  ['{HARDER}', String.raw`(?:{HOWLONG}\s+{HARDWORD}{E}|{HARDWORD}\s+{HOWLONG}{E}|(?:{HOWLONG}(?:\s+{EASYWORD})?|{EASYWORD}\s+{HOWLONG})\s+(?:ב-?\s*|ב?קצב\s+)?{C}|\d+x\d)`],
  ['{HARDWORD}', String.raw`(?:טמפו|(?:קצב\s+)?סף|קצב\s+מרתון|מהירה|מהיר)`],
  ['{EASYWORD}', String.raw`(?:(?:ריצה\s+)?(?:קלה|קל))`],
  // After "5x1000 4:30 דק׳" comes a rest with its amount, or the other packs' paces: the clock is the pace. Alone it can be the rest.
  ['{PACED}', String.raw`\s*{C}(?:\s*-\s*{C})?\s*(?:דקות|דק'|דק|{MIN})\s*(?:\(|,?\s*(?:(?:{REST}|{RESTS}|ג'וג|הליכה){E}[^,;+\d]*\d|{AMOUNT}\s*(?:{REST}|{RESTS}|ג'וג|הליכה){E}|(?:{REST}|{RESTS}|ג'וג|הליכה)\s+(?:דקה|דקתיים))|(?:\s+(?:{REST}|{RESTS}|ג'וג|הליכה){E}))`],
  ['{TONE}', String.raw`(?:(?:ריצה\s+)?(?:קלה|קל|ארוכה)|חימום|שחרור|טמפו|(?:קצב\s+)?סף|קצב\s+מרתון|מהירה|מהיר|easy|long|tempo|threshold|fast|hard)`],
  ['{SEC}', String.raw`(?:(?:שניות|שנ'|שנ|seconds?|secs?){E}(?!'))`],
  ['{NEXT}', String.raw`(?:{HOWLONG}\s+{EFFORT}{E}|{EFFORT}\s+{HOWLONG}{E}|\d+x\d)`],
  ['{HOWLONG}', String.raw`(?:{LEN}|שעה(?:\s+(?:וחצי|ורבע))?|שעתיים)`],
  ['{EFFORT}', String.raw`(?:(?:ריצה\s+)?(?:קלה|קל|ארוכה)|חימום|שחרור|צינון|טמפו|(?:קצב\s+)?סף|קצב\s+מרתון|מהירה|מהיר)`],
  ['{AMOUNT}', String.raw`(?:{C}|{N}(?:\s*{TIME}{E})?)`],
  ['{LEN}', String.raw`(?:{N}\s*(?:{TIME}|ק"מ|קמ|מטר|מ'))`],
  ['{START}', String.raw`((?:^|[,;+])\s*)`],
  ['{ALONE}', String.raw`(^|[,;+]\s*|[^\d\s,;+]\s+)`],
  ['{LEAD}', String.raw`(?:(?:{B}(?:at|pace)(?:\s+(?:an?\s+)?pace)?(?:\s+of)?|@)\s*:?\s*)`],
  ['{CC}', String.raw`(?:{C}(?:\s*-\s*{C})?)`],
  ['{MIN}', String.raw`(?:minutes?|mins?)`],
  ['{HOUR}', String.raw`(?:hours?|hrs?|h)`],
  ['{MILE}', String.raw`(?:miles?|mi)`],
  ['{KM}', String.raw`(?:kilomet(?:er|re)s?|kms?|ks?)`],
  ['{RESTS}', String.raw`(?:recover(?:y|ies)|rests?|breaks?)`],
  ['{REST}', String.raw`(?:מנוחה|מנוחות|התאוששות|הפסקה)`],
  ['{COUNT}', String.raw`(?:סטריידים|סטרייד|האצות|ספרינטים|גבעות|עליות)`],
  ['{SETS}', String.raw`(?:סטים|סדרות)`],
  ['{TIME}', String.raw`(?:דקות|דקה|דק'|דק|שניות|שנ'|שנ)`],
  ['{C}', String.raw`\d{1,2}:\d{2}`],
  ['{N}', String.raw`\d+(?:\.\d+)?`],
  ['{B}', String.raw`(?<![\u0590-\u05FFa-z])`],
  ['{E}', String.raw`(?![\u0590-\u05FFa-z])`],
];
const compiled = new Map<string, RegExp>();
function rx(pattern: string, flags = ''): RegExp {
  const key = `${flags}/${pattern}`;
  let re = compiled.get(key);
  if (!re) compiled.set(key, re = new RegExp(TOKENS.reduce((p, [name, body]) => p.replaceAll(name, () => body), pattern), flags));
  re.lastIndex = 0;
  return re;
}
const first = (pattern: string, s: string) => s.match(rx(pattern));
const has = (pattern: string, s: string) => rx(pattern).test(s);
const all = (pattern: string, s: string, to: string) => s.replace(rx(pattern, 'g'), to);
const each = (pattern: string, s: string, to: (...groups: Array<string | undefined>) => string) =>
  s.replace(rx(pattern, 'g'), (...m) => to(...(m as Array<string | undefined>)));
/** `asked`: where the touch of a {NEW} rule is written down. */
const run = (rules: Rule[], s: string, asked?: Asked) => rules.reduce((t, [pattern, to]) => {
  const sure = pattern.startsWith('{SURE}');
  if (asked && (sure || pattern.startsWith('{NEW}'))) for (const m of t.matchAll(rx(pattern, 'g'))) touch(asked, t, m.index!, m[0], sure);
  return all(pattern, t, to);
}, s);
/** The question shows the whole part it is about. */
function partAt(s: string, at: number, found: string): string {
  const from = at + found.match(/^[\s,;+]*/)![0].length;
  return tidy(s.slice(Math.max(...[...',;'].map((c) => s.slice(0, from).lastIndexOf(c))) + 1).split(/[,;]/)[0]);
}
function touch(asked: Asked | undefined, s: string, at: number, found: string, sure = false) {
  asked?.touched.push({ text: partAt(s, at, found), sure });
}
/** The one place that decides: a line with one touched part, of a sure shape, goes on. Any other new reading is a question. */
function askAboutNew(asked: Asked) {
  if (asked.touched.length === 1 && asked.touched[0].sure) return;
  for (const { text } of asked.touched) if (!asked.looks.some((l) => l.includes(text))) asked.looks.push(text);
}
/** The match replaced, in place. */
const put = (s: string, m: RegExpMatchArray, by = ' ') => s.slice(0, m.index) + by + s.slice(m.index! + m[0].length);
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

/** 4'05" · 30" · 3', in both languages. */
const MARKS: Rule[] = [
  [String.raw`(?<![\d:.])(\d{1,2})'([0-5]\d)(?!\d)"?`, '$1:$2'],
  [String.raw`(?<![\d:.])(1?\d{1,2}(?:-1?\d{1,2})?)\s?(?:"|'')(?![\u0590-\u05FFa-z\d])`, '$1 שניות'],
  [String.raw`(?<![\d:.])(1?\d{1,2}(?:\.\d)?(?:-1?\d{1,2})?)'(?![\u0590-\u05FFa-z\d'])`, '$1 דקות'],
];

// ── English ────────────────────────────────────────────────────────────────────────────

const NUMBERS: Rule[] = [
  [String.raw`{B}w/?u{E}`, 'warm up'],
  [String.raw`{B}c/?d{E}`, 'cool down'],
  [String.raw`{B}w/o{E}`, 'without'],
  [String.raw`{B}w/`, ' '],
  [String.raw`&`, ' and '],
  [String.raw`{B}plus{E}`, '+'],
  [String.raw`{B}(?:an?|one|1)\s+hour\s+and\s+a\s+half{E}`, '90 min'],
  [String.raw`{B}half(?:\s+an?|-)?\s*hour{E}`, '30 min'],
  [String.raw`(?<![\d.])(?:1/2|½|0\.5)[\s-]+(?=(?:marathon|mp){E})`, 'half '],
  [String.raw`(\d) 1/2(?!\d)`, '$1.5'],
  [String.raw`(?<!\d)1/2(?!\d)`, '0.5'],
  [String.raw`(?<!\d)1/4(?!\d)`, '0.25'],
  [String.raw`{B}half(?:\s+an?)?\s+mile{E}`, '0.5 mile'],
  [String.raw`{B}(?:an?|one)\s+(?=(?:{MILE}|{MIN}|{HOUR}|{KM}){E})`, '1 '],
  [String.raw`(\d)-(?=(?:{MIN}|{HOUR}|{MILE}|seconds?|secs?|met(?:er|re)s?|{KM}){E})`, '$1 '],
  [String.raw`(\d)\s+to\s+(\d)`, '$1-$2'],
  [String.raw`(?<![x\d.:])(\d+)\s*(?:sets?|rounds?)\s*(?:of\s*)?(?=\(?\d+x)`, '$1 סטים של '],
  [String.raw`(?<![x\d.:])(\d+)\s*(?:reps?|repeats?|sets?|times|rounds?)\s*(?:of\s*)?(?:x\s*)?(?=\d)`, '$1x'],
  [String.raw`(\d)\.([0-5]\d)(?=\s*(?:min\s*)?/\s*(?:{KM}|{MILE}){E})`, '$1:$2'],
  [String.raw`(?<![\d:.])(\d{1,2})\s*{MIN}\s*(?=(?:/|per\s)\s*(?:{KM}|{MILE}){E})`, '$1:00 '],
];
const PACES: Rule[] = [
  [String.raw`{LEAD}?({CC})\s*(?:{MIN}\s*)?(?:/|{B}per\s|{B}an?\s)\s*(?:1\s*)?{KM}{E}`, ' ב-$1 '],
];
const PACES_NO_UNIT: Rule[] = [
  [String.raw`(?<!\d)(\d+)\s*km?\s+((?:race\s+)?(?:pace|effort)){E}`, '$1k $2'],
  [String.raw`{LEAD}?({CC})\s*pace{E}`, ' ב-$1 '],
  [String.raw`{LEAD}({CC})`, ' ב-$1 '],
];
const WORDS: Rule[] = [
  [String.raw`\s*,?\s*{B}(?:and\s+then|then|followed\s+by|after\s+that){E}\s*,?\s*`, ', '],
  [String.raw`{B}(?:and|with)\s+(?=\d+x)|{B}and\s+(?=warm|cool)`, ', '],
  // "18km long and 5km tempo": two runs.
  [String.raw`{NEW}((?:{KM}|{MIN}|מטר|דקות)\s+(?:easy|long)(?:\s+run)?)\s+and\s+(?={N}\s*(?:{KM}|{MIN}|מטר|דקות){E})`, '$1, '],
  [String.raw`((?:{MIN}|{B}seconds?|{B}secs?|\ds)\s+)on{E}`, '$1'],
  [String.raw`{B}(?:warm(?:ing)?[\s-]?up|warmup)(?:\s+(?:jog|run|easy)){0,2}{E}`, 'חימום'],
  [String.raw`{B}(?:(?:cool(?:ing)?|warm)[\s-]?down|cooldown|warmdown)(?:\s+(?:jog|run|easy)){0,2}{E}`, 'שחרור'],
  [String.raw`{B}recovery\s+runs?{E}`, 'easy'],
  [String.raw`{B}(?:(?:easy|slow|light)\s+)?jog(?:ging)?\s+{RESTS}{E}`, "מנוחה ג'וג"],
  [String.raw`{B}{RESTS}\s+jog(?:ging)?{E}`, "מנוחה ג'וג"],
  [String.raw`{B}(?:(?:easy|slow)\s+)?walk(?:ing)?\s+{RESTS}{E}|{B}{RESTS}\s+walk(?:ing)?{E}`, 'מנוחה הליכה'],
  [String.raw`{B}stand(?:ing)?\s+{RESTS}{E}|{B}{RESTS}\s+standing{E}`, 'מנוחה עמידה'],
  [String.raw`{B}(?:easy|slow|light)\s+jog(?:ging)?{E}`, 'jog'],
  [String.raw`(?<!(?:half|semi)[\s-]{1,3}){B}(?:marathon\s+(?:pace|effort)|mp){E}`, 'קצב מרתון'],
  [String.raw`{B}tempo{E}`, 'טמפו'],
  [String.raw`{B}threshold{E}`, 'סף'],
  [String.raw`{B}(?:easy|slow|relaxed){E}`, 'קל'],
  [String.raw`{B}(?:hard|fast|quick){E}`, 'מהיר'],
  [String.raw`{B}intervals?{E}`, 'אינטרוולים'],
  [String.raw`{B}(?:hill\s+(?:repeats?|reps?|sprints?)|hills?|uphill){E}`, 'גבעות'],
  [String.raw`{B}strides?{E}`, 'סטריידים'],
  [String.raw`{B}sprints?{E}`, 'ספרינטים'],
  [String.raw`{B}long{E}`, 'ארוכה'],
  [String.raw`{B}(?:time\s+trial|tests?|tt){E}`, 'טסט'],
  [String.raw`{B}rests?{E}`, 'מנוחה'],
  [String.raw`{B}recover(?:y|ies){E}`, 'התאוששות'],
  [String.raw`{B}(?:breaks?|pause|off){E}`, 'הפסקה'],
  [String.raw`{B}jog(?:ging)?{E}`, "ג'וג"],
  [String.raw`{B}walk(?:ing)?{E}`, 'הליכה'],
  [String.raw`{B}stand(?:ing)?{E}`, 'עמידה'],
  [String.raw`(\d)\s*{MIN}{E}`, '$1 דקות'],
  [String.raw`(\d)\s*(?:seconds?|secs?|s){E}`, '$1 שניות'],
  [String.raw`(\d)\s*(?:met(?:er|re)s?|m){E}`, '$1 מטר'],
  [String.raw`(\d)\s*{KM}{E}(?!\s+(?:race\s+)?(?:pace|effort){E})`, '$1 ק"מ'],
  [String.raw`@\s*(?![\d\s])`, ' '],
  [String.raw`(\d+x{N}(?:\s*(?:מטר|ק"מ|דקות|שניות))?)\s+(?:reps?|repeats?){E}`, '$1'],
  [String.raw`{B}(?:in\s+)?between\s+(?:the\s+)?sets{E}`, 'בין הסטים'],
  [String.raw`{B}(?:in\s+)?between(?:\s+(?:reps?|repeats?|each(?:\s+rep)?))?{E}`, ' '],
  [String.raw`{B}(?:after\s+)?each(?:\s+rep)?{E}`, ' '],
  [String.raw`{B}(?:main\s+set|workout|session)\s*:?`, ' '],
  [String.raw`(?<!\dk\s)(?<!race\s)(?<!marathon\s){B}(?:pace|effort){E}`, ' '],
  [String.raw`{B}(?:with|and|the|of|at|for|to|from|an?|runs?|running){E}`, ' '],
  // A time before the rest word is the rest's, unless it is said to be a pace: "10x400 1:30 rest".
  [String.raw`(?<![@:])\s({C})\s+({REST}(?:\s+(?:ג'וג|הליכה|עמידה))?|ג'וג|הליכה|עמידה){E}(?!\s*\d)`, ' $2 $1 '],
];

// ── Hebrew (an English line is Hebrew by now) ──────────────────────────────────────────

const HOUR_WORDS: Rule[] = [
  [String.raw`{B}שעתיים\s+וחצי{E}`, '150 דקות'],
  [String.raw`{B}שעתיים\s+ורבע{E}`, '135 דקות'],
  [String.raw`{B}שעתיים{E}`, '120 דקות'],
  [String.raw`(?<![\d.:-])(\d)\s+שעות\s+וחצי{E}`, '$1.5 שעות'],
  [String.raw`{B}שעה\s+וחצי{E}`, '90 דקות'],
  [String.raw`{B}שעה\s+ורבע{E}`, '75 דקות'],
  [String.raw`{B}שלושת?\s+רבעי\s+שעה{E}`, '45 דקות'],
  [String.raw`{B}חצי\s+שעה{E}`, '30 דקות'],
  [String.raw`{B}רבע\s+שעה{E}`, '15 דקות'],
];
const HEBREW: Rule[] = [
  // Counts: never a distance.
  [String.raw`(?<![x\d.:-])(\d{1,2})\s+(?={COUNT}{E})`, '$1x '],
  // "- 6 האצות" and "חימום -6 האצות": a dash, not a range.
  [String.raw`{NEW}(?<=(?:^|\D)-)(\d{1,2})\s+(?={COUNT}{E})`, '$1x '],
  [String.raw`(?<![x\d.:-])(\d{1,2})\s*(?:חזרות|{SETS})\s*(?:של\s*)?(?=\d+(?!\d*x))`, '$1x'],
  // What starts a new part.
  [String.raw`\s*,?\s*{B}(?:ואז|אחר\s+כך|אחרי\s+זה|לאחר\s+מכן){E}\s*,?\s*`, ', '],
  [String.raw`\s*,?\s*{B}(?:עם|ועוד|ו-?)\s*(?=\d+x)`, ', '],
  [String.raw`{NEW}\s*,?\s*{B}כולל\s*(?=\d+x)`, ', '],
  [String.raw`{B}(?:בסוף|בסיום|לסיום){E}`, ' '],
  [String.raw`{B}ל-?\s*(?=\d)`, ' '],
  [String.raw`\s*,\s*(?=[^,]*{B}בין\s+ה?{SETS}{E})`, ' '],
  // "1000 טמפו" is metres: it was a thousand minutes.
  [String.raw`{NEW}{START}([5-9]\d{2}|[1-9]\d{3,4})\s+(?=(?:טמפו|(?:קצב\s+)?סף|קצב\s+מרתון){E})`, '$1$2 מטר '],
  // "8-10 easy" is kilometres, "20-30 tempo" minutes, as with one number.
  [String.raw`(?<![\d:.x-])(\d{1,2}-\d{1,2})\s+(?=(?:קל|קלה|ארוכה|ארוך|ריצה){E})`, '$1 ק"מ '],
  [String.raw`(?<![\d:.x-])((?:1[6-9]|[2-9]\d)-\d{2})\s+(?=(?:טמפו|סף|קצב){E})`, '$1 דקות '],
  [String.raw`((?<![\d:.x-]){N}(?:\s*(?:{TIME}|ק"מ|קמ|km))?\s+(?:קל|קלה|טמפו|סף|מהיר))\s+(?={N}(?:\s*(?:{TIME}|ק"מ|קמ|km))?\s+(?:קל|קלה|טמפו|סף|מהיר){E})`, '$1, '],
  // "200 הליכה", "הליכה 200": metres, as with a jog, and still asked about.
  [String.raw`{NEW}(?<![\d.:x-])([1-9]00)\s+(?=הליכה{E}(?!\s*\d))`, '$1 מטר '],
  [String.raw`{NEW}({B}הליכה)\s+([1-9]00)(?![\d:.x-])(?!\s*(?:{TIME}|מטר|מ'|ק"מ|קמ))`, '$1 $2 מטר'],
];
/** What a coach surely means by a line the grammar would build as another workout. Read so, and always asked about. */
const DOUBTFUL: Rule[] = [
  // "400x10": ten times 400. "3 דקות x 5" the same.
  [String.raw`{START}([1-9]\d{2,4}|{LEN})\s*x\s*(\d{1,2})(?![\d:.x])(?!\s*(?:{TIME}|ק"מ|קמ|מטר|מ'))`, '$1$3x$2 '],
  // "12 ק״מ: 2 קל, 8 טמפו, 2 קל": the total, and then its parts.
  [String.raw`^{LEN}\s*:\s*(?=\d)`, ''],
  // "10x(1 דק׳ מהיר + 1 דק׳ קל)", "6x3 דקות מהיר ו-2 דקות קל": the running between. From 5 minutes on it is the end.
  [String.raw`{START}(\d+x)\s*\(\s*([^()+,;]*\d[^()+,;]*?)\s*\+\s*({C}|{N}\s*{TIME})\s+(?:ריצה\s+)?(?:קלה|קל|ג'וג)\s*\)`, "$1$2$3 מנוחה ג'וג $4"],
  [String.raw`{START}(\d+x\s*(?:{C}|{N}\s*{TIME})(?:\s+{HARDWORD})?)\s*{B}ו-?\s*((?:[1-4]\s*(?:דקות|דק'|דק)|\d{2,3}\s*(?:שניות|שנ'|שנ)))\s+(?:קלה|קל){E}`, "$1$2 מנוחה ג'וג $3"],
  [String.raw`{START}(\d+x[^,;+()]*?)\s*{B}ו-?\s*(?={HOWLONG}\s+(?:קלה|קל){E})`, '$1$2, '],
  // "8 ק״מ קל ו-4 ק״מ ב-4:30", "50 דקות קל עם 5 דקות מהיר": two runs, not one at the harder of the two.
  [String.raw`({B}{EFFORT}{E})\s*{B}ו-?\s*(?={HOWLONG}\s+(?:ב-?\s*|ב?קצב\s+){C})`, '$1, '],
  [String.raw`({B}(?:קלה|קל){E})\s*{B}עם\s+(?={HOWLONG}\s+{HARDWORD}{E})`, '$1, '],
  // A set in the middle of a line with no comma: "2 ק״מ חימום 5x1000 מנוחה 2 דקות 2 ק״מ שחרור".
  [String.raw`((?:{HOWLONG}|(?<![\d.:x-])\d{1,2})\s+(?:חימום|קלה|קל)|{B}(?:חימום|קלה|קל)\s+(?:{HOWLONG}|\d{1,2}))\s*[-.|]?\s+(?=\d+x\d)`, '$1, '],
  [String.raw`({B}{REST}\s+{AMOUNT})\s*[-.|]?\s+(?=(?:{HOWLONG}|\d{1,2})\s+(?:שחרור|צינון|קלה|קל){E}|(?:שחרור|צינון)\s+\d)`, '$1, '],
  [String.raw`{START}(\d+x\d[^,;+()]*?)(?<!{REST})\s*[-.|]?\s+(?={HOWLONG}\s+(?:שחרור|צינון){E}|(?:שחרור|צינון)\s+{HOWLONG}{E})`, '$1$2, '],
  // "10x400 90 שניות", "10x400 ב-3:20 דקה", "5x1000 (3:50)": the rep is the metres, whatever the rest of it is.
  [String.raw`(\d+x[1-9]\d{2,3})\s+(?=(?:(?:ב-?\s*){CC}\s+)?(?:דקה|דקתיים|{N}\s*{TIME})\s*(?:$|[,;]))`, '$1 מטר '],
  [String.raw`(\d+x[1-9]\d{2,4})\s*(?=\(\s*{C})`, '$1 מטר '],
];
/** "10x400 ב-76 שניות", "ב-76": the time of the rep, which `fixSet` turns into a pace. "ב-330" can be 3:30, so from 150 up only with the word. */
const REP_SECONDS = String.raw`(\d+x[1-9]\d{2,3}(?:\s*(?:מטר|מ'))?\s+)ב-?\s*([1-9]\d{1,2})(?![\d:.])(\s*(?:שניות|שנ'|שנ){E})?(?!\s*(?:{TIME}|ק"מ|קמ|מטר|מ'|%))`;
function doubtful(s: string, asked: Asked): string {
  const t = DOUBTFUL.reduce((now, [pattern, by]) => {
    const m = first(pattern, now);
    if (!m) return now;
    const part = partAt(now, m.index!, m[0]);
    if (!asked.looks.some((l) => l.includes(part))) asked.looks.push(part);
    return all(pattern, now, by);
  }, s);
  return each(REP_SECONDS, t, (whole, set, n, unit) => {
    if (Number(n) >= 150 && !unit) return whole!;
    asked.touched.push({ text: tidy(whole!), sure: false });
    return `${set}ב-${clockText(Number(n))}`;
  });
}
/** The grammar takes a set only when the part starts with it: `גבעות 8x200` was 8 km. */
const SET_FIRST: Rule = [String.raw`^([^\d(+]*[^\d(+\s:])\s*:?\s*(\d+x)\s*(?=[\d(])`, '$2 $1 '];

/** `5x1000 + 2 קל`: outside brackets another set, or easy running, is a part of its own. */
const NEW_PART = String.raw`\+\s*(?=\d+x|(?:{N}\s*(?:{TIME}|ק"מ|קמ|km)?\s*)?(?:קל|קלה|שחרור){E})`;

/** Built whole or not at all: no part of such a sentence is a workout by itself. */
const WHOLE_ONLY = '{B}(?:סולם|פירמידה|ladder|pyramid){E}';
/** Not built: another sport, a run inside the run, "every 3 minutes", a count with nothing to count. */
const EVERY = String.raw`^(?:כל|every)\s+\d`;
const WHOLE_PART = [
  String.raw`{B}(?:קרוספיט|אופניים|שחייה|שחיה|פילאטיס|יוגה|cross[\s-]?fit|bike|cycling|swim|swimming|pilates|yoga){E}`,
  String.raw`{B}(?:מתוכם|מתוכן|אחרונים|אחרון|אחרונות|last|final){E}`,
  String.raw`^(?:\d+(?:-\d+)?\s*{TIME}\s+)?(?:של\s+)?(?:מתיחות|חיזוק|כוח){E}`,
  String.raw`^(?:כל|every)\s+\d`,
  String.raw`^\d+-\d+x`,
  String.raw`(?<![\d:.])\d+-\d+\s+{COUNT}{E}`,
  String.raw`(?<![x\d.:])\d+\s*(?:חזרות|{SETS}|reps?|repeats?|sets?|rounds?|times){E}`,
  String.raw`\d+x.*\d+x`,
  // "30 על 30 שניות": a run and a rest, or thirty times?
  String.raw`\d\s*על\s+\d`,
];
/** Taken out and named; what is around them is still read. */
const PHRASES = [
  // "שעה ו-10 ק״מ": a second length, straight after a time. Not "8x400, ו-2 ק״מ שחרור".
  String.raw`(?<=(?:דקות|שעות|שעה)\s)ו-?\s*{N}\s*(?:ק"מ|ק'מ|קמ|קילומטר|מטר|מ'){E}`,
  String.raw`{B}(?:דופק|hr|heart\s+rate)\s*(?:עד|מתחת\s+ל-?|מעל|under|below)?\s*(?:\d{2,3}(?:\s*-\s*\d{2,3})?%?)?(?:\s*bpm)?`,
  String.raw`{B}(?:קצב\s+)?(?:(?:ב?(?:חצי|מחצית)|(?<![\d.])(?:1/2|½|0\.5))[\s-]+ה?מרתון|(?:half|semi)[\s-]+(?:marathon|mp))(?:\s+(?:pace|effort))?{E}`,
  String.raw`{B}(?:כל|every)\s+(?:{C}|{N}(?:\s*{TIME})?)`,
];

// ── Numbers that change ────────────────────────────────────────────────────────────────

const MILE_M = 1609.344;
/** Seconds per km. Outside these a clock is not a pace. */
export const FASTEST_PACE = 150;
export const SLOWEST_PACE = 600;
const sec = (clock: string | undefined) => (clock ? clockSec(clock) : 0);
const clockText = (seconds: number) => {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const to = (b: string | undefined, make: (b: string) => string) => (b === undefined ? '' : `-${make(b)}`);

/** 7:00 a mile → 4:21 a km. */
function milePaces(s: string): string {
  const km = (clock: string) => clockText((sec(clock) * 1000) / MILE_M);
  return each(String.raw`{LEAD}?({C})(?:\s*-\s*({C}))?\s*(?:{MIN}\s*)?(?:/|{B}per\s|{B}an?\s)\s*(?:1\s*)?{MILE}{E}`, s,
    (_, a, b) => ` ב-${km(a!)}${to(b, km)} `);
}
/** "6x800 in 2:50" is the time of the rep: 3:33 a km. */
function repTimes(s: string): string {
  return each(String.raw`(\d+x)(\d{3,5})\s*(?:met(?:er|re)s?|m)?\s+in\s+({C})(?:\s*-\s*({C}))?(?!\s*(?:/|{MIN}|per))`, s, (whole, n, m, a, b) => {
    const perKm = (clock: string) => (sec(clock) * 1000) / Number(m);
    if (!(perKm(a!) >= FASTEST_PACE && perKm(a!) <= 480)) return whole!;
    return `${n}${m} מטר ב-${clockText(perKm(a!))}${to(b, (c) => clockText(perKm(c)))}`;
  });
}
function miles(s: string): string {
  const metres = (n: string) => String(Math.round(Number(n) * MILE_M));
  const reps = each(String.raw`(\d+x)\s*{MILE}{E}`, s, (_, n) => `${n}${metres('1')} מטר`);
  return each(String.raw`({N})(?:\s*-\s*({N}))?\s*{MILE}{E}`, reps, (_, a, b) => `${metres(a!)}${to(b, metres)} מטר`);
}
/** Hours with a number, in both languages. */
function hours(s: string): string {
  const minutes = (h?: string, m?: string) => String(Math.round(Number(h ?? 0) * 60 + Number(m ?? 0)));
  const H = '(?:{HOUR}|שעות|שעה)';
  const long = each(String.raw`(?<![\d:])(\d):([0-5]\d):[0-5]\d(?![\d:])`, s, (_, h, m) => `${minutes(h, m)} דקות`);
  let t = each(String.raw`(?<![\d:])(\d):([0-5]\d)\s*${H}{E}`, long, (_, h, m) => `${minutes(h, m)} דקות`);
  t = each(String.raw`{B}שעה\s+ו-?\s*(\d{1,2})(?:\s*(?:דקות|דק'|דק))?(?![\d:x.])(?!\s*(?:ק"מ|ק'מ|קמ|קילומטר|מטר|מ'|שנ|ש'|km|m))`, t, (_, m) => `${minutes('1', m)} דקות`);
  t = each(String.raw`({N})\s*{HOUR}\s*(?:and\s+)?(\d{1,2})\s*(?:{MIN}|m){E}`, t, (_, h, m) => `${minutes(h, m)} דקות`);
  t = each(String.raw`(\d+)h([0-5]\d)(?![\da-z])`, t, (_, h, m) => `${minutes(h, m)} דקות`);
  t = each(String.raw`({N})(?:\s*-\s*({N}))?\s*${H}{E}`, t, (_, a, b) => `${minutes(a)}${to(b, minutes)} דקות`);
  return all('{B}שעה{E}', t, '60 דקות');
}

// ── One line ───────────────────────────────────────────────────────────────────────────

/** The Latin the Hebrew grammar reads by itself (`800m`, `5 km`, `r 90`) is not English. */
const isEnglish = (line: string) => /[a-z]/.test(line.replace(/(?<![a-z])(?:km|m|min|sec|s|x|r)(?![a-z])/g, ' '));

/** Inside the brackets of a set a comma adds a part, it does not end the set. */
function bracketCommas(s: string): string {
  if (!/\d+x\s*\(/.test(s)) return s;
  let depth = 0;
  let out = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    out += depth > 0 && (ch === ',' || ch === ';') ? ' +' : ch;
  }
  return out;
}

function translate(raw: string, asked: Asked): string {
  let s = run(MARKS, raw.replace(/^[-•·]\s*/, '').replace(/(?<=ק)''(?=מ)/g, '"'));
  // "20m easy" is 20 minutes to one coach and 20 metres to another, as "10x60m" is; "400s" is the distance, or seconds.
  for (const p of [String.raw`(?<![\d.:])\d{1,2}\s?m{E}`, String.raw`(?<!\d)(?:[2-9]|\d{2,3})00\s?s{E}`]) {
    const m = first(p, s);
    if (m) asked.looks.push(m[0]);
  }
  s = each(String.raw`(?<![\d.:x])(\d{1,2})\s?m{E}|(?<=x)(1?\d)\s?m{E}`, s, (_, a, b) => `${a ?? b} דקות`);
  if (isEnglish(s)) {
    s = run(PACES, milePaces(repTimes(run(NUMBERS, s))));
    // Miles in the line and a pace with no unit: it can be a pace per mile.
    const m = has(String.raw`(?:\d|{B}){MILE}{E}`, s) ? first(String.raw`{LEAD}{CC}|{CC}\s*pace{E}`, s) : null;
    if (m) asked.looks.push(m[0]);
    s = run(WORDS, miles(hours(run(PACES_NO_UNIT, s))), asked);
  }
  s = run(HEBREW, doubtful(bracketCommas(hours(run(HOUR_WORDS, s))), asked), asked);
  if (!/\d+x\s*\(/.test(s)) s = all(NEW_PART, s, ', ');
  // "5:00-4:30": faster on the way, or anything between the two? No step says the first, so it is asked about.
  for (const m of s.matchAll(rx(String.raw`({C})\s*-\s*({C})`, 'g'))) if (sec(m[2]) < sec(m[1])) asked.looks.push(m[0]);
  return tidy(bracketCommas(s));
}

// ── The coach's other ways to say the same thing ───────────────────────────────────────

/** "1 ש׳" is an hour where a run stands. After `x` or a rest it can be seconds, and stays as typed. */
const HOURS_BEFORE = String.raw`(^|[,;+]\s*|{B}(?:קלה|קל|ארוכה|ריצה)\s+)`;
const HOURS_AFTER = String.raw`{E}(?!\s*(?:\d|ו|{REST}|ג'וג|הליכה))`;
/** A Hebrew line in the words the grammar and quick-known.ts know. Nothing here is a guess: each has one meaning. */
const SAID: Rule[] = [
  // Easy, in other words; "at an easy pace" beside an easy word says nothing new.
  [String.raw`{B}(?:קלות|קלילה|קליל|רגועה|רגוע|בנחת){E}`, 'קל'],
  [String.raw`({B}(?:קלה|קל|ארוכה|חימום|שחרור){E}[^,;+]*?)\s*{B}ב?קצב\s+(?:חופשי|נוח|קל){E}`, '$1'],
  [String.raw`{B}ב?קצב\s+(?:חופשי|נוח|קל){E}`, 'קל'],
  [String.raw`{B}ריצה\s+קל{E}`, 'ריצה קלה'],
  [String.raw`{B}ריצת\s+התאוששות{E}`, 'ריצה קלה'],
  [String.raw`{B}ריצת\s+(?=\d|(?:טמפו|סף|חימום|שחרור){E})`, ''],
  // What starts a new part, and the rest between the reps in many words.
  [String.raw`\s*,?\s*{B}(?:ואז|ואחר\s+כך|אחר\s+כך|אחרי\s+זה|לאחר\s+מכן){E}\s*,?\s*`, ', '],
  [String.raw`(\dx[^,;+]*?)\s*{B}עם\s+(?=(?:{REST}|(?:{C}|{LEN}|דקה|דקתיים)\s+(?:{REST}|קלה|קל)){E})`, '$1 '],
  [String.raw`({B}{REST}{E}[^,;+]*?)\s*{B}בין\s+(?:ה?חזרות|חזרה\s+לחזרה){E}`, '$1'],
  [String.raw`({B}{REST})\s+של\s+(?=\d)`, '$1 '],
  // "2 סטים של 5x400 מנוחה 1, מנוחה 3 בין הסטים": both rests are said.
  [String.raw`{START}([2-9])\s*{SETS}\s*(?:של\s*)?(\d+x[^,;+()]*?{REST}\s+{AMOUNT})\s*,?\s*(?:(?:{REST}\s+)?בין\s+ה?{SETS}\s*:?\s*(?:{REST}\s+)?({AMOUNT})|{REST}\s+({AMOUNT})\s*בין\s+ה?{SETS}{E})`, '$1$2x($3) מנוחה $4$5'],
  // Units and counts. "8,5 ק״מ" is one number, unless the first one ends a rest or a pace: "מנוחה 2,2 ק״מ קל".
  [String.raw`(?<![\d:.,])(?<!(?:{REST}|קצב|ג'וג|הליכה) )(\d{1,2}),(\d)(?=\s*(?:ק"מ|ק'מ|קמ|קילומטרים|קילומטר|km){E})`, '$1.$2'],
  [String.raw`{SURE}${HOURS_BEFORE}1\s*ש'\s+וחצי{E}`, '$1 90 דקות'],
  [String.raw`{NEW}${HOURS_BEFORE}2\s*ש'\s+וחצי{E}`, '$1 150 דקות'],
  [String.raw`${HOURS_BEFORE}1\s*ש'${HOURS_AFTER}`, '$1 60 דקות'],
  [String.raw`${HOURS_BEFORE}1\.5\s*ש'${HOURS_AFTER}`, '$1 90 דקות'],
  [String.raw`${HOURS_BEFORE}2\s*ש'${HOURS_AFTER}`, '$1 120 דקות'],
  [String.raw`({N})\s*(?:קילומטרים|קילומטר|ק'מ){E}`, '$1 ק"מ'],
  // "18 ק״מ ארוכה ו-5 ק״מ קצב מרתון": after the long run, or 5 of the 18? The "ו" stays, so it is asked about.
  [String.raw`({B}(?:ארוכה|ארוך|נפח){E}[^,;+]*?)\s*,?\s*{B}ו-?\s*(?={HARDER})`, '$1 ו, '],
  // "3 ק״מ חימום ו-2 ק״מ שחרור": the next part, when both have a length and a word of their own. A set needs only "ו-2 ק״מ שחרור" after it.
  // "שעה ו-10 ק״מ" has no word, and is asked about.
  [String.raw`((?:(?<![\d.:x-])|(?<=ו-)){HOWLONG}\s+{EFFORT}{E}(?:\s+(?:ב-?\s*|ב?קצב\s+)?{CC})?|{B}{EFFORT}\s+{HOWLONG}{E}(?:\s+(?:ב-?\s*|ב?קצב\s+)?{CC})?)\s*,?\s*{B}ו-?\s*(?={NEXT})`, '$1, '],
  [String.raw`{START}(\d+x[^,;+()]*?)\s*{B}ו-?\s*(?={HOWLONG}\s+(?:שחרור|צינון){E}|(?:שחרור|צינון)\s+{HOWLONG}{E})`, '$1$2, '],
  [String.raw`{START}ו-?\s*(?={NEXT})`, '$1'],
  [String.raw`(?<![x\d.:-])(\d{1,2})\s*חזרות\s*(?:של\s*)?(?=\d+(?!\d*x))`, '$1x'],
  // "5 על 1000". Not "30 על 30 שניות", which is a run and a rest.
  [String.raw`(?<![x\d.:-])(\d{1,2})\s*על\s+(?=(?:\d{3,5}(?![\dx:.])(?!\s*{TIME})|{N}\s*(?:ק"מ|ק'מ|קמ|קילומטר|מטר|מ'){E}))`, '$1x'],
  [String.raw`(?<![x\d.:-])(\d{1,2})\s+({COUNT})\s+של\s+({LEN}{E}|[1-9]\d{2}(?![\dx:.]))`, '$1x$3 $2'],
  [String.raw`{START}אינטרוול(?:ים)?\s*(?:של\s*)?:?\s*(?=\d+x)`, '$1'],
  [String.raw`{B}(קלה|קל|ארוכה|ריצה|טמפו|סף|חימום|שחרור)\s+של\s+(?=\d)`, '$1 '],
  [String.raw`{B}מתגברות{E}`, 'האצות'],
  // "a minute" with no number, only where a time stands.
  [String.raw`({C})\s+דקה\s+וחצי\s+(?=(?:{REST}|ג'וג|הליכה){E})`, '$1 90 שניות '],
  [String.raw`({C})\s+דקה\s+(?=(?:{REST}|ג'וג|הליכה){E})`, '$1 1 דקות '],
  [String.raw`({C})\s+דקתיים\s+(?=(?:{REST}|ג'וג|הליכה){E})`, '$1 2 דקות '],
  // "10x400 דקה מנוחה": after the bare metres of a rep too.
  [String.raw`{SURE}(\dx[1-9]\d{2,4})\s+דקה\s+וחצי\s+(?=(?:{REST}|ג'וג|הליכה){E})`, '$1 90 שניות '],
  [String.raw`{SURE}(\dx[1-9]\d{2,4})\s+דקה\s+(?=(?:{REST}|ג'וג|הליכה){E})`, '$1 1 דקות '],
  [String.raw`{SURE}(\dx[1-9]\d{2,4})\s+דקתיים\s+(?=(?:{REST}|ג'וג|הליכה){E})`, '$1 2 דקות '],
  [String.raw`(\dx)\s*דקה\s+וחצי{E}`, '$1 90 שניות'],
  [String.raw`(\dx)\s*דקה{E}`, '$1 1 דקות'],
  [String.raw`{ALONE}דקה\s+וחצי{E}`, '$1 90 שניות'],
  [String.raw`{B}חצי\s+דקה{E}`, '30 שניות'],
  [String.raw`({B}(?:{REST}|ג'וג|הליכה))\s+(?:של\s+)?דקה{E}`, '$1 1 דקות'],
  [String.raw`({B}(?:{REST}|ג'וג|הליכה))\s+(?:של\s+)?דקתיים{E}`, '$1 2 דקות'],
  [String.raw`{ALONE}דקה\s+(?=(?:{REST}|ג'וג|הליכה|קלה|קל){E})`, '$1 1 דקות '],
  [String.raw`{ALONE}דקתיים\s+(?=(?:{REST}|ג'וג|הליכה|קלה|קל){E})`, '$1 2 דקות '],
  [String.raw`({B}{REST})\s+([1-9]\d{2})\s+(ג'וג|הליכה){E}`, '$1 $3 $2 מטר'],
  [String.raw`({B}{REST})\s+({C}|{N}\s*(?:{TIME}|מטר|מ'))\s+(ג'וג|הליכה){E}`, '$1 $3 $2'],
  // A pace: a range in words, "per km" after it, and the word before it.
  [String.raw`(?<!"){B}(?:מ-?|בין)\s*({C})\s*(?:עד|ל-?)\s*({C})`, ' ב-$1-$2 '],
  [String.raw`({C})\s*{B}עד\s*({C})`, '$1-$2'],
  // Three packs' paces: the first is a pace too, with no word before it.
  [String.raw`([^\s\d:(x-]\s+)(?<!(?:{REST}|ג'וג|הליכה)\s)({CC})(?=\s*\(\s*{CC}\s*\)\s*\(\(\s*{CC}\s*\)\))`, '$1ב-$2'],
  [String.raw`(?:{B}(?:ב-?|בקצב|קצב)\s*(?:של\s*)?:?\s*)?({CC})\s*(?:דקות|דק'|דק)?\s*(?:/|{B}ל-?)\s*(?:ק"מ|קמ|קילומטר|km){E}`, ' ב-$1 '],
  [String.raw`{B}(?:קצב|בקצב(?=\s*(?:של|:|ב-)))\s*(?:של\s*)?:?\s*(?:ב-?\s*)?(?={C})`, ' ב-'],
  [String.raw`@\s*(?={C})|{B}ב\s+(?={C})`, ' ב-'],
  [String.raw`{B}ריצה\s+(?=(?:ב-?|בקצב\s+){C})`, ''],
  [String.raw`{B}ריצה\s+(?={LEN}\s+(?:ב-?|בקצב\s+){C})`, ''],
];
/** With no set in the line: `+` starts the next part, and a recovery that has a pace is a run. */
const SAID_RUNS: Rule[] = [
  [String.raw`\s*\+\s*`, ', '],
  [String.raw`{START}({LEN})\s+התאוששות\s+(?=(?:ב-?|בקצב\s+){C})`, '$1$2 קל '],
];
/** `6 ק"מ טמפו 4:15`: a clock at the end of a part that has its length and its word. `10 ק"מ 5:30` is asked about. */
const PACE_AT_END = String.raw`((?<![x\d.:-]){LEN}\s+(?:ריצה\s+)?(?:קלה|קל|ארוכה|טמפו|(?:קצב\s+)?סף|קצב\s+מרתון|חימום|שחרור)\s+)({C})(\s*-\s*{C})?(?=\s*(?:$|[,;]))`;
/** "קצב 5", "קצב 4.50". Not "קצב 5 ק"מ", which is a race. */
const PACE_NUMBER = String.raw`{B}(ב?קצב)\s*(?:של\s*)?:?\s*([3-9])(?:\.([0-5]\d))?(?![\d:.x-])(?!\s*(?:{TIME}|ק"מ|ק'מ|קמ|ק|קילומטר|km|k|x))`;

/** "שעה ו-20", in minutes. Not "שעה ו-2 ק״מ", and not "חצי שעה ו-10". */
const HOUR_AND = String.raw`{B}(?<!(?:חצי|רבע|רבעי) )שעה\s+ו-?\s*(\d{1,2})(?![\d:x.])(?:\s*(?:דקות|דק'|דק){E})?(?!\s*(?:ק"מ|ק'מ|קמ|קילומטר|מטר|מ'|שנ|ש'|km|m))`;

/** "שעה ו-10 דק׳ טמפו": seventy minutes of tempo, or an hour easy and then ten? With a hard word straight after it, it is asked about. */
const HOUR_AND_HARD = String.raw`${HOUR_AND}\s*(?:ריצת\s+)?{HARDWORD}{E}`;
/** "5x1000 3:00 דקה מנוחה": a rest of three minutes, or a pace and a minute? From 3:00 down, with no "ב-" before it, it is asked about. */
const CLOCK_THEN_MINUTE = String.raw`x[1-9]\d{2,4}(?:\s*(?:מטר|מ'))?\s+({C})\s+דקה\s+(?=(?:{REST}|ג'וג|הליכה){E})`;
/** "5x1000 3:00" with no rest said after it: three minutes a kilometre, or three of rest? */
const CLOCK_ALONE_IN_SET = String.raw`\d+x[1-9]\d{2,4}(?:\s*(?:מטר|מ'))?\s+({C})\s*(?=$|\)|[,;+](?!\s*(?:(?:{AMOUNT}|דקה|דקתיים)\s*)?(?:{REST}|ג'וג|הליכה){E}))`;

/**
 * "מנוחה 1:30 דק׳": a minute and a half. It was thirty minutes: the grammar took the "30 דק׳". Beside a pace the word says nothing.
 * Not straight after a bare "4x10": `4x10 2:00 דקות מנוחה` stays as it was, ten minutes and a rest of two.
 */
const CLOCK_MINUTES = String.raw`((?:(?:{B}(?:ב-?|ל-?|מ-?|עד|at|in|(?:ב?קצב|pace)\s*(?:(?:של|of){E})?\s*:?)|@|x[1-9]\d{2,4}(?:\s*(?:מטר|מ'))?(?:\s+{TONE})?(?={PACED})|(?:ק"מ|קמ|{KM})(?:\s+{TONE})?)\s*)?)(?<![\d:.])(?<!\d-)(?<!x\s?\d{1,2}\s{0,3}(?:(?:@|at|ב-?)\s?)?)({C})(\s*-\s*{C})?\s*(?:דקות|דק'|דק|{MIN}){E}(?!'|\s*(?:/|pace|{B}(?:per|an?|ל-?\s*(?:ק|km))))`;
/** "מנוחה 1:30 דקה", "6x1:30 שניות": the word is the wrong one, the clock is not. Not "6x3:00 דקה", which can be the rest. */
const CLOCK_WORD = String.raw`((?:{B}(?:{REST}|{RESTS}|ג'וג|הליכה)\s+(?:(?:של|of)\s+)?)|\d+x)({C})\s*(?:{SEC}|(?<!x{C}\s?)דקה{E}(?!\s+וחצי))(?!\s*(?:{REST}|{RESTS}|ג'וג|הליכה|jog|walk){E})`;
/** "8x400 1:30 שניות מנוחה": the grammar took the 400 for seconds. */
const CLOCK_SECONDS_REST = String.raw`(x[1-9]\d{2,4}\s+{C})\s*{SEC}(?=\s+(?:{REST}|{RESTS}){E})`;
/** "6x3 1:00 דקה מנוחה": the count of minutes is the 3, and the clock is the rest's. */
const CLOCK_MINUTE_REST = String.raw`(x\s?\d{1,2})\s+({C})\s*דקה\s+(?=(?:{REST}|{RESTS}){E})`;
/** "at a 4:30 min pace". */
const CLOCK_BEFORE_PACE = String.raw`({C})\s*{MIN}\s+(?=pace{E})`;
/** The clock of a set or a rest is a length. Anywhere else "5:00 דק׳ קל" is five minutes, or a pace. */
const LED = String.raw`(?:\d+x|{B}(?:{REST}|{RESTS}|ג'וג|הליכה)\s*:?\s*(?:(?:של|of)\s+)?)$`;
const RESTS_NEXT = String.raw`^\s*(?:{REST}|{RESTS}|ג'וג|הליכה){E}`;
/** What stands before the clock in the shapes that need no question: a rest word; a set; the start of a run. */
const SURE_REST = '{B}(?:{REST}|{RESTS})\\s*$';
const SURE_REP = String.raw`(?:^|[,;+])\s*\d+x\s*$`;
const SURE_RUN = '(?:^|[,;+])\\s*$';
const inWords = (clock: string | undefined) => (sec(clock) % 60 ? `${sec(clock)} שניות` : `${sec(clock) / 60} דקות`);
/** One of: `מנוחה 1:30 דק׳` · `6x2:30 דקות`, up to nine minutes · `20:00 דקות טמפו`, over ten. */
function sure(before: string, clock: string, after: string): boolean {
  return has(SURE_REST, before) || (has(SURE_REP, before) && sec(clock) < 600)
    || (has(SURE_RUN, before) && sec(clock) > SLOWEST_PACE && !has(RESTS_NEXT, after));
}
function clockMinutes(line: string, asked?: Asked): string {
  let s = line;
  for (const [pattern, to] of [[CLOCK_SECONDS_REST, '$1'], [CLOCK_BEFORE_PACE, '$1 '], [CLOCK_MINUTE_REST, "$1 דקות מנוחה $2 "]]) s = run([[`{NEW}${pattern}`, to]], s, asked);
  const now = s;
  s = now.replace(rx(CLOCK_MINUTES, 'g'), (whole: string, lead: string, a: string, b: string | undefined, at: number) => {
    const before = now.slice(0, at);
    const after = now.slice(at + whole.length);
    touch(asked, now, at, whole, !lead && !b && sure(before, a, after));
    // Said to be the pace: beside a rest word with no time of its own it would be taken for the rest.
    if (/^(?:x|k|ק"?מ)/.test(lead)) return `${lead.trimEnd()} ב-${a}${b ?? ''}`;
    if (lead || b) return `${lead}${a}${b ?? ''}`;
    const paceToo = sec(a) >= FASTEST_PACE && sec(a) <= SLOWEST_PACE && !has(LED, before) && !has(RESTS_NEXT, after);
    // Minutes with a point are in no form that goes on by itself (quick-known.ts).
    return paceToo ? `${(sec(a) / 60).toFixed(2).replace(/0$/, '')} דקות` : inWords(a);
  });
  const word = s;
  return word.replace(rx(CLOCK_WORD, 'g'), (whole: string, lead: string, a: string, at: number) => {
    touch(asked, word, at, whole);
    // "6x30:00 שניות" is thirty seconds, surely not half an hour.
    return /^\d\d:00$/.test(a) && !has('דקה{E}', whole) ? `${lead}${Number(a.slice(0, 2))} שניות` : `${lead}${inWords(a)}`;
  });
}

/**
 * "מנ׳ 2", "2 דק׳ מנ׳": the rest, written short. Written out before anything is read, so the line is the line with "מנוחה" in it, with
 * the same workout and the same questions. One that stands anywhere else stays, is no word we know, and is asked about.
 */
const REST_SHORT: Rule[] = [[String.raw`{B}מנ'\s*(?=\d|(?:דקה|דקתיים|חצי){E})`, 'מנוחה '], [String.raw`({AMOUNT}|דקה|דקתיים|וחצי)\s+מנ'(?![\u0590-\u05FFa-z\d])`, '$1 מנוחה']];
/** `line`: normalised. English has its own rules. */
export function sayPlain(typed: string, asked?: Asked): string {
  const line = clockMinutes(run(REST_SHORT, typed), asked);
  if (isEnglish(line)) return line;
  let s = each(PACE_NUMBER, line, (_, word, m, ss) => `${word} ${m}:${ss ?? '00'}`);
  for (const m of s.matchAll(rx(HOUR_AND_HARD, 'g'))) if (Number(m[1]) >= 5 && Number(m[1]) < 60) asked?.looks.push(m[0]);
  s = each(HOUR_AND, s, (whole, m) => (Number(m) >= 5 && Number(m) < 60 ? `${60 + Number(m)} דקות` : whole!));
  for (const m of s.matchAll(rx(CLOCK_THEN_MINUTE, 'g'))) if (sec(m[1]) <= 180) asked?.looks.push(`${m[1]} דקה`);
  for (const m of s.matchAll(rx(CLOCK_ALONE_IN_SET, 'g'))) if (sec(m[1]) <= 180) asked?.looks.push(m[0].trim());
  s = run(SAID, s, asked);
  if (!/\dx/.test(s)) {
    s = each(PACE_AT_END, run(SAID_RUNS, s), (whole, before, a, b) =>
      (sec(a) >= FASTEST_PACE && sec(a) <= SLOWEST_PACE ? `${before}ב-${a}${b ?? ''}` : whole!));
  }
  return s === line ? line : tidy(s);
}
const PACE_ONLY = String.raw`^(?:ב-?\s*|בקצב\s+){CC}$`;
/** Gets faster on the way: no step can say it, so it is named. In a repeat it is a stride. */
const PROGRESSION = String.raw`(?:{B}ב?קצב\s+)?{B}(?:מתגברת|מתגבר|פרוגרסיבית|פרוגרסיבי){E}`;

// ── One part of a line ─────────────────────────────────────────────────────────────────

const isSet = (s: string) => /^\d+x/.test(s);
const hasStrongRest = (s: string) => has('{B}{REST}{E}', s);
function isRestOnly(s: string): boolean {
  if (isSet(s)) return false;
  const value = String.raw`(?:{C}|{N}(?:\s*(?:{TIME}|מטר|מ'))?)`;
  if (has(String.raw`^(?:${value}\s*)?(?:ג'וג|הליכה)(?:\s+${value})?$`, s)) return true;
  const cut = restStart(s, false);
  return cut >= 0 && !/\d/.test(s.slice(0, cut));
}
/** Too long for a rest between reps: a run of its own. */
function isLong(s: string, minutes: number): boolean {
  const clock = s.match(CLOCK_RE);
  if (clock) return sec(clock[1]) >= minutes * 60;
  const length = s.match(LENGTH_RE);
  if (!length) return !/\d/.test(s);
  const v = unitLength(Number(length[1]), matchedUnit(length));
  return v.value >= (v.measure === 'time' ? minutes * 60 : 1000);
}
/** An English jog with no rest beside it is easy running; so is a long "recovery". */
function easyRun(s: string, isFirst: boolean): string {
  if (isSet(s)) return s;
  if (!hasStrongRest(s)) return isFirst || isLong(s, 5) ? all("{B}ג'וג{E}", s, 'קל') : s;
  return isFirst || isLong(s, 10) ? all('{B}התאוששות{E}', s, 'קל') : s;
}

/** `3 סטים של 4x400 מנוחה 1`, `2x(4x400 מנוחה 1) מנוחה 3` → the sets one after the other, the rest between them. */
function writeOut(s: string): string[] {
  let t = s;
  let between: string | undefined;
  const amount = String.raw`({C}|{N}(?:\s*{TIME})?)`;
  for (const p of [
    String.raw`(?:{REST}\s+)?{B}בין\s+ה?{SETS}\s*:?\s*(?:{REST}\s+)?${amount}`,
    String.raw`(?:{REST}\s+)?${amount}\s*(?:{REST}\s+)?בין\s+ה?{SETS}{E}`,
    String.raw`(?<=\))\s*{REST}\s*${amount}$`,
  ]) {
    const m = between === undefined ? first(p, t) : null;
    if (m) { between = m[1]; t = put(t, m); }
  }
  const m = first(String.raw`^(\d{1,2})(?:\s*{SETS}\s*(?:של\s*)?|x\s*)\(?\s*(\d+x[^()]*?)\s*\)?\s*$`, t);
  const n = Number(m?.[1]);
  if (!m || n < 1 || n > 10 || /\d+x.*\d+x/.test(m[2])) return [s];
  return Array.from({ length: n }, (_, i) => (i && between ? [`מנוחה ${between}`, m[2]] : [m[2]])).flat();
}

/** The distance a part names, in metres; null when it names none, or a time. */
function distanceOf(work: string): number | null {
  const s = work.replace(/\d{1,2}:\d{2}/g, ' ').replace(/^\d+x\s*/, '');
  const length = s.match(LENGTH_RE);
  if (length) {
    const v = unitLength(Number(length[1]), matchedUnit(length));
    return v.measure === 'distance' ? v.value : null;
  }
  const n = Number(s.match(BARE_RE)?.[1] ?? NaN);
  return n >= 100 ? n : n <= 42 ? n * 1000 : null;
}

/** `5 ק"מ ב-20:00`: the time of the whole distance, said as a pace. Always asked about. */
function wholeTime(work: string, asked: Asked): string | null {
  const c = first(String.raw`((?:{B}ב-?|@|{B}בקצב)?)\s*(?<!\dx)(?<![\d:])({C})(?:\s*-\s*({C}))?`, work);
  if (!c) return null;
  const a = sec(c[2]);
  const b = c[3] ? sec(c[3]) : a;
  const metres = distanceOf(work);
  if (Math.min(a, b) <= SLOWEST_PACE || (metres === null && !c[1])) return null;
  const perKm = (seconds: number) => (seconds * 1000) / metres!;
  if (metres !== null && perKm(a) >= FASTEST_PACE && perKm(a) <= SLOWEST_PACE) {
    asked.looks.push(c[0]);
    return put(work, c, ` ב-${clockText(perKm(a))}${c[3] ? `-${clockText(perKm(b))}` : ''} `);
  }
  asked.unread.push(c[0]);
  return put(work, c);
}

/** `2x20 סף` is minutes, `8x400 ב-1:20` the time of the rep, `6x3 דקות מהיר 2 קל` the running between. */
function fixSet(s: string, asked: Asked): string {
  let t = s;
  const bare = first(String.raw`^(\d+x\s*)(\d{1,2})\s+(?=(?:קצב\s+)?(?:סף|טמפו|מרתון){E})`, t);
  if (bare) {
    const n = Number(bare[2]);
    // `3x30 סף` can be seconds, `5x5 סף` minutes.
    // Fifteen of marathon pace are kilometres to one coach and minutes to another.
    if (n > 20 || (n >= 10 && t.includes('מרתון')) || (n >= 10 && parseInt(t, 10) * n >= 90) || (n > 3 && n < 10)) asked.looks.push(bare[0]);
    // Sixteen kilometres and more of it in one set are minutes.
    if (n >= 10 || (n > 3 && parseInt(t, 10) * n >= 16)) t = put(t, bare, `${bare[1]}${bare[2]} דקות `);
  }

  if (restStart(t.replace(/^\d+x/, ''), true) < 0) {
    const m = first(String.raw`^(\d+x\s*(?:{C}|{N}).*?)\s+({C}|{N})\s*({TIME})?\s+(?:ריצה\s+)?קלה?$`, t);
    const isClock = !!m?.[2].includes(':');
    // `1000 4:30 קל` is an easy pace; `3 דקות מהיר 2 קל` the running between.
    if (m && (m[3] !== undefined || (has(String.raw`^\d+x\s*(?:{C}|{N}\s*{TIME})`, t) && (isClock || Number(m[2]) <= 10)))) {
      asked.looks.push(t.slice(m[1].length));
      t = `${m[1]} מנוחה ג'וג ${m[2]} ${m[3] ?? (isClock ? '' : 'דקות')}`;
    }
  }

  const cut = restStart(t, true);
  let work = cut >= 0 ? t.slice(0, cut) : t;
  const rest = cut >= 0 ? t.slice(cut) : '';
  const timed = wholeTime(work, asked);
  if (timed !== null) return `${timed} ${rest}`;
  // The first time in `5x1:30` is the rep itself.
  const c = first(String.raw`(?<!\dx)(?<!\dx\s)(?:{B}ב-?|@|{B}בקצב)?\s*(?<![\d:])({C})(?:\s*-\s*({C}))?`, work);
  if (!c) return t;
  const a = sec(c[1]);
  const b = c[2] ? sec(c[2]) : a;
  const metres = Number(first(String.raw`^\d+x\s*(\d{3,5})(?!\d)`, work)?.[1] ?? 0);
  if (Math.min(a, b) >= FASTEST_PACE) {
    if (metres >= 600 && metres < 1000 && a < 180) asked.looks.push(c[0]);
    return t;
  }
  // `10x400 1:30 מנוחה`. With a "ב-" it is the rep's own time, and the rest has none.
  const ofRep = metres > 0 && has('^\\s*(?:{B}ב-?|@|{B}בקצב)', c[0]);
  if (ofRep && rest && !/\d/.test(rest) && !c[2] && !asked.touched.length) asked.touched.push({ text: tidy(t), sure: false });
  if (!ofRep && rest && !/\d/.test(rest) && !c[2]) return `${put(work, c)} ${rest} ${c[1]}`;
  const perKm = (seconds: number) => (metres ? (seconds * 1000) / metres : 0);
  if (perKm(Math.min(a, b)) >= FASTEST_PACE && perKm(Math.min(a, b)) <= 480) {
    asked.looks.push(c[0]);
    work = put(work, c, ` ב-${clockText(perKm(a))}${c[2] ? `-${clockText(perKm(b))}` : ''} `);
    // The other packs' times, in brackets beside it.
    work = each(String.raw`(\(\s*)({C})(?:\s*-\s*({C}))?`, work, (_, open, x, y) => `${open}${clockText(perKm(sec(x)))}${to(y, (v) => clockText(perKm(sec(v))))}`);
  } else if (!metres || Math.min(a, b) < 130) {
    asked.unread.push(c[0]);
    work = put(work, c);
  } else {
    asked.looks.push(c[0]);
  }
  return `${work} ${rest}`;
}

/**
 * h:mm beside `ארוכה` is hours, and beside `קל` when it is the whole sentence (not a warm-up). In a sentence with more in it `1:30 קל` is
 * a minute and a half, and asked about. A pace under 2:30 is no pace.
 */
function fixRun(s: string, alone: boolean, asked: Asked): string {
  if (isRestOnly(s)) return s;
  const cut = restStart(s, false);
  let work = cut > 0 ? s.slice(0, cut) : s;
  const rest = cut > 0 ? s.slice(cut) : '';
  const c = first(String.raw`((?:{B}ב-?|@|{B}בקצב)?)\s*(?<![\d:])({C})(?:\s*-\s*({C}))?`, work);
  if (!c) return s;
  const a = sec(c[2]);
  const b = c[3] ? sec(c[3]) : a;
  const easy = has('{B}(?:ארוכה|ארוך|קל|קלה|ריצה|חימום|שחרור){E}', work);
  if (!c[1] && easy && Math.min(a, b) >= 60 && Math.max(a, b) < 240 && !LENGTH_RE.test(work)) {
    // h:mm read as mm:ss is the same number, in minutes.
    const inHours = (alone && !has('{B}(?:חימום|שחרור){E}', work)) || has('{B}(?:ארוכה|ארוך){E}', work);
    if (!inHours) asked.looks.push(c[0]);
    work = put(work, c, ` ${a}${c[3] ? `-${b}` : ''} ${inHours ? 'דקות' : 'שניות'} `);
  } else {
    const timed = wholeTime(work, asked);
    if (timed !== null) {
      work = timed;
    } else if (Math.min(a, b) < FASTEST_PACE) {
      asked.unread.push(c[0]);
      work = put(work, c);
    }
  }
  return `${work} ${rest}`;
}

/** What is read from one part as it was written. */
function parts(part: string, alone: boolean, asked: Asked): string[] {
  const done: string[] = [];
  for (const one of writeOut(run([SET_FIRST], part))) {
    let s = one;
    if (WHOLE_PART.some((p) => has(p, s) && !(isSet(s) && p === EVERY))) { asked.unread.push(s); continue; }
    for (const p of PHRASES) {
      const m = first(p, s);
      if (m) { asked.unread.push(m[0]); s = put(s, m); }
    }
    const faster = isSet(s) ? null : first(PROGRESSION, s);
    if (faster) { asked.unread.push(faster[0]); s = put(s, faster); }
    s = tidy(isSet(s) ? fixSet(s, asked) : fixRun(s, alone, asked));
    if (!s) continue;
    if (isSet(s)) {
      const body = s.replace(/^\d+x\s*\(?/, '');
      const cut = restStart(body, true);
      if (!readWork(cut >= 0 ? body.slice(0, cut) : body, true).length) {
        asked.noLength.push(s.replace(/^(\d+)x/, '$1 '));
        continue;
      }
      if (s.includes("ג'וג") && s.includes('הליכה')) asked.looks.push(s);
    }
    done.push(s);
  }
  return done;
}

/** `200 קל`, `2 דקות קל`: too short for a run after the set. Its amount; null for a run. */
function shortEasy(s: string): string | null {
  const m = first(String.raw`^(?:ריצה\s+)?(?:קלה?\s+)?({C}|{N}(?:\s*(?:{TIME}|מטר|מ'))?)(?:\s+(?:ריצה\s+)?קלה?)?$`, s);
  if (!m || !has('{B}(?:קל|קלה){E}', s)) return null;
  const n = Number(m[1]);
  if (!Number.isNaN(n)) return n >= 100 && n < 1000 ? m[1] : null;
  return isLong(m[1], 5) ? null : m[1];
}

// ── The sentence ───────────────────────────────────────────────────────────────────────

export function readSentence(raw: string): QuickSentence {
  const plain = normalizeQuick(raw);
  const asked: Asked = { unread: [], noLength: [], looks: [], touched: [] };
  if (has(WHOLE_ONLY, plain)) return { text: '', noLength: [], looks: [], unread: [plain] };
  const made: Array<{ text: string; line: boolean }> = [];
  let joined = null as string | null;
  const lines = raw.split(/\r?\n/).map((l) => {
    const { text, bad } = cleanClocks(normalizeQuick(l));
    asked.unread.push(...bad);
    return sayPlain(text.trim(), asked);
  }).filter(Boolean);
  for (const line of lines) {
    const english = isEnglish(line);
    let typed = line;
    // A line that is only the count belongs to the next one.
    if (made.length && /^\d+x$/.test(made[made.length - 1].text)) typed = made.pop()!.text + line;
    const newLine = made.length > 0;
    if (/^\d+x$/.test(typed)) { made.push({ text: typed, line: newLine }); continue; }
    const typedParts = splitOutside(translate(typed, asked), /[,;]/);
    typedParts.forEach((part, i) => {
      const starts = newLine && i === 0;
      const alone = lines.length === 1 && typedParts.length === 1;
      // `40 דקות ריצה קלה, קצב 5:00`: the pace of what was just said, when that has none.
      const before = made[made.length - 1];
      if (before && has(PACE_ONLY, part) && !/:/.test(before.text) && /\d/.test(before.text) && restStart(before.text, isSet(before.text)) < 0) {
        before.text += ` ${part}`;
        return;
      }
      parts(english ? easyRun(part, !made.length) : part, alone, asked).forEach((p, j) => {
        const last = made[made.length - 1];
        if (j === 0 && last && isSet(last.text) && restStart(last.text, true) < 0) {
          if (isRestOnly(p) && (hasStrongRest(p) || !isLong(p, 5))) {
            // `3x45שנ, 2 דק מנוחה, 4x30שנ`: in Hebrew the rest is between the two sets, and asked about.
            if (!english && !starts && typedParts[i + 1] && isSet(run([SET_FIRST], typedParts[i + 1]))) {
              asked.looks.push(p);
              made.push({ text: p, line: starts });
              return;
            }
            // `5x1000 ב-4:05, מנוחה 2 דקות`: the rest of the set, not one rest after it.
            last.text += ` ${p}`;
            joined = p;
            return;
          }
          // `6x3 דקות מהיר, 2 דקות קל`: the running between the reps. It can be the end too.
          const amount = shortEasy(p);
          if (amount) {
            asked.looks.push(p);
            last.text += ` מנוחה ג'וג ${amount}`;
            return;
          }
        }
        // "5x1000, 5 min rest, 5x400": of the set, or between the two?
        if (joined && isSet(p)) asked.looks.push(joined);
        joined = null;
        made.push({ text: p, line: starts });
      });
    });
  }
  askAboutNew(asked);
  const list = (l: string[]) => l.map(tidy).filter(Boolean);
  return {
    text: made.map((m, i) => (i === 0 ? '' : m.line ? '\n' : ', ') + m.text).join('').replace(/(\d+x)\s+/g, '$1'),
    unread: list(asked.unread), noLength: list(asked.noLength), looks: list(asked.looks),
  };
}
