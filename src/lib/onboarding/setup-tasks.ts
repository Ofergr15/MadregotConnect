// ═════════════════════════════════════════════════════════════════════════════
// Profile-setup completeness — the % behind the setup card on /dashboard/profile.
//
// Pure and shared: the API route feeds it a row, the client renders what comes
// back. Nothing here reads the network or the DOM, so the scoring rules are
// testable on their own (src/__tests__/setupTasks.test.ts).
//
// WHY THIS EXISTS: signup only ever asks for name, email, an optional pace group
// and Garmin credentials. Every other field on the athlete row has simply never
// been requested of anyone — measured across all 28 club members, 26 have no
// phone, no birth date and no sizes, and 16 have no photo. Nothing is broken;
// nobody was ever asked.
// ═════════════════════════════════════════════════════════════════════════════

/** Tasks that count toward the percentage — things the athlete can act on. */
export const SETUP_TASK_KEYS = ['watch', 'photo', 'personalInfo', 'sizes', 'notifications'] as const;
export type SetupTaskKey = (typeof SETUP_TASK_KEYS)[number];

/**
 * Shown on the checklist but NOT scored.
 *
 * `paceGroup` is the coach's call, not the athlete's — 9 of 28 members are
 * unassigned, and holding someone's 100% hostage to a decision they can't make
 * turns the card into a nag about somebody else's task.
 *
 * `activeShoe` is scored out because literally 0 of 28 members have one: keeping
 * it in the denominator would cap the entire club below 100% forever, which is
 * how a progress indicator teaches people to ignore it.
 */
export const SETUP_INFO_KEYS = ['paceGroup', 'activeShoe'] as const;
export type SetupInfoKey = (typeof SETUP_INFO_KEYS)[number];

/** The athlete columns the score reads, already normalised by the API route. */
export interface SetupInput {
  /** True only when there are real credentials — see hasWorkingSource below. */
  hasGarminAuth: boolean;
  hasStravaAuth: boolean;
  /** The DECLARED source. Never sufficient on its own; see below. */
  dataSource: string | null;
  avatarUrl: string | null;
  phone: string | null;
  birthDate: string | null;
  gender: string | null;
  shirtSize: string | null;
  /** Migration 100. Null on every row until members answer — see the Sizes task. */
  pantsSize: string | null;
  tightsSize: string | null;
  socksSize: string | null;
  shoeSize: string | null;
  /** Devices a push can go to: browsers and the iPhone app (lib/push pushReach). */
  pushSubscriptions: number;
  groupName: string | null;
  hasActiveShoe: boolean;
}

export interface SetupTask {
  key: SetupTaskKey;
  done: boolean;
  /** Optional render hints for the row's sublabel. */
  /** `missing`: the empty fields, in the order the form shows them — the row deep-links to the first. */
  meta?: { source?: string; filled?: number; total?: number; missing?: string[] };
}

export interface SetupInfoItem {
  key: SetupInfoKey;
  done: boolean;
  /** `true` = waiting on somebody else, so it reads as pending, not as a task. */
  waiting: boolean;
  meta?: { groupName?: string };
}

export interface SetupState {
  tasks: SetupTask[];
  info: SetupInfoItem[];
  doneCount: number;
  totalCount: number;
  /** 0–100, rounded. */
  pct: number;
  /** First unfinished task, for the card's "next up" line. null when finished. */
  nextKey: SetupTaskKey | null;
  /** Every scored task done — the card may show its celebration. */
  allDone: boolean;
}

/**
 * Is the activity feed actually going to sync?
 *
 * `data_source` is NOT the answer, and this is the trap worth spelling out: all
 * 28 club members have `data_source` set (24 garmin, 4 strava) but only 17 have
 * credentials behind it. Scoring on `data_source` would tell the other 11 that
 * they're connected while nothing syncs. Only the credential columns count.
 */
export function hasWorkingSource(input: Pick<SetupInput, 'hasGarminAuth' | 'hasStravaAuth'>): boolean {
  return input.hasGarminAuth || input.hasStravaAuth;
}

