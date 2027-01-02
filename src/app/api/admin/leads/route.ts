import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { inquiryFor, mayReadInquiries } from '@/lib/admin/inquiries-access';
import { INQUIRIES_CARD_FEATURE, inquiryCards } from '@/lib/admin/inquiries-card';
import { formReads, SIGNUP_ANSWERS_FEATURE } from '@/lib/admin/signup-answers';
import { NotRead, readInquiries } from '@/lib/admin/leads-server';
import { filterLeads, leadTimeline } from '@/lib/admin/leads';
import { ACCOUNT_JOIN_FEATURE, mayJoinAccounts } from '@/lib/admin/account-join';
import { SIGNUP_TWINS_FEATURE } from '@/lib/admin/signup-twins';
import { twinMarks, type TwinMarks } from '@/lib/admin/signup-twins-server';
import { u21ContactSwitch } from '@/lib/u21/contact-server';
import { mayMoveToU21 } from '@/lib/u21/move-server';
import { isFeatureEnabled } from '@/lib/features/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/admin/leads?stage=&track=&from=&to= — who is at which signup stage,
// across the club form, the academy intake and U21, one row per person
// (lib/admin/leads.ts), each with its timeline: the mails sent, the onboarding
// events and the staff's own touches.
//
// Only for a person on the personal list `inquiries_access`; what they get inside
// follows their role (lib/admin/inquiries-access.ts). Not on it = 403, view-as
// included. Recipients are never copied into the timeline.
// With `native_mgmt_signup_answers` on as well, a card says what the person asked for and wrote in the form, for whoever
// reads that form already (lib/admin/signup-answers.ts).
// Never persisted on the device: see NEVER_PERSIST in lib/swr-persist.ts.
//
// `?card=1` with `native_inquiries_card` on (the 25.12 drawing): each row also says
// what the card shows (lib/admin/inquiries-card.ts), no row carries a number
// (GET ./contact gives one, on a tap), and what was not read is named. Without
// either, the answer is exactly what it was.
//
// A failed read is a 503 (lib/admin/leads-server.ts says when, and why).
// ═════════════════════════════════════════════════════════════════════════════

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    const access = await mayReadInquiries(db, caller);
    if (access.level === 'none') return NextResponse.json({ error: 'forbidden', code: 'not_on_list' }, { status: 403 });

    const { searchParams } = new URL(request.url);
    const query = {
      stage: searchParams.get('stage'),
      track: searchParams.get('track'),
      from: searchParams.get('from'),
      to: searchParams.get('to'),
    };
    if (query.track && !['club', 'academy', 'u21'].includes(query.track)) {
      return NextResponse.json({ error: 'track must be club, academy or u21' }, { status: 400 });
    }

    const now = new Date().toISOString();
    const card = searchParams.get('card') === '1' && await isFeatureEnabled(INQUIRIES_CARD_FEATURE, caller.athleteId, db).catch(() => false);
    const { leads, rows, approved, lastStep, under21, marks, notRead, compare } = await readInquiries(db, access, now, { timeline: true, partial: card });

    const viewing = !!caller.viewingAsBy;
    const wanted = filterLeads(leads, query);
    const answers = card && await isFeatureEnabled(SIGNUP_ANSWERS_FEATURE, caller.athleteId, db).catch(() => false);
    const more = card ? await inquiryCards(db, wanted, { view: access.view, viewing }, { approved, lastStep, under21 }, now, answers ? formReads(caller) : undefined) : null;
    // Maybe the same person as somebody else (lib/admin/signup-twins.ts): for whoever approves. Not read = said, never shown as "nobody".
    let pairs: TwinMarks | null = null;
    // Joining two ACCOUNTS is an admin's (api/admin/account-join): for them also somebody who was let in is compared with the members.
    let accountJoin = false;
    const unread: string[] = [];
    if (card && access.level === 'act' && await isFeatureEnabled(SIGNUP_TWINS_FEATURE, caller.athleteId, db).catch(() => false)) {
      accountJoin = !viewing && mayJoinAccounts(caller) && await isFeatureEnabled(ACCOUNT_JOIN_FEATURE, caller.athleteId, db).catch(() => false);
      try { pairs = await twinMarks(db, { leads, approved, under21, compare }, accountJoin); } catch (err) {
        console.error('[admin/leads] who signed up twice was not read:', errorCode(err));
        unread.push('twins');
      }
    }
    const out = wanted.map((lead) => {
      const timeline = leadTimeline(lead, rows);
      const lastEmail = timeline.find((t) => t.kind === 'email')?.at ?? null;
      const row = inquiryFor({ ...lead, lastEmail, timeline }, access);
      if (!more) return row;
      const card = more.cards.get(lead.ref) ?? null;
      // The request the card's approval decides on: the first one of the row.
      const mark = marks.get(lead.signupIds[0]);
      const [twins, joined, accounts] = [pairs?.twins.get(lead.ref), pairs?.merged.get(lead.ref), pairs?.accounts.get(lead.ref)];
      return { ...row, phone: null, card: card && { ...card, ...(mark ? { requestMark: mark } : {}), ...(twins ? { twins } : {}), ...(joined ? { joined } : {}), ...(accounts ? { joinedAccounts: accounts } : {}) } };
    });

    // Who may move somebody to the U21 track (POST /api/u21/move): the app offers it only to them.
    const u21Moves = mayMoveToU21(caller) && (await u21ContactSwitch(db)) === 'on';
    const extra = more ? {
      // Who may change what is what it is today; this only says it, so that nobody is shown a button that refuses them.
      may: { approve: access.level === 'act', academy: !viewing && access.view !== 'names' && isAcademyManager(caller), ...(accountJoin ? { accountJoin: true } : {}) },
      packs: access.level === 'act' ? more.packs : [],
      notRead: [...notRead, ...more.notRead, ...unread],
    } : {};
    return NextResponse.json({ leads: out, canApprove: access.level === 'act', ...(u21Moves ? { u21Moves } : {}), at: now, ...extra }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('Failed to build the leads list:', errorCode(err));
    return NextResponse.json({ error: 'Failed to build the leads list' }, { status: err instanceof NotRead ? 503 : 500 });
  }
}
