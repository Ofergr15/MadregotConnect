'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeftRight, Check, ChevronLeft, MessageSquare, Plus, Search, Send, UserPlus, Users, Watch } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useApi } from '@/lib/api';
import { Sheet, Spinner } from '@/components/ui';
import { freeSeats, recommendCoach, type Suggestion } from '@/lib/academy/suggestions';
import type { CandidateRow } from '@/lib/academy/funnel';
import { CoachAssignPanel } from './ManageMembersSheets';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';
import { bidiNames } from '@/lib/academy/coach-picker';
import { initialsOf, type AcademyCoachSummary, type AcademyMember } from './types';
import { joinHebrewList, memberCoachIds, memberCoachNames } from '@/lib/academy/members';
import { personMatches } from '@/lib/search/match';
import { levelName } from '@/lib/academy/bands';

// The academy's quick sheets (mockup academy-manager-v5.html, phones 5 and 6):
//
//   QuickActionSheet   "מה לעשות?" — four actions, short steps; "שיבוץ מאמנים"
//                      is pick trainees → the shared multi-select coaches panel
//   SuggestionSheet    the ⋯ on a smart suggestion: another coach (or several),
//                      one by one, open each person, remind me tomorrow, don't
//                      suggest again
//   PeopleSearchSheet  one search over trainees, candidates and coaches, opened
//                      from the title row of every area
//
// Choosing coaches is CoachAssignPanel (ManageMembersSheets) everywhere — the same
// panel the member card opens — and every write is POST /api/academy/members/bulk,
// so a change made here leaves the same history.

const VIOLET = '#5B21D6';
/** Long enough for a closing sheet's slide before the next one opens (see AcademyAdmin). */
export const SHEET_HANDOFF_MS = 350;

const first = (name: string | null | undefined) => (name || '').trim().split(/\s+/)[0] || '';
/** "Dana ו־Guy" — every coach of the trainee, first names (a shared trainee has several). */
const coachFirstNames = (m: AcademyMember) => bidiNames(memberCoachNames(m).filter(Boolean).map((n) => first(n)));
type T = ReturnType<typeof useTranslations<'academyQuickSheets'>>;
const coachLine = (m: AcademyMember, t: T) => (coachFirstNames(m) ? t('atCoach', { names: coachFirstNames(m) }) : t('noCoach'));

function Radio({ on }: { on: boolean }) {
  return <span aria-hidden className={cn('h-[22px] w-[22px] shrink-0 rounded-full border-2 transition-all', on ? 'border-[7px] border-brand-600' : 'border-ink-300')} />;
}

function Face({ name, coach, size = 30, bg }: { name: string; coach?: boolean; size?: number; bg?: string }) {
  return (
    <span style={{ width: size, height: size, background: bg }}
      className={cn('grid shrink-0 place-items-center rounded-full text-xs font-black', coach ? 'bg-brand-600 text-white' : 'bg-brand-600/15 text-brand-600')}>
      {initialsOf(name)}
    </span>
  );
}

function Cta({ children, onClick, disabled, busy }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; busy?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled || busy}
      className="mt-3 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-brand-600 text-[15.5px] font-black text-white shadow-[0_8px_18px_rgba(21,37,255,.25)] disabled:opacity-50 disabled:shadow-none">
      {busy && <Spinner size={16} tone="ink" />}
      {children}
    </button>
  );
}

function Crumbs({ items }: { items: Array<{ label: string; state: 'done' | 'on' | 'todo' }> }) {
  return (
    <div className="mb-0.5 mt-1.5 flex flex-wrap gap-1.5">
      {items.map((c, i) => (
        <span key={i} className={cn('rounded-pill px-2.5 py-1 text-xs font-extrabold',
          c.state === 'done' ? 'bg-accent-600/15 text-accent-900' : c.state === 'on' ? 'bg-brand-600 text-white' : 'bg-card text-ink-400')}
          dir="auto">
          {c.state === 'done' && <><Check className="inline h-3.5 w-3.5 align-[-2px]" strokeWidth={3} aria-hidden /> </>}{c.label}
        </span>
      ))}
    </div>
  );
}

// ── Quick action ────────────────────────────────────────────────────────────

