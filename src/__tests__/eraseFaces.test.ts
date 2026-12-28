// A deleted person's face: the template at Amazon, the selfie and crops, then the rows. In-memory DB, storage and
// Rekognition; nothing leaves the test. FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PHOTO = '33333333-3333-4333-8333-333333333333';
const CROP = (n: number) => `44444444-4444-4444-8444-00000000000${n}.jpg`;
const [D_ME, D_OTHER, T_ME, T_OTHER] = [1, 2, 3, 4].map((n) => `66666666-6666-4666-8666-00000000000${n}`);
const url = (path: string) => `https://db.example.test/storage/v1/object/public/face-crops/${path}`;
const GONE = `deleted+${ME}@invalid`;

const h = vi.hoisted(() => ({
  templates: new Map<string, string | undefined>(), log: [] as string[], fail: null as string | null, deleted: [] as string[][],
}));
vi.mock('@/lib/rekognition/client', () => ({
  listFaces: async (o: { faceIds?: string[] } = {}) => {
    h.log.push(o.faceIds ? 'list ids' : 'list all');
    if (h.fail === 'list') throw new Error('amazon down');
    return [...h.templates].filter(([id]) => !o.faceIds || o.faceIds.includes(id)).map(([faceId, externalImageId]) => ({ faceId, externalImageId }));
  },
  deleteFaces: async (ids: string[]) => {
    if (!ids.length) return;
    h.log.push('delete templates'); h.deleted.push(ids);
    if (h.fail === 'delete') throw new Error('amazon down');
    for (const id of ids) h.templates.delete(id);
  },
}));

const schema: Record<string, string[]> = {
  athletes: ['id', 'name', 'email', 'status', 'removed_at', 'role', 'extra_roles', 'coach_id', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'is_super_user', 'notification_prefs', 'approved', 'approved_at', 'onboarding_status', 'academy_coach_id', 'academy_joined_on'],
  athlete_faces: ['id', 'athlete_id', 'rekognition_face_id', 'origin', 'source_face_id'],
  detected_faces: ['id', 'photo_id', 'athlete_id', 'rekognition_face_id', 'crop_url', 'person_name', 'cluster_id', 'bounding_box', 'confidence', 'source'],
  run_photos: ['id', 'drive_file_id', 'processed_at', 'faces_detected', 'thumbnail_url', 'coach_id'],
  push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth'],
  coaches: ['id', 'email'],
  account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at', 'handled_by'],
  app_settings: ['key', 'value', 'updated_at'],
  athlete_merge_log: ['id', 'duplicate_id', 'real_id'],
  academy_candidates: ['id', 'athlete_id', 'intake', 'archived_at', 'archived_reason'],
};
let db = createMemoryDb({ schema });
let files: Record<string, string[]> = {};
let storageFail: string | null = null;
let users: Array<{ id: string; email: string }> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const notified: Array<{ objectId?: string; dedupWindowMs?: number; copy: (l: string) => { title: string; body: string } }> = [];
let staff = 1;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, email: 'dana@example.test', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] } }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), invalidateToken: () => {} }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true, featureKnown: async () => true }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (x: { objectId?: string } & (typeof notified)[number]) => {
  if (x.objectId && notified.some((n) => n.objectId === x.objectId)) return { recipients: 0, sent: 0, deduped: staff };
  notified.push(x); return { recipients: staff, sent: staff };
} }));

import { eraseFaces } from '@/lib/photos/erase-faces';
import { selfDeleteAccount } from '@/lib/account/self-delete';

const c = () => db.client as never;
const t = () => db.tables;
const me = () => t().athletes.find((a) => a.id === ME)!;
const ids = (table: string) => t()[table].map((r) => r.id);
const mineLeft = () => [...t().athlete_faces, ...t().detected_faces].filter((r) => r.athlete_id === ME).length;

