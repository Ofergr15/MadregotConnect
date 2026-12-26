import { joinRoute } from '@/lib/join-flow/http';
import { sendRequest } from '@/lib/join-flow/requests';

export const dynamic = 'force-dynamic';

const handle = joinRoute('public/join/request', sendRequest);

/**
 * POST /api/public/join/request — PUBLIC, flag native_join_flow. The form, from an address that a code
 * (`proof`) or Apple (`apple`) proved. Under 16 stores nothing. No answer holds an age or the birth date.
 */
export async function POST(request: Request) {
  return handle(request);
}
