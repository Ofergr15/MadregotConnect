import { describe, expect, it } from 'vitest';
import { FEED_SELECT, projectFeedItem } from '@/lib/feed/project';

/**
 * X3 (13.12): feed items carry `author.isStaff`, so the youth app can label a coach's run or post
 * "מאמן" as it already does announcements. From the author's roles (primary or extra); an
 * authorless announcement is staff. Additive: nothing else on the author changes.
 */

const ctx = { viewerAthleteId: 'viewer', viewerIsStaff: false, likedItemIds: new Set<string>() };
const row = (type: string, author: Record<string, unknown> | null, authorId: string | null = author ? 'a1' : null) => ({
  id: 'f1', type, author_athlete_id: authorId, body: null, payload: {}, occurred_at: '2026-12-13T06:00:00Z',
  like_count: 0, comment_count: 0, athletes: author,
});

describe('feed author.isStaff', () => {
  it('a coach (primary role) is staff', () => {
    const item = projectFeedItem(row('post', { id: 'a1', name: 'Kobi', avatar_url: null, role: 'coach', extra_roles: [] }), ctx);
    expect(item.author).toEqual({ athleteId: 'a1', name: 'Kobi', avatarUrl: null, groupName: null, isStaff: true });
  });

  it('a runner with an extra staff role is staff; a plain runner, a core runner and a u21 are not', () => {
    const p = (role: string, extra: unknown) => projectFeedItem(row('activity', { id: 'a1', name: 'x', avatar_url: null, role, extra_roles: extra }), ctx).author.isStaff;
    expect(p('runner', ['academy_coach'])).toBe(true);
    expect(p('runner', ['admin'])).toBe(true);
    expect(p('runner', [])).toBe(false);
    expect(p('core_runner', null)).toBe(false);
    expect(p('u21', null)).toBe(false);
  });

  it('no role on the embed (an old select) reads as not staff', () => {
    expect(projectFeedItem(row('activity', { id: 'a1', name: 'x', avatar_url: null }), ctx).author.isStaff).toBe(false);
  });

  it('an authorless announcement is staff; an authorless non-announcement is not', () => {
    expect(projectFeedItem(row('announcement', null), ctx).author.isStaff).toBe(true);
    expect(projectFeedItem(row('achievement', null), ctx).author.isStaff).toBe(false);
  });

  it('FEED_SELECT reads role and extra_roles on the author embed', () => {
    expect(FEED_SELECT).toMatch(/athletes \( id, name, avatar_url, role, extra_roles, groups!group_id\(name \) \)/);
  });
});
