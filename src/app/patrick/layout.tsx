import type { Metadata, Viewport } from 'next';
import { getTranslations } from 'next-intl/server';

// Patrick installs as its own home-screen app: own name, icon and start URL, and no
// club chrome (this route sits outside the (app) shell on purpose). Auth is enforced by
// every /api/patrick route; the page shows its own sign-in state instead of the shell's
// silent redirect to the landing page.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('patrick');
  return {
    title: t('title'),
    manifest: '/patrick/manifest.webmanifest',
    appleWebApp: { capable: true, title: t('title'), statusBarStyle: 'black-translucent' },
    icons: { icon: '/patrick/icon-192.png', apple: '/patrick/icon-180.png' },
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = { themeColor: '#0b0d12' };

export default function PatrickLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-[#0b0d12] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">{children}</div>;
}
