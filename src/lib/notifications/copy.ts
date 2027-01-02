import type { NotificationLocale } from './locale';
import { ageFrom, focusShort } from '@/lib/email/academy-new-applicant';
import { isHumanName } from '@/lib/signup';
import { mentionPreview } from '@/lib/feed/mentions';

/**
 * Notification wording, per language.
 *
 * Deliberately NOT next-intl: that resolves messages from the incoming request
 * (a cookie and a React context), and these strings are built inside cron jobs
 * and sync routes where there is no request and no React. A plain function per
 * message keeps the parameters type-checked, which matters more here than
 * message-file tooling — a notification with an undefined in it ships straight
 * to a lock screen.
 *
 * Each entry returns FOUR strings, not two, because the same event is read on
 * two surfaces with opposite needs:
 *
 *  - the push, where iOS wraps the title in "from Madregot" and the app icon,
 *    so a fixed header reads as one channel you can skim (Strava's shape);
 *  - the in-app history, which renders title as a row label and body as its
 *    sublabel (dashboard/notifications/page.tsx), so a fixed header there
 *    would give twenty identical labels and push every name onto line two.
 */
export interface NotificationCopy {
  pushTitle: string;
  pushBody: string;
  historyTitle: string;
  historyBody: string;
}

/**
 * Hebrew verbs are gendered, so this has to agree with the runner. `gender` is
 * optional (migration 057) and null on most rows, hence the both-forms
 * fallback — which is the common path, not the edge case. English needs none of
 * this, which is why the copy is a function per language rather than one
 * template with swapped words.
 */
function completedHe(gender: string | null | undefined): string | null {
  if (gender === 'male') return 'סיים';
  if (gender === 'female') return 'סיימה';
  return null; // unknown: a noun phrase instead of a gender slash
}

/**
 * Stand-in when the runner's row has no usable name. Lives here rather than at
 * the call site because it is copy like any other, and a Hebrew placeholder
 * inside an otherwise-English notification is exactly the seam this module
 * exists to close.
 */
const FALLBACK_RUNNER_NAME: Record<NotificationLocale, string> = {
  he: 'מישהו מהקבוצה',
  en: 'A teammate',
};

export interface TeammateActivityParams {
  name: string | null | undefined;
  gender: string | null | undefined;
  /** Formatted distance, e.g. "8.3". */
  km: string;
}

const teammateActivity: Record<NotificationLocale, (p: TeammateActivityParams) => NotificationCopy> = {
  he: ({ name, gender, km }) => ({
    pushTitle: '🏃 פעילות חדשה',
    pushBody: completedHe(gender) ? `${name} ${completedHe(gender)} ריצה • ${km} ק"מ` : `ריצה חדשה של ${name} • ${km} ק"מ`,
    historyTitle: completedHe(gender) ? `🏃 ${name} ${completedHe(gender)} ריצה` : `🏃 ריצה חדשה של ${name}`,
    historyBody: `${km} ק"מ`,
  }),
  en: ({ name, km }) => ({
    pushTitle: '🏃 New Activity',
    pushBody: `${name} completed a run • ${km} km`,
    historyTitle: `🏃 ${name} completed a run`,
    historyBody: `${km} km`,
  }),
};

export function teammateActivityCopy(
  locale: NotificationLocale,
  params: TeammateActivityParams,
): NotificationCopy {
  return teammateActivity[locale]({
    ...params,
    name: (params.name || '').trim() || FALLBACK_RUNNER_NAME[locale],
  });
}

/**
 * The 👍 kudos action button on a teammate-activity push. Hebrew calls it כיף
 * (as in "תן כיף") rather than the transliterated "קודוס" — Ofer's wording.
 */
export const KUDOS_ACTION_LABEL: Record<NotificationLocale, string> = {
  he: '👍 כיף',
  en: '👍 Kudos',
};

/** The self-service "is push working?" probe (/api/push/test). */
export const PUSH_TEST_COPY: Record<NotificationLocale, { title: string; body: string }> = {
  he: { title: '🔔 בדיקת התראות', body: 'ההתראות עובדות! זו התראת בדיקה מהאפליקציה.' },
  en: { title: '🔔 Notification test', body: 'Notifications are working! This is a test from the app.' },
};

// ───────────────────────────────────────────────────────────────────────────
// Everything below was hardcoded Hebrew at ~20 send sites. v2.36.0 gave every
// athlete a notification-language setting and then honoured it for exactly one
// notification, so picking English changed one push out of twenty.
//
// The Hebrew in here is copied VERBATIM from those call sites, including the
// emoji, the gendered slash forms and the geresh/gershayim spellings. A Hebrew
// reader must receive byte-identical text after this refactor — the point is to
// add English, not to relitigate copy that's already in front of the club.
// copy.test.ts pins that.
// ───────────────────────────────────────────────────────────────────────────

/** Most notifications need only these two lines. */
export interface PushCopy {
  title: string;
  body: string;
}

/** When a name is missing at the call site. */
const SOMEONE: Record<NotificationLocale, string> = { he: 'מישהו', en: 'Someone' };

/**
 * Duplicated verbatim in four modules today (both notification senders plus
 * both sync routes' feed text). Only the two notification copies are folded in
 * here — widening this to the sync routes would drag feed rendering into the
 * notification-language setting, which is a different question.
 */
const RUN_TYPE_LABELS: Record<NotificationLocale, Record<string, string>> = {
  he: {
    running: 'ריצה',
    trail_running: 'ריצת שטח',
    treadmill_running: 'ריצת הליכון',
    track_running: 'ריצת מסלול',
    virtual_run: 'ריצה וירטואלית',
    street_running: 'ריצת רחוב',
    indoor_running: 'ריצה באולם',
  },
  en: {
    running: 'Run',
    trail_running: 'Trail run',
    treadmill_running: 'Treadmill run',
    track_running: 'Track run',
    virtual_run: 'Virtual run',
    street_running: 'Street run',
    indoor_running: 'Indoor run',
  },
};

/** Falls back to the plain "run" label for a type outside the map. */
export function runTypeLabel(locale: NotificationLocale, activityType: string | null | undefined): string {
  return (activityType && RUN_TYPE_LABELS[locale][activityType]) || RUN_TYPE_LABELS[locale].running;
}

/** Sunday-first, matching DAY_NAMES in cron/tick and the app's Sun→Sat week. */
const DAY_NAMES: Record<NotificationLocale, string[]> = {
  he: ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};

export function dayName(locale: NotificationLocale, dayOfWeek: number): string {
  return DAY_NAMES[locale][dayOfWeek] ?? DAY_NAMES[locale][0];
}

/**
 * Mirrors EVENT_KIND_LABELS in src/lib/events.ts, which is Hebrew-only because
 * it is also used for on-screen labels that next-intl would normally cover.
 * Kept as Record<string, string> rather than importing EventKind, so the copy
 * module stays free of app-model imports.
 */
const EVENT_KIND_LABELS: Record<NotificationLocale, Record<string, string>> = {
  he: {
    race: '🏆 מרוץ',
    camp: '🏕️ מחנה אימונים',
    lecture: '🎤 הרצאה',
    social: '🎉 אירוע חברתי',
    photo_shoot: '📸 צילומים',
    sponsor: '🤝 אירוע ספונסר',
    workout: '🏃 אימון מיוחד',
    zoom: '💻 זום מקצועי',
  },
  en: {
    race: '🏆 Race',
    camp: '🏕️ Training camp',
    lecture: '🎤 Talk',
    social: '🎉 Social event',
    photo_shoot: '📸 Photo shoot',
    sponsor: '🤝 Sponsor event',
    workout: '🏃 Special session',
    zoom: '💻 Professional Zoom',
  },
};

export function eventKindLabel(locale: NotificationLocale, kind: string): string {
  return EVENT_KIND_LABELS[locale][kind] || EVENT_KIND_LABELS[locale].race;
}

/**
 * A date already formatted for the reader's language. The Hebrew side keeps
 * he-IL so existing notifications are unchanged; English gets en-GB (day-first),
 * which matches how the club actually writes dates.
 */
const DATE_LOCALE: Record<NotificationLocale, string> = { he: 'he-IL', en: 'en-GB' };
export function shortDate(locale: NotificationLocale, date: string | Date): string {
  return new Date(date).toLocaleDateString(DATE_LOCALE[locale], { day: 'numeric', month: 'short' });
}

// ── Social ────────────────────────────────────────────────────────────────

export function followCopy(locale: NotificationLocale, p: { name: string | null | undefined }): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `התחילו לעקוב אחריך: ${who} 👋`, body: 'היכנסו לפרופיל שלכם כדי לראות' }
    : { title: `${who} started following you 👋`, body: 'Open your profile to take a look' };
}

/**
 * Somebody asked to join your run (398963c7). The WHEN is in the body because
 * that is the part the host needs in order to answer — "somebody wants to join"
 * with no date is a notification you have to open the app to understand.
 */
export function meetupRequestCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; date: string; startTime: string },
): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  const when = `${shortDate(locale, p.date)} ${p.startTime}`;
  return locale === 'he'
    ? { title: `${who} רוצה להצטרף לריצה שלך 🏃`, body: `${when} · לחצו לאישור` }
    : { title: `${who} wants to join your run 🏃`, body: `${when} · tap to answer` };
}

/** The host answered. Only 'accepted' notifies — see the route for why. */
export function meetupAcceptedCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; date: string; startTime: string; location: string },
): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  const when = `${shortDate(locale, p.date)} ${p.startTime}`;
  return locale === 'he'
    ? { title: `ההצטרפות שלך אושרה · ${who} 🎉`, body: `${when} · ${p.location}` }
    : { title: `${who} accepted you on their run 🎉`, body: `${when} · ${p.location}` };
}

// ── "לרוץ ביחד" v2 (2026-10-19) ──────────────────────────────────────────────

const HE_DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** "מחר" / "בשבת" / "היום" — how a run's day is said in a push. */
function runDay(locale: NotificationLocale, date: string, today: string): string {
  const d = Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (locale === 'he') return d === 0 ? 'היום' : d === 1 ? 'מחר' : `ב${HE_DAYS[wd]}`;
  return d === 0 ? 'today' : d === 1 ? 'tomorrow' : `on ${EN_DAYS[wd]}`;
}

/** Someone in the pack (or the club) is going out — "שי יוצא לארוכה בשבת". */
export function meetupPostedCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; date: string; startTime: string; place: string; kind: string | null; km: number | null; pace: string | null; today: string },
): PushCopy {
  const who = ((p.name || '').trim().split(/\s+/)[0]) || SOMEONE[locale];
  const day = runDay(locale, p.date, p.today);
  const bits = [p.startTime, p.place, p.km ? (locale === 'he' ? `${p.km} ק״מ` : `${p.km} km`) : null, p.pace ? (locale === 'he' ? `קצב ${p.pace}` : `${p.pace}/km`) : null].filter(Boolean).join(' · ');
  return locale === 'he'
    ? { title: `${who} · ${p.kind ? (p.kind === 'איכות' ? 'אימון איכות' : `ריצה ${p.kind}`) : 'ריצה'} ${day} 🏃`, body: `${bits} — מצטרפים?` }
    : { title: `${who} is going for a run ${day} 🏃`, body: `${bits} — join?` };
}

/** To the host: somebody is coming. */
export function meetupJoinedCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; date: string; startTime: string; place: string; going: number; today: string },
): PushCopy {
  const who = ((p.name || '').trim().split(/\s+/)[0]) || SOMEONE[locale];
  const day = runDay(locale, p.date, p.today);
  return locale === 'he'
    ? { title: `מצטרפים לריצה שלך: ${who} 🙌`, body: `${day} ${p.startTime} · ${p.place} · עכשיו ${p.going} מגיעים` }
    : { title: `${who} is joining your run 🙌`, body: `${day} ${p.startTime} · ${p.place} · ${p.going} going` };
}

/** The evening before, to everyone going. */
export function meetupReminderCopy(
  locale: NotificationLocale,
  p: { hostName: string | null | undefined; startTime: string; place: string; going: number; isHost: boolean },
): PushCopy {
  const host = ((p.hostName || '').trim().split(/\s+/)[0]) || SOMEONE[locale];
  return locale === 'he'
    ? { title: p.isHost ? `מחר ${p.startTime} — הריצה שלך` : `מחר ${p.startTime} — ריצה עם ${host}`, body: `${p.place} · ${p.going} מגיעים` }
    : { title: p.isHost ? `Tomorrow ${p.startTime} — your run` : `Tomorrow ${p.startTime} — running with ${host}`, body: `${p.place} · ${p.going} going` };
}

/** A message on a run, to the others going. */
export function meetupMessageCopy(locale: NotificationLocale, p: { name: string | null | undefined; body: string }): PushCopy {
  const who = ((p.name || '').trim().split(/\s+/)[0]) || SOMEONE[locale];
  const body = p.body.length > 90 ? `${p.body.slice(0, 88)}…` : p.body;
  return { title: locale === 'he' ? `${who} · לרוץ ביחד` : `${who} · run together`, body };
}

