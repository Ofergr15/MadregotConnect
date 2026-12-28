'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AlertTriangle, ChevronLeft, Search, X } from 'lucide-react';
import { Card, LoadError, LoadingBlock } from '@/components/ui';
import { useCoreConfirm } from '@/components/CoreAddConfirm';
import CoreRunnerBadge from '@/components/CoreRunnerBadge';
import { AthleteLink } from '@/components/AthleteLink';
import { apiHeaders, useApi } from '@/lib/api';
import { cn, resolveGroup } from '@/lib/utils';
import { CORE_RUNNER_MARK } from '@/lib/core-runner';
import { personMatches } from '@/lib/search/match';

/**
 * Settings → הגרעין. The one place that answers "who is in the core squad?" and
 * the one place that changes it.
 *
 * ── WHY THIS SCREEN EXISTS ──────────────────────────────────────────────────
 * הגרעין shipped as a value in `athletes.role`, editable only from the User
 * Manager's role dropdown — a control that also decides whether somebody is a
 * coach. So marking a core runner meant browsing a role list, and marking a
 * COACH as a core runner was impossible. Migration 091 split the two; this
 * screen is the flag's own home.
 *
 * ── THE THREE THINGS IT HAS TO MAKE OBVIOUS ─────────────────────────────────
 * 1. Who is in — a list, with the count, in one place.
 * 2. That being in is orthogonal to their role. Hence the role chip on every row:
 *    seeing "מאמן 🌰" is the fastest way to understand what changed.
 * 3. What being in actually GRANTS. Two links out, because neither is guessable:
 *    the perks are edited in Perks Manager (tier = רצי הגרעין) and the pages they
 *    can reach are the `core_runner` column of Tab Manager, which is now unioned
 *    onto their own role's tabs rather than replacing it (see resolveNavItems).
 *
 * Deliberately NOT a role dropdown and not a bulk action: this is a small,
 * high-value list (a free annual gym membership, a shoe allocation) that changes
 * a few times a season. One switch per person, no multi-select to mis-tap.
 */

interface CoreAthlete {
  id: string;
  name: string;
  /** Null for a caller who is not an admin (ROLE-AUDIT S8). */
  email: string | null;
  role: string;
  groupId: string | null;
  status: string | null;
  isCoreRunner: boolean;
  /** In via the legacy `role = 'core_runner'` only — see core-runner.ts. */
  isLegacy: boolean;
}

/** Inline tag for a Latin identifier inside a message, so it keeps its own direction. */
const ltr = (chunks: React.ReactNode) => <span dir="ltr">{chunks}</span>;

