import { clientIp } from '@/lib/academy/intake';
import { POST as oneTimeEntry } from '@/app/api/public/signup/status/route';
import { answer, joinRoute, refuse } from '@/lib/join-flow/http';
import { standingOf, waitingBody } from '@/lib/join-flow/person';
import { rowOfKey } from '@/lib/join-flow/requests';
import { CODE_FRESH_MS, signProof } from '@/lib/join-flow/tokens';
import { rateLimited } from '@/lib/onboarding/signup-status';
import { groupDisplayName, resolveGroup } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const handle = joinRoute('public/join/status', async (db, body, request) => {
  if (rateLimited(`join:${clientIp(request.headers)}`)) return refuse('too-many', 429);
  const open = await rowOfKey(db, body.key);
  if (!open) return refuse('key', 401);
  const { row, provenAt } = open;
  if (rateLimited(`join:${row.id}`)) return refuse('too-many', 429);

  const { data: athlete, error } = row.athlete_id
    ? await db.from('athletes').select('id, status, approved, group_id').eq('id', row.athlete_id).maybeSingle()
    : { data: null, error: null };
  if (error) throw error;
  const standing = athlete ? null : await standingOf(db, row.email);
  const member = athlete
    ? athlete.approved === true && athlete.status !== 'removed' && athlete.status !== 'disconnected'
    : standing?.is === 'member';
  const closed = athlete ? athlete.approved === true && !member : standing?.is === 'closed';

  if (closed) return answer({ ok: true, state: 'closed' });
  if (member) {
    const out: Record<string, unknown> = { ok: true, state: 'approved' };
    const groupId = athlete ? athlete.group_id : standing?.is === 'member' ? standing.member.group_id : null;
    if (groupId) {
      const { data: g } = await db.from('groups').select('id, name').eq('id', groupId).maybeSingle();
      if (g) out.group = { id: g.id, name: groupDisplayName(g.name), index: resolveGroup(g.name).index };
    }
    const own = (body.request && typeof body.request === 'object' ? body.request : {}) as { id?: unknown; secret?: unknown };
    if (row.status === 'approved' && own.id === row.id && typeof own.secret === 'string') {
      const res = await oneTimeEntry(new Request(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify({ id: own.id, secret: own.secret }) }));
      // Not checked now. "approved" is final for the app and would cost the phone its one-time entry, so it asks again.
      if (res.status >= 500 || res.status === 429) return answer((await res.json()) as object, res.status);
      const entry = res.ok ? ((await res.json()) as { session?: unknown }) : {};
      if (entry.session) out.session = entry.session;
    }
    return answer(out);
  }
  if (row.status === 'pending') return answer({ ...waitingBody(row, row.email, provenAt), key: undefined });
  if (row.status === 'rejected') {
    // A new request needs an address that was proven lately; without `proof` the app asks for a code.
    return answer({ ok: true, state: 'declined', ...(Date.now() - provenAt < CODE_FRESH_MS ? { proof: signProof(row.email, provenAt) } : {}) });
  }
  return refuse('key', 401);
});

/**
 * POST /api/public/join/status { key, request? } — PUBLIC, flag native_join_flow. The waiting screen on any phone.
 * A `key` never opens a session. The phone that sent the form also has `request`, and its one-time entry is
 * today's own (/api/public/signup/status), called as is.
 */
export async function POST(request: Request) {
  return handle(request);
}