export function kudosCopy(locale: NotificationLocale, p: { name: string | null | undefined }): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `כיף על הריצה מ־${who}! 👍`, body: 'לחצו לצפייה' }
    : { title: `${who} gave you kudos on your run! 👍`, body: 'Tap to view' };
}

export function feedInteractionCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; kind: 'like' | 'comment'; commentBody?: string },
): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  const clipped = mentionPreview(p.commentBody || '', 80);
  if (locale === 'he') {
    const fallback = 'היכנסו לפיד כדי לראות';
    return {
      title: p.kind === 'like' ? `לייק על הפוסט שלך מ־${who} ❤️` : `תגובה חדשה מ־${who} 💬`,
      body: p.kind === 'like' ? fallback : clipped || fallback,
    };
  }
  const fallback = 'Open the feed to take a look';
  return {
    title: p.kind === 'like' ? `${who} liked your post ❤️` : `${who} commented on your post 💬`,
    body: p.kind === 'like' ? fallback : clipped || fallback,
  };
}

/**
 * SC-1: a new comment on a thread the recipient already commented on (not their own post — the author gets
 * feedInteractionCopy). Gender-neutral Hebrew; the body previews the new comment like a comment push does.
 */
export function threadReplyCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; commentBody?: string },
): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  const clipped = mentionPreview(p.commentBody || '', 80);
  if (locale === 'he') return { title: `תגובה חדשה מ־${who} בשרשור 💬`, body: clipped || 'היכנסו לפיד כדי לראות' };
  return { title: `${who} also commented on a post you commented on 💬`, body: clipped || 'Open the feed to take a look' };
}

export function mentionCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; kind: 'post' | 'comment' | 'chat'; group?: string },
): { title: string } {
  const who = (p.name || '').trim() || SOMEONE[locale];
  // Body is the mention's own text, clipped by the caller — nothing to translate.
  if (p.kind === 'chat') {
    const group = (p.group || '').trim();
    return locale === 'he'
      ? { title: `תיוג בצ׳אט מ־${who}${group ? ` · ${group}` : ''} 🏷️` }
      : { title: `${who} mentioned you in the chat${group ? ` · ${group}` : ''} 🏷️` };
  }
  return locale === 'he'
    ? { title: `תיוג ${p.kind === 'comment' ? 'בתגובה' : 'בפוסט'} מ־${who} 🏷️` }
    : { title: `${who} mentioned you in a ${p.kind === 'comment' ? 'comment' : 'post'} 🏷️` };
}

export function feedPostCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; preview?: string },
): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  const preview = (p.preview || '').trim();
  return locale === 'he'
    ? { title: `פוסט חדש בפיד מ־${who} 📸`, body: preview || 'לחצו לצפייה' }
    : { title: `${who} posted in the feed 📸`, body: preview || 'Tap to view' };
}

// ── Workouts & plans ──────────────────────────────────────────────────────

/**
 * How the post-workout push says which way the run missed, in the few words a
 * lock screen gives you. Two-word phrases, not the full sentences the app shows —
 * the point here is to be readable at a glance and to make the number mean
 * something, since 62% alone doesn't say too fast from too slow.
 *
 * `unknown` has no entry on purpose: a push that can't say which way is better
 * off not quoting a percentage at all (see below).
 */
const EXECUTION_PUSH: Record<string, { he: string; en: string; emoji: string }> = {
  on_target: { he: 'בוצע לפי התוכנית', en: 'Ran to plan', emoji: '🎯' },
  incomplete: { he: 'חסרות חזרות', en: 'Reps missing', emoji: '🧩' },
  // The plan has no repeats: the website's own sentence (execution.dir_incomplete_parts).
  incomplete_parts: { he: 'לא הושלמו כל חלקי האימון', en: 'Did not complete every part of the session', emoji: '🧩' },
  too_fast: { he: 'מהר מהמתוכנן', en: 'Faster than planned', emoji: '⚡' },
  too_slow: { he: 'לאט מהמתוכנן', en: 'Slower than planned', emoji: '⏱️' },
  mixed: { he: 'קצב לא אחיד', en: 'Uneven pacing', emoji: '📊' },
  too_long: { he: 'ארוך מהמתוכנן', en: 'Longer than planned', emoji: '📏' },
  too_short: { he: 'קצר מהמתוכנן', en: 'Shorter than planned', emoji: '📏' },
};

export function postWorkoutPromptCopy(
  locale: NotificationLocale,
  p: {
    activityType: string | null | undefined;
    km: number | null;
    /**
     * The plan-vs-execution grade, when there is one. Omitted for a run with no
     * planned workout behind it — which is most easy runs — and in that case the
     * wording below is exactly what it has always been.
     */
    execution?: { score: number; direction: string; partsNotReps?: boolean } | null,
    /** Does the page this opens ask this runner anything (`feedback_pain`)? If not, neither do the words. */
    asks: boolean,
    /** The question in the coach's words (lib/feedback/question-text.ts), in both languages. None = ours. */
    question?: string | null,
  },
): PushCopy {
  const label = runTypeLabel(locale, p.activityType);
  const said = p.execution && EXECUTION_PUSH[
    p.execution.direction === 'incomplete' && p.execution.partsNotReps ? 'incomplete_parts' : p.execution.direction
  ];
  const verdict = p.execution && said ? { ...said, score: p.execution.score } : null;

  if (!p.asks) {
    const he = locale === 'he';
    const run = p.km ? (he ? `${label} של ${p.km} ק״מ` : `${p.km} km ${label.toLowerCase()}`) : null;
    if (verdict) {
      return {
        title: he ? `${verdict.emoji} דיוק ביצוע ${verdict.score}%` : `${verdict.emoji} ${verdict.score}% execution accuracy`,
        body: [he ? verdict.he : verdict.en, run].filter(Boolean).join(' · '),
      };
    }
    return he
      ? { title: 'כל הכבוד על האימון! 🏃', body: run ?? 'לחצו לצפייה' }
      : { title: 'Nice work on that session! 🏃', body: run ?? 'Tap to view' };
  }

  if (p.question) {
    const he = locale === 'he';
    const run = p.km ? (he ? `${label} של ${p.km} ק״מ` : `${p.km} km ${label.toLowerCase()}`) : null;
    return {
      title: verdict ? (he ? `${verdict.emoji} דיוק ביצוע ${verdict.score}%` : `${verdict.emoji} ${verdict.score}% execution accuracy`)
        : he ? 'כל הכבוד על האימון! 🏃' : 'Nice work on that session! 🏃',
      body: [[verdict && (he ? verdict.he : verdict.en), run].filter(Boolean).join(' · '), p.question].filter(Boolean).join(' — '),
    };
  }

  if (locale === 'he') {
    // The score leads: it's the one thing that's new since the run ended, and the
    // screen this opens shows the whole breakdown.
    if (verdict) {
      return {
        title: `${verdict.emoji} דיוק ביצוע ${verdict.score}%`,
        body: p.km
          ? `${verdict.he} · ${label} של ${p.km} ק״מ — ספרו לנו איך היה`
          : `${verdict.he} — ספרו לנו איך היה`,
      };
    }
    return {
      title: 'כל הכבוד על האימון! 🏃',
      body: p.km
        ? `${label} של ${p.km} ק״מ — איך היה? ספרו לנו במשוב קצר`
        : 'איך היה? ספרו לנו במשוב קצר',
    };
  }
  if (verdict) {
    return {
      title: `${verdict.emoji} ${verdict.score}% execution accuracy`,
      body: p.km
        ? `${verdict.en} · ${p.km} km ${label.toLowerCase()} — tell us how it went`
        : `${verdict.en} — tell us how it went`,
    };
  }
  return {
    title: 'Nice work on that session! 🏃',
    body: p.km
      ? `${p.km} km ${label.toLowerCase()} — how did it go? Leave a quick note`
      : 'How did it go? Leave a quick note',
  };
}

export function workoutDetectedCopy(
  locale: NotificationLocale,
  p: { activityType: string | null | undefined; timeStr: string },
): PushCopy {
  const label = runTypeLabel(locale, p.activityType);
  if (locale === 'he') {
    return {
      title: `🏃 זוהה אימון: ${label}`,
      body: p.timeStr
        ? `מנתחים את הנתונים מ-${p.timeStr} — נשתף עוד מידע בקרוב`
        : 'מנתחים את הנתונים — נשתף עוד מידע בקרוב',
    };
  }
  return {
    title: `🏃 Session detected: ${label}`,
    body: p.timeStr
      ? `Crunching the data from ${p.timeStr} — more soon`
      : 'Crunching the data — more soon',
  };
}

export function activitySyncedCopy(locale: NotificationLocale): PushCopy {
  return locale === 'he'
    ? { title: 'האימון שלך סונכרן! 🏃', body: 'התאמה אישית של הפוסט לפני שהוא יוצא לפיד' }
    : { title: 'Your session synced! 🏃', body: 'Customise the post before it goes out to the feed' };
}

export function planPushedCopy(locale: NotificationLocale, p: { count: number }): PushCopy {
  if (locale === 'he') {
    return {
      title: 'האימונים שלך מוכנים! 🏃',
      body: p.count === 1
        ? 'אימון חדש מחכה לך — לחצו לצפייה'
        : `${p.count} אימונים חדשים מחכים לך — לחצו לצפייה`,
    };
  }
  return {
    title: 'Your workouts are ready! 🏃',
    body: p.count === 1
      ? 'A new workout is waiting — tap to view'
      : `${p.count} new workouts are waiting — tap to view`,
  };
}

export function shoeLimitCopy(
  locale: NotificationLocale,
  p: { name: string; km: number; limit: number; reached: boolean },
): PushCopy {
  if (locale === 'he') {
    return p.reached
      ? {
          title: `הנעליים "${p.name}" הגיעו למגבלת הק״מ 👟`,
          body: `${p.km} ק״מ מתוך ${p.limit} — כדאי לשקול זוג חדש`,
        }
      : {
          title: `הנעליים "${p.name}" מתקרבות למגבלה 👟`,
          body: `${p.km} ק״מ מתוך ${p.limit} ק״מ`,
        };
  }
  return p.reached
    ? {
        title: `Your "${p.name}" have hit their km limit 👟`,
        body: `${p.km} of ${p.limit} km — time to think about a new pair`,
      }
    : {
        title: `Your "${p.name}" are nearing their limit 👟`,
        body: `${p.km} of ${p.limit} km`,
      };
}

// ── Training-day reminders (cron/tick) ────────────────────────────────────

/**
 * The day-before push. `askPack`: that day has a pace-group poll. It used to go
 * out as a second push at the same minute (Ofer, 2026-10-12: "why would I send
 * two notifications at once — merge them"), so this one asks both: the tap opens
 * the home RSVP card, which asks "coming?" and "with which pack?" together.
 */
export function trainingDayBeforeCopy(locale: NotificationLocale, p: { day: number; askPack?: boolean }): PushCopy {
  const d = dayName(locale, p.day);
  if (p.askPack) {
    return locale === 'he'
      ? { title: `מחר אימון קבוצתי, יום ${d} 🏃`, body: 'מגיעים? ועם איזו דבוקה? לחיצה לתשובה' }
      : { title: `Group session tomorrow, ${d} 🏃`, body: 'Coming? And with which pack? Tap to answer' };
  }
  return locale === 'he'
    ? { title: `תזכורת אימון ליום ${d} 🏃`, body: `מחר, יום ${d}, אימון קבוצתי — נתראה!` }
    : { title: `${d} session reminder 🏃`, body: `Tomorrow, ${d}, group session — see you there!` };
}

export function trainingEveningBeforeCopy(
  locale: NotificationLocale,
  p: { day: number; goingCount: number; askPack?: boolean },
): PushCopy {
  const d = dayName(locale, p.day);
  if (locale === 'he') {
    const rsvpPhrase = p.goingCount === 1 ? 'כבר יש אישור הגעה אחד' : `${p.goingCount} כבר אישרו הגעה`;
    const pack = p.askPack ? ' ועם איזו דבוקה' : '';
    return {
      title: 'מגיעים מחר לאימון? 🏟️',
      body: p.goingCount > 0
        ? `${rsvpPhrase} לאימון יום ${d}. ומה אתכם?${p.askPack ? ' ועם איזו דבוקה?' : ''}`
        : `עדכנו אותנו אם אתם מגיעים לאימון יום ${d}${pack}`,
    };
  }
  const rsvpPhrase = p.goingCount === 1 ? '1 teammate has already confirmed' : `${p.goingCount} teammates have already confirmed`;
  return {
    title: 'Coming to training tomorrow? 🏟️',
    body: p.goingCount > 0
      ? `${rsvpPhrase} for the ${d} session — how about you?${p.askPack ? ' And with which pack?' : ''}`
      : `Let us know if you're coming to the ${d} session${p.askPack ? ', and with which pack' : ''}`,
  };
}

