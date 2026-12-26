import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { feedbackAlertCopy } from '@/lib/notifications/copy';
import { feedbackReason } from '@/lib/notifications/catalog';

/**
 * POST /api/workout-feedback — screen 6's pain switch says "אם כן, Rina מקבלת התראה", so a
 * pain report reaches the trainee's OWN academy coaches (not only the club's staff), and a
 * re-save of the same answer alerts nobody a second time.
 */

const TRAINEE = uid();
const RINA = uid();
const OTHER = uid();
const HEAD = uid();

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: TRAINEE } }),
  requireStaffCaller: async () => ({ denied: null }),
}));
const notifyStaff = vi.fn(async (_o: unknown) => {});
const MANAGER = uid();
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: (o: unknown) => notifyStaff(o) }));
const notifyAthlete = vi.fn(async (_o: any) => {});
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: unknown) => notifyAthlete(o) }));
let coachesOf: string[] = [RINA];
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: async () => coachesOf }));

const { POST } = await import('@/app/api/workout-feedback/route');
const post = (body: Record<string, unknown>) => POST(new Request('http://x/api/workout-feedback', {
  method: 'POST', body: JSON.stringify({ athleteId: TRAINEE, activityId: 777, ...body }),
}));

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment'],
      athletes: ['id', 'name', 'avatar_url', 'is_academy', 'role', 'extra_roles', 'email', 'status', 'is_super_user'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id'],
    },
    defaults: { workout_feedback: () => ({ id: uid() }) },
  });
  db.tables.athletes.push({ id: TRAINEE, name: 'Dana', avatar_url: null, email: 'dana@x.com', is_academy: true, role: 'runner' });
  db.tables.athletes.push({ id: HEAD, name: 'Ofer', avatar_url: null, email: SUPER_USER_EMAIL });
  db.tables.athletes.push({ id: MANAGER, name: 'Eldar', role: 'academy_coach', extra_roles: ['academy_manager'] });
  db.tables.athlete_activities.push({ id: uid(), athlete_id: TRAINEE, garmin_activity_id: 777 });
  db.tables.athlete_activities.push({ id: uid(), athlete_id: OTHER, garmin_activity_id: 888 });
  notifyStaff.mockClear();
  notifyAthlete.mockClear();
  coachesOf = [RINA];
});

describe('a pain report', () => {
  it('reaches the trainee\'s own coach and the academy manager as well as staff', async () => {
    expect((await post({ feel: 2, difficulty: 6, pain: true })).status).toBe(200);
    expect(notifyStaff).toHaveBeenCalledTimes(1);
    expect(notifyAthlete.mock.calls.map((c) => c[0].athleteId).sort()).toEqual([RINA, MANAGER].sort());
    expect(notifyAthlete.mock.calls[0][0]).toMatchObject({ kind: 'feedback_alert', category: 'coach' });
    expect(db.tables.workout_feedback).toHaveLength(1);
  });

  it('a trainee with no coach: the academy managers get it, and the answer says so (issue 8)', async () => {
    coachesOf = [];
    const res = await post({ feel: 2, difficulty: 6, pain: true });
    expect(await res.json()).toMatchObject({ success: true, painTo: 'managers', noCoach: true });
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(notifyAthlete.mock.calls[0][0]).toMatchObject({ athleteId: MANAGER, kind: 'feedback_alert' });
  });

  it('is sent once: saving the same answer again alerts nobody', async () => {
    await post({ feel: 2, pain: true });
    await post({ feel: 3, pain: true });
    expect(notifyStaff).toHaveBeenCalledTimes(1);
    expect(notifyAthlete).toHaveBeenCalledTimes(2);
    expect(db.tables.workout_feedback).toHaveLength(1);
    expect(db.tables.workout_feedback[0].feel).toBe(3);
  });

  it('a club runner asking for a reply reaches the club coach — not the QA fixture', async () => {
    const YAIR = uid();
    const club = db.tables.athletes.find((a) => a.id === TRAINEE)!;
    club.is_academy = false;
    db.tables.athletes.push(
      { id: YAIR, name: 'Yair', role: 'coach', email: 'strava_1@strava.madregot.local', status: 'active' },
      { id: uid(), name: 'Test Coach', role: 'coach', email: 'test-coach@madregot.local', status: 'active' },
    );
    expect((await post({ feel: 3, wantsFeedback: true })).status).toBe(200);
    expect(notifyStaff).toHaveBeenCalledTimes(1);
    expect(notifyAthlete.mock.calls.map((c) => c[0])).toEqual([
      expect.objectContaining({ athleteId: YAIR, kind: 'feedback_alert', url: `/dashboard/workout-feedback?feedback=${db.tables.workout_feedback[0].id}` }),
    ]);
    // The staff list too; the text says what it said (a name and the reason), never the id or the answer.
    const staff = notifyStaff.mock.calls[0][0] as { url: string; copy: (l: string) => { title: string; body: string } };
    expect(staff.url).toBe(`/dashboard/workout-feedback?feedback=${db.tables.workout_feedback[0].id}`);
    expect(staff.copy('he')).toEqual(feedbackAlertCopy('he', { athleteName: 'Dana', reason: feedbackReason('he', 'ask') }));
  });

  it('a feedback about no run names nothing: the list, as before', async () => {
    await post({ activityId: null, feel: 3, wantsFeedback: true });
    expect(notifyStaff.mock.calls[0][0]).toMatchObject({ url: '/dashboard/workout-feedback' });
  });

  it("an academy trainee's coaches keep the link to the conversation", async () => {
    await post({ feel: 3, wantsFeedback: true });
    expect(notifyAthlete.mock.calls.every((c) => c[0].url === `/dashboard/academy?tab=threads&thread=${TRAINEE}`)).toBe(true);
  });

  describe('the words: the row says pain; a locked phone has its own, behind push_neutral_text', () => {
    type Push = { url: string; copy: (l: string) => { title: string; body: string }; pushCopy?: (l: string) => { title: string; body: string } };
    const pushes = (f: { mock: { calls: unknown[][] } }) => f.mock.calls.map((c) => c[0] as Push);
    const PAIN = 'Dana: דיווח על כאב';

    it('a push that opens the answer: that it is a report, and that the tap opens it', async () => {
      const COACH = uid();
      db.tables.athletes.find((a) => a.id === TRAINEE)!.is_academy = false;
      db.tables.athletes.push({ id: COACH, name: 'Coach', role: 'coach', email: 'c@x.com', status: 'active' });
      await post({ feel: 2, pain: true });
      const all = [...pushes(notifyStaff), ...pushes(notifyAthlete)];
      expect(all).toHaveLength(2);
      for (const p of all) {
        expect(p.url).toBe(`/dashboard/workout-feedback?feedback=${db.tables.workout_feedback[0].id}`);
        expect(p.copy('he').body).toBe(PAIN);
        expect(p.pushCopy!('he')).toEqual({ title: '⚠️ משוב אימון', body: 'Dana: דיווח חדש, לחיצה פותחת אותו' });
        expect(p.pushCopy!('en').body).toBe('Dana: New report, tap to open');
      }
    });

    it('the conversation of a trainee, and a link that names no answer: where the details are', async () => {
      await post({ feel: 2, pain: true });
      const coaches = pushes(notifyAthlete);
      notifyStaff.mockClear();
      await post({ activityId: null, feel: 2, pain: true });
      for (const p of [...coaches, ...pushes(notifyStaff)]) {
        expect(p.copy('he').body).toBe(PAIN);
        expect(p.pushCopy!('he').body).toBe('Dana: דיווח חדש, הפרטים במסך ההתראות');
      }
      expect(coaches).toHaveLength(2);
    });
  });

  it('no pain, nothing to tell', async () => {
    await post({ feel: 3, difficulty: 5, pain: false });
    expect(notifyStaff).not.toHaveBeenCalled();
    expect(notifyAthlete).not.toHaveBeenCalled();
  });
});

