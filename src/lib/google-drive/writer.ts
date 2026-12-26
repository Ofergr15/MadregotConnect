import { google, type drive_v3 } from 'googleapis';

// Drive, writable — for the quality session's photo folders (#106 follow-up,
// Ofer 2026-10-18: "the evening before each quality day, a folder for its photos").
//
// The service account `madregot-photos@madregot-photos.iam.gserviceaccount.com`
// is an Editor on ONE folder of the club's Drive (SESSION_PHOTOS_DRIVE_FOLDER_ID,
// "Madregot_After_2KM") and sees nothing else. Server only; the key lives in
// Vercel's env, never in the repo. Without the env everything here is a no-op.

export function driveWriter(): drive_v3.Drive | null {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!email || !key || !process.env.SESSION_PHOTOS_DRIVE_FOLDER_ID) return null;
  return google.drive({
    version: 'v3',
    auth: new google.auth.JWT({ email, key, scopes: ['https://www.googleapis.com/auth/drive'] }),
  });
}

export interface DayFolder { id: string; link: string }

/**
 * The day's folder under the club's photos folder, created once. Found again by
 * its appProperty (the date), not by its name, so renaming it in Drive changes
 * nothing. Anyone with the link may add to it: the photographer uploads from
 * their phone without being invited first.
 */
export async function ensureDayFolder(drive: drive_v3.Drive, date: string, name: string): Promise<DayFolder> {
  const root = process.env.SESSION_PHOTOS_DRIVE_FOLDER_ID!;
  const found = await drive.files.list({
    q: `'${root}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='madregotSessionDate' and value='${date}' }`,
    fields: 'files(id,webViewLink)',
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  const hit = found.data.files?.[0];
  if (hit?.id) return { id: hit.id, link: hit.webViewLink || `https://drive.google.com/drive/folders/${hit.id}` };

  const created = await drive.files.create({
    requestBody: {
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [root],
      appProperties: { madregotSessionDate: date },
    },
    fields: 'id,webViewLink',
    supportsAllDrives: true,
  });
  const id = created.data.id!;
  await drive.permissions.create({ fileId: id, requestBody: { type: 'anyone', role: 'writer' }, supportsAllDrives: true });
  return { id, link: created.data.webViewLink || `https://drive.google.com/drive/folders/${id}` };
}

/**
 * What "anyone with the link" may do in a folder: add to it (writer) or only look (reader). The folder's permission and
 * nothing else: no file is read, moved or removed, and people who were invited by name keep what they have.
 * To reader: a link that already opens for looking only, or for nobody, stays as it is. To writer: a missing one is made.
 */
export async function setFolderPublicRole(drive: drive_v3.Drive, folderId: string, role: 'writer' | 'reader'): Promise<void> {
  const open = await publicPermission(drive, folderId);
  if (role === 'reader' ? !open || open.role === 'reader' : open?.role === 'writer') return;
  if (open?.id) await drive.permissions.update({ fileId: folderId, permissionId: open.id, requestBody: { role }, supportsAllDrives: true });
  else await drive.permissions.create({ fileId: folderId, requestBody: { type: 'anyone', role }, supportsAllDrives: true });
}

/** What "anyone with the link" may do in the folder now; null = the link opens it for nobody. */
export async function folderPublicRole(drive: drive_v3.Drive, folderId: string): Promise<string | null> {
  const open = await publicPermission(drive, folderId);
  return open ? open.role ?? 'unknown' : null;
}

async function publicPermission(drive: drive_v3.Drive, folderId: string): Promise<drive_v3.Schema$Permission | undefined> {
  let pageToken: string | undefined;
  let open: drive_v3.Schema$Permission | undefined;
  do {
    const { data }: { data: drive_v3.Schema$PermissionList } = await drive.permissions.list({
      fileId: folderId, fields: 'nextPageToken,permissions(id,type,role)', pageSize: 100, supportsAllDrives: true, ...(pageToken ? { pageToken } : {}),
    });
    open = data.permissions?.find((p) => p.type === 'anyone');
    pageToken = data.nextPageToken ?? undefined;
  } while (!open && pageToken);
  return open;
}

export interface FolderCount { folders: number; uploads: number; uploadsDayFolders: number; viewOnly: number; private: number; unknown: number }

/** How many folders sit under the club's photos folder, and what their link lets people do. Counts only: no name, no link, nothing changed. */
export async function countFoldersByAccess(drive: drive_v3.Drive, root: string): Promise<FolderCount> {
  const n: FolderCount = { folders: 0, uploads: 0, uploadsDayFolders: 0, viewOnly: 0, private: 0, unknown: 0 };
  let pageToken: string | undefined;
  do {
    const { data }: { data: drive_v3.Schema$FileList } = await drive.files.list({
      q: `'${root}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`,
      fields: 'nextPageToken,files(id,appProperties,permissions(type,role))', pageSize: 100, supportsAllDrives: true, includeItemsFromAllDrives: true,
      ...(pageToken ? { pageToken } : {}),
    });
    for (const f of data.files ?? []) {
      n.folders += 1;
      // Drive leaves the list out for a folder we may not share: not known, and not "private".
      if (!f.permissions) { n.unknown += 1; continue; }
      const role = f.permissions.find((p) => p.type === 'anyone')?.role;
      if (role === 'writer') { n.uploads += 1; if (f.appProperties?.madregotSessionDate) n.uploadsDayFolders += 1; } else if (role) n.viewOnly += 1;
      else n.private += 1;
    }
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);
  return n;
}