beforeEach(() => {
  db = createMemoryDb({ schema });
  Object.assign(h, { log: [], fail: null, deleted: [] });
  h.templates = new Map<string, string | undefined>([[T_ME, ME], [T_OTHER, OTHER], [D_ME, undefined], [D_OTHER, undefined]]);
  storageFail = null; users = [];
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'test');
  files = {
    'reference-faces': [`athletes/${ME}/selfie.jpg`, `athletes/${ME}/selfie.png`, `athletes/${OTHER}/selfie.jpg`],
    'face-crops': [`${PHOTO}/${CROP(1)}`, `${PHOTO}/${CROP(2)}`, `thumbs/${PHOTO}.jpg`],
  };
  t().athletes.push(
    { id: ME, name: 'Dana', email: 'dana@example.test', status: 'active', role: 'runner', coach_id: COACH_ID, strava_athlete_id: 42, strava_auth: null, garmin_auth: null },
    { id: OTHER, name: 'Gil', email: 'gil@example.test', status: 'active', strava_auth: null, garmin_auth: null },
  );
  t().athlete_faces.push({ id: 'r1', athlete_id: ME, rekognition_face_id: T_ME, origin: 'selfie' }, { id: 'r2', athlete_id: OTHER, rekognition_face_id: T_OTHER, origin: 'selfie' });
  t().detected_faces.push(
    { id: 'd1', photo_id: PHOTO, athlete_id: ME, rekognition_face_id: D_ME, crop_url: url(`${PHOTO}/${CROP(1)}`) },
    { id: 'd2', photo_id: PHOTO, athlete_id: OTHER, rekognition_face_id: D_OTHER, crop_url: url(`${PHOTO}/${CROP(2)}`) },
  );
  t().push_subscriptions.push({ id: 'p1', athlete_id: ME, endpoint: 'e1' }, { id: 'p2', athlete_id: OTHER, endpoint: 'e2' });
  const client = db.client as any;
  client.rpc = async (_f: string, a: { target: string }) => { Object.assign(t().athletes.find((r) => r.id === a.target)!, { name: 'חבר/ה לשעבר', email: `deleted+${a.target}@invalid` }); return { error: null }; };
  client.auth = { admin: { listUsers: async () => ({ data: { users }, error: null }), deleteUser: async (id: string) => { users = users.filter((u) => u.id !== id); return { error: null }; } } };
  client.storage = { from: (bucket: string) => ({
    list: async (prefix: string) => {
      if (storageFail === `list ${bucket}`) return { data: null, error: { message: 'storage down' } };
      return { data: (files[bucket] ?? []).filter((p) => p.startsWith(`${prefix}/`)).map((p) => ({ name: p.slice(prefix.length + 1) })), error: null };
    },
    remove: async (paths: string[]) => {
      if (storageFail === `remove ${bucket}`) return { data: null, error: { message: 'storage down' } };
      h.log.push(`remove ${bucket}`);
      if (storageFail !== `ignore ${bucket}`) files[bucket] = (files[bucket] ?? []).filter((p) => !paths.includes(p));
      return { data: [], error: null };
    },
    upload: async () => ({ error: storageFail === `upload ${bucket}` ? { message: 'storage down' } : null }),
    getPublicUrl: (p: string) => ({ data: { publicUrl: url(p) } }),
  }) };
});

/** Everything that is not ME's, untouched. */
function othersIntact() {
  expect(h.templates.get(T_OTHER)).toBe(OTHER);
  expect(h.templates.has(D_OTHER)).toBe(true);
  expect(files['reference-faces']).toContain(`athletes/${OTHER}/selfie.jpg`);
  expect(files['face-crops']).toEqual(expect.arrayContaining([`${PHOTO}/${CROP(2)}`, `thumbs/${PHOTO}.jpg`]));
  expect(ids('athlete_faces')).toContain('r2');
  expect(ids('detected_faces')).toContain('d2');
}
function mineGone() {
  expect([...h.templates.keys()].sort()).toEqual([D_OTHER, T_OTHER]);
  expect(files['reference-faces']).toEqual([`athletes/${OTHER}/selfie.jpg`]);
  expect(files['face-crops']).not.toContain(`${PHOTO}/${CROP(1)}`);
  expect(mineLeft()).toBe(0);
}