function filled(...values: Array<string | null | undefined>): number {
  return values.filter((v) => !!v && String(v).trim() !== '').length;
}

function missing(fields: Array<[string, string | null | undefined]>): string[] {
  return fields.filter(([, v]) => !v || String(v).trim() === '').map(([k]) => k);
}

export interface SetupOptions {
  /**
   * Drop the kit-sizes task entirely — not shown, not scored, not the "next up".
   *
   * For the admin account (e7951e14: "הוא לא צריך להגדיר מידות וכאלה"). The club's
   * kit order is something the admin COLLECTS; being chased for four of their own
   * sizes by the checklist they built to chase everybody else is the kind of small
   * nonsense that makes an admin stop reading their own screens. It is excluded
   * rather than pre-completed, so the percentage stays honest — four tasks out of
   * four, not five with one quietly forgiven.
   */
  skipSizes?: boolean;
  /**
   * In the academy and in no club group: the pace group ("דבוקת קצב") is a club pack they
   * will never be put in, so its row would wait forever. Left out.
   */
  academyOnly?: boolean;
}

export function computeSetupState(input: SetupInput, options: SetupOptions = {}): SetupState {
  const connected = hasWorkingSource(input);
  // Phone is not counted (App Review 5.1.1(v)): it is optional, so it must not hold the item open.
  const personalFilled = filled(input.birthDate, input.gender);
  // Five, not two. The club orders shirts, pants, tights and socks, and until 100
  // only the shirt was ever asked for — so this task deliberately reopens for
  // members who had already "finished" it. That reopening IS the mechanism: the
  // checklist row is how an existing member gets asked for the other three, since
  // nobody is going to fill in a registration form they already submitted.
  const sizesFilled = filled(
    input.shirtSize, input.pantsSize, input.tightsSize, input.socksSize, input.shoeSize,
  );

  const tasks: SetupTask[] = ([
    {
      key: 'watch',
      done: connected,
      // The declared source rides along either way: when it's set but there are
      // no credentials, that IS the useful thing to say ("Garmin, not synced").
      meta: input.dataSource ? { source: input.dataSource } : undefined,
    },
    { key: 'photo', done: !!input.avatarUrl },
    { key: 'personalInfo', done: personalFilled === 2, meta: { filled: personalFilled, total: 2,
      missing: missing([['birthDate', input.birthDate], ['gender', input.gender]]) } },
    { key: 'sizes', done: sizesFilled === 5, meta: { filled: sizesFilled, total: 5,
      missing: missing([['shoeSize', input.shoeSize], ['shirtSize', input.shirtSize], ['pantsSize', input.pantsSize],
        ['tightsSize', input.tightsSize], ['socksSize', input.socksSize]]) } },
    // A live subscription row, not the notification_prefs toggles: prefs default
    // to on for everyone, so they say nothing about whether the browser ever
    // granted permission. Worth knowing that a row still isn't proof of
    // DELIVERY either — Apple returns 201 for endpoints it has silently
    // orphaned — so this claims "enabled", never "working".
    { key: 'notifications', done: input.pushSubscriptions > 0 },
  ] as SetupTask[]).filter((task) => !(options.skipSizes && task.key === 'sizes'));

  const info: SetupInfoItem[] = [
    {
      key: 'paceGroup',
      done: !!input.groupName,
      waiting: !input.groupName,
      meta: input.groupName ? { groupName: input.groupName } : undefined,
    },
    { key: 'activeShoe', done: input.hasActiveShoe, waiting: false },
  ].filter((item) => !(options.academyOnly && item.key === 'paceGroup')) as SetupInfoItem[];

  const doneCount = tasks.filter((t) => t.done).length;
  const totalCount = tasks.length;

  return {
    tasks,
    info,
    doneCount,
    totalCount,
    pct: Math.round((doneCount / totalCount) * 100),
    nextKey: tasks.find((t) => !t.done)?.key ?? null,
    allDone: doneCount === totalCount,
  };
}
