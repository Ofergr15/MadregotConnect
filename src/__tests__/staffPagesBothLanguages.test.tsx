// @vitest-environment happy-dom
// The staff pages whose words were written in the code: each opens in both languages with every message
// found, and in English nothing on the page itself is Hebrew. Synthetic people only.
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const h = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('next/navigation', () => ({ usePathname: () => '/x', useSearchParams: () => new URLSearchParams(window.location.search), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => {
    const hit = key ? Object.keys(h.data).find((k) => key.startsWith(k)) : undefined;
    return { data: hit ? h.data[hit] : undefined, error: undefined, isLoading: false, isStale: false, mutate: async () => {} };
  },
}));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => true, getViewMode: () => null }));
vi.mock('@/lib/quality-session/use-access', async (orig) => ({ ...(await orig<object>()), useQualitySessionAccessState: () => 'yes' }));
vi.mock('@/lib/nav-items', async (orig) => ({ ...(await orig<object>()), useNavIdentity: () => ({ isAdminAccount: true }) }));
vi.mock('@/components/FeedbackThread', () => ({ FeedbackThread: () => null }));
vi.mock('@/components/quality-session/SessionPhotos', () => ({ SessionPhotos: () => null }));

const HEBREW = /[\u0590-\u05ff]/;
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const day = (n: number) => ago(n).slice(0, 10);
const lap = (m: number, s: number, i: number) => ({ m, s, p: (s / m) * 1000, i });
const run = (id: string, name: string, pack: 0 | 1 | 2 | 3) => ({
  id, athleteId: `a-${id}`, name, pack, src: 'home', dup: false, start: '06:00', end: '07:10', dist: 12000, dur: 3900, pace: 325, repPace: 240, hr: null, route: null,
  laps: [[2000, 700], [1000, 240], [400, 150], [1000, 238], [400, 150], [1000, 236], [400, 150], [1000, 239], [2000, 720]],
});
const push = { nid: 'n1', kind: null, title: null, sentAt: ago(0), people: 2, tally: { sent: 4, accepted: 3, shown: 2, notShown: 1, waiting: 1, noDevice: 1, muted: 1, refused: 0 } };
const fb = (id: string, over: object) => ({
  id, athleteId: `a-${id}`, name: `Runner ${id}`, avatarUrl: null, squad: 'Group 2', activityId: null, activityName: null, activityType: null, distance: 10000, startTime: ago(1),
  difficulty: 7, feel: 3, pain: null, painDetail: null, wantsFeedback: null, comment: null, coachReply: null, coachReplyAt: null, createdAt: ago(1), messages: [], ...over,
});
const round = (state: string, audience: string) => ({
  id: 'r', title: 'Dec', state, sentAt: null, receivedAt: null, budget: 150, budgets: { a: 200 }, opensAt: ago(1), locksAt: ago(-5), audience, audienceIds: ['a'], expectedCount: 4, notifiedCount: 1, notifiedIds: ['a'],
});
const podium = (state: string, audience: string) => ({
  rounds: [round(state, audience), { ...round('upcoming', 'me'), id: 'r2' }], round: round(state, audience), canCredit: true, fillers: ['a'], core: ['a', 'b'],
  products: [{ id: 'p1', name: 'Gel', sku: 1, barcode: '1', dept: 'Gels', price: 10, sort: 1, checkedAt: ago(1) }, { id: 'p2', name: 'Bar', sku: 2, barcode: '2', dept: 'Bars', price: null, sort: 2 }],
  orders: [{ id: 'o', athleteId: 'a', items: { p1: 30 }, submittedAt: ago(0), approval: 'none', updatedAt: ago(0), updatedBy: 'b', deliveredAt: null }, { id: 'g', athleteId: null, label: 'Extras', items: {}, submittedAt: null, approval: 'none', updatedAt: ago(0) }],
  people: { a: { name: 'Dana', avatarUrl: null, isCore: true }, b: { name: 'Avi', avatarUrl: null, isStaff: true } },
});

