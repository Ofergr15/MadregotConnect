import { NextResponse } from 'next/server';
import { mayWriteClubPlan } from '@/lib/auth/roles';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { readQuestion, saveQuestion, wordsFor, type QuestionNow } from '@/lib/feedback/question-store';
import { checkWords, DEFAULT_WORDS, WORD_LIMITS } from '@/lib/feedback/question-text';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

type Db = ReturnType<typeof createServerClient>;

/**
 * For whoever may change them, also what the editor needs. An editor runs too, and under 21 their own page has our words like
 * everybody's: unless the edit page asks (`edit`), they get those, and no version, so that ours are never saved over the real ones.
 */
async function answer(db: Db, caller: VerifiedCaller, now: QuestionNow, edit: boolean) {
  const canEdit = mayWriteClubPlan(caller);
  if (!canEdit || !edit) {
    const own = await wordsFor(db, caller.athleteId, now);
    if (!canEdit || (now.words && !own)) return { custom: !!own, words: own ?? DEFAULT_WORDS, canEdit };
  }
  const words = { custom: !!now.words, words: now.words ?? DEFAULT_WORDS };
  let name: string | null = null;
  if (now.by) name = ((await db.from('athletes').select('name').eq('id', now.by).maybeSingle()).data as { name?: string | null } | null)?.name ?? null;
  return { ...words, canEdit: true, version: now.version, defaults: DEFAULT_WORDS, limits: WORD_LIMITS, changedAt: now.at, changedBy: name };
}

/**
 * GET /api/feedback-question → { custom, words, canEdit }: the words of the question after a run (item 162,
 * lib/feedback/question-text.ts). For anybody signed in. `custom: false` = nobody changed them, or the caller is under 21 (always the built-in words): `words` are the defaults
 * and an app shows its own, in its own language. A club coach, an admin or the super user also gets
 * { version, defaults, limits, changedAt, changedBy }; under 21, or not known to be older, only with `?edit=1`, which the edit page sends:
 * without it they are a runner like any other. Not read = 500, and the app shows its own words.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const edit = new URL(request.url).searchParams.get('edit') === '1';
    return NextResponse.json(await answer(db, caller, await readQuestion(db), edit));
  } catch (err) {
    console.error('feedback question: not read:', (err as { code?: string })?.code ?? (err as Error)?.name);
    return NextResponse.json({ error: 'Could not read the question', code: 'internal' }, { status: 500 });
  }
}

/**
 * PUT { words, version } → the same answer as GET. `words: null` = back to the default. `version`: as GET gave it.
 * 403 `forbidden` for anybody else. 400 `bad_words` with { field, problem }: 'empty' | 'too_long' | 'link' | 'same' | 'not_text'.
 * 409 `question_changed` with the words as they are now: somebody saved since, nothing was written.
 */
export async function PUT(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'Read only while viewing as somebody else', code: 'view_as_read_only' }, { status: 403 });
  if (!mayWriteClubPlan(caller)) return NextResponse.json({ error: 'A club coach or an admin only', code: 'forbidden' }, { status: 403 });
  const body = await request.json().catch(() => null) as { words?: unknown; version?: unknown } | null;
  if (!body || typeof body.version !== 'string' || body.words === undefined || (body.version && Number.isNaN(Date.parse(body.version)))) {
    return NextResponse.json({ error: 'words and version are required', code: 'bad_request' }, { status: 400 });
  }
  const checked = body.words === null ? null : checkWords(body.words);
  if (checked && !checked.ok) return NextResponse.json({ error: 'These words can not be saved', code: 'bad_words', field: checked.field, problem: checked.problem }, { status: 400 });
  try {
    const db = createServerClient();
    const saved = await saveQuestion(db, { words: checked?.words ?? null, seen: body.version, by: caller.athleteId });
    const now = await answer(db, caller, await readQuestion(db), true);
    return saved ? NextResponse.json(now) : NextResponse.json({ error: 'Somebody saved other words meanwhile', code: 'question_changed', ...now }, { status: 409 });
  } catch (err) {
    console.error('feedback question: not saved:', (err as { code?: string })?.code ?? (err as Error)?.name);
    return NextResponse.json({ error: 'Could not save the question', code: 'internal' }, { status: 500 });
  }
}
