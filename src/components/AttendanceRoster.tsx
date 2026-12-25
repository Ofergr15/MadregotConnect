'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Users, Loader2 } from 'lucide-react';
import { getPlanWeekStart } from '@/lib/utils';
import { SizedImg } from '@/components/SizedImg';
import { apiHeaders } from '@/lib/api';
import { LoadError, PartialNote } from '@/components/ui';
import { AthleteLink } from '@/components/AthleteLink';

interface Row { athleteId: string; attending: boolean; groupLabel: string | null; name: string; avatarUrl: string | null; }

// Coach view: who has RSVP'd for a specific workout (today's, or the next team
// day when previewing the day before), grouped by דבוקה. Defaults to today.
export function AttendanceRoster({ weekStart: weekStartProp, day: dayProp }: { weekStart?: string; day?: number } = {}) {
  const t = useTranslations('attendance');
  const weekStart = weekStartProp ?? getPlanWeekStart(new Date());
  const day = dayProp ?? new Date().getDay();
  const practice = `${weekStart}:${day}`;
  // The answers, and the practice they were read for: a list that was not read is not "nobody registered".
  const [read, setRead] = useState<{ practice: string; rows: Row[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = useRef(practice);
  shown.current = practice;

  const refetch = useCallback(() => {
    return apiHeaders()
      .then(h => fetch(`/api/attendance?weekStart=${weekStart}&day=${day}&roster=1`, { headers: h }))
      .then(r => r.ok ? r.json() : null)
      .catch(() => null)
      .then(data => {
        if (shown.current !== practice) return; // the answer of a practice that is no longer shown
        if (Array.isArray(data?.attendance)) { setRead({ practice, rows: data.attendance }); setFailed(null); }
        else setFailed(practice);
      });
  }, [weekStart, day, practice]);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  // A runner's ✅/❌ tap on a background push notification can land here while
  // a coach already has this roster open — the SW can't reach into this
  // component directly, so it posts a message instead; refetch on a match
  // instead of showing a stale roster until a manual reload.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg?.source === 'madregot-sw' && msg.type === 'rsvp' && msg.ok && msg.weekStart === weekStart && String(msg.day) === String(day)) {
        refetch();
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [weekStart, day, refetch]);

  const known = read?.practice === practice;
  const rows = read && known ? read.rows : [];
  const unread = failed === practice;
  const retry = () => { setFailed(null); void refetch(); };

  const going = rows.filter(r => r.attending);
  const notGoing = rows.filter(r => !r.attending);

  // Bucket the attending athletes by their chosen דבוקה.
  const byGroup: Record<string, Row[]> = {};
  for (const r of going) {
    const g = r.groupLabel || '—';
    (byGroup[g] ||= []).push(r);
  }

  return (
    <div className="rounded-card bg-card/60 border border-page/50 p-4">
      <div className="flex items-center gap-2 mb-3">
        <Users className="h-4 w-4 text-brand-600" />
        <h3 className="text-sm font-bold text-ink-700" dir="rtl">{t('title')}</h3>
        {known && (
          // accent-900, the TEXT green — accent-600 is the fill and measured 2.95:1 here.
          <span className="ms-auto text-xs font-bold text-accent-900 tabular-nums">
            {going.length} {t('goingCount')}
          </span>
        )}
      </div>

      {known && unread && <PartialNote onRetry={retry} />}
      {!known && unread ? (
        <LoadError onRetry={retry} className="py-4" />
      ) : !known ? (
        <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 text-ink-400 animate-spin" /></div>
      ) : rows.length === 0 ? (
        <p className="text-xs text-ink-400 py-2 text-center" dir="rtl">{t('noRsvp')}</p>
      ) : (
        <div className="space-y-3">
          {Object.entries(byGroup).map(([group, members]) => (
            <div key={group}>
              <p className="text-2xs font-bold text-ink-400 mb-1.5" dir="rtl">{group} · {members.length}</p>
              <div className="flex flex-wrap gap-1.5">
                {/* Same דבוקה chip as the attendance admin screen, and dead for
                    the same reason — it just lived in a second file. The chip is
                    5px-avatar small. min-h-[44px] now, not 36: the chips wrap with
                    a 6px gap and nothing else in the row is a control, so the full
                    target fits without any chip reaching into another. The initial is
                    brand-700 on its tint: white measured 2.10:1, brand-600 3.64. */}
                {members.map(m => (
                  <AthleteLink
                    key={m.athleteId}
                    athleteId={m.athleteId}
                    name={m.name}
                    className="inline-flex items-center gap-1.5 bg-page/50 hover:bg-page rounded-full ps-1 pe-2.5 py-1 min-h-[44px] transition-colors"
                  >
                    {m.avatarUrl
                      ? <SizedImg src={m.avatarUrl} px={20} alt="" className="w-5 h-5 rounded-full object-cover" referrerPolicy="no-referrer" />
                      : <span className="w-5 h-5 rounded-full bg-brand-600/30 flex items-center justify-center text-3xs font-bold text-brand-700">{(m.name[0] || '?').toUpperCase()}</span>}
                    <span className="text-xs text-ink-700" dir="auto">{m.name.split(' ')[0]}</span>
                  </AthleteLink>
                ))}
              </div>
            </div>
          ))}
          {notGoing.length > 0 && (
            <p className="text-2xs text-ink-400 pt-1" dir="rtl">
              {notGoing.length} {t('notComing')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
