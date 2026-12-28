// Who is mailed about people waiting to join, with `signup_mail_follows_routing` off (the fixed approver list, as always) and on
// (the push's own list). The real mails, routing and approver rule on an in-memory database; synthetic people only, nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { APPROVER_EMAILS } from '@/lib/constants';
import { FEATURES, isAdminOnlyFeature, PUBLIC_FEATURE_KEYS, SERVER_READ_FEATURES } from '@/lib/features/flags';

const FLAG = 'signup_mail_follows_routing';
let broken = '';
const make = () => createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'status', 'role', 'extra_roles', 'is_approver', 'is_super_user'],
    notification_routing: ['kind', 'role', 'enabled'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  },
  fail: (q) => (`${q.table}:${q.op}` === broken ? { code: '57014', message: 'no' } : null),
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const sent = vi.hoisted(() => [] as Array<{ template: string; to: string | string[] }>);
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: { template: string; to: string | string[] }) => { sent.push(m); return { ok: true, status: 'sent' }; } }));
const { notifyAdminNewSignupRequest, notifyAdminPendingDigest } = await import('@/lib/email');

const ask = () => notifyAdminNewSignupRequest({ email: 'dana@example.test', name: 'Dana', signupRequestId: 'r1' });
const evening = () => notifyAdminPendingDigest({ names: ['Dana'], count: 1, oldestDays: 3, day: '2026-12-28' });
const person = (id: string, over = {}) => db.tables.athletes.push({ id, name: id, email: `${id}@example.test`, status: 'active', role: 'admin', extra_roles: [], is_approver: true, is_super_user: false, ...over });
const route = (role: string, enabled: boolean) => db.tables.notification_routing.push({ kind: 'signup_request', role, enabled });
const turnOn = (over = {}) => db.tables.feature_enablements.push({ feature: FLAG, scope_type: 'club', scope_id: '*', enabled: true, ...over });
const to = async () => { sent.length = 0; await ask(); await evening(); expect(sent.map((m) => m.template)).toEqual(['admin_new_signup_request', 'admin_pending_digest']); expect(sent[1].to).toEqual(sent[0].to); return sent[0].to; };

beforeEach(() => {
  db = make(); broken = ''; sent.length = 0;
  for (const m of ['error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  person('admin'); person('coach', { role: 'coach' }); person('plain', { is_approver: false });
});

it('off, for an admin only, and named only to who manages switches', () => {
  expect(FEATURES[FLAG].defaultEnabled).toBe(false);
  expect(isAdminOnlyFeature(FLAG)).toBe(true);
  expect(SERVER_READ_FEATURES).toContain(FLAG);
  expect(PUBLIC_FEATURE_KEYS).not.toContain(FLAG);
});

describe('off: exactly the approver list', () => {
  it.each<[string, () => void]>([
    ['no row at all', () => {}],
    ['routed to admins', () => route('admin', true)],
    ['routed to coaches', () => { route('admin', false); route('coach', true); }],
    ['routed to nobody', () => route('admin', false)],
    ['the switch is on for one person only', () => { turnOn({ scope_type: 'athlete', scope_id: 'admin' }); route('coach', true); }],
    ['the switch is off by its row', () => { turnOn({ enabled: false }); route('coach', true); }],
    ['the switch cannot be read', () => { turnOn(); route('coach', true); broken = 'feature_enablements:select'; }],
  ])('%s', async (_name, set) => {
    set();
    expect(await to()).toBe(APPROVER_EMAILS);
    expect(db.log.filter((q) => q.table === 'notification_routing' || q.table === 'athletes')).toEqual([]);
  });
});

describe('on: the people of the push', () => {
  beforeEach(() => { turnOn(); });

  it('no routing for it: the approver list', async () => {
    expect(await to()).toBe(APPROVER_EMAILS);
  });

  it.each(['notification_routing:select', 'athletes:select'])('not readable (%s): the approver list', async (what) => {
    route('admin', true); broken = what;
    expect(await to()).toBe(APPROVER_EMAILS);
  });

  it('only those of them who can approve', async () => {
    route('admin', true); route('coach', false);
    expect(await to()).toEqual(['admin@example.test']);
  });

  it('the coaches, and no fixed address beside them', async () => {
    route('admin', false); route('coach', true);
    expect(await to()).toEqual(['coach@example.test']);
  });

  it('nobody of them can approve: all of them, as the push', async () => {
    db.tables.athletes.forEach((a) => { a.is_approver = false; });
    route('admin', true);
    expect(await to()).toEqual(['admin@example.test', 'plain@example.test']);
  });

  it('nobody was chosen: no mail, and the caller is told why', async () => {
    route('admin', false); route('coach', false);
    expect(await ask()).toMatchObject({ ok: false, status: 'skipped', code: 'routed-to-nobody' });
    expect(await evening()).toMatchObject({ code: 'routed-to-nobody' });
    expect(sent).toEqual([]);
  });

  it('left the club, or no real address: not mailed; when nobody is left, the approver list', async () => {
    route('admin', true);
    person('left', { status: 'removed' });
    person('strava', { email: 'strava_77@strava.madregot.local' });
    expect(await to()).toEqual(['admin@example.test']);
    db.tables.athletes = db.tables.athletes.filter((a) => a.id === 'strava');
    expect(await to()).toBe(APPROVER_EMAILS);
  });

  it('one address once', async () => {
    route('admin', true);
    person('twice', { email: 'ADMIN@example.test ' });
    expect(await to()).toEqual(['admin@example.test']);
  });
});
