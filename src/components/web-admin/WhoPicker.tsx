'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import type { AcademyMembersResponse } from '@/lib/academy/members';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import type { GroupTargets, WeekFor } from '@/lib/web-admin/one-planner';

/** "למי השבוע הזה?": the club, a pack, a group of the academy or one trainee. Only whoever this person may write for is offered. */
export function WhoPicker({ week, now, onPick }: { week: string; now: WeekFor; onPick: (who: WeekFor) => void }) {
  const t = useTranslations('webAdmin.week.who');
  const { data: members, error } = useApi<AcademyMembersResponse>('/api/academy/members');
  const [groups, setGroups] = useState<GroupTargets | null>(null);
  useEffect(() => {
    let alive = true;
    setGroups(null);
    void (async () => {
      // Closed (404) or not read: the club and the trainees are still there.
      const res = await fetch(`/api/plan-builder/group-week?week=${week}`, { headers: await bearerHeaders(false), cache: 'no-store' });
      const json = res.ok ? await res.json() : null;
      if (alive && Array.isArray(json?.packs)) setGroups(json as GroupTargets);
    })().catch(() => {});
    return () => { alive = false; };
  }, [week]);

  const people = [...(members?.members ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const value = now.athleteId ? `one:${now.athleteId}` : now.to ?? '';
  const known = !value || people.some((m) => `one:${m.athleteId}` === value) || [...groups?.packs ?? [], ...groups?.levels ?? [], ...groups?.coaches ?? []].some((g) => g.to === value);
  const pick = (v: string) => onPick(v.startsWith('one:') ? { athleteId: v.slice(4) } : v ? { to: v } : {});
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm text-ink-900">
      <span className="font-bold">{t('label')}</span>
      <select className="min-h-11 max-w-72 rounded-tile border border-ink-300 bg-card px-3 text-sm text-ink-900" value={value} onChange={(e) => pick(e.target.value)}>
        <option value="">{t('club')}</option>
        {/* Open on somebody who is not in the lists, or the lists are not here yet. */}
        {!known && <option value={value}>{t(now.athleteId ? 'oneTrainee' : 'group')}</option>}
        {!!groups?.packs.length && <optgroup label={t('packs')}>{groups.packs.map((p) => <option key={p.to} value={p.to}>{t(p.withFourth ? 'packWithFourth' : 'pack', { n: p.pack, count: p.runners })}</option>)}</optgroup>}
        {!!groups?.levels.length && <optgroup label={t('levels')}>{groups.levels.map((l) => <option key={l.to} value={l.to}>{t('some', { name: l.name, count: l.trainees })}</option>)}</optgroup>}
        {!!groups?.coaches.length && <optgroup label={t('coaches')}>{groups.coaches.map((c) => <option key={c.to} value={c.to}>{c.mine ? t('mine', { count: c.trainees }) : t('some', { name: c.name, count: c.trainees })}</option>)}</optgroup>}
        {!!people.length && <optgroup label={t('trainees')}>{people.map((m) => <option key={m.athleteId} value={`one:${m.athleteId}`}>{m.name}</option>)}</optgroup>}
      </select>
      {error && !members && <span className="text-xs text-accent-red">{t('peopleUnread')}</span>}
    </label>
  );
}
