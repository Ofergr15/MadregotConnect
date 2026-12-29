import { describe, expect, it } from 'vitest';
import {
  PUSH_CATALOG, catalogLocale, msg, placeholdersOf,
  academyMomentTitle, academyReadNudgeCopy, championsPendingCopy, coreWelcomeCopy, daySessionWatchCopy,
  draftDecisionCopy, draftRequestCopy, photosImportCopy, photosTaggedCopy, planChangedStaffCopy, planParsedCopy,
  planPublishedCopy, planReadyCopy, podiumApprovalCopy, podiumDeliveredCopy, podiumLockedCopy, podiumOpenCopy,
  podiumReminderCopy, podiumUpdateCopy, cheerTitle, qualitySessionCopy, watchSyncCopy, weekPlanUploadedCopy, weekSectionsDoneCopy,
  type CatalogKey, type WeekSection,
  eventTimeLabel, feedbackReason, nameOr, planLockReleaseCopy,
} from '@/lib/notifications/catalog';
import { normalizeNotificationLocale } from '@/lib/notifications/locale';
import { openCopy } from '@/lib/podium/notify';
import { welcomeCopy } from '@/lib/core-runner-add';
import { nudgeCopy } from '@/lib/academy/read-nudge';
import type { PodiumRound } from '@/lib/podium/model';

/**
 * SC-5: the he/en push catalog.
 *
 * The `legacy*` helpers below are the send sites' expressions copied verbatim
 * from origin/main before the move (844b86767). Comparing against them, rather
 * than against re-typed strings, is what makes "Hebrew readers receive the same
 * bytes" a checked claim.
 */

const KEYS = Object.keys(PUSH_CATALOG) as CatalogKey[];
const HEBREW = /[֐-׿]/;

describe('catalog parity', () => {
  it.each(KEYS)('%s has he and en with the same slots', (key) => {
    const entry = PUSH_CATALOG[key];
    expect(Object.keys(entry).sort()).toEqual(['en', 'he']);
    expect(entry.he.trim()).not.toBe('');
    expect(entry.en.trim()).not.toBe('');
    expect(placeholdersOf(entry.en)).toEqual(placeholdersOf(entry.he));
  });

  it.each(KEYS)('%s: the English line has no Hebrew in it', (key) => {
    expect(PUSH_CATALOG[key].en).not.toMatch(HEBREW);
  });

  it('no Hebrew line carries a gender slash', () => {
    for (const key of KEYS) expect(PUSH_CATALOG[key].he, key).not.toMatch(/[א-ת]\/[א-ת]/);
  });
});

describe('locale selection and fallback', () => {
  it('fills slots and leaves none behind', () => {
    expect(msg('en', 'photos.import.body', { date: '12.12' })).toBe('Photos from the 12.12 run are ready to view');
    expect(msg('en', 'photos.import.body')).not.toContain('{');
  });

  it.each([undefined, null, '', 'fr', 'EN', 'en-US', 42, ['en']])('an unknown locale (%j) gets Hebrew', (bad) => {
    expect(catalogLocale(bad)).toBe('he');
    expect(msg(bad, 'photos.import.title')).toBe('📸 תמונות חדשות עלו!');
  });

  it('a stored regional value is normalized first, then chosen', () => {
    // localeFromPrefs normalizes 'en-US' → 'en' before any builder sees it.
    expect(msg(normalizeNotificationLocale('en-US'), 'photos.import.title')).toBe('📸 New photos are up!');
    expect(msg(normalizeNotificationLocale('xx'), 'photos.import.title')).toBe('📸 תמונות חדשות עלו!');
  });
});

// ── legacy expressions (origin/main, verbatim) ────────────────────────────
const shekel = (n: number) => `₪${Math.round(n)}`;
const heWhen = (iso: string) => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

const round = { id: 'r1', title: 'הזמנת דצמבר', budget: 120, locksAt: '2026-12-17T18:00:00.000Z' } as unknown as PodiumRound;

