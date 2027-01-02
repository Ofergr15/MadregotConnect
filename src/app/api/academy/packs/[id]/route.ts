import { NextResponse } from 'next/server';
import { closePack, editPack, isFailure, isId, mayEditPack, mayRenameLevel, PACK_NAME_MAX, PACK_PURPOSE_MAX, packLine, packOut, readPack } from '@/lib/academy/open-packs';
import { packGate, packNo, packSaid } from '@/lib/academy/open-packs-gate';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * PATCH /api/academy/packs/:id { name?, purpose? }, DELETE /api/academy/packs/:id: a pack the staff opened, by whoever opened it or runs the academy
 * (requireStaffCaller inside packGate). The name and the line of the six goal levels: whoever runs the academy. They are never closed (404). DELETE only closes it, and only when it is
 * empty: 409 `pack_not_empty` with how many are in it.
 */
export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  return packGate(request, async (db, caller) => {
    const b = await request.json().catch(() => null) as { name?: unknown; purpose?: unknown } | null;
    const change: { name?: string; purpose?: string | null } = {};
    if (b?.name !== undefined) {
      const name = packLine(b.name, PACK_NAME_MAX);
      if (!name) return packNo(400, 'bad_name', `name must be a line of 1 to ${PACK_NAME_MAX} characters`);
      change.name = name;
    }
    if (b?.purpose !== undefined) {
      const purpose = b.purpose === null ? null : packLine(b.purpose, PACK_PURPOSE_MAX);
      if (purpose === undefined) return packNo(400, 'bad_purpose', `purpose must be a line of 1 to ${PACK_PURPOSE_MAX} characters, or null`);
      change.purpose = purpose;
    }
    if (!Object.keys(change).length) return packNo(400, 'bad_request', 'name or purpose is required');
    const row = isId(id) ? await readPack(db, id) : null;
    if (!row || row.active === false || !(mayEditPack(caller, row) || mayRenameLevel(caller, row))) return packNo(404, 'no_such_pack', 'No such pack');
    const saved = await editPack(db, row, change);
    return isFailure(saved) ? packSaid(saved) : NextResponse.json({ pack: packOut(saved) });
  });
}

export async function DELETE(request: Request, { params }: Params) {
  const { id } = await params;
  return packGate(request, async (db, caller) => {
    const row = isId(id) ? await readPack(db, id) : null;
    if (!row || !mayEditPack(caller, row)) return packNo(404, 'no_such_pack', 'No such pack');
    if (row.active === false) return NextResponse.json({ closed: true });
    const done = await closePack(db, row);
    return isFailure(done) ? packSaid(done) : NextResponse.json(done);
  });
}
