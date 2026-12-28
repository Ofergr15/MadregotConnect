'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { ChevronRight, Handshake, ImagePlus, Lock, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { call, CallError, put } from '@/components/file-library/client';
import { StaffOnlyNotice } from '@/components/StaffOnlyNotice';
import { Button, EmptyState, LoadError, PartialNote, Sheet, SkeletonList, Switch } from '@/components/ui';
import { KINDS, MAX_BENEFIT, MAX_LOGO, MAX_NAME, type SponsorKind } from '@/lib/sponsors/club';
import type { ClubSponsor } from '@/lib/sponsors/club-server';
import { cn } from '@/lib/utils';
import { blank, changesOf, draftOf, keepTheirs, MAX_AGAIN, maybeSent, meet, newerIn, savedIn, SHOWN, typedIn, type Draft, type Field, type Kept } from './form-rules';

// ═════════════════════════════════════════════════════════════════════════════
// "חסויות" (item 138), for admins. Open and closed is one tap in the row, and one tap takes it back. A tap on
// the rest of the row opens the form; its save is at the bottom, by the thumb. A switch moves only after the
// server said yes. What was typed and not saved is still there when the form is opened again. Every change names
// the version it was made from: over a newer one the server writes nothing, and the page says what is there now.
// ═════════════════════════════════════════════════════════════════════════════

export const SPONSORS = '/api/admin/sponsors';
/** What a sponsor gives stays out of the analytics: no click or recording of what is inside. A sheet is drawn outside the page, so it has it too. */
const PRIVATE = 'ph-no-capture';
const WORDS = ['bad_request', 'bad_type', 'too_big', 'empty_file', 'bad_content', 'not_uploaded', 'not_set_up', 'not_found', 'view_as_read_only', 'changed'];
const wordOf = (err: unknown) => {
  const e = err instanceof CallError ? err : null;
  return `problem_${e?.code && WORDS.includes(e.code) ? e.code : e && e.status > 0 ? 'failed' : 'unsure'}`;
};

type Said = { text: string; bad?: boolean; undo?: ClubSponsor };