describe('top-20 kinds: Hebrew is unchanged, English is picked for an English reader', () => {
  it('1 podium_round (open)', () => {
    const legacy = { title: `🛒 ${round.title} פתוחה`, body: `ג׳לים, וופלים ומשקאות מפודיום, עד ${shekel(round.budget)} לכל אחד. אפשר להזמין עד ${heWhen(round.locksAt)}.` };
    expect(openCopy(round, {})).toEqual(legacy);
    expect(openCopy(round, {}, 'he')).toEqual(legacy);
    const en = openCopy(round, {}, 'en');
    expect(en.title).toBe('🛒 הזמנת דצמבר is open');
    expect(en.body).toMatch(/^Gels, waffles and drinks from Podium, up to ₪120 each\. Orders are open until Thursday/);
    // The admin's own wording wins in every language.
    expect(openCopy(round, { notify_title: ' Custom ', notify_body: 'B' }, 'en')).toEqual({ title: 'Custom', body: 'B' });
    expect(podiumOpenCopy('he', { round: 'X', budget: '₪1', until: 'U' }).title).toBe('🛒 X פתוחה');
  });

  it('2 podium_reminder', () => {
    const until = heWhen(round.locksAt);
    expect(podiumReminderCopy('he', { round: round.title, until, hasDraft: true })).toEqual({
      title: '⏰ ההזמנה שלך מפודיום עוד לא נשלחה', body: `יש לך סל שמחכה. צריך ללחוץ "שליחה" עד ${until}.`,
    });
    expect(podiumReminderCopy('he', { round: round.title, until, hasDraft: false })).toEqual({
      title: `⏰ ${round.title} נסגרת מחר`, body: `מי שרוצה ג׳לים ותזונה מפודיום, אפשר להזמין עד ${until}.`,
    });
    expect(podiumReminderCopy('en', { round: 'Dec', until: 'Thu', hasDraft: false }).title).toBe('⏰ Dec closes tomorrow');
  });

  it('3 podium_locked', () => {
    const legacy = (sent: number, items: number, total: number, over: number) => ({
      title: `🔒 ${round.title} נסגרה`,
      body: `${sent} הזמנות · ${items} פריטים · ≈${shekel(total)}.${over ? ` ${over} מעל התקציב.` : ''} הקובץ לפודיום מוכן.`,
    });
    for (const over of [0, 2]) {
      expect(podiumLockedCopy('he', { round: round.title, orders: 9, items: 31, total: shekel(1234.4), over })).toEqual(legacy(9, 31, 1234.4, over));
    }
    expect(podiumLockedCopy('en', { round: 'Dec', orders: 9, items: 31, total: '₪1234', over: 2 }).body)
      .toBe('9 orders · 31 items · ≈₪1234. 2 over budget. The Podium file is ready.');
  });

  it('4 plan_published / plan_changed (runners)', () => {
    expect(planPublishedCopy('he', { week: '2026-12-27', changed: false, body: null })).toEqual({ title: 'תוכנית חדשה', body: 'התוכנית לשבוע של 27.12 עלתה' });
    expect(planPublishedCopy('he', { week: '2026-12-27', changed: true, body: 'יום ג׳ — שינוי' })).toEqual({ title: 'עדכון בתוכנית', body: 'יום ג׳ — שינוי' });
    // An empty change list stayed an empty body before the move; it still does.
    expect(planPublishedCopy('he', { week: '2026-12-27', changed: true, body: '' }).body).toBe('');
    expect(planPublishedCopy('en', { week: '2026-12-27', changed: false, body: null })).toEqual({ title: 'New plan', body: 'The plan for the week of 27.12 is up' });
    expect(planPublishedCopy('en', { week: '2026-12-27', changed: false, body: 'x'.repeat(500) }).body).toHaveLength(400);
  });

  it('5 plan_changed (staff)', () => {
    expect(planChangedStaffCopy('he', { week: '2026-12-27', body: 'b' })).toEqual({ title: 'התוכנית עודכנה', body: 'b' });
    expect(planChangedStaffCopy('en', { week: '2026-12-27', body: 'b' }).title).toBe('The plan was updated');
  });

  it('6 plan_ready', () => {
    const week = '2026-12-20';
    expect(planReadyCopy('he', { week })).toEqual({ title: 'התוכנית לשבוע עלתה', body: `התוכנית לשבוע של ${week.split('-').reverse().slice(0, 2).join('.')} מחכה לך` });
    expect(planReadyCopy('en', { week }).body).toBe('The plan for the week of 20.12 is waiting for you');
  });

  it('7 academy_week_moment', () => {
    const legacy = (name: string | null, kind: 'plan' | 'prep_tue' | 'prep_fri' | 'summary') => {
      const first = String(name || '').split(/\s+/)[0] || 'המאמן';
      return { plan: `${first}: התוכנית לשבוע`, prep_tue: `${first}: ההכנה למחר`, prep_fri: `${first}: ההכנה למחר`, summary: `${first}: סיכום השבוע` }[kind];
    };
    for (const kind of ['plan', 'prep_tue', 'prep_fri', 'summary'] as const) {
      expect(academyMomentTitle('he', { kind, coachName: 'יעל כהן' })).toBe(legacy('יעל כהן', kind));
      expect(academyMomentTitle('he', { kind, coachName: null })).toBe(legacy(null, kind));
    }
    expect(academyMomentTitle('en', { kind: 'summary', coachName: 'Yael Cohen' })).toBe('Yael: the week in review');
    expect(academyMomentTitle('en', { kind: 'plan', coachName: '' })).toBe("Your coach: this week's plan");
  });

  it('8 academy_read_nudge', () => {
    expect(nudgeCopy('יעל כהן', 'moment')).toEqual({ title: 'יעל: עוד לא קראת', body: 'יש הודעה לשבוע הזה. לוקח דקה.' });
    expect(nudgeCopy(null, 'pack')).toEqual({ title: 'המאמן: התוכנית לשבוע כבר כאן', body: 'כדאי להציץ לפני האימון הבא.' });
    expect(nudgeCopy('Yael', 'moment', 'en').title).toBe("Yael: you haven't read this yet");
    expect(academyReadNudgeCopy('en', { coachName: null, context: 'pack' }).title).toBe("Your coach: this week's plan is here");
  });

  it('9 champions_pending', () => {
    const legacy = (n: number) => ({ title: '🏆 אלופי המדרגות', body: `${n === 1 ? 'תוצאה אחת מחכה' : `${n} תוצאות מחכות`} לאישור שלך` });
    for (const n of [1, 4]) expect(championsPendingCopy('he', { count: n })).toEqual(legacy(n));
    expect(championsPendingCopy('en', { count: 4 })).toEqual({ title: '🏆 Stair champions', body: '4 results are waiting for your approval' });
  });

  it('10 quality_session', () => {
    const legacy = (name: string | null, n: number) => ({
      title: `📸 ${name || 'אימון האיכות'} של הבוקר`,
      body: n ? `${n} כבר סיימו. לבחור ריצה מכל דבוקה ולשתף.` : 'לבחור ריצה מכל דבוקה ולשתף.',
    });
    for (const [name, n] of [['אינטרוולים', 7], [null, 0]] as const) expect(qualitySessionCopy('he', { workout: name, finished: n })).toEqual(legacy(name, n));
    expect(qualitySessionCopy('en', { workout: null, finished: 3 })).toEqual({ title: "📸 This morning's quality session", body: '3 have finished. Pick a runner from each pack and share.' });
  });

  it('11 photos_import', () => {
    expect(photosImportCopy('he', { date: '2026-12-12' })).toEqual({ title: '📸 תמונות חדשות עלו!', body: 'תמונות מהריצה בתאריך 2026-12-12 זמינות לצפייה' });
    expect(photosImportCopy('en', { date: '2026-12-12' }).title).toBe('📸 New photos are up!');
  });

  it('12 watch_sync', () => {
    expect(watchSyncCopy('he')).toEqual({ title: 'האימון של מחר נשלח ל־Garmin', body: 'פתחו את Garmin Connect לרגע כדי שיסונכרן לשעון' });
    expect(watchSyncCopy('en').title).toBe("Tomorrow's session was sent to Garmin");
  });

  it('13 day_session_watch', () => {
    const legacy = (ok: number, total: number) => ({
      title: `נשלח ל־Garmin אצל ${ok} מתוך ${total}`,
      body: ok === total ? 'האימון נשלח ל־Garmin של כולם. הוא יופיע בשעון אחרי סנכרון' : `${total - ok} לא קיבלו. נגיעה כדי לראות מי ולשלוח שוב`,
    });
    for (const [ok, total] of [[5, 5], [3, 5]]) expect(daySessionWatchCopy('he', { ok, total })).toEqual(legacy(ok, total));
    expect(daySessionWatchCopy('en', { ok: 3, total: 5 })).toEqual({ title: 'Sent to Garmin for 3 of 5', body: "2 didn't get it. Tap to see who and send again" });
  });

  it('14 week_setup_done (plan uploaded)', () => {
    const w = '2026-12-20';
    expect(weekPlanUploadedCopy('he', { week: w, name: 'אופיר' })).toEqual({
      title: `📋 התכנית לשבוע ${Number(w.slice(8, 10))}.${Number(w.slice(5, 7))} עלתה`,
      body: 'הועלתה על ידי אופיר · אפשר להמשיך בסידור השבוע — תזונה, ימי איכות, התראות וסקרים',
    });
    expect(weekPlanUploadedCopy('en', { week: '2026-01-04', name: 'Ofir' }).title).toBe('📋 The plan for the week of 4.1 is up');
  });

  it('15 week_setup_done (sections ready)', () => {
    const LABEL: Record<WeekSection, string> = { workouts: 'האימונים', nutrition: 'התזונה', quality: 'ימי האיכות', notifications: 'ההתראות', polls: 'הסקרים', message: 'ההודעה' };
    const legacy = (name: string | null, sections: WeekSection[]) => ({
      title: `${name || 'המאמן'}: ${sections.map((s) => LABEL[s]).join(' ו')} לשבוע מוכנים ✅`,
      body: 'פותחים את "סידור השבוע" וממשיכים: התראות, סקרים וההודעה',
    });
    for (const [name, sections] of [['דנה', ['workouts', 'nutrition']], [null, ['message']], ['רון', ['workouts', 'quality', 'polls']]] as const) {
      expect(weekSectionsDoneCopy('he', { name, sections: [...sections] })).toEqual(legacy(name, [...sections]));
    }
    expect(weekSectionsDoneCopy('en', { name: 'Dana', sections: ['workouts', 'nutrition', 'polls'] }).title).toBe('Dana: Workouts, nutrition and polls ready for the week ✅');
    expect(weekSectionsDoneCopy('en', { name: null, sections: ['message'] }).title).toBe('The coach: The message ready for the week ✅');
  });

  it('16 podium_update (answer, edit, order-for, delivered)', () => {
    const legacy = (kind: 'approved' | 'rejected' | 'edited' | 'orderedFor', total: number, budget: number, actorName?: string) => {
      const over = Math.max(0, total - budget);
      return {
        approved: { title: '✅ ההזמנה שלך מפודיום אושרה', body: over > 0 ? `סה״כ ${shekel(total)}. נשאר להעביר את ההפרש: ${shekel(over)}.` : `סה״כ ${shekel(total)}.` },
        rejected: { title: 'ההזמנה שלך מפודיום מעל התקציב', body: `צריך להוריד ל-${shekel(budget)} או לדבר עם המועדון.` },
        edited: { title: '✏️ ההזמנה שלך מפודיום עודכנה', body: `המועדון עדכן את ההזמנה. סה״כ עכשיו ${shekel(total)}.` },
        orderedFor: { title: `🛒 הזמנה עבורך מפודיום · ${actorName || 'המועדון'}`, body: `סה״כ ${shekel(total)} מתוך ${shekel(budget)}. אפשר לראות ולשנות עד הסגירה.` },
      }[kind];
    };
    for (const kind of ['approved', 'rejected', 'edited', 'orderedFor'] as const) {
      for (const [total, actor] of [[150, 'נועה'], [90, undefined]] as const) {
        const over = Math.max(0, total - 120);
        expect(podiumUpdateCopy('he', { kind, total: shekel(total), budget: shekel(120), over: over > 0 ? shekel(over) : null, actor })).toEqual(legacy(kind, total, 120, actor));
      }
    }
    expect(podiumUpdateCopy('en', { kind: 'orderedFor', total: '₪90', budget: '₪120', over: null, actor: null }).title).toBe('🛒 A Podium order for you · The club');

    const legacyDelivered = (got: number, ordered: number, missingValue: number, owes: number) => [
      ordered - got > 0 ? `קיבלת ${got} מתוך ${ordered} פריטים. ${ordered - got} לא הגיעו מהחנות (${shekel(missingValue)}).` : `קיבלת את כל ${got} הפריטים.`,
      owes > 0 ? `להעביר למועדון: ${shekel(owes)}.` : '',
    ].filter(Boolean).join(' ');
    for (const [got, ordered, mv, owes] of [[5, 7, 24, 30], [7, 7, 0, 0], [7, 7, 0, 12]]) {
      expect(podiumDeliveredCopy('he', { got, ordered, missingValue: shekel(mv), owes: owes > 0 ? shekel(owes) : null }))
        .toEqual({ title: '📦 ההזמנה שלך מפודיום אצלך', body: legacyDelivered(got, ordered, mv, owes) });
    }
    expect(podiumDeliveredCopy('en', { got: 5, ordered: 7, missingValue: '₪24', owes: '₪30' }).body)
      .toBe("You got 5 of 7 items. 2 didn't arrive from the store (₪24). To transfer to the club: ₪30.");
  });

  it('17 podium_approval — the one listed Hebrew change: no gender slash', () => {
    const he = podiumApprovalCopy('he', { name: 'דנה', total: '₪150', budget: '₪120', diff: '₪30' });
    expect(he.title).toBe('💳 דנה מעל התקציב בפודיום');
    // Was: "₪150 מתוך ₪120. ההפרש ₪30 עליו/ה. צריך לאשר."
    expect(he.body).toBe('₪150 מתוך ₪120. ההפרש ₪30 על דנה. צריך לאשר.');
    expect(podiumApprovalCopy('en', { name: 'Dana', total: '₪150', budget: '₪120', diff: '₪30' }).body).toBe('₪150 of ₪120. Dana covers the ₪30 difference. Needs your approval.');
  });

  it('18 content_draft (request and answer)', () => {
    const legacyReq = (byName: string | null, title: string | null) => ({ title: `📝 בקשה לפרסום: ${byName ?? 'מישהו'}`, body: title || 'בתוכן — מחכה לאישורך' });
    for (const [n, t] of [['רון', 'סקר'], [null, null], ['', '']] as const) expect(draftRequestCopy('he', { name: n, title: t })).toEqual(legacyReq(n, t));
    const legacyAns = (approve: boolean, title: string | null) => ({
      title: approve ? '✅ אושר ופורסם' : 'לא אושר הפעם',
      body: title || (approve ? 'מה ששלחת לאישור פורסם' : 'מה ששלחת לאישור לא יצא'),
    });
    for (const a of [true, false]) for (const t of ['כותרת', null]) expect(draftDecisionCopy('he', { approved: a, title: t })).toEqual(legacyAns(a, t));
    expect(draftRequestCopy('en', { name: null, title: null })).toEqual({ title: '📝 Someone wants to publish', body: 'In Content, waiting for your approval' });
    expect(draftDecisionCopy('en', { approved: false, title: null }).title).toBe('Not approved this time');
  });

  it('19 photos_tagged', () => {
    expect(photosTaggedCopy('he', { count: 12 })).toEqual({ title: '📸 מצאנו תמונות שלך!', body: '12 תמונות מריצות קודמות מתויגות עליך' });
    expect(photosTaggedCopy('en', { count: 12 }).body).toBe("You're tagged in 12 photos from past runs");
  });

  it('20 core_welcome', () => {
    const legacy = (name: string | null, gender: string | null, perks: number) => {
      const first = (name || '').trim().split(/\s+/)[0];
      const she = gender === 'female';
      return { title: `🌟 ${she ? 'ברוכה הבאה' : 'כיף שהצטרפת'} לגרעין${first ? `, ${first}` : ''}!`, body: `${perks} הטבות מחכות לך: נעליים, פיזיו, LIFT ועוד` };
    };
    for (const [n, g] of [['Dana Cohen', 'female'], [null, 'male'], ['רון', null], ['', 'female']] as const) {
      expect(welcomeCopy(n, g, 4)).toEqual(legacy(n, g, 4));
      expect(coreWelcomeCopy('he', { name: n, gender: g, perks: 4 })).toEqual(legacy(n, g, 4));
    }
    expect(welcomeCopy('Dana Cohen', 'female', 4, 'en')).toEqual({ title: '🌟 Welcome to the core runners, Dana!', body: '4 perks are waiting for you: shoes, physio, LIFT and more' });
  });

  it('21 plan_parse_done', () => {
    expect(planParsedCopy('he', { flagCount: 3 })).toEqual({ title: 'התוכנית נקראה', body: '3 פריטים לבדיקה' });
    expect(planParsedCopy('he', { flagCount: 0 }).body).toBe('מוכנה לבדיקה');
    expect(planParsedCopy('en', { flagCount: 0 }).body).toBe('Ready for review');
  });

  it('22 cheer (club broadcast title)', () => {
    const name = 'נועה לוי';
    expect(cheerTitle('he', { name })).toBe(`🏅 מגיע ל־${name.split(' ')[0]} ברכה`);
    expect(cheerTitle('en', { name: 'Noa Levi' })).toBe('🏅 Noa deserves a cheer');
  });
});

