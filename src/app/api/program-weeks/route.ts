import { invalidateShared, sharedCache, SHARED_TAGS } from '@/lib/cache/shared';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { logWeek } from '@/lib/week-setup/server';
import { requireSession, authError } from '@/lib/auth-session';
import { nativePdfUrl } from '@/lib/native/supabase-proxy';
import { isCalendarDate } from '@/lib/calendar-date';

export const dynamic = 'force-dynamic';

// The club's season program — the same rows for everyone (lib/cache/shared.ts).
// A failed read throws, so an error is never what gets cached.
const readProgramWeeks = sharedCache(async () => {
  const { data, error } = await createServerClient()
    .from('program_weeks')
    .select('*')
    .order('week_start_date', { ascending: false });
  if (error) throw new Error(error.message);
  return data;
}, ['program-weeks:v1'], { tag: SHARED_TAGS.programWeeks, revalidate: 600 });

export async function GET() {
  try {
    const rows = await readProgramWeeks();
    // *_native_url: the same PDF via our own domain (/api/native/storage/...), so the
    // native app never needs the Supabase host. Stored *_pdf_url values are unchanged.
    return NextResponse.json(
      (rows || []).map((row: any) => ({
        ...row,
        training_pdf_native_url: nativePdfUrl(row.training_pdf_url),
        nutrition_pdf_native_url: nativePdfUrl(row.nutrition_pdf_url),
      })),
    );
  } catch (err) {
    console.error('Program weeks read error:', err);
    return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
  }
}

// Staff only. This writes the club's program: it upserts program_weeks on
// week_start_date and uploads to the program-plans bucket with upsert: true, at
// a path derived purely from the week — so an unauthenticated caller could
// overwrite any published week's training and nutrition PDF. Matches the gate on
// /api/plans; GET stays open because the athlete program page reads it
// unauthenticated and the PDF URLs it returns are public bucket URLs anyway.
export async function POST(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required', code: 'forbidden' }, { status: 403 });
  }

  const supabase = createServerClient();
  const formData = await request.formData();

  const weekNumber = Number(formData.get('week_number'));
  const rawStartDate = formData.get('week_start_date') as string;
  const trainingFile = formData.get('training_pdf') as File | null;
  const nutritionFile = formData.get('nutrition_pdf') as File | null;

  if (!weekNumber || !rawStartDate) {
    return NextResponse.json(
      { error: 'Missing required fields: week_number, week_start_date' },
      { status: 400 }
    );
  }

  // The program is always Sunday → Saturday. Snap the given date back to its
  // week's Sunday and derive the range server-side, so the stored row can never
  // be reversed or start on a non-Sunday (which produced a bad duplicate week
  // before). The client-supplied date_range, if any, is ignored.
  // A real calendar day only: JS Date rolls an impossible one ("2026-02-30") into the next
  // month, so the PDFs were filed — and the week upserted — under the wrong week.
  const picked = new Date(rawStartDate + 'T00:00:00');
  if (!isCalendarDate(rawStartDate) || isNaN(picked.getTime())) {
    return NextResponse.json({ error: 'Invalid week_start_date', code: 'bad_request' }, { status: 400 });
  }
  const sunday = new Date(picked);
  sunday.setDate(picked.getDate() - picked.getDay()); // getDay(): 0 = Sunday
  const pad = (n: number) => String(n).padStart(2, '0');
  const weekStartDate = `${sunday.getFullYear()}-${pad(sunday.getMonth() + 1)}-${pad(sunday.getDate())}`;
  const saturday = new Date(sunday);
  saturday.setDate(sunday.getDate() + 6);
  const dateRange = `${pad(sunday.getDate())}.${pad(sunday.getMonth() + 1)} – ${pad(saturday.getDate())}.${pad(saturday.getMonth() + 1)}`;

  let trainingUrl: string | null = null;
  let nutritionUrl: string | null = null;

  if (trainingFile && trainingFile.size > 0) {
    const buffer = Buffer.from(await trainingFile.arrayBuffer());
    const path = `training-program/week-${weekStartDate}.pdf`;
    const { error: uploadError } = await supabase.storage
      .from('program-plans')
      .upload(path, buffer, { contentType: 'application/pdf', upsert: true });
    if (uploadError) {
      return NextResponse.json({ error: `Training upload failed: ${uploadError.message}` }, { status: 500 });
    }
    const { data: urlData } = supabase.storage.from('program-plans').getPublicUrl(path);
    trainingUrl = urlData.publicUrl;
  }

  if (nutritionFile && nutritionFile.size > 0) {
    const buffer = Buffer.from(await nutritionFile.arrayBuffer());
    const path = `nutrition-plan/week-${weekStartDate}.pdf`;
    const { error: uploadError } = await supabase.storage
      .from('program-plans')
      .upload(path, buffer, { contentType: 'application/pdf', upsert: true });
    if (uploadError) {
      return NextResponse.json({ error: `Nutrition upload failed: ${uploadError.message}` }, { status: 500 });
    }
    const { data: urlData } = supabase.storage.from('program-plans').getPublicUrl(path);
    nutritionUrl = urlData.publicUrl;
  }

  // Only the columns this request actually has a value for.
  //
  // An upsert's DO UPDATE SET names every key in the payload, so sending
  // `training_pdf_url: null` on a nutrition-only upload does not mean "leave it
  // alone" — it means "set it to NULL", and the week's training plan is gone from
  // the row while the PDF sits untouched in storage. That is not hypothetical: the
  // 2026-07-05 row has a NULL training_pdf_url and
  // program-plans/training-program/week-2026-07-05.pdf still exists, uploaded
  // 5 Jul 13:51 with a nutrition-only upload following on 6 Jul 18:04.
  //
  // The two files are uploaded independently by design — the coach gets the
  // training plan and the nutrition plan on different days — so a partial upload
  // is the normal case, not the edge one.
  const row: Record<string, unknown> = {
    week_number: weekNumber,
    date_range: dateRange,
    week_start_date: weekStartDate,
  };
  if (trainingUrl) row.training_pdf_url = trainingUrl;
  if (nutritionUrl) row.nutrition_pdf_url = nutritionUrl;

  const { data, error } = await supabase
    .from('program_weeks')
    .upsert(row, { onConflict: 'week_start_date' })
    .select()
    .single();

  if (error) {
    console.error('Program weeks save error:', error);
    return NextResponse.json({ error: 'Failed to save program week', code: 'internal' }, { status: 500 });
  }
  invalidateShared(SHARED_TAGS.programWeeks);

  // The nutrition PDF of the club's week, in the week's log (lib/week-setup, 10-24).
  if (nutritionUrl) await logWeek(supabase, String(data?.week_start_date ?? rawStartDate).slice(0, 10), { athleteId: auth.user.athleteId, name: auth.user.name }, 'nutrition', 'nutrition_uploaded');
  return NextResponse.json(data, { status: 201 });
}
