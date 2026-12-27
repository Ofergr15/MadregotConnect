import { NextResponse } from 'next/server';

/**
 * The address an accept lets in. The card holds one and the account it names holds one; the accept
 * mail goes to the first and the sign-in to the second, so an accept needs them to be the same, or a
 * person on staff who says which of the two is right.
 */
export const sameAddress = (email: unknown): string => (typeof email === 'string' ? email.trim().toLowerCase() : '');

/** Both are real addresses, and they differ. An account opened through Strava has none of its own. */
export function addressesDiffer(card: unknown, account: unknown): boolean {
  const [c, a] = [sameAddress(card), sameAddress(account)];
  return !!c && !!a && c !== a && !a.endsWith('.local');
}

// The phones show `message` only when it is short and reads as a sentence: an address with one of these in it does not.
const NOT_ON_A_PHONE = /[_{}]|https?:\/\/|error|exception|null|undefined/i;

/** Which of the two? The caller answers with `confirmedEmail`. `question` is for a screen that lists both and can choose. */
export function emailMismatchResponse(card: unknown, account: unknown): Response {
  const [cardEmail, accountEmail] = [sameAddress(card), sameAddress(account)];
  const error = `בכרטיס רשום המייל ${cardEmail}, ובחשבון רשום ${accountEmail}. לפני הקבלה צריך לבחור מה הכתובת הנכונה, במסך הקבלה באתר.`;
  const message = error.length <= 200 && !NOT_ON_A_PHONE.test(error) ? error
    : 'המייל בכרטיס שונה מהמייל בחשבון. לפני הקבלה צריך לבחור מה הכתובת הנכונה, במסך הקבלה באתר.';
  const question = 'המייל בכרטיס שונה מהמייל בחשבון. מה הכתובת הנכונה?';
  return NextResponse.json({ error, message, question, code: 'email_mismatch', cardEmail, accountEmail }, { status: 409 });
}

/** For an approver who does not accept to the academy: who does, and nothing about the addresses. */
export function managerAcceptsResponse(): Response {
  const text = 'את הקבלה הזאת צריך להשלים מנהל האקדמיה, במסך הקבלה באתר.';
  return NextResponse.json({ error: text, message: text, code: 'academy_manager_accepts' }, { status: 409 });
}

/** The address that was chosen is no longer one of the two. */
export function emailChangedResponse(): Response {
  const text = 'כתובת המייל השתנתה בינתיים, והקבלה לא נרשמה. צריך לפתוח את מסך הקבלה שוב.';
  return NextResponse.json({ error: text, message: text, code: 'email_changed' }, { status: 409 });
}

/** Another account already has the chosen address. */
export function emailInUseResponse(): Response {
  const text = 'הכתובת שנבחרה כבר רשומה לחשבון אחר, והקבלה לא נרשמה.';
  return NextResponse.json({ error: text, message: text, code: 'email_in_use' }, { status: 409 });
}