/**
 * Q-016: the Hebrew pieces a bilingual push still got from its call site (docs/notifications-copy.md
 * section 2) and plan_lock_release. The Hebrew is the old literal, byte for byte.
 */
describe('Q-016 call-site fallbacks and plan_lock_release', () => {
  it('a missing name: the old Hebrew literal for he, English for en', () => {
    expect(nameOr('he', null, 'fallback.clubMember')).toBe('מישהו מהמועדון');
    expect(nameOr('he', '  ', 'fallback.coach')).toBe('המאמן');
    expect(nameOr('he', undefined, 'fallback.someone')).toBe('מישהו');
    expect(nameOr('en', null, 'fallback.clubMember')).toBe('Someone from the club');
    expect(nameOr('en', '', 'fallback.coach')).toBe('Your coach');
    expect(nameOr('en', null, 'fallback.someone')).toBe('Someone');
    expect(nameOr('en', ' Dana ', 'fallback.coach')).toBe('Dana');
    expect(nameOr('fr', null, 'fallback.someone')).toBe('מישהו');   // unknown language → Hebrew
  });

  it('feedback_alert reasons', () => {
    const legacy = (painNew: boolean, hardNew: boolean) => (painNew ? 'דיווח על כאב' : hardNew ? 'קושי גבוה מאוד' : 'בקשת משוב');
    expect(feedbackReason('he', 'pain')).toBe(legacy(true, false));
    expect(feedbackReason('he', 'hard')).toBe(legacy(false, true));
    expect(feedbackReason('he', 'ask')).toBe(legacy(false, false));
    for (const r of ['pain', 'report', 'hard', 'ask'] as const) expect(feedbackReason('en', r)).not.toMatch(HEBREW);
    // A pain whose push opens the answer: the text does not name it.
    for (const l of ['he', 'en']) expect(feedbackReason(l, 'report')).not.toMatch(/כאב|pain/i);
  });

  it('event_tomorrow time label', () => {
    const legacy = (t: string | null) => (t ? ` בשעה ${String(t).slice(0, 5)}` : '');
    expect(eventTimeLabel('he', '07:30:00')).toBe(legacy('07:30:00'));
    expect(eventTimeLabel('he', null)).toBe(legacy(null));
    expect(eventTimeLabel('en', '07:30:00')).toBe(' at 07:30');
    expect(eventTimeLabel('en', null)).toBe('');
  });

  it('plan_lock_release', () => {
    const myName = 'רינה';
    expect(planLockReleaseCopy('he', { name: myName })).toEqual({ title: 'בקשה לסיים עריכה', body: `בקשה מ־${myName} לערוך את תוכנית השבוע` });
    expect(planLockReleaseCopy('en', { name: 'Rina' })).toEqual({ title: 'Request to finish editing', body: 'Rina asks to edit the week plan' });
  });
});
