/** The panel's five jobs (design/patrick/web-admin/SPEC.md). `ready` = built; the rest show "בשלב הבא". */
export const ADMIN_BASE = '/madregot-admin';

export type AdminJob = 'workouts' | 'people' | 'academy' | 'broadcast' | 'release';

export const ADMIN_JOBS: { key: AdminJob; href: string; ready: boolean }[] = [
  { key: 'workouts', href: `${ADMIN_BASE}/workouts`, ready: true },
  { key: 'people', href: `${ADMIN_BASE}/people`, ready: false },
  { key: 'academy', href: `${ADMIN_BASE}/academy`, ready: false },
  { key: 'broadcast', href: `${ADMIN_BASE}/broadcast`, ready: false },
  { key: 'release', href: `${ADMIN_BASE}/release`, ready: false },
];
