import { answer, bodyOf, trouble } from '@/lib/file-library/gate';
import { clubSponsorsGate, startLogo } from '@/lib/sponsors/club-server';

export const dynamic = 'force-dynamic';

/** POST /api/admin/sponsors/logo { name, size } → { logo, url, contentType } — PUT the picture to `url` with that type, then save the sponsor with `logo`: the save looks at it in storage. Admin only. */
export async function POST(request: Request) {
  const gate = await clubSponsorsGate(request);
  if (gate.out) return gate.out;
  const body = await bodyOf(request);
  try {
    return answer(await startLogo(gate.db, body.name, body.size));
  } catch (err) {
    return trouble('POST /api/admin/sponsors/logo', err);
  }
}
