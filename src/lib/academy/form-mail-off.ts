import { NextResponse } from 'next/server';

/**
 * The details form is never mailed (Ofer, 2027-01-01): "one form, one mail, and then another form?". Staff copy its
 * personal link and send it. Installed apps still have a button that asks for the mail: they show `message`.
 */
export const FORM_MAIL_OFF_BODY = {
  error: 'form_mail_off', code: 'form_mail_off',
  message: 'הטופס כבר לא נשלח במייל. אפשר להעתיק את הקישור ולשלוח בוואטסאפ.',
};
export const FORM_MAIL_OFF = () => NextResponse.json(FORM_MAIL_OFF_BODY, { status: 409 });
