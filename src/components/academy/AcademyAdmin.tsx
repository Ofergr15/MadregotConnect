'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Banknote, Check, ChevronLeft, Eye, KeyRound, Link2, ListChecks, Search, Settings2, UsersRound } from 'lucide-react';
import { openViewAsChooser } from '@/lib/view-as-person';
import { useIsSuperUser } from '@/lib/impersonation';
import { useApi, apiHeaders } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Card, InsetRow, InsetSection, LoadError, PartialNote, Sheet, Switch } from '@/components/ui';
import type { AcademyCoachesResponse } from '@/app/api/academy/coaches/route';
import { fmtRate, initialsOf, type AcademyMember } from './types';
import { coachNameAmong, memberCoachIds, memberHasCoach } from '@/lib/academy/members';
import { personMatches } from '@/lib/search/match';
import { levelName } from '@/lib/academy/bands';

/**
 * The academy manager's controls, behind the ⚙ on the academy home so the home
 * itself stays one screen of trainees. The hierarchy (2026-10-06):
 *
 *   admin            names academy managers — the roles screen, admin only
 *   academy manager  everything here: registration, coaches, settings
 *   academy coach    never sees this; their academy is their own trainees
 *
 * The green dot on the gear says registration is open, so the one setting that
 * faces the public is visible without opening anything.
 */
/** Long enough for the closing sheet's slide (vaul's is ~0.5s, cut short by the overlay fade). */
const SHEET_HANDOFF_MS = 350;

export function AcademyAdminButton({
  onOpenCoaches,
  onOpenSettings,
  onOpenPayments,
  canEditRoles,
  members = [],
  onGoTab = () => {},
}: {
  onOpenCoaches: () => void;
  onOpenSettings: () => void;
  /** Payments is parked (2026-09-20) but stays reachable, here, for the manager only. */
  onOpenPayments?: () => void;
  canEditRoles: boolean;
  /** For "view as": the trainees to pick from. */
  members?: AcademyMember[];
  /** The test script's buttons open these tabs. */
  onGoTab?: (tab: 'funnel' | 'plans' | 'members') => void;
}) {
  const t = useTranslations('academyAdmin');
  const [open, setOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const isSuper = useIsSuperUser();
  // "View as" is the app's one mechanism now (lib/view-as-person.ts): this opens
  // the eye button's chooser on its person tab, and it is any admin's.
  const canViewAs = isSuper || canEditRoles;
  // One sheet at a time: the next one opens once this one has slid away. Opened in
  // the same tick, the drawer library drops the second open while the first is
  // still closing, and the tap appears to do nothing.
  const handOff = (next: () => void) => {
    setOpen(false);
    setTimeout(next, SHEET_HANDOFF_MS);
  };
  const { data: reg } = useApi<{ open: boolean }>('/api/academy/registration');

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-label={t('title')}
        className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-card text-ink-700 active:bg-page"
      >
        <Settings2 className="h-5 w-5" />
        {reg && (
          <span
            className={cn('absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-page', reg.open ? 'bg-accent-600' : 'bg-ink-300')}
            aria-hidden
          />
        )}
      </button>

      <Sheet open={open} onOpenChange={setOpen} title={t('title')}>
        <div className="space-y-4">
          <RegistrationSwitch />
          <InsetSection className="mb-0">
            <InsetRow
              icon={UsersRound}
              iconBg="bg-brand-600"
              label={t('coaches')}
              sublabel={t('coachesSub')}
              onClick={() => handOff(onOpenCoaches)}
            />
            <InsetRow
              icon={Settings2}
              iconBg="bg-ink-500"
              label={t('settings')}
              onClick={() => { setOpen(false); onOpenSettings(); }}
            />
            {onOpenPayments && (
              <InsetRow
                icon={Banknote}
                iconBg="bg-accent-700"
                label={t('payments')}
                sublabel={t('paymentsSub')}
                onClick={() => { setOpen(false); onOpenPayments(); }}
              />
            )}
            {canEditRoles && (
              <InsetRow icon={KeyRound} iconBg="bg-ink-700" label={t('roles')} sublabel={t('rolesSub')} href="/dashboard/roles" />
            )}
          </InsetSection>
          <InsetSection className="mb-0">
            <InsetRow icon={ListChecks} iconBg="bg-accent-600" label={t('test')} sublabel={t('testSub')}
              onClick={() => handOff(() => setTestOpen(true))} />
            {canViewAs && (
              <InsetRow icon={Eye} iconBg="bg-[#B45309]" label={t('viewAs')} sublabel={t('viewAsSub')}
                onClick={() => handOff(() => openViewAsChooser('person'))} />
            )}
          </InsetSection>
        </div>
      </Sheet>
      <AcademyTestScript
        open={testOpen}
        onOpenChange={setTestOpen}
        members={members}
        onGoTab={onGoTab}
        onViewAs={canViewAs ? () => openViewAsChooser('person') : undefined}
      />
    </>
  );
}

