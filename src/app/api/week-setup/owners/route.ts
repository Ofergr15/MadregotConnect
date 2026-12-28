import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { normalizeOwners, OWNERS_KEY, SECTIONS, type Owners } from '@/lib/week-setup/model';
import { ChangedMeanwhile, changeSetting } from '@/lib/app-setting';
import { writeSetting } from '@/lib/week-setup/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// PUT /api/week-setup/owners { owners: { workouts: 'coach'|'admin'|'both', … }, seen? } — admin only.
// `seen` = the owners as this screen read them: only what was changed here is written over what stands. A part that
// somebody else changed meanwhile too = 409 `owners_changed` with the owners that stand, nothing written. Without it:
// not checked, as before.
export async function PUT(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const roles = caller.roles ?? [caller.role];
  if (!caller.isSuperUser && !roles.includes('admin')) return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  const body = await request.json().catch(() => null);
  try {
    let owners = normalizeOwners(body?.owners);
    if (body?.seen && typeof body.seen === 'object') {
      const sent = owners, seen = normalizeOwners(body.seen);
      await changeSetting<unknown>(createServerClient(), OWNERS_KEY, null, (raw) => {
        const now = normalizeOwners(raw);
        if (SECTIONS.some((s) => sent[s] !== seen[s] && now[s] !== seen[s] && now[s] !== sent[s])) throw new ChangedMeanwhile(now);
        owners = Object.fromEntries(SECTIONS.map((s) => [s, sent[s] !== seen[s] ? sent[s] : now[s]])) as Owners;
        return owners;
      });
    } else {
      await writeSetting(createServerClient(), OWNERS_KEY, owners);
    }
    return NextResponse.json({ owners });
  } catch (error) {
    if (error instanceof ChangedMeanwhile) return NextResponse.json({ error: 'The owners were changed meanwhile', code: 'owners_changed', owners: error.stands }, { status: 409 });
    console.error('[week-setup] owners failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}
