import {
  CATEGORIES, OPT_IN_CATEGORIES, SPLIT_CATEGORIES, SPLIT_FROM, defaultsFor, isSplitCategory, type Category, type SplitCategory,
} from '@/lib/notifications/prefs';

/**
 * The five notification preference GROUPS (d0112, notifications module): what a member will see as
 * switches in the next UI round — club, coach, social, sharing, management.
 *
 * They are a view over the per-category booleans already saved in `athletes.notification_prefs`, not a
 * new storage: every existing setting keeps its exact meaning, and the send path (push.ts
 * filterByCategory / isKindMuted) keeps reading the categories. A group reads as `on` when every one of
 * its categories is on, `off` when every one is off, and `mixed` otherwise — so a member who turned off
 * only "אימוני חברי הקבוצה" still sees that choice, rather than having it rounded away.
 *
 * Writing a group writes each of its categories; nothing outside the group is touched. That is the whole
 * "without losing settings" rule, and categoriesContract.test.ts pins it for every saved combination.
 *
 * The native app mirrors this table (NotificationCategoryGroups.swift, native-private), pinned by its own
 * test against the same literal; docs/notifications-sharing.md lists it.
 */
export const PREF_GROUPS = ['club', 'coach', 'social', 'sharing', 'management'] as const;
export type PrefGroup = (typeof PREF_GROUPS)[number];

export const GROUP_CATEGORIES: Record<PrefGroup, readonly Category[]> = {
  // The club talking to you: announcements, events, the weekly program, your own training reminders.
  club: ['news', 'events', 'program', 'plan_ready', 'workouts'],
  // Your coach, one to one.
  coach: ['coach'],
  // Other members' activity and your achievements.
  social: ['teammates', 'achievements'],
  // A teammate shared a workout with you, or answered yours (lib/workout-shares).
  sharing: ['sharing'],
  // Running the club — staff only by construction.
  management: ['management'],
};

export type GroupState = 'on' | 'off' | 'mixed';

/** S21: the switches that came out of one of this group's categories (`photos` out of news): they go with it. */
const splitsOf = (group: PrefGroup): SplitCategory[] =>
  SPLIT_CATEGORIES.filter((c) => GROUP_CATEGORIES[group].includes(SPLIT_FROM[c]));

/** The group a category belongs to. Every category is in exactly one (pinned by the contract test). */
export function groupOf(category: Category | SplitCategory): PrefGroup {
  const c: Category = isSplitCategory(category) ? SPLIT_FROM[category] : category;
  for (const g of PREF_GROUPS) if (GROUP_CATEGORIES[g].includes(c)) return g;
  // Unreachable while the contract test holds; 'club' is the safest home for a new category.
  return 'club';
}

/**
 * Each group's state for this reader, from their saved prefs over their baseline (staff start social-quiet,
 * see prefs.ts STAFF_QUIET_CATEGORIES). Pure.
 */
export function groupStates(
  saved: Partial<Record<Category | SplitCategory, boolean>> | null | undefined,
  isStaff?: boolean,
): Record<PrefGroup, GroupState> {
  const base = defaultsFor(isStaff);
  const value = (c: Category) => (typeof saved?.[c] === 'boolean' ? (saved[c] as boolean) : base[c]);
  const out = {} as Record<PrefGroup, GroupState>;
  for (const g of PREF_GROUPS) {
    const vals = [
      ...GROUP_CATEGORIES[g].map(value),
      ...splitsOf(g).map((c) => (typeof saved?.[c] === 'boolean' ? (saved[c] as boolean) : value(SPLIT_FROM[c]))),
    ];
    out[g] = vals.every(Boolean) ? 'on' : vals.some(Boolean) ? 'mixed' : 'off';
  }
  return out;
}

/**
 * The saved prefs after switching one group: every category of that group set to `enabled`, every other key
 * (other categories, `language`, `quietHours`, `morningReminder`, …) exactly as it was. Pure.
 *
 * Except opt-in categories (prefs.ts OPT_IN_CATEGORIES — `plan_ready` in 'club'): switching the group ON
 * leaves them as they were, because they are on only when the member asked for them. Switching it OFF still
 * turns them off — "club off" silences the club.
 */
export function applyGroup<T extends Record<string, unknown>>(saved: T | null | undefined, group: PrefGroup, enabled: boolean): T {
  const next: Record<string, unknown> = { ...(saved || {}) };
  for (const c of GROUP_CATEGORIES[group]) {
    if (enabled && OPT_IN_CATEGORIES.includes(c)) continue;
    next[c] = enabled;
  }
  // An own choice of a split switch goes with the group too ("club off" silences the photos). Unset, it follows by itself.
  for (const c of splitsOf(group)) if (typeof next[c] === 'boolean') next[c] = enabled;
  return next as T;
}

export function isPrefGroup(v: unknown): v is PrefGroup {
  return typeof v === 'string' && (PREF_GROUPS as readonly string[]).includes(v);
}

/** Every category, grouped — the docs and the native mirror read this shape. */
export const CATEGORY_GROUP_TABLE: ReadonlyArray<{ group: PrefGroup; categories: readonly Category[] }> =
  PREF_GROUPS.map((group) => ({ group, categories: GROUP_CATEGORIES[group] }));

/** Sanity for callers that build a table from CATEGORIES (all categories are grouped). */
export const UNGROUPED_CATEGORIES: readonly Category[] = CATEGORIES.filter(
  (c) => !PREF_GROUPS.some((g) => GROUP_CATEGORIES[g].includes(c)),
);