/**
 * The academy's coaches: who they are, how many each holds, a coach's caseload on
 * a tap, and adding or removing the role (PUT /api/academy/coaches — that route
 * touches `academy_coach` only). A coach who still holds trainees can't be removed
 * until they've been moved, which the button says rather than failing.
 */
export function CoachesSheet({
  open,
  onOpenChange,
  members,
  onSelectMember,
  focusCoach = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  members: AcademyMember[];
  onSelectMember: (member: AcademyMember) => void;
  /** Open straight on this coach's caseload (a tap on the home's coaches row). */
  focusCoach?: string | null;
}) {
  const t = useTranslations('academyAdmin');
  const { data, error, mutate } = useApi<AcademyCoachesResponse>(open ? '/api/academy/coaches' : null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [caseloadOf, setCaseloadOf] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  // A new focus opens on that coach; closing the caseload returns to the list.
  if (open && focusCoach && focused !== focusCoach) { setFocused(focusCoach); setCaseloadOf(focusCoach); }
  if (!open && focused) setFocused(null);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !data) return [];
    return data.candidates.filter((c) => personMatches(c.name, q)).slice(0, 6);
  }, [query, data]);

  const setCoach = async (athleteId: string, coach: boolean) => {
    setBusy(athleteId);
    setFailed(null);
    try {
      const res = await fetch('/api/academy/coaches', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({ athleteId, coach }),
      });
      if (!res.ok) throw new Error();
      setQuery('');
      await mutate();
    } catch {
      setFailed(athleteId);
    } finally {
      setBusy(null);
    }
  };

  const caseload = caseloadOf ? members.filter((m) => memberHasCoach(m, caseloadOf)) : [];
  const caseloadName = data?.coaches.find((c) => c.id === caseloadOf)?.name
    ?? coachNameAmong(members, caseloadOf);

  return (
    <>
      <Sheet open={open && !caseloadOf} onOpenChange={(o) => { if (!o) { onOpenChange(false); setQuery(''); } }} title={t('coaches')}>
        <p className="-mt-1 mb-3 text-center text-xs text-ink-400">{t('coachesIntro')}</p>
        {!data && error ? <LoadError onRetry={() => void mutate()} /> : !data ? (
          <div className="h-32 animate-pulse rounded-card bg-card/60" />
        ) : (
          <>
            {data.coaches.length === 0 ? (
              <Card className="p-4 text-center text-sm text-ink-500">{t('noCoaches')}</Card>
            ) : (
              <Card className="divide-y divide-page py-1">
                {data.coaches.map((c) => (
                  <div key={c.id} className="flex min-h-[56px] items-center gap-3 py-2">
                    <button onClick={() => c.trainees > 0 && setCaseloadOf(c.id)} className="flex min-w-0 flex-1 items-center gap-3 text-start">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-bold text-white">{initialsOf(c.name)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-ink-700" dir="auto">{c.name}</span>
                        <span className="block text-xs text-ink-400">
                          {t('traineeCount', { count: c.trainees })}
                        </span>
                      </span>
                    </button>
                    {c.trainees > 0 ? (
                      <span className="max-w-[96px] shrink-0 text-end text-xs leading-tight text-ink-400">{t('moveFirst')}</span>
                    ) : (
                      <button
                        onClick={() => setCoach(c.id, false)}
                        disabled={busy === c.id}
                        className="min-h-[44px] shrink-0 px-2 text-xs font-bold text-accent-red disabled:opacity-40"
                      >
                        {failed === c.id ? t('failedRetry') : busy === c.id ? '…' : t('remove')}
                      </button>
                    )}
                  </div>
                ))}
              </Card>
            )}

            <p className="mb-1.5 mt-4 px-1 text-xs font-bold uppercase tracking-wider text-ink-400">{t('addCoach')}</p>
            <label className="flex min-h-[44px] items-center gap-2 rounded-xl bg-card px-3">
              <Search className="h-4 w-4 shrink-0 text-ink-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('searchMember')}
                className="min-w-0 flex-1 bg-transparent text-base text-ink-700 outline-none placeholder:text-ink-400"
                dir="auto"
              />
            </label>
            {matches.length > 0 && (
              <Card className="mt-2 divide-y divide-page py-1">
                {matches.map((c) => (
                  <div key={c.id} className="flex min-h-[52px] items-center gap-3 py-2">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-600/20 text-xs font-bold text-brand-600">{initialsOf(c.name)}</span>
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-700" dir="auto">{c.name}</span>
                    <button
                      onClick={() => setCoach(c.id, true)}
                      disabled={busy === c.id}
                      className="min-h-[44px] shrink-0 px-2 text-xs font-bold text-brand-600 disabled:opacity-40"
                    >
                      {failed === c.id ? t('failedRetry') : busy === c.id ? '…' : t('add')}
                    </button>
                  </div>
                ))}
              </Card>
            )}
            {query.trim() && data && matches.length === 0 && (
              <p className="mt-2 px-1 text-xs text-ink-400">{t('noMatch')}</p>
            )}
            <p className="mt-3 px-1 text-xs text-ink-400">{t('managersNote')}</p>
          </>
        )}
      </Sheet>

      <Sheet open={open && !!caseloadOf} onOpenChange={(o) => { if (!o) { setCaseloadOf(null); if (focusCoach) onOpenChange(false); } }} title={caseloadName}>
        <Card className="divide-y divide-page py-1">
          {[...caseload].sort((x, y) => x.name.localeCompare(y.name)).map((m) => (
            <button
              key={m.athleteId}
              onClick={() => { setCaseloadOf(null); onOpenChange(false); setTimeout(() => onSelectMember(m), SHEET_HANDOFF_MS); }}
              className="flex w-full min-h-[52px] items-center gap-3 py-2.5 text-start active:bg-page/60"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-600/20 text-xs font-bold text-brand-600">{initialsOf(m.name)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink-700" dir="auto">{m.name}</span>
                <span className="block text-xs text-ink-400">{levelName(m.band?.name) || t('noPack')} · {t('runsThisWeek', { count: m.weekRuns })}</span>
              </span>
              <span className="shrink-0 text-end">
                <span className={cn('block text-sm font-bold tabular-nums', m.completionRate === null ? 'text-ink-400' : 'text-ink-700')}>{fmtRate(m.completionRate)}</span>
                <span className="block text-xs text-ink-400">{t('onPlan')}</span>
              </span>
              <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
            </button>
          ))}
        </Card>
        <p className="mt-3 px-1 text-xs text-ink-400">{t('moveHint')}</p>
      </Sheet>
    </>
  );
}