export type QuickFlow = 'menu' | 'move';

export function QuickActionSheet({
  open, onOpenChange, start = 'menu', coachPreset = null, members, coaches, capacity, multiCoach, approval, onDone, onAddTrainee, onNewCoach, onInvite,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Open on the menu, or straight into "change coach". */
  start?: QuickFlow;
  /** "לשבץ אליו" on a coach: that coach is preselected instead of the recommended one. */
  coachPreset?: string | null;
  members: AcademyMember[];
  coaches: AcademyCoachSummary[];
  capacity: number;
  /** `false` before migration 135 (one coach per trainee). */
  multiCoach?: boolean;
  approval?: MessageApproval;
  onDone: () => void | Promise<void>;
  /** The three actions that live in existing sheets; the shell opens them after this one closes. */
  onAddTrainee: () => void;
  onNewCoach: () => void;
  onInvite: () => void;
}) {
  const t = useTranslations('academyQuickSheets');
  const [flow, setFlow] = useState<QuickFlow>('menu');
  const [step, setStep] = useState<'pick' | 'coach'>('pick');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  // Bumped each time the coaches step opens, so the panel starts fresh.
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!open) return;
    setFlow(start); setStep('pick'); setQuery(''); setPicked([]);
  }, [open, start]);

  const approved = useMemo(() => members.filter((m) => m.approved), [members]);
  const q = query.trim().toLowerCase();
  const matches = useMemo(() => {
    const list = approved.filter((m) => !q || personMatches(m.name, q));
    // The unpaired first: they are who "change coach" is most often for.
    return list.sort((a, b) => Number(memberCoachIds(a).length > 0) - Number(memberCoachIds(b).length > 0) || a.name.localeCompare(b.name));
  }, [approved, q]);
  const pickedMembers = approved.filter((m) => picked.includes(m.athleteId));
  const handOff = (fn: () => void) => { onOpenChange(false); setTimeout(fn, SHEET_HANDOFF_MS); };

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const startMove = (ids: string[] = []) => { setFlow('move'); setPicked(ids); setStep(ids.length ? 'coach' : 'pick'); setQuery(''); };

  const rec = recommendCoach(coaches.filter((c) => c.coachId), capacity, Math.max(1, picked.length));
  const toCoaches = () => setStep('coach');
  useEffect(() => { if (flow === 'move' && step === 'coach') setRound((n) => n + 1); }, [flow, step]);

  const single = pickedMembers.length === 1 ? pickedMembers[0] : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange} className="bg-page" titleClassName="text-start"
      title={flow === 'menu' ? t('menuTitle') : t('assignCoaches')}>
      <div className="pb-2" dir="rtl">
        {flow === 'menu' ? (
          <>
            <p className="-mt-1 mb-2.5 text-[12.5px] text-ink-400">{t('menuHint')}</p>
            <SearchField value={query} onChange={setQuery} placeholder={t('searchPerson')} />
            {q ? (
              <div className="mt-2.5 max-h-[40vh] overflow-y-auto rounded-2xl bg-card">
                {matches.slice(0, 8).map((m) => (
                  <button key={m.athleteId} type="button" onClick={() => startMove([m.athleteId])}
                    className="flex min-h-[52px] w-full items-center gap-2.5 border-b border-page/70 px-3 text-start last:border-0 active:bg-page/40">
                    <Face name={m.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-extrabold text-ink-700" dir="auto">{m.name}</span>
                      <span className="block text-xs text-ink-400">{coachLine(m, t)}</span>
                    </span>
                    <span className="shrink-0 text-xs font-extrabold text-brand-600">{t('assignCoaches')}</span>
                  </button>
                ))}
                {matches.length === 0 && <p className="px-4 py-4 text-sm text-ink-400">{t('noMatchTrainee')}</p>}
              </div>
            ) : (
              <div className="mt-2.5 grid grid-cols-2 gap-2">
                <MenuTile icon={Plus} bg="bg-brand-600" title={t('menuAddTrainee')} sub={t('menuAddTraineeSub')} onClick={() => handOff(onAddTrainee)} />
                <MenuTile icon={ArrowLeftRight} bg="bg-accent-700" title={t('assignCoaches')} sub={t('menuAssignSub')} onClick={() => startMove()} />
                <MenuTile icon={UserPlus} bgStyle={VIOLET} title={t('menuNewCoach')} sub={t('menuNewCoachSub')} onClick={() => handOff(onNewCoach)} />
                <MenuTile icon={Send} bgStyle="#E57A1F" title={t('menuInvite')} sub={t('menuInviteSub')} onClick={() => handOff(onInvite)} />
              </div>
            )}
          </>
        ) : step === 'pick' ? (
          <>
            <Crumbs items={[{ label: t('trainees'), state: 'on' }, { label: t('coaches'), state: 'todo' }]} />
            <div className="mt-2"><SearchField value={query} onChange={setQuery} placeholder={t('searchTrainee')} /></div>
            <div className="mt-2.5 max-h-[42vh] overflow-y-auto rounded-2xl bg-card">
              {matches.map((m) => {
                const on = picked.includes(m.athleteId);
                return (
                  <button key={m.athleteId} type="button" onClick={() => toggle(m.athleteId)} aria-pressed={on}
                    className="flex min-h-[52px] w-full items-center gap-2.5 border-b border-page/70 px-3 text-start last:border-0 active:bg-page/40">
                    <span className={cn('grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md border-2', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-300')}>
                      {on && <Check className="h-3.5 w-3.5" />}
                    </span>
                    <Face name={m.name} />
                    <span className="min-w-0 flex-1 truncate text-sm font-extrabold text-ink-700" dir="auto">{m.name}</span>
                    <span className={cn('shrink-0 text-xs', memberCoachIds(m).length ? 'text-ink-400' : 'font-bold text-band-3-ink')}>
                      {coachFirstNames(m) || t('noCoach')}
                    </span>
                  </button>
                );
              })}
            </div>
            <Cta onClick={toCoaches} disabled={!picked.length}>
              {picked.length ? t('next', { who: picked.length === 1 ? first(pickedMembers[0]?.name) : t('traineeCount', { n: picked.length }) }) : t('pickHint')}
            </Cta>
          </>
        ) : (
          <>
            <Crumbs items={[
              { label: single ? single.name : t('traineeCount', { n: picked.length }), state: 'done' },
              { label: t('coaches'), state: 'on' },
            ]} />
            <div className="mt-2.5">
              <CoachAssignPanel
                key={`${round}:${picked.join(',')}`}
                members={pickedMembers}
                coaches={coaches}
                multiCoach={multiCoach}
                approval={approval}
                preset={coachPreset ? [coachPreset] : rec?.coachId ? [rec.coachId] : []}
                recommendedId={rec?.coachId ?? null}
                onDone={onDone}
                onSaved={() => onOpenChange(false)}
              />
            </div>
            <button type="button" onClick={() => setStep('pick')} className="mt-1 min-h-[44px] w-full text-sm font-bold text-brand-600">{t('backToTrainees')}</button>
          </>
        )}
      </div>
    </Sheet>
  );
}

function MenuTile({ icon: Icon, bg, bgStyle, title, sub, onClick }: {
  icon: React.ComponentType<{ className?: string }>; bg?: string; bgStyle?: string; title: string; sub: string; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-[60px] items-center gap-2.5 rounded-2xl bg-card p-3 text-start active:bg-card/70">
      <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl text-white', bg)} style={bgStyle ? { background: bgStyle } : undefined}>
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-[13.5px] font-extrabold leading-tight text-ink-700">{title}</span>
        <small className="block text-xs font-semibold text-ink-400">{sub}</small>
      </span>
    </button>
  );
}

function SearchField({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean }) {
  return (
    <label className="flex min-h-[44px] items-center gap-2 rounded-[14px] bg-card px-3">
      <Search className="h-4 w-4 shrink-0 text-ink-400" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoFocus={autoFocus}
        className="min-w-0 flex-1 bg-transparent text-base text-ink-700 outline-none placeholder:text-ink-400" dir="auto" aria-label={placeholder} />
    </label>
  );
}

// ── ⋯ on a suggestion ───────────────────────────────────────────────────────

export function SuggestionSheet({
  suggestion, onOpenChange, members, coaches, capacity, multiCoach, approval, onDone, onOpenMember, onOpenThread, onOpenDispatch, onSnooze, onDismiss,
}: {
  suggestion: Suggestion | null;
  onOpenChange: (open: boolean) => void;
  members: AcademyMember[];
  coaches: AcademyCoachSummary[];
  capacity: number;
  multiCoach?: boolean;
  approval?: MessageApproval;
  onDone: () => void | Promise<void>;
  onOpenMember: (athleteId: string) => void;
  onOpenThread: (athleteId: string) => void;
  onOpenDispatch: () => void;
  onSnooze: (key: string) => void;
  onDismiss: (key: string) => void;
}) {
  const t = useTranslations('academyQuickSheets');
  const open = !!suggestion;
  // Kept while the sheet slides away, so its content doesn't blank mid-close.
  const [shown, setShown] = useState<Suggestion | null>(suggestion);
  if (suggestion && suggestion !== shown) setShown(suggestion);
  const s = suggestion ?? shown;
  const [mode, setMode] = useState<'menu' | 'other' | 'each'>('menu');
  const [eachFor, setEachFor] = useState<string | null>(null);
  const [placed, setPlaced] = useState<Record<string, string[]>>({});
  useEffect(() => { if (open) { setMode('menu'); setEachFor(null); setPlaced({}); } }, [open, suggestion?.key]);

  if (!s) return null;
  const byId = new Map(members.map((m) => [m.athleteId, m]));
  const close = () => onOpenChange(false);
  const handOff = (fn: () => void) => { close(); setTimeout(fn, SHEET_HANDOFF_MS); };
  const suggested = coaches.find((c) => c.coachId === s.coachId) ?? null;

  // The people as roster rows, for the shared coaches panel (a suggestion only
  // carries ids and names; an unknown id still gets a bare row).
  const asMember = (p: { id: string; name: string }): AcademyMember =>
    byId.get(p.id) ?? ({ athleteId: p.id, name: p.name, academyCoachId: null, academyCoachIds: [], approved: true } as unknown as AcademyMember);
  const nameOfCoach = (id: string) => coaches.find((c) => c.coachId === id)?.coachName || '';

  const title = s.kind === 'pair'
    ? t('titlePair', { names: s.people.map((p) => first(p.name)).join(t('pairJoin')) })
    : s.kind === 'write' ? t('titleWrite', { name: first(s.people[0]?.name) }) : t('titleResend');
  const sub = s.kind === 'pair' && suggested
    ? <>{t.rich('suggestedSub', {
        coach: suggested.coachName ?? '',
        trainees: String(suggested.trainees),
        capacity: String(capacity),
        num: (chunks) => <bdi dir="ltr">{chunks}</bdi>,
      })}</>
    : s.sub;

  return (
    <Sheet open={open} onOpenChange={onOpenChange} className="bg-page" titleClassName="text-start" title={title}>
      <div className="pb-2" dir="rtl">
        <p className="-mt-1 mb-1 text-[12.5px] text-ink-400" dir="auto">{sub}</p>
        {mode === 'menu' && (
          <>
            <div className="mt-2.5 overflow-hidden rounded-2xl bg-card">
              {s.kind === 'pair' && (
                <>
                  <MenuRow icon={ArrowLeftRight} bg="bg-accent-700" title={t('chooseOtherCoach')} sub={t('chooseOtherCoachSub')} onClick={() => setMode('other')} />
                  {s.people.length > 1 && (
                    <MenuRow icon={Users} bg="bg-brand-600" title={t('eachSeparately')} sub={t('eachSeparatelySub')} onClick={() => setMode('each')} />
                  )}
                </>
              )}
              {s.kind === 'write' && (
                <MenuRow icon={MessageSquare} bg="bg-brand-600" title={t('openThread')} sub={t('openThreadSub')} onClick={() => handOff(() => onOpenThread(s.people[0].id))} />
              )}
              {s.kind === 'resend' && (
                <MenuRow icon={Watch} bg="bg-accent-red" title={t('toWatches')} sub={t('toWatchesSub')} onClick={() => handOff(onOpenDispatch)} />
              )}
              {s.people.map((p) => {
                const m = byId.get(p.id);
                return (
                  <MenuRow key={p.id} face={p.name} title={t('openPerson', { name: p.name })}
                    sub={m ? [coachFirstNames(m) ? t('atCoach', { names: coachFirstNames(m) }) : null, m.band ? levelName(m.band.name) : t('bandNotSet')].filter(Boolean).join(' · ') : ''}
                    onClick={() => handOff(() => onOpenMember(p.id))} />
                );
              })}
            </div>
            <div className="mt-2.5 overflow-hidden rounded-2xl bg-card">
              <button type="button" onClick={() => { onSnooze(s.key); close(); }} className="flex min-h-[56px] w-full items-center border-b border-page/70 px-3.5 text-start text-[14.5px] font-bold text-ink-700">{t('remindTomorrow')}</button>
              <button type="button" onClick={() => { onDismiss(s.key); close(); }} className="flex min-h-[56px] w-full items-center px-3.5 text-start text-[14.5px] font-bold text-accent-red-ink">{t('dismiss')}</button>
            </div>
          </>
        )}

        {mode === 'other' && (
          <>
            <div className="mt-2.5">
              <CoachAssignPanel
                key={`other:${s.key}`}
                members={s.people.map(asMember)}
                coaches={coaches}
                multiCoach={multiCoach}
                approval={approval}
                onDone={onDone}
                onSaved={close}
              />
            </div>
            <button type="button" onClick={() => setMode('menu')} className="mt-1 min-h-[44px] w-full text-sm font-bold text-brand-600">{t('back')}</button>
          </>
        )}

        {mode === 'each' && (
          eachFor ? (
            <>
              <Crumbs items={[{ label: s.people.find((p) => p.id === eachFor)?.name || '', state: 'done' }, { label: t('coaches'), state: 'on' }]} />
              <div className="mt-2.5">
                <CoachAssignPanel
                  key={`each:${eachFor}`}
                  members={[asMember(s.people.find((p) => p.id === eachFor)!)]}
                  coaches={coaches}
                  multiCoach={multiCoach}
                  onDone={onDone}
                  onSaved={(ids) => {
                    const next = { ...placed, [eachFor]: ids };
                    setPlaced(next); setEachFor(null);
                    if (s.people.every((p) => next[p.id])) close();
                  }}
                />
              </div>
              <button type="button" onClick={() => setEachFor(null)} className="mt-1 min-h-[44px] w-full text-sm font-bold text-brand-600">{t('back')}</button>
            </>
          ) : (
            <>
              <div className="mt-2.5 overflow-hidden rounded-2xl bg-card">
                {s.people.map((p) => {
                  const to = placed[p.id];
                  return (
                    <MenuRow key={p.id} face={p.name} title={p.name}
                      sub={to ? `${to.length ? t('atCoach', { names: bidiNames(to.map(nameOfCoach).filter(Boolean).map(first)) }) : t('noCoach')}` : t('assignCoaches')}
                      onClick={() => setEachFor(p.id)} />
                  );
                })}
              </div>
              <button type="button" onClick={() => setMode('menu')} className="mt-1 min-h-[44px] w-full text-sm font-bold text-brand-600">{t('back')}</button>
            </>
          )
        )}
      </div>
    </Sheet>
  );
}

function MenuRow({ icon: Icon, bg, face, title, sub, onClick }: {
  icon?: React.ComponentType<{ className?: string }>; bg?: string; face?: string; title: string; sub?: string; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick}
      className="flex min-h-[56px] w-full items-center gap-3 border-b border-page/70 px-3.5 text-start last:border-0 active:bg-page/40">
      {Icon ? (
        <span className={cn('grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[9px] text-white', bg)}><Icon className="h-4 w-4" /></span>
      ) : face ? (
        <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[9px] bg-[#8A8B96] text-xs font-black text-white">{initialsOf(face)}</span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14.5px] font-bold text-ink-700" dir="auto">{title}</span>
        {sub && <small className="block break-words text-xs font-semibold text-ink-400" dir="auto">{sub}</small>}
      </span>
      <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
    </button>
  );
}

// ── People search ───────────────────────────────────────────────────────────

export type SearchHit =
  | { kind: 'trainee'; id: string }
  | { kind: 'candidate'; id: string }
  | { kind: 'coach'; id: string };

/**
 * One search, the same on every area: trainees, and — for the manager —
 * candidates and coaches. What a hit opens is the caller's call (`onPick`), so
 * on שיחות a trainee opens their thread and on תוכניות their plan, while the
 * sheet itself stays one component.
 */
export function PeopleSearchSheet({ open, onOpenChange, members, coaches, isManager, onPick, hint }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  members: AcademyMember[];
  coaches: AcademyCoachSummary[];
  isManager: boolean;
  onPick: (hit: SearchHit) => void;
  /** What a tap on a trainee does here, e.g. "פותח את השיחה". */
  hint?: string;
}) {
  const t = useTranslations('academyQuickSheets');
  const [query, setQuery] = useState('');
  useEffect(() => { if (open) setQuery(''); }, [open]);
  const { data: funnel } = useApi<{ candidates: CandidateRow[] }>(open && isManager ? '/api/academy/candidates' : null);
  const q = query.trim().toLowerCase();
  const has = (name: string | null | undefined) => !q || personMatches(name, q);

  const trainees = members.filter((m) => has(m.name)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, q ? 12 : 6);
  const candidates = isManager
    ? (funnel?.candidates ?? []).filter((c) => !c.archivedAt && has(c.name)).slice(0, q ? 8 : 3)
    : [];
  const coachHits = isManager ? coaches.filter((c) => c.coachId && has(c.coachName)).slice(0, 6) : [];
  const pick = (hit: SearchHit) => { onOpenChange(false); setTimeout(() => onPick(hit), SHEET_HANDOFF_MS); };
  const none = !trainees.length && !candidates.length && !coachHits.length;

  return (
    <Sheet open={open} onOpenChange={onOpenChange} className="bg-page" titleClassName="text-start" title={t('searchTitle')}>
      <div className="pb-2" dir="rtl">
        <SearchField value={query} onChange={setQuery} placeholder={isManager ? t('searchManagerPlaceholder') : t('searchTraineePlaceholder')} autoFocus />
        {hint && <p className="mt-1.5 px-1 text-xs text-ink-400">{hint}</p>}
        <div className="mt-2 max-h-[55vh] space-y-2.5 overflow-y-auto">
          {trainees.length > 0 && (
            <HitGroup title={t('trainees')}>
              {trainees.map((m) => (
                <HitRow key={m.athleteId} name={m.name} sub={coachLine(m, t)} onClick={() => pick({ kind: 'trainee', id: m.athleteId })} />
              ))}
            </HitGroup>
          )}
          {candidates.length > 0 && (
            <HitGroup title={t('candidates')}>
              {candidates.map((c) => <HitRow key={c.id} name={c.name} sub={t('candidateSub')} onClick={() => pick({ kind: 'candidate', id: c.id })} violet />)}
            </HitGroup>
          )}
          {coachHits.length > 0 && (
            <HitGroup title={t('coaches')}>
              {coachHits.map((c) => (
                <HitRow key={c.coachId} name={c.coachName || ''} coach sub={t('coachTrainees', { n: c.trainees })} onClick={() => pick({ kind: 'coach', id: c.coachId! })} />
              ))}
            </HitGroup>
          )}
          {none && <p className="py-6 text-center text-sm text-ink-400">{t('notFound')}</p>}
        </div>
      </div>
    </Sheet>
  );
}

function HitGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <p className="mb-1 px-1 text-xs font-bold text-ink-400">{title}</p>
      <div className="overflow-hidden rounded-2xl bg-card">{children}</div>
    </section>
  );
}

function HitRow({ name, sub, coach, violet, onClick }: { name: string; sub: string; coach?: boolean; violet?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="flex min-h-[52px] w-full items-center gap-2.5 border-b border-page/70 px-3 text-start last:border-0 active:bg-page/40">
      <Face name={name} coach={coach} size={34} bg={violet ? '#EFE8FF' : undefined} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-extrabold text-ink-700" dir="auto">{name}</span>
        <span className="block break-words text-xs text-ink-400" dir="auto">{sub}</span>
      </span>
      <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
    </button>
  );
}