const HUB = {
  today: day(0), members: 10, challenges: [], badges: { active: 2, awardedThisWeek: 1 }, events: [{ id: 'e', name: 'Race', date: day(-9) }], lastNotification: { title: 'N', sentAt: ago(1), reached: 4 }, latestNote: { title: 'V', date: day(1) },
  recent: (['message', 'photos', 'survey', 'cheer'] as const).map((kind) => ({ id: kind, kind, text: `Post ${kind}`, at: ago(1), likes: 2, comments: 1, answers: kind === 'survey' ? 3 : null, delivered: 4, emoji: '📣', photos: kind === 'photos' ? 6 : 0 })),
};
const setting = (feature: string, state: string) => ({ feature, state, generate_at: '18:00', display_days: 1, send_push: true, min_runs: 3 });
/** What the content screens read, with something in every part. */
const CONTENT: Record<string, unknown> = {
  '/api/auth/me': { role: 'admin', roles: ['admin'] },
  '/api/admin/content/drafts': { drafts: [{ id: 'd', kind: 'messages', title: 'Draft', byName: 'Dana', at: ago(0), payload: {} }], returned: [] },
  '/api/admin/content': HUB,
  '/api/admin/celebrations': { today: day(0), birthdayDays: 1, items: [
    { id: 'l1', source: 'feed', emoji: '🏅', label: '', title: 'Cheer', day: day(0), until: day(-1), active: true, likes: 2, auto: false },
    { id: 'l2', source: 'survey', emoji: '📝', label: '', title: 'Survey', day: day(1), until: day(0), active: true, likes: 0, auto: false, answers: 3 },
    { id: 'l3', source: 'scheduled', emoji: '⏰', label: '', title: 'Later', day: day(0), until: '', active: true, likes: 0, auto: false, at: ago(-1) }] },
  '/api/quality-session/photos/status': { status: { date: day(0), name: 'Folder', found: 7, published: 2, previews: [], workout: null, link: 'x', auto: false, checkedAt: ago(0), nextAt: null, publishedId: null } },
  '/api/quality-session/days': { today: { date: day(0), name: '', long: false, runs: 12, packs: [{ pack: 1, done: 4, top: { name: 'Dana', avatarUrl: null } }, { pack: 2, done: 8, top: null }] }, past: [{ date: day(3), name: '', long: true, runs: 9, packs: [] }] },
  '/api/admin/cheers/suggestions': { suggestions: [{ athleteId: 'a', name: 'Dana', detail: '10K', line: 'x' }, { athleteId: 'b', name: 'Avi', detail: '5K', line: 'x' }] },
  '/api/social/folders': { configured: true, made: [{ date: day(0), name: 'Made', link: 'x', manual: false, autoFeed: false, photos: 0, inFeed: false, createdAt: ago(0), found: 3 }],
    upcoming: [{ date: day(-1), name: 'Next', workout: null, kind: 'quality', tags: ['tag'], createsAt: `${day(-1)}T20:00`, enabled: true, source: 'plan' }, { date: day(-2), name: 'Race', workout: null, kind: 'race', tags: [], createsAt: `${day(-2)}T20:00`, enabled: false, source: 'race' }] },
  '/api/admin/stories/upcoming': { today: day(0), rows: [{ athleteId: 'a', name: 'Dana R', avatarUrl: null, period: day(0), bucket: 'week', status: 'ready', summary: '', publishAt: ago(-1) }] },
  '/api/admin/stories': { ready: true, paused: false, settings: [setting('birthday', 'all'), setting('weekly', 'self'), setting('annual', 'testers')], testers: [] },
};
const meetup = (id: string, days: number) => ({ id, host: { id: 'h', name: 'Dana L', avatarUrl: null, pack: 1, hasWhatsApp: true }, date: new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }), startTime: '06:30', location: 'Park', lat: null, lng: null, kind: 'quality',
  plannedPace: '5:00', distanceKm: 10, notes: null, audience: 'pack', pack: 1, going: [{ id: 'h', name: 'Dana L', avatarUrl: null, pack: 1 }, { id: 'g', name: 'Avi R', avatarUrl: null, pack: 2, hasWhatsApp: true }], isHost: false, joined: false, messageCount: 0 });
