import { APP_URL } from '@/lib/constants';

/**
 * The one shell every mail in this app renders into: the mail pack of the new sign-up
 * design (Ofer, 2026-12-31), second round 2027-01-01: the club's new logo, a photo on the mails
 * of somebody's way in, and a large title, all on white. No gradient, no emoji, one black button. It replaced the round badge on the blue-to-orange band everywhere.
 *
 * Tables and inline styles on purpose: Outlook renders on Word's engine and Gmail drops
 * most of a `<style>` block, so nested tables with `bgcolor` are the one thing every
 * client draws. Colours are literal hex for the same reason; they are the app's tokens.
 */
const INK = '#1D1E26';
const SOFT = '#55555B';
const PAGE = '#F6F5F1';
const LINE = '#E2E1DC';
const DONE = '#15803D';

/** The club's logo as it is, black, on its own white ground so an inbox in dark mode still shows it.
 *  Absolute: an inbox has no origin. With images off, the alt text says the name. */
const LOGO = `${APP_URL}/images/mail-logo.png`;

export const FONT = "Heebo, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";

/** Interpolating a person's name or a group name into HTML is the whole attack
 *  surface here. Everything user-supplied goes through this. */
export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** public/images/mail/*.jpg, 1120x560. */
export type MailPhoto = 'stairs' | 'pack' | 'sprint';

export interface EmailBlocks {
  /** The <h1>. */
  title: string;
  /** The line the inbox list shows beside the subject. Hidden in the message itself; left out, Gmail scrapes the body. */
  preheader?: string;
  /** Small line above the title: which mail this is, in two or three words. */
  eyebrow?: string;
  /** A club photo under the logo, edge to edge, with nothing written on it. Only on the mails of the way in. */
  photo?: MailPhoto;
  /** One line under the title. */
  lead?: string;
  /** Body paragraphs, in order. Plain text, escaped for you. */
  paragraphs?: string[];
  /** Label and value pairs. Values are escaped. */
  rows?: Array<[label: string, value: string | null | undefined]>;
  /** The single action. One per mail. */
  cta?: { label: string; href: string };
  /** The button stands under the title, when acting is the whole point of the mail. */
  ctaOnTop?: boolean;
  /** Raw HTML under the title and its lines (the call and WhatsApp buttons of a staff mail). */
  bandHtml?: string;
  /** Small grey lines at the end. */
  notes?: string[];
  /** Raw HTML before the rows, and after them: the caller owns escaping. Prefer the fields above. */
  beforeRowsHtml?: string;
  bodyHtml?: string;
  /** Raw HTML under the button and above the notes. */
  afterCtaHtml?: string;
}

export interface SetupProgressRow {
  name: string;
  hint: string;
  done: boolean;
}

/**
 * The scored checklist: a count, a bar, and one marked row per task.
 *
 * Shared by the two mails that talk about somebody's setup — the 15-minute snapshot
 * and the entry nudge — because a sentence cannot do this job. The nudge used to say
 * `חסר: חיבור שעון, מידות.` in running text, which is the same information and reads
 * as an aside: nothing shows how close they are, nothing separates done from missing,
 * and the two items look equally optional. Whenever a mail names what is missing it
 * should render THIS.
 *
 * Every mark is a text glyph on a coloured `<td>`, never an `<img>`: inline images in
 * mail are treated as tracking pixels and blocked, which would leave a checklist with
 * no checks in it.
 */
