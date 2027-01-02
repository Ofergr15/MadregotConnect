import { createMemoryDb, type QueryLog } from './memory-db';
import { COACH_ID } from '@/lib/constants';

/** The tables POST /api/academy/members/bulk touches, with two coaches, a club runner and a trainee of both coaches. */
export function academyBulkDb(fail: (q: QueryLog & { payload: unknown }) => { message: string } | null) {
  const db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'role', 'extra_roles', 'status', 'approved', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_joined_on', 'academy_training_since'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason'],
      academy_slots: ['id', 'athlete_id', 'active_to'],
      academy_candidates: ['id', 'name', 'source', 'athlete_id', 'accepted_at', 'archived_at', 'created_at', 'email', 'phone', 'goal', 'invited_at'],
      academy_candidate_events: ['candidate_id', 'stage'],
      academy_characterizations: ['candidate_id'],
      academy_test_invitations: ['id', 'athlete_id', 'status', 'reminder_before_id', 'reminder_after_id', 'updated_at'],
      scheduled_notifications: ['id', 'status'],
      academy_bands: ['id', 'name', 'active', 'pace_profile'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      feature_enablement_audit: ['feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
    },
    fail,
  });
  const person = (o: Record<string, unknown>) => ({
    coach_id: COACH_ID, role: 'runner', extra_roles: null, status: 'active', approved: true, is_academy: false,
    academy_coach_id: null, academy_band_id: null, academy_joined_on: null, academy_training_since: null, ...o,
  });
  db.tables.athletes.push(
    person({ id: 'mgr', name: 'Manager' }),
    person({ id: 'dana', name: 'Dana', role: 'academy_coach' }), person({ id: 'guy', name: 'Guy', role: 'academy_coach' }),
    person({ id: 'plain', name: 'Plain' }),
    person({ id: 't1', name: 'Yoav', is_academy: true, academy_coach_id: 'dana', academy_joined_on: '2026-08-12' }),
  );
  db.tables.academy_trainee_coaches.push(
    { athlete_id: 't1', coach_id: 'dana', since: '2026-08-12' }, { athlete_id: 't1', coach_id: 'guy', since: '2026-09-01' },
  );
  db.tables.academy_coach_history.push({ id: 'h1', athlete_id: 't1', coach_id: 'dana', started_on: '2026-08-12', ended_on: null });
  db.tables.academy_slots.push({ id: 's1', athlete_id: 't1', active_to: null });
  return db;
}

export const bulkManager = { athleteId: 'mgr', role: 'runner', roles: ['academy_manager'], isStaff: true, isSuperUser: false, email: 'm' };
