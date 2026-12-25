import { NextResponse } from 'next/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { academyCoachIds } from '@/lib/academy/coaches';
import { coachIdsByTrainee, coachesOf } from '@/lib/academy/trainee-coaches';
import { buildFunnel, type CandidateEvent, type CandidateRow } from '@/lib/academy/funnel';
import { isRegistrationOpen } from '@/lib/academy/registration';
import { isRosterTrainee } from '@/lib/academy/report';

export const dynamic = 'force-dynamic';

export interface AcademySummary {
  trainees: number;
  coaches: number;
  /** Trainees nobody is responsible for. */
  unpaired: number;
  /** Candidates still on the way in (the funnel's live count). */
  /** null = the funnel could not be read. */
  inFunnel: number | null;
  registrationOpen: boolean;
}

/**
 * GET /api/academy/summary — the four numbers on the control room's academy card,
 * manager only. Light on purpose: /api/academy/members grades the whole week,
 * which is the academy screen's job and too much for a card on the admin home.
 * The same definitions as that screen, so the card and the overview agree:
 * trainees are approved academy members who are still in the club, coaches as in lib/academy/coaches.ts,
 * the funnel's live count from buildFunnel.
 */
export async function GET(request: Request) {
  try {
    const { denied } = await requireAcademyManager(request);
    if (denied) return denied;
    const supabase = createServerClient();

    const [athletesRes, candidatesRes, eventsRes, registrationOpen] = await Promise.all([
      Promise.resolve(supabase.from('athletes').select('id, role, extra_roles, is_academy, approved, status, academy_coach_id').eq('coach_id', COACH_ID)),
      Promise.resolve(supabase.from('academy_candidates').select('id, name, source, athlete_id, archived_at, created_at')),
      Promise.resolve(supabase.from('academy_candidate_events').select('candidate_id, stage, occurred_at')),
      isRegistrationOpen(supabase),
    ]);

    type Row = { id: string; role: string | null; extra_roles: string[] | null; is_academy: boolean | null; approved: boolean | null; status: string | null; academy_coach_id: string | null };
    // "0 trainees" would be a wrong answer, so the card fails and can be tried again.
    if (athletesRes.error) throw athletesRes.error;
    const rows = (athletesRes.data || []) as Row[];
    const academy = rows.filter(isRosterTrainee);
    // Every coach of a shared trainee; "unpaired" = no coach at all.
    const coachMap = await coachIdsByTrainee(supabase, undefined, academy, { orThrow: true });
    const trainees = academy.map((a) => ({ ...a, academy_coach_ids: coachesOf(coachMap, a.id) }));

    const funnelError = [candidatesRes.error, eventsRes.error].find((e) => e && !isMissingTable(e));
    if (funnelError) console.error('Academy summary: funnel not read:', funnelError);
    const candidates: CandidateRow[] = (candidatesRes.error ? [] : candidatesRes.data || []).map((c: any) => ({
      id: c.id, name: c.name, source: c.source ?? null, athleteId: c.athlete_id, archivedAt: c.archived_at, createdAt: c.created_at,
    }));
    const events: CandidateEvent[] = (eventsRes.error ? [] : eventsRes.data || []).map((e: any) => ({
      candidateId: e.candidate_id, stage: e.stage, occurredAt: e.occurred_at,
    }));
    const inFunnel = funnelError ? null : candidates.length ? buildFunnel({ candidates, events, now: new Date().toISOString() }).live : 0;

    const summary: AcademySummary = {
      trainees: trainees.length,
      coaches: academyCoachIds(rows, trainees).size,
      unpaired: trainees.filter((t) => t.academy_coach_ids.length === 0).length,
      inFunnel,
      registrationOpen,
    };
    return NextResponse.json(summary);
  } catch (error) {
    console.error('Academy summary error:', error);
    return NextResponse.json({ error: 'Failed to load the academy summary' }, { status: 500 });
  }
}
