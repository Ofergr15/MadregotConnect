// A plan's file is read as what it is, not as what its label says. The AI service is a stand-in: nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const asked = vi.hoisted(() => [] as { messages: { content: { type: string; source?: { media_type: string } }[] }[] }[]);
const answer = vi.hoisted(() => ({ error: null as unknown, text: null as string | null }));
const later = vi.hoisted(() => [] as (() => unknown)[]);
const held = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      stream: (body: never) => {
        asked.push(body);
        return { finalMessage: async () => {
          if (answer.error) throw answer.error;
          return { content: [{ type: 'text', text: answer.text ?? JSON.stringify({ workouts: [{ dayOfWeek: 0, name: 'קלה', steps: [] }] }) }] };
        } };
      },
    };
  },
}));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => held.db }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => unknown) => { later.push(f); } }));
vi.mock('@/lib/plan-builder/route-helpers', async (orig) => ({ ...(await orig<object>()), staff: async () => ({ denied: null, me: 'c1', caller: { athleteId: 'c1' } }) }));

const { readableType, unreadableFile, UnreadableFileError } = await import('@/lib/ai/media-type');
const { parseWorkoutPlan } = await import('@/lib/ai/parser');
const { runParseJob } = await import('@/lib/plan-builder/server');
const { POST } = await import('@/app/api/plan-builder/parse-jobs/route');

const b64 = (s: string) => Buffer.from(s + '\0'.repeat(32), 'latin1').toString('base64');
const PNG = b64('\x89PNG\r\n\x1a\n'), JPEG = b64('\xff\xd8\xff\xe0'), PDF = b64('%PDF-1.7\n'), HEIC = b64('\0\0\0\x18ftypheic');
const schema = { plan_parse_jobs: ['id', 'week_start', 'input_kind', 'created_by', 'status', 'stage', 'started_at', 'finished_at', 'error', 'error_code', 'result', 'created_at'] };
let db = createMemoryDb({ schema });
const jobs = () => db.tables.plan_parse_jobs;
const post = (body: object) => POST(new Request('http://x/api/plan-builder/parse-jobs', { method: 'POST', body: JSON.stringify({ week: '2026-12-27', ...body }) }) as never);

beforeEach(() => {
  asked.length = 0; later.length = 0; answer.error = null; answer.text = null;
  db = createMemoryDb({ schema, defaults: { plan_parse_jobs: () => ({ id: 'j1' }) } });
  held.db = db.client;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the type of a plan file', () => {
  it('is read from its first bytes', () => {
    expect([PNG, JPEG, PDF, b64('GIF89a'), b64('RIFF\x01\x02\x03\x04WEBPVP8 '), b64('\n\n%PDF-1.4')].map(readableType))
      .toEqual(['image/png', 'image/jpeg', 'application/pdf', 'image/gif', 'image/webp', 'application/pdf']);
  });

  it('a type nobody can read is said, HEIC by its name', () => {
    expect(() => readableType(HEIC)).toThrow(/HEIC/);
    for (const x of [b64('hello'), '', b64('RIFF\x01\x02\x03\x04WAVE')]) expect(() => readableType(x)).toThrow(UnreadableFileError);
  });

  it('too big is told apart from other failures', () => {
    const at = (status: number, message: string) => unreadableFile(Object.assign(new Error(message), { status }))?.code;
    expect(at(413, 'request_too_large')).toBe('file_too_large');
    expect(at(400, 'image exceeds 5 MB maximum: 6000000 bytes > 5242880 bytes')).toBe('file_too_large');
    expect(at(400, 'At least one of the image dimensions exceed max allowed size: 8000 pixels')).toBe('file_too_large');
    expect(at(400, 'A maximum of 100 PDF pages may be provided.')).toBe('file_too_large');
    expect(at(400, 'Your credit balance is too low')).toBeUndefined();
    expect(at(529, 'overloaded')).toBeUndefined();
  });

  // The app versions already on phones label every gallery picture image/jpeg.
  it.each([[PNG, 'image/jpeg', 'image', 'image/png'], [JPEG, 'image/png', 'image', 'image/jpeg'], [PDF, 'image/jpeg', 'document', 'application/pdf']])(
    'the parser sends what the file is, not its label (%#)', async (image, label, type, sent) => {
      await parseWorkoutPlan({ imageBase64: image, imageMediaType: label });
      expect(asked[0].messages[0].content[0]).toMatchObject({ type, source: { media_type: sent } });
    });
});

describe('POST parse-jobs', () => {
  it('a PNG labelled JPEG is read as a PNG', async () => {
    const res = await post({ image: PNG, imageMediaType: 'image/jpeg' });
    expect(res.status).toBe(202);
    await later[0]();
    expect(asked[0].messages[0].content[0].source?.media_type).toBe('image/png');
    expect(jobs()[0]).toMatchObject({ status: 'done', input_kind: 'image' });
  });

  it('a HEIC is answered at once, and no reading is started', async () => {
    const res = await post({ image: HEIC, imageMediaType: 'image/jpeg' });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'אי אפשר לקרוא תמונת HEIC. אפשר לשלוח צילום מסך, תמונת JPEG או PDF.', code: 'unsupported_file' });
    expect(jobs()).toHaveLength(0);
    expect(later).toHaveLength(0);
    expect(asked).toHaveLength(0);
  });

  it('a file the AI service calls too big ends with its own code', async () => {
    jobs().push({ id: 'j9', status: 'queued' });
    answer.error = Object.assign(new Error('request_too_large'), { status: 413 });
    await runParseJob(db.client as never, 'j9', { imageBase64: PDF, imageMediaType: 'application/pdf' }, null);
    expect(jobs()[0]).toMatchObject({ status: 'failed', error_code: 'file_too_large' });
    expect(jobs()[0].error).toBe('הקובץ גדול מדי לקריאה. אפשר לצלם שוב, לשלוח פחות עמודים או להדביק את הטקסט.');
  });

  it('an answer that is not JSON leaves no piece of itself behind', async () => {
    jobs().push({ id: 'j9', status: 'queued' });
    answer.text = 'Dana runs 12 km';
    await runParseJob(db.client as never, 'j9', { imageBase64: PDF, imageMediaType: 'application/pdf' }, null);
    expect(asked).toHaveLength(2);
    expect(jobs()[0]).toMatchObject({ status: 'failed', error_code: 'parse_failed', error: 'The answer is not JSON' });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('Dana');
  });
});
