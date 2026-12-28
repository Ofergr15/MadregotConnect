'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Copy, Mail, MessageCircle, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { Sheet, Spinner, Switch } from '@/components/ui';
import { sortBands, bandMeaning, levelName } from '@/lib/academy/bands';
import { waShareUrl, type AddableMember, type BulkAction } from '@/lib/academy/manage';
import { memberCoachIds, memberCoachNames, joinHebrewList } from '@/lib/academy/members';
import { addToCoachBody, traineesToAdd } from '@/lib/academy/coach-board';
import {
  assignBody, bidiNames, sameCoachSet, saveCoachesLabel, type AssignMode,
} from '@/lib/academy/coach-picker';
import { initialsOf, type AcademyBand, type AcademyCoachSummary, type AcademyMember } from './types';
import { CoachesPicker } from './CoachesPicker';
import { MoveInPanel } from './MoveInPanel';
import { personMatches } from '@/lib/search/match';
import { usableAvatarUrl } from '@/lib/avatar-url';
import { SizedImg } from '@/components/SizedImg';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';

// The manager's sheets on the members tab: move to a coach (one trainee or many),
// set the band for many, and add somebody — a club member, or someone new. Every
// write goes through POST /api/academy/members/bulk, so one trainee and twenty
// take the same path and leave the same history.

export type ManageMembersT = ReturnType<typeof useTranslations<'manageMembersSheets'>>;

/** `t` is `useTranslations('manageMembersSheets')`: the error text is worded from it. */
export async function postBulk(t: ManageMembersT, body: {
  athleteIds: string[];
  action: BulkAction;
  coachId?: string | null;
  /** 'coach': the whole new set; 'addCoach': the coaches to add; 'add': to start with (migration 135). */
  coachIds?: string[];
  bandId?: string | null;
  notify?: boolean;
}): Promise<{ ok: boolean; failed: number; error?: string; /** Item 142: saved, and this many are not told. */ lost?: number }> {
  try {
    const res = await fetch('/api/academy/members/bulk', {
      method: 'POST',
      headers: await bearerHeaders(),
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (json?.code === 'no_schema') return { ok: false, failed: body.athleteIds.length, error: t('noSchema') };
    if (!res.ok) return { ok: false, failed: body.athleteIds.length, error: (res.status !== 503 && json.error) || t('saveFailed') };
    // Several coaches for one trainee need migration 135; until it is pasted the
    // server refuses a set of more than one, and says so per trainee.
    const noSchema = Array.isArray(json.results) && json.results.some((r: { error?: string }) => r?.error === 'no_schema');
    if (noSchema) return { ok: false, failed: json.failed ?? 0, error: t('noSchema') };
    const lost = Array.isArray(json.results) ? json.results.filter((r: { messageLost?: boolean }) => r?.messageLost === true).length : 0;
    return { ok: (json.failed ?? 0) === 0, failed: json.failed ?? 0, error: json.failed ? t('notUpdated', { count: json.failed }) : undefined, ...(lost ? { lost } : {}) };
  } catch {
    return { ok: false, failed: body.athleteIds.length, error: t('saveFailed') };
  }
}

const firstName = (name: string | null | undefined) => (name || '').trim().split(/\s+/)[0] || '';

export function traineesLabel(t: ManageMembersT, n: number): string {
  return n === 0 ? t('traineesNone') : n === 1 ? t('traineesOne') : t('traineesMany', { count: n });
}

/** A list of names: Hebrew keeps its own join; other locales use Intl. */
function joinNames(locale: string, names: string[]): string {
  return locale === 'he' ? joinHebrewList(names) : new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
}

/** `bidiNames` for the locale: every name isolated; the Hebrew line keeps its RLM. */
function bidiList(locale: string, names: string[]): string {
  if (locale === 'he') return bidiNames(names);
  const list = names.filter(Boolean);
  return list.length ? joinNames(locale, list.map((n) => `\u2068${n}\u2069`)) : '';
}

/** `saveCoachesLabel` (lib/academy/coach-picker), worded from the messages. */
function saveCoachesCta(t: ManageMembersT, n: number): string {
  return n === 0 ? t('saveNoCoach') : n === 1 ? t('saveOneCoach') : t('saveManyCoaches', { count: n });
}

/** `bulkCta` (lib/academy/coach-picker), worded from the messages. */
function bulkAssignCta(
  t: ManageMembersT, locale: string, mode: AssignMode, count: number, pickedNames: string[], none: boolean, fresh = false,
): string {
  const who = count === 1 ? t('traineesOne') : t('traineesMany', { count });
  const list = pickedNames.map(firstName).filter(Boolean);
  const names = list.length ? joinNames(locale, list) : '';
  if (mode === 'replace' && none) return t('bulkNoCoach', { who });
  if (!names) return t('pickCoachCta');
  if (fresh) return t('bulkFresh', { who, names });
  return mode === 'add' ? t('bulkAdd', { who, names }) : t('bulkReplace', { who, names });
}

function Checkbox({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border-2 transition-colors',
        on ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-300',
      )}
    >
      {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
    </span>
  );
}

function Radio({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'h-[22px] w-[22px] shrink-0 rounded-full border-2 transition-all',
        on ? 'border-[7px] border-brand-600' : 'border-ink-300',
      )}
    />
  );
}

