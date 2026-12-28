import { randomUUID } from 'node:crypto';
import { answer, bodyOf, trouble, UUID } from '@/lib/file-library/gate';
import { readWrite } from '@/lib/sponsors/club';
import { addClubSponsor, clubSponsorsGate, listClubSponsors } from '@/lib/sponsors/club-server';
import { sponsorErr } from '@/lib/sponsors/manage-server';

export const dynamic = 'force-dynamic';

/** GET /api/admin/sponsors → { sponsors } — the club's list, open and closed, with every audience's text. Admin only; behind `club_sponsors` (off = 404). */
export async function GET(request: Request) {
  const gate = await clubSponsorsGate(request);
  if (gate.out) return gate.out;
  try {
    return answer({ sponsors: await listClubSponsors(gate.db) });
  } catch (err) {
    return trouble('GET /api/admin/sponsors', err);
  }
}

/** POST /api/admin/sponsors { id?, name, kind?, open?, signed?, sortOrder?, logo?, benefits? } → { sponsor }. Only the name is needed; closed unless it says open. The same `id` again is the same sponsor. */
export async function POST(request: Request) {
  const gate = await clubSponsorsGate(request);
  if (gate.out) return gate.out;
  const body = await bodyOf(request);
  const w = readWrite(body, true);
  if (body.id !== undefined && !(typeof body.id === 'string' && UUID.test(body.id))) return sponsorErr(400, 'bad_request', 'Invalid sponsor', { fields: ['id'] });
  if (!w.ok) return sponsorErr(400, 'bad_request', 'Invalid sponsor', { fields: w.fields });
  try {
    return answer({ sponsor: await addClubSponsor(gate.db, typeof body.id === 'string' ? body.id.toLowerCase() : randomUUID(), w.row, w.benefits, gate.me) });
  } catch (err) {
    return trouble('POST /api/admin/sponsors', err);
  }
}
