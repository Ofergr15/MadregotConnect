import type { Metadata } from 'next';
import { LegalPage, legalCopy, resolveLegalLocale } from '@/components/legal/LegalPage';

// Public support page (App Store Connect "Support URL"). No login: see lib/public-paths.
export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<{ lang?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const locale = await resolveLegalLocale((await searchParams).lang);
  const c = legalCopy(locale);
  return { title: `${c.support.title} · ${c.brand}`, robots: { index: true, follow: true } };
}

export default async function SupportPage({ searchParams }: Props) {
  const locale = await resolveLegalLocale((await searchParams).lang);
  return <LegalPage locale={locale} page="support" path="/support" />;
}
