import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Sentry WEB-6: the tick's per-person jobs ask once for the whole list, however long it is. */

const mail = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('@/lib/email', () => ({
  notifyJoinReminder: mail, notifyAcademyExistingForm: mail, notifyAcademyAccepted: mail, notifyAcademyMoveIn: mail,
}));
const push = vi.hoisted(() => vi.fn(async (o: { athleteId: string }) => ({ subscriptions: 1, delivered: 1, to: o.athleteId })));
vi.mock('@/lib/push', () => ({ notifyAthlete: push }));
vi.mock('@/lib/features/server', () => ({
  enablementRows: async () => [{ feature: 'ask_coach_unhandled', scope_type: 'club', scope_id: '*', enabled: true }],
  readEnablementRows: async () => ({ rows: [], failed: false }), // `ask_coach_close` is off
}));
vi.mock('@/lib/academy/thread', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/thread')>()), academyChannelId: (id: string) => `academy-${id}`,
}));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    queryChannels: async (f: { id: { $in: string[] } }) => f.id.$in.map((id) => ({
      id, state: { messages: [{ user: { id: id.replace('academy-', '') }, created_at: ASKED, text: 'hi' }] },
    })),
  }),
}));

// Nobody here has a coach: the pack leader is the one reminded.
vi.mock('@/lib/academy/trainee-coaches', async (orig) => ({ ...(await orig<object>()), coachIdsForWrite: async () => [] }));
vi.mock('@/lib/academy/thread-server', () => ({ academyManagerAthleteIds: async () => [] }));

import { runAskCoachLeaderReminders } from '@/lib/academy/ask-coach-unhandled-server';
import { eveningTag, reminderTag } from '@/lib/academy/ask-coach-unhandled';
import { runAcademyOnboardingReminders } from '@/lib/academy/onboarding-reminders';
import { COACH_ID } from '@/lib/constants';
import { runJoinReminders } from '@/lib/onboarding/join-reminder';
import { linkGroupRuns } from '@/lib/runs/together-cron';

const NOW = new Date('2026-12-18T08:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const ASKED = daysAgo(1);

type Row = Record<string, unknown>;

/** A filtering in-memory Supabase that counts the reads each table answered. */
function fakeDb(tables: Record<string, Row[]>, failing: string[] = []) {
  const reads: Record<string, number> = {};
  const upserts: Row[][] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const answer = () => {
      reads[table] = (reads[table] ?? 0) + 1;
      return failing.includes(table) ? { data: null, error: { message: 'down' } } : { data: rows, error: null };
    };
    const q = {
      select: () => q, order: () => q, or: () => q, range: () => q,
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
      in: (c: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[c])); return q; },
      is: (c: string, v: unknown) => { rows = rows.filter((r) => (r[c] ?? null) === v); return q; },
      not: (c: string, _op: string, v: unknown) => { rows = rows.filter((r) => (r[c] ?? null) !== v); return q; },
      gte: (c: string, v: string) => { rows = rows.filter((r) => String(r[c]) >= v); return q; },
      lte: (c: string, v: string) => { rows = rows.filter((r) => String(r[c]) <= v); return q; },
      maybeSingle: async () => { const a = answer(); return { data: a.data?.[0] ?? null, error: a.error }; },
      upsert: async (r: Row[]) => { upserts.push(r); return { error: null }; },
      then: (ok: (v: ReturnType<typeof answer>) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(answer).then(ok, no),
    };
    return q;
  };
  return { db: { from } as never, reads, upserts };
}

const fired = (tag: string): Row => ({ kind: 'training_before', status: 'sent', url: `#ledger:${tag}` });

/** The tick's own per-tag ledger over the same rows, recording what it was asked. */
function ledgerOver(rows: Row[]) {
  const asked: string[] = [];
  const marked: string[] = [];
  return {
    asked, marked,
    already: async (tag: string) => { asked.push(tag); return rows.some((r) => r.url === `#ledger:${tag}`); },
    claimFired: async (tag: string) => { marked.push(tag); return true; },
    releaseFired: async () => {},
    markFired: async () => {},
    sendOnce: async (tag: string, send: (started: () => void) => Promise<number>) => { marked.push(tag); return send(() => {}); },
  };
}

const N = 25;
const ids = Array.from({ length: N }, (_, i) => `a${i}`);

