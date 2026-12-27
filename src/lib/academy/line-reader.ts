/** The parts of a one-line reader that the day session and the typed plan use, so that either reader can be handed to them. */
import { packsOk, whyAsk } from './quick-known';
import { normalizeQuick, parsePlain, parseQuickText } from './quick-text';
import { readSentence } from './quick-words';

export interface LineReader {
  readSentence: typeof readSentence;
  normalizeQuick: typeof normalizeQuick;
  parsePlain: typeof parsePlain;
  parseQuickText: typeof parseQuickText;
  packsOk: typeof packsOk;
  whyAsk: typeof whyAsk;
}

export const LIVE_READER: LineReader = { readSentence, normalizeQuick, parsePlain, parseQuickText, packsOk, whyAsk };
