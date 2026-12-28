// My answers that could not be read came back as "none", and the next tap on one took it off.
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';

const S = uid(), A = uid();
let db: ReturnType<typeof createMemoryDb>, broken: boolean, others: boolean;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: A, isStaff: true, isSuperUser: false } }) }));
const { GET } = await import('@/app/api/surveys/[id]/route');

beforeEach(() => {
  broken = others = false;
  db = createMemoryDb({
    schema: Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)])),
    fail: (q) => (q.table === 'survey_responses' && (broken || (others && !!q.columns?.includes('created_at'))) ? { message: 'timeout' } : null),
  });
  for (const [table, rows] of Object.entries({
    surveys: [{ id: S, question_he: 'q', options_he: ['a', 'b'], audience_type: 'all' }],
    survey_responses: [{ id: uid(), survey_id: S, athlete_id: A, option_index: 1, created_at: '2026-12-01T00:00:00Z' }],
    athletes: [{ id: A, name: 'Synthetic', status: 'active' }],
  })) db.tables[table].push(...rows);
});
const ask = () => GET(new NextRequest(`http://x/api/surveys/${S}?athleteId=${A}`), { params: Promise.resolve({ id: S }) });
it('read: my answer', async () => { expect(await (await ask()).json()).toMatchObject({ myResponses: [1] }); });
it('not read: an error, not "no answers"', async () => { broken = true; expect((await ask()).status).toBe(500); });
it('what everybody answered was not read: no results, not 0 for each option, and my answer stays', async () => { others = true; expect(await (await ask()).json()).toMatchObject({ myResponses: [1], results: null }); });
