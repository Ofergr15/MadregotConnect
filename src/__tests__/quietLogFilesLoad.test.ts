// The files of quietLogLines.test.ts that no other test loads by itself: each one loads, and a route has its handlers.
import { expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
// Loaded here once: on a busy machine it takes seconds, and they are not to come out of the first test's five.
await import('@/lib/photos/folder-meta');
const FILES: Record<string, () => Promise<object>> = {
  'athletes/runs': () => import('@/app/api/athletes/[id]/runs/route'),
  'athletes/badges': () => import('@/app/api/athletes/badges/route'),
  'photos/clusters': () => import('@/app/api/photos/clusters/route'),
  'photos/enroll-selfie': () => import('@/app/api/photos/enroll-selfie/route'),
  'photos/folder-meta': () => import('@/app/api/photos/folder-meta/route'),
  'photos/import': () => import('@/app/api/photos/import/route'),
  'photos/label': () => import('@/app/api/photos/label/route'),
  'photos/process': () => import('@/app/api/photos/process/route'),
  'photos/selfie-url': () => import('@/app/api/photos/selfie-url/route'),
  'photos/session': () => import('@/app/api/photos/session/route'),
  'activities/strength': () => import('@/app/api/activities/strength/route'),
  'day-session/remove': () => import('@/app/api/day-session/remove/route'),
  'events/answers': () => import('@/app/api/events/[id]/answers/route'),
  'events/resolve-map-link': () => import('@/app/api/events/resolve-map-link/route'),
  'packs/attendance/history': () => import('@/app/api/packs/[id]/attendance/history/route'),
  'quality-session/photos/approve': () => import('@/app/api/quality-session/photos/approve/route'),
  'quality-session/photos/import': () => import('@/app/api/quality-session/photos/import/route'),
  'admin/notifications/image': () => import('@/app/api/admin/notifications/image/route'),
  'admin/core-runners/preview': () => import('@/app/api/admin/core-runners/preview/route'),
  'admin/podium/receive': () => import('@/app/api/admin/podium/receive/route'),
  'admin/store/products': () => import('@/app/api/admin/store/products/route'),
  'admin/store/products/[id]': () => import('@/app/api/admin/store/products/[id]/route'),
  'admin/store/products/image': () => import('@/app/api/admin/store/products/image/route'),
  'race-live/config': () => import('@/app/api/race-live/[eventId]/config/route'),
};
it.each(Object.keys(FILES))('api/%s', async (name) => {
  const route = await FILES[name]();
  expect(Object.entries(route).some(([k, v]) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(k) && typeof v === 'function')).toBe(true);
});
it.each([
  ['add-coaches', () => import('@/lib/academy/add-coaches-server')], ['feed-levels', () => import('@/lib/academy/feed-levels')],
  ['last-words', () => import('@/lib/academy/last-words-server')], ['monitoring', () => import('@/lib/academy/monitoring-server')],
  ['pace-update-work', () => import('@/lib/academy/pace-update-work')], ['release-trainees', () => import('@/lib/academy/release-trainees')],
  ['moderation reporter', () => import('@/lib/moderation/reporter')],
  ['pack-moves', () => import('@/lib/groups/pack-moves')],
] as Array<[string, () => Promise<object>]>)('lib: %s', async (_name, load) => {
  expect(Object.keys(await load()).length).toBeGreaterThan(0);
});
