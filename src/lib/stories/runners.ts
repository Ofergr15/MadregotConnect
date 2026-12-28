import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { youthAthleteIds } from '@/lib/youth/world';
import { israelToday } from '@/lib/utils';
import { readStorySettings, storyGateMany, type StoryFeature, type StorySettingsRow } from './gate';
import { assertNotPreview, claimPush, effectiveFor, pushDueAt, readInstances, type CustomText } from './instances';
import { annualPeriod, recentBirthday } from './schedule';
import type { BirthdayStory, YearRowsPool } from '@/lib/birthday-year/server';
import { addDaysIso, yearWindow } from '@/lib/birthday-year/stats';
import type { TickLedger } from '@/lib/cron/tick-ledger';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * The cron side of the birthday and annual stories (called from /api/cron/tick on every
 * tick, not once a day: a per-person publish time — 07:30, "דחה למחר" — must be honoured).
 *
 * Order per person: the gate (state, testers, active, opt-out) → the overrides
 * (skipped / enabled=false narrow it) → the publish window (no push before publish_at,
 * none more than 3h after it — no backfill) → min runs → the claim. The claim is the
 * idempotency: the story_instances UNIQUE key + `pushed_at IS NULL`, so a tick that runs
 * twice sends once. Before 157 is pasted it falls back to a per-person ledger tag.
 */

type Db = SupabaseClient;
export type Ledger = Pick<TickLedger, 'already' | 'sendOnce'>;

export interface RunnerDeps {
  readSettings: (f: StoryFeature) => Promise<StorySettingsRow | null>;
  gateMany: (f: StoryFeature, ids: string[]) => Promise<Set<string>>;
  loadBirthday: (db: Db, athleteId: string, today: string, pool?: YearRowsPool | null) => Promise<BirthdayStory | null>;
  loadAnnual: (db: Db, athleteId: string, year: number, today: string, pool?: YearRowsPool | null) => Promise<BirthdayStory | null>;
  /** Every due story's runs in one read (Sentry WEB-6). Absent or failing: each story reads its own. */
  preload?: (db: Db, athleteIds: string[], from: string, to: string) => Promise<YearRowsPool>;
  notify: (o: { athleteId: string; kind: string; copy: (l: 'he' | 'en') => { title: string; body: string }; url: string; tag: string; locale?: 'he' | 'en' }) => Promise<unknown>;
  /** Every due person's notification language in one read (Sentry WEB-6). Absent: notify reads each its own. */
  locales?: (athleteIds: string[]) => Promise<Map<string, 'he' | 'en'>>;
}

async function defaultDeps(): Promise<RunnerDeps> {
  const { loadStory, loadAnnualStory, preloadYearRows } = await import('@/lib/birthday-year/server');
  const { notifyAthlete, localesForAthletes } = await import('@/lib/push');
  return {
    readSettings: (f) => readStorySettings(f),
    gateMany: (f, ids) => storyGateMany(f, ids),
    loadBirthday: (db, id, today, pool) => loadStory(db, id, today, { lookbackDays: 31, pool }),
    loadAnnual: loadAnnualStory,
    preload: preloadYearRows,
    notify: (o) => notifyAthlete(o as never),
    locales: localesForAthletes,
  };
}

const pushText = (base: { title: string; body: string }, ct: CustomText | null, locale: string) =>
  locale === 'he' && ct ? { title: ct.push_title || base.title, body: ct.push_body || base.body } : base;

interface Candidate { id: string; period: string }

