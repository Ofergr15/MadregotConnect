'use client';

import { useEffect, useState } from 'react';
import { notFound } from 'next/navigation';
import PublishPage from '@/app/(app)/dashboard/content/publish/page';
import ScheduledPage from '@/app/(app)/dashboard/staff/scheduled/page';

// T-16: the two staff editors with the phone preview, for screenshots. ?screen=publish|scheduled.
// The pages are the real ones; their API reads (and /api/features/me, which switches the phone on)
// are answered by the screenshot script's fixtures. Development only.

export default function EditorPhonePreview() {
  if (process.env.NODE_ENV === 'production') notFound();
  const [screen, setScreen] = useState<string | null>(null);
  useEffect(() => { setScreen(new URLSearchParams(window.location.search).get('screen') ?? 'publish'); }, []);
  if (!screen) return null;
  return (
    <main className="mx-auto min-h-[100dvh] max-w-7xl bg-page px-4 pt-5 sm:px-6 lg:px-8">
      {screen === 'scheduled' ? <ScheduledPage /> : <PublishPage />}
    </main>
  );
}
