import { internalErrorBody } from '@/lib/api-error';
import { requireAdminCaller } from '@/lib/auth/require-admin';
import { errorCode, notSetUp, staffList } from '@/lib/health-declaration/service';
import { isMissingTable } from '@/lib/supabase/schema-drift';

export const dynamic = 'force-dynamic';

/**
 * Who signed today's health declaration and who did not, for admins: { version, members: [{ athleteId, name, status, version, signedAt }] }.
 * Never an answer. 404 while the switch is off or the text is not written.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireAdminCaller(request);
    return denied ?? (await staffList(caller));
  } catch (error) {
    if (isMissingTable(error)) return notSetUp();
    console.error('[admin/health-declaration] failed:', errorCode(error));
    return Response.json(internalErrorBody('The list could not be read'), { status: 500 });
  }
}