const RUNS = { '/api/runs/meetups': { meetups: [meetup('m1', 0), meetup('m2', 4)], today: meetup('x', 0).date, viewer: { id: 'v', name: 'Me', avatarUrl: null, pack: 1, pace: '5:00' }, spots: [] } };
const photoFolder = (id: string, date: string) => ({ id, name: date, title: null, date, count: 3, covers: [], videos: 2, videoCovers: [{ id: `v${id}`, ms: 9000, thumb: null }], kind: 'quality', tags: [] });
const PHOTOS = { '/api/photos/browse/folder': { folder: photoFolder('f1', '2026-01-06'), photos: ['a', 'b', 'c'].map((id) => ({ id, thumb: null, full: null })), videos: [{ id: 'v', ms: 9000, thumb: null }, { id: 'w', ms: 9000, thumb: null }] },
  '/api/photos/browse': { configured: true, folders: [photoFolder('f1', '2026-01-06'), { ...photoFolder('f2', '2026-01-04'), kind: 'race' }, photoFolder('f3', '2025-12-02')] } };
const product = (id: string, dept: string) => ({ id, sku: 1, barcode: '1', name: `Gel ${id}`, dept, url: 'x', imageUrl: null, price: 100, regularPrice: null, deal: null, hidden: false, checkedAt: null, sort: 1 });
const ORDER = { staff: true, forOthers: true, round: round('open', 'core'), products: [product('p1', 'BEET IT'), product('p2', 'Powerbar Bars')], budget: 150, expected: 4, target: { kind: 'me', id: 'a', name: 'Dana' },
  order: { id: 'o', items: { p1: 3 }, submittedAt: null as string | null, approval: 'none', updatedAt: ago(0), editedByClub: false }, people: [{ id: 'b', name: 'Avi', submitted: true, total: 30, budget: 150 }, { id: 'c', name: 'Noa', submitted: false, total: 0, budget: 150 }], groups: [{ id: 'g', label: 'Extras', submitted: false, total: 0, budget: 150 }] };
/** A page that reads its id from the address. */
const withId = (load: () => Promise<{ default: React.ComponentType<{ params: Promise<{ id: string }> }> }>) => async () => {
  const { default: Page } = await load();
  const params = Promise.resolve({ id: 'm1' });
  return { default: () => <Suspense fallback={null}><Page params={params} /></Suspense> };
};

