import { NextResponse } from 'next/server';
import { authError, mayViewAs, requireSession } from '@/lib/auth-session';
import { hasRole, seesPacksAsNumbers } from '@/lib/auth/roles';
import { coachPacksOn } from '@/lib/coach/packs-overview';
import { createServerClient } from '@/lib/supabase/server';
import { levelsFor, readGrants } from '@/lib/access/grants';
import { accessFor, DEFAULT_CONFIG } from '@/lib/club-updates/model';
import { readConfig } from '@/lib/club-updates/server';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import { packMoveRight } from '@/lib/groups/pack-move-right';
import { managesClubPacks, packManageOn, packManageRight } from '@/lib/groups/pack-manage-right';
import { mayReadInquiries } from '@/lib/admin/inquiries-access';

export const dynamic = 'force-dynamic';

// Per-caller and permission-shaped: never stored by a browser or any shared cache,
// on EVERY answer including the 401/403/500 ones. Explicit rather than left to
// force-dynamic and the Authorization header (a local production build sent no
// Cache-Control at all).
const NO_STORE = 'private, no-store';
function noStore(res: Response): Response {
  res.headers.set('Cache-Control', NO_STORE);
  return res;
}

/**
 * GET /api/me/capabilities: what the signed-in caller may do in the manager screens, so a client can
 * hide what the server would refuse. Read-only: two app_settings reads and the caller's own `inquiries_access` row, no write, no push, no mail
 * (unlike /api/auth/me). Each flag mirrors the gate of the route it stands for, nothing broader:
 *   events.manage      POST/PATCH/DELETE /api/events     isStaff ONLY (those routes do not admit a super-user)
 *   messages           /api/admin/publish/message        canApprove or grant 3 → 'publish'; grant 2 → 'draft'
 *   clubUpdates        lib/club-updates/access            accessFor(config, athleteId, admin)
 *   people.read        GET /api/admin/people, /users      isStaff || isSuperUser
 *   people.admin       admin/roles, admin/people/delete   isSuperUser || role admin
 *   approve            /api/admin/approve                 canApprove
 *   viewAs             /api/admin/view-as                 mayViewAs (the REAL session only)
 *   storyEditor        POST /api/admin/club-stories       publishGate('circle'): super/staff/approver or grant 3
 *   superUser          (owner-only rows)                  isSuperUser
 *   packs.move         POST /api/admin/pack-move          'all' admin or club coach; 'academy' academy manager; 'none'
 *   packs.manage       /api/groups, PUT and POST /api/athletes, GET /api/admin/pack-people: 'all' | 'academy' | 'academy_and_packs' | 'none'
 *                      (lib/groups/pack-manage-right.ts). Only for staff, only while `pack_manage_right` is on; absent = the routes ask for staff.
 *                      While it is off, 'academy_and_packs' alone: an academy manager whom `academy_manages_club_packs` lets move club people between packs 1-3.
 *   packs.view         GET /api/coach/packs/overview      only for an academy manager, only while that feature is on:
 *                      'numbers' = the numbers-only answer. `view` is absent for everybody else.
 *   inquiries          GET /api/admin/leads, /touch       'none' not on the personal list; 'read'; 'act' = also log a touch
 *                      (an approver on the list). lib/admin/inquiries-access.ts, the gate of both routes.
 * While an admin views as someone, the answer is that person's, with every write false: writes are
 * refused in view-as anyway (view_as_read_only).
 */
export async function GET(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return noStore(authError(auth));
    const u = auth.user;
    const viewing = !!u.viewingAsBy;
    const staff = u.isStaff || u.isSuperUser;
    const admin = u.isSuperUser || hasRole(u, 'admin');

    const db = createServerClient();
    const [grants, cfg, inquiries] = await Promise.all([
      readGrants(db),
      // Not read = off with no writers, for this one part; the rest of the answer does not depend on it.
      readConfig(db).catch((err: unknown) => { noteSwallowed('capabilities.club-updates', err); return DEFAULT_CONFIG; }),
      mayReadInquiries(db, u),
    ]);
    // publishGate passes role 'runner' to levelsFor: only the grant counts beside canApprove.
    const levels = levelsFor({ role: 'runner' }, u.athleteId ? grants[u.athleteId] : undefined);
    const level = levels.messages;
    // Mirrors publishGate('circle') in /api/admin/club-stories: its legacy rule, or grant 3.
    // Level 2 only files a draft (202), so it does not open the editor.
    const storyEditor = !viewing && (u.isSuperUser || u.isStaff || !!u.canApprove || levels.circle >= 3);
    const messages = viewing ? 'none' : u.canApprove || level >= 3 ? 'publish' : level === 2 ? 'draft' : 'none';
    const cu = accessFor(cfg, u.athleteId, admin);

    const packsAsNumbers = seesPacksAsNumbers(u) && await coachPacksOn(db);

    // Not read = not said: a client then shows what it did before the switch, and the routes answer for themselves.
    const manage = !staff ? null : await packManageOn(db).catch(() => false) ? await packManageRight(db, u) : await managesClubPacks(db, u) ? 'academy_and_packs' as const : null;

    return noStore(NextResponse.json({
      viewingAs: viewing,
      // The events routes check isStaff alone: a super-user whose row is a runner (the
      // club owner's) is refused there, so the flag must not promise it.
      events: { manage: !viewing && u.isStaff },
      messages,
      clubUpdates: { read: cu.canRead, write: !viewing && cu.canWrite, admin: !viewing && cu.admin },
      people: { read: staff, admin: !viewing && admin },
      approve: !viewing && !!u.canApprove,
      viewAs: !viewing && mayViewAs(u),
      storyEditor,
      // The club owner only (isSuperUser); never true while viewing as someone.
      superUser: !viewing && !!u.isSuperUser,
      packs: { move: packMoveRight(u), ...(manage ? { manage } : {}), ...(packsAsNumbers ? { view: 'numbers' as const } : {}) },
      inquiries: inquiries.level,
    }));
  } catch (error) {
    console.error('[me/capabilities] failed:', errorCode(error));
    return noStore(NextResponse.json({ error: 'failed' }, { status: 500 }));
  }
}
