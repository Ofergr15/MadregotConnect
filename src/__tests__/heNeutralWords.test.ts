import { describe, expect, it } from 'vitest';
import he from '../../messages/he.json';

/**
 * The website's Hebrew speaks to and about people whose gender it does not know: a sentence is not written for a man alone.
 * Words that are chosen by gender (`{gender, select, …}`) have a text for each. What is written the same for everybody without
 * vowels ("רצת", "עשית", "שלך") is fine.
 */
const all: Array<[string, string]> = [];
const walk = (o: unknown, path: string[]) => {
  if (typeof o === 'string') all.push([path.join('.'), o]);
  else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, [...path, k]);
};
walk(he, []);

const word = (list: string) => new RegExp(`(?<![א-ת״׳])(?:${list})(?![א-ת״׳])`);
/** To the reader. */
const TO_A_MAN = word('ו?אתה|ש?אתה|היית רץ|תצטרך|תוכל|שתאשר|שתענה|הצטרף דרך|הצטרף לקבוצה|זכור|רענן את|ברוך הבא ל[א-ת]+');
/** About somebody named, or on the card of one person. */
const ABOUT_A_MAN = /\{name\}(?:<\/bdi>)? (?:לא )?(?:פספס|כתב|שלח|חזר|סיים|מצטרף|הצטרף)|הוא (?:יקבל|רואה\?|עוד לא נרשם)|לא נפתחה לו|חוסם אותו|^(?:עוד )?לא (?:רץ|נכנס|בחר)|^(?:פספס|ביקש)(?![א-ת])/;

/** One known reader, the owner; or a line that is about a thing and not a person. */
const KNOWN = new Set([
  'patrick.flowWhat_ofer', 'academyAdmin.paymentsSub', 'clubUpdatesPage.offForMembers', 'clubUpdatesAdmin.enabledOff',
  'champions.rejected', 'resultApprovals.mark_not_in_table', 'whatsNew.nothingPending',
]);

describe('the words of the website, for a person of unknown gender', () => {
  it.each([['to the reader', TO_A_MAN], ['about a person', ABOUT_A_MAN]])('%s: not for a man alone', (_n, rule) => {
    expect(all.filter(([k, v]) => !KNOWN.has(k) && !/\{(?:gender|who), select/.test(v) && rule.test(v)).map(([k, v]) => `${k}: ${v}`)).toEqual([]);
  });
});
