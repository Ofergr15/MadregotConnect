import type { SupabaseClient } from '@supabase/supabase-js';
import { createServerClient } from '@/lib/supabase/server';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { fetchAllRows, PAGE_SIZE } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import {
  CLUB_SCOPE_ID, resolveFeature, type AthleteFacts, type EnablementRow, type FeatureKey, type Resolution,
} from './flags';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const ENABLEMENTS_TABLE = 'feature_enablements';
export const ENABLEMENT_AUDIT_TABLE = 'feature_enablement_audit';

/** What callers asked for in the same tick, per client (callers that pass none share one). Emptied before the read leaves. */
const OWN_CLIENT = {};
const askedRows = new WeakMap<object, { features: Set<FeatureKey>; read: Promise<EnablementRow[] | null> }>();
const askedFacts = new WeakMap<object, Map<string, { failed: Array<() => void>; read: Promise<AthleteFacts | null> }>>();

/**
 * Every row for one feature. A missing table (migration 191 not pasted) is "no rows" = off.
 * A route asks for many switches side by side (up to 13 on one screen, 31.12): those asked in the same tick go out as ONE
 * read. Nothing is kept after it is sent, so nobody is answered from before their own question.
 */
export async function enablementRows(feature: FeatureKey, db?: Db): Promise<EnablementRow[] | null> {
  const key: object = db ?? OWN_CLIENT;
  let asked = askedRows.get(key);
  if (!asked) {
    const features = new Set<FeatureKey>();
    const read = Promise.resolve().then(() => {
      askedRows.delete(key);
      const list = [...features];
      return list.length === 1 ? rowsOfOne(list[0], db) : enablementRowsFor(list, db);
    });
    asked = { features, read };
    askedRows.set(key, asked);
  }
  asked.features.add(feature);
  const rows = await asked.read;
  return rows && rows.filter((r) => !r.feature || r.feature === feature);
}

async function rowsOfOne(feature: FeatureKey, db: Db = createServerClient()): Promise<EnablementRow[] | null> {
  try {
    const { data, error } = await db
      .from(ENABLEMENTS_TABLE)
      .select('feature, scope_type, scope_id, enabled, set_by, set_at')
      .eq('feature', feature);
    if (error) return isMissingTable(error) ? null : [];
    return (data || []) as EnablementRow[];
  } catch {
    return [];
  }
}

/** Every row for several features in ONE round trip. Same failure rules as enablementRows. */
export async function enablementRowsFor(features: readonly FeatureKey[], db: Db = createServerClient()): Promise<EnablementRow[] | null> {
  return (await readEnablementRows(features, db)).rows;
}

/**
 * The names travel in the request ADDRESS, and all of them together no longer fit safely: over 8,000 characters, where the
 * client starts to warn and a proxy's usual line buffer (8,192) ends. So they are asked in as many parts as they need, side by
 * side: this many characters of names in one address, which leaves room for the rest of it (about 150, and 80 more when it is
 * read page by page). Pinned with the real client in featuresReadAddress.test.ts.
 */
const NAMES_IN_ONE_READ = 7600;
/** In the address every name comes with a comma, which is written there as three characters. */
const inAddress = (name: string) => encodeURIComponent(name).length + 3;

/** The names in their order, in parts that each fit one address. No names = one part with none. */
function inParts(features: readonly FeatureKey[]): FeatureKey[][] {
  const parts: FeatureKey[][] = [[]];
  let size = 0;
  for (const f of features) {
    const more = inAddress(f);
    if (size + more > NAMES_IN_ONE_READ && size > 0) { parts.push([]); size = 0; }
    parts[parts.length - 1].push(f);
    size += more;
  }
  return parts;
}

