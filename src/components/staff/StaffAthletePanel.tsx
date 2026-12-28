'use client';

import { useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { saveOrFind } from '@/lib/http/save-or-find';
import { useConfirm } from '@/components/ui/ConfirmStrip';
import { FOLLOWUP_STATUSES, type FollowupStatus } from '@/lib/feedback/pain-followup';
import { NOTE_MAX, errorKey, followupsFor, shortDate, showStaffPanel, type FollowupItem, type MeLite } from '@/lib/coach/staff-athlete-view';

// ═════════════════════════════════════════════════════════════════════════════
// The athlete page's staff-only part (task 254): private coach notes (#302, migration
// 353) and this runner's pain follow-ups routed to the viewer (#283, migration 351).
// Rendered — and fetched — only for a verified staff viewer on someone else's page; the
// APIs refuse everyone else anyway (that is the boundary, this is the second wall).
// ═════════════════════════════════════════════════════════════════════════════

interface Note { id: string; body: string; createdAt: string; editedAt: string | null; authorName: string | null; canEdit: boolean }
interface Thread { status: FollowupStatus; notes: Array<{ id: string; authorName: string | null; statusFrom: string | null; statusTo: string | null; note: string | null; createdAt: string }> }

const request = async (url: string, method: string, body?: unknown) =>
  fetch(url, { method, headers: await apiHeaders(true), body: body === undefined ? undefined : JSON.stringify(body) });

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; status: number }> {
  const res = await request(url, method, body);
  return { ok: res.ok, status: res.status };
}
const failed = { ok: false, status: 0 };

export function StaffAthletePanel({ athleteId, viewerId }: { athleteId: string; viewerId: string | null | undefined }) {
  const t = useTranslations('staffAthlete');
  const { data: me } = useApi<MeLite>('/api/auth/me');
  if (!showStaffPanel(me, viewerId, athleteId)) return null;
  return (
    <section data-testid="staff-athlete-panel" aria-labelledby="staff-panel-title" className="space-y-3 rounded-[16px] border-[1.5px] border-dashed border-ink-300 bg-card p-3.5" dir="rtl">
      <div className="flex flex-wrap items-center gap-2">
        <Lock className="h-4 w-4 text-ink-500" aria-hidden />
        <h2 id="staff-panel-title" className="text-[15px] font-extrabold text-ink-900">{t('sectionTitle')}</h2>
        <small className="text-[12px] text-ink-400">{t('sectionNote')}</small>
      </div>
      <CoachNotes athleteId={athleteId} />
      <PainFollowups athleteId={athleteId} />
    </section>
  );
}

