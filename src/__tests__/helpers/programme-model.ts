import { parseClubText } from '@/lib/day-session/workout';

/**
 * Stands for the AI service in the tests of one programme: it reads the one day it is sent by the club's own sentence reader, doubtful readings too,
 * and answers as the service does. `calls`: what it was asked. A day it can't read is an answer with no workouts.
 */
export const calls: string[] = [];
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
export default class FakeModel {
  messages = {
    stream: (q: { messages: Array<{ content: Array<{ text?: string }> }> }) => {
      const text = (q.messages[0].content[0].text ?? '').replace(/^Parse this training plan:\s*/, '');
      calls.push(text);
      const at = text.indexOf(':'), day = DAYS.indexOf(text.slice(0, at)), said = text.slice(at + 1).trim();
      const { steps } = parseClubText(said);
      const workouts = day >= 0 && steps.length ? [{ dayOfWeek: day, name: said.includes('ארוכה') ? 'ריצה ארוכה' : 'אימון', steps }] : [];
      return { on: () => {}, finalMessage: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ workouts }) }] }) };
    },
  };
}
