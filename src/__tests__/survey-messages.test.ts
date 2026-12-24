import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';

/**
 * lib/survey-messages holds the code the survey API answers while migration 164 (anonymous polls)
 * is missing, and the Hebrew line the publish screen shows for it. The two sides only meet through
 * this module, so the tests cover the values and the API answer that carries them.
 */
const h = vi.hoisted(() => ({
  error: null as { code?: string; message?: string } | null,
  reads: [] as string[],
  created: [] as Record<string, unknown>[],
  out: { sent: 0 } as { sent: number; notReached?: number; joined?: boolean },
}));

vi.mock('@/lib/access/publish-gate', () => ({
  publishGate: async () => ({ denied: null, user: { email: 'coach@example.com', athleteId: 'coach-1', name: 'Coach' } }),
}));
vi.mock('@/lib/week-setup/server', () => ({ logWeek: async () => {} }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => ({
      select: (cols: string) => ({
        limit: async () => { h.reads.push(`${table}.${cols}`); return { data: [], error: h.error }; },
      }),
    }),
  }),
}));
vi.mock('@/lib/surveys', async (orig) => ({
  ...(await orig<object>()),
  createAndSendSurvey: async (input: Record<string, unknown>) => { h.created.push(input); return { survey: { id: 's1' }, ...h.out }; },
  scheduleSurveyReminders: async () => 0,
}));

import * as messages from '@/lib/survey-messages';
import { MIGRATION_161, MIGRATION_TEXT } from '@/lib/publish/pin';
import * as surveys from '@/lib/surveys';
import { POST } from '@/app/api/admin/surveys/route';

const { MIGRATION_164, MIGRATION_164_TEXT } = messages;

const publish = (extra: Record<string, unknown> = {}) => POST(new Request('http://x/api/admin/surveys', {
  method: 'POST',
  body: JSON.stringify({ question_he: 'מתי רצים?', options_he: ['בוקר', 'ערב'], push: false, ...extra }),
}));

beforeEach(() => { h.error = null; h.reads = []; h.created = []; h.out = { sent: 0 }; });

describe('survey-messages', () => {
  it('names migration 164 in the code and in the Hebrew text', () => {
    expect(MIGRATION_164).toBe('migration-164');
    expect(MIGRATION_164_TEXT).toBe('סקר אנונימי צריך מיגרציה 164');
  });

  it('is not mistaken for the pin / multi-answer refusal (161)', () => {
    expect(MIGRATION_164).not.toBe(MIGRATION_161);
    expect(MIGRATION_164_TEXT).not.toBe(MIGRATION_TEXT);
  });

  it('is the same code lib/surveys hands the API', () => {
    expect(surveys.MIGRATION_164).toBe(MIGRATION_164);
  });

  it('imports nothing, so the client screen never pulls in the server module', () => {
    expect(readFileSync('src/lib/survey-messages.ts', 'utf8')).not.toMatch(/^\s*import\b|\bfrom\s+['"]|\brequire\(/m);
  });
});

describe('POST /api/admin/surveys says how many were not reached', () => {
  it('adds the number, zero too, and no names', async () => {
    for (const notReached of [3, 0]) {
      h.out = { sent: 5, notReached };
      const answer = await (await publish({ push: true, audience_type: 'group', audience_id: 'g1' })).json();
      expect(answer).toMatchObject({ survey: { id: 's1' }, sent: 5, notReached });
    }
  });

  it('is absent when it is not known, and the answer is as before', async () => {
    const answer = await (await publish()).json();
    expect(Object.keys(answer).sort()).toEqual(['feedItemId', 'joinedAt', 'reminders', 'sent', 'survey', 'visibleTo']);
  });
});

describe('POST /api/admin/surveys with an anonymous poll', () => {
  it.each([
    ['Postgres', { code: '42703', message: 'column surveys.anonymous does not exist' }],
    ['PostgREST', { code: 'PGRST204', message: "Could not find the 'anonymous' column" }],
  ])('answers 409 with the code when %s lacks the column, and creates nothing', async (_db, error) => {
    h.error = error;
    const res = await publish({ anonymous: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: MIGRATION_164 });
    expect(h.created).toEqual([]);
  });

  it('publishes it once the column is there', async () => {
    const res = await publish({ anonymous: true });
    expect(res.status).toBe(200);
    expect(h.reads).toContain('surveys.anonymous');
    expect(h.created).toMatchObject([{ anonymous: true }]);
  });

  it.each([[undefined], [false], ['true'], [1]])('anonymous: %j is a named poll and never needs 164', async (anonymous) => {
    h.error = { code: '42703', message: 'column surveys.anonymous does not exist' };
    const res = await publish({ anonymous });
    expect(res.status).toBe(200);
    expect(h.reads).not.toContain('surveys.anonymous');
    expect(h.created).toMatchObject([{ anonymous: false }]);
  });

  it('does not blame the migration for another database error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.error = { code: '57014', message: 'canceling statement due to statement timeout' };
    const res = await publish({ anonymous: true });
    log.mockRestore();
    expect(res.status).toBe(500);
    expect((await res.json()).error).not.toBe(MIGRATION_164);
    expect(h.created).toEqual([]);
  });
});