function Avatar({ name, url, coach, size = 36 }: { name: string; url?: string | null; coach?: boolean; size?: number }) {
  const src = usableAvatarUrl(url);
  if (src) {
    return <SizedImg src={src} px={size} alt="" style={{ width: size, height: size }} className="shrink-0 rounded-full object-cover" />;
  }
  return (
    <span
      style={{ width: size, height: size }}
      className={cn(
        'grid shrink-0 place-items-center rounded-full text-xs font-extrabold',
        coach ? 'bg-brand-600 text-white' : 'bg-brand-600/15 text-brand-600',
      )}
    >
      {initialsOf(name)}
    </span>
  );
}

export { Avatar as MemberAvatar };

function PrimaryButton({ children, onClick, disabled, busy }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; busy?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className="mt-3 flex w-full min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-brand-600 text-base font-extrabold text-white transition-all active:scale-[0.99] disabled:opacity-50"
    >
      {busy && <Spinner size={16} tone="ink" />}
      {children}
    </button>
  );
}

// ── שיבוץ מאמנים ────────────────────────────────────────────────────────────
//
// Migration 135: a trainee can have several coaches, all equal. CoachAssignPanel
// is the one body every "שיבוץ מאמנים" door draws (the member card through
// ChangeCoachSheet, the quick action, a suggestion's ⋯): the shared CoachesPicker,
// and for MANY trainees two clearly named modes — "להעביר" replaces everyone's
// coaches with the ticked ones, "להוסיף מאמן" adds them and keeps the coaches they
// already have. Every save is one POST /api/academy/members/bulk.

export { saveCoachesLabel, sameCoachSet };

