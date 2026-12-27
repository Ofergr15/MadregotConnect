import type { LineReader } from '../line-reader';
import { normalizeQuick, parsePlain, type QuickParse } from '../quick-text';
import { mustAsk, packsOk, whyAsk } from './quick-known';
import { readSentence } from './quick-words';

/** The live `parseQuickText`, with the new words and forms. The grammar itself is the same one. */
function parseQuickText(input: string): QuickParse {
  const said = readSentence(input);
  const parse = parsePlain(said.text.replace(/\n/g, ', '), said);
  return { ...parse, ask: mustAsk(input, said.text, parse) };
}

/**
 * The reader of `one_line_reader_new`. Server code gets it from ../one-line-reader.ts, never from here. Its two files stand beside the
 * live ones, which are not touched, so with the switch off nothing is read differently; when it is on for good they take their place.
 */
export const NEW_READER: LineReader = { readSentence, normalizeQuick, parsePlain, parseQuickText, packsOk, whyAsk };
