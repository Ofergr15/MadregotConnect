'use client';

import { useRef, useState } from 'react';
import { AlarmClock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { REQUEST_TIMEOUT_MS, apiHeaders, useApi } from '@/lib/api';
import { saveOrFind } from '@/lib/http/save-or-find';
import { cn, israelToday, memberPackName } from '@/lib/utils';
import { StaffBack } from '@/components/staff/StaffBack';
import { useConfirm } from '@/components/ui/ConfirmStrip';
import { BODY_MAX, POLL_OPTIONS_MAX, TITLE_MAX, type ComposerItem } from '@/lib/scheduled-composer/model';
import { composerErrorKey, draftBody, draftFrom, emptyDraft, previewPost, repeatKey, toggleDay, whenParts, type Draft } from '@/lib/scheduled-composer/view';
import { useFeature } from '@/lib/features/use-feature';
import { EditorPhoneLayout } from '@/components/publish/PhonePreview';
import { draftItem, FeedPreview, LockPreview, PreviewStage } from '@/components/publish/PublishPreview';
import { BackNav, LoadError } from '@/components/ui';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול ← כלי צוות ← הודעות מתוזמנות (task 253) over /api/admin/scheduled-composer (#267):
// the list (soonest first, on/off switch, edit, delete) and the editor — send time, repeat
// days (or one date), audience, importance, push toggle — with "בדיקת שליחה", a dry run
// that says who it would reach and when, writing and sending nothing (…/preview).
// Reading: staff. Saving / testing: approvers, admins, the super user (composerGate).
// ═════════════════════════════════════════════════════════════════════════════

type Item = ComposerItem & { id: string; nextRunAt: string | null };
interface Preview { nextRuns: string[]; audience: number; pushDevices: number; push: boolean; sent: 0 }

const LIST_URL = '/api/admin/scheduled-composer';
/** The words and the hour: what the server fills in by itself (a poll's options, the next run) is not compared. */
const sameItem = (i: Item, b: ReturnType<typeof draftBody>) => i.kind === b.kind && i.titleHe === b.titleHe.trim() && (i.bodyHe ?? '').trim() === (b.bodyHe ?? '').trim()
  && i.audienceType === b.audienceType && (i.audienceId ?? null) === (b.audienceId ?? null) && i.sendTime.slice(0, 5) === b.sendTime && (i.onceDate ?? null) === (b.onceDate ?? null)
  && [...i.repeatDays].sort().join() === [...b.repeatDays].sort().join();

export default function ScheduledPage() {
  const t = useTranslations('staffScheduled');
  const th = useTranslations('staffHub');
  const tPublish = useTranslations('publish'); // the one "no answer" sentence
  const { data, error, mutate } = useApi<{ items: Item[] }>(LIST_URL);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { ask, confirmUi } = useConfirm();
  const status = (error as { status?: number } | undefined)?.status;
  const when = (iso: string) => { const w = whenParts(iso); return `${t(`dayLong_${w.dow}`)} ${w.date} · ${w.time}`; };

  const call = async (url: string, method: string, body?: unknown) => {
    setErr(null);
    const res = await apiHeaders(true)
      .then((headers) => fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })).catch(() => null);
    // The connection dropped. A change may have arrived, so the list is read again.
    if (!res) { setErr(t('err_failed')); if (!url.endsWith('/preview')) void mutate(); return null; }
    const out = await res.json().catch(() => null);
    if (!res.ok) { setErr(t(`err_${composerErrorKey(res.status, out)}`)); return null; }
    return out;
  };

  /** A new one whose save got no answer may be there: it is looked for, now and before a second press. */
  const adding = useRef(saveOrFind<Item>());
  const add = async (d: Draft): Promise<boolean> => {
    setErr(null);
    const known = new Set(data?.items.map((i) => i.id));
    const body = draftBody(d);
    const saved = await adding.current.save({
      key: JSON.stringify(body),
      send: async () => fetch(LIST_URL, { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify(body) }),
      find: async () => {
        const res = await fetch(LIST_URL, { headers: await apiHeaders(), cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!res.ok) throw new Error(String(res.status));
        const { items } = (await res.json()) as { items: Item[] };
        return items.find((i) => !known.has(i.id) && sameItem(i, body));
      },
    });
    if (saved.state === 'unclear') { setErr(tPublish('noAnswer')); void mutate(); }
    if (saved.state === 'refused') setErr(t(`err_${composerErrorKey(saved.status, saved.body)}`));
    return saved.state === 'saved';
  };

  if (error && !data) {
    return (
      <div className="pb-10" dir="rtl">
        <StaffBack />
        {status === 409 || status === 403 || status === 401 ? (
          <p role="alert" className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{status === 409 ? t('err_migration') : th('staffOnly')}</p>
        ) : <LoadError title={th('loadFailed')} onRetry={() => { void mutate(); }} />}
      </div>
    );
  }

  if (draft) {
    return <Editor draft={draft} setDraft={setDraft} err={err} call={call} add={add} when={when}
      onSaved={() => { setDraft(null); void mutate(); }} onCancel={() => { setDraft(null); setErr(null); }} />;
  }

  return (
    <div className="pb-10" dir="rtl">
      <StaffBack />
      <div className="flex items-center gap-3 pb-1">
        <span className="grid h-[44px] w-[44px] place-items-center rounded-[12px] bg-ink-900 text-white"><AlarmClock className="h-6 w-6" aria-hidden /></span>
        <h1 className="min-w-0 flex-1 text-[24px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
        <button type="button" onClick={() => setDraft(emptyDraft(israelToday()))} className="min-h-[44px] rounded-full bg-brand-600 px-4 text-[14px] font-bold text-white">{t('new')}</button>
      </div>
      <p className="px-1 pb-3 text-[12.5px] text-ink-400">{t('dryRunOnly')}</p>
      {confirmUi}
      {err && <p role="alert" className="mb-2 rounded-[12px] bg-[#FEF2F2] px-3 py-2 text-[13px] text-[#b91c1c]">{err}</p>}
      {!data && <div className="h-40 animate-pulse rounded-[16px] bg-card" />}
      {data && data.items.length === 0 && <p className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-500">{t('empty')}</p>}
      {data && data.items.length > 0 && (
        <ul className="overflow-hidden rounded-[16px] bg-card">
          {data.items.map((it) => {
            const rk = repeatKey(it.repeatDays);
            return (
              <li key={it.id} data-item={it.id} className="flex items-center gap-2.5 border-t-[0.5px] border-black/[0.07] px-3 py-2.5 first:border-t-0">
                <span className={cn('text-[24px] font-black tabular-nums', it.enabled ? 'text-ink-900' : 'text-ink-300')}><bdi dir="ltr">{it.sendTime}</bdi></span>
                <span className="min-w-0 flex-1">
                  <b dir="auto" className="block truncate text-[14px] text-ink-900">{it.titleHe}</b>
                  <small className="block text-[11.5px] text-ink-400">
                    {t(`kind_${it.kind}`)} · {rk ? t(rk) : it.repeatDays.map((d) => t(`day_${d}`)).join(' ')} · {it.enabled ? (it.nextRunAt ? t('next', { when: when(it.nextRunAt) }) : t('noNext')) : t('off')}
                  </small>
                </span>
                <label className="inline-flex min-h-[44px] items-center">
                  <span className="sr-only">{t('enabledLabel')}</span>
                  <input type="checkbox" role="switch" checked={it.enabled} className="h-5 w-9 accent-brand-600"
                    onChange={async (e) => { if (await call(`/api/admin/scheduled-composer/${it.id}`, 'PATCH', { enabled: e.target.checked })) void mutate(); }} />
                </label>
                <button type="button" onClick={() => setDraft(draftFrom(it, israelToday()))} className="min-h-[44px] px-1.5 text-[13px] text-brand-600">{t('edit')}</button>
                <button type="button" className="min-h-[44px] px-1.5 text-[13px] text-[#b91c1c]"
                  onClick={() => ask(t('deleteAsk', { title: it.titleHe }), async () => { if (await call(`/api/admin/scheduled-composer/${it.id}`, 'DELETE')) void mutate(); }, t('deleteYes'))}>
                  {t('delete')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Editor({ draft: d, setDraft, err, call, add, when, onSaved, onCancel }: {
  draft: Draft; setDraft: (d: Draft) => void; err: string | null;
  call: (url: string, method: string, body?: unknown) => Promise<unknown>;
  add: (d: Draft) => Promise<boolean>;
  when: (iso: string) => string; onSaved: () => void; onCancel: () => void;
}) {
  const t = useTranslations('staffScheduled');
  const th = useTranslations('staffHub');
  const set = (p: Partial<Draft>) => { setDraft({ ...d, ...p }); setPreview(null); };
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const { data: groups } = useApi<{ groups?: Array<{ id: string; name: string | null }> }>(d.audienceType === 'group' ? '/api/groups' : null);
  const { data: roster } = useApi<Array<{ id: string; name: string | null; status?: string | null }>>(d.audienceType === 'athlete' ? '/api/athletes' : null);
  const field = 'min-h-[44px] w-full rounded-xl border border-black/10 bg-page px-3 text-[15px] focus:outline-none focus:ring-2 focus:ring-brand-600';
  const label = 'block px-1 pb-1.5 pt-3.5 text-[12.5px] font-extrabold text-ink-500';
  const chip = (on: boolean) => cn('min-h-[44px] rounded-full px-3.5 text-[13.5px] font-bold', on ? 'bg-ink-900 text-white' : 'bg-card text-ink-700');
  // T-16: the post as a member will see it, in a phone beside the editor (flag `editor_phone_preview`, default off).
  const phone = useFeature('editor_phone_preview');
  const post = previewPost(d);
  const stage = (framed: boolean) => (
    <PreviewStage places={post.push ? ['feed', 'push'] : ['feed']} framed={framed}>
      {(p) => p === 'feed'
        ? <FeedPreview item={draftItem({ body: post.body, payload: post.payload })} pinnedUntil={null} />
        : <LockPreview title={post.push?.title ?? ''} body={post.push?.body ?? ''} framed={framed} />}
    </PreviewStage>
  );

  const runPreview = async () => {
    setBusy('preview');
    const out = await call('/api/admin/scheduled-composer/preview', 'POST', draftBody(d));
    setPreview(out as Preview | null);
    setBusy(null);
  };
  const save = async () => {
    setBusy('save');
    const out = d.id ? await call(`${LIST_URL}/${d.id}`, 'PATCH', draftBody(d)) : await add(d);
    setBusy(null);
    if (out) onSaved();
  };

  return (
    <EditorPhoneLayout on={phone} preview={stage(true)}>
    <div className="pb-10" dir="rtl">
      <BackNav label={t('title')} onBack={onCancel} swipe={false} />
      <h1 className="px-1 pb-1 text-[24px] font-extrabold text-ink-900">{d.id ? t('editorEdit') : t('editorNew')}</h1>
      {/* Narrower than lg the phone frame is not drawn; the same preview, unframed, under the title. */}
      {phone && <div className="pt-2 lg:hidden">{stage(false)}</div>}

      <div role="radiogroup" aria-label={t('kindLabel')} className="flex gap-1.5 pt-2">
        {(['message', 'poll'] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={d.kind === k} onClick={() => set({ kind: k })} className={chip(d.kind === k)}>{t(`kind_${k}`)}</button>)}
      </div>

      <label htmlFor="sc-title" className={label}>{t('titleLabel')}</label>
      <input id="sc-title" value={d.titleHe} maxLength={TITLE_MAX} onChange={(e) => set({ titleHe: e.target.value })} dir="auto" className={field} />
      <label htmlFor="sc-body" className={label}>{t('bodyLabel')}</label>
      <textarea id="sc-body" value={d.bodyHe} maxLength={BODY_MAX} rows={3} onChange={(e) => set({ bodyHe: e.target.value })} dir="auto" className={cn(field, 'py-2')} />

      {d.kind === 'poll' && (
        <fieldset>
          <legend className={label}>{t('optionsLabel')}</legend>
          <div className="space-y-1.5">
            {d.pollOptionsHe.map((o, i) => (
              <div key={i} className="flex gap-1.5">
                <input aria-label={t('optionN', { n: i + 1 })} value={o} maxLength={80} dir="auto" className={field}
                  onChange={(e) => set({ pollOptionsHe: d.pollOptionsHe.map((x, j) => (j === i ? e.target.value : x)) })} />
                {d.pollOptionsHe.length > 2 && (
                  <button type="button" aria-label={t('removeOption', { n: i + 1 })} onClick={() => set({ pollOptionsHe: d.pollOptionsHe.filter((_, j) => j !== i) })} className="min-h-[44px] min-w-[44px] rounded-xl bg-card text-ink-500">×</button>
                )}
              </div>
            ))}
          </div>
          {d.pollOptionsHe.length < POLL_OPTIONS_MAX && (
            <button type="button" onClick={() => set({ pollOptionsHe: [...d.pollOptionsHe, ''] })} className="min-h-[44px] px-1 text-[13.5px] font-bold text-brand-600">{t('addOption')}</button>
          )}
        </fieldset>
      )}

      <label htmlFor="sc-time" className={label}>{t('timeLabel')}</label>
      <input id="sc-time" type="time" value={d.sendTime} onChange={(e) => set({ sendTime: e.target.value })} className={cn(field, 'w-auto tabular-nums')} dir="ltr" />

      <fieldset>
        <legend className={label}>{t('repeatLabel')} · {(() => { const k = repeatKey(d.repeatDays); return k ? t(k) : d.repeatDays.map((x) => t(`day_${x}`)).join(' '); })()}</legend>
        <div className="flex gap-1">
          {[0, 1, 2, 3, 4, 5, 6].map((x) => (
            <button key={x} type="button" aria-pressed={d.repeatDays.includes(x)} aria-label={t(`dayLong_${x}`)} onClick={() => set({ repeatDays: toggleDay(d.repeatDays, x) })}
              className={cn('h-11 w-11 rounded-full text-[14px] font-bold', d.repeatDays.includes(x) ? 'bg-brand-600 text-white' : 'bg-card text-ink-700')}>{t(`day_${x}`)}</button>
          ))}
        </div>
      </fieldset>
      {d.repeatDays.length === 0 && (
        <>
          <label htmlFor="sc-date" className={label}>{t('onceDateLabel')}</label>
          <input id="sc-date" type="date" value={d.onceDate} onChange={(e) => set({ onceDate: e.target.value })} className={cn(field, 'w-auto')} dir="ltr" />
        </>
      )}

      <div role="radiogroup" aria-label={t('audienceLabel')}>
        <p className={label}>{t('audienceLabel')}</p>
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'group', 'athlete', 'academy'] as const).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={d.audienceType === a} onClick={() => set({ audienceType: a, audienceId: null })} className={chip(d.audienceType === a)}>{t(`aud_${a}`)}</button>
          ))}
        </div>
      </div>
      {d.audienceType === 'group' && (
        <select aria-label={t('pickGroup')} value={d.audienceId ?? ''} onChange={(e) => set({ audienceId: e.target.value || null })} className={cn(field, 'mt-2')}>
          <option value="">{t('pickGroup')}</option>
          {(groups?.groups ?? []).map((g) => <option key={g.id} value={g.id}>{memberPackName(g.name) || th('noPack')}</option>)}
        </select>
      )}
      {d.audienceType === 'athlete' && (
        <select aria-label={t('pickAthlete')} value={d.audienceId ?? ''} onChange={(e) => set({ audienceId: e.target.value || null })} className={cn(field, 'mt-2')}>
          <option value="">{t('pickAthlete')}</option>
          {(Array.isArray(roster) ? roster : []).filter((a) => a.status !== 'removed').map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      )}

      <div role="radiogroup" aria-label={t('importanceLabel')}>
        <p className={label}>{t('importanceLabel')}</p>
        <div className="flex gap-1.5">
          {(['normal', 'high'] as const).map((i) => <button key={i} type="button" role="radio" aria-checked={d.importance === i} onClick={() => set({ importance: i })} className={chip(d.importance === i)}>{t(`imp_${i}`)}</button>)}
        </div>
      </div>

      <label className="mt-3.5 flex min-h-[44px] items-center gap-3 rounded-xl bg-card px-3">
        <input type="checkbox" role="switch" checked={d.push} onChange={(e) => set({ push: e.target.checked })} className="h-5 w-9 accent-brand-600" />
        <span className="text-[14.5px] text-ink-900">{t('pushLabel')}</span>
      </label>

      {err && <p role="alert" className="mt-3 rounded-[12px] bg-[#FEF2F2] px-3 py-2 text-[13px] text-[#b91c1c]">{err}</p>}

      {preview && (
        <section data-testid="sc-preview" className="mt-3 rounded-[16px] border-[1.5px] border-brand-600/30 bg-card p-3.5 text-[13.5px] text-ink-700">
          <p className="text-[12.5px] font-extrabold text-ink-500">{t('previewTitle')}</p>
          <p className="pt-1 font-bold text-ink-900">{t('previewAudience', { count: preview.audience })}</p>
          <p>{preview.push ? t('previewPush', { count: preview.pushDevices }) : t('previewNoPush')}</p>
          <p>{preview.nextRuns.length ? t('previewRuns', { list: preview.nextRuns.map(when).join(' · ') }) : t('previewNoRuns')}</p>
          <p className="pt-1 text-[11.5px] text-ink-400">{t('previewSent')}</p>
        </section>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={runPreview} disabled={!!busy || !d.titleHe.trim()} className="min-h-[48px] flex-1 rounded-full bg-page text-[14.5px] font-bold text-brand-600 ring-1 ring-brand-600/40 disabled:opacity-40">
          {busy === 'preview' ? t('checking') : t('preview')}
        </button>
        <button type="button" onClick={save} disabled={!!busy || !d.titleHe.trim()} className="min-h-[48px] flex-1 rounded-full bg-brand-600 text-[14.5px] font-bold text-white disabled:opacity-40">
          {busy === 'save' ? t('saving') : t('save')}
        </button>
        <button type="button" onClick={onCancel} className="min-h-[48px] rounded-full px-4 text-[14.5px] text-ink-500">{t('cancel')}</button>
      </div>
    </div>
    </EditorPhoneLayout>
  );
}
