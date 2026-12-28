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
import { trackFromFormOn, type TrackRow } from '@/lib/academy/track-rule';
import { countByTrack, type TrackSplit } from '@/lib/academy/track-split';
import { errorCode } from '@/lib/errors/swallowed';
import { readAllRows } from '@/lib/supabase/paginate';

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
  /** `trainees` by track (`academy_track_from_form`). Absent = the switch is off, or it was not read. */
  tracks?: TrackSplit;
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

    type Row = { id: string; role: string | null; extra_roles: string[] | null; is_academy: boolean | null; approved: boolean | null; status: string | null; academy_coach_id: string | null };
    type CardRow = { id: string; name: string; source: string | null; athlete_id: string | null; archived_at: string | null; created_at: string };
    type EventRow = { candidate_id: string; stage: string; occurred_at: string };
    const [athletesRes, candidatesRes, eventsRes, registrationOpen] = await Promise.all([
      readAllRows<Row>((from, to) => supabase.from('athletes').select('id, role, extra_roles, is_academy, approved, status, academy_coach_id').eq('coach_id', COACH_ID).order('id').range(from, to)),
      readAllRows<CardRow>((from, to) => supabase.from('academy_candidates').select('id, name, source, athlete_id, archived_at, created_at').order('id').range(from, to)),
      readAllRows<EventRow>((from, to) => supabase.from('academy_candidate_events').select('candidate_id, stage, occurred_at').order('id').range(from, to)),
      isRegistrationOpen(supabase),
    ]);

    // "0 trainees" would be a wrong answer, so the card fails and can be tried again.
    if (athletesRes.error) throw athletesRes.error;
    const rows = athletesRes.data || [];
    const academy = rows.filter(isRosterTrainee);
    // Every coach of a shared trainee; "unpaired" = no coach at all.
    const coachMap = await coachIdsByTrainee(supabase, undefined, academy, { orThrow: true });
    const trainees = academy.map((a) => ({ ...a, academy_coach_ids: coachesOf(coachMap, a.id) }));

    const funnelError = [candidatesRes.error, eventsRes.error].find((e) => e && !isMissingTable(e));
    if (funnelError) console.error('Academy summary: funnel not read:', errorCode(funnelError));
    const candidates: CandidateRow[] = (candidatesRes.error ? [] : candidatesRes.data || []).map((c) => ({
      id: c.id, name: c.name, source: c.source ?? null, athleteId: c.athlete_id, archivedAt: c.archived_at, createdAt: c.created_at,
    }));
    const events: CandidateEvent[] = (eventsRes.error ? [] : eventsRes.data || []).map((e) => ({
      candidateId: e.candidate_id, stage: e.stage, occurredAt: e.occurred_at,
    }));
    const inFunnel = funnelError ? null : candidates.length ? buildFunnel({ candidates, events, now: new Date().toISOString() }).live : 0;

    // A read of its own: without it the card is as before.
    let tracks: TrackSplit | undefined;
    if (await trackFromFormOn(supabase)) {
      const read = await supabase.from('athletes').select('id, is_academy, academy_track, academy_intake, is_youth, role, extra_roles').eq('coach_id', COACH_ID).eq('is_academy', true);
      const ids = new Set(academy.map((a) => a.id));
      if (read.error) console.error('Academy summary: tracks not read:', errorCode(read.error));
      else tracks = countByTrack(((read.data || []) as Array<TrackRow & { id: string }>).filter((r) => ids.has(r.id)));
    }

    const summary: AcademySummary = {
      trainees: trainees.length,
      coaches: academyCoachIds(rows, trainees).size,
      unpaired: trainees.filter((t) => t.academy_coach_ids.length === 0).length,
      inFunnel,
      registrationOpen,
      ...(tracks ? { tracks } : {}),
    };
    return NextResponse.json(summary);
  } catch (error) {
    console.error('Academy summary error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the academy summary' }, { status: 500 });
  }
}