function CoachNotes({ athleteId }: { athleteId: string }) {
  const t = useTranslations('staffAthlete');
  const key = `/api/coach/athlete/${athleteId}/notes`;
  const { data, error, mutate } = useApi<{ notes: Note[]; migrationPending?: boolean }>(key);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { ask, confirmUi } = useConfirm();
  const run = async (url: string, method: string, body?: unknown) => {
    setBusy(true); setErr(null);
    const r = await send(url, method, body).catch(() => failed);
    setBusy(false);
    if (!r.ok) { setErr(t(`err_${errorKey(r.status)}`)); return false; }
    void mutate();
    return true;
  };
  const adding = useRef(saveOrFind<Note>());
  /** A note whose save got no answer is looked for before it is said to have failed: the second press left it there twice. */
  const add = async () => {
    setBusy(true); setErr(null);
    // The list was not on screen: an old note with these words can't be told from this one, so it is sent as before.
    const known = data && new Set(data.notes.map((n) => n.id));
    const body = text.trim();
    const saved = await adding.current.save({
      key: body,
      send: () => request(key, 'POST', { body: text }),
      find: async () => {
        if (!known) return undefined;
        const res = await fetch(key, { headers: await apiHeaders(), cache: 'no-store', signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new Error(String(res.status));
        return ((await res.json()) as { notes: Note[] }).notes.find((n) => n.canEdit && !known.has(n.id) && n.body === body);
      },
    });
    setBusy(false);
    void mutate();
    if (saved.state === 'saved') setText('');
    else setErr(t(`err_${errorKey(saved.state === 'refused' ? saved.status : 0)}`));
  };
  // Out of this coach's scope (an academy coach on another coach's trainee): the API says 403 — show nothing.
  if (!data && (error as { status?: number } | undefined)?.status === 403) return null;
  const field = 'w-full rounded-xl border border-black/10 bg-page px-3 py-2 text-[14px] focus:outline-none focus:ring-2 focus:ring-brand-600';
  return (
    <div>
      <h3 className="pb-1.5 text-[13px] font-extrabold text-ink-500">{t('notesTitle')}</h3>
      {confirmUi}
      {data?.migrationPending ? <p className="text-[13px] text-ink-400">{t('notesPending')}</p> : (
        <>
          <ul className="space-y-1.5">
            {(data?.notes ?? []).map((n) => (
              <li key={n.id} data-note={n.id} className="rounded-xl bg-page px-3 py-2">
                {editing?.id === n.id ? (
                  <div className="space-y-1.5">
                    <textarea aria-label={t('edit')} value={editing.body} maxLength={NOTE_MAX} rows={3} dir="auto"
                      onChange={(e) => setEditing({ id: n.id, body: e.target.value })} className={cn(field, 'bg-card')} />
                    <div className="flex gap-2">
                      <button type="button" disabled={busy || !editing.body.trim()}
                        onClick={async () => { if (await run(`${key}/${n.id}`, 'PATCH', { body: editing.body })) setEditing(null); }}
                        className="min-h-[44px] rounded-full bg-brand-600 px-4 text-[13.5px] font-bold text-white disabled:opacity-40">{t('save')}</button>
                      <button type="button" onClick={() => setEditing(null)} className="min-h-[44px] px-3 text-[13.5px] text-ink-500">{t('cancel')}</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p dir="auto" className="whitespace-pre-wrap text-[14px] text-ink-900">{n.body}</p>
                    <div className="flex items-center gap-2 pt-0.5 text-[11.5px] text-ink-400">
                      <span className="min-w-0 flex-1 truncate"><bdi>{n.authorName ?? '—'}</bdi> · {shortDate(n.createdAt)}{n.editedAt ? ` · ${t('edited')}` : ''}</span>
                      {n.canEdit && (
                        <>
                          <button type="button" onClick={() => setEditing({ id: n.id, body: n.body })} className="min-h-[44px] px-1.5 text-brand-600">{t('edit')}</button>
                          <button type="button" onClick={() => ask(t('deleteAsk'), () => { void run(`${key}/${n.id}`, 'DELETE'); }, t('deleteYes'))}
                            className="min-h-[44px] px-1.5 text-[#b91c1c]">{t('delete')}</button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </li>
            ))}
            {data && data.notes.length === 0 && <li className="text-[13px] text-ink-400">{t('notesEmpty')}</li>}
          </ul>
          <label htmlFor={`note-${athleteId}`} className="sr-only">{t('noteLabel')}</label>
          <textarea id={`note-${athleteId}`} value={text} maxLength={NOTE_MAX} rows={2} dir="auto" placeholder={t('notePlaceholder')}
            onChange={(e) => setText(e.target.value)} className={cn(field, 'mt-2')} />
          <button type="button" disabled={busy || !text.trim()} onClick={() => void add()}
            className="mt-1 min-h-[44px] rounded-full bg-brand-600 px-4 text-[13.5px] font-bold text-white disabled:opacity-40">{busy ? t('saving') : t('add')}</button>
        </>
      )}
      {err && <p role="alert" className="mt-1.5 text-[12.5px] text-[#b91c1c]">{err}</p>}
    </div>
  );
}

function PainFollowups({ athleteId }: { athleteId: string }) {
  const t = useTranslations('staffAthlete');
  const { data, error, mutate } = useApi<{ items: FollowupItem[]; migrationPending?: boolean }>('/api/pain-reports/followups');
  if (!data && (error as { status?: number } | undefined)?.status === 403) return null;
  const mine = followupsFor(data?.items, athleteId);
  return (
    <div>
      <h3 className="pb-1.5 text-[13px] font-extrabold text-ink-500">{t('painTitle')}</h3>
      {data?.migrationPending ? <p className="text-[13px] text-ink-400">{t('painPending')}</p>
        : data && mine.length === 0 ? <p className="text-[13px] text-ink-400">{t('painEmpty')}</p>
          : <ul className="space-y-1.5">{mine.map((r) => <FollowupRow key={r.id} r={r} onChange={() => void mutate()} />)}</ul>}
    </div>
  );
}

function FollowupRow({ r, onChange }: { r: FollowupItem; onChange: () => void }) {
  const t = useTranslations('staffAthlete');
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { data: thread, mutate } = useApi<Thread>(open ? `/api/pain-reports/${r.id}/followup` : null);
  const post = async (body: { status?: FollowupStatus; note?: string }) => {
    setBusy(true); setErr(null);
    const res = await send(`/api/pain-reports/${r.id}/followup`, 'POST', body).catch(() => failed);
    setBusy(false);
    if (!res.ok) { setErr(t(`err_${errorKey(res.status)}`)); return false; }
    onChange(); void mutate();
    return true;
  };
  return (
    <li data-report={r.id} className="rounded-xl bg-page px-3 py-2">
      <div className="flex items-center gap-2">
        <b dir="auto" className="min-w-0 flex-1 truncate text-[14px] text-ink-900">{r.areaLabel}</b>
        <small className="text-[12px] text-ink-400">{t('severity', { n: r.severity })} · {shortDate(r.createdAt)}</small>
      </div>
      <div role="radiogroup" aria-label={t('statusLabel')} className="flex flex-wrap gap-1 pt-1.5">
        {FOLLOWUP_STATUSES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={r.followupStatus === s} disabled={busy}
            onClick={() => { if (r.followupStatus !== s) void post({ status: s }); }}
            className={cn('min-h-[44px] rounded-full px-3 text-[13px] font-bold', r.followupStatus === s ? 'bg-ink-900 text-white' : 'bg-card text-ink-700')}>{t(`fu_${s}`)}</button>
        ))}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="ms-auto min-h-[44px] px-2 text-[13px] text-brand-600">{open ? t('hideThread') : t('thread')}</button>
      </div>
      {open && (
        <div className="pt-1.5">
          <ul className="space-y-1 text-[12.5px] text-ink-600">
            {(thread?.notes ?? []).map((n) => (
              <li key={n.id}>
                <span className="text-ink-400">{shortDate(n.createdAt)} · <bdi>{n.authorName ?? '—'}</bdi>: </span>
                {n.statusTo && <b>{t('moved', { from: t(`fu_${(n.statusFrom ?? 'open') as FollowupStatus}`), to: t(`fu_${n.statusTo as FollowupStatus}`) })} </b>}
                {n.note && <bdi className="whitespace-pre-wrap">{n.note}</bdi>}
              </li>
            ))}
          </ul>
          <label htmlFor={`fu-${r.id}`} className="sr-only">{t('fuNoteLabel')}</label>
          <textarea id={`fu-${r.id}`} value={note} rows={2} maxLength={1000} dir="auto" placeholder={t('fuNotePlaceholder')} onChange={(e) => setNote(e.target.value)}
            className="mt-1.5 w-full rounded-lg border border-black/10 bg-card px-2.5 py-1.5 text-[14px] focus:outline-none focus:ring-2 focus:ring-brand-600" />
          <button type="button" disabled={busy || !note.trim()} onClick={async () => { if (await post({ note })) setNote(''); }}
            className="mt-1 min-h-[44px] rounded-full bg-brand-600 px-4 text-[13.5px] font-bold text-white disabled:opacity-40">{t('add')}</button>
        </div>
      )}
      {err && <p role="alert" className="pt-1 text-[12.5px] text-[#b91c1c]">{err}</p>}
    </li>
  );
}
