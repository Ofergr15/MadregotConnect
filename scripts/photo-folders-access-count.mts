// One-off: how many of the club's old photo folders still take uploads through their link. Prints counts, never a name or a
// link, and changes nothing in Drive. Logic: countFoldersByAccess, src/lib/google-drive/writer.ts.
//
//   npx tsx ./scripts/photo-folders-access-count.mts          # DRY RUN: says what it would read, Drive is not called
//   npx tsx ./scripts/photo-folders-access-count.mts --read   # reads the folders' permissions and prints the counts
// Needs GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY and SESSION_PHOTOS_DRIVE_FOLDER_ID in .env.local.
import { countFoldersByAccess, driveWriter } from '@/lib/google-drive/writer';

process.loadEnvFile('.env.local');
const drive = driveWriter();
if (!drive) { console.error('Drive is not configured in .env.local'); process.exit(1); }
if (!process.argv.includes('--read')) {
  console.log("Dry run. With --read: lists the folders directly under the club's photos folder with their permissions, and prints five counts. Nothing is changed.");
  process.exit(0);
}
const n = await countFoldersByAccess(drive, process.env.SESSION_PHOTOS_DRIVE_FOLDER_ID!);
console.log(`folders: ${n.folders}`);
console.log(`take uploads through the link: ${n.uploads} (made for a session day: ${n.uploadsDayFolders})`);
console.log(`view only: ${n.viewOnly}`);
console.log(`no public link: ${n.private}`);
console.log(`not known: ${n.unknown}`);
