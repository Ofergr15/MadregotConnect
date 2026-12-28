'use client';

import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import type { TrackPacks as Lists } from '@/lib/academy/track-packs';
import { PartialNote } from '@/components/ui';

/**
 * For the academy manager, over the trainees' list (`academy_track_from_form`): who is in the packs track without a pack, and
 * who is online and still in one. Counts and names; a name opens the person's sheet. Nothing is changed from here.
 */
export function TrackPacks({ onSelect }: { onSelect: (athleteId: string) => void }) {
  const t = useTranslations('academyShell');
  const on = useFeature('academy_track_from_form');
  const { data, error, mutate } = useApi<Lists>(on ? '/api/academy/track-packs' : null, { shouldRetryOnError: false });
  if (!on) return null;
  if (!data) return ((error as { status?: number } | undefined)?.status ?? 0) >= 500 ? <PartialNote onRetry={() => { void mutate(); }} /> : null;
  const lists = [
    { key: 'teams', title: t('teamsWithoutPack', { count: data.teamsWithoutPack.length }), people: data.teamsWithoutPack },
    { key: 'online', title: t('onlineWithPack', { count: data.onlineWithPack.length }), people: data.onlineWithPack },
  ].filter((l) => l.people.length);
  if (!lists.length) return null;
  return (
    <div className="mb-2.5 space-y-2 rounded-card bg-card px-3.5 py-2.5">
      {lists.map((l) => (
        <details key={l.key}>
          <summary className="flex min-h-[44px] cursor-pointer items-center text-[14.5px] font-extrabold text-ink-700">{l.title}</summary>
          <ul>
            {l.people.map((p) => (
              <li key={p.athleteId}>
                <button type="button" onClick={() => onSelect(p.athleteId)} className="flex min-h-[44px] w-full items-center justify-between gap-3 text-start text-[14px] text-ink-900">
                  <bdi className="min-w-0 truncate">{p.name}</bdi>
                  {p.byForm && <small className="shrink-0 text-[12px] text-ink-400">{t('trackByForm')}</small>}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}