export function ClubSponsors() {
  const t = useTranslations('clubSponsors');
  const { data, error, mutate } = useSWR<{ sponsors: ClubSponsor[] }>(SPONSORS, (url: string) => call<{ sponsors: ClubSponsor[] }>(url), { errorRetryCount: 1 });
  const [turning, setTurning] = useState<string | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [editing, setEditing] = useState<ClubSponsor | 'new' | null>(null);
  const drafts = useRef(new Map<string, Kept>());

  const e = error as CallError | undefined;
  if (e?.status === 401 || e?.status === 403) return <StaffOnlyNotice scope="admin" />;
  if (e?.status === 404) return <Shell><EmptyState icon={Lock} title={t('notOpen')} description={t('notOpenBody')} className="rounded-card bg-card" /></Shell>;
  if (e?.code === 'not_set_up') return <Shell><EmptyState icon={Lock} title={t('notSetUp')} description={t('notSetUpBody')} className="rounded-card bg-card" /></Shell>;

  const sponsors = data?.sponsors ?? [];
  const take = (s: ClubSponsor) => {
    void mutate((d) => (d ? { sponsors: d.sponsors.some((x) => x.id === s.id) ? d.sponsors.map((x) => (x.id === s.id ? s : x)) : [...d.sponsors, s] } : d), { revalidate: false });
  };
  const turn = async (s: ClubSponsor, open: boolean) => {
    if (turning) return;
    setTurning(s.id); setSaid(null);
    try {
      const sponsor = await turned(s, open, take);
      take(sponsor);
      setSaid({ text: t(open ? 'opened' : 'closed', { name: sponsor.name }), undo: sponsor });
    } catch (err) { setSaid({ text: t(wordOf(err)), bad: true }); void mutate(); } finally { setTurning(null); }
  };
  const key = editing === 'new' ? 'new' : editing?.id;

  return (
    <Shell>
      <div className="flex items-center justify-between gap-3 pb-3">
        <p className="px-1 text-sm font-semibold text-ink-500">{data ? t('count', { open: sponsors.filter((s) => s.open).length, all: sponsors.length }) : ''}</p>
        <Button disabled={!data} onClick={() => setEditing('new')}><Plus className="h-4 w-4" aria-hidden />{t('add')}</Button>
      </div>
      <div aria-live="polite">
        {said && (
          <p role={said.bad ? 'alert' : 'status'} className={cn('mb-3 flex min-h-[48px] items-center gap-3 rounded-card bg-card px-4 text-sm font-bold', said.bad ? 'text-accent-red-ink' : 'text-ink-900')}>
            <span dir="auto" className="flex-1">{said.text}</span>
            {said.undo && <button type="button" onClick={() => { void turn(said.undo!, !said.undo!.open); }} className="min-h-[44px] shrink-0 px-2 text-brand-600">{t('undo')}</button>}
          </p>
        )}
      </div>
      {!data && !error && <SkeletonList count={5} />}
      {!data && error && <LoadError title={t('loadFailed')} description={t('loadFailedBody')} onRetry={() => { void mutate(); }} />}
      {data && error && <PartialNote text={t('oldList')} onRetry={() => { void mutate(); }} />}
      {data && !sponsors.length && <EmptyState icon={Handshake} title={t('empty')} description={t('emptyBody')} className="rounded-card bg-card" />}
      {sponsors.length > 0 && (
        <ul className="overflow-hidden rounded-card bg-card divide-y divide-page">
          {sponsors.map((s) => (
            <li key={s.id} data-sponsor={s.id} className="flex items-start">
              <button type="button" onClick={() => setEditing(s)} className="flex min-w-0 flex-1 items-start gap-3 py-3.5 ps-4 text-start active:bg-page/60">
                <Logo name={s.name} url={s.logoUrl} faded={!s.open} />
                <span className="min-w-0 flex-1">
                  <b dir="auto" className={cn('block truncate text-base', s.open ? 'text-ink-900' : 'text-ink-500')}>{s.name}</b>
                  <span className="block text-xs text-ink-500">{[s.kind ? t(`kind_${s.kind}`) : t('noKind'), t(s.signed ? 'signed' : 'notSigned')].join(' · ')}</span>
                  <span className="mt-1.5 grid gap-x-6 gap-y-0.5 md:grid-cols-2">
                    {SHOWN.map((a) => (
                      <span key={a} className="flex min-w-0 gap-1.5 text-13">
                        <span className="shrink-0 font-semibold text-ink-700">{t(`who_${a}`)}:</span>
                        <span dir="auto" className={cn('truncate', s.benefits[a] ? 'text-ink-700' : 'text-ink-500')}>{s.benefits[a] || t('nothing')}</span>
                      </span>
                    ))}
                  </span>
                  {s.inPerks && <span className="mt-1.5 inline-block rounded-lg bg-[#FFF4E5] px-2 py-1 text-xs font-semibold text-[#8A4308]">{t('inPerks')}</span>}
                </span>
              </button>
              <span className="flex w-[76px] shrink-0 flex-col items-center gap-1 pt-4">
                <Switch checked={s.open} loading={turning === s.id} disabled={!!turning} onChange={(v) => { void turn(s, v); }} ariaLabel={t('openFor', { name: s.name })} />
                <span className="text-xs text-ink-500" aria-hidden>{t(s.open ? 'isOpen' : 'isClosed')}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <Sheet className={PRIVATE} open={!!editing} onOpenChange={(v) => { if (!v) setEditing(null); }} title={editing === 'new' ? t('add') : editing ? <bdi>{editing.name}</bdi> : ''}>
        {editing && key && (
          <Form
            key={key}
            row={editing === 'new' ? null : editing}
            first={drafts.current.get(key)}
            keep={(k) => { if (k) drafts.current.set(key, k); else drafts.current.delete(key); }}
            onNewer={take}
            onSaved={(s) => { take(s); drafts.current.delete(key); setEditing((now) => (now === editing ? null : now)); setSaid({ text: t('saved', { name: s.name }) }); }}
          />
        )}
      </Sheet>
    </Shell>
  );
}

/** Over a newer version nothing was written: it goes again over that one, unless it is already so. Every other end is the caller's. */
async function turned(s: ClubSponsor, open: boolean, onNewer: (now: ClubSponsor) => void): Promise<ClubSponsor> {
  for (let over = s, again = 0; ; again += 1) {
    try {
      return (await call<{ sponsor: ClubSponsor }>(`${SPONSORS}/${s.id}`, 'PATCH', { open, ifUpdatedAt: over.updatedAt })).sponsor;
    } catch (err) {
      const now = newerIn(err, s.id);
      if (!now) throw err;
      onNewer(now);
      if (now.open === open) return now;
      if (again >= MAX_AGAIN) throw err;
      over = now;
    }
  }
}

function Shell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('clubSponsors');
  return (
    <div className={cn(PRIVATE, 'mx-auto max-w-4xl pb-10')}>
      <Link href="/dashboard/coach-tools" className="inline-flex min-h-[44px] items-center gap-1 px-1 text-base text-brand-600">
        <ChevronRight className="h-4 w-4 ltr:rotate-180" aria-hidden />{t('back')}
      </Link>
      <h1 className="px-1 text-3xl font-extrabold tracking-tight text-ink-900">{t('title')}</h1>
      <p className="px-1 pb-4 pt-1 text-sm text-ink-500">{t('intro')}</p>
      {children}
    </div>
  );
}

function Logo({ name, url, faded }: { name: string; url: string | null; faded?: boolean }) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className={cn('grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-tile bg-page text-lg font-bold text-ink-500', faded && 'opacity-60')} aria-hidden>
      {url && broken !== url
        // eslint-disable-next-line @next/next/no-img-element -- a private link of one hour: the image service must not keep a copy
        ? <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setBroken(url)} className="h-full w-full object-contain" />
        : [...name.trim()][0]?.toUpperCase() ?? <ImagePlus className="h-5 w-5" />}
    </span>
  );
}

/** What was typed, and what was saved meanwhile, one under the other. */
function Both({ f, k }: { f: Field; k: Kept }) {
  const t = useTranslations('clubSponsors');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView?.({ block: 'center' }); }, []);
  if (!k.was) return null;
  const was = k.was;
  const label = f === 'name' || f === 'logo' || f === 'kind' || f === 'signed' || f === 'sort' ? t(f) : t(`who_${f}`);
  const at = was.updatedAt ? hour(was.updatedAt) : null;
  const show = (v: unknown, picture: string | null) => {
    if (f === 'logo') return v ? <Logo name={k.d.name} url={picture} /> : t('noLogo');
    if (f === 'kind') return v ? t(`kind_${v as SponsorKind}`) : t('noKind');
    if (f === 'signed') return t(v ? 'signed' : 'notSigned');
    return String(v ?? '') || t('nothing');
  };
  return (
    <div ref={box} role="group" aria-label={label} data-clash={f} className="grid gap-3 py-2 text-start">
      <p className="text-sm font-bold text-ink-900">{label}</p>
      <div className="border-s-[3px] border-ink-900 ps-3">
        <p className="text-sm text-ink-500">{t('mine')}</p>
        <div dir="auto" className="whitespace-pre-wrap break-words text-base text-ink-900">{show(typedIn(k.d, was, f), k.d.picture)}</div>
      </div>
      <div className="border-s-[3px] border-ink-300 ps-3">
        <p className="text-sm text-ink-500">{at && was.updatedBy ? t.rich('theirsBy', { at, name: was.updatedBy, n: (c) => <bdi>{c}</bdi> }) : at ? t('theirsAt', { at }) : t('theirs')}</p>
        <div dir="auto" className="whitespace-pre-wrap break-words text-base text-ink-900">{show(savedIn(was, f), was.logoUrl)}</div>
      </div>
    </div>
  );
}
const HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** "9:36", on the club's clock. */
const hour = (iso: string) => (Number.isNaN(Date.parse(iso)) ? null : HOUR.format(new Date(iso)).replace(/^0/, ''));