export function CoachAssignPanel({
  members, coaches, multiCoach, approval, preset, recommendedId = null, onDone, onSaved,
}: {
  /** One trainee, or several. Remount (key) to start over. */
  members: AcademyMember[];
  coaches: AcademyCoachSummary[];
  /** `false` before migration 135: one coach per trainee, and the picker says so. */
  multiCoach?: boolean;
  /** Item 142: what several trainees are told waits for an approval (the members read). */
  approval?: MessageApproval;
  /** Coaches ticked to start with when nobody has one yet (a suggestion, a preset). */
  preset?: string[];
  recommendedId?: string | null;
  /** Revalidate the shared payload — also after a coach is made inside the picker. */
  onDone: () => void | Promise<void>;
  /** The save went through; the caller closes or moves on. */
  onSaved?: (coachIds: string[]) => void;
}) {
  const t = useTranslations('manageMembersSheets');
  const tw = useTranslations('webAdmin.week.send');
  const locale = useLocale();
  const multi = multiCoach !== false;
  const single = members.length === 1 ? members[0] : null;
  const sets =useMemo(() => members.map((m) => memberCoachIds(m)), [members]);
  const currentIds = single ? sets[0] : [];
  const anyCoached = sets.some((s) => s.length > 0);
  const [picked, setPicked] = useState<string[]>(() => (single && currentIds.length ? currentIds : preset ?? []));
  const [none, setNone] = useState(false);
  // Before 135 "add" cannot be stored for anyone who has a coach, so it is not offered.
  const [mode, setMode] = useState<AssignMode>('replace');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Saved, but the message to this many could not be put up for an approval. */
  const [lost, setLost] = useState(0);
  const showModes = !single && anyCoached && multi;

  const nameOf = (id: string) => coaches.find((c) => c.coachId === id)?.coachName || '';
  const changes = single
    ? picked.filter((c) => !currentIds.includes(c)).length + currentIds.filter((c) => !picked.includes(c)).length
    : 1;
  const unchanged = single ? sameCoachSet(currentIds, picked) : none ? false : picked.length === 0;
  const notifyOn = notify && (single ? changes > 0 : !none);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const athleteIds = members.map((m) => m.athleteId);
    const body = assignBody(athleteIds, none ? [] : picked, single ? 'replace' : mode, notifyOn);
    const r = await postBulk(t, body);
    setBusy(false);
    if (!r.ok) { setError(r.error || t('saveFailed')); if (r.failed < members.length) await onDone(); return; }
    await onDone();
    // Stays open to say it: closing reads as "done, and they were told".
    if (r.lost) { setLost(r.lost); return; }
    onSaved?.(none ? [] : picked);
  };

  const cta = single
    ? saveCoachesCta(t, picked.length)
    : bulkAssignCta(t, locale, mode, members.length, picked.map(nameOf), none, !anyCoached);
  const todayNames = single ? bidiList(locale, memberCoachNames(single)) : '';

  return (
    <div className="pb-2" dir="rtl">
      <p className="-mt-1 mb-3 px-1 text-xs text-ink-400" dir="auto">
        {single
          ? `${multi ? t('pickOneOrMore') : t('pickCoach')} ${todayNames ? t('todayCoaches', { names: todayNames }) : t('todayNoCoach')}`
          : bidiList(locale, members.map((m) => firstName(m.name)).slice(0, 6)) + (members.length > 6 ? ` ${t('andMore')}` : '')}
      </p>
      {showModes && (
        <>
          <div className="mb-1.5 grid grid-cols-2 gap-1 rounded-2xl bg-card p-1" role="tablist" aria-label={t('howToAssign')}>
            {([['replace', t('modeReplace')], ['add', t('modeAdd')]] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={mode === key}
                onClick={() => { setMode(key); if (key === 'add') setNone(false); }}
                className={cn(
                  'min-h-[44px] rounded-xl text-sm font-extrabold transition-colors',
                  mode === key ? 'bg-brand-600 text-white' : 'text-ink-500',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mb-2.5 px-1 text-xs leading-relaxed text-ink-500">
            {mode === 'replace' ? t('modeReplaceHint') : t('modeAddHint')}
          </p>
        </>
      )}

      <CoachesPicker
        coaches={coaches}
        value={none ? [] : picked}
        onChange={(ids) => { setPicked(ids); setNone(false); }}
        sets={sets}
        mode={single ? 'replace' : mode}
        multi={multi}
        exclude={members.map((m) => m.athleteId)}
        recommendedId={recommendedId}
        onCoachMade={onDone}
        none={!single && mode === 'replace' && anyCoached ? { on: none, onPick: () => { setNone(!none); setPicked([]); } } : undefined}
      />

      <div className="mt-2.5 flex min-h-[56px] items-center gap-3 rounded-card bg-card px-4">
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold text-ink-700">{t('notify')}</span>
          <span className="block text-xs text-ink-400">
            {single ? t('notifySingle') : approval === 'needed' ? t('notifyManyWaits') : approval ? `${t('notifyMany')}. ${tw('messageUnread')}` : t('notifyMany')}
          </span>
        </span>
        <Switch
          checked={notifyOn}
          onChange={setNotify}
          disabled={single ? changes === 0 : none}
          activeColor="bg-accent-600"
          ariaLabel={t('notify')}
        />
      </div>
      <p className="mt-1.5 px-1 text-xs leading-relaxed text-ink-400">
        {t('threadHint')}
      </p>
      {error && <p className="mt-2 px-1 text-sm text-accent-red-ink" role="alert">{error}</p>}
      {lost > 0 && <p className="mt-2 px-1 text-sm text-accent-red-ink" role="alert">{t('savedNotTold', { count: lost })}</p>}
      <PrimaryButton onClick={() => void submit()} disabled={unchanged || lost > 0} busy={busy}>
        {cta}
      </PrimaryButton>
    </div>
  );
}

/** The panel in a sheet — the member card's "שיבוץ מאמנים · לשנות", and the members tab. */
export function ChangeCoachSheet({
  open, onOpenChange, members, coaches, multiCoach, approval, onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** One trainee, or the multi-selection. */
  members: AcademyMember[];
  coaches: AcademyCoachSummary[];
  multiCoach?: boolean;
  approval?: MessageApproval;
  onDone: () => void | Promise<void>;
}) {
  const t = useTranslations('manageMembersSheets');
  const single = members.length === 1 ? members[0] : null;
  const title = single ? t('assignCoachesFor', { name: single.name }) : t('assignCoachesMany', { count: members.length });
  // A fresh panel per opening and per trainee set, so nothing from the last one leaks in.
  const [opening, setOpening] = useState(0);
  useEffect(() => { if (open) setOpening((n) => n + 1); }, [open]);
  const key = `${opening}:${members.map((m) => `${m.athleteId}=${memberCoachIds(m).join('+')}`).join(',')}`;
  return (
    <Sheet open={open} onOpenChange={onOpenChange} className="bg-page" title={title}>
      {members.length > 0 && (
        <CoachAssignPanel
          key={key}
          members={members}
          coaches={coaches}
          multiCoach={multiCoach}
          approval={approval}
          onDone={onDone}
          onSaved={() => onOpenChange(false)}
        />
      )}
    </Sheet>
  );
}

// ── להוסיף מתאמן, to one coach ───────────────────────────────────────────────

/**
 * The coaches board's "להוסיף מתאמן": pick any trainees, and this coach joins
 * their coaches — added, never replacing the coaches they already have.
 */
export function AddTraineesToCoachSheet({
  coach, onOpenChange, members, onDone,
}: {
  coach: { id: string; name: string } | null;
  onOpenChange: (open: boolean) => void;
  members: AcademyMember[];
  onDone: () => void | Promise<void>;
}) {
  const t = useTranslations('manageMembersSheets');
  const locale = useLocale();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (coach) { setQuery(''); setPicked([]); setError(null); } }, [coach]);
  const list = useMemo(() => {
    if (!coach) return [];
    const q = query.trim().toLowerCase();
    return traineesToAdd(coach.id, members).filter((m) => !q || personMatches(m.name, q));
  }, [coach, members, query]);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const submit = async () => {
    if (!coach || !picked.length) return;
    setBusy(true);
    setError(null);
    const r = await postBulk(t, addToCoachBody(coach.id, picked));
    setBusy(false);
    if (!r.ok) { setError(r.error || t('saveFailed')); if (r.failed < picked.length) await onDone(); return; }
    await onDone();
    onOpenChange(false);
  };

  return (
    <Sheet open={!!coach} onOpenChange={onOpenChange} className="bg-page" title={coach ? t('addTraineesTitle', { name: coach.name }) : ''}>
      <div className="pb-2" dir="rtl">
        <p className="-mt-1 mb-3 px-1 text-xs text-ink-400">{t('addTraineesHint', { name: coach ? firstName(coach.name) : '' })}</p>
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('searchTrainee')} aria-label={t('searchTrainee')}
            className="w-full min-h-[44px] rounded-xl bg-card ps-9 pe-3 text-[16px] text-ink-700 placeholder:text-ink-400 focus:outline-none" />
        </div>
        <div className="max-h-[46vh] overflow-y-auto rounded-card bg-card divide-y divide-page">
          {list.length === 0 && <p className="px-4 py-5 text-center text-sm text-ink-400">{query ? t('noMatch') : t('allTraineesWithCoach')}</p>}
          {list.map((m) => {
            const on = picked.includes(m.athleteId);
            const names = bidiList(locale, memberCoachNames(m).filter(Boolean).map(firstName));
            return (
              <button key={m.athleteId} type="button" onClick={() => toggle(m.athleteId)} aria-pressed={on}
                className="flex w-full min-h-[56px] items-center gap-3 px-4 text-start active:bg-page/60">
                <Checkbox on={on} />
                <Avatar name={m.name} url={m.avatarUrl} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold text-ink-700" dir="auto">{m.name}</span>
                  <span className={cn('block truncate text-xs', names ? 'text-ink-400' : 'font-bold text-band-3-ink')} dir="auto">{names ? t('withCoaches', { names }) : t('noCoach')}</span>
                </span>
              </button>
            );
          })}
        </div>
        {error && <p className="mt-2 px-1 text-sm text-accent-red-ink" role="alert">{error}</p>}
        <PrimaryButton onClick={() => void submit()} disabled={!picked.length} busy={busy}>
          {!picked.length
            ? t('pickTrainees')
            : picked.length === 1
              ? t('addOneTrainee', { name: firstName(coach?.name) })
              : t('addManyTrainees', { count: picked.length, name: firstName(coach?.name) })}
        </PrimaryButton>
      </div>
    </Sheet>
  );
}

