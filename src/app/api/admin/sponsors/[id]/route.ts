import { answer, bodyOf, trouble, UUID } from '@/lib/file-library/gate';
import { isVersion, readWrite } from '@/lib/sponsors/club';
import { Changed, clubSponsorsGate, editClubSponsor } from '@/lib/sponsors/club-server';
import { sponsorErr } from '@/lib/sponsors/manage-server';

export const dynamic = 'force-dynamic';

/** PATCH /api/admin/sponsors/[id] { any field of a new one } → { sponsor }. What is not in the body stays. `{ open: false }` closes, `{ open: true }` is its undo. With `ifUpdatedAt` (the `updatedAt` that was read) only over that version: another one by now = 409 `changed` with the sponsor as it is saved, and nothing written. Admin only. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await clubSponsorsGate(request);
  if (gate.out) return gate.out;
  const { id } = await params;
  if (!UUID.test(id)) return sponsorErr(404, 'not_found');
  const body = await bodyOf(request);
  const w = readWrite(body, false);
  if (!w.ok) return sponsorErr(400, 'bad_request', 'Invalid sponsor', { fields: w.fields });
  const version = body.ifUpdatedAt;
  if (version !== undefined && !isVersion(version)) return sponsorErr(400, 'bad_request', 'Invalid sponsor', { fields: ['ifUpdatedAt'] });
  if (!Object.keys(w.row).length && !Object.keys(w.benefits).length) return sponsorErr(400, 'bad_request', 'Nothing to change', { fields: [] });
  try {
    return answer({ sponsor: await editClubSponsor(gate.db, id.toLowerCase(), w.row, w.benefits, gate.me, version) });
  } catch (err) {
    if (err instanceof Changed) return sponsorErr(409, 'changed', 'changed', { sponsor: err.sponsor });
    return trouble('PATCH /api/admin/sponsors/[id]', err);
  }
}
