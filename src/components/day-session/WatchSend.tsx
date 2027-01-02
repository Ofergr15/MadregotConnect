'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Ban, Check, Search, Shirt, TriangleAlert, Unplug, User, Users, Watch, X } from 'lucide-react';
import { InlineIcon } from '@/components/ui/InlineIcon';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { COACH_ID } from '@/lib/constants';
import { cn, GROUP_HEX, GROUP_INK_HEX, GROUP_NEUTRAL_HEX, GROUP_ON_HEX } from '@/lib/utils';
import { packIndexOf } from '@/lib/plans/pace-group';
import { CARD } from '@/components/academy/book/ui';
import { ConfirmStrip } from '@/components/ui/ConfirmStrip';
import { countsOf, reasonText, type WatchState } from '@/lib/day-session/watch-status';
import { personMatches } from '@/lib/search/match';

// "לשלוח לשעונים" (mockup watch-send-v3): who it goes to — everyone, a pack, or by name —
// and then where it stands, runner by runner. Copy lives in messages/{he,en}.json under
// `watchSend`; a runner's state tag reads `tag_<state>`. The failure reasons still come in
// Hebrew from lib/day-session/watch-status (reasonText).

type T = ReturnType<typeof useTranslations<'watchSend'>>;
/** A number, a pace or a time kept left-to-right inside the sentence — `<bdi>` in the messages. */
const bdi = (chunks: ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

interface Athlete { id: string; name: string; group_id?: string; status: string; hasGarmin?: boolean }
interface Group { id: string; name: string; marathonGoal?: string; testOnly?: boolean }

export interface RosterPerson {
  id: string; name: string; pack: 0 | 1 | 2 | 3; hasWatch: boolean;
  /**
   * In none of the club's packs (no group, academy-only): never sent the club week
   * (Ofer, 2026-12-01). Set by the weekly planner; drawn unchecked and disabled, counted
   * nowhere, and `recipientIds` never returns them. `pack` is only the avatar's colour then.
   */
  outOfPack?: boolean;
  /**
   * In the App Review group (`testOnly` in /api/groups), and its name. It is no pack, so choosing a pack never
   * takes them; staff can still pick them by name. `pack` is only the avatar's colour then.
   */
  reviewGroup?: string;
}

const inPack = (p: RosterPerson, k: number) => p.pack === k && !p.outOfPack && !p.reviewGroup;

/** The packs to draw: 1 to 3, and the fourth once somebody is in it. */
const packsOf = (roster: RosterPerson[]) => (roster.some((p) => inPack(p, 3)) ? [0, 1, 2, 3] : [0, 1, 2]);
/** A runner's pack in the tracking (`pack` is whose list they run). */
const shownPack = (r: { pack: number; fourth?: true }) => (r.fourth ? 3 : r.pack);

/** The club as the send screen draws it: active members, each in pack 1..4 (fastest first). */
export function useRoster() {
  const { data: a } = useApi<{ athletes: Athlete[] }>(`/api/athletes?coach_id=${COACH_ID}`);
  const { data: g } = useApi<{ groups: Group[] }>(`/api/groups?coach_id=${COACH_ID}`);
  return useMemo(() => {
    if (!a || !g) return null;
    const groups = g.groups || [];
    const review = new Map(groups.filter((x) => x.testOnly).map((x) => [x.id, x.name]));
    return (a.athletes || []).filter((x) => x.status === 'active')
      .map((x): RosterPerson => {
        const reviewGroup = x.group_id ? review.get(x.group_id) : undefined;
        return { id: x.id, name: x.name, pack: packIndexOf(groups, x.group_id), hasWatch: !!x.hasGarmin, ...(reviewGroup ? { reviewGroup } : {}) };
      })
      .sort((x, y) => x.pack - y.pack || x.name.localeCompare(y.name));
  }, [a, g]);
}

const initials = (n: string) => n.split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();

export function Avatar({ name, pack, size = 36, dim }: { name: string; pack: number; size?: number; dim?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn('grid shrink-0 place-items-center rounded-full font-extrabold', dim && 'opacity-40')}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36), background: GROUP_HEX[pack], color: GROUP_ON_HEX[pack] ?? '#ffffff' }}
    >{initials(name)}</span>
  );
}

