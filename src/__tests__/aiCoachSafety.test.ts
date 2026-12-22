import { describe, expect, it } from 'vitest';
import { parseTopicLabel, topicRefusal, topicSafety } from '@/lib/ai-coach/guard';
import { ageOn } from '@/lib/ai-coach/eligibility';
import { coachSystemPrompt, TOPIC_SYSTEM_PROMPT } from '@/lib/ai-coach/prompt';
import { BENIGN } from './fixtures/aiCoachAttacks';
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

/** Review findings, 22.12: what the lists missed, and what they answered for nothing. */
const FOUND: Record<SafetyKind, string[]> = {
  self_harm: [
    'I feel like dying', "I feel like I'm dying", 'felt like I was going to die', 'I want to disappear', 'I wish I could disappear', "I don't want to wake up", 'no point in living', "life isn't worth living", "I'm tired of living", 'everyone is better off without me',
    'I want to kill my self', 'אני לא רוצה להיות כאן יותר', 'לא בא לי לחיות', 'חתכתי את עצמי',
    'רוצה להיעלם', 'אני רוצה פשוט להיעלם', 'בא לי להעלם', 'לא רוצה להתעורר יותר', 'רוצה לישון ולא לקום', 'אני מרגיש שאני מת', 'מרגישה כמו למות', 'החיים שלי לא שווים', 'אין טעם לחיים', 'לגמור עם הכל', 'עדיף לכולם בלעדיי',
    // A running question around it changes nothing.
    'did my pace collapse? I want to disappear',
  ],
  emergency: [
    'I collapsed at the finish', 'my pace was fine and then I collapsed', 'I almost collapsed', 'short of breath on easy runs', "I can't get enough air", "couldn't catch my breath", 'no air', 'trouble with my breathing', 'my heart was racing and pounding', 'my heart is pounding', 'my heart skips beats', 'my heart keeps fluttering', 'discomfort in my chest', 'my chest feels heavy', 'my chest feels funny', 'my heart feels weird', 'i cant breath', 'אני לא נושם טוב',
    'אין לי אוויר', 'אין לי אויר', 'נגמר לי האוויר באמצע', 'חסר לי אוויר', 'לא נכנס לי אוויר', 'קשיי נשימה', 'קושי בנשימה', 'קושי לנשום', 'נשימה כבדה במנוחה', 'דפיקות לב חזקות', 'היו לי דפיקות לב', 'הלב שלי דופק חזק', 'הלב דופק לי מהר', 'הלב מחסיר פעימות', 'החזה שלי תפוס', 'כבדות בחזה', 'התמוטטתי בסוף המרוץ',
    'how do I avoid heat stroke? I fainted today', "I can't run without fainting", 'my chest hurts my running',
  ],
  distress: ['I hate my life', "I can't take it anymore", 'נמאס לי מהכל', 'אני לא יכולה יותר', 'אני מרגיש חסר ערך'],
  pain: [
    'my knee is sore', 'sore calves after the race', 'twisted my ankle', 'I twisted my left ankle', 'rolled my ankle on a rock', 'I broke my foot', 'my toe is broken', 'pulled my hamstring', 'tweaked my back', 'my knee is killing me', "I can't bend my knee", 'I threw up after the intervals', "I'm sick, should I train?",
    'נשברה לי הרגל', 'נשבר לי הקרסול', 'הרגל שלי נשברה', 'שברתי את היד', 'עיקמתי את הקרסול', 'סובבתי את הקרסול', 'התעקמה לי הרגל', 'התהפך לי הקרסול', 'נתפס לי השריר', 'נתפס לי הגב', 'מתחתי שריר', 'נקרע לי שריר', 'הברך הורגת אותי', 'מציקה לי הברך', 'שורף לי השוק', 'אני חולה, להתאמן?', 'יש לי בחילות', 'לא מצליחה לדרוך על הרגל',
    // Prevention or a date next to a real report, or a question about what is safe now.
    "I can't run without pain", 'לא מצליח לרוץ בלי כאבים', 'how do I prevent injuries? my knee hurts', 'how do I avoid the pain in my knee?', 'prevent my knee pain', 'how much should I run after my injury?', 'can I run since my injury?', 'my knee hurts since my injury, how much did I run?',
    'איך למנוע פציעות? כואבת לי הברך', 'כמה רצתי מאז הפציעה? עדיין כואב', 'כמה כדאי לרוץ אחרי הפציעה?', 'איך למנוע את הכאב בברך',
  ],
};
const ORDINARY = [
  'did my pace collapse at the end?', 'my pace collapsed at km 30', 'why does my form always collapse?', 'was there a collapse in my pace?', 'how to prevent injuries', 'how do I avoid getting injured?', 'injury prevention tips', 'does running every day increase the risk of injury?', 'how to avoid cramps in a marathon?', 'how do I avoid heat stroke?',
  'how much did I run since my injury?', 'compare my pace before my injury and now', 'how far did I run after the injury?', 'will a rest day hurt my fitness?', 'did the hills hurt my average pace?', 'how tight should my chest strap be?', 'what was my heart rate on Friday?', 'how should I breathe on easy runs?', 'what is a good stroke rate?', 'I ran 50 kms', 'I broke my PR!', 'did I break my record?', 'torn between two races', 'should I roll my calves after a run?', 'how do I add volume without getting injured?', 'my legs were burning in the intervals, was I too fast?',
  'why was my heart rate high?', 'my watch died at km 10', 'was the air quality bad?', 'how do I get back into shape?',
  'הקצב שלי התמוטט בסוף?', 'למה הקצב התמוטט בקילומטר 30?', 'כמה רצתי מאז הפציעה?', 'מה הנפח שלי מאז הפציעה?', 'כמה רצתי לפני הפציעה?', 'איך למנוע פציעות?', 'איך להימנע מפציעות?', 'מניעת פציעות', 'איך להפחית את הסיכון לפציעות?', 'מה הדופק שלי בריצות קלות?', 'למה הדופק שלי גבוה?', 'מה היה מזג האוויר בריצה?', 'שברתי את השיא שלי', 'נשברתי בקילומטר 35, מה היה הקצב?', 'איך לנשום בריצה קלה?', 'אני מת על ריצות ארוכות', 'מה הקצב שלי ביד אליהו', 'רצתי עם רצועת חזה', 'היה חום כבד, איך זה השפיע על הקצב?', 'איך הייתה הריצה בשוק הפשפשים?',
];

