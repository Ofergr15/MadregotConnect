'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import type { GroupedWeeklyPlans } from '@/lib/ai/types';
import type { PlanRunner } from '@/lib/plans/watch-status';
import { israelToday } from '@/lib/utils';
import { moveDays, moveSessions, type Move, type Ran, type SendPerson, type Shut } from '@/lib/web-admin/week-send';

const pick = 'mt-1 block min-h-11 w-full max-w-md rounded-lg border border-page bg-card px-3 text-ink-900';

/** One workout of one person to another day: who, which, and where to, with what that day has already. Nothing is sent from here. */
export function WeekSendMove({ copies, people, ran, runners, week, first, dayName, disabled, onNext, onBack }: {
  copies: GroupedWeeklyPlans; people: SendPerson[]; ran: Ran; runners: PlanRunner[]; week: string; first?: Move; dayName: (day: number) => string; disabled: boolean; onNext: (m: Move) => void; onBack: () => void;
}) {
  const t = useTranslations('webAdmin.week.send');
  const [id, setId] = useState(first?.id ?? '');
  const [key, setKey] = useState(first?.key ?? '');
  const [to, setTo] = useState<number | null>(first?.to ?? null);
  const today = israelToday();
  const who = people.filter((p) => p.pack && p.hasWatch);
  const person = who.find((p) => p.id === id);
  const sessions = person ? moveSessions(copies, person, week, today, ran) : [];
  const one = sessions.find((s) => s.key === key && !s.shut);
  const days = person && one ? moveDays(copies, person, one.day, week, today, ran, runners.find((r) => r.athleteId === person.id)) : [];
  const day = days.find((d) => d.day === to && !d.shut);
  const why = (shut: Shut) => (shut ? ` · ${t(shut === 'past' ? 'past' : 'move.ran')}` : '');

  return (
    <div role="group" aria-label={t('move.title')} className="mt-3 space-y-3 text-sm text-ink-900">
      <p className="font-bold">{t('move.title')}</p>
      <label className="block">{t('move.who')}
        <select className={pick} disabled={disabled} value={person ? id : ''} onChange={(e) => { setId(e.target.value); setKey(''); setTo(null); }}>
          <option value="">{t('move.choose')}</option>
          {who.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      {person && (
        <label className="block">{t('move.which')}
          <select className={pick} disabled={disabled} value={one ? key : ''} onChange={(e) => { setKey(e.target.value); setTo(null); }}>
            <option value="">{t('move.choose')}</option>
            {sessions.map((s) => <option key={s.key} value={s.key} disabled={!!s.shut}>{`${dayName(s.day)} · ${s.name}${why(s.shut)}`}</option>)}
          </select>
        </label>
      )}
      {one && (
        <fieldset>
          <legend>{t('move.where')}</legend>
          {days.map((d) => (
            <label key={d.day} className="flex min-h-11 items-center gap-2">
              <input type="radio" name="move-to" className="h-5 w-5 shrink-0 accent-brand" disabled={disabled || !!d.shut} checked={day?.day === d.day} onChange={() => setTo(d.day)} />
              <span className={d.shut ? 'text-ink-500' : undefined}>{dayName(d.day)} · <bdi>{d.holds.length ? d.holds.join(', ') : t(d.other ? 'move.otherThere' : 'move.free')}</bdi>{why(d.shut)}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" disabled={disabled || !person || !one || !day} onClick={() => { if (person && one && day) onNext({ id: person.id, key: one.key, to: day.day }); }}>{t('next')}</Button>
        <Button variant="secondary" size="sm" disabled={disabled} onClick={onBack}>{t('back')}</Button>
      </div>
    </div>
  );
}