/** `words`: what the page says about a list that is kept in Hebrew, in each language. */
const PAGES: Array<{ name: string; load: () => Promise<{ default: React.ComponentType }>; data: Record<string, unknown>; url?: string; tap?: string[]; words?: { he?: string[]; en?: string[] } }> = [
  { name: 'notification health', load: () => import('@/app/(app)/dashboard/push-health/page'),
    data: { '/api/admin/push-health': { ready: true, iosDevices: 5, rate: 66, tally: push.tally, byKind: [{ kind: 'zz', title: null, tally: push.tally, rate: 50 }, { kind: 'survey_reminder', title: '📝 תזכורת לסקר', tally: push.tally, rate: 50 }], recent: [push], silent: [{ athleteId: 'a', name: 'Dana', unshown: 3 }] } },
    words: { he: ['📝 תזכורת לסקר'], en: ['📝 Survey reminder'] } },
  { name: 'one notification', load: () => import('@/app/(app)/dashboard/push-health/page'), url: '?nid=n1',
    data: { '/api/admin/push-health': { ready: true, push: { ...push, title: 'Push' }, recipients: [{ athleteId: 'a', name: 'Dana', avatarUrl: null, device: 'אייפון', sentAt: ago(0), shownAt: ago(0), state: 'shown', error: null }] } },
    words: { he: ['אייפון ·'], en: ['iPhone ·'] } },
  { name: 'practice attendance', load: () => import('@/app/(app)/dashboard/practice-attendance/page'), tap: ['toMonth', 'monthNumbers'],
    data: { '/api/attendance/real': { today: day(0), sizes: { 1: 5, 2: 5, 3: 5, academy: 4, online: 1 }, people: { a: { id: 'a', name: 'Dana', avatarUrl: null, pack: 1, academy: false, active: true }, b: { id: 'b', name: 'Avi', avatarUrl: null, pack: null, academy: true, active: true } },
      days: [0, 2, 5, 9, 12, 16].map((n) => ({ date: day(n), held: n > 0, groups: n > 0 ? [['a', 'b']] : [], came: n > 0 ? ['a', 'b'] : [], said: ['a'] })) } } },
  { name: 'workout feedback', load: () => import('@/app/(app)/dashboard/workout-feedback/page'), tap: ['tabAnswered', '=All'],
    data: { '/api/workout-feedback': { items: [fb('1', { pain: true, painDetail: 'knee' }), fb('4', { athleteId: 'a-1', pain: true, painDetail: 'left knee' }), fb('2', { wantsFeedback: true }), fb('3', { coachReplyAt: ago(0), messages: [{ id: 'm', body: 'ok', createdAt: ago(0), fromStaff: true }] })], missing: [], counts: { total: 3, pain: 1, wantsFeedback: 1, withComment: 0, missing: 0, painHidden: true } } }, words: { he: ['ברך — 2 פעמים'], en: ['Knee: 2 times'] } },
  { name: 'permissions', load: () => import('@/app/(app)/dashboard/access/page'), tap: ['=Content', '=Log', '=Notifications'], words: { he: ['מפרסם בהודעות'], en: ['publishes in Messages', 'Store order', 'A new order in the club store', 'Madregot circle', 'Messages: Sees ← Publishes'] },
    data: { '/api/admin/notifications': { migrated: true, roles: [{ role: 'coach', people: 1 }], kinds: [{ kind: 'store_order', label: 'הזמנה בחנות', hint: 'הזמנה חדשה בחנות המועדון', roles: { coach: true }, recipients: [] }] },
      '/api/admin/roles': { people: [{ id: 'a', name: 'Dana', email: 'd@x', avatarUrl: null, roles: [] }] }, '/api/admin/access': { grants: { a: { content: { messages: 3 } } }, supers: [], log: [{ athleteId: 'a', name: 'Dana', byName: 'Avi', at: ago(0), kind: 'messages', from: 1, to: 3 }] } } },
  { name: 'pack stories', load: () => import('@/app/(app)/dashboard/pack-stories/page'), tap: ['makePicture', '=Numbers:', '=Done', '=Design:'],
    words: { en: ['Pack average pace', 'All the pack\'s running time', 'Detailed chart', 'The round logo', 'No logo', 'Edit Pack average pace'] },
    data: { '/api/pack-stories': { date: day(0), label: 'אימון שלישי · 1.1', routeCut: true, runs: [run('1', 'Dana L', 1), run('2', 'Avi R', 1)] } } },
  { name: 'the quality session', load: () => import('@/app/(app)/dashboard/quality-session/page'), url: `?date=${day(2)}`,
    data: { '/api/quality-session': { date: day(2), label: 'אימון שלישי · 1.1', workout: { name: '4 x 1k', special: true }, plan: {}, runs: [run('1', 'Dana L', 1), run('2', 'Avi R', 1)] } } },
  ...(['open', 'upcoming', 'locked', 'sent'] as const).flatMap((state) => (['core', 'people'] as const).map((audience) => (
    { name: `podium, ${state} to ${audience}`, load: () => import('@/app/(app)/dashboard/store/podium/admin/page'), tap: state === 'open' ? ['byProduct', 'catalog'] : [], data: { '/api/admin/podium/receive': { ordered: { p1: 3 }, received: { p1: 2 }, recorded: true, over: [], missingItems: 1, missingValue: 10, shares: {} }, '/api/admin/podium': podium(state, audience) } }))),
  { name: 'approving notifications', load: () => import('@/app/(app)/dashboard/notifications/approve/page'), tap: ['edit'],
    data: { '/api/notifications/approvals': { mode: 'quality', today: day(0), groups: [{ id: 'g', name: 'Group 1' }], days: [{ date: day(-2), dayOfWeek: 2, quality: true, workoutName: 'Hills', state: 'approved', askAt: 'ראשון 20:00', decidedBy: 'Dana', decidedAt: ago(0),
      pushes: [{ key: 'eveningBefore', slot: 's', week: day(0), when: 'שני · 20:00', audience: 'רק מי שלא ענה', audienceId: null, title: 'T', body: 'B', defaultTitle: 'T', defaultBody: 'B', hour: 20, defaultHour: 20, off: false, edited: true },
        { key: 'dayBefore', slot: 's2', week: day(0), when: 'שני · 08:00', audience: 'כל הרצים (12)', audienceId: null, title: 'T', body: 'B', defaultTitle: 'T', defaultBody: 'B', hour: 8, defaultHour: 8, off: false, edited: false },
        { key: 'dayBefore', slot: 's3', week: day(0), when: 'שני · 08:00', audience: 'רק Group 1', audienceId: 'g', title: 'T', body: 'B', defaultTitle: 'T', defaultBody: 'B', hour: 8, defaultHour: 8, off: false, edited: false }] },
    { date: day(-9), dayOfWeek: 0, quality: true, workoutName: null, state: 'pending', askAt: 'שישי 20:00', decidedBy: null, decidedAt: null, pushes: [] }] } },
    // In Hebrew: letter for letter what the server says in `when`, `audience` and `askAt`.
    words: { he: ['שני · 20:00 · רק מי שלא ענה', 'שני · 08:00 · כל הרצים (12)', 'שני · 08:00 · רק Group 1', 'שישי 20:00'], en: ['Monday · 08:00 · All runners (12)', 'Only Group 1', 'Friday 20:00'] } },
  { name: 'content', load: () => import('@/app/(app)/dashboard/content/page'), tap: ['addNew'],
    data: { ...CONTENT, '/api/admin/content': { ...HUB, challenges: [{ id: 'c', name: 'C', startDate: day(3), endDate: day(-3), phase: 'active', earned: 1 }] } },
    words: { he: ['באוויר עכשיו', '5 תמונות חדשות · Folder', 'נסגר היום · 7 עוד לא ענו', 'ברכה מוצעת · ועוד 1', '5 דברים מחכים לך', '1 פעילים', 'יום הולדת'],
      en: ['5 new photos · Folder', 'Closes today · 7 have not answered yet', 'Suggested cheer · and 1 more', 'Photo folder', 'Birthday', 'Workout sharing', '1 active', '3 answered'] } },
  { name: 'content, photos', load: () => import('@/app/(app)/dashboard/content/photos/page'), url: '?publish=1', tap: ['addTo'], data: CONTENT,
    words: { he: ['נפתחה', 'תיפתח', 'מירוץ מהלוח · כבוי'], en: ['opened', 'Opens', 'Race from the calendar', 'already in the feed'] } },
  { name: 'content, surveys', load: () => import('@/app/(app)/dashboard/content/surveys/page'), data: {
    '/api/admin/content/surveys': { today: day(0), surveys: [{ id: 's', question: 'Q', createdAt: ago(1), closesOn: day(0), open: true, options: [{ option: 'A', count: 2 }, { option: 'B', count: 1 }], answers: 3, delivered: 4, postId: null }, { id: 's2', question: 'Q2', createdAt: ago(9), closesOn: day(5), open: false, options: [{ option: 'A', count: 2 }], answers: 2, delivered: null, postId: null, fixed: true }] }, ...CONTENT },
    words: { he: ['נסגר היום · 3 מתוך 10 ענו · התראה ל־4', 'ניצח: A · 2'], en: ['Closes today · 3 of 10 answered · Notification to 4', 'Won: A · 2'] } },
  { name: 'content, sharing', load: () => import('@/app/(app)/dashboard/content/share/page'), data: CONTENT, words: { he: ['12 סיימו · 4 בדבוקה 1'], en: ['12 finished · 4 in pack 1'] } },
  { name: 'content, sharing, no session today', load: () => import('@/app/(app)/dashboard/content/share/page'), data: { '/api/quality-session/days': { today: null, past: [] } } },
  { name: 'celebrations', load: () => import('@/app/(app)/dashboard/content/celebrations/page'), data: { '/api/admin/celebrations': { today: day(0), birthdayDays: 1, items: [
    { id: '1', source: 'feed', emoji: '🏅', label: 'L', title: 'T', day: day(1), until: day(0), active: true, likes: 2, auto: true }, { id: '2', source: 'club', emoji: '🏅', label: 'הודעה ממדרגות', title: 'T2', day: day(1), until: day(-4), active: true, likes: 0, auto: false }, { id: '3', source: 'feed', emoji: '🏅', label: 'חתונה', title: 'T3', day: day(9), until: day(3), active: false, likes: 0, auto: false }] } },
    words: { he: ['L · אוטומטי · 2 לייקים', 'עד היום, 23:59', 'יומיים'], en: ['L · automatic · 2 likes', 'Until today, 23:59', '2 days', 'Message from Madregot', 'Wedding'] } },
  ...(['message', 'survey'] as const).map((kind) => ({ name: `one post, ${kind}`, load: withId(() => import('@/app/(app)/dashboard/content/post/[id]/page')), data: { '/api/admin/content/post': {
    post: { id: 'p', at: ago(2), kind, text: 'Hello', emoji: '📣', image: null, photos: 0 },
    results: { likes: 5, likers: ['A', 'B', 'C', 'D', 'E'].map((x) => ({ id: x, name: `Runner ${x}` })), delivered: 4, members: 10, answered: 3, votes: kind === 'survey' ? [{ option: 'A', count: 3, leading: true }] : null, notSeen: [{ id: 'z', name: 'Avi', lastSeenAt: ago(3) }, { id: 'y', name: 'Dana', lastSeenAt: null }] } } },
    words: { he: ['כניסה אחרונה לפני 3 ימים'], en: ['Last seen 3 days ago'] } })),
  { name: 'stories', load: () => import('@/app/(app)/dashboard/stories/page'), data: CONTENT, words: { he: ['סיכום שבועי', '⏸ להשהות הכל'], en: ['Weekly summary', 'Only me', '⏸ Pause all'] } },
  { name: 'birthdays', load: () => import('@/app/(app)/dashboard/birthdays/page'), data: { ...CONTENT, '/api/admin/birthdays': { rows: [] } }, words: { en: ['Today'] } },
  { name: 'training', load: () => import('@/app/(app)/dashboard/training/page'), data: { '/api/staff/attention': { pain: 0, wantsReply: 2, people: 2, total: 2 } }, words: { he: ['2 מחכים לתשובה'], en: ['2 waiting for a reply'] } },
  { name: 'run together', load: () => import('@/app/(app)/dashboard/run-together/page'), tap: ['newRun'], data: RUNS, words: { he: ['2 ריצות · 2 רצים', 'היום'], en: ['2 runs · 2 runners', 'Today', 'Quality'] } },
  { name: 'run together, nothing yet', load: () => import('@/app/(app)/dashboard/run-together/page'), data: { '/api/runs/meetups': { ...RUNS['/api/runs/meetups'], meetups: [] } } },
  ...([{}, { isHost: true }, { joined: true }, { status: 'cancelled' }] as const).map((over) => ({ name: `one run ${JSON.stringify(over)}`, load: withId(() => import('@/app/(app)/dashboard/run-together/[id]/page')),
    data: { '/api/runs/meetups/m1': { meetup: { ...meetup('m1', 0), status: 'open', over: false, ...over }, messages: [] }, ...RUNS }, words: { he: ['היום · 06:30', 'אירוח · דבוקה 1', '10 ק״מ'], en: ['Today · 06:30', 'Host · Pack 1', '10 km'] } })),
  { name: 'photos', load: () => import('@/app/(app)/dashboard/photos/page'), data: PHOTOS, tap: ['filterVideos'], words: { he: ['3 תמונות · 2 סרטונים', 'תיקיות'], en: ['3 photos · 2 videos', 'folder'] } },
  { name: 'one photo folder', load: () => import('@/app/(app)/dashboard/photos/page'), url: '?folder=f1', data: PHOTOS, words: { he: ['📂 בדרייב'], en: ['📂 In Drive', '3 photos · 2 videos'] } },
  ...(['open', 'upcoming', 'locked', 'sent'] as const).flatMap((state) => [null, ago(1)].map((submittedAt) => (
    { name: `my podium order, ${state}, ${submittedAt ? 'sent in' : 'draft'}`, load: () => import('@/app/(app)/dashboard/store/podium/page'), tap: state === 'open' ? (submittedAt ? ['editOrder', 'orderingFor'] : ['toCart']) : [],
      data: { '/api/podium': { ...ORDER, round: { ...round(state, 'core') }, order: { ...ORDER.order, submittedAt } } } }))),
  { name: 'podium order for a runner', load: () => import('@/app/(app)/dashboard/store/podium/page'), data: { '/api/podium': { ...ORDER, delivered: { at: ago(0), got: { p1: 2 }, missing: { p1: 1 }, gotValue: 20, missingValue: 10, owes: 5 } } },
    words: { he: ['קיבלת 2 מתוך 3 פריטים. 1 לא הגיעו מהחנות.'], en: ['You got 2 of 3 items. 1 did not arrive from the store.'] } },
  { name: 'no podium order', load: () => import('@/app/(app)/dashboard/store/podium/page'), data: { '/api/podium': { staff: true, round: null } } },
  { name: 'roles', load: () => import('@/app/(app)/dashboard/roles/page'), tap: ['=Dana'], words: { he: ['2 חשבונות · 1 עם תפקיד'], en: ['2 accounts · 1 with a role', 'and can switch to the view of runner', 'Only the trainees assigned to them', 'Sent 2 h ago'] },
    data: { '/api/admin/roles': { migrated: true, storyMigrated: true, canGrantAdmin: true, people: [{ id: 'a', name: 'Dana', email: 'd@x', avatarUrl: null, roles: ['coach'], academy: true, storyEditor: true, coreRunner: true, clubManager: true, lastNotifiedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() }, { id: 'b', name: 'Avi', email: 'a@x', avatarUrl: null, roles: [] }] } } },
];