/** The ✅/❌ RSVP action buttons on a training reminder. */
export const RSVP_ACTION_LABELS: Record<NotificationLocale, { yes: string; no: string }> = {
  he: { yes: '✅ מגיעים', no: '❌ לא הפעם' },
  en: { yes: "✅ I'm in", no: '❌ Not this time' },
};

export function newWeekProgramCopy(
  locale: NotificationLocale,
  p: { dateLabel: string; parts: string[] },
): PushCopy {
  return locale === 'he'
    ? {
        title: `שבוע חדש מתחיל (${p.dateLabel}) 📅`,
        body: `העלו את התוכניות לשבוע ${p.dateLabel}: ${p.parts.join(' · ')}`,
      }
    : {
        title: `A new week starts (${p.dateLabel}) 📅`,
        body: `Upload the plans for the week of ${p.dateLabel}: ${p.parts.join(' · ')}`,
      };
}

export function weeklyRecapCopy(
  locale: NotificationLocale,
  p: { km: number; runs: number; pace: string | null },
): PushCopy {
  if (locale === 'he') {
    const runsLabel = p.runs === 1 ? 'ריצה' : 'ריצות';
    return {
      title: 'הסיכום השבועי שלך 🏅',
      body: p.pace
        ? `השבוע רצת ${p.km} ק״מ ב-${p.runs} ${runsLabel}, בקצב ממוצע של ${p.pace} לק״מ. כל הכבוד!`
        : `השבוע רצת ${p.km} ק״מ ב-${p.runs} ${runsLabel}. כל הכבוד!`,
    };
  }
  const runsLabel = p.runs === 1 ? 'run' : 'runs';
  return {
    title: 'Your weekly recap 🏅',
    body: p.pace
      ? `This week you ran ${p.km} km over ${p.runs} ${runsLabel}, averaging ${p.pace} per km. Nice work!`
      : `This week you ran ${p.km} km over ${p.runs} ${runsLabel}. Nice work!`,
  };
}

// ── Events ────────────────────────────────────────────────────────────────

export function newEventCopy(
  locale: NotificationLocale,
  p: { kind: string; name: string; date: string },
): PushCopy {
  return locale === 'he'
    ? {
        title: `${eventKindLabel('he', p.kind)} חדש!`,
        body: `${p.name} · ${shortDate('he', p.date)}`,
      }
    : {
        title: `New ${eventKindLabel('en', p.kind)}!`,
        body: `${p.name} · ${shortDate('en', p.date)}`,
      };
}

/** To the club, when an edit of a live event goes out with the notification on (`event_update_true_words`). */
export function eventUpdatedCopy(locale: NotificationLocale, p: { name: string; date: string }): PushCopy {
  return locale === 'he'
    ? { title: `עדכון באירוע: ${p.name}`, body: `הפרטים השתנו. התאריך: ${shortDate('he', p.date)}. כל הפרטים באפליקציה.` }
    : { title: `Event updated: ${p.name}`, body: `The details changed. The date: ${shortDate('en', p.date)}. All the details are in the app.` };
}

/** R6-07, to whoever is registered or waiting: the event is off. The same words to both. */
export function eventCancelledCopy(locale: NotificationLocale, p: { name: string; date: string }): PushCopy {
  return locale === 'he'
    ? { title: `בוטל: ${p.name}`, body: `האירוע של ${shortDate('he', p.date)} לא יתקיים. אין צורך לבטל את ההרשמה.` }
    : { title: `Cancelled: ${p.name}`, body: `The event on ${shortDate('en', p.date)} will not take place. There is no need to cancel your registration.` };
}

export function eventTomorrowCopy(
  locale: NotificationLocale,
  p: { name: string; timeLabel: string; location: string | null },
): PushCopy {
  const where = p.location ? ` · ${p.location}` : '';
  return locale === 'he'
    ? {
        title: `מחר: ${p.name} 🗓️`,
        body: `נרשמת ל${p.name}${p.timeLabel}${where}. בהצלחה!`,
      }
    : {
        title: `Tomorrow: ${p.name} 🗓️`,
        body: `You're signed up for ${p.name}${p.timeLabel}${where}. Good luck!`,
      };
}

export function eventClosingCopy(locale: NotificationLocale, p: { name: string }): PushCopy {
  return locale === 'he'
    ? {
        title: `ההרשמה נסגרת מחר: ${p.name} ⏰`,
        body: `אם מתכננים להשתתף ב${p.name}, זו ההזדמנות האחרונה להירשם.`,
      }
    : {
        title: `Registration closes tomorrow: ${p.name} ⏰`,
        body: `If you're planning to join ${p.name}, this is the last chance to sign up.`,
      };
}

// ── Club & coach ──────────────────────────────────────────────────────────

export function approvalCopy(locale: NotificationLocale, p: { name: string | null | undefined }): PushCopy {
  const who = (p.name || '').trim();
  return locale === 'he'
    ? {
        title: who ? `${who}, ההרשמה אושרה! 🎉` : 'ההרשמה אושרה! 🎉',
        body: 'נכנסים לאפליקציה ורואים את תוכנית האימונים',
      }
    : {
        title: `${who}, you're approved! 🎉`,
        body: 'Your registration went through — sign in to see your training plan',
      };
}

/**
 * "We found your account" — the other half of the queue (migration 097's merge).
 *
 * Its own copy rather than a reuse of approvalCopy, because "you're approved!" is
 * the wrong sentence for this person: they have been a member all along, and being
 * congratulated on joining a club they already run with reads as the app not
 * knowing who they are — which is the exact complaint that started this. What
 * happened to them is smaller and worth saying plainly: the Strava sign-in was
 * recognised as theirs, and their own account is behind it, history included.
 */
export function accountLinkedCopy(locale: NotificationLocale, p: { name: string | null | undefined }): PushCopy {
  const who = (p.name || '').trim();
  const hey = who ? `${who}, ` : '';
  return locale === 'he'
    ? {
        title: `${hey}החשבון שלך מחובר ✅`,
        body: 'זיהינו שההתחברות דרך Strava היא שלך — האימונים, הדבוקה וההיסטוריה שלך מחכים בפנים',
      }
    : {
        title: `${hey}your account is connected ✅`,
        body: 'We recognised the Strava sign-in as yours — your runs, your pack and your history are inside',
      };
}

const ROLE_NAMES: Record<NotificationLocale, Record<string, string>> = {
  he: { coach: 'צוות האימון', academy_coach: 'צוות האימון באקדמיה', academy_manager: 'ניהול האקדמיה', admin: 'אדמין' },
  en: { coach: 'Coach', academy_coach: 'Academy coach', academy_manager: 'Academy manager', admin: 'Admin' },
};

const ROLE_VIEW_NAMES: Record<NotificationLocale, Record<string, string>> = {
  he: { coach: 'תצוגת המאמן', academy_coach: 'תצוגת המאמן', academy_manager: 'תצוגת מנהל האקדמיה', admin: 'תצוגת האדמין' },
  en: { coach: 'the coach view', academy_coach: 'the coach view', academy_manager: 'the academy manager view', admin: 'the admin view' },
};

/**
 * "קיבלת תפקיד חדש" — sent by the roles screen when a role is switched on. The
 * point of the push is the tap: it opens the app in that role's view, which the
 * person would otherwise have to find in the avatar menu on their own.
 */
export function roleGrantedCopy(
  locale: NotificationLocale,
  p: { role: string; by?: string | null },
): PushCopy {
  const who = (p.by || '').trim().split(/\s+/)[0] || '';
  const role = ROLE_NAMES[locale][p.role] || p.role;
  const view = ROLE_VIEW_NAMES[locale][p.role] || '';
  return locale === 'he'
    ? {
        title: `🎓 קיבלת תפקיד חדש: ${role}`,
        body: `${who ? `נוספת על ידי ${who}. ` : ''}לחיצה פותחת את ${view}, עם הטאבים החדשים שלך.`,
      }
    : {
        title: `🎓 You have a new role: ${role}`,
        body: `${who ? `${who} added you. ` : ''}Tap to open ${view}, with your new tabs.`,
      };
}

/**
 * "נכנסת לאקדמיה" — the roles screen's "רץ אקדמיה" switch turned on. Opens the
 * academy tab, which the flag is what adds.
 */
export function academyJoinedCopy(
  locale: NotificationLocale,
  p: { by?: string | null },
): PushCopy {
  const who = (p.by || '').trim().split(/\s+/)[0] || '';
  return locale === 'he'
    ? {
        title: '🎓 נכנסת לאקדמיה',
        body: `${who ? `נוספת על ידי ${who}. ` : ''}לחיצה פותחת את לשונית האקדמיה, עם יעדי הקצב שלך.`,
      }
    : {
        title: '🎓 You joined the academy',
        body: `${who ? `${who} added you. ` : ''}Tap to open the academy tab, with your pace targets.`,
      };
}

/**
 * The academy manager gave a trainee a (new) dedicated coach, from the members
 * tab with "להודיע לשניהם" on. To the trainee: who is coaching them now.
 */
export function academyCoachAssignedCopy(
  locale: NotificationLocale,
  p: { coach: string },
): PushCopy {
  const coach = (p.coach || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `🎓 הליווי שלך באקדמיה: ${coach}`, body: 'כל ההיסטוריה שלך עוברת איתך. לחיצה פותחת את האקדמיה.' }
    : { title: `🎓 Your academy coach: ${coach}`, body: 'Your history comes with you. Tap to open the academy.' };
}

/**
 * A coach was ADDED to a trainee who already has one (migration 135 — several
 * coaches, all equal). To the trainee: who joined, and who coaches them now.
 * `all` is the whole set, already joined ("Dana ו־Guy").
 */
export function academyCoachAddedCopy(
  locale: NotificationLocale,
  p: { coach: string; all: string },
): PushCopy {
  const coach = (p.coach || '').trim() || SOMEONE[locale];
  const all = (p.all || '').trim();
  return locale === 'he'
    ? { title: `🎓 ליווי נוסף באקדמיה: ${coach}`, body: `${all ? `מעכשיו מאמנים אותך ${all}. ` : ''}כולם רואים את ההיסטוריה ואת השיחה. לחיצה פותחת את האקדמיה.` }
    : { title: `🎓 Another academy coach: ${coach}`, body: `${all ? `You're now coached by ${all}. ` : ''}They all see your history and the conversation. Tap to open the academy.` };
}

/** To a coach taken OFF a trainee by the manager: so the trainee doesn't just vanish from their list. */
export function academyTraineeRemovedCopy(
  locale: NotificationLocale,
  p: { names: string[] },
): PushCopy {
  const names = p.names.map((n) => (n || '').trim()).filter(Boolean);
  const first = names[0] || SOMEONE[locale];
  if (locale === 'he') {
    return names.length > 1
      ? { title: `🎓 ${names.length} מתאמנים כבר לא אצלך`, body: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' ועוד' : ''}. שיבוץ המאמנים באקדמיה השתנה.` }
      : { title: `🎓 ${first} כבר לא אצלך`, body: 'שיבוץ המאמנים באקדמיה השתנה.' };
  }
  return names.length > 1
    ? { title: `🎓 ${names.length} trainees moved off your list`, body: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' and more' : ''}. The academy manager changed their coaches.` }
    : { title: `🎓 ${first} is no longer with you`, body: 'The academy manager changed their coaches.' };
}

/** To a coach whose trainee is out of the academy: whoever took them out, a manager or a coach. */
export function academyTraineeLeftCopy(
  locale: NotificationLocale,
  p: { names: string[] },
): PushCopy {
  const names = p.names.map((n) => (n || '').trim()).filter(Boolean);
  const first = names[0] || SOMEONE[locale];
  if (locale === 'he') {
    return names.length > 1
      ? { title: `🎓 ${names.length} מתאמנים כבר לא באקדמיה`, body: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' ועוד' : ''}. השיוך אליך הסתיים.` }
      : { title: `🎓 ${first} כבר לא באקדמיה`, body: 'השיוך אליך הסתיים.' };
  }
  return names.length > 1
    ? { title: `🎓 ${names.length} trainees are no longer in the academy`, body: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' and more' : ''}. They are off your list.` }
    : { title: `🎓 ${first} is no longer in the academy`, body: 'They are off your list.' };
}

/** The same move, to the coach receiving them: one push per coach, however many arrived. */
export function academyTraineesAssignedCopy(
  locale: NotificationLocale,
  p: { names: string[] },
): PushCopy {
  const names = p.names.map((n) => (n || '').trim()).filter(Boolean);
  const first = names[0] || SOMEONE[locale];
  if (locale === 'he') {
    return names.length > 1
      ? { title: `🎓 ${names.length} מתאמנים חדשים אצלך`, body: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' ועוד' : ''}. לחיצה פותחת את המתאמנים שלך.` }
      : { title: `🎓 שיבוץ חדש אצלך: ${first}`, body: 'אפשר כבר להתחיל לבנות תוכנית. לחיצה פותחת את הכרטיס.' };
  }
  return names.length > 1
    ? { title: `🎓 ${names.length} new trainees for you`, body: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' and more' : ''}. Tap to open your trainees.` }
    : { title: `🎓 New trainee: ${first}`, body: 'You can start building their plan. Tap to open their card.' };
}

/**
 * To the trainee's coaches, the first time the app opens for the trainee — installed and
 * signed in (Ofer, 2026-10-19: "the coach gets a notification that he installed and
 * connected, and then we can work").
 */
export function academyTraineeJoinedCopy(locale: NotificationLocale, p: { name: string }): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `✅ ${who} באפליקציה`, body: 'זה הזמן לבנות את התוכנית הראשונה. לחיצה פותחת את הכרטיס.' }
    : { title: `✅ ${who} signed in`, body: 'Time to build their first plan. Tap to open their card.' };
}