/** The open/closed switch for the academy's public doors, with the link to share. */
function RegistrationSwitch() {
  const t = useTranslations('academyAdmin');
  const { data, error, mutate } = useApi<{ open: boolean }>('/api/academy/registration');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const open = data?.open ?? true;

  const flip = async (next: boolean) => {
    setSaving(true);
    setFailed(false);
    try {
      const res = await fetch('/api/academy/registration', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({ open: next }),
      });
      if (!res.ok) throw new Error();
      await mutate({ open: next }, { revalidate: false });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText('https://www.madregot.app/academy');
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard refused: the address is on screen to copy by hand */ }
  };

  return (
    <InsetSection className="mb-0">
      {/* Not read is not "open". */}
      {!data && error ? <PartialNote onRetry={() => void mutate()} /> : <InsetRow
        label={open ? t('regOpen') : t('regClosed')}
        sublabel={failed ? t('regSaveFailed') : open ? t('regOpenSub') : t('regClosedSub')}
        sublabelClamp
        trailing={<Switch checked={open} onChange={flip} loading={saving} disabled={!data || saving} ariaLabel={t('regSwitch')} activeColor="bg-accent-600" />}
      />}
      <InsetRow
        icon={Link2}
        iconBg="bg-brand-600"
        label={t('instagramLink')}
        sublabel="madregot.app/academy"
        onClick={copy}
        trailing={<span className="shrink-0 text-xs font-bold text-brand-600">{copied ? t('copied') : t('copy')}</span>}
      />
    </InsetSection>
  );
}

