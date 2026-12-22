import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 23.12: the flags that are ON by default because the work is finished, one JSON file per group in fixtures/flags-on:
 * { "<flag>": "<audience>" }, where "everyone" means no DEFAULT_AUDIENCE entry. Written by hand, never derived from
 * flags.ts, so a default that moves without its fixture still fails the pin tests.
 */
const DIR = join(__dirname, '../fixtures/flags-on');

export function flagsOnGroup(group: string): Record<string, string> {
  return JSON.parse(readFileSync(join(DIR, `${group}.json`), 'utf8')) as Record<string, string>;
}

export function flagsOn(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(DIR)) if (f.endsWith('.json')) Object.assign(out, flagsOnGroup(f.slice(0, -5)));
  return out;
}

/** Which of the test callers each audience reaches. Spelled out, so a wider rule in defaultReaches() fails here. */
export const REACHES: Record<string, readonly string[]> = {
  everyone: ['runner', 'viewer', 'u21', 'coach', 'academyCoach', 'academyManager', 'approver', 'admin', 'adminApprover', 'owner'],
  member: ['runner', 'coach', 'academyCoach', 'academyManager', 'approver', 'admin', 'adminApprover', 'owner'],
  staff: ['coach', 'academyCoach', 'academyManager', 'approver', 'admin', 'adminApprover', 'owner'],
  coach: ['coach', 'approver', 'admin', 'adminApprover', 'owner'],
  approver: ['approver', 'adminApprover', 'owner'],
  academy_manager: ['academyManager', 'admin', 'adminApprover', 'owner'],
  admin: ['admin', 'adminApprover', 'owner'],
  admin_approver: ['adminApprover', 'owner'],
};

export interface TestCaller {
  email: string; isSuperUser: boolean; canApprove: boolean; isStaff: boolean; athleteId: string; role: string; roles: string[]; isCoreRunner: boolean;
}
export const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
export const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002';
const as = (role: string, isStaff: boolean, over: Partial<TestCaller> = {}): TestCaller => ({
  email: `${role}@example.test`, isSuperUser: false, canApprove: false, isStaff, athleteId: ME, role, roles: [role], isCoreRunner: false, ...over,
});
export const CALLERS: Record<string, TestCaller> = {
  runner: as('runner', false),
  viewer: as('viewer', false),
  u21: as('u21', false),
  coach: as('coach', true),
  academyCoach: as('academy_coach', true),
  academyManager: as('runner', true, { roles: ['runner', 'academy_manager'] }),
  approver: as('coach', true, { canApprove: true }),
  admin: as('admin', true),
  adminApprover: as('admin', true, { canApprove: true }),
  owner: as('admin', true, { isSuperUser: true, canApprove: true }),
};
