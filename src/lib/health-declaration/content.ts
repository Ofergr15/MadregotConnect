import { createHash } from 'node:crypto';
import raw from '@/content/health-declaration.json';

/**
 * The club's health declaration (R119): its text and questions, from ONE file, src/content/health-declaration.json.
 * Every screen reads them from the server. A text that is empty, still has `[[`, misses a language or has version 0 is
 * not a declaration: `readyDeclaration` answers null and everything acts as if the switch were off.
 *
 * `version` is a whole number. Whoever signed an older one is asked again, so raise it whenever the meaning changes.
 */
export type DeclarationLocale = 'he' | 'en';
type Words = Record<DeclarationLocale, string>;

export interface Declaration {
  version: number;
  text: Words;
  questions: Array<{ id: string } & Words>;
  afterYes: Words;
  confirm: Words;
}

/** What one person reads, in one language. */
export interface ShownDeclaration {
  text: string;
  questions: Array<{ id: string; text: string }>;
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
  if (!both(d.text) || !both(d.confirm) || !Array.isArray(d.questions)) return null;
  const ids = d.questions.map((q) => q?.id);
  if (ids.some((id) => typeof id !== 'string' || !/^[a-z0-9_]{1,40}$/.test(id)) || new Set(ids).size !== ids.length) return null;
  if (!d.questions.every((q) => both(q))) return null;
  // Somebody who answers yes must be told what comes next.
  if (d.questions.length > 0 && !both(d.afterYes)) return null;
  return d as Declaration;
}

export const declarationLocale = (v: unknown): DeclarationLocale => (v === 'en' ? 'en' : 'he');

export function shownIn(d: Declaration, locale: DeclarationLocale): ShownDeclaration {
  return {
    text: d.text[locale],
    questions: d.questions.map((q) => ({ id: q.id, text: q[locale] })),
    afterYes: d.questions.length ? d.afterYes[locale] : null,
    confirm: d.confirm[locale],
  };
}

/** The exact words that are kept with a signature. */
export function signedText(shown: ShownDeclaration): string {
  const questions = shown.questions.map((q, i) => `${i + 1}. ${q.text}`);
  return [shown.text, ...questions, shown.confirm].join('\n\n');
}

export const textHash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
