// The code mail (sign-in and joining) in the plain shape mail apps can read, and the digest's key. Synthetic only.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Mail = { subject: string; html: string; text?: string; idempotencyKey?: string };
const h = vi.hoisted(() => ({ sent: [] as Mail[] }));
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: Mail) => { h.sent.push(m); return { ok: true }; } }));
const { notifyAdminPendingDigest, notifyLoginCode } = await import('@/lib/email');

const LINE = 'הקוד שלך הוא 123456';
const words = (html: string) => html.replace(/<head>[\s\S]*?<\/head>/, '').replace(/<[^>]+>/g, '').replace(/&[^;]+;/g, ' ').replace(/\s+/g, ' ').trim();
beforeEach(() => { h.sent = []; });
afterEach(() => { vi.unstubAllEnvs(); });

it.each([[undefined], ['Noa Levi']])('one plain line in the subject, the preheader, the body and the text (name: %s)', async (name) => {
  await notifyLoginCode({ email: 'noa@example.test', code: '123456', name });
  const [m] = h.sent;
  expect(m.subject).toBe(LINE);
  expect(m.text?.split('\n')[0]).toBe(LINE);
  const body = words(m.html);
  expect(body.startsWith(LINE)).toBe(true); // the preheader
  expect(body.split(LINE)).toHaveLength(3); // and once in the message
});

it('the code is one run of digits, no link, and the only number', async () => {
  await notifyLoginCode({ email: 'noa@example.test', code: '123456' });
  const [m] = h.sent;
  expect(m.html).toMatch(/>123456<\/span>/);
  expect(m.html.match(/<a [^>]*>/g)?.join(' ')).not.toContain('123456');
  expect(m.html.match(/<span[^>]*>123456/)?.[0]).not.toContain('letter-spacing');
  expect(m.text?.match(/\d+/g)).toEqual(['123456']);
  // The club's own name, at the foot of every mail, has the only other digit.
  expect(words(m.html).replace('AFTER 2KM', '').match(/\d+/g)).toEqual(['123456', '123456']);
});

it('to save an address: the same plain code, not called a sign-in, and no name of whoever asked', async () => {
  await notifyLoginCode({ email: 'noa@example.test', code: '123456', name: 'Noa Levi', toSave: true });
  const [m] = h.sent;
  expect(m.subject).toBe(LINE);
  expect(m.text).toContain('לשמור את הכתובת הזאת בחשבון');
  expect(m.text?.match(/\d+/g)).toEqual(['123456']);
  expect(words(m.html)).not.toMatch(/Noa|כניסה לאפליקציה/);
});

it('the waiting digest has one key a day, and a preview has its own', async () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  const p = { names: ['Dana'], count: 1, oldestDays: 3 };
  await notifyAdminPendingDigest({ ...p, day: '2026-10-19' });
  await notifyAdminPendingDigest({ ...p, day: '2026-10-20' });
  vi.stubEnv('VERCEL_ENV', 'preview');
  await notifyAdminPendingDigest({ ...p, day: '2026-10-20' });
  expect(h.sent.map((m) => m.idempotencyKey)).toEqual(['pending-digest-production-2026-10-19', 'pending-digest-production-2026-10-20', 'pending-digest-preview-2026-10-20']);
});
