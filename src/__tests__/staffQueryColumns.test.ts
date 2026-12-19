// Q-047: the staff screens read named columns, never a stored credential just to ask "is it
// set?", and never stop at PostgREST's silent 1000-row cap. FIXTURE data only.
import { readFileSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';

const FEEDBACK = [
  'id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'message', 'category', 'status', 'priority', 'admin_notes',
  'sort_order', 'created_at', 'context', 'resolved_at', 'fixed_in_version', 'fix_branch', 'fix_commit', 'triaged_by', 'triaged_at',
  'triage_note', 'duplicate_of', 'verified_at', 'archived_at', 'source', 'detector', 'evidence', 'affected_count', 'signal_strength',
  'first_seen_version', 'finding_key', 'ticket_no', 'image_url',
];
const schema: Record<string, string[]> = {
  feedback: [...FEEDBACK],
  workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'status', 'created_at'],
  surveys: ['id', 'question_he', 'question_en', 'options_he', 'options_en', 'audience_type', 'audience_id', 'created_by', 'created_at', 'closes_at', 'multi_answer', 'anonymous'],
  survey_responses: ['id', 'survey_id', 'athlete_id', 'option_index'],
};
const db = createMemoryDb({ schema, maxRows: 1000 });

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaff: async () => null }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'c@example.test' }) }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: { athleteId: 'coach', isStaff: true } }),
}));

const pad = (n: number) => String(n).padStart(5, '0');

beforeEach(() => {
  for (const t of Object.keys(db.tables)) db.tables[t] = [];
  db.log.length = 0;
  schema.feedback = [...FEEDBACK];
});

