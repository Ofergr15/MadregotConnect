'use client';

import { useMemo, useState } from 'react';
import { useSWRConfig } from 'swr';
import { useTranslations } from 'next-intl';
import { ChevronLeft, Plus, UserPlus } from 'lucide-react';
import { useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { LoadError } from '@/components/ui';
import { SizedImg } from '@/components/SizedImg';
import type { AcademyCoachesResponse } from '@/app/api/academy/coaches/route';
import {
  buildCoachCards,
  coachSummaryParts,
  type CoachCard,
  type CoachRef,
} from '@/lib/academy/coach-board';
import { CoachesSheet } from './AcademyAdmin';
import { AddTraineesToCoachSheet } from './ManageMembersSheets';
import { initialsOf, type AcademyMember } from './types';
import { memberCoachIds, memberCoachNames } from '@/lib/academy/members';

// ── אנשים → מאמנים ────────────────────────────────────────────────────────────
//
// Mockup v5, phone 3. One card per coach: who they hold, how much of the plan those
// trainees ran and who is not running. Every card (manager) gets "+ להוסיף מתאמן":
// pick any trainees, and this coach JOINS their coaches, never replaces
// (addToCoachBody). There is no limit of trainees per coach (the owner, 2.1.2027).
// The numbers are `buildCoachCards` (lib/academy/coach-board.ts, tested); this file draws.
//
// Adding and removing the role is CoachesSheet's, reused rather than redrawn: one
// place decides that a coach still holding trainees cannot be removed (and the route
// enforces it with a 409 either way).

/** The three coach colours of the mockup, by position — a coach's colour is not data. */
const COACH_TINTS = ['bg-brand-600', 'bg-accent-900', 'bg-[#5B21D6]'];

const FACES = 6;

function Face({ name, url, ring = 'ring-card', size = 26 }: { name: string; url?: string | null; ring?: string; size?: number }) {
  if (url) {
    return <SizedImg src={url} px={size} alt="" style={{ width: size, height: size }} className={cn('shrink-0 rounded-full object-cover ring-2', ring)} />;
  }
  return (
    <span
      style={{ width: size, height: size }}
      className={cn('grid shrink-0 place-items-center rounded-full bg-brand-600/15 text-xs font-extrabold text-brand-600 ring-2', ring)}
    >
      {initialsOf(name)}
    </span>
  );
}

function SummaryLine({ card }: { card: CoachCard }) {
  const parts = coachSummaryParts(card);
  return (
    <span className="block truncate text-xs text-ink-400">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && ' · '}
          {p.value !== null && <><bdi dir="ltr">{p.value}</bdi> </>}
          {p.label}
        </span>
      ))}
    </span>
  );
}

