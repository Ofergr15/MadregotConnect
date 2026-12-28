import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { planBuilderConfig } from '@/lib/plan-builder/constants';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { staff } from '@/lib/plan-builder/route-helpers';

export const dynamic = 'force-dynamic';

/** GET → the builder's fixed settings. Switch `coach_plan_deadline`: the usual hour is Saturday 18:00. */
export async function GET(req: NextRequest) {
  const { denied } = await staff(req);
  if (denied) return denied;
  return NextResponse.json(planBuilderConfig(await clubSwitchOn('coach_plan_deadline', createServerClient())));
}