describe('selectKnownColumns', () => {
  const answer = (error: unknown) => vi.fn(async (cols: string) => (cols === '*' ? { data: ['all'], error: null } : { data: error ? null : ['named'], error }));
  it('reads the named columns, once', async () => {
    const read = answer(null);
    expect(await selectKnownColumns(read, 'id, name')).toEqual({ data: ['named'], error: null });
    expect(read.mock.calls).toEqual([['id, name']]);
  });
  it('a column whose migration is not applied yet falls back to *', async () => {
    const read = answer({ code: '42703', message: 'column surveys.anonymous does not exist' });
    expect((await selectKnownColumns(read, 'id, anonymous')).data).toEqual(['all']);
  });
  it('any other error is returned, not retried', async () => {
    const read = answer({ code: '57014', message: 'statement timeout' });
    expect((await selectKnownColumns(read, 'id')).error).toMatchObject({ code: '57014' });
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/feedback (staff list)', () => {
  const list = async () => (await import('@/app/api/feedback/route')).GET(new Request('http://x/api/feedback')).then((r) => r.json());
  beforeEach(() => {
    db.tables.feedback = [
      { id: 'f1', message: 'with a photo', created_at: '2026-12-02', image_url: 'data:image/jpeg;base64,BIG', ticket_no: 7 },
      { id: 'f2', message: 'without', created_at: '2026-12-01', image_url: '' },
    ];
  });
  it('says which reports carry a screenshot without ever reading one', async () => {
    const { feedback } = await list();
    expect(feedback.map((f: { id: string; has_image: boolean }) => [f.id, f.has_image])).toEqual([['f1', true], ['f2', false]]);
    expect(feedback[0]).toMatchObject({ message: 'with a photo', ticket_no: 7 });
    expect(feedback[0]).not.toHaveProperty('image_url');
    for (const q of db.log) expect(q.columns).not.toMatch(/\*|image_url/);
  });
  it('a database missing a later column still answers, and still drops the screenshot', async () => {
    schema.feedback = FEEDBACK.filter((c) => c !== 'finding_key');
    const { feedback } = await list();
    expect(feedback.map((f: { has_image: boolean }) => f.has_image)).toEqual([true, false]);
    expect(JSON.stringify(feedback)).not.toContain('base64');
  });
});

describe('past the 1000-row cap', () => {
  it('sent-days: a day whose deliveries all sit after row 1000 is still a sent day', async () => {
    const day = (from: number, n: number, date: string) => Array.from({ length: n }, (_, i) => ({
      id: pad(from + i), plan_id: 'p', athlete_id: `a${i}`, workout_date: date, status: 'success', created_at: '2026-12-06T08:00:00Z',
    }));
    db.tables.workout_deliveries = [...day(0, 1100, '2026-12-07'), ...day(1100, 30, '2026-12-09')];
    const { GET } = await import('@/app/api/plans/[planId]/sent-days/route');
    const { days } = await (await GET(new Request('http://x'), { params: Promise.resolve({ planId: 'p' }) })).json();
    expect(days['2026-12-07'].athletes).toBe(1100);
    expect(days['2026-12-09'].athletes).toBe(30);
  });
  it('surveys: every vote is counted', async () => {
    db.tables.surveys = ['s1', 's2'].map((id) => ({ id, options_he: ['כן', 'לא'], created_at: '2026-12-01' }));
    db.tables.survey_responses = Array.from({ length: 2400 }, (_, i) => ({
      id: pad(i), survey_id: i < 1200 ? 's1' : 's2', athlete_id: `a${i % 1200}`, option_index: i % 2,
    }));
    const { GET } = await import('@/app/api/admin/surveys/route');
    const { surveys } = await (await GET(new Request('http://x'))).json();
    expect(surveys.map((s: { counts: number[]; totalResponses: number }) => [s.counts, s.totalResponses])).toEqual([[[600, 600], 1200], [[600, 600], 1200]]);
  });
});

// ── Source guards: what a behaviour test can't see ───────────────────────────
const src = (f: string) => readFileSync(`src/${f}`, 'utf8');

describe('staff routes: source guards', () => {
  it.each([
    'app/api/athletes/route.ts', 'app/api/academy/feedback/route.ts', 'app/api/feedback/route.ts', 'app/api/admin/surveys/route.ts', 'app/api/admin/content/surveys/[id]/route.ts', 'app/api/dashboard/stats/route.ts',
    'app/api/plans/history/route.ts', 'app/api/plans/[planId]/matches/route.ts', 'app/api/plans/[planId]/clipboards/route.ts',
    'app/api/plans/training/route.ts', 'app/api/plans/nutrition/route.ts',
  ])('%s names its columns', (f) => {
    const code = src(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    expect(/\.select\(\s*(['"`]\*|\))/.test(code)).toBe(false);
  });
  // Its writes still return the one row they wrote, whole: publishAnnouncement takes it.
  it('the notifications list names its columns', () => {
    expect(/\.select\(\s*['"`]\*/.test(src('app/api/notifications/route.ts'))).toBe(false);
  });

  // These only ask "is a watch connected?". `has_garmin` / `has_strava` (migration 165) answer it.
  it.each([
    'lib/academy/data-feed.ts', 'lib/academy/book-server.ts', 'lib/academy/link-server.ts', 'lib/admin/entry-nudge.ts',
    'lib/onboarding/journey-load.ts', 'lib/onboarding/approval-sync.ts', 'app/api/admin/approve/route.ts',
    'app/api/admin/registrations/approve/route.ts', 'app/api/admin/users/route.ts', 'app/api/admin/athlete-source/route.ts',
    'app/api/admin/entry-queue/route.ts', 'app/api/admin/leads/route.ts', 'app/api/admin/data-check/route.ts',
    'app/api/admin/garmin-health/route.ts', 'app/api/admin/trainee-data-coverage/route.ts', 'app/api/admin/people/route.ts',
  ])('%s never selects a stored credential', (f) => {
    // A select list: a quoted string naming the column as its own item.
    const lists = [...src(f).matchAll(/'([^'\n]*\b(?:garmin|strava)_auth\b[^'\n]*)'/g)].map((m) => m[1]).filter((l) => l.includes(','));
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) {
      const raw = list.split(',').map((c) => c.trim()).filter((c) => c === 'garmin_auth' || c === 'strava_auth');
      expect(raw).toEqual([]);
    }
  });

  // A `.limit()` above 1000 is clamped in silence: it reads as "enough" and is not.
  it.each([
    'app/api/admin/overview/route.ts', 'app/api/admin/people/route.ts', 'app/api/admin/errors/route.ts', 'app/api/moderation/reports/route.ts',
    'app/api/plans/[planId]/sent-days/route.ts', 'lib/club-numbers/server.ts', 'lib/watch/changes.ts', 'lib/youth/messages-server.ts',
  ])('%s asks for no limit the server will not honour', (f) => {
    const code = src(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    for (const m of code.matchAll(/\.limit\((\d[\d_]*)\)/g)) expect(Number(m[1].replace(/_/g, ''))).toBeLessThanOrEqual(1000);
  });
});