describe('eraseFaces', () => {
  it('templates, then files, then rows; nobody else is touched', async () => {
    expect(await eraseFaces(c(), ME)).toEqual({ templates: 2, files: 3, rows: 2, notTheirs: 0, badIds: 0, badCrops: 0, failed: [] });
    expect(h.log).toEqual(['delete templates', 'remove reference-faces', 'remove face-crops']);
    mineGone(); othersIntact();
    expect(await eraseFaces(c(), ME)).toEqual({ templates: 0, files: 0, rows: 0, notTheirs: 0, badIds: 0, badCrops: 0, failed: [] });
  });

  it.each(['delete'])('Amazon fails on %s: the files and the rows with the ids stay, and a retry finishes', async (fail) => {
    h.fail = fail;
    expect((await eraseFaces(c(), ME)).failed).toEqual(['rekognition: amazon down']);
    expect(mineLeft()).toBe(2);
    expect(files['reference-faces']).toHaveLength(3);
    h.fail = null;
    expect((await eraseFaces(c(), ME)).failed).toEqual([]);
    mineGone(); othersIntact();
  });

  it.each([
    ['list reference-faces', 'selfie files: storage down'], ['remove reference-faces', 'selfie files: storage down'],
    ['ignore reference-faces', 'selfie files: still there after the removal'], ['remove face-crops', 'face crops: storage down'],
  ])('storage fails (%s): the rows stay, and a retry finishes although the templates are already gone', async (fail, says) => {
    storageFail = fail;
    expect((await eraseFaces(c(), ME)).failed).toEqual([says]);
    expect(mineLeft()).toBe(2);
    storageFail = null;
    expect((await eraseFaces(c(), ME)).failed).toEqual([]);
    mineGone(); othersIntact();
  });

  it.each([
    ['another athlete\'s row holds the id', () => { t().detected_faces.push({ id: 'd3', photo_id: PHOTO, athlete_id: OTHER, rekognition_face_id: T_ME }); h.templates.set(T_ME, undefined); }],
    ['a named guest\'s row holds the id', () => { t().detected_faces.push({ id: 'd3', photo_id: PHOTO, athlete_id: null, person_name: 'guest', rekognition_face_id: T_ME }); h.templates.set(T_ME, undefined); }],
  ])('a template that is not theirs is left: %s', async (_n, arrange) => {
    arrange();
    expect(await eraseFaces(c(), ME)).toMatchObject({ templates: 1, notTheirs: 1, failed: [] });
    expect(h.templates.has(T_ME)).toBe(true);
    expect(h.templates.has(D_ME)).toBe(false);
    expect(mineLeft()).toBe(0);
    othersIntact();
  });

  it('two people with one face id, both deleted: the template is left by both, and the log has its id and no name', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    t().detected_faces.push({ id: 'd3', photo_id: PHOTO, athlete_id: OTHER, rekognition_face_id: T_ME });
    await eraseFaces(c(), ME);
    expect(warn.mock.calls.flat().join()).toContain(T_ME);
    expect(warn.mock.calls.flat().join()).not.toMatch(/Dana|Gil|1111-1111/);
  });

  describe('accounts merged into theirs', () => {
    const [DUP, DUP2] = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
    const pic = (id: string) => `athletes/${id}/selfie.jpg`;
    beforeEach(() => {
      files['reference-faces'].push(pic(DUP), pic(DUP2));
      t().athlete_merge_log.push({ id: 1, duplicate_id: DUP, real_id: ME }, { id: 2, duplicate_id: DUP, real_id: ME }, { id: 3, duplicate_id: DUP2, real_id: DUP }, { id: 4, duplicate_id: ME, real_id: DUP2 }, { id: 5, duplicate_id: null, real_id: ME });
    });
    it('the old picture goes too, also of an account merged into the merged one', async () => {
      expect(await eraseFaces(c(), ME, { write: false })).toMatchObject({ files: 5 });
      expect(await eraseFaces(c(), ME)).toMatchObject({ files: 5, failed: [] });
      mineGone(); othersIntact();
    });
    it('an old id that is an account is left, and so is what was merged into it', async () => {
      t().athletes.push({ id: DUP, name: 'Noa' });
      expect(await eraseFaces(c(), ME)).toMatchObject({ files: 3, failed: [] });
      expect(files['reference-faces']).toEqual(expect.arrayContaining([pic(DUP), pic(DUP2)]));
    });
    it.each(['athlete_merge_log', 'athletes'])('%s can\'t be read: nothing is deleted', async (table) => {
      const from = db.client.from.bind(db.client);
      const down = { data: null, error: { code: '57014', message: 'timeout' } };
      const q: any = new Proxy({}, { get: (_x, k) => k === 'then' ? (ok: (v: unknown) => void) => ok(down) : () => q });
      (db.client as any).from = (n: string) => n === table ? q : from(n);
      expect((await eraseFaces(c(), ME)).failed).toEqual(['merged accounts: timeout [57014]']);
      expect(h.log).toEqual([]);
      expect(mineLeft()).toBe(2);
    });
    it('no merge log here: like nobody was merged', async () => {
      const from = db.client.from.bind(db.client);
      const none = { data: null, error: { code: 'PGRST205', message: 'x' } };
      const q: any = new Proxy({}, { get: (_x, k) => k === 'then' ? (ok: (v: unknown) => void) => ok(none) : () => q });
      (db.client as any).from = (n: string) => n === 'athlete_merge_log' ? q : from(n);
      expect(await eraseFaces(c(), ME)).toMatchObject({ files: 3, failed: [] });
    });
  });

  it('two rows of one person were merged: the row decides, whatever id Amazon noted', async () => {
    h.templates.set(T_ME, '77777777-7777-4777-8777-777777777777');
    expect(await eraseFaces(c(), ME)).toMatchObject({ templates: 2, notTheirs: 0, failed: [] });
    mineGone(); othersIntact();
  });

  it('works without permission to list the collection', async () => {
    h.fail = 'list';
    expect((await eraseFaces(c(), ME)).failed).toEqual([]);
    mineGone(); othersIntact();
  });

  it('a malformed stored id does not block: Amazon never gets it, the rest goes, and it is counted', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    t().athlete_faces.push({ id: 'r3', athlete_id: ME, rekognition_face_id: 'not a face id', origin: 'selfie' });
    expect(await eraseFaces(c(), ME)).toMatchObject({ templates: 2, rows: 3, badIds: 1, failed: [] });
    expect(h.deleted.flat()).not.toContain('not a face id');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('bad ids=1'));
    mineGone(); othersIntact();
  });

  it.each([
    ['in another photo', () => { t().detected_faces[0].photo_id = '55555555-5555-4555-8555-555555555555'; }],
    ['in an unknown form', () => { t().detected_faces[0].crop_url = 'https://db.example.test/face-crops/old-style.png'; }],
  ])('a crop address %s is not followed, and is counted', async (_n, arrange) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    arrange();
    expect(await eraseFaces(c(), ME)).toMatchObject({ files: 2, badCrops: 1, failed: [] });
    expect(files['face-crops']).toHaveLength(3);
  });

  it('nobody\'s id never lists or deletes the shared folder', async () => {
    for (const id of ['', '..', 'a1']) expect((await eraseFaces(c(), id)).failed).toEqual(['faces: not an athlete id']);
    expect(files['reference-faces']).toHaveLength(3);
  });

  it('a person with no face data costs no call to Amazon', async () => {
    t().athlete_faces = []; t().detected_faces = []; files['reference-faces'] = []; h.fail = 'list';
    expect((await eraseFaces(c(), ME)).failed).toEqual([]);
    expect(h.log).toEqual([]);
  });

  it('write: false counts and changes nothing', async () => {
    const before = JSON.stringify([t(), files, [...h.templates]]);
    expect(await eraseFaces(c(), ME, { write: false })).toMatchObject({ templates: 2, files: 3, rows: 2 });
    expect(JSON.stringify([t(), files, [...h.templates]])).toBe(before);
  });
});