async function runFor(
  db: Db, feature: 'birthday' | 'annual', now: Date, ledger: Ledger, deps: RunnerDeps,
  candidates: Candidate[],
  load: (c: Candidate, today: string, pool: YearRowsPool | null) => Promise<BirthdayStory | null>,
  /** The span of runs a candidate's story reads, for the one batched read. */
  windowOf: (c: Candidate, today: string) => { from: string; to: string },
  copy: (story: BirthdayStory, locale: 'he' | 'en') => { title: string; body: string },
  url: string,
): Promise<number> {
  const settings = await deps.readSettings(feature);
  if (!settings || settings.state === 'off' || settings.state === 'self' || candidates.length === 0) return 0;
  const today = israelToday(now);
  const gated = await deps.gateMany(feature, candidates.map((c) => c.id));
  const open = candidates.filter((c) => gated.has(c.id));
  if (open.length === 0) return 0;
  const { map } = await readInstances(db, feature, open.map((c) => c.period)).catch(() => ({ map: new Map(), ready: false }));
  const due = open.filter((c) => {
    const inst = map.get(`${c.id}:${c.period}`) ?? null;
    return pushDueAt(effectiveFor(settings, c.period, inst), now, inst?.pushed_at);
  });
  if (due.length === 0) return 0;
  // One read of every due story's runs, instead of one per story (Sentry WEB-6). A story whose
  // window the pool does not cover, or a failed read, falls back to reading its own.
  let pool: YearRowsPool | null = null;
  if (deps.preload) {
    const spans = due.map((c) => windowOf(c, today)).filter((w) => w.from <= w.to);
    if (spans.length) {
      const from = spans.reduce((m, w) => (w.from < m ? w.from : m), spans[0].from);
      const to = spans.reduce((m, w) => (w.to > m ? w.to : m), spans[0].to);
      pool = await deps.preload(db, due.map((c) => c.id), from, to).catch((err) => {
        console.error(`story ${feature} preload failed:`, errorCode(err));
        return null;
      });
    }
  }
  // The languages, on the first push, for everyone due: one read, not one inside each notify.
  // A person the read did not answer gets Hebrew, as notificationLocaleFor gives them.
  let locales: Promise<Map<string, 'he' | 'en'> | null> | null = null;
  const localeOf = async (id: string): Promise<{ locale?: 'he' | 'en' }> => {
    if (!deps.locales) return {};
    locales ??= deps.locales(due.map((c) => c.id)).catch(() => null);
    const map = await locales;
    return map ? { locale: map.get(id) ?? 'he' } : {};
  };
  let sent = 0;
  for (const c of due) {
    const inst = map.get(`${c.id}:${c.period}`) ?? null;
    try {
      const story = await load(c, today, pool);
      if (!story || story.birthday !== c.period) continue;
      const withRuns = effectiveFor(settings, c.period, inst, story.stats.runs);
      if (!withRuns.on || story.stats.runs === 0) continue;
      if (story.config?.published === false) continue; // legacy per-story switch: can only close
      const tag = `story:${feature}:${c.id}:${c.period}`;
      const claim = await claimPush(db, c.id, feature, c.period, now);
      if (claim === 'taken') continue;
      const tell = async () => {
        assertNotPreview({ preview: false });
        await deps.notify({
          athleteId: c.id,
          kind: feature === 'birthday' ? 'birthday_year' : 'annual_story',
          copy: (locale) => pushText(copy(story, locale), withRuns.customText, locale),
          url,
          tag,
          ...(await localeOf(c.id)),
        });
        return 1;
      };
      if (claim === 'no_table') {
        if ((await ledger.already(tag)) !== false || (await ledger.sendOnce(tag, tell)) === null) continue;
      } else await tell();
      sent++;
    } catch (err) {
      console.error(`story ${feature} push ${c.id} failed:`, errorCode(err));
    }
  }
  return sent;
}

/** Every tick from 06:00: birthday people whose story is due now. */
export async function runBirthdayStoryPushes(db: Db, now: Date, ledger: Ledger, deps?: RunnerDeps): Promise<number> {
  const d = deps ?? (await defaultDeps());
  const today = israelToday(now);
  const settings = await d.readSettings('birthday');
  if (!settings || settings.state === 'off' || settings.state === 'self') return 0;
  const { data } = await db.from('athletes').select('id, birth_date')
    .eq('coach_id', COACH_ID).eq('status', 'active').not('birth_date', 'is', null);
  const candidates: Candidate[] = [];
  for (const a of (data || []) as Array<{ id: string; birth_date: string | null }>) {
    const period = recentBirthday(a.birth_date, today, 31);
    if (period) candidates.push({ id: a.id, period });
  }
  const { birthdayYearCopy } = await import('@/lib/notifications/copy');
  return runFor(db, 'birthday', now, ledger, { ...d, readSettings: async () => settings }, candidates,
    (c, t, pool) => d.loadBirthday(db, c.id, t, pool),
    (c, t) => {
      // loadStory's window: the year before the birthday, stopping at yesterday.
      const w = yearWindow(c.period);
      return { from: w.from, to: w.to < t ? w.to : addDaysIso(t, -1) };
    },
    (s, locale) => birthdayYearCopy(locale, { name: s.name, km: s.stats.km }),
    '/feed?birthdayYear=1');
}

/**
 * Every tick: the annual story, from Dec 31 at its time (18:00) while January lasts. Never to
 * youth. When who is youth is not known, this tick sends nothing and claims nothing, so the
 * next tick inside the push window (3h from the publish time) does the whole round.
 */
export async function runAnnualStoryPushes(db: Db, now: Date, ledger: Ledger, deps?: RunnerDeps): Promise<number> {
  const d = deps ?? (await defaultDeps());
  const today = israelToday(now);
  const settings = await d.readSettings('annual');
  const period = annualPeriod(today, settings?.annual_date || '12-31');
  if (!period || !settings) return 0;
  const { data } = await db.from('athletes').select('id').eq('coach_id', COACH_ID).eq('status', 'active');
  const youth = await youthAthleteIds(db);
  if (youth.failed) {
    console.error('story annual push: the youth list could not be read; nothing sent this tick');
    return 0;
  }
  const candidates = ((data || []) as { id: string }[]).filter((a) => !youth.ids.has(a.id)).map((a) => ({ id: a.id, period }));
  const year = Number(period.slice(0, 4));
  return runFor(db, 'annual', now, ledger, { ...d, readSettings: async () => settings }, candidates,
    (c, t, pool) => d.loadAnnual(db, c.id, year, t, pool),
    (c, t) => ({ from: `${year}-01-01`, to: c.period <= t ? c.period : addDaysIso(t, -1) }),
    (s, locale) => (locale === 'he'
      ? { title: `🏁 ${s.name}, השנה שלך בריצה`, body: `${s.stats.km.toLocaleString('en-US')} ק״מ ב־${year}. לחיצה לצפייה.` }
      : { title: `🏁 ${s.name}, your year of running`, body: `${s.stats.km.toLocaleString('en-US')} km in ${year}. Tap to see it.` }),
    '/feed?annualStory=1');
}
