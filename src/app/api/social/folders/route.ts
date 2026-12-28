import { NextResponse } from 'next/server';
import { loadOwners, logWeek, weekStartOf } from '@/lib/week-setup/server';
import { canEdit } from '@/lib/week-setup/model';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { createFolderNow, socialWeek, updateDayFolder } from '@/lib/quality-session/photos-server';
import { FolderNotClosedError, openDayFolder, reasonOf } from '@/lib/quality-session/folder-close';
import { levelsFor, readGrants } from '@/lib/access/grants';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const KINDS = ['quality', 'long', 'race', 'event'];
const tagsOf = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => t.trim().slice(0, 30)).slice(0, 8) : undefined);

// /api/social/folders — the Social screen (admin): the photo folders of the week.
//   GET  -> { configured, upcoming: [...], made: [...] }
//   POST { date, name, notifyEditors?, autoFeed?, kind?, tags?, createAt? } -> { folder }   (createAt later: scheduled)
//   PATCH { date, open: true } -> { openUntil }   (a day whose uploads were closed takes them again, until 15:00 tomorrow)
//   PATCH { date, name?, autoFeed?, skipped?, kind?, tags?, createAt? } -> { folder }   (מוצע השבוע: edit, on/off)
// The super user and admins: the screen makes folders in the club's Drive.

// …and whoever was given the photos part of Content (lib/access/grants.ts): sees → read, publishes → write.
async function gate(request: Request, min: 1 | 3 = 3) {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth) } as const;
  if (!auth.user.isSuperUser && auth.user.role !== 'admin') {
    // The grant alone (not the role floor): coaches keep exactly what they had here.
    const grant = auth.user.athleteId ? (await readGrants(createServerClient()))[auth.user.athleteId] : undefined;
    // …or the coach the admin gave the week's quality days and folders (lib/week-setup owners):
    // the Saturday screen offers them the folder, and it failed (10-24).
    const granted = levelsFor({ role: 'runner' }, grant).photos >= min;
    const owners = !granted && min === 3 && auth.user.isStaff ? await loadOwners(createServerClient()).catch(() => null) : undefined;
    if (owners === null) return { denied: NextResponse.json({ error: 'Failed to load' }, { status: 500 }) } as const;
    if (!granted && !(owners && canEdit('quality', owners, { admin: false, coach: true }))) return { denied: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const;
  }
  return { auth } as const;
}

/** The plan week (Sunday) a day's folder belongs to. */
const weekOfDate = (date: string) => weekStartOf(date);

export async function GET(request: Request) {
  const g = await gate(request, 1);
  if ('denied' in g) return g.denied;
  try {
    return NextResponse.json(await socialWeek(createServerClient()));
  } catch (err) {
    console.error('[social/folders] GET failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const body = await request.json().catch(() => ({}));
  const date = typeof body?.date === 'string' ? body.date : '';
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 120) : '';
  if (!isCalendarDate(date) || !name) return NextResponse.json({ error: 'date and name are required' }, { status: 400 });
  try {
    const folder = await createFolderNow(createServerClient(), {
      date, name,
      notifyEditors: body?.notifyEditors !== false,
      autoFeed: body?.autoFeed !== false,
      byAthleteId: g.auth.user.athleteId,
      ...(KINDS.includes(body?.kind) ? { kind: body.kind } : {}),
      ...(tagsOf(body?.tags) ? { tags: tagsOf(body?.tags) } : {}),
      ...(typeof body?.createAt === 'string' && AT.test(body.createAt) ? { createAt: body.createAt } : {}),
    });
    if (!folder) return NextResponse.json({ error: 'drive-not-configured' }, { status: 503 });
    await logWeek(createServerClient(), weekOfDate(date), { athleteId: g.auth.user.athleteId, name: g.auth.user.name }, 'quality', 'folder_made', name);
    return NextResponse.json({ folder });
  } catch (err) {
    console.error('[social/folders] POST failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to create' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const body = await request.json().catch(() => null);
  const date = typeof body?.date === 'string' ? body.date : '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date is required' }, { status: 400 });
  if (body?.open === true) {
    try {
      const out = await openDayFolder(createServerClient(), date);
      await logWeek(createServerClient(), weekOfDate(date), { athleteId: g.auth.user.athleteId, name: g.auth.user.name }, 'quality', 'folder_changed', 'נפתחה שוב להעלאה');
      return NextResponse.json(out);
    } catch (err) {
      if (err instanceof FolderNotClosedError) return NextResponse.json({ error: 'not-closed' }, { status: 409 });
      console.error(`[social/folders] opening again failed: ${reasonOf(err)}`);
      return NextResponse.json({ error: 'Failed to open' }, { status: 500 });
    }
  }
  try {
    const folder = await updateDayFolder(createServerClient(), date, {
      name: typeof body?.name === 'string' ? body.name.slice(0, 120) : undefined,
      autoFeed: typeof body?.autoFeed === 'boolean' ? body.autoFeed : undefined,
      skipped: typeof body?.skipped === 'boolean' ? body.skipped : undefined,
      kind: KINDS.includes(body?.kind) ? body.kind : undefined,
      tags: tagsOf(body?.tags),
      createAt: body?.createAt === null ? null : typeof body?.createAt === 'string' && AT.test(body.createAt) ? body.createAt : undefined,
    });
    await logWeek(createServerClient(), weekOfDate(date), { athleteId: g.auth.user.athleteId, name: g.auth.user.name }, 'quality', 'folder_changed',
      body?.skipped === true ? 'בלי תיקייה' : typeof body?.name === 'string' ? body.name.slice(0, 60) : undefined);
    return NextResponse.json({ folder });
  } catch (err) {
    console.error('[social/folders] PATCH failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
  }
}

