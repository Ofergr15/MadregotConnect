/**
 * AWS Rekognition face recognition client.
 *
 * Design: every face detected in every run photo is indexed in the collection
 * at process time (so searching by FaceId is fast and cheap later). Reference
 * faces (selfie or coach-labeled) are also indexed with ExternalImageId=athleteId,
 * which is what lets SearchFaces(referenceId) find all matching detected faces
 * in one API call — the cheap retroactive backfill.
 *
 * Two classes of indexed face:
 *   - detected: indexed to support similarity search; no ExternalImageId
 *   - reference: indexed with ExternalImageId = athlete UUID; used to backfill
 */

import {
  RekognitionClient,
  CreateCollectionCommand,
  ListCollectionsCommand,
  DetectFacesCommand,
  IndexFacesCommand,
  SearchFacesCommand,
  DeleteFacesCommand,
  ListFacesCommand,
  type BoundingBox,
} from '@aws-sdk/client-rekognition';

const COLLECTION_ID = process.env.REKOGNITION_COLLECTION_ID || 'madregot-runners';

const client = new RekognitionClient({
  region: process.env.AWS_REGION || 'us-east-1',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});

export async function ensureCollection(): Promise<void> {
  const { CollectionIds } = await client.send(new ListCollectionsCommand({}));
  if (CollectionIds?.includes(COLLECTION_ID)) return;
  await client.send(new CreateCollectionCommand({ CollectionId: COLLECTION_ID }));
}

export interface FaceBoundingBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DetectedFaceBox {
  boundingBox: FaceBoundingBox;
  confidence: number; // 0-100, face detection confidence
}

/**
 * Detects all faces in an image and returns their bounding boxes.
 * This is the first step for group photos — then crop each box and index separately.
 */
export async function detectFaces(buffer: Buffer): Promise<DetectedFaceBox[]> {
  await ensureCollection();
  const { FaceDetails } = await client.send(new DetectFacesCommand({
    Image: { Bytes: new Uint8Array(buffer) },
    Attributes: ['DEFAULT'],
  }));

  return (FaceDetails ?? [])
    .filter(f => f.BoundingBox && (f.Confidence ?? 0) >= 80)
    .map(f => ({
      boundingBox: normBox(f.BoundingBox!),
      confidence: f.Confidence ?? 0,
    }));
}

/**
 * Indexes a single face into the collection and returns its Rekognition FaceId.
 *
 * @param buffer  - JPEG/PNG of a single cropped face
 * @param externalImageId - if provided, this face is a *reference* face (selfie or
 *   coach-labeled crop). Set to the athlete's UUID string. If omitted, the face is
 *   indexed as a *detected* face (no athlete link in the collection).
 */
export async function indexFace(
  buffer: Buffer,
  externalImageId?: string
): Promise<string> {
  await ensureCollection();
  const { FaceRecords } = await client.send(new IndexFacesCommand({
    CollectionId: COLLECTION_ID,
    Image: { Bytes: new Uint8Array(buffer) },
    MaxFaces: 1,
    QualityFilter: 'AUTO',
    DetectionAttributes: [],
    ...(externalImageId ? { ExternalImageId: externalImageId } : {}),
  }));

  const faceId = FaceRecords?.[0]?.Face?.FaceId;
  if (!faceId) throw new Error('No face detected or quality too low');
  return faceId;
}

export interface FaceMatch {
  faceId: string;
  similarity: number; // 0-100
  externalImageId?: string; // set when the match is a reference face
}

/**
 * Searches the collection for faces matching a known FaceId.
 * Used for: (1) auto-tagging a new detected face against enrolled references,
 * and (2) the retroactive backfill when a new reference face is enrolled.
 *
 * Returns matches with similarity >= threshold (default 80%).
 */
export async function searchByFaceId(
  faceId: string,
  threshold = 80,
  maxFaces = 4096
): Promise<FaceMatch[]> {
  await ensureCollection();
  const { FaceMatches } = await client.send(new SearchFacesCommand({
    CollectionId: COLLECTION_ID,
    FaceId: faceId,
    MaxFaces: maxFaces,
    FaceMatchThreshold: threshold,
  }));

  return (FaceMatches ?? []).map(m => ({
    faceId: m.Face!.FaceId!,
    similarity: m.Similarity!,
    externalImageId: m.Face?.ExternalImageId ?? undefined,
  }));
}

export async function deleteFace(faceId: string): Promise<void> {
  await client.send(new DeleteFacesCommand({
    CollectionId: COLLECTION_ID,
    FaceIds: [faceId],
  }));
}

/** One call to Amazon may not hold a whole request: the routes that erase faces have more to do after it. */
const CALL_MS = 10_000;
/** ... and not past `until`, when the caller has one. */
const signal = (until = Infinity) => AbortSignal.timeout(Math.max(0, Math.min(CALL_MS, until - Date.now())));

export interface ListedFace { faceId: string; externalImageId?: string }

/**
 * Faces in the collection with the athlete each was enrolled for (ExternalImageId; none on a face from a run
 * photo). `faceIds`: only these, and one that is not there is simply not in the answer. Without it, the whole
 * collection. Needs `rekognition:ListFaces`. Throws rather than answer with part of the list.
 */
export async function listFaces(opts: { faceIds?: string[]; budgetMs?: number; until?: number } = {}): Promise<ListedFace[]> {
  const until = Math.min(Date.now() + (opts.budgetMs ?? 20_000), opts.until ?? Infinity);
  const out: ListedFace[] = [];
  let next: string | undefined;
  do {
    if (Date.now() > until) throw new Error('listFaces: out of time');
    const r = await client.send(new ListFacesCommand({
      CollectionId: COLLECTION_ID, MaxResults: 4096,
      ...(opts.faceIds ? { FaceIds: opts.faceIds } : {}), ...(next ? { NextToken: next } : {}),
    }), { abortSignal: signal(opts.until) });
    for (const f of r.Faces ?? []) if (f.FaceId) out.push({ faceId: f.FaceId, externalImageId: f.ExternalImageId ?? undefined });
    next = r.NextToken;
  } while (next);
  return out;
}

/**
 * Deletes these faces, and throws unless every one of them is gone (now, or already). Only an id the answer does
 * not mention at all is looked up (listFaces), so an ordinary deletion needs no permission but DeleteFaces.
 */
export async function deleteFaces(faceIds: string[], until?: number): Promise<void> {
  if (!faceIds.length) return;
  const r = await client.send(new DeleteFacesCommand({ CollectionId: COLLECTION_ID, FaceIds: faceIds }), { abortSignal: signal(until) });
  const gone = new Set(r.DeletedFaces ?? []);
  const refused = new Set<string>();
  for (const f of r.UnsuccessfulFaceDeletions ?? []) if (f.FaceId) (f.Reasons?.includes('FACE_NOT_FOUND') ? gone : refused).add(f.FaceId);
  const unsaid = faceIds.filter((id) => !gone.has(id) && !refused.has(id));
  const left = refused.size + (unsaid.length ? (await listFaces({ faceIds: unsaid, until })).length : 0);
  if (left) throw new Error(`deleteFaces: ${left} of ${faceIds.length} not deleted`);
}

// ─── helpers ────────────────────────────────────────────────────────────────

function normBox(b: BoundingBox): FaceBoundingBox {
  return {
    left: b.Left ?? 0,
    top: b.Top ?? 0,
    width: b.Width ?? 0,
    height: b.Height ?? 0,
  };
}