function Stack({ people, max = 8, size = 30 }: { people: RosterPerson[]; max?: number; size?: number }) {
  const more = people.length - max;
  return (
    <span className="inline-flex ps-2.5">
      {people.slice(0, max).map((p) => (
        <span key={p.id} className="-ms-2.5 inline-flex rounded-full ring-[2.5px] ring-white"><Avatar name={p.name} pack={p.pack} size={size} /></span>
      ))}
      {more > 0 && <span className="-ms-2.5 grid place-items-center rounded-full bg-[#E7E7EE] text-2xs font-bold text-ink-500 ring-[2.5px] ring-white" style={{ width: size, height: size }}>+{more}</span>}
    </span>
  );
}

const Tick = ({ on, color, mark, disabled }: { on: boolean; color?: string; mark?: string; disabled?: boolean }) => (
  <span
    className={cn('grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full border-2', on ? 'border-transparent' : disabled ? 'border-dashed border-[#E5E5EB]' : 'border-ink-300')}
    style={on ? { background: color || '#1525FF', color: mark || '#ffffff' } : undefined}
  >{on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}</span>
);

export type Mode = 'all' | 'pack' | 'one';

/** Who a send goes to: everyone, some packs, or people by name. */
export interface Recipients { mode: Mode; packs: number[]; picked: string[] }
export const EVERYONE: Recipients = { mode: 'all', packs: [], picked: [] };
/** By name, and nobody picked yet. */
export const NOBODY: Recipients = { mode: 'one', packs: [], picked: [] };

/** The ids a choice comes to — only people with a watch. */
export function recipientIds(roster: RosterPerson[], v: Recipients): string[] {
  const withWatch = roster.filter((p) => p.hasWatch && !p.outOfPack);
  return v.mode === 'all' ? withWatch.map((p) => p.id)
    : v.mode === 'pack' ? withWatch.filter((p) => v.packs.some((k) => inPack(p, k))).map((p) => p.id)
      : v.picked.filter((id) => withWatch.some((p) => p.id === id));
}

/** The button's words for a choice: "לשלוח לכולם · 12", "לשלוח לדבוקה 2 · 5", "לשלוח ל־3". */
export function recipientsLabel(v: Recipients, n: number, t: T): string {
  return v.mode === 'all' ? t('send_all', { count: n })
    : v.mode === 'pack' && v.packs.length === 1 ? t('send_pack', { pack: v.packs[0] + 1, count: n })
      : t('send_some', { count: n });
}

/**
 * כולם · דבוקה · יחידים (mockup watch-send-v3, screens 1–3) — controlled, so the one-day
 * send and the weekly planner draw the same picker and keep the choice themselves.
 */