// ── Band, for many ──────────────────────────────────────────────────────────

export function BandSheet({
  open, onOpenChange, members, bands, onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  members: AcademyMember[];
  bands: AcademyBand[];
  onDone: () => void | Promise<void>;
}) {
  const t = useTranslations('manageMembersSheets');
  const [pick, setPick] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setPick(undefined); setError(null); } }, [open]);
  const ordered = sortBands(bands);
  const picked = ordered.find((b) => b.id === pick);

  const submit = async () => {
    if (pick === undefined) return;
    setBusy(true);
    setError(null);
    const r = await postBulk(t, { athleteIds: members.map((m) => m.athleteId), action: 'band', bandId: pick });
    setBusy(false);
    if (!r.ok) { setError(r.error || t('saveFailed')); return; }
    await onDone();
    onOpenChange(false);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange} className="bg-page"
      title={members.length === 1 ? t('bandFor', { name: members[0].name }) : t('bandForMany', { count: members.length })}>
      <div className="pb-2" dir="rtl">
        <div className="max-h-[52vh] overflow-y-auto overflow-hidden rounded-card bg-card divide-y divide-page">
          {ordered.map((b) => (
            <button key={b.id} type="button" onClick={() => setPick(b.id)} aria-pressed={pick === b.id}
              className="flex w-full min-h-[56px] items-center gap-3 px-4 text-start active:bg-page/60">
              <Radio on={pick === b.id} />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink-700">{levelName(b.name)}</span>
                {bandMeaning(b) && <span className="block truncate text-xs text-ink-400">{bandMeaning(b)}</span>}
              </span>
              <span className="text-xs tabular-nums text-ink-400">{traineesLabel(t, b.trainees ?? 0)}</span>
            </button>
          ))}
          <button type="button" onClick={() => setPick(null)} aria-pressed={pick === null}
            className="flex w-full min-h-[56px] items-center gap-3 px-4 text-start active:bg-page/60">
            <Radio on={pick === null} />
            <span className="block text-[15px] font-semibold text-ink-700">{t('noBand')}</span>
          </button>
        </div>
        <p className="mt-1.5 px-1 text-xs text-ink-400">{t('bandPaceHint')}</p>
        {error && <p className="mt-2 px-1 text-sm text-accent-red-ink">{error}</p>}
        <PrimaryButton onClick={() => void submit()} disabled={pick === undefined} busy={busy}>
          {pick === null ? t('removeBand') : picked ? t('placeInBand', { name: levelName(picked.name) }) : t('placeInSomeBand')}
        </PrimaryButton>
      </div>
    </Sheet>
  );
}