function Form({ row, first, keep, onNewer, onSaved }: { row: ClubSponsor | null; first?: Kept; keep: (k: Kept | null) => void; onNewer: (s: ClubSponsor) => void; onSaved: (s: ClubSponsor) => void }) {
  const t = useTranslations('clubSponsors');
  const [k, setK] = useState<Kept>(() => first ?? { d: row ? draftOf(row) : blank(), was: row });
  const [reopened] = useState(!!first);
  const { d, was } = k;
  const clash = k.clash ?? [];
  const [busy, setBusy] = useState<'logo' | 'save' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const change = (over: Partial<Draft>) => setK((x) => ({ ...x, d: { ...x.d, ...over } }));
  const dirty = Object.keys(changesOf(k)).length > 0;
  useEffect(() => { keep(dirty ? k : null); }); // closed by a swipe or a tap beside it: still here when it is opened again

  const pick = async (file: File | undefined) => {
    if (!file || busy) return;
    setProblem(null);
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) { setProblem('problem_bad_type'); return; }
    if (file.size > MAX_LOGO) { setProblem('problem_too_big'); return; }
    setBusy('logo');
    try {
      const to = await call<{ logo: string; url: string; contentType: string }>(`${SPONSORS}/logo`, 'POST', { name: file.name, size: file.size });
      await put(to.url, to.contentType, file, () => {});
      change({ logo: to.logo, picture: URL.createObjectURL(file) });
    } catch (err) { setProblem(wordOf(err) === 'problem_unsure' ? 'problem_failed' : wordOf(err)); } finally { setBusy(null); }
  };
  const save = async () => {
    if (busy || !d.name.trim() || !dirty) return;
    setBusy('save'); setProblem(null);
    // Both texts were on the screen: a save now is "what I wrote".
    let at: Kept = { ...k, clash: [] };
    // Kept here too: the form may be closed by now.
    const stop = (next: Kept, words: string | null) => { keep(next); setK(next); setProblem(words); setBusy(null); };
    for (let again = 0; ; again += 1) {
      const changes = changesOf(at);
      if (at.was && !Object.keys(changes).length) { onSaved(at.was); return; } // somebody saved the very same
      try {
        const { sponsor } = at.was
          ? await call<{ sponsor: ClubSponsor }>(`${SPONSORS}/${at.was.id}`, 'PATCH', { ...changes, ifUpdatedAt: at.was.updatedAt })
          : await call<{ sponsor: ClubSponsor }>(SPONSORS, 'POST', { id: at.d.id, ...changes });
        onSaved(sponsor);
        return;
      } catch (err) {
        const now = at.was && newerIn(err, at.was.id);
        if (!now) { stop(maybeSent(at, changes, err), wordOf(err)); return; }
        onNewer(now);
        at = meet(at, now);
        if (at.clash?.length) { stop(at, null); return; }
        if (again >= MAX_AGAIN) { stop(at, wordOf(err)); return; }
      }
    }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!clash.length) void save(); /* Enter in a field is not a choice between two texts */ }} className="mx-auto max-w-2xl">
      {reopened && dirty && <p role="status" className="pb-3 text-sm font-semibold text-[#8A4308]">{t('kept')}</p>}
      {/* Nothing is typed while a save runs: it would not be in it, and the form closes when it is done. */}
      <fieldset disabled={busy === 'save'} className="min-w-0">
      {clash.includes('logo') && <Both f="logo" k={k} />}
      {clash.includes('name') && <Both f="name" k={k} />}
      <div className="flex items-end gap-3">
        {!clash.includes('logo') && <button type="button" disabled={!!busy} aria-label={t('pickLogo')} onClick={() => picker.current?.click()} className="flex min-h-[48px] flex-col items-center gap-1 text-xs font-bold text-brand-600">
          <Logo name={d.name} url={d.picture} />{t(busy === 'logo' ? 'sendingLogo' : 'logo')}
        </button>}
        <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp" hidden data-testid="logo" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        {!clash.includes('name') && <label className="min-w-0 flex-1 text-xs font-semibold text-ink-700">{t('name')}
          <input value={d.name} onChange={(e) => change({ name: e.target.value })} maxLength={MAX_NAME} dir="auto" className="mt-1.5 min-h-[48px] w-full rounded-tile bg-page px-3 text-base font-normal text-ink-900" />
        </label>}
      </div>
      {d.picture && !clash.includes('logo') && <button type="button" onClick={() => change({ logo: was?.logoUrl ? null : undefined, picture: null })} className="min-h-[44px] text-xs font-bold text-ink-500">{t('dropLogo')}</button>}

      {clash.includes('kind') ? <Both f="kind" k={k} /> : <div role="group" aria-label={t('kind')} className="grid grid-cols-2 gap-2 py-4">
        {KINDS.map((kind) => (
          <button key={kind} type="button" aria-pressed={d.kind === kind} onClick={() => change({ kind: d.kind === kind ? null : kind })}
            className={cn('min-h-[48px] rounded-tile px-2 text-sm font-bold', d.kind === kind ? 'bg-[#FFF4E5] text-[#8A4308] ring-1 ring-[#8A4308]' : 'bg-page text-ink-700')}>{t(`kind_${kind}`)}</button>
        ))}
      </div>}

      <p className="text-sm font-bold text-ink-900">{t('texts')}</p>
      <p className="pb-2 text-xs text-ink-500">{t('textsHint')}</p>
      <div className="grid gap-3 md:grid-cols-2">
        {SHOWN.map((a) => (clash.includes(a) ? <Both key={a} f={a} k={k} /> : (
          <label key={a} className="block text-xs font-semibold text-ink-700">{t(`who_${a}`)}
            <textarea value={d.benefits[a]} onChange={(e) => change({ benefits: { ...d.benefits, [a]: e.target.value } })} maxLength={MAX_BENEFIT} rows={2} dir="auto" className="mt-1.5 w-full rounded-tile bg-page p-3 text-base font-normal text-ink-900" />
          </label>
        )))}
      </div>

      {clash.includes('signed') ? <Both f="signed" k={k} /> : <div className="flex min-h-[56px] items-center justify-between gap-3 pt-3">
        <span className="text-sm font-semibold text-ink-900">{t('signed')}<span className="block text-xs font-normal text-ink-500">{t('signedHint')}</span></span>
        <Switch checked={d.signed} onChange={(v) => change({ signed: v })} ariaLabel={t('signed')} />
      </div>}
      {clash.includes('sort') && <Both f="sort" k={k} />}
      {was && !clash.includes('sort') && (
        <label className="flex min-h-[56px] items-center justify-between gap-3 text-sm font-semibold text-ink-900">{t('sort')}
          <input value={d.sort} onChange={(e) => change({ sort: e.target.value })} inputMode="numeric" maxLength={5} dir="ltr" className="h-11 w-20 rounded-tile bg-page px-3 text-center text-base font-normal" />
        </label>
      )}
      {was && <p className="pb-2 text-xs text-ink-500">{was.updatedBy ? t.rich('lastBy', { name: was.updatedBy, n: (c) => <bdi>{c}</bdi> }) : null}</p>}
      {!was && <p className="py-2 text-xs text-ink-500">{t('startsClosed')}</p>}
      </fieldset>

      <div className="sticky bottom-0 -mx-4 bg-card px-4 pb-1 pt-2">
        {problem && <p role="alert" className="pb-2 text-sm font-bold text-accent-red-ink">{t(problem)}</p>}
        {clash.length > 0 && <p role="alert" className="pb-2 text-sm font-bold text-accent-red-ink">{t(clash.length > 1 ? 'clash_many' : `clash_${clash[0]}`)}</p>}
        <Button type={clash.length ? 'button' : 'submit'} onClick={clash.length ? () => { void save(); } : undefined} size="lg" className="w-full" disabled={!!busy || !d.name.trim() || !dirty}>{t(busy === 'save' ? 'saving' : clash.length ? 'saveMine' : 'save')}</Button>
        {clash.length > 0 && <Button type="button" variant="secondary" size="lg" className="mt-2 w-full text-brand-600" disabled={!!busy} onClick={() => setK(keepTheirs)}>{t('keepTheirs')}</Button>}
      </div>
    </form>
  );
}
