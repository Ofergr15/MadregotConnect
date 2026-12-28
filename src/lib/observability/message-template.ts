import { scrubString } from './log';

/** What an error may say outside our own server. No server module in here: the browser's Sentry options use it too. */

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const URL_RE = /\b(?:https?|wss?):\/\/[^\s'"<>)]+/gi;
const QUOTED = /"[^"\n]{0,200}"|'[^'\n]{0,200}'|`[^`\n]{0,200}`|«[^»\n]{0,200}»|“[^”\n]{0,200}”/g;
const LONG_HEX = /\b(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi;
const TOKENISH = /\b[A-Za-z0-9_-]{32,}\b/g;
const NUMBER = /\d+(?:[.,:]\d+)*/g;
const HEBREW = /[\u0590-\u05FF]+(?:[\s'"\u05F3\u05F4-]+[\u0590-\u05FF]+)*/g;
const MAX_MESSAGE = 200;

/** The message with every value replaced by a placeholder — what's left is the error's shape. */
export function messageTemplate(raw: string): string {
  const t = scrubString(String(raw ?? ''))
    .replace(URL_RE, '<url>')
    .replace(QUOTED, '<str>')
    .replace(UUID, '<id>')
    .replace(TOKENISH, '<token>')
    .replace(LONG_HEX, '<hex>')
    .replace(NUMBER, '<n>')
    .replace(HEBREW, '<he>')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > MAX_MESSAGE ? `${t.slice(0, MAX_MESSAGE)}…` : t;
}

/**
 * The lighter one, for every error on its way to Sentry: what was typed or answered goes (quoted text, Hebrew, what follows the ? of an
 * address), and codes, statuses and counts stay. `reading 'x'` names a field of ours, and stays.
 */
export function withoutQuotes(raw: string): string {
  return raw
    .replace(/(\b(?:https?|wss?):\/\/[^\s'"<>)?#]+)[?#][^\s'"<>)]*/gi, '$1')
    .replace(/(\b(?:reading|setting) )?("[^"\n]*"|'[^'\n]*'|`[^`\n]*`|«[^»\n]*»|“[^”\n]*”)/g, (all: string, field: string | undefined) => (field ? all : '<str>'))
    .replace(HEBREW, '<he>');
}
