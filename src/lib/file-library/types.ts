/** What may be in the file library, and what its content looks like. Pure: the page and the server read the same list. */

export const MAX_BYTES = 200 * 1024 * 1024;
export const MAX_NAME = 200;
/** How long a link opens a file. */
export const LINK_SECONDS = 600;
/** What of a file is looked at to see that it is what its name says. */
export const HEAD_BYTES = 4096;

export type Preview = 'image' | 'pdf' | 'video';
export type Family = 'image' | 'pdf' | 'video' | 'font' | 'office' | 'archive' | 'web';
type Sign = (b: Uint8Array) => boolean;
interface Type { family: Family; mime: string; preview: Preview | null; fits: Sign }

const PLAIN = 'application/octet-stream';
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const starts = (...bytes: number[]): Sign => (b) => b.length >= bytes.length && bytes.every((x, i) => b[i] === x);
const word = (at: number, ...words: string[]): Sign => (b) => words.some((w) => ascii(b, at, w.length) === w);
const any = (...all: Sign[]): Sign => (b) => all.some((f) => f(b));
/** ISO media: 'ftyp' and its brand. */
const brand = (...brands: string[]): Sign => (b) => ascii(b, 4, 4) === 'ftyp' && brands.includes(ascii(b, 8, 4));
/** Text has no zero byte. */
const text: Sign = (b) => b.length > 0 && !b.includes(0);
const says = (re: RegExp): Sign => (b) => text(b) && re.test(new TextDecoder().decode(b));
const zip = starts(0x50, 0x4b, 0x03, 0x04);
const oldOffice = starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
const movie: Sign = (b) => ascii(b, 4, 4) === 'ftyp' && !['avif', 'avis', 'heic', 'heix', 'mif1', 'msf1'].includes(ascii(b, 8, 4));

const drawn = (mime: string, fits: Sign): Type => ({ family: 'image', mime, preview: 'image', fits });
const kept = (family: Family, fits: Sign): Type => ({ family, mime: PLAIN, preview: null, fits });
const video = (mime: string, fits: Sign): Type => ({ family: 'video', mime, preview: 'video', fits });

/** By the ending. `mime` is what storage serves: only what the site draws has a type of its own, the rest is plain bytes to download. */
export const TYPES: Readonly<Record<string, Type>> = {
  png: drawn('image/png', starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)),
  jpg: drawn('image/jpeg', starts(0xff, 0xd8, 0xff)), jpeg: drawn('image/jpeg', starts(0xff, 0xd8, 0xff)),
  gif: drawn('image/gif', word(0, 'GIF87a', 'GIF89a')),
  webp: drawn('image/webp', (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP'),
  avif: drawn('image/avif', brand('avif', 'avis', 'mif1')),
  heic: kept('image', brand('heic', 'heix', 'mif1', 'msf1', 'heim', 'heis')),
  tif: kept('image', any(starts(0x49, 0x49, 0x2a, 0), starts(0x4d, 0x4d, 0, 0x2a))), tiff: kept('image', any(starts(0x49, 0x49, 0x2a, 0), starts(0x4d, 0x4d, 0, 0x2a))),
  // Code can be in these two: never drawn by the site, only downloaded.
  svg: kept('image', says(/<svg[\s>]/i)),
  html: kept('web', says(/<[a-z!]/i)), htm: kept('web', says(/<[a-z!]/i)),
  pdf: { family: 'pdf', mime: 'application/pdf', preview: 'pdf', fits: word(0, '%PDF-') },
  mp4: video('video/mp4', movie), m4v: video('video/mp4', movie),
  mov: video('video/quicktime', any(movie, word(4, 'moov', 'mdat', 'wide', 'free', 'skip'))),
  webm: video('video/webm', starts(0x1a, 0x45, 0xdf, 0xa3)),
  ttf: kept('font', any(starts(0, 1, 0, 0), word(0, 'true'))), otf: kept('font', any(word(0, 'OTTO'), starts(0, 1, 0, 0))),
  woff: kept('font', word(0, 'wOFF')), woff2: kept('font', word(0, 'wOF2')),
  docx: kept('office', zip), xlsx: kept('office', zip), pptx: kept('office', zip), odt: kept('office', zip), ods: kept('office', zip), odp: kept('office', zip),
  doc: kept('office', oldOffice), xls: kept('office', oldOffice), ppt: kept('office', oldOffice), csv: kept('office', text),
  zip: kept('archive', any(zip, starts(0x50, 0x4b, 0x05, 0x06))),
};

export const extOf = (name: string): string | null => {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toLowerCase();
  return ext && Object.hasOwn(TYPES, ext) ? ext : null;
};

/** Control characters, and those that turn the direction of the text around ("gpj.exe" shown as "exe.jpg"). */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** A name as it is kept and shown. Null: nothing is left of it, or it is too long. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFC').replace(/[\t\n\r]/g, ' ').replace(HIDDEN, '').replace(/[/\\]/g, '-').replace(/ {2,}/g, ' ').trim();
  return name && !/^\.+$/.test(name) && [...name].length <= MAX_NAME && name.length <= MAX_NAME ? name : null;
}

/** A file keeps its ending: the ending says how it is served. */
export function renamed(raw: unknown, ext: string | null): string | null {
  const name = cleanName(raw);
  if (!name || !ext || name.toLowerCase().endsWith(`.${ext}`)) return name === `.${ext}` ? null : name;
  return cleanName(`${name}.${ext}`);
}
