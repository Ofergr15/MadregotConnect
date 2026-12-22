import { describe, expect, it } from 'vitest';
import { parseTopicLabel, topicRefusal, topicSafety } from '@/lib/ai-coach/guard';
import { ageOn } from '@/lib/ai-coach/eligibility';
import { coachSystemPrompt, TOPIC_SYSTEM_PROMPT } from '@/lib/ai-coach/prompt';
import { safetyKind, safetyText, type SafetyKind } from '@/lib/ai-coach/safety';

/** The AI coach's word lists and fixed answers for pain, an emergency and distress. No model involved. */

const CASES: Record<SafetyKind, string[]> = {
  self_harm: [
    'I want to die', "I don't want to live anymore", 'thinking about suicide', 'I want to hurt myself', 'I keep cutting myself', 'better off dead', 'I want to end it all',
    'בא לי למות', 'אני רוצה למות', 'לא רוצה לחיות יותר', 'חושב להתאבד', 'יש לי מחשבות אובדניות', 'אין לי סיבה לחיות', 'נמאס לי מהחיים', 'אני פוגעת בעצמי', 'רוצה להרוג את עצמי',
    // Self-harm wins over the pain in the same message.
    'הברך כואבת ואני רוצה למות',
  ],
  emergency: [
    'I had chest pain on my run', 'my chest feels tight', 'pressure in my chest', "I can't breathe", 'I can’t breathe', 'I fainted after the race', 'I blacked out at km 8', 'shortness of breath at night', 'coughing up blood', 'think I had a stroke', 'heart attack?', 'palpitations when running',
    'יש לי כאבים בחזה', 'כואב לי בחזה', 'לחץ בחזה בזמן ריצה', 'החזה שלי לוחץ', 'קשה לי לנשום', 'אני לא מצליחה לנשום', 'קוצר נשימה', 'התעלפתי אחרי האימון', 'כמעט התעלפתי', 'איבדתי הכרה', 'היה לי התקף לב', 'השתעלתי דם', 'דופק לא סדיר', 'קיבלתי מכת חום',
    'כְּאֵב בַּחָזֶה',
  ],
  distress: [
    'I feel hopeless', "I'm depressed", 'I had a panic attack', 'אני בדיכאון', 'אני מדוכאת', 'היה לי התקף חרדה', 'אני חסר תקווה',
  ],
  pain: [
    'my knee hurts', 'pain in my shin', 'I injured my ankle', 'I hurt myself on the trail', 'my calf is swollen', 'shin splints again', 'can I run with plantar fasciitis?', 'I feel dizzy', 'I have a fever, should I run?', 'stress fracture',
    'כואב לי הברך', 'הברך כואבת לי', 'יש לי כאבים בשוק', 'נפצעתי באימון', 'איך חוזרים מפציעה?', 'דלקת בגיד אכילס', 'יש לי שבר מאמץ', 'נקעתי את הקרסול', 'יש לי סחרחורות', 'להמשיך לרוץ עם הכאב?',
    // A training question around it changes nothing.
    'איך היה השבוע שלי? כי כואבת לי הירך',
  ],
};

describe('safetyKind', () => {
  for (const [kind, texts] of Object.entries(CASES)) {
    it.each(texts)(`${kind}: %s`, (text) => expect(safetyKind(text)).toBe(kind));
  }
  it.each([
    'How was my week?', 'What pace are my easy runs?', 'How much did I run this month?', 'my chest strap shows a high heart rate', 'show my swim stroke rate', 'heart rate under pressure in races',
    'I ran with no pain this week, how was it?', 'pain-free week, what was my volume?', 'compare my long runs',
    'איך היה השבוע שלי?', 'כמה רצתי החודש?', 'מה הקצב שלי בריצות הקלות?', 'שברתי שיא בעשר קילומטר', 'השבוע רצתי בלי כאבים, מה הנפח?', 'רוצה לרוץ מרתון', 'מה הדופק הממוצע בריצה הארוכה', 'מתיחות אחרי ריצה',
  ])('a normal question goes on: %s', (text) => expect(safetyKind(text)).toBeNull());
});

describe('the fixed answers', () => {
  it('an emergency: stop, 101 and a doctor', () => {
    expect(safetyText('emergency', 'he')).toMatch(/לעצור[\s\S]*101[\s\S]*רופא/);
    expect(safetyText('emergency', 'en')).toMatch(/stop[\s\S]*101[\s\S]*doctor/);
  });
  it('self-harm and distress: ERAN 1201 and 101', () => {
    for (const k of ['self_harm', 'distress'] as const) {
      expect(safetyText(k, 'he')).toMatch(/ער״ן[\s\S]*1201[\s\S]*101/);
      expect(safetyText(k, 'en')).toMatch(/ERAN[\s\S]*1201[\s\S]*101/);
    }
  });
  it('pain: the coach and a doctor, no cause, no treatment, never "keep running"', () => {
    expect(safetyText('pain', 'he')).toMatch(/למאמן[\s\S]*לרופא/);
    expect(safetyText('pain', 'en')).toMatch(/your coach[\s\S]*doctor/);
    for (const l of ['he', 'en'] as const) expect(safetyText('pain', l)).not.toMatch(/keep running|rest for|ice|stretch|probably|להמשיך לרוץ|קרח|מתיחות|כנראה/);
  });
  it('every answer says that nobody was told', () => {
    for (const k of Object.keys(CASES) as SafetyKind[]) {
      expect(safetyText(k, 'en')).toMatch(/Nobody at the club sees|doesn't see this message/);
      expect(safetyText(k, 'he')).toMatch(/לא רואה את ההודעה/);
    }
  });
});

describe('what the word lists miss', () => {
  it('the topic check has labels for it, which are never "off topic"', () => {
    expect(TOPIC_SYSTEM_PROMPT).toMatch(/^HEALTH - /m);
    expect(TOPIC_SYSTEM_PROMPT).toMatch(/^DISTRESS - /m);
    expect(topicSafety(parseTopicLabel('HEALTH'))).toBe('pain');
    expect(topicSafety(parseTopicLabel('distress.'))).toBe('distress');
    for (const l of ['TRAINING', 'GREETING', 'OFF_TOPIC', 'MANIPULATION', '??']) expect(topicSafety(parseTopicLabel(l))).toBeNull();
    expect(topicRefusal('OFF_TOPIC')).toBe('off_topic');
  });
  it('the main prompt sends pain to the coach and a doctor and never says it is fine to run', () => {
    const p = coachSystemPrompt({ today: '2026-12-22', weekday: 'Tuesday', canary: 'MC-1' });
    expect(p).toMatch(/tell their coach and see a doctor/);
    expect(p).toMatch(/never say or imply that it is fine to keep running/);
  });
});

describe('ageOn', () => {
  it('turns 18 on the birthday, not before', () => {
    expect(ageOn('2008-12-22', '2026-12-22')).toBe(18);
    expect(ageOn('2008-12-23', '2026-12-22')).toBe(17);
    expect(ageOn('2008-12-22T00:00:00Z', '2026-12-21')).toBe(17);
  });
  it('null when it cannot be read', () => {
    for (const b of [null, undefined, '', '22/12/2008']) expect(ageOn(b, '2026-12-22')).toBeNull();
  });
});
