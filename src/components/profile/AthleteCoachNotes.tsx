'use client';

/**
 * The athlete's own, read-only view of the coach notes written about them (web, flag
 * `coach_notes_athlete_web`, default off). Design: native-private ops-plan
 * design/screens-19-12/12-athlete-coach-notes/HANDOFF.md.
 *
 * Exposure is the owner's E1 (19.12, CLAUDE.md "Recorded exposure change 19.12"): a note is read
 * by its author coach, the athlete it is about and managers. This screen widens nothing: it only
 * ever asks GET /api/coach/athlete/{id}/notes for the caller's OWN id, and it draws notes only when
 * the server answers as the athlete reading about themselves (`readOnly: true`). Any other answer —
 * a 403 for a teammate's id, a staff-shaped response — renders nothing about notes.
 */

import { useTranslations } from 'next-intl';
import { Lock, MessageSquare } from 'lucide-react';
import { useApi } from '@/lib/api';
import { FeedAvatar } from '@/components/FeedAvatar';

export interface AthleteNote {
  id: string;
  athleteId: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
  authorId: string | null;
  authorName: string | null;
  canEdit: boolean;
}

interface NotesResponse {
  notes?: AthleteNote[];
  readOnly?: boolean;
  migrationPending?: boolean;
}

/** Statuses that mean "not yours to read" — render nothing, never an error card. */
const SILENT_STATUSES = new Set([401, 403, 404]);

/**
 * The notes this screen may draw: only when the server says the caller is the athlete
 * (`readOnly: true`), only notes about `athleteId`, newest first. Anything else → null.
 */
export function ownNotes(data: NotesResponse | undefined, athleteId: string): AthleteNote[] | null {
  if (!data || data.readOnly !== true || !athleteId) return null;
  return (data.notes ?? [])
    .filter((n) => n.athleteId === athleteId)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayIndex = (d: Date) => Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 864e5);

/** "today" / "yesterday" with the clock, else the weekday + d.M — against one `now`. */
export function noteWhen(iso: string, now: Date): { kind: 'today' | 'yesterday' | 'date'; time: string; date: string; weekday: number } {
  const d = new Date(iso);
  const diff = dayIndex(d) - dayIndex(now);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const date = `${d.getDate()}.${d.getMonth() + 1}`;
  return { kind: diff === 0 ? 'today' : diff === -1 ? 'yesterday' : 'date', time, date, weekday: d.getDay() };
}

/** Month groups, keeping the (newest-first) order. */
export function byMonth(notes: AthleteNote[]): Array<{ key: string; month: number; year: number; notes: AthleteNote[] }> {
  const out: Array<{ key: string; month: number; year: number; notes: AthleteNote[] }> = [];
  for (const n of notes) {
    const d = new Date(n.createdAt);
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    const last = out[out.length - 1];
    if (last && last.key === key) last.notes.push(n);
    else out.push({ key, month: d.getMonth(), year: d.getFullYear(), notes: [n] });
  }
  return out;
}

export function AthleteCoachNotes({ athleteId, now = new Date() }: { athleteId: string; now?: Date }) {
  const t = useTranslations('athleteCoachNotes');
  const key = athleteId ? `/api/coach/athlete/${encodeURIComponent(athleteId)}/notes` : null;
  const { data, error, isLoading, mutate } = useApi<NotesResponse>(key);

  if (!key) return null;

  if (error) {
    const status = (error as { status?: number }).status;
    if (status && SILENT_STATUSES.has(status)) return null;
    return (
      <div role="alert" className="px-8 pt-4 pb-2" data-testid="coach-notes-error">
        <p className="text-base font-semibold text-ink-900">{t('errorTitle')}</p>
        <p className="mt-1.5 mb-3 text-[13px] text-ink-500">{t('errorBody')}</p>
        <button
          type="button"
          onClick={() => void mutate()}
          className="h-11 min-w-[120px] rounded-xl bg-page px-4 text-[15px] font-semibold text-ink-900 active:scale-[0.97]"
        >
          {t('retry')}
        </button>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div aria-busy="true" aria-label={t('loading')} className="mx-4 mt-4 overflow-hidden rounded-2xl bg-card" data-testid="coach-notes-loading">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex gap-3 p-4">
            <span className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-page" />
            <span className="flex-1">
              <span className="block h-[15px] w-[45%] animate-pulse rounded bg-page" />
              <span className="mt-2.5 block h-[13px] w-[95%] animate-pulse rounded bg-page" />
              <span className="mt-1.5 block h-[13px] w-[70%] animate-pulse rounded bg-page" />
            </span>
          </div>
        ))}
      </div>
    );
  }

  const notes = ownNotes(data, athleteId);
  if (notes === null) return null;

  return (
    <div data-testid="coach-notes">
      <p className="mx-5 mt-0.5 mb-2 flex items-start gap-1.5 text-[13px] text-ink-500">
        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        <span>{t('whoSees')}</span>
      </p>

      {notes.length === 0 ? (
        <div className="px-6 pt-8 pb-7 text-center" data-testid="coach-notes-empty">
          <span className="mx-auto mb-4 flex h-[72px] w-[72px] items-center justify-center rounded-[22px] bg-page text-ink-700">
            <MessageSquare className="h-9 w-9" strokeWidth={1.6} aria-hidden />
          </span>
          <p className="text-xl font-bold text-ink-900">{t('emptyTitle')}</p>
          <p className="mt-2 text-[15px] leading-relaxed text-ink-500">{t('emptyBody')}</p>
        </div>
      ) : (
        <>
          {byMonth(notes).map((g, gi) => (
            <section key={g.key}>
              <h2 className="mx-8 mt-4 mb-2 flex items-center justify-between text-[13px] font-semibold text-ink-500">
                <span>{t(`month${g.month}` as 'month0')}</span>
                {gi === 0 && <span className="font-normal">{t('count', { count: notes.length })}</span>}
              </h2>
              <div className="mx-4 mb-2 divide-y divide-page overflow-hidden rounded-2xl bg-card">
                {g.notes.map((n) => {
                  const w = noteWhen(n.createdAt, now);
                  const when = w.kind === 'date' ? t('onDate', { weekday: t(`day${w.weekday}` as 'day0'), date: w.date }) : t(w.kind, { time: w.time });
                  const name = n.authorName || t('coachFallback');
                  const ed = n.editedAt ? noteWhen(n.editedAt, now) : null;
                  return (
                    <article key={n.id} aria-label={t('noteAria', { name, when })} className="flex items-start gap-3 p-4" data-testid="coach-note">
                      <FeedAvatar name={name} url={null} className="h-10 w-10 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          <span className="text-base font-semibold text-ink-900">{name}</span>
                          <span className="rounded-full border border-ink-300 px-1.5 py-0.5 text-[11px] text-ink-700">{t('coachTag')}</span>
                          <span className="ms-auto whitespace-nowrap text-[13px] text-ink-500 tabular-nums">{when}</span>
                        </div>
                        <p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-normal text-ink-900 [overflow-wrap:anywhere]">{n.body}</p>
                        {ed && (
                          <span className="mt-1.5 block text-[13px] text-ink-500">
                            {t('edited', { when: ed.kind === 'date' ? t('onDate', { weekday: t(`day${ed.weekday}` as 'day0'), date: ed.date }) : t(ed.kind, { time: ed.time }) })}
                          </span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
          <p className="mx-8 mt-3 mb-6 text-[13px] text-ink-500">{t('footer')}</p>
        </>
      )}
    </div>
  );
}
