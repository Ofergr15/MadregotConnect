/**
 * Item 162: the words of the question after a run, which a coach may change in the app. Only WORDS: what is stored stays
 * the effort number 1-10 and one of `VS_PLAN_VALUES`, so old answers, the alert at 9-10 and the pain rules mean the same.
 * The pain question is not here on purpose. Pure, for the server and a page alike.
 */
export const VS_PLAN_VALUES = ['easier', 'as_planned', 'harder', 'unfinished'] as const;
export type VsPlanValue = (typeof VS_PLAN_VALUES)[number];
export const EFFORT_VALUES = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] as const;
export type EffortValue = (typeof EFFORT_VALUES)[number];
export const SCALE_ENDS = ['low', 'mid', 'high'] as const;

export interface QuestionWords {
  /** The card's title, and the 07:30 push. */
  question: string;
  effortQuestion: string;
  planQuestion: string;
  /** Under the row of numbers: its two ends and the middle. */
  scale: Record<(typeof SCALE_ENDS)[number], string>;
  /** What each number says once it is picked. */
  effort: Record<EffortValue, string>;
  vsPlan: Record<VsPlanValue, string>;
}

/** Word for word what the app has built in (FeedbackModel.swift, FeedbackViews.swift). */
export const DEFAULT_WORDS: QuestionWords = {
  question: 'איך היה?',
  effortQuestion: 'כמה קשה היה?',
  planQuestion: 'ביחס למה שתוכנן',
  scale: { low: 'קל מאוד', mid: 'בינוני', high: 'מקסימלי' },
  effort: {
    1: 'קל מאוד — כמו הליכה', 2: 'קל — אפשר לדבר בחופשיות', 3: 'נוח — שיחה רגילה', 4: 'בינוני — עדיין מדברים', 5: 'בינוני — משפטים קצרים',
    6: 'מאתגר — משפטים קצרים', 7: 'קשה — אפשר לדבר במילים בודדות', 8: 'קשה מאוד — כמעט בלי לדבר', 9: 'כמעט מקסימלי', 10: 'מקסימלי — לא יכולתי יותר',
  },
  vsPlan: { easier: 'קל מהצפוי', as_planned: 'כמו שתוכנן', harder: 'קשה מהצפוי', unfinished: 'לא סיימתי' },
};

export const WORD_LIMITS = { question: 60, effortQuestion: 60, planQuestion: 60, scale: 16, effort: 40, vsPlan: 24 } as const;

// Marks that turn the reading direction or are not seen at all, and line breaks: one line of plain text.
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g;
// Any address, in any alphabet and whatever its ending: a dot (a wide one too) with a word right after it. A sentence has a space there.
const LINK = /:\/\/|[\p{L}\p{N}_-][.\u3002\uff0e\uff61]\p{L}{2,}/u;
const clean = (v: string) => v.replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim();

export type WordsProblem = 'not_text' | 'empty' | 'too_long' | 'link' | 'same';
export type WordsChecked = { ok: true; words: QuestionWords } | { ok: false; field: string; problem: WordsProblem };

/**
 * What an editor sent, trimmed. A field that is not there keeps today's default; a value or an option that is not ours is
 * refused, as is a text with nothing in it, one that is too long, a link, and two answers to one question that read the same.
 */
export function checkWords(input: unknown): WordsChecked {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, field: 'words', problem: 'not_text' };
  const given = input as Record<string, unknown>;
  const stop = (field: string, problem: WordsProblem) => ({ ok: false as const, field, problem });
  const unknown = Object.keys(given).find((k) => !(k in DEFAULT_WORDS));
  if (unknown) return stop(unknown, 'not_text');
  const words = structuredClone(DEFAULT_WORDS);

  const one = (field: string, v: unknown, most: number): string | WordsChecked => {
    if (typeof v !== 'string') return stop(field, 'not_text');
    const text = clean(v);
    if (!text) return stop(field, 'empty');
    if ([...text].length > most) return stop(field, 'too_long');
    return LINK.test(text) ? stop(field, 'link') : text;
  };
  for (const key of ['question', 'effortQuestion', 'planQuestion'] as const) {
    if (given[key] === undefined) continue;
    const text = one(key, given[key], WORD_LIMITS[key]);
    if (typeof text !== 'string') return text;
    words[key] = text;
  }
  for (const key of ['scale', 'effort', 'vsPlan'] as const) {
    if (given[key] === undefined) continue;
    const list = given[key], into = words[key] as Record<string, string>;
    if (!list || typeof list !== 'object' || Array.isArray(list)) return stop(key, 'not_text');
    for (const [value, v] of Object.entries(list)) {
      if (!Object.hasOwn(into, value)) return stop(`${key}.${value}`, 'not_text');
      const text = one(`${key}.${value}`, v, WORD_LIMITS[key]);
      if (typeof text !== 'string') return text;
      into[value] = text;
    }
    const seen = new Set<string>();
    for (const [value, text] of Object.entries(into)) {
      if (seen.has(text)) return stop(`${key}.${value}`, 'same');
      seen.add(text);
    }
  }
  return { ok: true, words };
}

export const isDefault = (w: QuestionWords): boolean => {
  const flat = (x: QuestionWords) => JSON.stringify([x.question, x.effortQuestion, x.planQuestion, SCALE_ENDS.map((k) => x.scale[k]), EFFORT_VALUES.map((k) => x.effort[k]), VS_PLAN_VALUES.map((k) => x.vsPlan[k])]);
  return flat(w) === flat(DEFAULT_WORDS);
};
