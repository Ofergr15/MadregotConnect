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

// viewport-fit=cover makes env(safe-area-inset-*) real in the standalone app; resizes-content
// keeps the composer above the keyboard on browsers that honour it.
export const viewport: Viewport = { themeColor: '#0b0d12', width: 'device-width', initialScale: 1, viewportFit: 'cover', interactiveWidget: 'resizes-content' };

export default function PatrickLayout({ children }: { children: React.ReactNode }) {
  // The shell is pinned to the screen and never scrolls itself; only <main> scrolls. When the
  // document scrolled, iOS standalone left it offset after the keyboard or a rubber-band and
  // the fixed tab bar floated up from the bottom (Ofer, 16.12).
  return <div className="fixed inset-0 overflow-hidden overscroll-none bg-[#0b0d12] pt-[env(safe-area-inset-top)]">{children}</div>;
}
