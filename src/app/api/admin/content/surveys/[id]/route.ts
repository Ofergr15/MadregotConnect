import { requireAdminCaller } from '@/lib/auth/require-admin';
import { NextResponse } from 'next/server';
import { pushReach } from '@/lib/push';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth/self-or-staff';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';
import { requireContentLevel } from '@/lib/access/require-content';
import { cancelSurveyReminders, notifySurveyNonResponders, surveyAudienceIds } from '@/lib/surveys';
import { isReminderKind, REMINDER_KIND, reminderWho } from '@/lib/survey-reminders';
import { surveyByGroup } from '@/lib/survey-by-group';
import { SURVEY_REMIND_BODY } from '@/lib/notifications/copy';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// One poll for the staff (mockup ~/.cache/madregot/polls-proposal.html, "תוצאות חיות, מי לא
// ענה, ותזכורות"): who chose what by name (counts only on an anonymous poll), who hasn't answered by pack (and which of them have
// no push, for the WhatsApp list), the results per pack (byGroup), its push and every reminder with what it did.
//   GET  — staff (as the hub).
//   POST { action: 'remind' } — a reminder now, to whoever hasn't answered; approvers.
//   POST { action: 'close' }  — closes it now and drops the reminders still to come.

type Db = ReturnType<typeof createServerClient>;
type Survey = {
  id: string; question_he: string; options_he: string[]; closes_at: string | null; created_at: string;
  audience_type: string; audience_id: string | null; multi_answer?: boolean | null; anonymous?: boolean | null; created_by: string | null;
};
// multi_answer is migration 161, anonymous 164: a database without them retries on `*`.
const SURVEY_COLUMNS = 'id, question_he, options_he, closes_at, created_at, audience_type, audience_id, multi_answer, anonymous, created_by';

async function load(db: Db, id: string) {
  const { data, error } = await selectKnownColumns((cols) => db.from('surveys').select(cols).eq('id', id).maybeSingle(), SURVEY_COLUMNS);
  if (error) throw error;
  return data as unknown as Survey | null;
}

type Person = { id: string; name: string | null; group_id: string | null };

