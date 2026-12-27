'use client';

import { useState, useEffect, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trophy, Pencil, Trash2, X, Medal, Check, Clock, Undo2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { parseTime, formatTime } from '@/lib/academy/benchmark';
import { apiHeaders } from '@/lib/api';
import { Spinner, SkeletonList, EmptyState, PartialNote, Sheet, Button, ConfirmSheet, SaveFailed } from '@/components/ui';
import { AthleteLink } from '@/components/AthleteLink';

interface Result {
  id: string;
  test_name: string;
  athlete_name: string;
  athlete_id: string | null;
  time_seconds: number;
  notes: string | null;
  recorded_on: string | null;
  status?: string;
  rank: number | null;
}

const medalColor = (rank: number) =>
  rank === 1 ? 'text-band-3-ink' : rank === 2 ? 'text-ink-500' : rank === 3 ? 'text-band-3-ink' : 'text-ink-400';

export function AcademyResults() {
  const t = useTranslations('academyResults');
  const [results, setResults] = useState<Result[]>([]);
  const [pending, setPending] = useState<Result[]>([]);
  const [rejected, setRejected] = useState<Result[]>([]);
  const [tests, setTests] = useState<string[]>([]);
  const [test, setTest] = useState('2000m');
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Partial<Result> | null>(null);
  const [timeText, setTimeText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  const [failed, setFailed] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<Result | null>(null);

  const fetchResults = useCallback(async () => {
    setLoading(true);
    try {
      const [approvedRes, pendingRes, rejectedList] = await Promise.all([
        // Both carry the session: the board is members-only, the pending queue staff's.
        apiHeaders().then(headers => fetch('/api/academy/benchmarks', { headers })),
        apiHeaders().then(headers => fetch('/api/academy/benchmarks?status=pending', { headers })),
        // Rejected results are kept so a mistake can be undone. Not reading them only hides the undo list.
        apiHeaders().then(headers => fetch('/api/academy/benchmarks?status=rejected', { headers }))
          .then(r => (r.ok ? r.json() : { results: [] }))
          .then(j => (j.results || []) as Result[])
          .catch(() => [] as Result[]),
      ]);
      // An error's body has no results in it, and would read as an empty board.
      if (!approvedRes.ok || !pendingRes.ok) throw new Error(`benchmarks ${approvedRes.status} ${pendingRes.status}`);
      const data = await approvedRes.json();
      const pend = await pendingRes.json();
      setResults(data.results || []);
      setPending(pend.results || []);
      setRejected(rejectedList);
      const t: string[] = data.tests && data.tests.length ? data.tests : ['2000m'];
      setTests(t);
      setTest(prev => (t.includes(prev) ? prev : t[0]));
      setUnread(false);
    } catch (err) {
      setUnread(true);
      console.error('Failed to fetch results:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchResults(); }, [fetchResults]);

  // The time on screen goes with the decision: if the runner changed it meanwhile, nothing is done (400 'changed').
  const moderate = async ({ id, time_seconds }: { id: string; time_seconds: number }, action: 'approve' | 'reject' | 'restore') => {
    setPending(prev => prev.filter(p => p.id !== id));
    setRejected(prev => prev.filter(p => p.id !== id));
    setFailed(false);
    try {
      const res = await fetch('/api/academy/benchmarks', {
        method: 'PATCH', headers: await apiHeaders(true),
        body: JSON.stringify({ id, action, seenSeconds: Number(time_seconds) }),
      });
      if (!res.ok) setFailed(true);
    } catch { setFailed(true); }
    fetchResults();
  };

  const openNew = () => { setEditing({ test_name: test }); setTimeText(''); setError(null); };
  const openEdit = (r: Result) => { setEditing(r); setTimeText(formatTime(r.time_seconds)); setError(null); };

  const save = async () => {
    if (!editing?.athlete_name?.trim()) { setError(t('nameRequired')); return; }
    const secs = parseTime(timeText);
    if (secs == null) { setError(t('timeFormat')); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/academy/benchmarks', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({
          id: editing.id,
          testName: editing.test_name || test,
          athleteName: editing.athlete_name.trim(),
          timeSeconds: secs,
          notes: editing.notes || null,
          recordedOn: editing.recorded_on || null,
        }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || t('saveFailed')); }
      setEditing(null);
      fetchResults();
    } catch (err: any) {
      setError(err.message || t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    setResults(prev => prev.filter(r => r.id !== id));
    setFailed(false);
    try {
      const res = await fetch(`/api/academy/benchmarks?id=${id}`, { method: 'DELETE', headers: await apiHeaders() });
      if (res.ok) return;
    } catch { /* said below, like a refusal */ }
    // It is still there: say so and bring the row back.
    setFailed(true);
    fetchResults();
  };

  const shown = results.filter(r => r.test_name === test);

  if (loading) return <SkeletonList count={4} />;

  return (
    <div className="space-y-4" dir="rtl">
      {unread && <PartialNote onRetry={() => { void fetchResults(); }} />}
      {failed && <SaveFailed action className="px-1" />}
      {/* Pending approval queue — athlete submissions that would rank top-3 */}
      {pending.length > 0 && (
        <div className="bg-band-3/10 border border-band-3/30 rounded-2xl p-4">
          <div className="flex items-center gap-2 mb-3">
            <Clock className="h-4 w-4 text-band-3" />
            <h3 className="text-sm font-bold text-band-3-ink">{t('pendingTitle', { count: pending.length })}</h3>
          </div>
          <div className="space-y-1.5">
            {pending.map(p => (
              <div key={p.id} className="flex items-center gap-3 bg-page/40 rounded-lg px-3 py-2">
                <div className="flex-1 min-w-0">
                  {/* The approve/reject buttons are siblings, not ancestors, so the
                      name can be a link without touching either of them. */}
                  <div className="text-sm text-ink-700 truncate" dir="auto">
                    <AthleteLink athleteId={p.athlete_id} name={p.athlete_name}>{p.athlete_name}</AthleteLink>
                    <span className="text-ink-400"> · {p.test_name}</span>
                  </div>
                  {p.notes && <div className="text-xs text-ink-400 truncate" dir="auto">{p.notes}</div>}
                </div>
                <span className="text-sm font-bold text-ink-700 tabular-nums">{formatTime(p.time_seconds)}</span>
                <button onClick={() => moderate(p, 'approve')} className="p-2.5 rounded-lg text-accent-900 hover:bg-accent-600/15 min-h-[44px] min-w-[44px]" title={t('approve')}><Check className="h-4 w-4" /></button>
                <button onClick={() => setRejecting(p)} className="p-2.5 rounded-lg text-accent-red hover:bg-accent-red/15 min-h-[44px] min-w-[44px]" title={t('reject')}><X className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Rejected results: kept so staff can undo a rejection. Not on the board, not counted. */}
      {rejected.length > 0 && (
        <details className="bg-page/40 border border-page rounded-2xl p-4">
          <summary className="text-sm font-bold text-ink-500 cursor-pointer min-h-[44px] flex items-center">{t('rejectedTitle', { count: rejected.length })}</summary>
          <div className="space-y-1.5 mt-2">
            {rejected.map(r => (
              <div key={r.id} className="flex items-center gap-3 rounded-lg px-3 py-2">
                <div className="flex-1 min-w-0 text-sm text-ink-500 truncate" dir="auto">
                  {r.athlete_name}<span className="text-ink-400"> · {r.test_name}</span>
                </div>
                <span className="text-sm text-ink-500 tabular-nums">{formatTime(r.time_seconds)}</span>
                <button onClick={() => moderate(r, 'restore')} className="p-2.5 rounded-lg text-ink-500 hover:bg-page min-h-[44px] min-w-[44px]" title={t('restore')} aria-label={t('restore')}><Undo2 className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
        </details>
      )}

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {tests.length > 1 ? (
            <select
              value={test}
              onChange={e => setTest(e.target.value)}
              className="bg-page border border-page rounded-lg px-3 h-9 text-sm text-ink-700"
            >
              {tests.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          ) : (
            <span className="flex items-center gap-2 text-sm font-semibold text-ink-700">
              <Trophy className="h-4 w-4 text-band-3" /> {test}
            </span>
          )}
          <span className="text-xs text-ink-400">{t('count', { count: shown.length })}</span>
        </div>
        <Button onClick={openNew} size="sm">
          <Plus className="h-4 w-4" /> {t('addResult')}
        </Button>
      </div>

      {shown.length === 0 ? (!unread && (
        <EmptyState
          icon={Trophy}
          title={t('emptyTitle')}
          description={t('emptyDescription')}
        />
      )) : (
        <div className="space-y-1.5">
          {shown.map(r => (
            <div key={r.id} className="flex items-center gap-3 bg-card/50 border border-page/50 rounded-xl p-3">
              <div className="w-7 text-center shrink-0">
                {r.rank && r.rank <= 3
                  ? <Medal className={cn('h-5 w-5 mx-auto', medalColor(r.rank))} />
                  : <span className="text-sm font-bold text-ink-400">{r.rank ?? '–'}</span>}
              </div>
              <div className="flex-1 min-w-0">
                {/* `athlete_id` is null for a trainee the coach logged a time for who
                    has no app account yet — the "linked" chip beside the name is
                    literally the presence of that id. AthleteLink renders those as
                    plain text, so the chip and the tappability agree. */}
                <div className="font-medium text-ink-700 text-sm truncate flex items-center gap-2" dir="auto">
                  <AthleteLink athleteId={r.athlete_id} name={r.athlete_name} className="truncate">{r.athlete_name}</AthleteLink>
                  {r.athlete_id && <span className="text-3xs px-1.5 py-0.5 rounded bg-accent-600/15 text-accent-900">{t('linked')}</span>}
                </div>
                {r.notes && <div className="text-xs text-ink-400 truncate" dir="auto">{r.notes}</div>}
              </div>
              <div className="text-base font-bold text-ink-700 tabular-nums shrink-0">{formatTime(r.time_seconds)}</div>
              <button onClick={() => openEdit(r)} className="p-2.5 rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page min-h-[44px] min-w-[44px]"><Pencil className="h-4 w-4" /></button>
              <button onClick={() => setDeleteTarget(r.id)} className="p-2.5 rounded-lg text-ink-400 hover:text-accent-red active:text-accent-red hover:bg-accent-red/10 active:bg-accent-red/10 min-h-[44px] min-w-[44px]"><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
        </div>
      )}

      {/* Add/edit sheet */}
      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={editing?.id ? t('editResult') : t('addResult')}>
        <div className="space-y-3">
          <Field label={t('test')}>
            <input value={editing?.test_name || test} onChange={e => setEditing(prev => ({ ...prev, test_name: e.target.value }))}
              className="w-full bg-page border border-page rounded-lg px-3 h-11 text-sm text-ink-700" placeholder="2000m" />
          </Field>
          <Field label={t('fullName')}>
            <input aria-label={t('fullName')} value={editing?.athlete_name || ''} onChange={e => setEditing(prev => ({ ...prev, athlete_name: e.target.value }))}
              dir="auto" className="w-full bg-page border border-page rounded-lg px-3 h-11 text-sm text-ink-700" placeholder={t('fullName')} />
          </Field>
          <Field label={t('timeLabel')}>
            <input value={timeText} onChange={e => setTimeText(e.target.value)} dir="ltr"
              className="w-full bg-page border border-page rounded-lg px-3 h-11 text-sm text-ink-700 tabular-nums" placeholder="5:46.96" />
          </Field>
          <Field label={t('notesOptional')}>
            <input value={editing?.notes || ''} onChange={e => setEditing(prev => ({ ...prev, notes: e.target.value }))}
              dir="auto" className="w-full bg-page border border-page rounded-lg px-3 h-11 text-sm text-ink-700" placeholder="" />
          </Field>
          {error && <p className="text-xs text-accent-red">{error}</p>}
          <Button className="w-full" disabled={saving} onClick={save}>
            {saving && <Spinner size={16} />} {t('save')}
          </Button>
        </div>
      </Sheet>

      <ConfirmSheet
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={t('deleteTitle')}
        description={t('deleteDescription')}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={() => { if (deleteTarget) remove(deleteTarget); }}
      />

      {/* A rejected submission is kept as rejected (off the board), so it can be undone. */}
      <ConfirmSheet
        open={!!rejecting}
        onOpenChange={(o) => !o && setRejecting(null)}
        title={rejecting ? t('rejectTitle', { name: rejecting.athlete_name }) : ''}
        description={rejecting ? t(rejecting.notes ? 'rejectAskNote' : 'rejectAsk', { time: formatTime(rejecting.time_seconds) }) : undefined}
        confirmLabel={t('reject')}
        cancelLabel={t('cancel')}
        onConfirm={() => { if (rejecting) void moderate(rejecting, 'reject'); }}
      />
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-medium text-ink-400 mb-1.5">{label}</label>
      {children}
    </div>
  );
}
