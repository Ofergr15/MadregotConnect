// The academy staff screen's map: five AREAS, each with its sub-tabs (mockup
// academy-manager-v5.html). It replaced a switcher of fourteen sections that a
// phone could only show four of at a time.
//
//   בית      the home
//   אנשים    מתאמנים · מועמדים · מאמנים
//   תוכניות  השבוע · ספר האימונים · השבוע בשעונים (the app's names)
//   מעקב     מוכנות · ביצוע · טסטים · תוצאות
//   שיחות    the threads
//
// Payments and settings belong to no area: they sit behind the ⚙ (manager only).
// Pure, so the deep-link mapping — every old `?tab=` value still lands somewhere
// sensible — is tested rather than trusted.

export type AcademyArea = 'home' | 'people' | 'plans' | 'track' | 'threads';

export type AcademySection =
  | 'overview'
  | 'members' | 'funnel' | 'coaches'
  | 'plans' | 'book' | 'dispatch'
  | 'readiness' | 'compliance' | 'tests' | 'results'
  | 'threads'
  | 'payments' | 'settings';

/** In the bar's order. Their names are messages: academyShell.area_<key>. */
export const AREAS: ReadonlyArray<AcademyArea> = ['home', 'people', 'plans', 'track', 'threads'];

/** The title row's heading per area (a key of academyShell). The home keeps the academy's own name. */
export const AREA_TITLE = {
  home: 'areaTitle_home',
  people: 'area_people',
  plans: 'area_plans',
  track: 'area_track',
  threads: 'area_threads',
} as const satisfies Record<AcademyArea, string>;

/** Which area a section is drawn under; null = behind the ⚙. */
export const AREA_OF: Record<AcademySection, AcademyArea | null> = {
  overview: 'home',
  members: 'people', funnel: 'people', coaches: 'people',
  plans: 'plans', book: 'plans', dispatch: 'plans',
  readiness: 'track', compliance: 'track', tests: 'track', results: 'track',
  threads: 'threads',
  payments: null, settings: null,
};

/** A section that is a sub-tab of an area; its name is academyShell.sub_<section>. */
export type AcademySubTab = Exclude<AcademySection, 'payments' | 'settings'>;

const SUB_TABS: Record<AcademyArea, ReadonlyArray<{ section: AcademySubTab; managerOnly?: boolean }>> = {
  home: [{ section: 'overview' }],
  people: [
    { section: 'members' },
    { section: 'funnel', managerOnly: true },
    { section: 'coaches', managerOnly: true },
  ],
  plans: [
    { section: 'plans' },
    { section: 'book' },
    { section: 'dispatch' },
  ],
  track: [
    // First: who is ready for more this week (trainee-experience-v2 C1).
    { section: 'readiness' },
    { section: 'compliance' },
    { section: 'tests' },
    { section: 'results' },
  ],
  threads: [{ section: 'threads' }],
};

/** The sections that are the academy manager's alone. The routes refuse a coach anyway. */
const MANAGER_ONLY = new Set<AcademySection>(['funnel', 'coaches', 'payments', 'settings']);

export function sectionAllowed(section: AcademySection, isManager: boolean): boolean {
  return isManager || !MANAGER_ONLY.has(section);
}

/** An area's sub-tabs for this viewer. A single entry means "no segmented control". */
export function subTabsOf(area: AcademyArea, isManager: boolean): AcademySubTab[] {
  return SUB_TABS[area].filter((s) => isManager || !s.managerOnly).map(({ section }) => section);
}

export function defaultSectionOf(area: AcademyArea): AcademySection {
  return SUB_TABS[area][0].section;
}

/**
 * An old `?tab=` value (or a section name) → the section it now lives in.
 *
 * Links already out in notifications and shared URLs name the fourteen old
 * sections, so every one of them keeps a home: `roster` was the old members
 * directory, `registrations` folded into the candidates, and `stats` — whose
 * numbers the home chart and the compliance tab now carry — lands on compliance.
 * A section the viewer may not see falls back to that area's first sub-tab, and
 * an unknown value to null (stay where you are).
 */
export function sectionForTab(tab: string | null | undefined, isManager: boolean): AcademySection | null {
  if (!tab) return null;
  const aliases: Record<string, AcademySection> = {
    roster: 'members',
    registrations: 'funnel',
    stats: 'compliance',
    home: 'overview',
    people: 'members',
    track: 'compliance',
  };
  const raw = aliases[tab] ?? tab;
  if (!(raw in AREA_OF)) return null;
  const section = raw as AcademySection;
  if (sectionAllowed(section, isManager)) return section;
  const area = AREA_OF[section];
  return area ? defaultSectionOf(area) : 'overview';
}