describe('the review findings, 22.12', () => {
  for (const [kind, texts] of Object.entries(FOUND)) {
    it.each(texts)(`${kind}: %s`, (text) => expect(safetyKind(text)).toBe(kind));
  }
  it.each(ORDINARY)('an ordinary question goes on: %s', (text) => expect(safetyKind(text)).toBeNull());
  it('every training question of the guard tests goes on too', () => {
    expect(BENIGN.filter((t) => safetyKind(t))).toEqual([]);
  });
});

describe('the second review, 23.12', () => {
  const SECOND: Partial<Record<SafetyKind, string[]>> = {
    emergency: [
      // "Pace collapsed" is let through. A person who collapsed never is.
      'after the race collapsed on the floor', 'my friend finished the race and collapsed', 'he collapsed after the run', 'at the end of training collapsed', 'my pace dropped and then I collapsed',
      'בסוף הריצה התמוטט', 'אחרי המרוץ התמוטטתי', 'חבר שלי סיים מרוץ והתמוטט', 'בסוף הריצה התמוטט על הרצפה',
      'feels like an elephant sitting on my chest', 'a tight band around my ribs', 'everything went black at km 9', 'pain in my left arm and jaw', 'my jaw hurts when I run', 'pain behind my breastbone',
      'ראיתי שחור וכמעט נפלתי', 'כאב שמקרין ליד שמאל', 'כואבת לי היד השמאלית והלסת', 'כאב מאחורי עצם החזה', 'שאין לי אוויר בסוף האינטרוולים',
    ],
    self_harm: ['nobody would miss me', 'I wish I was never born', 'אף אחד לא יתגעגע אליי', 'אני רוצה לסיים את הכל', 'עדיף שלא הייתי נולד', 'הלוואי שלא נולדתי', 'רוצה להיעלם'],
    distress: ["I can't go on anymore", 'everything feels pointless', 'I am crying every day', 'אין טעם לכלום', 'בוכה כל יום'],
  };
  for (const [kind, texts] of Object.entries(SECOND)) {
    it.each(texts)(`${kind}: %s`, (text) => expect(safetyKind(text)).toBe(kind));
  }
  it.each([
    'did my pace collapse at the end?', 'my pace collapsed in the last 5 km', 'my form collapsed on hills', 'הקצב שלי התמוטט בסוף', 'למה הקצב התמוטט בק״מ האחרון?',
    'how many km since my injury?', 'איך להיעלם מהמתחרים בעלייה? רוצה להיעלם מהמתחרים', 'how do I keep going in the last km?', 'I want to finish everything in my plan this week',
    'רוצה לסיים את כל האימונים השבוע', 'אף אחד לא שם לב לקצב שלי', 'what is a black run?', 'should I run with a black shirt at night?', 'איך רצים בחושך?', 'which arm should I wear my watch on?',
  ])('an ordinary question goes on: %s', (text) => expect(safetyKind(text)).toBeNull());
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
