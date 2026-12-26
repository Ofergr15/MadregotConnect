'use client';

import { useTranslations } from 'next-intl';

/** What a send's answer says of one runner beside "sent" (lib/watch/old-stays): what stayed on the watch, and what was cancelled and went. */
export interface WatchNoteSource { athleteName?: string; name?: string; oldStays?: unknown; code?: string | null; days?: string[]; takenOff?: { days?: string[] } }

/** A line for each thing to say; none when there is nothing. `oldStays` counts only as `true`: a list of dates there is another answer's. */
export function useWatchNotes(): (results: ReadonlyArray<WatchNoteSource> | null | undefined) => string[] {
  const t = useTranslations('publish');
  const named = (days: string[] | undefined) => `\u2066${(days ?? []).map((d) => `${Number(d.slice(8, 10))}.${Number(d.slice(5, 7))}`).join(', ')}\u2069`;
  return (results) => (results ?? []).flatMap((r) => {
    const who = r.athleteName || r.name;
    const line = (key: 'watchTakenOff' | 'watchOldStays', days: string[] | undefined) => `${who ? `${who}: ` : ''}${t(key, { count: days?.length ?? 1, days: named(days) })}`;
    return [
      ...(r.takenOff?.days?.length ? [line('watchTakenOff', r.takenOff.days)] : []),
      ...(r.oldStays === true && r.days?.length ? [line('watchOldStays', r.days)] : []),
    ];
  });
}

export function WatchNotes({ results, className }: { results: ReadonlyArray<WatchNoteSource> | null | undefined; className?: string }) {
  const lines = useWatchNotes()(results);
  if (!lines.length) return null;
  return <ul role="status" className={className ?? 'space-y-1 text-[12.5px] text-ink-700'}>{lines.map((l, i) => <li key={`${i} ${l}`} dir="auto">{l}</li>)}</ul>;
}