beforeEach(() => {
  mail.mockClear(); push.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('join reminders', () => {
  const tables = (approvedDaysAgo: number, ledger: Row[]) => ({
    signup_requests: ids.map((id) => ({ athlete_id: id, status: 'approved', approved_at: daysAgo(approvedDaysAgo) })),
    athletes: ids.map((id) => ({ id, email: `${id}@example.com`, status: 'invited', last_seen_at: null, invite_token: `t-${id}`, group_id: null })),
    scheduled_notifications: ledger,
  });

  it('one ledger read when everyone was already reminded', async () => {
    const rows = ids.map((id) => fired(`joinReminder:${id}`));
    const { db, reads } = fakeDb(tables(3, rows));
    const l = ledgerOver(rows);
    expect(await runJoinReminders(db, NOW, l)).toBe(0);
    expect(reads.scheduled_notifications).toBe(1);
    expect(l.asked).toEqual([]);
    expect(mail).not.toHaveBeenCalled();
  });

  it('day 5: the second goes only to whoever did not have it', async () => {
    const rows = [...ids.map((id) => fired(`joinReminder:${id}`)), ...ids.slice(1).map((id) => fired(`joinReminder2:${id}`))];
    const l = ledgerOver(rows);
    expect(await runJoinReminders(fakeDb(tables(6, rows)).db, NOW, l)).toBe(1);
    expect(l.marked).toEqual(['joinReminder2:a0']);
  });

  it('a failed batched read never mails twice: each tag is still asked', async () => {
    const rows = ids.map((id) => fired(`joinReminder:${id}`));
    const l = ledgerOver(rows);
    expect(await runJoinReminders(fakeDb(tables(3, rows), ['scheduled_notifications']).db, NOW, l)).toBe(0);
    expect(l.asked).toHaveLength(N);
    expect(mail).not.toHaveBeenCalled();
  });
});

describe('academy onboarding reminders', () => {
  it('one ledger read per list, and only the one not reminded is mailed', async () => {
    const rows = [...ids.slice(1).map((id) => fired(`academyFormReminder:c-${id}`)), ...ids.map((id) => fired(`academyInstallReminder:${id}`))];
    const { db, reads } = fakeDb({
      academy_candidates: [
        ...ids.map((id) => ({ id: `c-${id}`, name: id, email: `${id}@example.com`, athlete_id: null, invite_token: 't', intake: null, source: 'existing', invited_at: daysAgo(3) })),
        ...ids.map((id) => ({ id: `d-${id}`, name: id, email: `${id}@example.com`, athlete_id: id, source: 'new', accepted_at: daysAgo(3) })),
      ],
      athletes: ids.map((id) => ({ id, name: id, email: `${id}@example.com`, invite_token: 't', first_seen_at: null, is_academy: true })),
      scheduled_notifications: rows,
    });
    const l = ledgerOver(rows);
    expect(await runAcademyOnboardingReminders(db, NOW, l)).toEqual({ form: 1, install: 0 });
    expect(reads.scheduled_notifications).toBe(2);
    expect(l.asked).toEqual(['academyFormReminder:c-a0']);
    expect(l.marked).toEqual(['academyFormReminder:c-a0']);
  });
});

describe('ask-coach leader reminders', () => {
  it('one ledger read for every waiting question; only the new one is pushed', async () => {
    const EVENING = new Date('2026-12-18T18:00:00Z');
    const rows = ids.slice(1).map((id) => fired(reminderTag('leader', { athleteId: id, askedAt: ASKED })));
    const { db, reads } = fakeDb({
      athletes: ids.map((id) => ({ id, name: id, is_academy: true, group_id: 'p1', coach_id: COACH_ID })),
      pack_leaders: [{ pack_id: 'p1', athlete_id: 'leader' }],
      scheduled_notifications: rows,
    });
    const l = ledgerOver(rows);
    expect(await runAskCoachLeaderReminders(db, EVENING, l)).toBe(1);
    expect(push.mock.calls.map(([o]) => o.athleteId)).toEqual(['leader']);
    expect(reads.scheduled_notifications).toBe(1);
    expect(l.asked).toEqual([eveningTag('leader', '2026-12-18'), reminderTag('leader', { athleteId: 'a0', askedAt: ASKED })]);
  });
});

describe('linkGroupRuns', () => {
  const meetup = (id: string, date: string, host: string) => ({ id, date, start_time: '06:00', status: 'open', host_athlete_id: host, lat: null, lng: null });
  const run = (id: string, athlete: string, date: string) => ({ id, athlete_id: athlete, start_time: `${date}T06:05:00`, start_lat: null, start_lng: null });

  it('two reads for any number of meetups, and each links only its own people on its own day', async () => {
    const { db, reads, upserts } = fakeDb({
      run_meetups: [meetup('m1', '2026-12-17', 'h1'), meetup('m2', '2026-12-18', 'h1'), meetup('alone', '2026-12-18', 'h3')],
      run_meetup_requests: [
        { meetup_id: 'm1', athlete_id: 'x', status: 'accepted' },
        { meetup_id: 'm2', athlete_id: 'y', status: 'accepted' },
        { meetup_id: 'm2', athlete_id: 'x', status: 'pending' },
      ],
      athlete_activities: [
        run('h1-17', 'h1', '2026-12-17'), run('x-17', 'x', '2026-12-17'), run('y-17', 'y', '2026-12-17'),
        run('h1-18', 'h1', '2026-12-18'), run('x-18', 'x', '2026-12-18'), run('y-18', 'y', '2026-12-18'),
      ],
    });
    expect(await linkGroupRuns(db, '2026-12-18')).toBe(4);
    expect(upserts).toEqual([
      [{ meetup_id: 'm1', activity_id: 'h1-17', athlete_id: 'h1' }, { meetup_id: 'm1', activity_id: 'x-17', athlete_id: 'x' }],
      [{ meetup_id: 'm2', activity_id: 'h1-18', athlete_id: 'h1' }, { meetup_id: 'm2', activity_id: 'y-18', athlete_id: 'y' }],
    ]);
    expect(reads.run_meetup_requests).toBe(1);
    expect(reads.athlete_activities).toBe(1);
  });
});