export function renderSetupProgress(state: {
  doneCount: number;
  total: number;
  rows: SetupProgressRow[];
}): string {
  const left = state.total - state.doneCount;
  // Green only when they are one step from finished.
  const scoreColor = state.doneCount >= state.total - 1 ? DONE : INK;
  // A floor, so a score of 0 still draws a sliver instead of an empty trough that
  // reads as a rendering failure.
  const pct = Math.max(6, Math.round((state.doneCount / Math.max(1, state.total)) * 100));

  const rows = state.rows
    .map((row, i) => {
      const mark = row.done ? { bg: DONE, glyph: '&#10003;' } : { bg: INK, glyph: '&#10007;' };
      // A done row is deliberately quieter than an open one — grey, lighter weight —
      // so the eye lands on what is left rather than on the whole list at once.
      const divider = i ? `border-top: 1px solid ${LINE};` : '';
      return `
        <tr>
          <td width="34" valign="top" style="width: 34px; padding: 14px 0 0; ${divider}">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td width="22" height="22" bgcolor="${mark.bg}" align="center" valign="middle" style="width: 22px; height: 22px; border-radius: 999px; color: #ffffff; font-family: ${FONT}; font-size: 12px; font-weight: 700; line-height: 22px;">${mark.glyph}</td>
            </tr></table>
          </td>
          <td valign="top" style="padding: 12px 0; ${divider}">
            <div style="font-family: ${FONT}; font-size: 15px; font-weight: ${row.done ? '600' : '700'}; color: ${row.done ? SOFT : INK}; line-height: 1.4;">${esc(row.name)}</div>
            <div style="font-family: ${FONT}; font-size: 14px; color: ${SOFT}; line-height: 1.6; margin-top: 3px;">${esc(row.hint)}</div>
          </td>
        </tr>`;
    })
    .join('');

  // The bar is nested tables with a width percentage, not a div with a radius:
  // Outlook ignores the radius but honours the width, so the worst case is a square
  // bar of the right length rather than no bar at all.
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${PAGE}" style="border-radius: 14px; margin: 18px 0 6px;">
      <tr><td style="padding: 16px 18px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <!-- The number is its own cell, not a <span> in a sentence: as inline text a
               leading Latin digit inside an RTL line is reordered to the far END of it,
               and the score read "מתוך 5 מסודרים … 2". A cell cannot be reordered. -->
          <td valign="middle" style="font-family: ${FONT}; font-size: 32px; font-weight: 800; color: ${scoreColor}; line-height: 1;">${state.doneCount}</td>
          <td valign="middle" style="padding-right: 8px; padding-left: 8px; font-family: ${FONT}; font-size: 15px; font-weight: 600; color: ${INK}; line-height: 1.4;">מתוך ${state.total} מסודרים${left ? ` · נשאר ${left}` : ''}</td>
        </tr></table>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#E2E1DC" style="border-radius: 999px; margin-top: 12px;">
          <tr><td style="font-size: 0; line-height: 0; height: 8px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${pct}%" bgcolor="${scoreColor}" style="border-radius: 999px;">
              <tr><td style="font-size: 0; line-height: 0; height: 8px;">&nbsp;</td></tr>
            </table>
          </td></tr>
        </table>
      </td></tr>
    </table>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse: collapse; margin: 10px 0 0;"><tbody>${rows}</tbody></table>`;
}

/** A full-width pill. The colour and the radius are on the <td>, because Outlook drops both from a link. */
function pill(href: string, labelHtml: string, look: 'ink' | 'line'): string {
  const [bg, color] = look === 'ink' ? [INK, '#ffffff'] : ['#ffffff', INK];
  return `<td align="center" bgcolor="${bg}" style="background-color: ${bg}; border: 1px solid ${INK}; border-radius: 24px;"><a href="${esc(href)}" style="display: block; font-family: ${FONT}; font-size: 16px; font-weight: 700; line-height: 20px; color: ${color}; text-decoration: none; padding: 13px 12px; border-radius: 24px;">${labelHtml}</a></td>`;
}

const pillRow = (cells: string, margin: string): string =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse: separate; margin: ${margin};"><tr>${cells}</tr></table>`;

