/**
 * TWO NOTICES TO THE RUNNER, WRITTEN AND NOT SENT. Nothing calls them (pinned in easyWeekClub.test.ts): they wait for the owner's yes, and then
 * go only while `easy_week_club` is on for the runner. A notice shows on a locked screen, so neither says why.
 */
export const EASY_WEEK_NOTICES = {
  started: {
    he: { title: 'הצוות עדכן את השבוע שלך', body: (from: string) => `מ־${from} מחכות לך ריצות קלות, לפי מה שהצוות בחר. אפשר לראות אותן בשבוע שלך.` },
    en: { title: 'Your week was updated', body: (from: string) => `From ${from} you have easy runs chosen by the staff. You can see them in your week.` },
  },
  returned: {
    he: { title: 'חזרת לאימוני הדבוקה', body: () => 'ממחר האימונים של הדבוקה חוזרים לשבוע שלך.' },
    en: { title: 'You are back with your pack', body: () => 'From tomorrow your pack\'s workouts are back in your week.' },
  },
} as const;