describe('a member\'s own deletion calls it', () => {
  const self = (opts = {}) => selfDeleteAccount(c(), { ...me() } as never, 'dana@example.test', { everything: true, ...opts });

  it('self-delete', async () => {
    expect((await self()).failed.filter((f) => f.startsWith('faces'))).toEqual([]);
    mineGone(); othersIntact();
  });
  it('self-delete stops with the login, the name and the rows as they were; trying again finishes', async () => {
    users = [{ id: 'u1', email: 'dana@example.test' }];
    h.fail = 'delete';
    expect(await self()).toMatchObject({ ok: false, failed: ['faces: rekognition: amazon down'] });
    expect(users).toHaveLength(1);
    expect(me()).toMatchObject({ name: 'Dana', email: 'dana@example.test', status: 'active' });
    expect(mineLeft()).toBe(2);
    h.fail = null;
    await self();
    expect(users).toHaveLength(0);
    expect(me().email).toBe(GONE);
    mineGone();
  });
  it('the switch is off: exactly as before, only the rows go and nothing is asked of Amazon or the storage of faces', async () => {
    h.fail = 'delete';
    expect((await self({ everything: false })).failed.filter((f) => /face/.test(f))).toEqual([]);
    expect(mineLeft()).toBe(0);
    expect(h.log.filter((l) => /templates|faces|crops|list/.test(l))).toEqual([]);
    expect(h.templates.size).toBe(4);
    expect(files['reference-faces']).toHaveLength(3);
    othersIntact();
  });
  it('out of time: it stops before Amazon, and trying again finishes', async () => {
    expect((await eraseFaces(c(), ME, { until: Date.now() - 1 })).failed).toEqual(['merged accounts: out of time']);
    expect(mineLeft()).toBe(2);
    await self();
    mineGone(); othersIntact();
  });
  // A photo that was being processed: its row and template are saved while the deletion is under way.
  const LATE = '99999999-9999-4999-8999-999999999999';
  let came = false;
  beforeEach(() => { came = false; });
  const saveLate = (fail = false) => {
    if (came) return;
    came = true;
    h.templates.set(LATE, undefined);
    t().detected_faces.push({ id: 'late', photo_id: PHOTO, athlete_id: ME, rekognition_face_id: LATE });
    if (fail) h.fail = 'delete';
  };
  const during = (fail = false) => {
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (n: string) => { if (n === 'push_subscriptions') saveLate(fail); return from(n); };
  };
  it('a face saved during a self-delete goes too', async () => {
    during();
    await self();
    expect(h.templates.has(LATE)).toBe(false);
    mineGone(); othersIntact();
    expect(t().account_deletion_requests).toMatchObject([{ status: 'done' }]);
  });
  it('a face saved during a self-delete that can\'t be erased: not written as done', async () => {
    during(true);
    const r = await self();
    expect(r.ok).toBe(false);
    expect(r.failed).toContain('faces: after the login: rekognition: amazon down');
    // Never 'done', and it stays open for the staff to finish.
    expect(t().account_deletion_requests).toMatchObject([{ status: 'pending' }]);
  });
  it('on a resume it is reported and the rest still goes on', async () => {
    Object.assign(me(), { email: GONE });
    h.fail = 'delete';
    const r = await self({ resume: true });
    expect(r.ok).toBe(false);
    expect(r.failed).toContain('faces: rekognition: amazon down');
    expect(me().status).toBe('removed');
  });
});