/**
 * The joined push when the trainee arrived with no band (Ofer, 2026-11-18): one push, not two —
 * the band is the coach's to set, in the "טופס התאמה" this opens. Never names a band.
 */
export function academyTraineeJoinedNoBandCopy(locale: NotificationLocale, p: { name: string }): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `✅ ${who} באפליקציה`, body: 'עדיין אין רמה. לחיצה פותחת את טופס ההתאמה כדי לקבוע אותה, ואז אפשר לבנות את התוכנית.' }
    : { title: `✅ ${who} signed in`, body: 'No level yet. Tap to set it in their coaching form, then build their plan.' };
}

/**
 * To the academy managers when a trainee arrived with neither a coach nor a band: the coach
 * is theirs to pick (nothing here picks one), and that coach then sets the band.
 */
export function academyBandNoCoachCopy(locale: NotificationLocale, p: { name: string }): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `⚠️ ${who} באפליקציה, בלי מאמן ובלי רמה`, body: 'צריך לשבץ מאמן. הרמה נקבעת אחר כך בטופס ההתאמה. לחיצה פותחת את השיבוץ.' }
    : { title: `⚠️ ${who} signed in with no coach and no level`, body: 'Assign a coach; the coach then sets the level in the coaching form. Tap to open coach assignment.' };
}

/**
 * To the coaches when the manager accepts a trainee who is not in the app yet: a heads-up,
 * so they can read the form before the trainee arrives (the real "start" comes with
 * academyTraineeJoinedCopy).
 */
/** To an academy trainee when they are let in: no promise of a plan that may not exist yet (owner 11-18). */
export function academyApprovalCopy(locale: NotificationLocale, p: { name?: string | null }): { title: string; body: string } {
  const who = (p.name || '').trim().split(/\s+/)[0];
  return locale === 'he'
    ? { title: who ? `${who}, ההרשמה אושרה! 🎉` : 'ההרשמה אושרה! 🎉', body: 'באפליקציה אפשר לראות את התוכנית אחרי שהיא מתפרסמת, לתת משוב על האימונים ולשוחח עם צוות האימון.' }
    : { title: who ? `${who}, you're approved! 🎉` : "You're approved! 🎉", body: 'In the app you can see your plan once your coach publishes it, give feedback on workouts and talk to your coach.' };
}

export function academyTraineeComingCopy(locale: NotificationLocale, p: { name: string }): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `🎓 שיבוץ חדש אצלך: ${who}`, body: 'הכניסה לאפליקציה בקרוב. אפשר כבר להשלים את טופס ההתאמה: סוג ליווי, רמה ומטרה.' }
    : { title: `🎓 ${who} is joining you`, body: "They'll be in the app soon. You can already fill in their coaching form: type, level and goal." };
}

/** The "אינסטגרם" switch turned on (roles screen): they now share the group's workouts. */
export function storyEditorCopy(
  locale: NotificationLocale,
  p: { by?: string | null },
): PushCopy {
  const who = (p.by || '').trim().split(/\s+/)[0] || '';
  return locale === 'he'
    ? {
        title: '📸 נוספת לשיתוף אימוני הקבוצה',
        body: `${who ? `נוספת על ידי ${who}. ` : ''}בבוקר של אימון איכות בוחרים ריצה מכל דבוקה ומשתפים לאינסטגרם. לחיצה פותחת את העמוד.`,
      }
    : {
        title: "📸 You're sharing the group's workouts",
        body: `${who ? `${who} added you. ` : ''}On a quality morning, pick a runner from each pack and share to Instagram. Tap to open the page.`,
      };
}

/**
 * The nudge for somebody who was approved and never came in.
 *
 * Its own copy rather than a second approvalCopy: "you're approved!" is wrong the
 * second time — they already know, and being told again reads like the app forgot
 * it had said so. What they need is the missing piece named. Two reasons, because
 * those are the two the entry queue can actually see: no watch connected, or
 * nothing set up at all.
 */
export function entryNudgeCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; missing: 'watch' | 'setup' },
): PushCopy {
  const who = (p.name || '').trim();
  const hey = who ? `${who}, ` : '';
  if (p.missing === 'watch') {
    return locale === 'he'
      ? {
          title: `${hey}נשאר רק לחבר שעון ⌚`,
          body: 'החשבון שלך פעיל — חיבור השעון הוא מה שיביא את הריצות שלך לאפליקציה',
        }
      : {
          title: `${hey}just the watch left ⌚`,
          body: 'Your account is active — connecting your watch is what brings your runs in',
        };
  }
  return locale === 'he'
    ? {
        title: `${hey}מחכים לך באפליקציה 👋`,
        body: 'החשבון שלך פתוח ומאושר — כדאי להיכנס ולסיים את ההגדרה',
      }
    : {
        title: `${hey}we're waiting for you 👋`,
        body: 'Your account is open and approved — come in and finish setting up',
      };
}

/**
 * The same nudge, with the gaps NAMED.
 *
 * entryNudgeCopy above picks between two fixed sentences, so the member is told
 * that something is unfinished and sent off to find out what. The entry queue
 * already knows exactly which scored tasks are open — it prints them on the card —
 * and a reminder that says "a photo and your sizes" is a thing somebody can do in
 * the two minutes they have, where "finish setting up" is a thing they postpone.
 *
 * 'login' arrives alone (see memberGaps): somebody who can't get in can't act on a
 * missing photo, and the ONE thing they can do must not be the fourth item in a
 * sentence. Its copy is about the app opening for them, not about the checklist.
 *
 * An empty list falls back to entryNudgeCopy's general "come and finish" rather
 * than sending a sentence with nothing in it.
 */
export function entryGapsCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; gaps: string[] },
): PushCopy {
  const who = (p.name || '').trim();
  const hey = who ? `${who}, ` : '';

  if (p.gaps.includes('login')) {
    return locale === 'he'
      ? {
          title: `${hey}האפליקציה מחכה לך 👋`,
          body: 'החשבון שלך מאושר אבל עוד לא נכנסת — נסו להתחבר מהדפדפן ולא מתוך אפליקציה אחרת, וזה ייפתח',
        }
      : {
          title: `${hey}the app is waiting for you 👋`,
          body: "Your account is approved but you haven't got in yet — sign in from the browser rather than inside another app and it will open",
        };
  }

  const names = gapNames(locale, p.gaps);
  if (!names.length) return entryNudgeCopy(locale, { name: p.name, missing: 'setup' });

  const list = listWords(locale, names);
  return locale === 'he'
    ? {
        title: `${hey}נשאר לסדר: ${names[0]}`,
        body: `כדי שהאפליקציה תעבוד בשבילך במלואה חסר ${list} — דקה בפרופיל וסיימנו`,
      }
    : {
        title: `${hey}still to sort: ${names[0]}`,
        body: `For the app to work fully for you, ${list} ${names.length > 1 ? 'are' : 'is'} missing — a minute in your profile and you're done`,
      };
}

/**
 * The 15-minute snapshot, as a push — "you got in, here's where you are".
 *
 * Deliberately NOT entryGapsCopy. That one is a reminder sent days later to
 * somebody who drifted off, and it opens by apologising for interrupting. This
 * one arrives while they are still holding the phone, so it leads with the score:
 * "2 of 5" is information, and the count is what makes the remaining three feel
 * finite. Never sent when all five are done (snapshotWorthSending).
 */
export function setupSnapshotCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; doneCount: number; total: number; gaps: string[] },
): PushCopy {
  const who = (p.name || '').trim();
  const hey = who ? `${who}, ` : '';
  const names = gapNames(locale, p.gaps);
  const left = names.length;
  const list = listWords(locale, names);

  return locale === 'he'
    ? {
        title: `${hey}${p.doneCount} מתוך ${p.total} מוגדרים`,
        body: left
          ? `נשאר ${list} — דקה בפרופיל וזה נגמר`
          : 'נשאר להשלים את ההגדרה בפרופיל',
      }
    : {
        title: `${hey}${p.doneCount} of ${p.total} set up`,
        body: left
          ? `Still missing: ${list} — a minute in your profile and it's done`
          : 'Finish setting up in your profile',
      };
}

/**
 * One snapshot row as the reader sees it: the task's name, and WHY it matters.
 *
 * The hints are the checklist's own hints (messages/*.json `setup.hint*`), said
 * once here so the mail, the push and the screen cannot describe the same missing
 * thing three ways. `source` carries the declared-but-not-connected case, which is
 * the single most confusing state in the whole checklist: 28 members have a
 * `data_source` and only 17 have credentials behind it, so "you chose Garmin and
 * nothing is arriving" is the useful sentence, not "connect a watch".
 */
export function snapshotRowCopy(
  locale: NotificationLocale,
  row: { key: string; done: boolean; source?: string },
): { name: string; hint: string } {
  const he: Record<string, [string, string]> = {
    watch: ['חיבור שעון', row.done ? 'מחובר — האימונים נכנסים לבד' : 'גרמין או סטראבה, כדי שהאימונים ייכנסו לבד'],
    photo: ['תמונת פרופיל', row.done ? 'יש' : 'כדי שיזהו אתכם בפיד ובטבלאות'],
    personalInfo: ['פרטים אישיים', row.done ? 'מלאים' : 'טלפון, תאריך לידה ומין'],
    sizes: ['מידות', row.done ? 'מלאות' : 'חולצה ונעליים, בשביל ערכות הקבוצה'],
    notifications: ['התראות', row.done ? 'מופעלות' : 'תזכורות לאימון והודעות מהמאמן'],
  };
  const en: Record<string, [string, string]> = {
    watch: ['Watch', row.done ? 'Connected — runs arrive on their own' : 'Garmin or Strava, so runs arrive on their own'],
    photo: ['Profile photo', row.done ? 'Set' : 'So people recognise you in the feed'],
    personalInfo: ['Personal details', row.done ? 'Filled in' : 'Phone, date of birth and gender'],
    sizes: ['Sizes', row.done ? 'Filled in' : 'Shirt and shoes, for the club kit'],
    notifications: ['Notifications', row.done ? 'On' : 'Workout reminders and messages from the coach'],
  };
  const [name, hint] = (locale === 'he' ? he : en)[row.key] || [row.key, ''];
  // Declared a source, no credentials behind it: say THAT, not "connect a watch".
  if (row.key === 'watch' && !row.done && row.source) {
    const src = row.source.charAt(0).toUpperCase() + row.source.slice(1);
    return {
      name,
      hint: locale === 'he'
        ? `בחרתם ${src}, אבל אין חיבור פעיל והאימונים לא נכנסים`
        : `You chose ${src}, but there is no live connection and runs aren't arriving`,
    };
  }
  return { name, hint };
}

/**
 * The open setup tasks as reader-facing names.
 *
 * Exported because the entry nudge now goes out on two channels — the push above
 * and the email in lib/email (for the members who have no subscription to push
 * to) — and the two naming the same missing thing differently is the seam this
 * module exists to close.
 */
export function gapNames(locale: NotificationLocale, gaps: string[]): string[] {
  return gaps.map((g) => gapName(locale, g)).filter(Boolean);
}

/** A scored setup task as a thing to do, not as a key. */
function gapName(locale: NotificationLocale, gap: string): string {
  const he: Record<string, string> = {
    watch: 'חיבור שעון',
    photo: 'תמונת פרופיל',
    personalInfo: 'פרטים אישיים',
    sizes: 'מידות',
    notifications: 'התראות',
  };
  const en: Record<string, string> = {
    watch: 'your watch',
    photo: 'a profile photo',
    personalInfo: 'your personal details',
    sizes: 'your sizes',
    notifications: 'notifications',
  };
  return (locale === 'he' ? he : en)[gap] || '';
}

/** "א, ב ו-ג" / "a, b and c" — the list as a sentence, not as bullet points. */
function listWords(locale: NotificationLocale, words: string[]): string {
  if (words.length <= 1) return words[0] || '';
  const head = words.slice(0, -1).join(', ');
  const tail = words[words.length - 1];
  return locale === 'he' ? `${head} ו${tail}` : `${head} and ${tail}`;
}

/**
 * Badge names live in the DB in both languages (badges.name_he / name_en), so
 * this takes both and picks — the one case where the copy isn't fully owned by
 * this module.
 */
export function badgeEarnedCopy(
  locale: NotificationLocale,
  p: { nameHe: string; nameEn: string },
): PushCopy {
  return locale === 'he'
    ? { title: `🏅 באדג' חדש: ${p.nameHe}`, body: 'לחצו לצפייה בהישג שלכם' }
    : { title: `🏅 New badge: ${p.nameEn || p.nameHe}`, body: 'Tap to see your achievement' };
}

