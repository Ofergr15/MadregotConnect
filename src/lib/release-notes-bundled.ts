/**
 * The release notes bundled with this build (src/content/release-notes.json, ~180 kB).
 * Server-side only: kept out of lib/release-notes.ts so the client screens that import that
 * module's helpers and types don't download the whole file (task 231). Guarded by
 * src/__tests__/dashboardBundle.test.ts.
 */
import notesJson from '@/content/release-notes.json';
import type { ReleaseNote } from '@/lib/release-notes';

export const BUNDLED_NOTES = notesJson as ReleaseNote[];
