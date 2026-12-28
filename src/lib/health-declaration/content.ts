import { createHash } from 'node:crypto';
import raw from '@/content/health-declaration.json';

/**
 * The club's health declaration (R119): its text and questions, from ONE file, src/content/health-declaration.json.
 * Every screen reads them from the server. A text that is empty, still has `[[`, misses a language or has version 0 is
 * not a declaration: `readyDeclaration` answers null and everything acts as if the switch were off.
 *
 * `approved` says who approved the text and on which day; null = nobody yet, and then nobody can sign it. Both are kept with
 * each signature. `version` is a whole number. Whoever signed an older one is asked again, so raise it whenever the meaning changes.
 */
export type DeclarationLocale = 'he' | 'en';
type Words = Record<DeclarationLocale, string>;

export interface Declaration {
  version: number;
  approved: { by: string; on: string };
  /** The declaration for somebody whose answers are all "no". */
  text: Words;
  /** The same for somebody who answered "yes": the first one would be untrue for them. */
  textYes: Words;
  /** `lead`: the line above a group of questions ("in the past year:"), the same on each of them. */
  questions: Array<{ id: string; lead?: Words | null } & Words>;
  /** The quiet card a "yes" opens. It blocks nothing. */
  afterYes: Words;
  confirm: Words;
}

/** What one person reads, in one language. */
export interface ShownDeclaration {
  text: string;
  textYes: string | null;
  questions: Array<{ id: string; lead: string | null; text: string }>;
  afterYes: string | null;
  confirm: string;
}

const written = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && !v.includes('[[') && !v.includes(']]');
const both = (v: unknown): v is Words => {
  const w = v as Partial<Words> | null | undefined;
  return !!w && written(w.he) && /[א-ת]/.test(w.he) && written(w.en) && !/[א-ת]/.test(w.en);
};

/** Pure: the declaration, or null while any part of it is missing. */
export function readyDeclaration(source: unknown = raw): Declaration | null {
  const d = source as Partial<Declaration> | null;
  if (!d || typeof d.version !== 'number' || !Number.isInteger(d.version) || d.version < 1) return null;
  if (!written(d.approved?.by) || !/^\d{4}-\d{2}-\d{2}$/.test(d.approved?.on ?? '')) return null;
  if (!both(d.text) || !both(d.confirm) || !Array.isArray(d.questions)) return null;
  const ids = d.questions.map((q) => q?.id);
  if (ids.some((id) => typeof id !== 'string' || !/^[a-z0-9_]{1,40}$/.test(id)) || new Set(ids).size !== ids.length) return null;
  if (!d.questions.every((q) => both(q) && (q.lead == null || both(q.lead)))) return null;
  // Somebody who answers yes must be told what comes next, and signs words that are true for them.
  if (d.questions.length > 0 && (!both(d.afterYes) || !both(d.textYes))) return null;
  return d as Declaration;
}

export const declarationLocale = (v: unknown): DeclarationLocale => (v === 'en' ? 'en' : 'he');

export function shownIn(d: Declaration, locale: DeclarationLocale): ShownDeclaration {
  return {
    text: d.text[locale],
    textYes: d.questions.length ? d.textYes[locale] : null,
    questions: d.questions.map((q) => ({ id: q.id, lead: q.lead?.[locale] ?? null, text: q[locale] })),
    afterYes: d.questions.length ? d.afterYes[locale] : null,
    confirm: d.confirm[locale],
  };
}

/** One question in full, with the line above its group. */
export const questionText = (q: { lead: string | null; text: string }): string => (q.lead ? `${q.lead} ${q.text}` : q.text);

/** The exact words that are kept with a signature, as on the paper form: the questions, then the declaration. `yes`: something was answered "yes". */
export function signedText(shown: ShownDeclaration, yes = false): string {
  const questions = shown.questions.map((q, i) => `${i + 1}. ${questionText(q)}`);
  return [...questions, (yes && shown.textYes) || shown.text, shown.confirm].join('\n\n');
}

export const textHash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