/** Call, and WhatsApp when the number is one it takes: side by side, for a staff mail about a person. */
export function renderCall(phone: string, wa: string | null): string {
  return pillRow(pill(`tel:${phone.replace(/[^\d+]/g, '')}`, 'התקשרו', 'ink')
    + (wa ? `<td width="10" style="width: 10px;">&nbsp;</td>${pill(`https://wa.me/${wa}`, 'וואטסאפ', 'line')}` : ''), '14px 0 0');
}

/** The one fact a staff mail is read for, large: a race result, say. */
export function renderBig(label: string, value: string, sub: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${PAGE}" style="border-radius: 16px; margin: 0 0 12px;"><tr><td style="padding: 14px 16px; font-family: ${FONT}; color: ${INK};">
    <div style="font-size: 14px; font-weight: 700; color: ${SOFT};">${esc(label)}</div>
    <div style="font-size: 26px; font-weight: 800; line-height: 1.25; margin-top: 2px;"><bdi>${esc(value)}</bdi></div>
    ${sub ? `<div style="font-size: 15px;">${esc(sub)}</div>` : ''}
  </td></tr></table>`;
}

function rowsTable(rows: Array<[string, string | null | undefined]>): string {
  if (!rows.length) return '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${PAGE}" style="border-collapse: separate; border-radius: 16px; margin: 0 0 14px;">
         <tr><td style="padding: 4px 16px;">
           <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse: collapse;">
             ${rows.map(([label, value], i) => {
    const line = i ? `border-top: 1px solid ${LINE};` : '';
    return `
             <tr>
               <td valign="top" style="font-family: ${FONT}; font-size: 15px; color: ${SOFT}; padding: 11px 0 11px 16px; text-align: right; ${line} white-space: nowrap;">${esc(label)}</td>
               <td valign="top" style="font-family: ${FONT}; font-size: 15px; font-weight: 700; color: ${INK}; padding: 11px 0; text-align: left; word-break: break-word; ${line}"><bdi>${esc(value || '—')}</bdi></td>
             </tr>`;
  }).join('')}
           </table>
         </td></tr>
       </table>`;
}

/** Gmail clips a body over ~102 KB, which the weekly report has come close to. Keep this lean. */
export function renderEmail(blocks: EmailBlocks): string {
  const preheader = blocks.preheader
    ? `<div style="display: none; max-height: 0; overflow: hidden; mso-hide: all; font-size: 1px; line-height: 1px; color: ${PAGE};">${esc(blocks.preheader)}&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>`
    : '';
  const button = (margin: string) => (blocks.cta ? pillRow(pill(blocks.cta.href, esc(blocks.cta.label), 'ink'), margin) : '');
  const paragraphs = (blocks.paragraphs || [])
    .map(p => `<p style="font-family: ${FONT}; font-size: 16px; color: ${INK}; line-height: 1.6; margin: 0 0 14px; white-space: pre-line;">${esc(p)}</p>`)
    .join('');
  const notes = (blocks.notes || [])
    .map(n => `<p style="font-family: ${FONT}; font-size: 14px; color: ${SOFT}; line-height: 1.55; margin: 10px 0 0;">${esc(n)}</p>`)
    .join('');
  const body = [paragraphs, blocks.beforeRowsHtml, rowsTable(blocks.rows || []), blocks.bodyHtml, blocks.ctaOnTop ? '' : button('8px 0 4px'), blocks.afterCtaHtml, notes]
    .filter(Boolean).join('\n    ');

  return `<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light only" />
<meta name="supported-color-schemes" content="light only" />
<title>${esc(blocks.title)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: ${PAGE};">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAGE}" style="background-color: ${PAGE};">
<tr><td align="center" style="padding: 16px 10px 28px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" dir="rtl" style="width: 100%; max-width: 560px; background-color: #ffffff; border-radius: 20px; border-collapse: separate; overflow: hidden;">

  <tr><td align="center" style="padding: 18px 20px 16px; text-align: center;">
    <img src="${LOGO}" width="122" height="32" alt="MADREGOT CLUB" style="display: inline-block; width: 122px; height: 32px; border: 0; font-family: ${FONT}; font-size: 16px; font-weight: 800; color: ${INK};" />
  </td></tr>

${blocks.photo ? `  <tr><td bgcolor="${PAGE}" style="font-size: 0; line-height: 0;"><img src="${APP_URL}/images/mail/${blocks.photo}.jpg" width="560" alt="" style="display: block; width: 100%; max-width: 560px; height: auto; border: 0;" /></td></tr>
` : ''}
  <tr><td align="right" style="padding: ${blocks.photo ? 22 : 8}px 20px ${body ? 4 : 20}px; text-align: right; font-family: ${FONT}; color: ${INK};">
    ${blocks.eyebrow ? `<div style="font-size: 14px; font-weight: 700; color: ${SOFT}; margin: 0 0 4px;">${esc(blocks.eyebrow)}</div>` : ''}
    <h1 style="font-family: ${FONT}; font-size: 30px; font-weight: 800; color: ${INK}; line-height: 1.2; margin: 0;">${esc(blocks.title)}</h1>
    ${blocks.lead ? `<p style="font-size: 17px; line-height: 1.5; margin: 6px 0 0;">${esc(blocks.lead)}</p>` : ''}
    ${blocks.bandHtml || ''}
    ${blocks.ctaOnTop ? button('14px 0 0') : ''}
  </td></tr>
${body ? `
  <tr><td align="right" style="padding: 14px 20px 22px; text-align: right; font-family: ${FONT}; color: ${INK};">
    ${body}
  </td></tr>
` : ''}
  <tr><td align="right" style="border-top: 1px solid ${LINE}; padding: 14px 20px 16px; text-align: right; font-family: ${FONT}; font-size: 13px; line-height: 1.5; color: ${SOFT};">המייל נשלח אוטומטית מהמדרגות.</td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

/**
 * The 4-step journey (signup · approval · install · sign-in), the same tracker the
 * join screens draw. `signInFirst`: the way in by personal link, where the sign-in comes
 * before the install, so the circles follow the steps written under them.
 * `done` steps are filled, the `at` step is ringed.
 */
export function renderJourney(done: number, order?: 'signInFirst'): string {
  const labels = ['הרשמה', 'אישור', ...(order === 'signInFirst' ? ['כניסה', 'התקנה'] : ['התקנה', 'כניסה'])];
  const seg = (color: string | null) => color
    ? `<td valign="middle"><div style="height: 2px; background: ${color}; font-size: 0; line-height: 0;">&nbsp;</div></td>`
    : '<td>&nbsp;</td>';
  const cells = labels.map((label, i) => {
    const isDone = i < done, isAt = i === done;
    const look = isDone ? { fill: DONE, text: '#ffffff', ring: DONE, label: DONE }
      : isAt ? { fill: '#ffffff', text: INK, ring: INK, label: INK }
      : { fill: '#ffffff', text: SOFT, ring: LINE, label: SOFT };
    const before = i === 0 ? null : i - 1 < done ? DONE : LINE;
    const after = i === labels.length - 1 ? null : isDone ? DONE : LINE;
    return `<td width="25%" align="center" valign="top" style="width: 25%;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout: fixed; width: 100%;">
        <colgroup><col><col style="width: 36px;"><col></colgroup>
        <tr>${seg(before)}
          <td width="36" height="36" align="center" style="width: 36px; min-width: 36px; height: 36px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td width="32" height="32" align="center" bgcolor="${look.fill}" style="width: 32px; min-width: 32px; height: 32px; box-sizing: border-box; border: 2px solid ${look.ring}; border-radius: 50%; background: ${look.fill}; font-family: ${FONT}; font-size: 14px; font-weight: 800; color: ${look.text};">${isDone ? '✓' : i + 1}</td>
            </tr></table>
          </td>${seg(after)}
        </tr>
      </table>
      <div style="font-family: ${FONT}; font-size: 13px; font-weight: 700; color: ${look.label}; margin-top: 8px; line-height: 1.35;">${label}</div>
    </td>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout: fixed; width: 100%; margin: 6px 0 20px;"><tr>${cells}</tr></table>`;
}

/** The things to do, one under the other, numbered. */
export function renderSteps(steps: Array<{ title: string; sub?: string }>): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 0 0 10px;">${steps.map((s, i) => `
    <tr>
      <td width="40" valign="top" style="width: 40px; padding: 8px 0;">
        <div style="width: 28px; height: 28px; line-height: 28px; border-radius: 14px; background-color: ${PAGE}; color: ${INK}; font-family: ${FONT}; font-size: 14px; font-weight: 700; text-align: center;">${i + 1}</div>
      </td>
      <td valign="top" style="padding: 10px 0 8px; font-family: ${FONT}; text-align: right;">
        <div style="font-size: 16px; font-weight: 700; color: ${INK}; line-height: 1.4;">${esc(s.title)}</div>
        ${s.sub ? `<div style="font-size: 14px; color: ${SOFT}; line-height: 1.45; margin-top: 1px;">${esc(s.sub)}</div>` : ''}
      </td>
    </tr>`).join('')}</table>`;
}

/** "Opened this on a computer? Scan it." A QR image (an <img>, which every client draws) beside one line. */
export function renderScanOnPhone(qrSrc: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${PAGE}" style="border-radius: 16px; margin: 14px 0 0; text-align: right;"><tr>
    <td width="112" style="width: 112px; padding: 14px 14px 14px 0;"><img src="${esc(qrSrc)}" width="88" height="88" alt="קוד QR" style="display: block; width: 88px; height: 88px; border: 0; background: #ffffff; border-radius: 10px;" /></td>
    <td style="padding: 14px 0 14px 14px; font-family: ${FONT};">
      <div style="font-size: 16px; font-weight: 700; color: ${INK};">המייל פתוח במחשב?</div>
      <div style="font-size: 14px; color: ${SOFT}; line-height: 1.5; margin-top: 2px;">סורקים את הקוד במצלמה של הטלפון, וזה נפתח שם.</div>
    </td></tr></table>`;
}

/** One way in, for one kind of phone: whose it is in large, its own button, and what happens after it is pressed. `note` is one line above the button. */
export function renderWay(who: string, button: { label: string; href: string } | null, steps: string[], note?: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${PAGE}" style="border-collapse: separate; border-radius: 16px; margin: 0 0 12px;"><tr><td style="padding: 16px 16px 12px; font-family: ${FONT}; text-align: right;">
    <div style="font-size: 20px; font-weight: 800; color: ${INK}; line-height: 1.3;">${esc(who)}</div>
    ${note ? `<div style="font-size: 16px; font-weight: 600; color: ${INK}; line-height: 1.45; margin: 4px 0 0;">${esc(note)}</div>` : ''}
    ${button ? pillRow(pill(button.href, esc(button.label), 'ink'), '10px 0 8px') : ''}
    ${steps.map((t, i) => `<div style="font-size: 15px; color: ${INK}; line-height: 1.5; margin: 4px 0;">${steps.length > 1 ? `<b>${i + 1}.</b> ` : ''}${esc(t)}</div>`).join('')}
  </td></tr></table>`;
}

/** One line worth noticing, in a quiet well. Raw HTML. */
export function renderTip(html: string, margin = '12px 0 0'): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${PAGE}" style="border-radius: 16px; margin: ${margin};"><tr><td style="padding: 12px 16px; font-family: ${FONT}; font-size: 14px; color: ${INK}; line-height: 1.55; text-align: right;">${html}</td></tr></table>`;
}

/** What comes next: a small label, one bold line, one quiet line. */
export function renderNextUp(label: string, title: string, sub: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${PAGE}" style="border-radius: 16px; margin: 0 0 12px;"><tr><td style="padding: 14px 16px; font-family: ${FONT}; text-align: right;">
    <div style="font-size: 14px; font-weight: 700; color: ${SOFT};">${esc(label)}</div>
    <div style="font-size: 17px; font-weight: 700; color: ${INK}; margin-top: 2px;">${esc(title)}</div>
    <div style="font-size: 15px; color: ${SOFT}; line-height: 1.5; margin-top: 2px;">${esc(sub)}</div>
  </td></tr></table>`;
}
