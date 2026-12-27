// What a plan file really is, from its first bytes. The label that came with it is not used: the app sent PNG screenshots and
// HEIC photos as image/jpeg, and the AI service refuses a picture that is not what its label says.

export type ReadableType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | 'application/pdf';

const WORDS = {
  heic: 'אי אפשר לקרוא תמונת HEIC. אפשר לשלוח צילום מסך, תמונת JPEG או PDF.',
  unknown: 'אי אפשר לקרוא קובץ מהסוג הזה. אפשר לשלוח צילום מסך, תמונת JPEG או PDF.',
  locked: 'ה-PDF נעול בסיסמה. אפשר לשמור אותו בלי סיסמה, או לשלוח צילום מסך.',
  damaged: 'אי אפשר לפתוח את ה-PDF. אפשר לשמור אותו מחדש, או לשלוח צילום מסך.',
  large: 'הקובץ גדול מדי לקריאה. אפשר לצלם שוב, לשלוח פחות עמודים או להדביק את הטקסט.',
};

/** A file the coach has to replace: the message is for them, in Hebrew. */
export class UnreadableFileError extends Error {
  readonly code: 'unsupported_file' | 'file_too_large';
  readonly status: 413 | 415;
  constructor(readonly why: keyof typeof WORDS) {
    super(WORDS[why]);
    this.name = 'UnreadableFileError';
    this.code = why === 'large' ? 'file_too_large' : 'unsupported_file';
    this.status = why === 'large' ? 413 : 415;
  }
}

/** The boxes an iPhone photo (HEIC / HEIF / AVIF) starts with. */
const HEIC = /^ftyp(hei[cxms]|hev[cx]|mif1|msf1|avif)/;

/** Throws UnreadableFileError for anything the AI service does not read. */
export function readableType(base64: string): ReadableType {
  const head = Buffer.from(base64.slice(0, 1400), 'base64').toString('latin1');
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  if (head.slice(0, 1024).includes('%PDF-')) return 'application/pdf';   // some writers put a few bytes before it
  throw new UnreadableFileError(HEIC.test(head.slice(4)) ? 'heic' : 'unknown');
}

/** The failure as one the coach can act on: ours, or the AI service saying that the file is too big, locked or damaged. null = something else. */
export function unreadableFile(err: unknown): UnreadableFileError | null {
  if (err instanceof UnreadableFileError) return err;
  const e = err as { status?: number; message?: string } | null;
  const big = e?.status === 413 || (e?.status === 400 && /exceeds? .*(maximum|max allowed)|maximum of \d+ PDF pages/i.test(e.message || ''));
  if (big) return new UnreadableFileError('large');
  if (e?.status !== 400 || !/pdf/i.test(e.message || '')) return null;
  if (/password/i.test(e.message!)) return new UnreadableFileError('locked');
  return /not valid|invalid pdf|could not process|corrupt/i.test(e.message!) ? new UnreadableFileError('damaged') : null;
}
