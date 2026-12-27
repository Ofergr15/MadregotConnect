import { joinRoute } from '@/lib/join-flow/http';
import { correctRequest } from '@/lib/join-flow/requests';

export const dynamic = 'force-dynamic';

const handle = joinRoute('public/join/correct', correctRequest);

/**
 * POST /api/public/join/correct — PUBLIC, flag native_join_flow. Corrects the one request the `key` is for,
 * while it waits. Another address needs its own `proof`.
 */
export async function POST(request: Request) {
  return handle(request);
}
