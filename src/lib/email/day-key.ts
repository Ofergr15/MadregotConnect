/** The key of a once-a-day mail. The environment is in it: a preview shares Resend with production and must not use its key up. */
export function dayKey(mail: string, day: string): string {
  return `${mail}-${process.env.VERCEL_ENV || 'local'}-${day}`;
}