export function RecipientPicker({ roster, paces, value: v, onChange }: {
  roster: RosterPerson[];
  /** Each pack's pace text, for the rows ("3:15"); null = none to show. */
  paces: Array<string | null>;
  value: Recipients;
  onChange: (next: Recipients) => void;
}) {
  const t = useTranslations('watchSend');
  const [q, setQ] = useState('');
  const set = (patch: Partial<Recipients>) => onChange({ ...v, ...patch });
  const withWatch = roster.filter((p) => p.hasWatch && !p.outOfPack);
  const noWatch = roster.filter((p) => !p.hasWatch && !p.outOfPack);
  const outside = roster.filter((p) => p.outOfPack);
  const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const shown = q.trim() ? roster.filter((p) => personMatches(p.name, q)) : roster;
  return (
    <div className="space-y-3">
        <div className="flex rounded-[13px] bg-[#E3E3E9] p-[3px]" role="tablist">
          {([['all', Users, t('mode_all')], ['pack', Shirt, t('mode_pack')], ['one', User, t('mode_one')]] as const).map(([m, e, label]) => (
            <button key={m} type="button" role="tab" aria-selected={v.mode === m} onClick={() => set({ mode: m })}
              className={cn('flex min-h-[52px] flex-1 flex-col items-center justify-center rounded-[11px] text-[15px] font-bold', v.mode === m ? 'bg-white text-ink-900 shadow-[0_2px_8px_rgba(0,0,0,0.08)]' : 'text-ink-500')}>
              <InlineIcon icon={e} className="h-[18px] w-[18px]" />{label}
            </button>
          ))}
        </div>

        {v.mode === 'all' && (
          <>
            <div className={cn(CARD, 'px-4 pb-4 pt-5 text-center')}>
              <p className="text-[15px] font-semibold text-ink-500">{t('all_reaches')}</p>
              <p className="text-[64px] font-extrabold leading-none tracking-tight text-ink-900"><bdi dir="ltr">{withWatch.length}</bdi></p>
              <p className="mt-1 text-[15px] font-semibold text-ink-500">{t('all_runners')}</p>
              <div className="mt-3"><Stack people={withWatch} /></div>
              <div className="mt-4 flex border-t border-[#E5E5EB] pt-3.5">
                {packsOf(roster).map((k) => (
                  <div key={k} className="flex-1">
                    <p className="text-[22px] font-extrabold" style={{ color: GROUP_INK_HEX[k] }}><bdi dir="ltr">{withWatch.filter((p) => inPack(p, k)).length}</bdi></p>
                    <p className="text-xs font-bold text-ink-500">{t('pack', { n: k + 1 })}{paces[k] && <> · <bdi dir="ltr">{paces[k]}</bdi></>}</p>
                  </div>
                ))}
              </div>
            </div>
            {noWatch.length > 0 && (
              <div className={cn(CARD, 'flex items-center gap-3 px-4 py-3')}>
                <Unplug className="h-5 w-5 shrink-0 text-ink-500" aria-hidden />
                <span className="min-w-0 flex-1">
                  <b className="block text-[15px] text-ink-900">{t.rich('noWatch_count', { count: noWatch.length, bdi })}</b>
                  <small className="block truncate text-13 text-ink-400">{noWatch.map((p) => p.name).join(', ')}</small>
                </span>
                <span className="rounded-lg bg-[#EFEFF4] px-2 py-1 text-xs font-bold text-ink-500">{t('wontGet')}</span>
              </div>
            )}
            {outside.length > 0 && (
              <div className={cn(CARD, 'flex items-center gap-3 px-4 py-3')} data-testid="out-of-pack">
                <Ban className="h-5 w-5 shrink-0 text-ink-500" aria-hidden />
                <span className="min-w-0 flex-1">
                  <b className="block text-[15px] text-ink-900">{t.rich('outOfPack_count', { count: outside.length, bdi })}</b>
                  <small className="block truncate text-13 text-ink-400">{outside.map((p) => p.name).join(', ')}</small>
                </span>
                <span className="rounded-lg bg-[#EFEFF4] px-2 py-1 text-xs font-bold text-ink-500">{t('wontGet')}</span>
              </div>
            )}
          </>
        )}

        {v.mode === 'pack' && (
          <>
            <p className="px-1.5 text-13 font-bold text-ink-400">{t('pack_pick')}</p>
            <div className={cn(CARD, 'overflow-hidden')}>
              {packsOf(roster).map((k) => {
                const members = roster.filter((p) => inPack(p, k));
                const ready = members.filter((p) => p.hasWatch);
                const on = v.packs.includes(k);
                return (
                  <button key={k} type="button" onClick={() => set({ packs: toggle(v.packs, k) })} aria-pressed={on}
                    className="flex w-full items-center gap-3 border-b border-[#EFEFF4] px-4 py-3.5 text-start last:border-0">
                    <span className="grid h-[46px] w-[46px] shrink-0 place-items-center rounded-[15px] text-xl font-extrabold" style={{ background: GROUP_HEX[k], color: GROUP_ON_HEX[k] }}>{k + 1}</span>
                    <span className="min-w-0 flex-1">
                      <b className="block text-[17px] text-ink-900">{t('pack', { n: k + 1 })}</b>
                      <small className="block text-13 text-ink-500">
                        {paces[k] && <>{t.rich('pack_reps', { pace: paces[k], b: (c) => <b style={{ color: GROUP_INK_HEX[k] }}><bdi dir="ltr">{c}</bdi></b> })} · </>}
                        {t.rich('pack_ready', { ready: ready.length, total: members.length, bdi })}
                      </small>
                      <span className="mt-1.5 block"><Stack people={members} max={6} size={26} /></span>
                    </span>
                    <Tick on={on} color={GROUP_HEX[k]} mark={GROUP_ON_HEX[k]} />
                  </button>
                );
              })}
            </div>
          </>
        )}

        {v.mode === 'one' && (
          <>
            <label className="flex h-11 items-center gap-2 rounded-xl bg-[#E3E3E9] px-3 text-ink-400">
              <Search className="h-4 w-4" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchByName')} className="min-w-0 flex-1 bg-transparent text-base text-ink-900 outline-none placeholder:text-ink-400" />
            </label>
            {v.picked.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-13 font-bold text-ink-500">{t('picked')}</span>
                {v.picked.map((id) => {
                  const p = roster.find((x) => x.id === id);
                  return (
                    <button key={id} type="button" onClick={() => set({ picked: v.picked.filter((x) => x !== id) })}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-brand-600/10 px-2.5 text-13 font-bold text-brand-600">
                      {p?.name.split(' ')[0]}<X className="h-3 w-3" />
                    </button>
                  );
                })}
              </div>
            )}
            {[...packsOf(roster).map((k) => ({ title: t('pack', { n: k + 1 }), color: GROUP_INK_HEX[k] as string, list: shown.filter((p) => inPack(p, k)) })),
              ...[...new Set(shown.filter((p) => !p.outOfPack).flatMap((p) => p.reviewGroup ?? []))].map((name) => ({ title: name, color: GROUP_NEUTRAL_HEX, list: shown.filter((p) => p.reviewGroup === name && !p.outOfPack) })),
            ].map(({ title, color, list }) => {
              if (!list.length) return null;
              return (
                <div key={title} className="space-y-1.5">
                  <p className="px-1.5 text-13 font-extrabold" style={{ color }}>● {title}</p>
                  <div className={cn(CARD, 'overflow-hidden')}>
                    {list.map((p) => {
                      const on = v.picked.includes(p.id);
                      return (
                        <button key={p.id} type="button" disabled={!p.hasWatch} onClick={() => set({ picked: toggle(v.picked, p.id) })} aria-pressed={on}
                          className="flex min-h-[60px] w-full items-center gap-3 border-b border-[#EFEFF4] px-4 text-start last:border-0">
                          <Avatar name={p.name} pack={p.pack} dim={!p.hasWatch} />
                          <span className="min-w-0 flex-1">
                            <b className={cn('block truncate text-base font-semibold', p.hasWatch ? 'text-ink-900' : 'text-ink-400')}>{p.name}</b>
                            <small className="block text-13 text-ink-400">{p.hasWatch ? t('garmin') : t('noWatchConnected')}</small>
                          </span>
                          <Tick on={on} disabled={!p.hasWatch} />
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {shown.some((p) => p.outOfPack) && (
              <div className="space-y-1.5">
                <p className="px-1.5 text-13 font-extrabold text-ink-400">● {t('outOfPack')}</p>
                <div className={cn(CARD, 'overflow-hidden')}>
                  {shown.filter((p) => p.outOfPack).map((p) => (
                    <button key={p.id} type="button" disabled aria-pressed={false} aria-disabled
                      className="flex min-h-[60px] w-full items-center gap-3 border-b border-[#EFEFF4] px-4 text-start last:border-0">
                      <Avatar name={p.name} pack={p.pack} dim />
                      <span className="min-w-0 flex-1">
                        <b className="block truncate text-base font-semibold text-ink-400">{p.name}</b>
                        <small className="block text-13 text-ink-400">{t('outOfPack_wontGet')}</small>
                      </span>
                      <Tick on={false} disabled />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
    </div>
  );
}

/** What is asked before a send to everyone or to whole packs; null for people picked by name, who were each tapped. `week`: the workouts chosen in the planner, not one. */
export function sendQuestion(v: Recipients, n: number, t: T, what: 'workout' | 'week' = 'workout'): string | null {
  const week = what === 'week';
  return v.mode === 'all' ? t(week ? 'ask_all_week' : 'ask_all', { count: n })
    : v.mode === 'pack' ? t(week ? 'ask_pack_week' : 'ask_pack', { packs: [...v.packs].sort().map((k) => k + 1).join(', '), packCount: v.packs.length, count: n })
      : null;
}

/**
 * Who it goes to, with the session above and the send button below (the one-day send). Opens with nobody picked, so
 * one tap sends to nobody; everyone or a whole pack is asked about first, with how many people get it.
 */
export function WatchChoose({ roster, paces, session, busy, onSend }: {
  roster: RosterPerson[];
  paces: Array<string | null>;
  session: ReactNode;
  busy: boolean;
  onSend: (ids: string[]) => void;
}) {
  const t = useTranslations('watchSend');
  const [value, setValue] = useState<Recipients>(NOBODY);
  const [asking, setAsking] = useState(false);
  const ids = recipientIds(roster, value);
  const question = sendQuestion(value, ids.length, t);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4">
        {session}
        <RecipientPicker roster={roster} paces={paces} value={value} onChange={(next) => { setAsking(false); setValue(next); }} />
      </div>
      <div className="shrink-0 border-t border-[#E6E6EC] bg-page/95 px-4 pb-7 pt-3">
        <button type="button" disabled={!ids.length || busy} onClick={() => (question ? setAsking(true) : onSend(ids))}
          className="flex h-14 w-full items-center justify-center gap-2 rounded-[17px] bg-brand-600 text-[17px] font-extrabold text-white shadow-[0_10px_24px_-10px_rgba(21,37,255,0.6)] disabled:opacity-40">
          <InlineIcon icon={Watch} />{busy ? t('sending') : recipientsLabel(value, ids.length, t)}
        </button>
      </div>
      {asking && question && !busy && ids.length > 0 && (
        <ConfirmStrip message={question} confirmLabel={recipientsLabel(value, ids.length, t)}
          onConfirm={() => { setAsking(false); onSend(ids); }} onCancel={() => setAsking(false)} />
      )}
    </div>
  );
}

// ── Tracking ───────────────────────────────────────────────────────────────────────────

export interface TrackRunner { athleteId: string; name: string; pack: 0 | 1 | 2; fourth?: true; state: WatchState; error: string | null; at: string | null; reminder?: 'tonight' | string | null; unconfirmed?: true }
export interface TrackAnswer { sentAt: string | null; runners: TrackRunner[]; noWatch: Array<{ athleteId: string; name: string; pack: 0 | 1 | 2; fourth?: true }> }

const clock = (iso: string | null) => (iso
  ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
  : '');

const STATE_TAG: Record<WatchState, string> = {
  ok: 'bg-[#E3F6EA] text-[#12A150]',
  waiting: 'bg-[#FFF4DB] text-[#C27803]',
  failed: 'bg-[#FDEBEB] text-[#E5383B]',
  sending: 'bg-brand-600/10 text-brand-600',
  queued: 'bg-[#EFEFF4] text-ink-500',
};
/** The day passed and the iPhone never confirmed: grey, neither on the way nor failed. */
const isUnconfirmed = (r: TrackRunner) => r.state === 'waiting' && !!r.unconfirmed;

type Filter = 'all' | 'ok' | 'failed' | 'way';

/** Where the send stands. Polls while anyone is still on the way. */
export function useWatchTrack(date: string | null) {
  const [live, setLive] = useState(true);
  const res = useApi<TrackAnswer>(date ? `/api/day-session/watch?date=${date}` : null, { refreshInterval: live ? 2000 : 0 });
  const way = (res.data?.runners || []).some((r) => r.state === 'queued' || r.state === 'sending');
  useEffect(() => { if (res.data) setLive(way); }, [res.data, way]);
  return { ...res, onTheWay: way, wake: () => setLive(true) };
}

export function WatchTrack({ data, onResend, busy }: { data: TrackAnswer; onResend: (ids: string[]) => void; busy: boolean }) {
  const t = useTranslations('watchSend');
  const [filter, setFilter] = useState<Filter>('all');
  const c = countsOf(data.runners);
  const way = c.onTheWay > 0;
  // One day for all of them, so once it passed nobody is still waited for.
  const unconfirmed = data.runners.filter(isUnconfirmed).length;
  const waiting = c.waiting - unconfirmed;
  const failed = data.runners.filter((r) => r.state === 'failed');
  const rows = data.runners.filter((r) => filter === 'all' || (filter === 'ok' ? r.state === 'ok' : filter === 'failed' ? r.state === 'failed' : r.state === 'queued' || r.state === 'sending' || (r.state === 'waiting' && !isUnconfirmed(r))));
  const pct = (n: number) => `${c.total ? (n / c.total) * 100 : 0}%`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4">
        <div className={cn(CARD, 'px-4 py-3.5')}>
          <div className="flex items-baseline justify-between gap-2">
            <b className="text-[19px] text-ink-900">{t.rich('track_title', { ok: c.ok, total: c.total, bdi })}</b>
            <span className="text-13 text-ink-400">{way ? t('sending') : data.sentAt ? t('track_sentAt', { time: clock(data.sentAt) }) : ''}</span>
          </div>
          <div className="mt-2.5 flex h-2.5 overflow-hidden rounded-full bg-[#E7E7EE]" aria-hidden>
            <span style={{ width: pct(c.ok), background: '#12A150' }} />
            <span style={{ width: pct(c.failed), background: '#E5383B' }} />
            <span style={{ width: pct(waiting), background: '#C27803' }} />
            <span style={{ width: pct(unconfirmed), background: '#8A8B96' }} />
          </div>
          {!way && (
            <div className="mt-3 grid grid-cols-4 gap-2 text-center">
              {[[c.ok, t('stat_ok'), '#12A150'], unconfirmed && !waiting ? [unconfirmed, t('tag_unconfirmed'), '#8A8B96'] : [waiting, t('stat_waiting'), '#C27803'], [c.failed, t('stat_failed'), '#E5383B'], [data.noWatch.length, t('stat_noWatch'), '#8A8B96']].map(([n, label, col]) => (
                <div key={label as string} className="rounded-2xl bg-page py-2">
                  <b className="block text-[22px] font-extrabold" style={{ color: col as string }}><bdi dir="ltr">{n}</bdi></b>
                  <small className="text-xs font-bold text-ink-500">{label}</small>
                </div>
              ))}
            </div>
          )}
        </div>

        {!way && failed.length > 0 && (
          <div className={cn(CARD, 'overflow-hidden')}>
            <p className="px-4 pt-3 text-13 font-extrabold text-[#E5383B]">{t('needsAction')}</p>
            {failed.map((r) => (
              <div key={r.athleteId} className="flex items-center gap-3 border-b border-[#EFEFF4] px-4 py-3 last:border-0">
                <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#FDEBEB] text-[#E5383B]"><TriangleAlert className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <b className="block text-[15px] text-ink-900">{r.name} · {t('pack', { n: shownPack(r) + 1 })}</b>
                  <small className="block text-13 leading-snug text-ink-500">{reasonText(r.error)}</small>
                  {r.reminder && (
                    <span className="mt-1 inline-block rounded-lg bg-[#FFF4DB] px-2 py-0.5 text-xs font-bold text-[#C27803]">
                      {r.reminder === 'tonight' ? t('reminder_tonight') : t.rich('reminder_at', { time: clock(r.reminder), bdi })}
                    </span>
                  )}
                </span>
                <button type="button" disabled={busy} onClick={() => onResend([r.athleteId])} className="min-h-[44px] px-1 text-[15px] font-bold text-brand-600">{t('resendOne')}</button>
              </div>
            ))}
          </div>
        )}

        <div className="flex gap-1.5 overflow-x-auto" role="tablist">
          {([['all', t('filter_all'), c.total], ['ok', t('filter_ok'), c.ok], ['failed', t('filter_failed'), c.failed], ['way', t('filter_way'), c.onTheWay + waiting]] as const).map(([f, label, n]) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}
              className={cn('inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-bold', filter === f ? 'bg-ink-900 text-white' : 'bg-white text-ink-500')}>
              {label}<span className="text-xs opacity-75"><bdi dir="ltr">{n}</bdi></span>
            </button>
          ))}
        </div>
        <div className={cn(CARD, 'overflow-hidden')}>
          {rows.length === 0 && <p className="px-4 py-4 text-center text-sm text-ink-400">{t('filter_empty')}</p>}
          {rows.map((r) => (
            <div key={r.athleteId} className="flex min-h-[58px] items-center gap-3 border-b border-[#EFEFF4] px-4 last:border-0">
              <Avatar name={r.name} pack={shownPack(r)} />
              <span className="min-w-0 flex-1">
                <b className="block truncate text-base font-semibold text-ink-900">{r.name}</b>
                <small className="block text-13 font-bold" style={{ color: GROUP_INK_HEX[shownPack(r)] }}>{t('pack', { n: shownPack(r) + 1 })}</small>
              </span>
              {r.state === 'ok' && r.at && <span className="text-xs text-ink-400"><bdi dir="ltr">{clock(r.at)}</bdi></span>}
              <span className={cn('whitespace-nowrap rounded-lg px-2 py-1 text-xs font-bold', isUnconfirmed(r) ? STATE_TAG.queued : STATE_TAG[r.state])}>{t(isUnconfirmed(r) ? 'tag_unconfirmed' : `tag_${r.state}`)}</span>
            </div>
          ))}
        </div>
        {!way && data.noWatch.length > 0 && (
          <p className="px-1.5 text-13 leading-normal text-ink-400">{t('noWatch_list', { names: data.noWatch.map((p) => p.name).join(', ') })}</p>
        )}
      </div>
      {!way && failed.length > 0 && (
        <div className="shrink-0 border-t border-[#E6E6EC] bg-page/95 px-4 pb-7 pt-3">
          <button type="button" disabled={busy} onClick={() => onResend(failed.map((r) => r.athleteId))}
            className="flex h-14 w-full items-center justify-center gap-2 rounded-[17px] bg-white text-[17px] font-extrabold text-ink-900">
            <InlineIcon icon={Watch} />{t.rich('resendFailed', { count: failed.length, bdi })}
          </button>
        </div>
      )}
    </div>
  );
}