afterEach(() => { cleanup(); h.data = {}; window.history.replaceState(null, '', '/'); });

describe.each(PAGES)('$name', ({ load, data, url, tap, words }) => {
  it.each(['he', 'en'] as const)('%s', async (locale) => {
    h.data = data;
    window.history.replaceState(null, '', url ?? '/');
    const { default: Page } = await load();
    const errors: string[] = [];
    const messages = locale === 'he' ? he : en;
    await act(async () => { render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Jerusalem" onError={(e) => { errors.push(e.message); }}><Page /></NextIntlClientProvider>,
    ); });
    const said = () => document.body.textContent ?? '';
    const check = () => {
      expect(errors).toEqual([]);
      expect(said().length).toBeGreaterThan(40);
      if (locale === 'en') expect(said().match(/[^.]{0,20}[\u0590-\u05ff][^.]{0,20}/g) ?? []).toEqual([]);
      else expect(said()).toMatch(HEBREW);
    };
    check();
    let all = said();
    if (locale === 'he') { for (const w of words?.he ?? []) expect(all).toContain(w); return; }
    for (const key of tap ?? []) {
      const named = Object.values(messages as unknown as Record<string, Record<string, unknown>>).map((ns) => ns[key]).filter((v): v is string => typeof v === 'string');
      const wanted = key.startsWith('=') ? [key.slice(1)] : named.map((v) => v.replace(/\{\w+\}/g, '').trim());
      const find = () => [...document.querySelectorAll('button')].find((b) => wanted.some((w) => b.textContent?.includes(w)));
      // A sheet's own code loads on its first opening.
      await vi.waitFor(() => expect(find(), key).toBeTruthy(), { timeout: 20_000 });
      const button = find();
      check();
      all += said();
      await act(async () => { fireEvent.click(button!); });
      check();
      all += said();
    }
    await vi.waitFor(() => { for (const w of words?.en ?? []) expect(all + said()).toContain(w); }, { timeout: 20_000 });
    check();
  }, 60_000);
});