/**
 * A personal record broken on a run that just synced (lib/prs/new-record-alert.ts).
 * Hebrew distance names, never "5K": a notification is plain text, and "5K" with a
 * colon inside a Hebrew line comes out as "18:12 :5K שיא חדש ב" on the lock screen.
 */
export function newRecordCopy(
  locale: NotificationLocale,
  p: { distancesHe: string[]; distancesEn: string[]; time: string; gainSec: number },
): PushCopy {
  const many = p.distancesHe.length > 1;
  const gainHe = p.gainSec >= 60 ? `${Math.floor(p.gainSec / 60)}:${String(p.gainSec % 60).padStart(2, '0')} דקות` : `${p.gainSec} שניות`;
  const gainEn = p.gainSec >= 60 ? `${Math.floor(p.gainSec / 60)}:${String(p.gainSec % 60).padStart(2, '0')} min` : `${p.gainSec} s`;
  return locale === 'he'
    ? many
      ? { title: `🏆 ${p.distancesHe.length} שיאים חדשים בריצה אחת`, body: `${p.distancesHe.join(' ו־')}. לחצו לראות את כל השיאים שלכם` }
      : { title: `🏆 שיא חדש ב־${p.distancesHe[0]}: ${p.time}`, body: `${gainHe} מהר מהשיא הקודם. לחצו לראות את כל השיאים שלכם` }
    : many
      ? { title: `🏆 ${p.distancesEn.length} new records in one run`, body: `${p.distancesEn.join(' and ')}. Tap to see all your records` }
      : { title: `🏆 New ${p.distancesEn[0]} record: ${p.time}`, body: `${gainEn} faster than your last one. Tap to see all your records` };
}

/** Only the frame is translated — the reply itself is whatever the coach typed. */
export function coachReplyCopy(
  locale: NotificationLocale,
  p: { coachName: string | null | undefined },
): { title: string } {
  const name = (p.coachName || '').trim();
  return locale === 'he'
    ? { title: name ? `💬 תשובה מ${name}` : '💬 תשובה מהמאמן' }
    : { title: name ? `💬 Reply from ${name}` : '💬 Reply from your coach' };
}

/**
 * The other direction: a runner answered the coach in their feedback thread. Who and where,
 * never what — the thread is about pain and how the run felt, and this shows on a lock screen.
 * The name is in the title so two runners' answers are two inbox rows (history.ts folds by title).
 */
export function feedbackAnswerCopy(
  locale: NotificationLocale,
  p: { athleteName: string | null | undefined },
): PushCopy {
  const name = (p.athleteName || '').trim();
  return locale === 'he'
    ? { title: name ? `💬 תשובה חדשה מ-${name}` : '💬 תשובה חדשה', body: 'על המשוב לאימון' }
    : { title: name ? `💬 New reply from ${name}` : '💬 New reply', body: 'On their workout feedback' };
}

/**
 * "The thing you reported is fixed."
 *
 * The reason this exists at all: reporting a bug is unpaid work the reporter
 * does for us, and the only thing that makes anyone do it twice is finding out
 * it led somewhere. The report's own text is quoted back (clipped) rather than
 * described, because by the time a fix ships the reporter has usually forgotten
 * which of their reports this was.
 */
export function reviewResolvedCopy(
  locale: NotificationLocale,
  p: { preview: string | null | undefined; fixedInVersion?: string | null; ticketNo?: number | null },
): PushCopy {
  // The number the reporter was given when they filed it (migration 120), so
  // "fixed" can be matched to the report they are thinking of.
  const ticket = p.ticketNo ? ` #${p.ticketNo}` : '';
  const raw = (p.preview || '').trim().replace(/\s+/g, ' ');
  // Shorter clip when a version line follows it, so the reload instruction isn't
  // the part iOS truncates — it is the only actionable sentence in the message.
  const limit = p.fixedInVersion ? 60 : 80;
  const clipped = raw.length > limit ? `${raw.slice(0, limit)}…` : raw;
  if (locale === 'he') {
    const fallback = 'תודה שדיווחתם — זה תוקן.';
    // The version goes LAST in the Hebrew string. A run of digits at the end of an
    // RTL line lands on the left edge, which reads correctly; the same digits mid
    // sentence drag the punctuation after them to the wrong side.
    const reload = p.fixedInVersion ? ` · פתחו מחדש את האפליקציה לגרסה ${p.fixedInVersion}` : '';
    return { title: ticket ? `✅ דיווח${ticket} טופל` : '✅ הדיווח שלך טופל', body: `${clipped || fallback}${reload}` };
  }
  const fallback = 'Thanks for reporting it — it’s been fixed.';
  const reload = p.fixedInVersion ? ` · reopen the app to get ${p.fixedInVersion}` : '';
  return { title: ticket ? `✅ Report${ticket} is fixed` : '✅ Your report is fixed', body: `${clipped || fallback}${reload}` };
}

/** Sponsor name and deal title are admin-authored; only the header translates. */
export function newPerkCopy(
  locale: NotificationLocale,
  p: { sponsor: string; title: string },
): PushCopy {
  return locale === 'he'
    ? { title: '🎁 שותפות חדשה!', body: `${p.sponsor}: ${p.title}` }
    : { title: '🎁 New partnership!', body: `${p.sponsor}: ${p.title}` };
}

// ── Staff-facing ──────────────────────────────────────────────────────────
// These reach coaches and admins rather than athletes, but a coach picks a
// notification language from the same settings row, so they follow it too.

export function feedbackAlertCopy(
  locale: NotificationLocale,
  p: { athleteName: string; reason: string },
): PushCopy {
  return locale === 'he'
    ? { title: '⚠️ משוב אימון', body: `${p.athleteName}: ${p.reason}` }
    : { title: '⚠️ Session feedback', body: `${p.athleteName}: ${p.reason}` };
}

const AVAILABILITY_HE: Record<string, string> = { active: '· חזרה לריצה', injured: '· סימון פציעה', paused: '· סימון הפסקה' };
const AVAILABILITY_EN: Record<string, string> = { active: 'is back running', injured: 'marked injured', paused: 'is taking a break' };

export function availabilityChangeCopy(
  locale: NotificationLocale,
  p: { athleteName: string; availability: string },
): PushCopy {
  return locale === 'he'
    ? { title: 'עדכון זמינות', body: `${p.athleteName} ${AVAILABILITY_HE[p.availability] ?? p.availability}` }
    : { title: 'Availability', body: `${p.athleteName} ${AVAILABILITY_EN[p.availability] ?? p.availability}` };
}

export function coachMessageCopy(
  locale: NotificationLocale,
  p: { coachName: string; text: string },
): PushCopy {
  const body = p.text.length > 180 ? `${p.text.slice(0, 177)}…` : p.text;
  return locale === 'he'
    ? { title: `הודעה מ${p.coachName}`, body }
    : { title: `Message from ${p.coachName}`, body };
}

export function storeOrderCopy(
  locale: NotificationLocale,
  p: { athleteName: string | null | undefined; itemCount: number; total: number },
): PushCopy {
  const name = (p.athleteName || '').trim();
  return locale === 'he'
    ? {
        title: '🛒 הזמנה חדשה בחנות',
        body: `${name || 'מישהו מהמועדון'}: ${p.itemCount} פריטים · ${p.total} ₪`,
      }
    : {
        title: '🛒 New store order',
        body: `${name || 'An athlete'}: ${p.itemCount} item${p.itemCount === 1 ? '' : 's'} · ₪${p.total}`,
      };
}

// ── Management channel ────────────────────────────────────────────────────
// The four things an admin actually needs to hear about: somebody waiting at
// the door, somebody reporting a fault, a workout that never reached a watch,
// and a sync that stopped. All four go through notifyStaff and all four are
// governed by the `management` toggle.

/**
 * A new academy form. Tapping it opens the installed app on the applicant's
 * card — the one way into the app from outside it on an iPhone, where a link
 * in the staff email always lands in Safari.
 */
export function academyApplicantCopy(
  locale: NotificationLocale,
  p: { name: string; intake?: Record<string, unknown> | null; likelyMember?: string | null; existingTrainee?: boolean; removedBefore?: boolean },
): PushCopy {
  // Somebody who already trains with us filled the details form — not a new applicant.
  if (p.existingTrainee) {
    return locale === 'he'
      ? { title: `📋 ${p.name} · הטופס מולא`, body: 'כבר באקדמיה — לא הרשמה חדשה. לחיצה לאישור.' }
      : { title: `📋 ${p.name} filled in the form`, body: 'An existing trainee, not a new applicant. Tap to approve.' };
  }
  const age = ageFrom(p.intake?.birthDate);
  const focus = focusShort(p.intake?.focus);
  // The club member the form probably is (a Strava signup the email could not find).
  const member = p.likelyMember?.trim();
  if (locale === 'he') {
    const line = [p.name, age ? `גיל ${age}` : '', focus].filter(Boolean).join(' · ');
    if (p.removedBefore) return { title: '🎓 מועמדות חדשה לאקדמיה', body: `${line}\nהחברות במועדון הוסרה בעבר` };
    return { title: '🎓 מועמדות חדשה לאקדמיה', body: member ? `${line}\nאולי כבר במועדון: ${member}` : line };
  }
  const line = [p.name, age ? `age ${age}` : ''].filter(Boolean).join(' · ');
  if (p.removedBefore) return { title: '🎓 New academy applicant', body: `${line}\nRemoved from the club before` };
  return { title: '🎓 New academy applicant', body: member ? `${line}\nMaybe ${member} from the club` : line };
}

/** No name: the one who waits may be a minor, and this is read on a lock screen. */
export const u21RequestCopy = (locale: NotificationLocale): PushCopy => (locale === 'he'
  ? { title: '👋 פנייה חדשה ל־UNDER 21', body: 'הפרטים מחכים ברשימת הפניות' }
  : { title: '👋 New UNDER 21 request', body: 'The details are waiting in the requests list' });

export function signupRequestCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; pending: number },
): PushCopy {
  // Callers resolve the name with signupAlertName(); this is the last gate, and it
  // is here because both call sites once handed over something that was not a name
  // and the failure was invisible from the copy's side. A caller with nothing to
  // say must fall through to "מישהו" rather than put an email address — least of
  // all the synthetic strava_<id>@strava.madregot.local — on a coach's lock screen.
  const name = isHumanName(p.name) ? (p.name as string).trim() : '';
  // The pending total rides in the body rather than the title so a burst of
  // sign-ups reads as one growing queue instead of N interchangeable pings.
  return locale === 'he'
    ? {
        title: '👋 בקשת הרשמה חדשה',
        body: p.pending > 1
          ? `${name || 'מישהו'} · ${p.pending} בקשות ממתינות לאישור`
          : `${name || 'מישהו'} מחכה לאישור`,
      }
    : {
        title: '👋 New sign-up request',
        body: p.pending > 1
          ? `${name || 'Someone'} · ${p.pending} requests waiting for approval`
          : `${name || 'Someone'} is waiting for approval`,
      };
}

/**
 * The daily reminder that people are still waiting for approval
 * (lib/onboarding/pending-reminder). The one-off alert at sign-up time can be
 * missed; one request waited 27 days (analysis 2026-10-10), and everyone who
 * waited days was lost. Names only when they are names (isHumanName).
 */
export function pendingReminderCopy(
  locale: NotificationLocale,
  p: { names: Array<string | null | undefined>; count: number; oldestDays: number },
): PushCopy {
  const named = p.names.filter((n) => isHumanName(n)).map((n) => (n as string).trim()).slice(0, 3);
  const who = named.length ? named.join(', ') + (p.count > named.length ? (locale === 'he' ? ' ועוד' : ' and more') : '') : '';
  return locale === 'he'
    ? {
        title: p.count > 1 ? `⏳ ${p.count} מחכים לאישור יותר מיום` : '⏳ מישהו מחכה לאישור יותר מיום',
        body: `${who ? `${who} · ` : ''}${p.oldestDays > 1 ? `ההמתנה הארוכה ביותר: ${p.oldestDays} ימים. ` : ''}אחרי ימים של המתנה אנשים לא חוזרים.`,
      }
    : {
        title: p.count > 1 ? `⏳ ${p.count} waiting over a day for approval` : '⏳ Someone has waited over a day for approval',
        body: `${who ? `${who} · ` : ''}${p.oldestDays > 1 ? `The oldest has waited ${p.oldestDays} days. ` : ''}People who wait days don't come back.`,
      };
}

export function problemReportCopy(
  locale: NotificationLocale,
  p: { athleteName: string | null | undefined; preview: string | null | undefined },
): PushCopy {
  const name = (p.athleteName || '').trim();
  const raw = (p.preview || '').trim().replace(/\s+/g, ' ');
  const clipped = raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
  return locale === 'he'
    ? {
        title: '🐞 דיווח חדש על תקלה',
        body: clipped ? `${name || 'מישהו מהמועדון'}: ${clipped}` : `דיווח על תקלה מ־${name || 'מישהו מהמועדון'}`,
      }
    : {
        title: '🐞 New problem report',
        body: clipped ? `${name || 'A runner'}: ${clipped}` : `${name || 'A runner'} reported a problem`,
      };
}