// ── The test script ─────────────────────────────────────────────────────────
// Opening the academy with real trainees, step by step (mockup
// academy-test-script.html). Each step ticks itself from what has actually
// happened in the academy; the last two can only be judged by looking, so they
// are ticked by hand (kept on this device) and each opens "view as" to do it.

type StepKey = 'coach' | 'open' | 'signup' | 'paired' | 'watch' | 'plan' | 'coachSees' | 'traineeSees';
const MANUAL_KEY = 'mc_academy_test_manual';

export function AcademyTestScript({ open, onOpenChange, members, onGoTab, onViewAs }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  members: AcademyMember[];
  onGoTab: (tab: 'funnel' | 'plans' | 'members') => void;
  /** "View as" is the super user's; without it the two looking steps have no button. */
  onViewAs?: () => void;
}) {
  const t = useTranslations('academyAdmin');
  const { data: coaches, error: coachesError, mutate: rereadCoaches } = useApi<AcademyCoachesResponse>(open ? '/api/academy/coaches' : null);
  const { data: reg, error: regError, mutate: rereadReg } = useApi<{ open: boolean }>(open ? '/api/academy/registration' : null);
  const { data: summary, error: summaryError, mutate: rereadSummary } = useApi<{ inFunnel: number | null }>(open ? '/api/academy/summary' : null);
  const [manual, setManual] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try { return JSON.parse(localStorage.getItem(MANUAL_KEY) || '{}'); } catch { return {}; }
  });
  const tick = (key: StepKey) => {
    const next = { ...manual, [key]: !manual[key] };
    setManual(next);
    try { localStorage.setItem(MANUAL_KEY, JSON.stringify(next)); } catch { /* memory only */ }
  };

  const paired = members.filter((m) => m.approved && memberCoachIds(m).length > 0);
  const done: Record<StepKey, boolean> = {
    coach: (coaches?.coaches.length ?? 0) > 0,
    open: !!reg?.open,
    signup: (summary?.inFunnel ?? 0) > 0 || members.length > 0,
    paired: paired.length > 0,
    watch: paired.some((m) => m.hasWatch),
    plan: paired.some((m) => m.plannedCount > 0),
    coachSees: !!manual.coachSees,
    traineeSees: !!manual.traineeSees,
  };
  const go = (fn: () => void) => { onOpenChange(false); setTimeout(fn, SHEET_HANDOFF_MS); };

  const groups: Array<{ title: string; steps: Array<{ key: StepKey; title: string; how: string; action?: { label: string; run: () => void }; manual?: boolean }> }> = [
    { title: t('steps.groupSetup'), steps: [
      { key: 'coach', title: t('steps.coachTitle'), how: t('steps.coachHow') },
      { key: 'open', title: t('steps.openTitle'), how: t('steps.openHow') },
    ] },
    { title: t('steps.groupJoin'), steps: [
      { key: 'signup', title: t('steps.signupTitle'), how: t('steps.signupHow'), action: { label: t('steps.toMembers'), run: () => go(() => onGoTab('members')) } },
      { key: 'paired', title: t('steps.pairedTitle'), how: t('steps.pairedHow'), action: { label: t('steps.toFunnel'), run: () => go(() => onGoTab('funnel')) } },
      { key: 'watch', title: t('steps.watchTitle'), how: t('steps.watchHow'), action: { label: t('steps.toFunnel'), run: () => go(() => onGoTab('funnel')) } },
    ] },
    { title: t('steps.groupTraining'), steps: [
      { key: 'plan', title: t('steps.planTitle'), how: t('steps.planHow'), action: { label: t('steps.toPlans'), run: () => go(() => onGoTab('plans')) } },
      { key: 'coachSees', title: t('steps.coachSeesTitle'), how: t('steps.coachSeesHow'), action: onViewAs ? { label: t('steps.look'), run: () => go(onViewAs) } : undefined, manual: true },
      { key: 'traineeSees', title: t('steps.traineeSeesTitle'), how: t('steps.traineeSeesHow'), action: onViewAs ? { label: t('steps.look'), run: () => go(onViewAs) } : undefined, manual: true },
    ] },
  ];
  const all = groups.flatMap((g) => g.steps);
  const count = all.filter((s) => done[s.key]).length;
  const current = all.find((s) => !done[s.key])?.key ?? null;
  const loading = !coaches || !reg || !summary;
  const lost = (!coaches && coachesError) || (!reg && regError) || (!summary && summaryError);

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('test')}>
      <div className="mb-4 flex items-center gap-3 px-1">
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-page">
          <div className="h-full rounded-full bg-accent-600 transition-[width]" style={{ width: `${(100 * count) / all.length}%` }} />
        </div>
        <span className="shrink-0 text-xs font-bold tabular-nums text-ink-500">{t.rich('steps.progress', { done: count, total: all.length, n: (chunks) => <bdi dir="ltr">{chunks}</bdi> })}</span>
      </div>
      {lost ? <LoadError onRetry={() => { void rereadCoaches(); void rereadReg(); void rereadSummary(); }} /> : loading ? (
        <div className="h-64 animate-pulse rounded-card bg-card/60" />
      ) : groups.map((g) => (
        <div key={g.title} className="mb-4">
          <p className="mb-1.5 px-1 text-xs font-bold uppercase tracking-wider text-ink-400">{g.title}</p>
          <Card className="divide-y divide-page overflow-hidden p-0">
            {g.steps.map((st) => {
              const isDone = done[st.key];
              const isNow = st.key === current;
              return (
                <div key={st.key} className={cn('px-3.5', isNow ? 'bg-brand-600/[0.06] py-3' : 'flex min-h-[52px] items-center')}>
                  <div className="flex min-h-[28px] w-full items-center gap-3">
                    <button
                      onClick={st.manual ? () => tick(st.key) : undefined}
                      disabled={!st.manual}
                      aria-label={st.manual ? (isDone ? t('steps.untick') : t('steps.tick')) : isDone ? t('steps.done') : t('steps.notDone')}
                      className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-sm font-black text-white',
                        isDone ? 'border-accent-600 bg-accent-600' : isNow ? 'border-brand-600' : 'border-ink-300')}
                    >
                      {isDone && <Check className="h-4 w-4" strokeWidth={3.5} aria-hidden />}
                    </button>
                    <span className={cn('flex-1 text-[15px]', isDone ? 'font-medium text-ink-400' : 'font-bold text-ink-700')}>{st.title}</span>
                    {!isNow && !isDone && st.action && (
                      <button onClick={st.action.run} className="min-h-[44px] shrink-0 px-1 text-xs font-bold text-brand-600">{st.action.label}</button>
                    )}
                  </div>
                  {isNow && (
                    <div className="ps-10">
                      <p className="mt-1 text-sm leading-relaxed text-ink-500">{st.how}</p>
                      {st.action && (
                        <button onClick={st.action.run} className="mt-2 min-h-[40px] rounded-xl bg-brand-600 px-4 text-sm font-bold text-white">{st.action.label}</button>
                      )}
                      {st.manual && <p className="mt-2 text-xs text-ink-400">{t('steps.manualHint')}</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </Card>
        </div>
      ))}
      <p className="px-1 text-xs text-ink-400">{t('steps.footer')}</p>
    </Sheet>
  );
}
