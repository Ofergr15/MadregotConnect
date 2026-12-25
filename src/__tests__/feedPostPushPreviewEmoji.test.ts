import { describe, expect, it, vi } from 'vitest';

/**
 * The new-post push preview (POST /api/feed/posts) is cut at 80 characters. It was cut with
 * String.slice, which counts UTF-16 units: an emoji sitting on the 80th unit lost its second
 * half and the lock screen drew a "?" box. Cut by code points (Array.from) it never splits.
 */
const pushes: Array<{ preview: string }> = [];

vi.mock('@/lib/supabase/server', () => {
  const builder = {
    insert: () => builder,
    select: () => builder,
    single: async () => ({ data: { id: 'p1', type: 'post', body: 'x', author_athlete_id: 'a1', created_at: '2026-12-13T08:00:00Z', occurred_at: '2026-12-13T08:00:00Z' }, error: null }),
  };
  const db = { from: () => builder, storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: '' } }) }) } };
  return { createServerClient: () => db, createServerClientWithAuth: () => db };
});
vi.mock('@/lib/feed/notify', () => ({ notifyMentions: vi.fn() }));
// Who may see the post is its own rule (feedNewPostPushGate.test.ts); here everyone may.
vi.mock('@/lib/feed/author-gate', () => ({ recipientsWhoMaySee: async (_db: unknown, _item: string, ids: string[]) => ids }));
vi.mock('@/lib/feed/project', () => ({ FEED_SELECT: '*', projectFeedItem: (r: unknown) => r }));
vi.mock('@/lib/push', () => ({
  resolveAudience: async () => [{ athlete_id: 'b2', endpoint: 'e' }],
  sendPushLocalized: async (_subs: unknown, build: (l: string) => unknown) => { build('he'); return { sent: 1 }; },
}));
vi.mock('@/lib/notifications/copy', () => ({
  feedPostCopy: (_l: string, p: { name: string; preview: string }) => { pushes.push({ preview: p.preview }); return { title: p.name, body: p.preview }; },
}));
const user = { athleteId: 'a1', name: 'A', email: 'a@x.io', isStaff: false, groupId: 'g1' };
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireAthlete: async () => ({ ok: true, user }),
}));

const { POST } = await import('@/app/api/feed/posts/route');
const { clipPreview } = await import('@/lib/feed/mentions');

async function post(body: string) {
  pushes.length = 0;
  const res = await POST(new Request('http://x/api/feed/posts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body }) }));
  expect(res.status).toBe(200);
  return pushes[0]?.preview;
}

/** True when the string holds a lone surrogate (half an emoji). */
const brokenSurrogate = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe('new-post push preview', () => {
  it('never cuts an emoji in half at the 80th character', async () => {
    const body = `${'a'.repeat(79)}🏃‍♂️ and then some more words`;
    const preview = await post(body);
    expect(brokenSurrogate(preview)).toBe(false);
    expect(preview.startsWith('a'.repeat(79) + '🏃')).toBe(true);
    expect(preview.endsWith('…')).toBe(true);
  });

  it('keeps a short body whole, emoji and all', async () => {
    expect(await post('Long run done 🔥🔥')).toBe('Long run done 🔥🔥');
  });

  it('counts 80 emoji as 80 characters, not 160', async () => {
    expect(await post('🔥'.repeat(80))).toBe('🔥'.repeat(80));
    expect(await post('🔥'.repeat(81))).toBe(`${'🔥'.repeat(80)}…`);
  });
});

describe('clipPreview', () => {
  it('cuts by code points', () => {
    expect(clipPreview('ab😀cd', 3)).toBe('ab😀…');
    expect(clipPreview('abc', 3)).toBe('abc');
  });
});
