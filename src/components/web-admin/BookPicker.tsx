'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui';
import { effectiveOffsetSec } from '@/lib/academy/bands';
import { bandThresholdSec } from '@/lib/academy/day-send';
import type { LibraryEntry } from '@/lib/academy/library';
import type { AcademyMembersResponse } from '@/lib/academy/members';
import type { PaceAdjust } from '@/lib/academy/pace-kinds';
import { materialiseWeek } from '@/lib/academy/plan-slot';
import type { ParsedWorkout } from '@/lib/ai/types';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { DAY_HE } from '@/lib/web-admin/plan-table';
import type { WeekFor } from '@/lib/web-admin/one-planner';

const MOST = 40;
type Row = { id: string; name: string; workout?: ParsedWorkout; entry?: LibraryEntry };
const get = async (path: string) => fetch(path, { headers: await bearerHeaders(false), cache: 'no-store' });

/** The book holds a pack's own paces: a workout of one pack is offered only to that pack, and never to the whole club. */
async function readClubBook(to: string | null | undefined): Promise<Row[]> {
  const res = await get('/api/workouts/library?history=1&limit=200');
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(String(res.status));
  const pack = to?.startsWith('pack:') ? Number(to.slice(5)) : null;
  const items = ((await res.json()).items ?? []) as Array<{ id: string; name: string; group: number | null; workout: ParsedWorkout }>;
  return items.filter((i) => i.group == null || i.group === pack).map((i) => ({ id: i.id, name: i.name, workout: i.workout }));
}

async function readAcademyBook(): Promise<Row[]> {
  const res = await get('/api/academy/library');
  if (!res.ok) throw new Error(String(res.status));
  return (((await res.json()).entries ?? []) as LibraryEntry[]).map((entry) => ({ id: entry.id, name: entry.name, entry }));
}

/** An academy workout holds no pace of its own: this trainee's copy, by the rule every academy path prices by. Null = there is nothing to price it by. */
async function pricedFor(athleteId: string, week: string, day: number, entry: LibraryEntry): Promise<ParsedWorkout | null> {
  const [paces, people] = await Promise.all([
    get(`/api/academy/paces-in-force?athleteIds=${encodeURIComponent(athleteId)}&weekStart=${week}`), get('/api/academy/members'),
  ]);
  if (!paces.ok || !people.ok) throw new Error('not read');
  const mine = (await paces.json()).paces?.[athleteId] as { thresholdSec: number | null; adjust: PaceAdjust } | undefined;
  const member = ((await people.json()) as AcademyMembersResponse).members.find((m) => m.athleteId === athleteId);
  if (!mine || !member) throw new Error('not read');
  const made = materialiseWeek({ [day]: { source: 'book', entry } }, {
    athleteId, name: member.name, offsetSec: effectiveOffsetSec(member.paceOffsetSec, member.band),
    thresholdPaceSec: mine.thresholdSec, bandThresholdPaceSec: bandThresholdSec(member.band?.paceProfile), paceAdjust: mine.adjust,
  });
  return made.workouts[0] ?? null;
}

/** "מהספר": a workout of the one book, on the day that is chosen. It goes into the table; nothing is saved here. */
export function BookPicker({ who, week, disabled, onPick }: { who: WeekFor; week: string; disabled: boolean; onPick: (w: ParsedWorkout) => void }) {
  const t = useTranslations('webAdmin.week.book');
  const tw = useTranslations('webAdmin');
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const [day, setDay] = useState(0);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const one = who.athleteId ?? null, to = who.to ?? null;

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setRows(null); setFailed(false);
    (one ? readAcademyBook() : readClubBook(to)).then((r) => { if (alive) setRows(r); }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [open, one, to, tries]);

  const found = useMemo(() => {
    const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (rows ?? []).filter((r) => words.every((x) => r.name.toLowerCase().includes(x)));
  }, [rows, text]);

  const take = async (r: Row) => {
    setSaid(null);
    setBusy(true);
    try {
      const w = r.entry ? await pricedFor(one!, week, day, r.entry) : { ...r.workout!, dayOfWeek: day };
      if (!w) { setSaid(t('noPace')); return; }
      const fresh = { ...w } as ParsedWorkout;
      // Its own place in the week it came from means nothing here.
      for (const k of ['workoutKey', 'partIndex', 'partCount', 'dayPlace'] as const) delete (fresh as unknown as Record<string, unknown>)[k];
      onPick(fresh);
      setSaid(t('added', { name: r.name, day: DAY_HE[day] }));
    } catch { setSaid(t('notPriced')); } finally { setBusy(false); }
  };

  if (!open) return <Button variant="secondary" size="sm" disabled={disabled} onClick={() => setOpen(true)}>{t('open')}</Button>;
  return (
    <section aria-label={t('title')} className="w-full rounded-tile border border-ink-300 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-bold text-ink-900">{t('title')}</h2>
        <label className="flex items-center gap-2 text-sm text-ink-900">{t('day')}
          <select className="min-h-11 rounded-tile border border-ink-300 bg-card px-3 text-sm" value={day} onChange={(e) => setDay(Number(e.target.value))}>
            {DAY_HE.map((d, n) => <option key={d} value={n}>{d}</option>)}
          </select>
        </label>
        <label className="flex min-w-48 flex-1 items-center gap-2 text-sm text-ink-900">{t('search')}
          <input className="min-h-11 w-full rounded-tile border border-ink-300 bg-card px-3 text-sm" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <Button variant="secondary" size="sm" onClick={() => { setOpen(false); setSaid(null); }}>{t('close')}</Button>
      </div>
      {failed ? <div className="mt-3 flex items-center gap-3 text-sm text-ink-900"><p>{t('unread')}</p><Button variant="secondary" size="sm" onClick={() => setTries((n) => n + 1)}>{tw('retry')}</Button></div>
        : !rows ? <div className="mt-3 flex justify-center"><Spinner /></div>
        : !found.length ? <p className="mt-3 text-sm text-ink-700">{t(rows.length ? 'noMatch' : 'empty')}</p>
        : (
          <ul className="mt-3 max-h-72 overflow-y-auto">
            {found.slice(0, MOST).map((r) => (
              <li key={r.id}>
                <button type="button" disabled={disabled || busy} onClick={() => void take(r)} className="min-h-11 w-full rounded-tile px-2 text-start text-sm text-ink-900 hover:bg-page disabled:opacity-50"><bdi>{r.name}</bdi></button>
              </li>
            ))}
          </ul>
        )}
      {found.length > MOST && <p className="mt-1 text-xs text-ink-700">{t('more', { count: found.length - MOST })}</p>}
      {said && <p role="status" className="mt-2 text-sm text-ink-900">{said}</p>}
    </section>
  );
}