describe('who hears about it (10-19: every alert had gone to the club account alone)', () => {
  it('the head coach is added to the staff alert, though his role is runner', async () => {
    await post({ feel: 2, pain: true });
    expect(notifyStaff.mock.calls[0][0]).toMatchObject({ kind: 'feedback_alert', extraRecipientIds: [HEAD] });
  });

  it('a request for feedback reaches the trainee\'s own coach too — and promises nothing about pain', async () => {
    const res = await post({ feel: 3, difficulty: 5, wantsFeedback: true });
    expect(notifyStaff).toHaveBeenCalledTimes(1);
    // Their coach, and the academy managers (feedback-recipients.ts) — each once.
    const told = notifyAthlete.mock.calls.map((c) => (c[0] as { athleteId: string; kind: string }));
    expect(told.map((x) => x.athleteId).sort()).toEqual([MANAGER, RINA].sort());
    expect(told.every((x) => x.kind === 'feedback_alert')).toBe(true);
    expect(await res.json()).toEqual({ success: true });
  });
});

describe('the staff alert says "pain" only to those who may see it', () => {
  it('a club coach on the routed list is taken off a trainee\'s pain, and still hears the request in it', async () => {
    const CLUB_COACH = uid();
    db.tables.athletes.push({ id: CLUB_COACH, name: 'Yair', role: 'coach' });
    await post({ feel: 2, pain: true, wantsFeedback: true });
    const calls = notifyStaff.mock.calls.map((c) => c[0] as { narrow: (ids: string[]) => Promise<string[]>; copy: (l: string) => { body: string } });
    expect(calls).toHaveLength(2);
    expect((await calls[0].narrow([HEAD, MANAGER, CLUB_COACH])).sort()).toEqual([HEAD, MANAGER].sort());
    expect(await calls[1].narrow([HEAD, MANAGER, CLUB_COACH])).toEqual([CLUB_COACH]);
    expect(JSON.stringify(calls[0].copy('he'))).toContain('כאב');
    expect(JSON.stringify(calls[1].copy('he'))).not.toContain('כאב');
  });
});

describe('what the route refuses', () => {
  it('a feel outside 0–4, a difficulty outside 1–10, a pain that is not a boolean — 400, nothing stored, nobody told', async () => {
    for (const bad of [{ feel: 9 }, { feel: -1 }, { feel: 2.5 }, { feel: 'x' }, { difficulty: 11 }, { difficulty: 0 }, { pain: 'yes' }, { wantsFeedback: 1 }]) {
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(db.tables.workout_feedback).toHaveLength(0);
    expect(notifyStaff).not.toHaveBeenCalled();
  });

  it('null and absent answers are fine', async () => {
    expect((await post({ feel: null, difficulty: null, pain: null })).status).toBe(200);
    expect((await post({ feel: 0, difficulty: 10 })).status).toBe(200);
  });

  it('another trainee\'s activity id: 404, no row on it, no pain alert to the caller\'s coach', async () => {
    expect((await post({ activityId: 888, pain: true })).status).toBe(404);
    expect((await post({ activityId: 999, feel: 3 })).status).toBe(404);
    expect(db.tables.workout_feedback).toHaveLength(0);
    expect(notifyStaff).not.toHaveBeenCalled();
    expect(notifyAthlete).not.toHaveBeenCalled();
  });
});