/**
 * Same read, but says whether it FAILED (any error other than "table missing", or a throw).
 * The rows are the same fail-closed answer; `failed` lets a cached caller refuse to let a
 * CDN keep that fallback (features/public, QA 24.11 Q24-5).
 * In parts it is still one answer: when one part failed, all of it failed, and no row of the others is used.
 * `onlyFor`: leaves out the personal rows of everybody but this athlete, for a caller that answers about one person. Personal
 * rows grow with every rollout, and past 1000 rows each read took a second walk (1.1.2027, GET /api/features/me).
 */
export async function readEnablementRows(
  features: readonly FeatureKey[],
  db: Db = createServerClient(),
  onlyFor?: string,
): Promise<{ rows: EnablementRow[] | null; failed: boolean }> {
  const parts = await Promise.all(inParts(features).map((names) => readRowsOnce(names, db, onlyFor)));
  if (parts.some((p) => p.failed)) return { rows: [], failed: true };
  if (parts.some((p) => !p.rows)) return { rows: null, failed: false };
  return { rows: parts.flatMap((p) => p.rows ?? []), failed: false };
}

async function readRowsOnce(features: readonly FeatureKey[], db: Db, onlyFor?: string): Promise<{ rows: EnablementRow[] | null; failed: boolean }> {
  const asked = () => {
    const q = db.from(ENABLEMENTS_TABLE).select('feature, scope_type, scope_id, enabled, set_by, set_at').in('feature', features as FeatureKey[]);
    return onlyFor ? q.or(`scope_type.neq.athlete,scope_id.eq.${onlyFor}`) : q;
  };
  try {
    const { data, error } = await asked();
    if (error) return isMissingTable(error) ? { rows: null, failed: false } : { rows: [], failed: true };
    const rows = (data || []) as EnablementRow[];
    if (rows.length < PAGE_SIZE) return { rows, failed: false };
    // A full answer is a cut one, and which rows are missing is chance: all of them again, in order, page by page.
    return { rows: await fetchAllRows<EnablementRow>((from, to) => asked()
      .order('feature').order('scope_type').order('scope_id')
      .range(from, to)), failed: false };
  } catch {
    return { rows: [], failed: true };
  }
}

/**
 * Only the CLUB-WIDE row of each feature: at most one row per key, however many athlete, squad or
 * role grants exist. For callers that answer with resolveClubScope alone (features/public), where
 * reading every scope made the query grow with each per-person rollout. The three filters are the
 * exact columns of UNIQUE (feature, scope_type, scope_id) from migration 191, so it needs no new index.
 * Same failure rules as readEnablementRows.
 */
export async function readClubEnablementRows(
  features: readonly FeatureKey[],
  db: Db = createServerClient(),
): Promise<{ rows: EnablementRow[] | null; failed: boolean }> {
  try {
    const { data, error } = await db
      .from(ENABLEMENTS_TABLE)
      .select('feature, scope_type, scope_id, enabled')
      .in('feature', features as FeatureKey[])
      .eq('scope_type', 'club')
      .eq('scope_id', CLUB_SCOPE_ID);
    if (error) return isMissingTable(error) ? { rows: null, failed: false } : { rows: [], failed: true };
    return { rows: (data || []) as EnablementRow[], failed: false };
  } catch {
    return { rows: [], failed: true };
  }
}

/** Null = no such athlete, or not read; `onFailed` is told when it is the second. One read for whoever asks in the same tick. */
export async function athleteFacts(athleteId: string, db?: Db, onFailed?: () => void): Promise<AthleteFacts | null> {
  const key: object = db ?? OWN_CLIENT;
  const people = askedFacts.get(key) ?? new Map<string, { failed: Array<() => void>; read: Promise<AthleteFacts | null> }>();
  askedFacts.set(key, people);
  let asked = people.get(athleteId);
  if (!asked) {
    const failed: Array<() => void> = [];
    const read = Promise.resolve().then(() => {
      people.delete(athleteId);
      return readAthleteFacts(athleteId, db, () => failed.forEach((tell) => tell()));
    });
    asked = { failed, read };
    people.set(athleteId, asked);
  }
  if (onFailed) asked.failed.push(onFailed);
  return asked.read;
}

