import type { Metadata, Viewport } from 'next';
import { preload } from 'react-dom';
import { Inter, Heebo } from 'next/font/google';
import { SerwistProvider } from '@serwist/turbopack/react';
import ServiceWorkerRegister from '@/components/ServiceWorkerRegister';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages } from 'next-intl/server';
import { Providers } from './providers';
import { AppSplash } from '@/components/AppSplash';
import { OPENING_LOGO, OPENING_MAP } from '@/components/splash/OpeningArt';
import { LEGACY_POLYFILLS } from './legacy-polyfills';
import { MaintenanceGate } from '@/components/MaintenanceGate';
import { ImpersonationBar } from '@/components/ImpersonationBar';
// Back, and it has to be: the reason it was unmounted has been fixed at the source.
// It "popped too often" because sw.ts was `skipWaiting: true`, which made every new
// worker seize the live page and fire `controllerchange` — so the banner was an
// announcement of a takeover that had ALREADY happened, on every deploy, with the
// stale-chunk damage already done. With `skipWaiting: false` the worker waits, and
// this is now the only way to accept an update: without it mounted, a new build
// would sit in `waiting` until every tab closed. See src/app/sw.ts:80.
import { UpdatePrompt } from '@/components/UpdatePrompt';
import { UPDATE_BOOT_SCRIPT } from '@/lib/update-flow';
import { DevIdentitySwitcher } from '@/components/DevIdentitySwitcher';
// Watches the browser for the five failures the server cannot see — see
// migration 118 and lib/bugs/detectors.ts. Mounted at the ROOT rather than inside
// the app shell so a crash on the way in is still reported; it posts nothing
// until there is a session, and shows an athlete nothing, ever.
import { ClientEventReporter } from '@/components/ClientEventReporter';
import { DevServiceWorkerCleanup } from '@/components/DevServiceWorkerCleanup';
import { SpeedInsights } from '@vercel/speed-insights/next';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });
const heebo = Heebo({ subsets: ['hebrew', 'latin'], variable: '--font-heebo' });

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Pinch-zoom left enabled (no maximumScale/userScalable) — disabling it is a
  // WCAG 1.4.4 failure and blocks low-vision users.
  viewportFit: 'cover',
  // Page grey, not the brand blue: the app is on the designer's light system
  // now, so Android's status/URL bar blends into the top of the page instead of
  // sitting on it as a blue band.
  themeColor: '#DFDFDF',
};

export const metadata: Metadata = {
  title: 'Madregot After 2KM',
  description: "Israel's leading running community. Redefining running culture since 2022.",
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    // 'default' (dark glyphs) rather than 'black-translucent' (white glyphs):
    // the light system puts page grey under the status bar, where white iOS
    // glyphs are unreadable. NOTE: this also stops the web view extending
    // beneath the status bar, so it wants one look on a real device — every
    // safe-area-inset-top padding in the app stays valid either way.
    statusBarStyle: 'default',
    title: 'Madregot',
  },
  // `appleWebApp.capable` above emits `mobile-web-app-capable` — the STANDARD
  // name — and nothing else (next/dist/lib/metadata/metadata.js, Next 16.3).
  // Next 14 emitted the apple- prefixed one instead, so the 14→16 upgrade
  // silently dropped the only tag iOS reads before it consults the manifest.
  // An icon added to the home screen after that stopped being a web app and
  // became a plain bookmark that opens in a browser view — which takes
  // standalone, app-native push, and the install-then-tour order (all of which
  // hang off isStandalone()) down with it. So: emit both names, once each.
  other: {
    'apple-mobile-web-app-capable': 'yes',
  },
  openGraph: {
    title: 'Madregot After 2KM',
    description: "Israel's leading running community. Redefining running culture since 2022.",
    siteName: 'Madregot After 2KM',
    images: [{ url: 'https://www.madregot.app/images/share.png', width: 1200, height: 630, alt: 'MADREGOT CLUB' }],
  },
  icons: {
    icon: [
      { url: '/images/favicon.png?v=3', sizes: '256x256', type: 'image/png' },
    ],
    apple: [{ url: '/images/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getLocale();
  const messages = await getMessages();
  const dir = locale === 'he' ? 'rtl' : 'ltr';

  // AppSplash paints these two on the very first frame, so don't leave the browser
  // to discover them. React's own API rather than a rendered <link rel="preload">:
  // that emitted the tag into <head> twice.
  preload(OPENING_LOGO, { as: 'image' });
  preload(OPENING_MAP, { as: 'image' });

  return (
    // suppressHydrationWarning: the update boot script below may add a class to
    // <html> before React hydrates it. It only covers this element's own
    // attributes, not the tree under it.
    <html lang={locale} dir={dir} suppressHydrationWarning>
      <head>
        {/* Blocking, inline, and FIRST — it has to have run before any app chunk
            calls one of the methods it adds. See legacy-polyfills.ts for what is
            polyfilled, what deliberately isn't, and why any of it is needed. */}
        <script dangerouslySetInnerHTML={{ __html: LEGACY_POLYFILLS }} />
        {/* Before the first paint: if this load is the second half of an update,
            the loading splash is shown from the very first frame (lib/update-flow.ts). */}
        <script dangerouslySetInnerHTML={{ __html: UPDATE_BOOT_SCRIPT }} />
      </head>
      <body className={`${heebo.variable} ${inter.variable} font-sans`}>
        <SerwistProvider
          swUrl="/serwist/sw.js"
          disable={process.env.NODE_ENV === 'development'}
          // Registered by <ServiceWorkerRegister /> with the rejection caught (Sentry MADREGOT-WEB-9).
          register={false}
        >
          {process.env.NODE_ENV !== 'development' && <ServiceWorkerRegister />}
          <NextIntlClientProvider locale={locale} messages={messages} key={locale}>
            <Providers>{children}</Providers>
            {/* Inside the intl provider: the mandatory update sheet and its splash
                have words. */}
            <UpdatePrompt />
            {/* So does the view-as chooser's person tab. Fixed-position, so being
                inside the provider changes nothing about how it overlays the gate. */}
            <ImpersonationBar />
            {/* Inside the provider too: its slow-load notice has words. */}
            <ClientEventReporter />
            {/* Inside the provider: its copy comes from messages/ (maintenanceGate).
                Fixed at z-[200], so it still covers the splash (z-[100]) and sits
                under the view-as trigger (z-[300]) whatever its DOM position. */}
            <MaintenanceGate />
          </NextIntlClientProvider>
        </SerwistProvider>
        {process.env.NODE_ENV === 'development' && <DevServiceWorkerCleanup />}
        <AppSplash />
        <DevIdentitySwitcher />
        <SpeedInsights />
      </body>
    </html>
  );
}
