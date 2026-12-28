import { writeFileSync } from 'fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { canPrint, pagesOf, signedPdf, wrap, type SignedPaper } from '@/lib/health-declaration/pdf';
import { drawnSignature } from '@/lib/health-declaration/files';

// Loaded here once: on a busy machine it takes seconds, and they are not to come out of the first test's five.
const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');

/** The signed PDF, made with what is already here. Test words, not the club's. */
const drawing = () => sharp({ create: { width: 600, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: Buffer.from('<svg width="600" height="200"><path d="M20 150 C 120 10, 200 190, 300 90 S 500 40, 580 120" stroke="#000" stroke-width="6" fill="none"/></svg>') }]).png().toBuffer();
const paper = async (more: Partial<SignedPaper> = {}): Promise<SignedPaper> => ({
  locale: 'he', text: 'טקסט לבדיקה בלבד, 3 שורות (כולל סוגריים) ומספר 12.5.\n\n1. שאלה ראשונה?\n\n2. שאלה שנייה?\n\nקראתי', version: 1, hash: 'a'.repeat(64),
  name: 'רצה לבדיקה', signedAt: new Date('2026-12-27T10:00:00Z'), validUntil: '2028-12-27', signature: (await drawnSignature((await drawing()).toString('base64')))!, ...more,
});

describe('the PDF', () => {
  it('opens, with one page for a short text and more for a long one', async () => {
    const pages = async (b: Buffer) => (await getDocument({ data: new Uint8Array(b), verbosity: 0 }).promise).numPages;
    const short = await signedPdf(await paper());
    if (process.env.HEALTH_PDF_OUT) writeFileSync(process.env.HEALTH_PDF_OUT, short);
    expect(await pages(short)).toBe(1);
    expect(short.length).toBeLessThan(1_000_000);
    expect(await pages(await signedPdf(await paper({ text: 'שורה ארוכה לבדיקה של הטקסט הזה. '.repeat(250) })))).toBeGreaterThan(1);
  });
  it('has the version, the seal, the name, the date, until when and the drawing', async () => {
    const svg = pagesOf(await paper()).join('');
    for (const w of ['גרסת הנוסח: 1', 'a'.repeat(64), 'רצה לבדיקה', '27/12/2026 12:00', '27/12/2028', 'data:image/png;base64,']) expect(svg).toContain(w);
  });
  // Ofer, 28.12 (8c): the PDF does not contain the answers.
  it('the PDF does not contain the answers, and says so; the page has no room to be given them', async () => {
    const given = { ...(await paper()), answers: [{ id: 'a', text: 'תשובה-סודית', yes: true }], outcome: 'needs_note', approval: 'bring' };
    const svg = pagesOf(given).join('');
    expect(svg).toBe(pagesOf(await paper()).join(''));
    expect(svg).not.toMatch(/תשובה-סודית|needs_note|bring|: כן|: לא/);
    expect(svg).toContain('התשובות לשאלות נשמרות בנפרד ואינן מופיעות כאן.');
    expect(pagesOf(await paper({ locale: 'en', text: 'Test' })).join('')).toContain('are not shown here.');
  });
  it('a name cannot write into the page', async () => {
    expect(pagesOf(await paper({ name: '<image href="x"/>' })).join('')).not.toContain('<image href="x"');
  });
  it('wraps every word and loses none', () => {
    const text = 'מילה '.repeat(60) + 'x'.repeat(300);
    const lines = wrap(text, 24, 1000);
    expect(lines.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
    expect(lines.length).toBeGreaterThan(5);
  });
  it('knows which names the font cannot write', () => {
    expect(canPrint("ז׳ואן O'Neil-כהן")).toBe(true);
    expect([canPrint('Иван'), canPrint('רץ 🏃')]).toEqual([false, false]);
  });
});

describe('the drawing', () => {
  it('a PNG with a line in it; not an empty one, not another file, not one too big', async () => {
    const png = await drawing();
    expect(await drawnSignature(`data:image/png;base64,${png.toString('base64')}`)).toBeInstanceOf(Buffer);
    const empty = await sharp({ create: { width: 600, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    expect(await drawnSignature(empty.toString('base64'))).toBeNull();
    expect(await drawnSignature(Buffer.from('<svg/>').toString('base64'))).toBeNull();
    expect(await drawnSignature('A'.repeat(500_000))).toBeNull();
    expect(await drawnSignature(undefined)).toBeNull();
  });
});
