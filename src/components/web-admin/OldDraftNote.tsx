'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ParsedWorkout } from '@/lib/ai/types';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { COACH_ID } from '@/lib/constants';
import { sameWeek, unifyPacks } from '@/lib/plan-builder/from-packs';
import { DAY_HE } from '@/lib/web-admin/plan-table';
import { oldPlannerFor } from '@/lib/web-admin/planner-door';
import { Button } from '@/components/ui/button';

/** A draft as the table can hold it. 'differ' = the packs have different workouts, and one list would lose some of them. */
interface OldDraft { workouts: ParsedWorkout[] | 'differ' | null; boards: boolean }

const hasBoard = (stored: unknown) => /"clipboard(ImageUrl|Text)":"[^"]/.test(JSON.stringify(stored) ?? '');

/** The old page's draft of the club's week. Null = there is none; undefined = not read. Only read: nothing here writes to it. */
async function readOldDraft(week: string): Promise<OldDraft | null | undefined> {
  const res = await fetch(`/api/plans?coach_id=${COACH_ID}&week_start_date=${week}`, { headers: await bearerHeaders(false) }).catch(() => null);
  const json = (res?.ok ? await res.json().catch(() => null) : null) as { plans?: Array<{ week_start_date?: string; status?: string; parsed_workouts?: unknown }> } | null;
  if (!json) return undefined;
  const draft = json.plans?.find((p) => p.week_start_date === week && p.status === 'draft');
  if (!draft) return null;
  const one = unifyPacks(draft.parsed_workouts);
  // A pack's board shows that pack's paces, so none of them comes along (as in unifyPacks).
  const workouts = one === 'differ' || !one ? one : one.workouts.map(({ clipboardImageUrl: _image, clipboardText: _text, ...w }) => w as ParsedWorkout);
  return { workouts: workouts?.length ? workouts : null, boards: hasBoard(draft.parsed_workouts) };
}

interface Props {
  week: string;
  /** Neither the table nor the week holds anything. */
  empty: boolean;
  /** What the table was made of. The same workouts as the draft: there is nothing to offer. */
  inTable: ParsedWorkout[];
  /** The old page is closed to this person: no way to it is offered. */
  closed: boolean;
  disabled: boolean;
  /** Asks first when something is there, and fills the table. */
  onFill: (workouts: ParsedWorkout[]) => Promise<void>;
}

/** The old planner keeps its drafts where the table doesn't look. One is named, shown, and can fill the table; there it stays as it was. */
export function OldDraftNote({ week, empty, inTable, closed, disabled, onFill }: Props) {
  const t = useTranslations('webAdmin.week');
  const [draft, setDraft] = useState<OldDraft | null>(null);
  const [shown, setShown] = useState<ParsedWorkout[] | null>(null);
  const [unread, setUnread] = useState(false);
  const open = useRef(week);
  open.current = week;
  useEffect(() => {
    let alive = true;
    setDraft(null); setShown(null); setUnread(false);
    void readOldDraft(week).then((d) => { if (alive) setDraft(d ?? null); });
    return () => { alive = false; };
  }, [week]);

  /** Read again: what is shown is what goes in. */
  const show = async () => {
    const d = await readOldDraft(week);
    if (open.current !== week) return;
    setUnread(d === undefined);
    if (d === undefined) return;
    setDraft(d);
    setShown(Array.isArray(d?.workouts) ? d.workouts : null);
  };

  if (!draft || (!empty && !draft.workouts)) return null;
  const { workouts, boards } = draft;
  if (Array.isArray(workouts) && sameWeek(workouts, inTable)) return null;
  const link = !closed && (empty || workouts === 'differ');
  return (
    <div role="note" className="mt-3 rounded-tile bg-card px-4 py-2 text-sm text-ink-900">
      <p className="flex flex-wrap items-center gap-x-3">
        {t('oldDraft')}
        {Array.isArray(workouts) && !shown && <Button variant="secondary" size="sm" disabled={disabled} onClick={() => void show()}>{t('old.here')}</Button>}
        {link && <Link href={oldPlannerFor(week)} className="inline-flex min-h-11 items-center font-bold text-brand underline">{t('oldDraftOpen')}</Link>}
      </p>
      {workouts === 'differ' && <p className="text-ink-700">{t('old.differ')}</p>}
      {unread && <p role="alert" className="text-accent-red">{t('old.unread')}</p>}
      {shown && (
        <>
          <p className="mt-2 font-bold">{t('old.holds', { count: shown.length })}</p>
          <ul className="mt-1 space-y-1 text-ink-700">
            {shown.map((w, i) => <li key={i}>{DAY_HE[w.dayOfWeek]} · <bdi>{w.name}</bdi></li>)}
          </ul>
          {boards && <p className="mt-2 text-ink-700">{t('old.boards')}</p>}
          <p className="mt-2 text-ink-700">{t('old.stays')}</p>
          <div className="mt-2 flex flex-wrap gap-2 pb-1">
            <Button variant="secondary" size="sm" disabled={disabled} onClick={() => void onFill(shown).then(() => setShown(null))}>{t('old.fill')}</Button>
            <Button variant="secondary" size="sm" onClick={() => setShown(null)}>{t('conflict.notNow')}</Button>
          </div>
        </>
      )}
    </div>
  );
}