/** A hundred at a time: several hundred ids do not fit in one request, and it is refused. */
async function readPeople(db: Db, ids: string[]): Promise<Person[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const parts = await Promise.all(chunks.map(async (chunk) => {
    const { data, error } = await db.from('athletes').select('id, name, group_id').in('id', chunk);
    if (error) throw error;
    return (data || []) as Person[];
  }));
  return parts.flat();
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireContentLevel(request, 'surveys', 1, (u) => u.isSuperUser || u.isStaff);
  if (denied) return denied;
  const { id } = await params;
  const db = createServerClient();
  try {
    const s = await load(db, id);
    if (!s) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const asked = await surveyAudienceIds(db, s.audience_type, s.audience_id, { orThrow: true });
    const [resp, people, groupsRead, reach, notesRead, postRead] = await Promise.all([
      // Paged both: a multi-answer poll has a row per answer, and a member a row per device.
      // Not read is an error: with no answers the whole audience reads as not having answered.
      fetchAllRows<{ athlete_id: string; option_index: number; created_at: string }>((from, to) => db.from('survey_responses')
        .select('athlete_id, option_index, created_at').eq('survey_id', id).order('created_at').order('id').range(from, to)),
      readPeople(db, asked),
      db.from('groups').select('id, name'),
      // Browsers and the iPhone app, by the same choice a send makes (MG-01). null = not known.
      pushReach(asked),
      db.from('scheduled_notifications').select('id, kind, status, next_run_at, scheduled_at, last_sent_at, sent_count').eq('survey_id', id).order('next_run_at'),
      db.from('feed_items').select('id').eq('type', 'announcement').is('deleted_at', null).eq('payload->>surveyId', id).limit(1),
    ]);
    // Nor is any of these empty when it was not read: nobody would be waiting, no push would have gone out.
    for (const { error } of [groupsRead, notesRead, postRead]) if (error) throw error;
    const [groups, notes, post] = [groupsRead.data, notesRead.data, postRead.data];
    const person = new Map(people.map((p) => [p.id, p]));
    const groupName = new Map(((groups || []) as Array<{ id: string; name: string }>).map((g) => [g.id, g.name]));
    const rows = resp;
    const answered = new Set(rows.map((r) => r.athlete_id));
    const nameOf = async (ids: string[]) => {
      // Someone who answered but is outside the audience now (moved pack): still named.
      const missing = ids.filter((x) => !person.has(x));
      for (const p of await readPeople(db, missing)) person.set(p.id, p);
    };
    // An anonymous poll (164) never says who picked what — to anyone, staff and the super
    // user included (round 8, task 212): the count only, and `people` stays empty, ids too
    // (an id opens a profile). Who hasn't answered (`waiting`) stays: it is not a choice.
    const anonymous = s.anonymous === true;
    if (!anonymous) await nameOf([...answered]);
    const options = (s.options_he || []).map((option, i) => {
      const picked = rows.filter((r) => r.option_index === i);
      return {
        option,
        count: new Set(picked.map((r) => r.athlete_id)).size,
        people: anonymous ? [] : picked.map((r) => ({ id: r.athlete_id, name: person.get(r.athlete_id)?.name || '' })),
      };
    });
    // Not answered, by pack, in the packs' own order; no pack last.
    const waiting = asked.filter((x) => !answered.has(x)).map((x) => person.get(x)).filter(Boolean) as Array<{ id: string; name: string | null; group_id: string | null }>;
    const packs = [...new Set(waiting.map((p) => p.group_id))]
      .sort((a, b) => (a === null ? 1 : b === null ? -1 : (groupName.get(a) || '').localeCompare(groupName.get(b) || '', 'he', { numeric: true })))
      .map((g) => ({
        pack: g ? groupName.get(g) || null : null,
        people: waiting.filter((p) => p.group_id === g).map((p) => ({ id: p.id, name: p.name || '', push: reach ? reach.has(p.id) : null }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      }));
    const n = (notes || []) as Array<{ id: string; kind: string; status: string; next_run_at: string | null; scheduled_at: string | null; last_sent_at: string | null; sent_count: number | null }>;
    const announce = n.find((r) => r.kind === 'survey');
    return NextResponse.json({
      survey: {
        id: s.id, question: s.question_he, closesAt: s.closes_at, createdAt: s.created_at,
        open: !(Date.parse(s.closes_at ?? '') <= Date.now()),
        audience: s.audience_type, pack: s.audience_type === 'group' && s.audience_id ? groupName.get(s.audience_id) || null : null,
        multi: s.multi_answer === true, anonymous: s.anonymous === true, postId: ((post || []) as Array<{ id: string }>)[0]?.id ?? null,
      },
      asked: asked.length,
      answered: answered.size,
      options,
      waiting: packs,
      // Per pack: asked, answered and the count per option (task 154). Counts only, so anonymous polls too.
      byGroup: surveyByGroup({
        optionCount: (s.options_he || []).length,
        asked,
        responses: rows,
        groupOf: (athleteId) => person.get(athleteId)?.group_id ?? null,
        groups: (groups || []) as Array<{ id: string; name: string | null }>,
      }),
      push: announce ? { status: announce.status, sent: announce.sent_count ?? 0, at: announce.last_sent_at ?? announce.next_run_at } : null,
      reminders: n.filter((r) => isReminderKind(r.kind)).map((r) => ({
        id: r.id,
        who: reminderWho(r.kind),
        at: r.scheduled_at ?? r.next_run_at ?? r.last_sent_at,
        // 'silent' is how a reminder ends once sent (it is not an inbox item).
        state: r.status === 'scheduled' ? 'scheduled' : r.status === 'cancelled' ? 'cancelled' : 'sent',
        sent: r.sent_count ?? 0,
        // Answers that came in after it went: what the reminder bought.
        after: r.last_sent_at && r.status !== 'scheduled' ? new Set(rows.filter((x) => x.created_at > r.last_sent_at!).map((x) => x.athlete_id)).size : null,
      })),
    });
  } catch (err) {
    console.error('[admin/content/surveys/id] failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  // Q-187: acting on a club poll (close / resend) is admin-only — approvers no longer.
  const { denied, caller } = await requireAdminCaller(request);
  if (denied) return denied;
  const email = caller?.email ?? '';
  const { id } = await params;
  const db = createServerClient();
  try {
    const s = await load(db, id);
    if (!s) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const { action } = (await request.json().catch(() => ({}))) as { action?: string };
    const nowIso = new Date().toISOString();
    if (action === 'close') {
      const { error } = await db.from('surveys').update({ closes_at: nowIso }).eq('id', id);
      if (error) throw error;
      await cancelSurveyReminders(db, id);
      return NextResponse.json({ ok: true });
    }
    if (action === 'remind') {
      if (s.closes_at && Date.parse(s.closes_at) <= Date.now()) return NextResponse.json({ error: 'closed' }, { status: 400 });
      const sent = await notifySurveyNonResponders({
        surveyId: id, audienceType: s.audience_type, audienceId: s.audience_id,
        // The question is the author's own; the sentence under it is ours, in the reader's language.
        copy: (locale) => ({ title: s.question_he, body: SURVEY_REMIND_BODY[locale] }),
        tag: `survey-remind-${id}-${Date.now()}`,
      });
      // Kept as a reminder row, so the results screen lists it with the scheduled ones.
      await db.from('scheduled_notifications').insert({
        kind: REMINDER_KIND, survey_id: id, title_he: s.question_he, body_he: SURVEY_REMIND_BODY.he,
        url: `/dashboard/surveys/${id}`, audience_type: s.audience_type, audience_id: s.audience_id,
        schedule_type: 'now', scheduled_at: nowIso, next_run_at: nowIso, status: 'silent', last_sent_at: nowIso, sent_count: sent, created_by: email || null,
      });
      return NextResponse.json({ ok: true, sent });
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (err) {
    console.error('[admin/content/surveys/id] action failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
