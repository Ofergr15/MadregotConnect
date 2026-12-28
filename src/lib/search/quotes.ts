import { containsPattern } from '@/lib/db/like';

/**
 * Straight, curly and Hebrew marks (geresh, gershayim) are one mark when searching: an iPhone types curly ones, a watch or
 * a website straight ones. Names have their own rule (lib/search/rank.ts), which leaves the marks out.
 */
const SINGLE = /['\u2018\u2019\u02bc\u05f3`\u00b4]/g;
const DOUBLE = /["\u201c\u201d\u201e\u05f4]/g;
const plain = (s: string) => s.replace(SINGLE, "'").replace(DOUBLE, '"');

export interface QuoteSearch {
  /** For ILIKE. A mark is any one character here, so what comes back goes through `keeps`. */
  pattern: string;
  /** The marks were typed: more rows are read, because some of them only look alike to the database. */
  marks: boolean;
  /** One of these texts really has what was typed, with any mark of the same kind. Nothing to check without marks. */
  keeps: (...texts: Array<string | null | undefined>) => boolean;
}

export function quoteSearch(q: string): QuoteSearch {
  const typed = plain(q).toLowerCase();
  const marks = /['"]/.test(typed);
  return {
    pattern: containsPattern(q).replace(SINGLE, '_').replace(DOUBLE, '_'),
    marks,
    keeps: (...texts) => !marks || texts.some((t) => !!t && plain(t).toLowerCase().includes(typed)),
  };
}
