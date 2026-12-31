import Link from 'next/link';
import he from '../../../messages/he.json';
import en from '../../../messages/en.json';
import { getLocaleFromCookie } from '@/i18n/locale';

// ═════════════════════════════════════════════════════════════════════════════
// /privacy, /support and /terms — the public pages App Store Connect and the app link to.
//
// Public, no login (lib/public-paths). The copy lives in messages/{he,en}.json under
// `legalPages`, and both languages are always reachable by URL: `?lang=en` / `?lang=he`
// wins over the NEXT_LOCALE cookie, so the English URL given to App Review is stable
// (`/privacy?lang=en`) whatever cookie the reviewer's browser carries.
// Server component: no client JS, no analytics hook of its own.
// ═════════════════════════════════════════════════════════════════════════════

export type LegalLocale = 'he' | 'en';

export interface LegalSection {
  title: string;
  body?: string;
  items?: string[];
}

export interface LegalCopy {
  title: string;
  updated: string;
  intro: string;
  sections: LegalSection[];
  switchTo: string;
  /** Support only: the label of the link to /privacy. */
  privacyLink?: string;
}

type Messages = { legalPages: { privacy: LegalCopy; support: LegalCopy; terms: LegalCopy; brand: string; contactEmail: string; contactLabel: string; draftLabel: string } };

export type LegalPageKey = 'privacy' | 'support' | 'terms';

/**
 * Pages whose wording the owner has not approved yet: they carry a "טיוטה" banner at the
 * top of the body. Remove a page from this set once its wording is approved.
 */
export const LEGAL_DRAFTS: ReadonlySet<LegalPageKey> = new Set(['privacy', 'support', 'terms']);

export async function resolveLegalLocale(lang: string | string[] | undefined): Promise<LegalLocale> {
  const q = Array.isArray(lang) ? lang[0] : lang;
  if (q === 'en' || q === 'he') return q;
  return (await getLocaleFromCookie()) === 'en' ? 'en' : 'he';
}

export function legalCopy(locale: LegalLocale): Messages['legalPages'] {
  return ((locale === 'en' ? en : he) as unknown as Messages).legalPages;
}

/** Plain, readable, both directions. The contact address is a mailto link, not hidden in prose. */
export function LegalPage({ locale, page, path }: { locale: LegalLocale; page: LegalPageKey; path: string }) {
  const all = legalCopy(locale);
  const copy = all[page];
  const other: LegalLocale = locale === 'he' ? 'en' : 'he';
  return (
    <div dir={locale === 'he' ? 'rtl' : 'ltr'} lang={locale} className="min-h-[100dvh] bg-[#FBF1EC] px-4 py-8 text-[#3A3B45]" data-testid={`legal-${page}`}>
      <article className="mx-auto max-w-[720px] rounded-[24px] bg-white p-6 md:p-10">
        <div className="mb-4 flex items-center justify-between gap-3">
          <Link href="/" className="text-[15px] font-black text-[#23208F]">{all.brand}</Link>
          <Link href={`${path}?lang=${other}`} hrefLang={other} className="min-h-[44px] content-center text-[14px] font-bold text-[#23208F] underline underline-offset-2">
            {copy.switchTo}
          </Link>
        </div>
        {LEGAL_DRAFTS.has(page) && (
          <p role="note" data-testid="legal-draft" className="mb-4 rounded-[12px] bg-[#FFF4D6] px-3 py-2 text-[14px] font-bold text-[#6B4E00]">{all.draftLabel}</p>
        )}
        <h1 className="text-[28px] font-black leading-tight text-[#1D1E26]">{copy.title}</h1>
        <p className="mt-1 text-[13px] text-[#5B5F73]">{copy.updated}</p>
        <p className="mt-4 text-[16px] leading-relaxed">{copy.intro}</p>
        {copy.sections.map((s) => (
          <section key={s.title} className="mt-6">
            <h2 className="text-[18px] font-bold text-[#1D1E26]">{s.title}</h2>
            {s.body && <p className="mt-2 text-[15px] leading-relaxed">{s.body}</p>}
            {s.items && (
              <ul className="mt-2 list-disc space-y-1.5 ps-5 text-[15px] leading-relaxed">
                {s.items.map((i) => <li key={i}>{i}</li>)}
              </ul>
            )}
          </section>
        ))}
        {copy.privacyLink && (
          <p className="mt-6">
            <Link href={`/privacy?lang=${locale}`} className="inline-block min-h-[44px] content-center text-[15px] font-bold text-[#23208F] underline underline-offset-2">{copy.privacyLink}</Link>
          </p>
        )}
        <section className="mt-8 rounded-[16px] bg-[#FBF6F3] p-4">
          <h2 className="text-[16px] font-bold text-[#1D1E26]">{all.contactLabel}</h2>
          <a href={`mailto:${all.contactEmail}`} className="mt-1 inline-block min-h-[44px] content-center text-[16px] font-bold text-[#23208F] underline underline-offset-2">
            <bdi dir="ltr">{all.contactEmail}</bdi>
          </a>
        </section>
      </article>
    </div>
  );
}
