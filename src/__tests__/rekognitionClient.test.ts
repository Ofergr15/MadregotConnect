// listFaces / deleteFaces: what Amazon answers decides whether a face row may go. The SDK is a stub.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ sent: [] as Array<{ kind: string; input: Record<string, unknown> }>, answers: [] as unknown[], signals: [] as Array<AbortSignal | undefined> }));
vi.mock('@aws-sdk/client-rekognition', () => {
  const cmd = (kind: string) => class { kind = kind; constructor(public input: Record<string, unknown>) {} };
  return {
    RekognitionClient: class { async send(c: { kind: string; input: Record<string, unknown> }, o?: { abortSignal: AbortSignal }) { h.signals.push(o?.abortSignal); h.sent.push({ kind: c.kind, input: c.input }); return h.answers.shift(); } },
    ...Object.fromEntries(['CreateCollection', 'ListCollections', 'DetectFaces', 'IndexFaces', 'SearchFaces', 'DeleteFaces', 'ListFaces'].map((k) => [`${k}Command`, cmd(k)])),
  };
});
import { deleteFaces, listFaces } from '@/lib/rekognition/client';

beforeEach(() => { h.sent = []; h.answers = []; h.signals = []; });

describe('listFaces', () => {
  it('reads every page and keeps whose face each one is', async () => {
    h.answers = [{ Faces: [{ FaceId: 'f1', ExternalImageId: 'a' }], NextToken: 'n' }, { Faces: [{ FaceId: 'f2' }] }];
    expect(await listFaces()).toEqual([{ faceId: 'f1', externalImageId: 'a' }, { faceId: 'f2', externalImageId: undefined }]);
    expect(h.sent.map((s) => s.input.NextToken)).toEqual([undefined, 'n']);
  });
  it('throws when it runs out of time, never half a list', async () => {
    h.answers = [{ Faces: [], NextToken: 'n' }];
    await expect(listFaces({ budgetMs: -1 })).rejects.toThrow('out of time');
  });
});

describe('deleteFaces', () => {
  it('gone now, or gone already, is gone', async () => {
    h.answers = [{ DeletedFaces: ['f1'], UnsuccessfulFaceDeletions: [{ FaceId: 'f2', Reasons: ['FACE_NOT_FOUND'] }] }];
    await expect(deleteFaces(['f1', 'f2'])).resolves.toBeUndefined();
  });
  it('only an id the answer leaves out is looked up: not there is gone', async () => {
    h.answers = [{ DeletedFaces: ['f1'] }, { Faces: [] }];
    await expect(deleteFaces(['f1', 'f2'])).resolves.toBeUndefined();
    expect(h.sent.map((s) => [s.kind, s.input.FaceIds])).toEqual([['DeleteFaces', ['f1', 'f2']], ['ListFaces', ['f2']]]);
  });
  it('an ordinary answer needs no second call, so no ListFaces permission', async () => {
    h.answers = [{ DeletedFaces: ['f1', 'f2'] }];
    await deleteFaces(['f1', 'f2']);
    expect(h.sent.map((s) => s.kind)).toEqual(['DeleteFaces']);
  });
  it.each([
    ['refused', { DeletedFaces: ['f1'], UnsuccessfulFaceDeletions: [{ FaceId: 'f2', Reasons: ['ASSOCIATED_TO_AN_EXISTING_USER'] }] }],
    ['not mentioned and still there', { DeletedFaces: ['f1'] }],
  ])('a face %s throws', async (_n, answer) => {
    h.answers = [answer, { Faces: [{ FaceId: 'f2' }] }];
    await expect(deleteFaces(['f1', 'f2'])).rejects.toThrow('1 of 2 not deleted');
  });
  it('a call does not run past the end the caller gives', async () => {
    h.answers = [{ DeletedFaces: ['f1'] }, { DeletedFaces: ['f1'] }];
    await deleteFaces(['f1'], Date.now() + 20); await deleteFaces(['f1']);
    await new Promise((ok) => setTimeout(ok, 60));
    expect(h.signals.map((x) => x!.aborted)).toEqual([true, false]);
  });
  it('no ids, no call', async () => { await deleteFaces([]); expect(h.sent).toEqual([]); });
});