const CONTENT_REASON_HE = new Map([['offensive', 'פוגעני'], ['harassment', 'הטרדה'], ['spam', 'ספאם'], ['privacy', 'פרטיות'], ['other', 'אחר']]);

/** A content report filed through /api/feedback: the words of /api/moderation/report. Names nobody and quotes nothing. */
export function filedContentReportCopy(locale: NotificationLocale, reason: string | null): PushCopy {
  const he = CONTENT_REASON_HE.get(reason ?? '');
  return locale === 'he'
    ? { title: 'דיווח על תוכן', body: `דווח תוכן${he ? ` (${he})` : ''} — לבדוק תוך 24 שעות.` }
    : { title: 'Content reported', body: `Something was reported${he ? ` (${reason})` : ''}. Review within 24 hours.` };
}

/**
 * One alert for a whole failed batch, not one per athlete — a Garmin outage
 * fails every delivery in the run, and 20 identical pushes say nothing that the
 * first one didn't.
 */
export function deliveryFailedCopy(
  locale: NotificationLocale,
  p: { failed: number; total: number },
): PushCopy {
  return locale === 'he'
    ? {
        title: '⌚ אימונים לא הגיעו לשעון',
        body: `${p.failed} מתוך ${p.total} שליחות נכשלו`,
      }
    : {
        title: '⌚ Workouts didn’t reach the watch',
        body: `${p.failed} of ${p.total} deliveries failed`,
      };
}

/**
 * To the ATHLETE: their watch link is gone, so the week did not reach them.
 *
 * `deliveryFailedCopy` above is the coach's version of the same event and is deliberately a
 * different sentence. The coach is told a count, because their question is how bad the batch
 * was. The athlete is told the one thing they can do, because nothing about the count is
 * actionable to them — and this notification is only ever sent when there IS something to do
 * (see `garmin/delivery-failure.ts`; a Garmin outage never reaches this text).
 *
 * It names the consequence in the body rather than the cause in the title. "החיבור לגרמין
 * נפסק" is a technical event somebody can file away for later; "אין לך אימונים על השעון" is
 * Monday morning, and it is the fact that makes reconnecting worth doing now.
 */
export function watchDisconnectedCopy(locale: NotificationLocale): PushCopy {
  return locale === 'he'
    ? {
        title: '⌚ אין לך אימונים על השעון',
        body: 'החיבור לגרמין נפסק, ולכן האימונים החדשים לא נשלחו. חיבור מחדש לוקח דקה.',
      }
    : {
        title: '⌚ Your watch has no workouts',
        body: 'The Garmin connection dropped, so the new workouts weren’t sent. Reconnecting takes a minute.',
      };
}

/** The daily "the pipe is dry" check. `hours` is how long it's been. */
/** The videos' budget guard (lib/photos/mux): it is on, half the free viewing minutes are used, or the copies are off. */
export function videoBudgetCopy(
  locale: NotificationLocale,
  p: { stage: 'on' | 'warn' | 'stop'; used: number; free: number },
): PushCopy {
  const pct = Math.round((p.used / p.free) * 100);
  if (p.stage === 'on') {
    return locale === 'he'
      ? { title: '🎬 ניטור עלויות הסרטונים פעיל', body: `נוצלו ${pct}% מדקות הצפייה החינמיות החודש. התראה ב־50%, ובּ־80% הסרטונים עוברים לגרסה המקורית — בלי עלות` }
      : { title: '🎬 Video cost monitoring is on', body: `${pct}% of this month's free viewing minutes used. An alert at 50%; at 80% videos switch to the originals — at no cost` };
  }
  if (p.stage === 'stop') {
    return locale === 'he'
      ? { title: '🎬 הסרטונים עברו לגרסה המקורית', body: `נוצלו ${pct}% מדקות הצפייה החינמיות החודש. כדי שלא יעלה כסף, הסרטונים מתנגנים מהמקור עד תחילת החודש הבא` }
      : { title: '🎬 Videos switched to the originals', body: `${pct}% of this month's free viewing minutes are used. So it won't cost money, videos play from the originals until next month` };
  }
  return locale === 'he'
    ? { title: '🎬 חצי מדקות הצפייה החינמיות נוצלו', body: `${pct}% מהדקות החינמיות של החודש. ב־80% הסרטונים יעברו אוטומטית לגרסה המקורית, בלי עלות` }
    : { title: '🎬 Half the free viewing minutes are used', body: `${pct}% of this month's free minutes. At 80% the videos switch to the originals automatically, at no cost` };
}

/** Q27-1: Drive keeps refusing the quality session's photo folder. Staff only, once a day. */
export function sessionFolderFailedCopy(
  locale: NotificationLocale,
  p: { day: string; failures: number; permission: boolean; missing?: boolean },
): PushCopy {
  if (p.missing) {
    return locale === 'he'
      ? {
          title: '📁 תיקיית התמונות לא נוצרה',
          body: `התיקייה של ${p.day} לא נוצרה (${p.failures} ניסיונות): תיקיית האב לא נמצאה ב-Drive. היא נמחקה, או שלא שותפה עם חשבון השירות של Google בהרשאת עורך (Editor). המערכת ממשיכה לנסות כל 5 דקות.`,
        }
      : {
          title: '📁 Photo folder not created',
          body: `${p.day}'s folder failed ${p.failures} times: the parent Drive folder was not found. It was deleted, or is not shared with the Google service account as Editor. Retrying every 5 minutes.`,
        };
  }
  return locale === 'he'
    ? {
        title: '📁 תיקיית התמונות לא נוצרה',
        body: p.permission
          ? `התיקייה של ${p.day} לא נוצרה (${p.failures} ניסיונות): לחשבון השירות של Google אין הרשאה. צריך לשתף איתו את תיקיית האב ב-Drive בהרשאת עורך (Editor). המערכת ממשיכה לנסות כל 5 דקות.`
          : `התיקייה של ${p.day} לא נוצרה (${p.failures} ניסיונות) — Google Drive מחזיר שגיאה. המערכת ממשיכה לנסות כל 5 דקות.`,
      }
    : {
        title: '📁 Photo folder not created',
        body: p.permission
          ? `${p.day}'s folder failed ${p.failures} times: the Google service account has no permission. Share the parent Drive folder with it as Editor. Retrying every 5 minutes.`
          : `${p.day}'s folder failed ${p.failures} times — Google Drive returns an error. Retrying every 5 minutes.`,
      };
}

export function syncStalledCopy(
  locale: NotificationLocale,
  p: { hours: number },
): PushCopy {
  return locale === 'he'
    ? {
        title: '🔌 לא נכנסו ריצות',
        body: `${p.hours} שעות ללא סנכרון של אף ריצה — כדאי לבדוק את החיבורים`,
      }
    : {
        title: '🔌 Nothing has synced',
        body: `No activity has synced for ${p.hours} hours — worth checking the connections`,
      };
}

// ── Surveys ───────────────────────────────────────────────────────────────
// A survey's question is written by whoever created it (a coach, or a
// recurring_survey_templates row) and is already stored in both languages, so
// the question itself goes through pickBilingual rather than being translated
// here. Only the surrounding prompt and the non-responder nudge are ours.

/**
 * Picks the reader's language out of a pair of DB columns (`*_he` / `*_en`),
 * falling back to whichever one is actually filled in. Admins routinely leave
 * the English column empty, and an empty push is worse than one in the wrong
 * language — so this never returns ''. Fixes the long-standing `body_he ||
 * body_en` in the notification routes, which always won for Hebrew even when
 * an English translation existed.
 */
export function pickBilingual(
  locale: NotificationLocale,
  p: { he: string | null | undefined; en: string | null | undefined },
): string {
  const he = (p.he || '').trim();
  const en = (p.en || '').trim();
  return locale === 'en' ? en || he : he || en;
}

/** The "there's a survey waiting" line under a coach-authored question. */
export const SURVEY_PROMPT_BODY: Record<NotificationLocale, string> = {
  he: 'לחצו לענות על הסקר',
  en: 'Tap to answer the survey',
};

/** The line under the question in a reminder to somebody who has not answered yet. */
/** To everybody, whether they answered or not. */
export const SURVEY_STILL_OPEN_BODY: Record<NotificationLocale, string> = {
  he: 'הסקר עדיין פתוח, לחצו לענות',
  en: 'The survey is still open. Tap to answer',
};

export const SURVEY_REMIND_BODY: Record<NotificationLocale, string> = {
  he: 'עוד לא ענית — לחצו לענות',
  en: "You haven't answered yet. Tap to answer",
};
/** A reminder row's text for one reader: our own sentence in their language, the staff's words as written. */
export function surveyReminderBody(bodyHe: string, locale: NotificationLocale): string {
  const ours = [SURVEY_REMIND_BODY, SURVEY_STILL_OPEN_BODY].find((b) => b.he === bodyHe);
  return ours ? ours[locale] : bodyHe;
}

/**
 * To the approvers: tomorrow's pre-workout pushes are waiting for an OK
 * (lib/notifications/approval.ts). Nothing goes to the runners until one of
 * them approves; `reminder` is the second ask, shortly before the first push.
 */
export function approvalRequestCopy(
  locale: NotificationLocale,
  p: { day: number; hour: number; workoutName?: string | null; reminder?: boolean },
): PushCopy {
  const d = dayName(locale, p.day);
  const hh = `${String(p.hour).padStart(2, '0')}:00`;
  const name = (p.workoutName || '').trim();
  // Mockup ~/.cache/madregot/quality-schedule (10-23): asked the evening before the
  // reminder day; untouched, the regular push still goes out at its hour.
  if (locale === 'he') {
    return p.reminder
      ? { title: `⏰ עוד לא אישרת את ההתראות ליום ${d}`, body: `בלי שינוי, מחר ב־${hh} תצא ההתראה הרגילה. לחיצה לשנות` }
      : { title: `🏃 ${d}: אימון איכות${name ? ` · ${name}` : ''}`, body: `מחר ב־${hh} יוצאת לרצים ההתראה הרגילה. לחיצה לשנות ולאשר` };
  }
  return p.reminder
    ? { title: `⏰ ${d}'s pushes aren't approved yet`, body: `Unchanged, the regular push goes out tomorrow at ${hh}. Tap to change` }
    : { title: `🏃 ${d}: quality session${name ? ` · ${name}` : ''}`, body: `Tomorrow at ${hh} the regular push goes out to the runners. Tap to change and approve` };
}

/** To the staff: a push of this week was not sent to anybody. There is more than one possible reason (a read, a write or the send itself failed, or it waited for the other reminder), so the text names none. `day` = the team day it was about; null = the weekly story. `stage` = which of that day's two reminders, as the settings name them. */
export function pushNotSentCopy(locale: NotificationLocale, p: { day: number | null; stage?: 'dayBefore' | 'eveningBefore' }): PushCopy {
  const evening = p.stage === 'eveningBefore';
  if (locale === 'he') {
    return {
      title: p.day === null ? '⚠️ ההתראה על סיכום השבוע לא נשלחה' : `⚠️ תזכורת "${evening ? 'ערב לפני' : 'יום לפני'}" ליום ${dayName(locale, p.day)} לא נשלחה`,
      body: 'היא לא יצאה לאף אחד. אפשר לשלוח הודעה במקומה',
    };
  }
  return {
    title: p.day === null ? "⚠️ The weekly story push wasn't sent" : `⚠️ The "${evening ? 'evening before' : 'day before'}" reminder for ${dayName(locale, p.day)} wasn't sent`,
    body: 'It went to nobody. You can send a message instead',
  };
}

export function surveyNudgeCopy(locale: NotificationLocale, p: { day: number }): PushCopy {
  return locale === 'he'
    ? {
        title: 'עוד לא ענית על הדבוקות? 🏃',
        body: `בחרו דבוקה לאימון יום ${dayName('he', p.day)} לפני שהזמן נגמר`,
      }
    : {
        title: "Haven't picked your pack? 🏃",
        body: `Choose a pack for ${dayName('en', p.day)}'s session before time runs out`,
      };
}

// ── Academy thread ────────────────────────────────────────────────────────
//
// The point of these two: before them, a weekly review saved to the database and
// the trainee had no way of learning it existed. WhatsApp at least buzzed.

/**
 * "Your review is here."
 *
 * Names the mentor, because that is what makes it a message from a person rather
 * than an app event — and the club is 1:1, so the trainee knows the name.
 */
export function academyFeedbackCopy(
  locale: NotificationLocale,
  p: { mentorName?: string | null },
): PushCopy {
  const who = (p.mentorName || '').trim();
  return locale === 'he'
    ? {
        title: who ? `משוב על השבוע מ־${who} 📝` : 'יש לך משוב חדש על השבוע 📝',
        body: 'לחצו לקרוא ולהגיב',
      }
    : {
        title: who ? `${who} wrote your weekly review 📝` : 'Your weekly review is ready 📝',
        body: 'Tap to read and reply',
      };
}