// ── Add ─────────────────────────────────────────────────────────────────────

type StartMode = 'direct' | 'candidate';
type Picker = 'coach' | 'band' | 'mode' | null;

async function candidates(method: 'POST' | 'PATCH', body: Record<string, unknown>) {
  const res = await fetch('/api/academy/candidates', { method, headers: await bearerHeaders(), body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, json };
}

function yearOf(iso: string | null): string | null {
  if (!iso) return null;
  const y = new Date(iso).getFullYear();
  return Number.isFinite(y) ? String(y) : null;
}

export function AddMemberSheet({
  open, onOpenChange, addable, coaches, bands, multiCoach, onDone, onOpenFunnel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Approved club members not in the academy. Undefined while loading. */
  addable: AddableMember[] | undefined;
  coaches: AcademyCoachSummary[];
  bands: AcademyBand[];
  /** `false` before migration 135: one coach to start with. */
  multiCoach?: boolean;
  onDone: () => void | Promise<void>;
  onOpenFunnel?: (candidateId: string) => void;
}) {
  const t = useTranslations('manageMembersSheets');
  const locale = useLocale();
  const [segment, setSegment] = useState<'club' | 'new' | 'existing'>('club');
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const assignable = useMemo(() => coaches.filter((c) => c.coachId).sort((a, b) => a.trainees - b.trainees), [coaches]);
  // "ישר כמתאמן" starts with one or more coaches (all equal), or none.
  const [coachIds, setCoachIds] = useState<string[]>([]);
  const [bandId, setBandId] = useState<string | null>(null);
  const [mode, setMode] = useState<StartMode>('direct');
  const [picker, setPicker] = useState<Picker>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string; candidateId?: string } | null>(null);

  // "Someone new"
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [invite, setInvite] = useState<{ candidateId: string; url: string; name: string; phone: string; email: string } | null>(null);
  const [mailState, setMailState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSegment('club'); setQuery(''); setChosen(null); setMode('direct'); setPicker(null); setMessage(null);
    setBandId(null);
    setCoachIds(assignable[0]?.coachId ? [assignable[0].coachId] : []);
    setName(''); setPhone(''); setEmail(''); setInvite(null); setMailState('idle'); setCopied(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (addable ?? []).filter((a) => !q || personMatches(a.name, q)).slice(0, 30);
  }, [addable, query]);
  const person = (addable ?? []).find((a) => a.athleteId === chosen) ?? null;
  const coachNamesPicked = coachIds.map((id) => assignable.find((c) => c.coachId === id)?.coachName || '').filter(Boolean);
  const band = bands.find((b) => b.id === bandId) ?? null;

  const addClubMember = async () => {
    if (!person) return;
    setBusy(true);
    setMessage(null);
    if (mode === 'direct') {
      const r = await postBulk(t, { athleteIds: [person.athleteId], action: 'add', coachIds, bandId, notify: true });
      setBusy(false);
      if (!r.ok) { setMessage({ ok: false, text: r.error || t('addFailed') }); return; }
      await onDone();
      setMessage({
        ok: true,
        text: coachNamesPicked.length
          ? t('addedWithCoaches', { name: person.name, coaches: joinNames(locale, coachNamesPicked) })
          : t('added', { name: person.name }),
      });
      setChosen(null);
      return;
    }
    // As a candidate: a card on the funnel, linked to their account, so the calls
    // and the test are recorded against them.
    const created = await candidates('POST', { name: person.name, source: 'club' });
    if (!created.ok || !created.json?.candidate?.id) {
      setBusy(false);
      setMessage({ ok: false, text: created.json?.error || t('cardFailed') });
      return;
    }
    const id = String(created.json.candidate.id);
    const linked = await candidates('PATCH', { id, action: 'link', athleteId: person.athleteId });
    setBusy(false);
    if (!linked.ok) {
      setMessage({ ok: false, text: linked.json?.error || t('cardNotLinked'), candidateId: id });
      return;
    }
    setMessage({ ok: true, text: t('cardOpened', { name: person.name }), candidateId: id });
    setChosen(null);
  };

  const createInvite = async () => {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setMessage(null);
    const created = await candidates('POST', { name: n, phone: phone.trim(), email: email.trim(), source: 'manager' });
    if (!created.ok || !created.json?.candidate?.id) {
      setBusy(false);
      setMessage({ ok: false, text: created.json?.error || t('cardFailed') });
      return;
    }
    const id = String(created.json.candidate.id);
    // `send: false` mints the personal link and stamps the card, without a mail.
    const inv = await candidates('PATCH', { id, action: 'invite', send: false });
    setBusy(false);
    if (!inv.ok || !inv.json?.url) {
      setMessage({ ok: false, text: inv.json?.error || t('linkNotCreated'), candidateId: id });
      return;
    }
    setInvite({ candidateId: id, url: String(inv.json.url), name: n, phone: phone.trim(), email: email.trim() });
    await onDone();
  };

  const sendMail = async () => {
    if (!invite) return;
    setMailState('sending');
    const r = await candidates('PATCH', { id: invite.candidateId, action: 'invite', send: true });
    setMailState(r.ok && r.json?.email?.ok !== false ? 'sent' : 'failed');
  };

  const copy = async () => {
    if (!invite) return;
    try { await navigator.clipboard.writeText(invite.url); setCopied(true); } catch { setCopied(false); }
  };

  const shareText = invite
    ? t('shareText', { name: firstName(invite.name), url: invite.url })
    : '';

  return (
    <Sheet open={open} onOpenChange={onOpenChange} className="bg-page" title={t('addTitle')}>
      <div className="pb-2" dir="rtl">
        <div className="mb-3 flex rounded-xl bg-page p-0.5" role="tablist">
          {(['club', 'new', 'existing'] as const).map((s) => (
            <button key={s} type="button" role="tab" aria-selected={segment === s}
              onClick={() => { setSegment(s); setMessage(null); setPicker(null); }}
              className={cn('min-h-[40px] flex-1 rounded-[10px] text-[13px] font-extrabold transition-colors',
                segment === s ? 'bg-card text-ink-700 shadow-sm' : 'text-ink-400')}>
              {s === 'club' ? t('segmentClub') : s === 'new' ? t('segmentNew') : t('segmentExisting')}
            </button>
          ))}
        </div>

        {segment === 'existing' ? (
          <MoveInPanel addable={addable} coaches={coaches} bands={bands} multiCoach={multiCoach} onDone={onDone} />
        ) : segment === 'club' ? (
          <>
            <div className="relative mb-2">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <input aria-label={t('searchClub')} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('searchClub')}
                className="w-full min-h-[44px] rounded-xl bg-card ps-9 pe-3 text-[16px] text-ink-700 placeholder:text-ink-400 focus:outline-none" />
            </div>
            <div className="max-h-[188px] overflow-y-auto rounded-card bg-card divide-y divide-page">
              {addable === undefined ? (
                <div className="flex justify-center py-6"><Spinner size={18} /></div>
              ) : list.length === 0 ? (
                <p className="px-4 py-5 text-center text-sm text-ink-400">{query ? t('noClubMatch') : t('allClubInAcademy')}</p>
              ) : list.map((a) => (
                <button key={a.athleteId} type="button" onClick={() => { setChosen(a.athleteId); setMessage(null); }} aria-pressed={chosen === a.athleteId}
                  className="flex w-full min-h-[56px] items-center gap-3 px-4 text-start active:bg-page/60">
                  <Radio on={chosen === a.athleteId} />
                  <Avatar name={a.name} url={a.avatarUrl} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-ink-700" dir="auto">{a.name}</span>
                    <span className="block truncate text-xs text-ink-400">
                      {[yearOf(a.createdAt) && <>{t.rich('inClubSince', { year: yearOf(a.createdAt) ?? '', y: (chunks) => <bdi dir="ltr">{chunks}</bdi> })}</>, a.groupName]
                        .filter(Boolean)
                        .map((x, i) => <span key={i}>{i > 0 && ' · '}{x}</span>)}
                    </span>
                  </span>
                </button>
              ))}
            </div>

            <p className="mb-1.5 mt-3 px-1 text-xs font-bold text-ink-400">{t('howToStart')}</p>
            {picker === 'coach' ? (
              <div>
                <p className="mb-1.5 px-1 text-xs text-ink-400">{multiCoach === false ? t('pickCoach') : t('pickCoachesOrNone')}</p>
                <CoachesPicker
                  coaches={assignable}
                  value={coachIds}
                  onChange={setCoachIds}
                  sets={[[]]}
                  multi={multiCoach !== false}
                  exclude={chosen ? [chosen] : []}
                  onCoachMade={onDone}
                />
                <button type="button" onClick={() => setPicker(null)}
                  className="mt-2 flex w-full min-h-[48px] items-center justify-center rounded-2xl bg-card text-sm font-extrabold text-brand-600">
                  {coachIds.length === 0 ? t('doneNoCoach') : coachIds.length === 1 ? t('doneOneCoach') : t('doneManyCoaches', { count: coachIds.length })}
                </button>
              </div>
            ) : picker ? (
              <div className="max-h-[220px] overflow-y-auto rounded-card bg-card divide-y divide-page">
                {picker === 'band' && [...sortBands(bands).map((b) => ({ id: b.id as string | null, label: levelName(b.name), sub: bandMeaning(b) || '' })), { id: null, label: t('noBand'), sub: t('bandAfterTest') }]
                  .map((o) => (
                    <button key={o.id ?? 'none'} type="button" onClick={() => { setBandId(o.id); setPicker(null); }}
                      className="flex w-full min-h-[52px] items-center gap-3 px-4 text-start active:bg-page/60">
                      <Radio on={bandId === o.id} />
                      <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold text-ink-700">{o.label}</span>{o.sub && <span className="block truncate text-xs text-ink-400">{o.sub}</span>}</span>
                    </button>
                  ))}
                {picker === 'mode' && ([
                  { id: 'direct' as const, label: t('modeDirect'), sub: t('modeDirectSub') },
                  { id: 'candidate' as const, label: t('modeCandidate'), sub: t('modeCandidateSub') },
                ]).map((o) => (
                  <button key={o.id} type="button" onClick={() => { setMode(o.id); setPicker(null); }}
                    className="flex w-full min-h-[52px] items-center gap-3 px-4 text-start active:bg-page/60">
                    <Radio on={mode === o.id} />
                    <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold text-ink-700">{o.label}</span><span className="block text-xs text-ink-400">{o.sub}</span></span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="overflow-hidden rounded-card bg-card divide-y divide-page">
                {mode === 'direct' && (
                  <>
                    <SettingRow label={t('coachesLabel')} value={coachNamesPicked.length ? bidiList(locale, coachNamesPicked.map(firstName)) : t('noCoach')} onChange={() => setPicker('coach')} action={t('assignCoaches')} />
                    <SettingRow label={t('bandLabel')} value={levelName(band?.name) || t('noBand')} onChange={() => setPicker('band')} />
                  </>
                )}
                <SettingRow label={t('stageLabel')} value={mode === 'direct' ? t('modeDirect') : t('modeCandidate')} onChange={() => setPicker('mode')} />
              </div>
            )}
            <p className="mt-1.5 px-1 text-xs leading-relaxed text-ink-400">
              {mode === 'direct' ? t('directHint') : t('candidateHint')}
            </p>
            <AddResult message={message} onOpenFunnel={onOpenFunnel} />
            <PrimaryButton onClick={() => void addClubMember()} disabled={!person} busy={busy}>
              {!person
                ? t('pickFromList')
                : mode === 'direct' ? t('addPerson', { name: firstName(person.name) }) : t('openCardFor', { name: firstName(person.name) })}
            </PrimaryButton>
          </>
        ) : invite ? (
          <>
            <div className="rounded-card bg-card p-4">
              <p className="text-[15px] font-bold text-ink-700">{t('linkReady', { name: firstName(invite.name) })}</p>
              <p className="mt-0.5 text-xs text-ink-400">{t('linkReadyHint')}</p>
              <p className="mt-2.5 select-all break-all rounded-xl bg-page px-3 py-2 text-xs text-ink-700"><bdi dir="ltr">{invite.url}</bdi></p>
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-2">
              <a href={waShareUrl(invite.phone, shareText)} target="_blank" rel="noopener noreferrer"
                className="flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-2xl bg-[#1FA55B] text-xs font-extrabold text-white">
                <MessageCircle className="h-5 w-5" /> {t('whatsapp')}
              </a>
              <button type="button" onClick={() => void sendMail()} disabled={!invite.email || mailState === 'sending' || mailState === 'sent'}
                className="flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-2xl bg-card text-xs font-extrabold text-ink-700 disabled:opacity-50">
                {mailState === 'sent' ? <Check className="h-5 w-5 text-accent-600" /> : mailState === 'sending' ? <Spinner size={18} /> : <Mail className="h-5 w-5" />}
                {mailState === 'sent' ? t('mailSent') : mailState === 'failed' ? t('mailFailed') : invite.email ? t('byEmail') : t('noEmail')}
              </button>
              <button type="button" onClick={() => void copy()}
                className="flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-2xl bg-card text-xs font-extrabold text-ink-700">
                {copied ? <Check className="h-5 w-5 text-accent-600" /> : <Copy className="h-5 w-5" />}
                {copied ? t('copied') : t('copy')}
              </button>
            </div>
            {onOpenFunnel && (
              <button type="button" onClick={() => onOpenFunnel(invite.candidateId)}
                className="mt-2.5 w-full min-h-[44px] rounded-xl text-sm font-bold text-brand-600">{t('toFunnelCard')}</button>
            )}
          </>
        ) : (
          <>
            <div className="space-y-2">
              <Field label={t('nameLabel')} value={name} onChange={setName} placeholder={t('namePlaceholder')} />
              <Field label={t('phoneLabel')} value={phone} onChange={setPhone} placeholder="050-0000000" type="tel" ltr />
              <Field label={t('emailOptional')} value={email} onChange={setEmail} placeholder="name@example.com" type="email" ltr />
            </div>
            <p className="mt-1.5 px-1 text-xs leading-relaxed text-ink-400">
              {t('newPersonHint')}
            </p>
            <AddResult message={message} onOpenFunnel={onOpenFunnel} />
            <PrimaryButton onClick={() => void createInvite()} disabled={!name.trim() || (!phone.trim() && !email.trim())} busy={busy}>
              {t('createFormLink')}
            </PrimaryButton>
          </>
        )}
      </div>
    </Sheet>
  );
}

function SettingRow({ label, value, onChange, action }: { label: string; value: string; onChange: () => void; action?: string }) {
  const t = useTranslations('manageMembersSheets');
  return (
    <button type="button" onClick={onChange} className="flex w-full min-h-[52px] items-center gap-3 px-4 text-start active:bg-page/60">
      <span className="flex-1 text-[15px] font-semibold text-ink-700">{label}</span>
      <span className="truncate text-sm font-bold text-ink-500" dir="auto">{value}</span>
      <span className="shrink-0 text-[13px] font-extrabold text-brand-600">{action ?? t('change')}</span>
    </button>
  );
}

function Field({ label, value, onChange, placeholder, type = 'text', ltr }: {
  label: string; value: string; onChange: (v: string) => void; placeholder: string; type?: string; ltr?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1 block px-1 text-xs font-bold text-ink-400">{label}</span>
      <input type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        dir={ltr ? 'ltr' : 'auto'}
        className={cn('w-full min-h-[46px] rounded-xl bg-card px-3 text-[16px] text-ink-700 placeholder:text-ink-400 focus:outline-none', ltr && 'text-end')} />
    </label>
  );
}

function AddResult({ message, onOpenFunnel }: { message: { ok: boolean; text: string; candidateId?: string } | null; onOpenFunnel?: (id: string) => void }) {
  const t = useTranslations('manageMembersSheets');
  if (!message) return null;
  return (
    <div className={cn('mt-2 flex items-center gap-2 rounded-xl px-3 py-2 text-sm', message.ok ? 'bg-accent-600/10 text-accent-900' : 'bg-accent-red/10 text-accent-red-ink')}>
      {message.ok && <Check className="h-4 w-4 shrink-0" />}
      <span className="flex-1" dir="auto">{message.text}</span>
      {message.candidateId && onOpenFunnel && (
        <button type="button" onClick={() => onOpenFunnel(message.candidateId!)} className="min-h-[36px] shrink-0 text-xs font-extrabold text-brand-600">{t('toFunnel')}</button>
      )}
    </div>
  );
}