async function readAthleteFacts(athleteId: string, db: Db = createServerClient(), onFailed?: () => void): Promise<AthleteFacts | null> {
  const { data } = await db
    .from('athletes')
    .select('id, group_id, role, extra_roles, is_academy')
    .eq('id', athleteId)
    .maybeSingle();
  if (!data) {
    // Pre-127 databases have no extra_roles.
    const { data: d2, error } = await db.from('athletes').select('id, group_id, role, is_academy').eq('id', athleteId).maybeSingle();
    if (error) onFailed?.();
    if (!d2) return null;
    return { id: String(d2.id), groupId: d2.group_id ? String(d2.group_id) : null, role: d2.role, isAcademy: !!d2.is_academy };
  }
  return {
    id: String(data.id),
    groupId: data.group_id ? String(data.group_id) : null,
    role: data.role,
    extraRoles: (data.extra_roles as string[] | null) ?? [],
    isAcademy: !!data.is_academy,
  };
}

/** The resolver every gated route calls. Fails CLOSED: any doubt is "off". */
export async function featureResolution(feature: FeatureKey, athleteId: string, db?: Db): Promise<Resolution> {
  const [rows, facts] = await Promise.all([enablementRows(feature, db), athleteFacts(athleteId, db)]);
  if (!rows || !facts) return { enabled: false, source: null };
  return resolveFeature(feature, rows, facts);
}

/**
 * Many features for one athlete in one parallel batch (all enablement rows, in two reads when the list is long, + the athlete).
 * Same answers as calling featureResolution per key — resolveFeature only reads its own feature's rows.
 * `onUnread`: the switches or the athlete were not read, so every "off" here is a fallback and not an answer.
 * It is told `true` when a read failed, and `false` when there is no such athlete.
 */
export async function featureResolutions(
  features: readonly FeatureKey[], athleteId: string, db?: Db, onUnread?: (failed: boolean) => void,
): Promise<Record<string, Resolution>> {
  let factsFailed = false;
  const [{ rows, failed }, facts] = await Promise.all([readEnablementRows(features, db, athleteId), athleteFacts(athleteId, db, () => { factsFailed = true; })]);
  if (failed || !facts) onUnread?.(failed || factsFailed);
  const out: Record<string, Resolution> = {};
  for (const f of features) out[f] = rows && facts ? resolveFeature(f, rows, facts) : { enabled: false, source: null };
  return out;
}

/** isFeatureEnabled for a caller that must not take a failed read for "off": null = not known. With no row on for anybody, one read. */
export async function featureKnown(feature: FeatureKey, athleteId: string, db?: Db): Promise<boolean | null> {
  const { rows, failed } = await readEnablementRows([feature], db);
  if (failed) return null;
  if (!rows?.some((r) => r.enabled)) return false;
  // By these rows: read again, a failure would look like "no rows".
  const facts = await athleteFacts(athleteId, db).catch(() => null);
  return facts ? resolveFeature(feature, rows, facts).enabled : null;
}

/** Is there a row that turns it on for anybody (for one that is off by default)? null = not known. For a job, before it reads anything else. */
export async function featureOnForAnyone(feature: FeatureKey, db: Db = createServerClient()): Promise<boolean | null> {
  const { rows, failed } = await readEnablementRows([feature], db);
  return failed ? null : !!rows?.some((r) => r.enabled);
}

export async function isFeatureEnabled(feature: FeatureKey, athleteId: string | null | undefined, db?: Db): Promise<boolean> {
  if (!athleteId) return false;
  return (await featureResolution(feature, athleteId, db)).enabled;
}

/** Academy-coach links for a page of athletes, best effort. */
export async function academyCoachIds(db: Db, athleteId: string): Promise<string[]> {
  return coachIdsOf(db, athleteId).catch(() => [] as string[]);
}
