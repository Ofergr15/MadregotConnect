import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { archivedApplicants } from '@/lib/academy/manage-server';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/registrations — academy applicants and their full intake.
 * Defaults to those awaiting approval (not the archived ones); ?all=1 returns every academy registrant.
 */
export async function GET(request: Request) {
  try {
    // Applicant PII — phone numbers and the full intake questionnaire. The
    // manager's, with the rest of the funnel.
    const { denied } = await requireAcademyManager(request);
    if (denied) return denied;

    const { searchParams } = new URL(request.url);
    const all = searchParams.get('all') === '1';

    const supabase = createServerClient();
    let rows: any[] = [];
    const primary = await supabase
      .from('athletes')
      .select('id, name, email, phone, status, approved, onboarding_status, is_academy, academy_intake, garmin_auth:has_garmin, created_at')
      .eq('coach_id', COACH_ID)
      .order('created_at', { ascending: false });

    // A failed read is an error, never an empty list: "nobody is waiting" hid applicants.
    if (primary.error) throw primary.error;
    rows = (primary.data || []).filter((a: any) => a.is_academy);
    if (!all) {
      const archived = await archivedApplicants(supabase);
      rows = rows.filter((a: any) => a.approved === false && !archived.has(a.id));
    }

    const registrations = rows.map((a: any) => ({
      id: a.id,
      name: a.name,
      email: a.email,
      phone: a.phone || null,
      approved: a.approved !== false,
      hasGarmin: !!a.garmin_auth,
      onboardingStatus: a.onboarding_status || null,
      intake: a.academy_intake || null,
      createdAt: a.created_at,
    }));

    return NextResponse.json({ registrations });
  } catch (error: any) {
    console.error('Academy registrations error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load registrations' }, { status: 500 });
  }
}