export function CoachesBoard({
  members,
  onSelectMember,
  onOpenCoach,
  canManage,
}: {
  members: AcademyMember[];
  onSelectMember: (m: AcademyMember) => void;
  onOpenCoach?: (coachId: string) => void;
  canManage: boolean;
}) {
  const t = useTranslations('coachesBoard');
  // The coach list is the manager's read (it also lists who could be made a coach). A
  // coach looking at this board sees only the coaches their members name.
  const { data, error, mutate } = useApi<AcademyCoachesResponse>(canManage ? '/api/academy/coaches' : null);
  const { mutate: mutateKeys } = useSWRConfig();

  const [sheetOpen, setSheetOpen] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [addTo, setAddTo] = useState<{ id: string; name: string } | null>(null);
  const refresh = async () => {
    await Promise.all([
      mutate(),
      mutateKeys((key) => typeof key === 'string' && key.startsWith('/api/academy/members')),
    ]);
  };

  const coaches: CoachRef[] | null = useMemo(() => {
    if (canManage) return data ? data.coaches : null;
    const seen = new Map<string, CoachRef>();
    for (const m of members) {
      // Every coach a member names — a shared trainee names several.
      const names = memberCoachNames(m);
      memberCoachIds(m).forEach((id, i) => {
        if (!seen.has(id)) seen.set(id, { id, name: names[i] || '', avatarUrl: null, trainees: 0 });
      });
    }
    return [...seen.values()];
  }, [canManage, data, members]);

  const cards = useMemo(
    () => (coaches ? buildCoachCards(coaches, members) : []),
    [coaches, members],
  );

  const openCoach = (card: CoachCard) => {
    if (card.trainees.length > 0 && onOpenCoach) { onOpenCoach(card.id); return; }
    if (!canManage) return;
    // No trainees: the caseload would be empty, so open the coaches list — which is
    // also where a coach with nobody can be removed.
    setFocus(card.trainees.length > 0 ? card.id : null);
    setSheetOpen(true);
  };

  if (!coaches && error) return <LoadError onRetry={() => void mutate()} />;
  if (!coaches) {
    return (
      <div className="space-y-2.5" aria-busy>
        {[0, 1, 2].map((i) => <div key={i} className="h-[118px] animate-pulse rounded-card bg-card/60" />)}
      </div>
    );
  }

  return (
    <div className="space-y-2.5" dir="rtl">
      {cards.length === 0 && (
        <div className="rounded-card bg-card px-4 py-5 text-center text-sm text-ink-500">
          {canManage ? t('emptyManager') : t('emptyViewer')}
        </div>
      )}

      {cards.map((card, i) => {
        const taken = card.trainees.length;
        return (
          <div key={card.id} className="rounded-card bg-card p-3">
            <button
              type="button"
              onClick={() => openCoach(card)}
              className="flex min-h-[44px] w-full items-center gap-2.5 text-start"
              aria-label={t('coachAria', { name: card.name, count: taken })}
            >
              {card.avatarUrl ? (
                <SizedImg src={card.avatarUrl} px={36} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
              ) : (
                <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-extrabold text-white', COACH_TINTS[i % COACH_TINTS.length])}>
                  {initialsOf(card.name)}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-extrabold text-ink-900" dir="auto">{card.name}</span>
                <SummaryLine card={card} />
              </span>
              <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
            </button>

            {taken > 0 && (
              <div className="mt-1 flex min-h-[32px] items-center ps-2">
                {card.trainees.slice(0, FACES).map((m) => (
                  <button
                    key={m.athleteId}
                    type="button"
                    onClick={() => onSelectMember(m)}
                    aria-label={m.name}
                    className="-ms-2 grid h-11 w-8 place-items-center first:ms-0"
                  >
                    <Face name={m.name} url={m.avatarUrl} />
                  </button>
                ))}
                {taken > FACES && (
                  <span className="-ms-1 grid h-11 place-items-center px-1 text-xs font-bold text-ink-400">
                    +<bdi dir="ltr">{taken - FACES}</bdi>
                  </span>
                )}
              </div>
            )}

            {canManage && (
              <button
                type="button"
                onClick={() => setAddTo({ id: card.id, name: card.name })}
                className="mt-2 flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-page text-[13px] font-extrabold text-brand-600 active:bg-page/60"
              >
                <Plus className="h-4 w-4" /> {t('addTrainee')}
              </button>
            )}
          </div>
        );
      })}

      {canManage && (
        <button
          type="button"
          onClick={() => { setFocus(null); setSheetOpen(true); }}
          className="flex h-[58px] w-full items-center justify-center gap-2 rounded-card border-2 border-dashed border-ink-300 text-sm font-extrabold text-brand-600 active:bg-card/60"
        >
          <UserPlus className="h-5 w-5" />
          {t('newCoach')}
        </button>
      )}

      {canManage && (
        <AddTraineesToCoachSheet
          coach={addTo}
          onOpenChange={(o) => { if (!o) setAddTo(null); }}
          members={members}
          onDone={refresh}
        />
      )}

      {canManage && (
        <CoachesSheet
          open={sheetOpen}
          onOpenChange={(o) => { setSheetOpen(o); if (!o) { setFocus(null); void mutate(); } }}
          members={members}
          onSelectMember={onSelectMember}
          focusCoach={focus}
        />
      )}
    </div>
  );
}
