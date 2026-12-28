import { existsSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';
import { DEJAVU_SANS_BASE64 } from '@/lib/run-chat/dejavu-sans.generated';

/**
 * The signed declaration as a PDF, with what the server already has: resvg draws each page (it lays Hebrew out right), sharp makes
 * it a JPEG, and `picturePdf` puts the pages in a file. So it is a PDF of pictures: it reads and prints as signed, but its text
 * cannot be selected or searched, nor read aloud. The words themselves are in the row. The answers are NOT in it, and it says so.
 */
const W = 1240, H = 1754, MARGIN = 110; // A4 at 150 dpi
const FONT = 'DejaVu Sans';

export interface SignedPaper {
  locale: 'he' | 'en'; text: string; version: number; hash: string; name: string; signedAt: Date; validUntil: string; signature: Buffer;
}

/** Can the bundled font write it? Hebrew, Latin and common marks only; a square instead of a letter is not a signed name. */
export const canPrint = (s: string): boolean => /^[\n\r\t\u0020-\u007e\u00a0-\u00ff\u05b0-\u05ea\u05f3\u05f4\u2010-\u2027\u2032\u2033\u20aa]*$/.test(s);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Rounded up on purpose: a line that is a little short is better than one that is cut. */
const widthOf = (s: string, size: number) => [...s].reduce((n, c) => n + (/[mwMW@%שQO]/.test(c) ? 0.95 : /[ .,:;'!|ilוןי]/.test(c) ? 0.4 : 0.7), 0) * size;

/** Pure: words into lines that fit. A word longer than a line is cut. */
export function wrap(text: string, size: number, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    for (let word of paragraph.split(/\s+/)) {
      while (widthOf(word, size) > width) {
        if (line) { out.push(line); line = ''; }
        let n = word.length;
        while (n > 1 && widthOf(word.slice(0, n), size) > width) n--;
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      const next = line ? `${line} ${word}` : word;
      if (widthOf(next, size) > width) { out.push(line); line = word; } else line = next;
    }
    out.push(line);
  }
  return out;
}

const WORDS = {
  he: { title: 'הצהרת בריאות', name: 'שם', signed: 'נחתם', until: 'בתוקף עד', version: 'גרסת הנוסח', seal: 'חותם הנוסח (SHA-256)', signature: 'חתימה', answers: 'התשובות לשאלות נשמרות בנפרד ואינן מופיעות כאן.' },
  en: { title: 'Health declaration', name: 'Name', signed: 'Signed', until: 'Valid until', version: 'Text version', seal: 'Text seal (SHA-256)', signature: 'Signature', answers: 'The answers to the questions are kept apart and are not shown here.' },
};

/** Pure: the pages as SVG. */
export function pagesOf(p: SignedPaper): string[] {
  const he = p.locale === 'he';
  const w = WORDS[p.locale];
  const pages: string[] = [];
  let body = '', y = MARGIN;
  const room = (h: number) => { if (y + h > H - MARGIN) { pages.push(body); body = ''; y = MARGIN; } };
  const line = (s: string, size: number, bold = false) => {
    const h = Math.round(size * 1.6);
    room(h);
    y += h;
    // resvg starts every line left to right; the isolate gives it the direction of the language.
    if (s) body += `<text x="${he ? W - MARGIN : MARGIN}" y="${y - Math.round(size * 0.4)}" text-anchor="${he ? 'end' : 'start'}" font-family="${FONT}" font-size="${size}"${bold ? ' font-weight="700"' : ''} fill="#000">${esc(`${he ? '\u2067' : '\u2066'}${s}\u2069`)}</text>`;
  };
  const block = (s: string, size: number, bold = false) => { for (const l of wrap(s, size, W - 2 * MARGIN)) line(l, size, bold); };
  const day = (d: Date) => d.toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '');
  block(w.title, 40, true);
  line('', 14);
  block(p.text, 24);
  line('', 14);
  block(w.answers, 20);
  line('', 14);
  block(`${w.name}: ${p.name}`, 24, true);
  block(`${w.signed}: ${day(p.signedAt)}`, 24);
  block(`${w.until}: ${p.validUntil.split('-').reverse().join('/')}`, 24);
  block(`${w.version}: ${p.version}`, 20);
  block(`${w.seal}:`, 20);
  block(p.hash, 18);
  room(300);
  line(`${w.signature}:`, 24, true);
  body += `<image x="${he ? W - MARGIN - 560 : MARGIN}" y="${y + 10}" width="560" height="220" preserveAspectRatio="${he ? 'xMaxYMid' : 'xMinYMid'} meet" href="data:image/png;base64,${p.signature.toString('base64')}"/>`;
  pages.push(body);
  return pages.map((b, i) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#fff"/>${b}<text x="${W / 2}" y="${H - 50}" text-anchor="middle" font-family="${FONT}" font-size="16" fill="#555">${i + 1} / ${pages.length}</text></svg>`);
}

/** Pure: gray JPEG pages into a PDF 1.4 file, one picture on each A4 page. */
export function picturePdf(pages: Array<{ jpeg: Buffer; width: number; height: number }>): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const at: number[] = [];
  let size = parts[0].length;
  const put = (b: Buffer) => { parts.push(b); size += b.length; };
  const object = (n: number, head: string, stream?: Buffer) => {
    at[n] = size;
    put(Buffer.from(`${n} 0 obj\n${head}\n`, 'latin1'));
    if (stream) { put(Buffer.from('stream\n', 'latin1')); put(stream); put(Buffer.from('\nendstream\n', 'latin1')); }
    put(Buffer.from('endobj\n', 'latin1'));
  };
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
  pages.forEach((p, i) => {
    const n = 3 + i * 3;
    const draw = Buffer.from('q 595.28 0 0 841.89 0 0 cm /Im0 Do Q', 'latin1');
    object(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Contents ${n + 1} 0 R /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> >>`);
    object(n + 1, `<< /Length ${draw.length} >>`, draw);
    object(n + 2, `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
  });
  const xref = size, count = 3 + pages.length * 3;
  const rows = Array.from({ length: count - 1 }, (_, i) => `${String(at[i + 1]).padStart(10, '0')} 00000 n \n`).join('');
  put(Buffer.from(`xref\n0 ${count}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

function fontFile(): string {
  const path = join(tmpdir(), 'madregot-dejavu-sans.ttf'); // the same file as run-chat/garmin-clipboard
  if (!existsSync(path)) writeFileSync(path, Buffer.from(DEJAVU_SANS_BASE64, 'base64'));
  return path;
}

export async function signedPdf(p: SignedPaper): Promise<Buffer> {
  const pages: Array<{ jpeg: Buffer; width: number; height: number }> = [];
  for (const svg of pagesOf(p)) {
    const png = new Resvg(svg, { font: { fontFiles: [fontFile()], loadSystemFonts: false, defaultFontFamily: FONT } }).render().asPng();
    const { data, info } = await sharp(png).flatten({ background: '#fff' }).toColourspace('b-w').jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
    if (info.channels !== 1) throw Object.assign(new Error('page is not gray'), { code: 'pdf_page' });
    pages.push({ jpeg: data, width: info.width, height: info.height });
  }
  return picturePdf(pages);
}
