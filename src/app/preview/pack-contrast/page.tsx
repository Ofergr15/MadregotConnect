'use client';

import { useEffect, useState } from 'react';
import { notFound } from 'next/navigation';
import { WorkoutShareEditor } from '@/components/share/WorkoutShareEditor';
import type { ContrastMode } from '@/lib/color/contrast';
import type { FeedItem } from '@/lib/feed/project';

// T-17: the quality session's pack-share editor ("להחיל על 3 הדבוקות") with the WCAG check on its
// colours, on a fixed run, for screenshots. ?mode=warn|off (warn is the only mode since 15.12). Development only.

function item(): FeedItem {
  const pts: Array<{ lat: number; lng: number }> = [];
  for (let i = 0; i <= 120; i++) { const t = (i / 120) * Math.PI * 2; pts.push({ lat: 32.08 + 0.018 * Math.sin(t), lng: 34.78 + 0.026 * Math.cos(t) }); }
  return {
    id: 'preview', type: 'activity',
    author: { athleteId: 'a', name: 'Pack 1', avatarUrl: null } as never,
    body: null, media: [], payload: null, occurredAt: '2026-12-15T04:30:00Z',
    likeCount: 0, commentCount: 0, likedByMe: false, likePreview: [], commentPreview: [], canDelete: false,
    activity: {
      id: 'act', athleteId: 'a', garminActivityId: null, activityName: 'Quality session', activityType: 'running',
      startTime: '2026-12-15T06:30:00', distance: 14_200, duration: 3_960, movingDuration: 3_930, averagePace: 279,
      averageHr: 158, maxHr: 176, calories: 900, elevationGain: 22, locationName: null, perceivedRpe: null, perceivedFeel: null,
      routePreview: pts, hasRoute: true, paceBands: Array.from({ length: 14 }, (_, i) => 270 + ((i * 7) % 11)), planVerdict: null,
    } as never,
  };
}

if (typeof window !== 'undefined' && !(window as { __shareStub?: boolean }).__shareStub) {
  (window as { __shareStub?: boolean }).__shareStub = true;
  const original = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : input.url;
    if (url.startsWith('/api/')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    return original(input as RequestInfo, init);
  }) as typeof window.fetch;
}

export default function PreviewPackContrast() {
  if (process.env.NODE_ENV === 'production') notFound();
  const [mode, setMode] = useState<ContrastMode | null | undefined>(undefined);
  useEffect(() => { const m = new URLSearchParams(window.location.search).get('mode'); setMode(m === 'off' ? null : 'warn'); }, []);
  if (mode === undefined) return null;
  return <WorkoutShareEditor item={item()} onClose={() => {}} applyAll={{ count: 3, onApply: () => {} }} contrast={mode} />;
}
