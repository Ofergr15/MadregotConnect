// A request to delete an account is a line of the staff's report list: for the admins only, and its author is never told
// "your report was handled". The real /api/feedback on an in-memory database. FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const COLUMNS = [
  'id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'message', 'category', 'status', 'priority', 'admin_notes', 'sort_order',
  'created_at', 'context', 'resolved_at', 'fixed_in_version', 'fix_branch', 'fix_commit', 'triaged_by', 'triaged_at', 'triage_note', 'duplicate_of',
  'verified_at', 'archived_at', 'source', 'detector', 'evidence', 'affected_count', 'signal_strength', 'first_seen_version', 'finding_key', 'ticket_no', 'image_url',
];
const schema: Record<string, string[]> = { feedback: [...COLUMNS], scheduled_notifications: ['id', 'kind', 'url', 'status', 'title_he', 'body_he', 'body_en', 'audience_type', 'audience_id', 'schedule_type', 'last_sent_at', 'sent_count'] };
let db = createMemoryDb({ schema });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), requireStaff: async () => null, requireStaffCaller: async () => ({ denied: null, caller }), resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
const { notifyAthlete } = vi.hoisted(() => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete }));
const { GET, PATCH } = await import('@/app/api/feedback/route');

const get = async (q = '') => (await GET(new Request(`http://x/api/feedback${q}`))).json();
const ids = async () => ((await get()).feedback as Array<{ id: string }>).map((f) => f.id).sort();
const ADMIN = { role: 'admin', roles: ['admin'] };
const OTHERS: Array<[string, Record<string, unknown>]> = [
  ['a coach', { role: 'coach', roles: ['coach'] }], ['an academy coach', { role: 'academy_coach', roles: ['academy_coach'] }],
  ['somebody with no role', {}],
];

beforeEach(() => {
  schema.feedback = [...COLUMNS];
  db = createMemoryDb({ schema });
  notifyAthlete.mockReset(); caller = ADMIN;
  const row = { athlete_id: 'm1', status: 'new', created_at: '2026-12-26T10:00:00Z', message: 'fixture' };
  db.tables.feedback.push(
    { ...row, id: 'bug', category: 'bug_report', context: { kind: 'screen' } },
    { ...row, id: 'plain', category: null, context: null },
    { ...row, id: 'delete', category: 'account', context: { kind: 'delete-account' }, image_url: 'data:image/png;base64,xx' },
    { ...row, id: 'delete-old', category: 'account', context: null },
    { ...row, id: 'delete-kind', category: 'general', context: { kind: 'delete-account' } },
  );
});

describe('who sees it', () => {
  it.each([['an admin', ADMIN], ['an admin by an extra role', { role: 'coach', roles: ['coach', 'admin'] }], ['the super user', { role: 'runner', isSuperUser: true }]])('%s: all of them', async (_who, as) => {
    caller = as;
    expect(await ids()).toEqual(['bug', 'delete', 'delete-kind', 'delete-old', 'plain']);
    expect(await get('?count=1')).toEqual({ total: 5, new: 5 });
  });

  it.each(OTHERS)('%s: the list, its counts and the picture without them', async (_who, as) => {
    caller = as;
    expect(await ids()).toEqual(['bug', 'plain']);
    const { total } = await get('?count=1');
    expect(total).toBe(3); // the counts go by the category every such line is written with
    expect(await get('?image=delete')).toEqual({ image_url: null });
  });

  it('a database without the context column: still not for a coach', async () => {
    schema.feedback = COLUMNS.filter((c) => c !== 'context');
    caller = { role: 'coach', roles: ['coach'] };
    expect(await ids()).not.toContain('delete');
    expect(await ids()).not.toContain('delete-old');
  });
});

describe('closing it', () => {
  const done = (id: string) => PATCH(new Request('http://x/api/feedback', { method: 'PATCH', body: JSON.stringify({ id, status: 'done' }) }));
  it.each(['delete', 'delete-old', 'delete-kind'])('%s: closed, and nobody is told', async (id) => {
    expect((await done(id)).status).toBe(200);
    expect(db.tables.feedback.find((f) => f.id === id)?.status).toBe('done');
    expect(notifyAthlete).not.toHaveBeenCalled();
  });
  it('a report: its author is told, as before', async () => {
    db.tables.scheduled_notifications = [];
    await done('bug');
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
  });
});
