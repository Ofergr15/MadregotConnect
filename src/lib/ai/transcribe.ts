import Anthropic from '@anthropic-ai/sdk';
import { sdkMaxRetries } from '@/lib/http/retry';
import { readableType } from './media-type';
import { EmptyParseError, ParseTimeoutError } from './parser';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: sdkMaxRetries('anthropic') });

/** Leaves the rest of the function's 300 s for reading the text. */
const DEADLINE_MS = 170_000;

const PROMPT = `You copy a running coach's weekly plan from a photo or a PDF into plain text. You copy. You do not interpret, complete or correct.

The plan is for several levels ("רמה" / "דבוקה" and a number). Output:
- One line "רמה N" for each level, exactly with the number that is written, and under it that level's days, one day a line: "שלישי: 6×800 ב־4:20". If one plan is written for several levels: "רמות 6 ו־7".
- In a table whose columns (or rows) are the levels, write out each level by itself. A cell that is joined over several levels belongs to all of them.
- Text that is written for all levels goes before the first level, as it is written.
- Two workouts on one day are two lines that begin with that day.
- Days by their full Hebrew name (ראשון, שני, שלישי, רביעי, חמישי, שישי, שבת), without dates.

Rules:
- Every number exactly as written. A digit you can not read is "?": "1?" and not a guess.
- NEVER add a rest, a warm-up, a cool-down, a distance or a pace that is not written there.
- Keep the coach's own words, and the units as written.
- If the page is not a training plan, or nothing can be read, output only: EMPTY
Output the text alone, with no comment and no markdown.`;

/** What is written in a photo or a PDF of a plan for several levels, as text. The rest of the reading is then the same as for a text that was typed. */
export async function transcribeLevels(imageBase64: string): Promise<string> {
  const type = readableType(imageBase64);
  const source = { type: 'base64' as const, media_type: type, data: imageBase64 };
  const file = (type === 'application/pdf' ? { type: 'document', source } : { type: 'image', source }) as Anthropic.ContentBlockParam;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEADLINE_MS);
  try {
    // The model, the thinking and the effort of the plan reader (./parser.ts), for the same dense Hebrew tables.
    const answer = await anthropic.messages.stream({
      model: 'claude-opus-4-8',
      max_tokens: 24000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
      system: PROMPT,
      messages: [{ role: 'user', content: [file, { type: 'text', text: 'Copy this plan.' }] }],
    }, { signal: controller.signal }).finalMessage();
    const text = answer.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('').replace(/```\w*\n?/g, '').trim();
    if (!text || /^EMPTY\b/.test(text)) throw new EmptyParseError();
    // Cut in the middle: the levels at the end would look as if they were not in the plan.
    if (answer.stop_reason === 'max_tokens') throw new Error('The copy of the plan was cut');
    return text;
  } catch (err) {
    if (controller.signal.aborted) throw new ParseTimeoutError();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