export default function CoreRunnersManager() {
  const t = useTranslations('coreRunnersManager');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const { ask: askCore, sheet: coreSheet } = useCoreConfirm();
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError, isLoading, mutate } = useApi<{ athletes?: CoreAthlete[]; migrated?: boolean }>(
    '/api/admin/core-runners',
  );
  const { data: groupsData } = useApi<{ groups?: Array<{ id: string; name: string }> }>('/api/groups');

  const athletes = useMemo(() => data?.athletes || [], [data]);
  const members = useMemo(() => athletes.filter(a => a.isCoreRunner), [athletes]);
  const legacyCount = members.filter(a => a.isLegacy).length;

  const groupLabel = (groupId: string | null) => {
    const g = (groupsData?.groups || []).find(x => x.id === groupId);
    if (!g) return null;
    const resolved = resolveGroup(g.name);
    return { name: resolved.displayName, hex: resolved.hex };
  };

  /** The candidate list. Search is the only filter, and it covers name AND email
   *  because half the club's rows have a name and the other half an address. */
  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = q
      ? athletes.filter(a => personMatches(a.name, q, a.email))
      : athletes.filter(a => !a.isCoreRunner);
    // Members first when searching, so a hit that is already in reads as "already in".
    return [...pool].sort((a, b) => Number(b.isCoreRunner) - Number(a.isCoreRunner));
  }, [athletes, query]);

  // Optimistic (Ofer 2026-10-20: "really slow, and sometimes I tap and nothing happens"):
  // the row moves at once, the save goes out behind it, and only a failure puts it back.
  // It used to wait for the save AND a re-read of the whole list before anything moved.
  const toggle = async (a: CoreAthlete, next: boolean) => {
    setError(null);
    // Asked first, with who it is and the pushes (CoreAddConfirm); the sheet does the save.
    const res = await askCore({ id: a.id, name: a.name || '' }, next);
    if (!res) return;
    setBusyId(a.id);
    const flip = (list: CoreAthlete[] | undefined, to: boolean) =>
      (list || []).map((x) => (x.id === a.id ? { ...x, isCoreRunner: to, isLegacy: to ? x.isLegacy : false } : x));
    await mutate((cur) => (cur ? { ...cur, athletes: flip(cur.athletes, next) } : cur), { revalidate: false });
    try {
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          out.error === 'migration-missing'
            ? t('migrationMissing')
            : out.error || t('actionFailed'),
        );
      }
    } catch (err) {
      await mutate((cur) => (cur ? { ...cur, athletes: flip(cur.athletes, !next) } : cur), { revalidate: false });
      setError(err instanceof Error ? err.message : t('actionFailed'));
    } finally {
      setBusyId(null);
    }
  };

  if (isLoading && athletes.length === 0) return <LoadingBlock tone="ink" />;
  // Not read is not "0 core runners".
  if (loadError && !data) return <LoadError onRetry={() => { void mutate(); }} />;

  return (
    <div dir="rtl">
      {coreSheet}
      <div>
        <h2 className="text-[22px] font-extrabold text-ink-900 leading-tight">
          {CORE_RUNNER_MARK} {t('title')}
        </h2>
        <p className="mt-0.5 text-xs">
          <span className="font-semibold text-ink-900">
            {t('memberCount', { count: members.length })}
          </span>
          <span className="text-ink-400"> · {t('ofClub', { count: athletes.length })}</span>
        </p>
      </div>

      {/* Migrations are pasted in by hand, so this is a state a reader hits. The
          list above is still correct without the column (the legacy role is
          readable), so this says "cannot edit" and not "broken". */}
      {data?.migrated === false && (
        <Card className="mt-3 p-4">
          <p className="text-sm font-semibold text-ink-900">{t('columnMissingTitle')}</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-400">
            {t.rich('columnMissingBody', { code: (chunks) => <code dir="ltr">{chunks}</code> })}
          </p>
        </Card>
      )}

      {error && <p className="mt-3 text-sm leading-relaxed text-accent-red">{error}</p>}

      {/* What membership is WORTH. Two links, because neither destination is
          guessable from this screen and both are already built. */}
      <div className="mt-4">
        <SectionCaption>{t('benefitsCaption')}</SectionCaption>
        <div className="overflow-hidden rounded-card bg-card shadow-[0_2px_12px_rgba(0,0,0,0.06)]">
          <Link
            href="/dashboard/settings?tab=perks"
            className="flex min-h-[52px] items-center gap-2.5 border-b border-page px-4 active:bg-page/40"
          >
            <span className="flex-1 text-13 font-medium text-ink-900">{t('perksLink')}</span>
            <span className="text-3xs text-ink-400">{t('perksHint')}</span>
            <ChevronLeft className="h-4 w-4 shrink-0 text-ink-400" />
          </Link>
          <Link
            href="/dashboard/settings?tab=tabs"
            className="flex min-h-[52px] items-center gap-2.5 px-4 active:bg-page/40"
          >
            <span className="flex-1 text-13 font-medium text-ink-900">{t('tabsLink')}</span>
            <span className="text-3xs text-ink-400">{t('tabsHint')}</span>
            <ChevronLeft className="h-4 w-4 shrink-0 text-ink-400" />
          </Link>
        </div>
        {/* The additive rule, stated where somebody is about to rely on it. It is
            the non-obvious half of the design: the גרעין's tabs are added to the
            person's own role, they do not replace it. */}
        <p className="mt-1.5 px-2 text-2xs leading-relaxed text-ink-400">
          {t.rich('additiveRule', { ltr })}
        </p>
      </div>

      {/* Rows still recorded the old way. Surfaced rather than silently migrated:
          converting rewrites `role`, which changes their tab permissions, and that
          is not a change to make behind somebody's back. */}
      {legacyCount > 0 && (
        <Card className="mt-4 p-4">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {t('legacyTitle', { count: legacyCount })}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-ink-400">
            {t.rich('legacyBody', { ltr })}
          </p>
        </Card>
      )}

      {/* ── WHO IS IN ── */}
      <div className="mt-4">
        <SectionCaption>{t('membersCaption', { count: members.length })}</SectionCaption>
        <div className="overflow-hidden rounded-card bg-card shadow-[0_2px_12px_rgba(0,0,0,0.06)]">
          {members.length === 0 ? (
            <p className="px-4 py-5 text-center text-sm text-ink-500">{t('membersEmpty')}</p>
          ) : (
            members.map((a, i) => (
              <AthleteRow
                key={a.id}
                a={a}
                group={groupLabel(a.groupId)}
                last={i === members.length - 1}
                busy={busyId === a.id}
                disabled={data?.migrated === false}
                onToggle={() => toggle(a, false)}
              />
            ))
          )}
        </div>
      </div>

      {/* ── EVERYONE ELSE ── */}
      <div className="mt-4">
        <SectionCaption>{query ? t('searchResults') : t('toAdd')}</SectionCaption>
        <div className="mb-2 flex h-11 items-center gap-2 rounded-2xl bg-page ps-3">
          <Search className="h-4 w-4 shrink-0 text-ink-400" />
          {/* h-full: the whole 44px pill is the field, not its 24px text line. */}
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('searchLabel')}
            aria-label={t('searchLabel')}
            className="h-full flex-1 border-0 bg-transparent p-0 pe-3 text-start text-sm text-ink-900 placeholder-ink-400 focus:outline-none focus:ring-0"
          />
          {query && (
            <button onClick={() => setQuery('')} className="flex h-11 w-11 shrink-0 items-center justify-center text-ink-400" aria-label={t('clearSearch')}>
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="overflow-hidden rounded-card bg-card shadow-[0_2px_12px_rgba(0,0,0,0.06)]">
          {candidates.length === 0 ? (
            <p className="px-4 py-5 text-center text-sm text-ink-500">
              {query ? t('noResults') : t('everyoneIn')}
            </p>
          ) : (
            candidates.map((a, i) => (
              <AthleteRow
                key={a.id}
                a={a}
                group={groupLabel(a.groupId)}
                last={i === candidates.length - 1}
                busy={busyId === a.id}
                disabled={data?.migrated === false}
                onToggle={() => toggle(a, !a.isCoreRunner)}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function SectionCaption({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1.5 px-2 text-3xs font-semibold uppercase tracking-[0.09em] text-ink-400">{children}</p>
  );
}

/**
 * One club member. The role chip is not decoration: it is what makes the
 * orthogonality legible ("מאמן" and 🌰 on the same row is the whole feature).
 */
function AthleteRow({
  a, group, last, busy, disabled, onToggle,
}: {
  a: CoreAthlete;
  group: { name: string; hex: string } | null;
  last: boolean;
  busy: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations('coreRunnersManager');
  return (
    <div className={cn('flex min-h-[64px] items-center gap-2.5 px-3.5 py-2.5', !last && 'border-b border-page')}>
      <div className="min-w-0 flex-1">
        {/* The name is a link and the switch beside it is untouched: the switch is a
            real <button role="switch"> SIBLING, not an ancestor, so there is no
            propagation to manage — pressing the name navigates, pressing the switch
            still flips 🌰. `a.name || a.email` because a member who has not claimed
            an account yet has only an address, and that is still a person to open. */}
        <span className="flex items-center gap-1.5">
          <AthleteLink athleteId={a.id} name={a.name || a.email || ''} className="inline-flex min-h-[24px] min-w-0 items-center">
            <span className="block truncate text-sm font-semibold text-ink-900" dir="auto">{a.name || a.email}</span>
          </AthleteLink>
          {a.isCoreRunner && <CoreRunnerBadge />}
        </span>
        <span className="mt-1 flex items-center gap-1.5">
          <span className="shrink-0 rounded border border-ink-300/50 bg-page px-1.5 py-0.5 text-3xs font-bold text-ink-700">
            {t.has(`role_${a.role}`) ? t(`role_${a.role}`) : a.role}
          </span>
          {group && (
            <span className="flex shrink-0 items-center gap-1 text-2xs text-ink-400">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: group.hex }} aria-hidden="true" />
              {group.name}
            </span>
          )}
          {a.name && a.email && (
            <span dir="ltr" className="truncate text-2xs text-ink-400">{a.email}</span>
          )}
        </span>
      </div>

      {/* An iOS switch, not a checkbox and not an "אשר" button: this is a
          persistent yes/no about a person, which is exactly what a switch means.
          The button is the 44px hit area and the 30px track is drawn inside it.
          This comment used to promise that while the button WAS the track, and
          measured 50x30. */}
      <button
        onClick={onToggle}
        disabled={busy || disabled}
        role="switch"
        aria-checked={a.isCoreRunner}
        aria-label={t('toggleLabel', { name: a.name || a.email || '' })}
        className="-me-1.5 flex h-11 w-[62px] shrink-0 items-center justify-center disabled:opacity-40"
      >
        <span
          className={cn(
            'relative h-[30px] w-[50px] rounded-pill transition-colors',
            a.isCoreRunner ? 'bg-ink-900' : 'bg-ink-300/50',
          )}
        >
          <span
            className={cn(
              'absolute top-[3px] h-6 w-6 rounded-full bg-card shadow-sm transition-all',
              // Logical insets, so this mirrors with the document: in this RTL app
              // "on" lands the knob at the LEFT edge, which is what iOS does in RTL.
              a.isCoreRunner ? 'end-[3px]' : 'start-[3px]',
            )}
          />
        </span>
      </button>
    </div>
  );
}
