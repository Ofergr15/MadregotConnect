import Image from 'next/image';
import Link from 'next/link';
import he from '../../../messages/he.json';
import en from '../../../messages/en.json';
import { getLocaleFromCookie } from '@/i18n/locale';
import { copyrightYears } from '@/lib/legal/copyright';

// ═════════════════════════════════════════════════════════════════════════════
// /privacy and /support — the two public pages App Store Connect links to — and /terms,
// the same terms the iPhone app shows in-app (HelpScreens.swift, LegalDoc.terms).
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

type Messages = { legalPages: { privacy: LegalCopy; support: LegalCopy; terms: LegalCopy; brand: string; contactEmail: string; contactLabel: string } };

export async function resolveLegalLocale(lang: string | string[] | undefined): Promise<LegalLocale> {
  const q = Array.isArray(lang) ? lang[0] : lang;
  if (q === 'en' || q === 'he') return q;
  return (await getLocaleFromCookie()) === 'en' ? 'en' : 'he';
}

export function legalCopy(locale: LegalLocale): Messages['legalPages'] {
  return ((locale === 'en' ? en : he) as unknown as Messages).legalPages;
}

/** The one copyright line, shared with the landing page's footer (`landing.copyright`). */
export function copyrightLine(locale: LegalLocale): string {
  return (locale === 'en' ? en : he).landing.copyright.replace('{years}', copyrightYears());
}

/** Plain, readable, both directions. The contact address is a mailto link, not hidden in prose. */
export function LegalPage({ locale, page, path }: { locale: LegalLocale; page: 'privacy' | 'support' | 'terms'; path: string }) {
  const all = legalCopy(locale);
  const copy = all[page];
  const other: LegalLocale = locale === 'he' ? 'en' : 'he';
  return (
    <div dir={locale === 'he' ? 'rtl' : 'ltr'} lang={locale} className="min-h-[100dvh] bg-[#F6F5F1] px-4 py-8 text-[#3A3B45]" data-testid={`legal-${page}`}>
      <article className="mx-auto max-w-[720px] rounded-[24px] bg-white p-6 md:p-10">
        <div className="mb-4 flex items-center justify-between gap-3">
          <Link href="/"><Image src="/images/madregot-club-logo.png" alt={all.brand} width={130} height={34} className="h-[34px] w-auto" /></Link>
          <Link href={`${path}?lang=${other}`} hrefLang={other} className="min-h-[44px] content-center text-[14px] font-bold text-[#1D1E26] underline underline-offset-2">
            {copy.switchTo}
          </Link>
        </div>
        <h1 className="text-[28px] font-black leading-tight text-[#1D1E26]">{copy.title}</h1>
        <p className="mt-1 text-[13px] text-[#55555B]">{copy.updated}</p>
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
            <Link href={`/privacy?lang=${locale}`} className="inline-block min-h-[44px] content-center text-[15px] font-bold text-[#1D1E26] underline underline-offset-2">{copy.privacyLink}</Link>
          </p>
        )}
        <section className="mt-8 rounded-[16px] bg-[#F6F5F1] p-4">
          <h2 className="text-[16px] font-bold text-[#1D1E26]">{all.contactLabel}</h2>
          <a href={`mailto:${all.contactEmail}`} className="mt-1 inline-block min-h-[44px] content-center text-[16px] font-bold text-[#1D1E26] underline underline-offset-2">
            <bdi dir="ltr">{all.contactEmail}</bdi>
          </a>
        </section>
        <p className="mt-6 text-[13px] text-[#55555B]" data-testid="legal-copyright">{copyrightLine(locale)}</p>
      </article>
    </div>
  );
}
