'use client';

import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import { ACADEMY_TRACK_AUDIENCE_FEATURE, type TrackAudienceCounts, type TrackChoice as Choice } from '@/lib/academy/track-audience';
import { SegmentedControl } from '@/components/ui';

/** Under "the academy" as the audience: everybody, or one track, and how many each reaches. Nothing while the switch is off. */
export function TrackChoice({ value, onChange }: { value: Choice; onChange: (v: Choice) => void }) {
  const t = useTranslations('trackChoice');
  const on = useFeature(ACADEMY_TRACK_AUDIENCE_FEATURE);
  const { data, error } = useApi<TrackAudienceCounts>(on ? '/api/academy/track-audience' : null, { shouldRetryOnError: false });
  if (!on) return null;
  // Without the numbers a track cannot be picked: whoever sends must see who is left out.
  if (!data) return ((error as { status?: number } | undefined)?.status ?? 0) >= 500 ? <p className="mt-2 text-xs font-semibold text-ink-500">{t('notLoaded')}</p> : null;
  return (
    <div className="mt-2 space-y-1.5">
      <SegmentedControl value={value} onChange={(v) => onChange(v as Choice)}
        options={[{ value: 'all', label: t('all') }, { value: 'teams', label: t('teams') }, { value: 'online', label: t('online') }]} />
      {value !== 'all' && (
        <p className="text-xs font-semibold text-ink-700">
          {t('reaches', { count: data[value] })}{data.unmarked > 0 && <> {t('leftOut', { count: data.unmarked })}</>} {t('noPost')}
        </p>
      )}
    </div>
  );
}