describe('a deletion that stops is seen', () => {
  const secret = 'amazon down';
  beforeEach(() => { notified.length = 0; staff = 1; users = [{ id: 'u1', email: 'dana@example.test' }]; for (const k of ['error', 'log'] as const) vi.spyOn(console, k).mockImplementation(() => {}); });
  const said = (k: 'error' | 'log') => vi.mocked(console[k]).mock.calls.flat().join(' ');
  const deleteMine = async () => {
    const { POST } = await import('@/app/api/account/delete/route');
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ confirm: 'DELETE' }) }));
    return { status: res.status, body: await res.json() };
  };
  const open = () => t().account_deletion_requests.filter((r) => r.status === 'pending');

  it('self-delete: the member hears it will be finished, one request stays open, the staff are told without a name', async () => {
    h.fail = 'delete';
    const r = await deleteMine();
    expect(r).toMatchObject({ status: 500, body: { code: 'finish_later', requestOpen: true, error: expect.stringContaining('הצוות ישלים') } });
    expect(r.body.error).toContain('לנסות שוב');
    expect(r.body).not.toHaveProperty('retry');
    expect(JSON.stringify(r)).not.toContain(secret);
    expect(open()).toMatchObject([{ athlete_id: ME }]);
    expect(notified).toHaveLength(1);
    expect(JSON.stringify([notified, notified[0].copy('he'), notified[0].copy('en')])).not.toMatch(/Dana|dana@/);
    expect(notified[0].copy('he').body).toContain('התקבלה בקשה למחיקת חשבון, והמחיקה נעצרה');
    expect(notified[0].copy('he').body).toContain('ניסיון מחיקה נוסף מהאפליקציה');
    expect(notified[0].dedupWindowMs).toBe(7 * 86_400_000);
    expect((await deleteMine()).body).toMatchObject({ code: 'finish_later', requestOpen: true });
    expect(open()).toHaveLength(1);
    expect(notified).toHaveLength(1); // one notice for one person
    h.fail = null;
    await deleteMine();
    expect(open()).toHaveLength(0);
    mineGone();
  });
  it('only the second look fails, after the login: no "try again", no button, a notice of its own', async () => {
    h.fail = 'delete';
    await deleteMine(); // stopped before the login: the notice that says to try again
    h.fail = null;
    const from = db.client.from.bind(db.client);
    let came = false;
    (db.client as any).from = (n: string) => {
      if (n === 'push_subscriptions' && !came) { came = true; h.fail = 'delete'; h.templates.set(T_ME, ME); t().athlete_faces.push({ id: 'late', athlete_id: ME, rekognition_face_id: T_ME, origin: 'selfie' }); }
      return from(n);
    };
    const text = 'המחיקה עוד לא הושלמה. הבקשה נשמרה והצוות ישלים אותה.';
    const last = { status: 500, body: { error: text, code: 'finish_later', requestOpen: true, retry: false } };
    expect(await deleteMine()).toEqual(last);
    expect(users).toHaveLength(0);
    expect(open()).toHaveLength(1);
    expect(notified).toHaveLength(2);
    expect(notified[1].copy('he').body).toBe('התקבלה בקשה למחיקת חשבון, והמחיקה נעצרה: נתוני זיהוי הפנים לא נמחקו. צריך את הצוות הטכני.');
    expect(notified[1].copy('en').body).not.toMatch(/button|another try/);
    // Asked again with the session that is still in the phone: the same state, the same answer, no third notice.
    expect(await deleteMine()).toEqual(last);
    expect(notified).toHaveLength(2);
  });
  it('self-delete: a request that was open before stays the one', async () => {
    t().account_deletion_requests.push({ id: 'q', athlete_id: ME, status: 'pending' });
    h.fail = 'delete';
    await deleteMine();
    expect(open().map((r) => r.id)).toEqual(['q']);
    expect(notified).toHaveLength(1);
  });
  it('self-delete resumed: the request is open again, not written as done', async () => {
    Object.assign(me(), { email: GONE });
    h.fail = 'delete';
    expect((await deleteMine()).body.code).toBe('finish_later');
    expect(t().account_deletion_requests).toMatchObject([{ athlete_id: ME, status: 'pending' }]);
  });
  it('self-delete again, the request can\'t be written but the staff already have the notice: still finish_later', async () => {
    h.fail = 'delete';
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (n: string) => { const q = from(n) as any; if (n === 'account_deletion_requests') q.insert = async () => ({ error: { code: '42P01', message: 'x' } }); return q; };
    await deleteMine();
    expect((await deleteMine()).body).toMatchObject({ code: 'finish_later', requestOpen: false });
    expect(notified).toHaveLength(1);
  });
  it('self-delete: no promise when nobody could be told', async () => {
    h.fail = 'delete'; staff = 0;
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (n: string) => { const q = from(n) as any; if (n === 'account_deletion_requests') q.insert = async () => ({ error: { code: '42P01', message: 'x' } }); return q; };
    expect((await deleteMine()).body).toEqual({ error: 'failed to delete', code: 'failed' });
  });
});
