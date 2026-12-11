import type { Metadata } from 'next';
import { LegalPage, legalCopy, resolveLegalLocale } from '@/components/legal/LegalPage';

// Public privacy policy (App Store Connect "Privacy Policy URL"). No login: see lib/public-paths.
export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<{ lang?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const locale = await resolveLegalLocale((await searchParams).lang);
  const c = legalCopy(locale);
  return { title: `${c.privacy.title} · ${c.brand}`, robots: { index: true, follow: true } };
}

export default async function PrivacyPage({ searchParams }: Props) {
  const locale = await resolveLegalLocale((await searchParams).lang);
  return <LegalPage locale={locale} page="privacy" path="/privacy" />;
}