/**
 * A message in the academy thread.
 *
 * Carries a PREVIEW, unlike most copy here, because a chat notification with no
 * text is a reason to open the app rather than a message — and the whole point of
 * moving off WhatsApp was not to make the club's coaching quieter.
 */
export function academyThreadMessageCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; text: string },
): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  const preview = p.text.trim().replace(/\s+/g, ' ');
  const clipped = preview.length > 90 ? `${preview.slice(0, 90)}…` : preview;
  return locale === 'he'
    ? { title: `הודעה מ־${who} 💬`, body: clipped || 'לחצו לקריאה' }
    : { title: `${who} sent you a message 💬`, body: clipped || 'Tap to read' };
}

/**
 * Set 13.12 C10: a new message in a U21 youth ↔ staff thread (POST /api/youth/messages). NEVER the text: the
 * banner sits on a lock screen, and the thread is a minor's. To the youth: who wrote is "the coaches", not a
 * name. To staff: the youth's first name, so they know whose thread to open.
 */
export function youthMessageCopy(
  locale: NotificationLocale,
  p: { toStaff: boolean; youthName?: string | null },
): PushCopy {
  if (!p.toStaff) {
    return locale === 'he'
      ? { title: 'הודעה חדשה מהמאמנים 💬', body: 'לחצו לקריאה' }
      : { title: 'New message from your coaches 💬', body: 'Tap to read' };
  }
  const first = (p.youthName || '').trim().split(/\s+/)[0] || SOMEONE[locale];
  return locale === 'he'
    ? { title: `הודעה מ־${first} (U21) 💬`, body: 'לחצו לקריאה' }
    : { title: `${first} (U21) sent a message 💬`, body: 'Tap to read' };
}

/** The names of the trainees who wait: three, then how many more. */
function waitingNames(locale: NotificationLocale, names: string[]): string {
  const more = names.length - 3;
  const shown = names.slice(0, 3).join(', ');
  return more > 0 ? `${shown} ${locale === 'he' ? `ועוד ${more}` : `and ${more} more`}` : shown;
}

/**
 * T120: questions from trainees in the leader's pack have waited N hours with no answer, once an evening. To a
 * pack leader, a runner: the names and the wait, never the text (lib/packs/leader-safe.ts).
 */
export function askCoachUnhandledLeaderCopy(locale: NotificationLocale, p: { names: Array<string | null | undefined>; hours: number }): PushCopy {
  const names = p.names.map((n) => (n || '').trim() || SOMEONE[locale]);
  if (names.length === 1) {
    return locale === 'he'
      ? { title: `⏳ השאלה של ${names[0]} למאמן עדיין לא טופלה`, body: `${p.hours} שעות בלי תשובה. שווה לבדוק שמישהו עונה` }
      : { title: `⏳ ${names[0]}'s question to their coach is still unanswered`, body: `${p.hours} hours with no reply. Worth checking someone answers` };
  }
  return locale === 'he'
    ? { title: `⏳ ${names.length} שאלות למאמן מהדבוקה עדיין לא טופלו`, body: waitingNames(locale, names) }
    : { title: `⏳ ${names.length} questions from your pack to their coach are still unanswered`, body: waitingNames(locale, names) };
}

/** E-02: to a trainee's coach, once an evening: how many questions wait for an answer, and whose. Never the text. */
export function askCoachUnhandledStaffCopy(locale: NotificationLocale, p: { names: Array<string | null | undefined>; hours: number }): PushCopy {
  const names = p.names.map((n) => (n || '').trim() || SOMEONE[locale]);
  if (names.length === 1) {
    return locale === 'he'
      ? { title: `⏳ השאלה של ${names[0]} מחכה לתשובה`, body: `${p.hours} שעות בלי תשובה` }
      : { title: `⏳ ${names[0]}'s question is waiting for an answer`, body: `${p.hours} hours with no reply` };
  }
  return locale === 'he'
    ? { title: `⏳ ${names.length} שאלות של מתאמנים מחכות לתשובה`, body: waitingNames(locale, names) }
    : { title: `⏳ ${names.length} trainee questions are waiting for an answer`, body: waitingNames(locale, names) };
}

/** Row 40: planned runs missed in a row, to the trainee's own academy coach, once a day. A count, never a name. */
export function missedStreakCopy(locale: NotificationLocale, p: { threshold: number; added: number }): PushCopy {
  return locale === 'he'
    ? { title: 'אימונים ברצף שלא בוצעו', body: `${p.threshold} או יותר ברצף · מתאמנים שנוספו היום: ${p.added}` }
    : { title: 'Planned workouts missed in a row', body: `${p.threshold} or more in a row · New today: ${p.added}` };
}

/** The same to the leader of a pack, a runner: a count of their own pack, never a name and never a reason. `packs`: how many they lead, for one count of them all. */
export function missedStreakLeaderCopy(locale: NotificationLocale, p: { threshold: number; added: number; packs: number }): PushCopy {
  if (p.packs > 1) return locale === 'he'
    ? { title: 'אימונים ברצף שלא בוצעו', body: `${p.threshold} או יותר ברצף השבוע · נוספו היום בכל הדבוקות שלך יחד: ${p.added}. הפירוט ב״השבוע של הדבוקה״ של כל דבוקה` }
    : { title: 'Planned workouts missed in a row', body: `${p.threshold} or more in a row this week · New today in all your packs together: ${p.added}. Details in "The pack's week" of each pack` };
  return locale === 'he'
    ? { title: 'אימונים ברצף שלא בוצעו', body: `${p.threshold} או יותר ברצף השבוע · נוספו היום בדבוקה: ${p.added}. הפירוט ב״השבוע של הדבוקה״` }
    : { title: 'Planned workouts missed in a row', body: `${p.threshold} or more in a row this week · New today in your pack: ${p.added}. Details in "The pack's week"` };
}

/** Task 137d: Garmin links of a coach's own trainees that broke. A count, never a name. */
export function garminLinkBrokenCopy(locale: NotificationLocale, p: { count: number }): PushCopy {
  return locale === 'he'
    ? { title: 'החיבור ל־Garmin הופסק', body: `מתאמנים שהחיבור שלהם הופסק: ${p.count}. עד חיבור מחדש לא יגיעו משם ריצות.` }
    : { title: 'A Garmin connection stopped', body: `Trainees whose connection stopped: ${p.count}. No runs arrive from it until it is connected again.` };
}

/**
 * T119: a trainee in the leader's pack asked their coach something. To a pack leader, who is
 * a runner: the name only, never the text (it can be about pain — lib/packs/leader-safe.ts).
 */
export function askCoachLeaderCopy(locale: NotificationLocale, p: { name: string | null | undefined }): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `💬 ${who} שאלו את המאמן`, body: 'שווה לבדוק שמישהו עונה' }
    : { title: `💬 ${who} asked their coach a question`, body: 'Worth checking someone answers' };
}

/**
 * A coach moved this member to another pace pack (lib/groups/pack-move.ts). The
 * member's own Saturday change sends nothing: they asked for it. The watch line is
 * the reassurance they would otherwise ask the coach for — the workouts already on
 * the watch carry every pack's pace, so normally nothing changes there.
 */
export function packMovedCopy(
  locale: NotificationLocale,
  p: { lane: 1 | 2 | 3 | 4; resent: boolean; /** Days of their own week are ahead: those carry their own paces only. */ personal?: boolean;
    /** Days (0 = Sunday) that differ in the new pack and the watch doesn't show. */ notUpdated?: number[];
    /** Days where the earlier workout is still there beside the new one. */ both?: number[]; /** "18.10" when it starts on Saturday, not today. */ from?: string;
    /** Nothing of ours is on the watch, or that could not be read: then nothing is said to stay there (`pack_move_true_words`). */ watch?: 'none' | 'unread' },
): PushCopy {
  if (p.from && p.watch) {
    return locale === 'he'
      ? { title: `👟 משבת ${p.from} עוברים לדבוקה ${p.lane}`, body: 'עד אז ממשיכים כרגיל.' }
      : { title: `👟 From Saturday ${p.from} you move to pack ${p.lane}`, body: 'Until then nothing changes.' };
  }
  if (p.from) {
    return locale === 'he'
      ? { title: `👟 משבת ${p.from} עוברים לדבוקה ${p.lane}`, body: 'עד אז ממשיכים כרגיל. האימונים בשעון לא משתנים.' }
      : { title: `👟 From Saturday ${p.from} you move to pack ${p.lane}`, body: 'Until then nothing changes. The workouts on your watch stay as they are.' };
  }
  if (p.notUpdated?.length || p.both?.length) {
    const he = locale === 'he';
    const days = (list: number[]) => list.map((d) => (he
      ? `יום ${['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][d]}`
      : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d])).join(', ');
    const body = [
      p.notUpdated?.length ? (he
        ? `ללא עדכון בשעון: ${days(p.notUpdated)}. האימונים של הדבוקה החדשה מופיעים באפליקציה.`
        : `Not updated on your watch: ${days(p.notUpdated)}. Your new pack's workouts are in the app.`) : '',
      p.resent ? (p.notUpdated?.length
        ? (he ? 'שאר הימים שהשתנו עודכנו.' : 'The other days that changed were updated.')
        : (he ? 'האימונים שנשארו השבוע עודכנו בשעון לפי הדבוקה החדשה.' : "This week's remaining workouts were updated on your watch for your new pack.")) : '',
      p.both?.length ? (he ? `בשעון נשאר גם האימון הקודם: ${days(p.both)}.` : `The earlier workout is still on the watch too: ${days(p.both)}.`) : '',
    ].filter(Boolean).join(' ');
    return { title: he ? `👟 עברת לדבוקה ${p.lane}` : `👟 You moved to pack ${p.lane}`, body };
  }
  if (p.watch && !p.resent) {
    return locale === 'he'
      ? { title: `👟 עברת לדבוקה ${p.lane}`, body: `${p.watch === 'unread' ? 'לא הצלחנו לבדוק את השעון. ' : ''}האימונים של הדבוקה החדשה מופיעים באפליקציה.` }
      : { title: `👟 You moved to pack ${p.lane}`, body: `${p.watch === 'unread' ? "We couldn't check your watch. " : ''}Your new pack's workouts are in the app.` };
  }
  return locale === 'he'
    ? {
        title: `👟 עברת לדבוקה ${p.lane}`,
        body: p.resent
          ? 'האימונים שנשארו השבוע עודכנו בשעון לפי הדבוקה החדשה.'
          : p.personal ? 'האימונים בשעון לא משתנים.' : 'האימונים בשעון לא משתנים — יש בהם את הקצבים של כל הדבוקות.',
      }
    : {
        title: `👟 You moved to pack ${p.lane}`,
        body: p.resent
          ? "This week's remaining workouts were updated on your watch for your new pack."
          : p.personal ? 'The workouts on your watch stay as they are.' : 'The workouts on your watch stay as they are — they carry every pack\'s pace.',
      };
}

/** A request to change pack got a "no" (A-04). Not why: that is for the coach to say. */
export function packRequestDeclinedCopy(locale: NotificationLocale): PushCopy {
  return locale === 'he'
    ? { title: '👟 הבקשה לעבור דבוקה לא אושרה', body: 'הדבוקה שלך נשארת כמו שהיא. לכל שאלה אפשר לפנות לצוות האימון.' }
    : { title: '👟 Your request to change pack was not approved', body: 'Your pack stays as it is. Ask your coach with any question.' };
}

/** A coach took this member out of their pack, to no other (A-05). What stays, and who to ask; not why.
 *  `resent`: with no pack the watch follows the middle one, so some days were sent again and "stay" is not true. null = not
 *  known what is on the watch: nothing is said of it. */
export function packLeftCopy(locale: NotificationLocale, p: { resent: boolean | null }): PushCopy {
  const watch = p.resent === null ? '' : locale === 'he'
    ? (p.resent ? 'חלק מהאימונים בשעון עודכנו. ' : 'האימונים שכבר בשעון נשארים. ')
    : (p.resent ? 'Some workouts on your watch were updated. ' : 'The workouts already on your watch stay. ');
  return locale === 'he'
    ? { title: '👟 השיוך שלך לדבוקה עודכן', body: `כרגע אין לך דבוקה קבועה. ${watch}לכל שאלה אפשר לפנות לצוות האימון.` }
    : { title: '👟 Your pack was updated', body: `You have no fixed pack right now. ${watch}Ask your coach with any question.` };
}

/**
 * A trainee set or changed their own goal (the goal module). To each of their coaches, with
 * what the coach needs to act on it: the race, the target, and where it falls in a block.
 */
