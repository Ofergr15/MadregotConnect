import { auth, drive } from 'googleapis/build/src/apis/drive';

/**
 * Google Drive's part of `googleapis`, and nothing else. The package's own front door loads all 300-odd Google
 * APIs: about 0.6 s, paid by every test file and every cold server function that reaches this folder.
 */
export type { drive_v3 } from 'googleapis/build/src/apis/drive';
export const google = { auth, drive };