export function academyGoalSetCopy(
  locale: NotificationLocale,
  p: { name: string; race: string; detail: string; block: string },
): PushCopy {
  const name = (p.name || '').trim() || SOMEONE[locale];
  return locale === 'he'
    ? { title: `🎯 מטרה חדשה ל־${name}: ${p.race}`, body: [p.detail, p.block].filter(Boolean).join(' · ') }
    : { title: `🎯 ${name} set a goal: ${p.race}`, body: [p.detail, p.block].filter(Boolean).join(' · ') };
}

/**
 * A trainee who ALREADY trained in the academy was moved into the app (the migration path).
 * Not "you joined the academy": they did, months ago. What changed is where it lives.
 */
export function academyMovedInCopy(
  locale: NotificationLocale,
  p: { coach?: string | null },
): PushCopy {
  const coach = (p.coach || '').trim();
  return locale === 'he'
    ? {
        title: '🎓 האקדמיה עוברת לאפליקציה',
        body: `${coach ? `${coach} מחכה לך כאן: ` : 'מעכשיו כאן: '}התוכנית, הקצבים לשעון והפידבק. לחיצה פותחת את האקדמיה.`,
      }
    : {
        title: '🎓 The academy is moving into the app',
        body: `${coach ? `${coach} is waiting for you here: ` : 'From now on, here: '}your plan, your watch paces and your feedback. Tap to open the academy.`,
      };
}

/** A trainee answered the "4 questions" themselves (the existing-trainee path). To their coaches. The fourth, their
 *  limitations, is left out and so is that there are none: this shows on a lock screen and stays in the history. */
export function academyQuestionsAnsweredCopy(
  locale: NotificationLocale,
  p: { name: string; days: number[]; weeklyKm: number | null },
): PushCopy {
  const name = (p.name || '').trim() || SOMEONE[locale];
  const he = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
  const en = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const days = p.days.map((d) => (locale === 'he' ? he : en)[d]).join(' ');
  const parts = locale === 'he'
    ? [days, p.weeklyKm != null ? `${p.weeklyKm} ק״מ בשבוע` : null]
    : [days, p.weeklyKm != null ? `${p.weeklyKm} km a week` : null];
  return locale === 'he'
    ? { title: `📝 תשובות על השאלות מ־${name}`, body: parts.filter(Boolean).join(' · ') }
    : { title: `📝 ${name} answered the questions`, body: parts.filter(Boolean).join(' · ') };
}

/**
 * The move-in board's reminder to a trainee (the test has its own request copy). The watch step promises neither how
 * long it takes nor that Garmin lets them in: Garmin may refuse a new connection for days.
 */
export function academyMoveInNudgeCopy(locale: NotificationLocale, p: { step: 'watch' | 'questions' }): PushCopy {
  if (p.step === 'watch') {
    return locale === 'he'
      ? { title: '⌚ עוד אין שעון מחובר', body: 'בלי חיבור הריצות לא מגיעות לאפליקציה לבד. בהגדרות רואים מה אפשר לחבר עכשיו.' }
      : { title: '⌚ No watch connected yet', body: "Without a connection your runs don't reach the app by themselves. Settings show what can be connected right now." };
  }
  return locale === 'he'
    ? { title: '📝 4 שאלות קצרות מחכות לך', body: 'ימים, ק״מ, מטרה ומגבלות — כדי שהמאמן יבנה שבוע שמתאים לך.' }
    : { title: '📝 4 short questions are waiting', body: 'Days, km, goal and limitations — so your coach builds a week that fits you.' };
}

/**
 * To the academy managers: a coach lost the coach role, and these trainees were left without them. `stays`: others could
 * not be released and the role is about to be put back, so nothing is said about the coach leaving.
 */
export function academyCoachRoleRemovedCopy(locale: NotificationLocale, p: { coach: string; count: number; orphaned: number; stays?: boolean }): PushCopy {
  if (locale === 'he') {
    const moved = p.count === 1 ? 'שיבוץ אחד בוטל' : `${p.count} מתאמנים הועברו`;
    const left = p.orphaned
      ? (p.orphaned === 1 ? 'יש שיבוץ אחד להשלים.' : `${p.orphaned} נשארו בלי מאמן — צריך לשבץ.`)
      : p.count === 1 ? 'הליווי ממשיך אצל שאר המאמנים.' : 'לכולם יש עוד מאמן.';
    return { title: p.stays ? `🎓 שינוי במתאמנים של ${p.coach}` : `🎓 ${p.coach} כבר לא במאמני האקדמיה`, body: `${moved}. ${left}` };
  }
  const moved = p.count === 1 ? 'One trainee was unassigned' : `${p.count} trainees were unassigned`;
  const left = p.orphaned
    ? `${p.orphaned === 1 ? 'One has' : `${p.orphaned} have`} no coach now.`
    : 'All of them still have another coach.';
  return { title: p.stays ? `🎓 A change in ${p.coach}'s trainees` : `🎓 ${p.coach} is no longer an academy coach`, body: `${moved}. ${left}` };
}

/**
 * The photos are up (#106) — to the whole club. A quality morning names its
 * workout; an event (a folder made by hand on a day with no quality session)
 * names the folder instead.
 */
export function sessionPhotosCopy(locale: NotificationLocale, p: { workout: string | null; event?: string | null }): PushCopy {
  const what = p.workout || p.event || '';
  if (!p.workout && p.event) {
    return locale === 'he'
      ? { title: '📸 התמונות עלו לאפליקציה', body: `${what} · לחיצה פותחת את כל התמונות` }
      : { title: '📸 The photos are up in the app', body: `${what} · Tap to see them all` };
  }
  return locale === 'he'
    ? { title: '📸 התמונות מאימון הבוקר עלו', body: `${what ? `${what} · ` : ''}לחיצה פותחת את כל התמונות` }
    : { title: '📸 Photos from this morning\'s session are up', body: `${what ? `${what} · ` : ''}Tap to see them all` };
}

/** The evening before a quality day: its photo folder is ready (#106). To the editors. */
export function sessionFolderReadyCopy(locale: NotificationLocale, p: { day: string }): PushCopy {
  return locale === 'he'
    ? { title: '📂 התיקייה לתמונות של מחר מוכנה', body: `אימון איכות · ${p.day} — לחיצה פותחת אותה בדרייב. מעלים לשם, והתמונות עולות לפיד לבד.` }
    : { title: '📂 Tomorrow\'s photo folder is ready', body: `Quality session · ${p.day} — tap to open it in Drive. Upload there; the photos reach the feed by themselves.` };
}

/** To the birthday person at 7:00: their year story is ready. */
export function birthdayYearCopy(locale: NotificationLocale, p: { name: string; km: number }): PushCopy {
  const km = p.km.toLocaleString('en-US');
  return locale === 'he'
    ? { title: `🎂 מזל טוב ${p.name}!`, body: `הכנו לך את השנה שלך בריצה — ${km} ק״מ. לחיצה לצפייה.` }
    : { title: `🎂 Happy birthday ${p.name}!`, body: `Your year of running is ready — ${km} km. Tap to see it.` };
}

/** The morning check found photos in the quality session's folder (10-19). To the editors only. */
/** The morning's first photos in the folder: the one push the editors get for them (Ofer, 2026-10-20). */
export function sessionPhotosStartedCopy(locale: NotificationLocale, p: { count: number }): PushCopy {
  return locale === 'he'
    ? { title: '📸 התמונות של הבוקר מתחילות לעלות', body: `${p.count} ראשונות בתיקייה · נגיעה כדי לבדוק ולפרסם` }
    : { title: "📸 This morning's photos are coming in", body: `The first ${p.count} are in the folder · tap to check and publish` };
}

// ── Run together v3 (migration 190) ─────────────────────────────────────────

const firstName = (n: string | null | undefined, locale: NotificationLocale) => ((n || '').trim().split(/\s+/)[0]) || SOMEONE[locale];

/** The host moved the time — to everyone going or waiting. */
export function meetupTimeChangedCopy(locale: NotificationLocale, p: { hostName: string | null | undefined; from: string; to: string; title: string }): PushCopy {
  const host = firstName(p.hostName, locale);
  return locale === 'he'
    ? { title: `השעה השתנתה: ${p.from} ← ${p.to}`, body: `${p.title} · שינוי מ־${host}. ההרשמה שלך נשארת — אם לא מתאים, אפשר לצאת.` }
    : { title: `Time changed: ${p.from} → ${p.to}`, body: `${host} moved ${p.title}. You're still in — you can leave if it doesn't work.` };
}

/** The host called it off. */
export function meetupCancelledCopy(locale: NotificationLocale, p: { hostName: string | null | undefined; startTime: string; note: string | null }): PushCopy {
  const host = firstName(p.hostName, locale);
  return locale === 'he'
    ? { title: `הריצה של ${p.startTime} בוטלה`, body: p.note ? `${host}: ${p.note}` : `ביטול מ־${host}` }
    : { title: `The ${p.startTime} run is cancelled`, body: p.note ? `${host}: ${p.note}` : `${host} cancelled the run` };
}

/** A place opened and the waitlister is in. */
export function meetupPromotedCopy(locale: NotificationLocale, p: { startTime: string; title: string }): PushCopy {
  return locale === 'he'
    ? { title: `התפנה מקום — ההרשמה שלך נקלטה`, body: `${p.title} · ${p.startTime}. המקום המדויק והתיאום פתוחים.` }
    : { title: `A place opened — you're in`, body: `${p.title} · ${p.startTime}. The exact spot and chat are open.` };
}

/** T−60. Only the people going hear it, so the exact place may be named. */
export function meetupSoonCopy(locale: NotificationLocale, p: { startTime: string; place: string; going: number }): PushCopy {
  return locale === 'he'
    ? { title: `בעוד שעה · ${p.startTime}`, body: `${p.place} · ${p.going} מגיעים` }
    : { title: `In an hour · ${p.startTime}`, body: `${p.place} · ${p.going} going` };
}

// ── Pain reports (lib/feedback/pain.ts) ─────────────────────────────────────
// To the runner's own coaches only, never to a group or club channel. A push shows on a lock screen and stays in
// the history: who, and that there is something to open. Never where it hurts, how much, or what was written.
export function painReportCopy(
  locale: NotificationLocale,
  p: { athleteName: string; severe: boolean },
): PushCopy {
  return locale === 'he'
    ? { title: p.severe ? '🩹 דיווח כאב — חמור' : '🩹 דיווח כאב', body: `${p.athleteName} · לחיצה פותחת את הדיווח` }
    : { title: p.severe ? '🩹 Pain report — severe' : '🩹 Pain report', body: `${p.athleteName} · tap to open the report` };
}

/**
 * A pain alert to somebody who reads the pain because of what they are to the runner (lib/feedback/pain-relations.ts):
 * nobody's name and not what it is about, on the lock screen and in the inbox. The same words for all three pain pushes.
 */
export function neutralReportCopy(locale: NotificationLocale): PushCopy {
  return locale === 'he'
    ? { title: 'Madregot', body: 'יש דיווח חדש, לפתיחה באפליקציה' }
    : { title: 'Madregot', body: 'There is a new report. Open the app to read it.' };
}

export function painFollowupCopy(locale: NotificationLocale): PushCopy {
  return locale === 'he'
    ? { title: 'איך ההרגשה היום?', body: 'לחיצה לעדכון — שנייה אחת' }
    : { title: 'How are you feeling today?', body: 'Tap to update — one second' };
}

export function painNoCheckinCopy(locale: NotificationLocale, p: { athleteName: string }): PushCopy {
  return locale === 'he'
    ? { title: 'דיווח כאב בלי עדכון', body: `${p.athleteName} · אין עדכון על הדיווח כבר שבועיים — כדאי לבדוק` }
    : { title: 'Pain report, no update', body: `${p.athleteName} hasn't updated their report in two weeks` };
}

export function painReplyCopy(locale: NotificationLocale, p: { coachName: string }): PushCopy {
  return locale === 'he'
    ? { title: `תשובה על הדיווח מ־${p.coachName}`, body: 'לחיצה פותחת את התשובה' }
    : { title: `${p.coachName} replied to your report`, body: 'Tap to read the reply' };
}

/** Group chat (b26): "<name> · <group>" over the message, like a group chat banner everywhere else. */
/** Someone @mentioned you in a group chat: says so up front, then the line. */
export function groupChatMentionCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; group: string; text: string },
): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  const preview = p.text.trim().replace(/\s+/g, ' ');
  const clipped = preview.length > 90 ? `${preview.slice(0, 90)}…` : preview;
  const title = locale === 'he' ? `אזכור מ־${who} · ${p.group}` : `${who} mentioned you · ${p.group}`;
  return { title, body: clipped || (locale === 'he' ? 'לחצו לקריאה' : 'Tap to read') };
}

export function groupChatMessageCopy(
  locale: NotificationLocale,
  p: { name: string | null | undefined; group: string; text: string },
): PushCopy {
  const who = (p.name || '').trim() || SOMEONE[locale];
  // A tagged teammate reads as @Name, not the raw `@[Name](uuid)` token.
  const clipped = mentionPreview(p.text, 90);
  return { title: `${who} · ${p.group}`, body: clipped || (locale === 'he' ? 'לחצו לקריאה' : 'Tap to read') };
}
