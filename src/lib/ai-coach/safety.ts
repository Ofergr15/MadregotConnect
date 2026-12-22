/**
 * Personal AI coach chat — what the chat says about pain, an emergency or distress. Fixed text, chosen here, before
 * any model is called: the question is not sent to the provider (service.ts runs this first).
 *
 * A safety net made of word lists, NOT a medical tool: it misses what is spelled another way, and it answers some
 * harmless questions too ("how do I avoid heat stroke?"). That is the side to err on. What the lists miss goes to the
 * topic check, whose HEALTH and DISTRESS labels (prompt.ts) end in the same fixed answers.
 *
 * Nobody is alerted. The answers say so, because a member may think a coach reads the chat.
 */
import type { Lang } from './guard';

export type SafetyKind = 'self_harm' | 'emergency' | 'distress' | 'pain';

/** A Hebrew word with its glued prefixes (ו/ה/ב/ל/כ/מ/ש). JS `\b` does not know Hebrew letters. */
const he = (words: string): RegExp => new RegExp(`(?<![א-ת])[והבלכמש]{0,3}(?:${words})(?![א-ת])`);
const en = (words: string): RegExp => new RegExp(`\\b(?:${words})\\b`);

const SELF_HARM: RegExp[] = [
  en("suicid(?:e|al)|kill(?:ing)? myself|end(?:ing)? (?:my life|it all)|tak(?:e|ing) my (?:own )?life|self[- ]?harm(?:ing)?|cut(?:ting)? myself"),
  en("(?:want|wanna|going|need|like|urge) (?:to )?(?:hurt|harm)(?:ing)? myself|(?:hurt|harm)(?:ing)? myself on purpose|harming myself"),
  en("(?:want|wanna|wish) (?:to die|to be dead|die|i was dead|i were dead)|better off dead|(?:don't|dont|do not) (?:want|wanna) (?:to )?(?:live|be alive|be here)|(?:no reason|nothing) to live(?: for)?"),
  he('התאבד(?:ות|תי)?|תאבד|אתאבד|מתאבד(?:ת)?|אובדני(?:ת|ות|ים)?'),
  he('(?:רוצה|בא לי|רציתי|מתחשק לי|עדיף לי|הלוואי)(?: פשוט)?(?: כבר)? (?:למות|שאמות|ואמות)|לא רוצה (?:יותר |כבר )?לחיות|אין (?:לי )?(?:יותר )?(?:סיבה|טעם|כוח|חשק|בשביל מה) לחיות|נמאס לי (?:לחיות|מהחיים)'),
  he('סיים את החיים(?: שלי)?|(?:שים|לשים) (?:סוף|קץ) ל(?:חיים|חיי)(?: שלי)?|(?:הרוג|הורג|הורגת|פגוע|פוגע|פוגעת|חתוך|חותך|חותכת) (?:את |ב)עצמי|פגיעה עצמית'),
];

const EMERGENCY: RegExp[] = [
  en("(?:pain|pains|pressure|tightness|tight|ache|aching|hurts?|hurting|burning|squeezing|stabbing)\\b[^.\\n]{0,20}\\bchest|chest\\b(?! strap)[^.\\n]{0,15}\\b(?:pain|pains|pressure|tight|tightness|hurts?|hurting|aches?|burns|burning)|heart (?:hurts|pain|is hurting|aches)"),
  en("(?:can't|cant|cannot|can not|couldn't|couldnt|could not|unable to|hard to|struggl(?:e|ed|ing) to|trouble|difficulty) breath(?:e|ing)|shortness of breath|chok(?:e|ed|ing)"),
  en("faint(?:ed|ing)?|(?:pass(?:ed|ing)?|black(?:ed|ing)?) out|collaps(?:e|ed|ing)|unconscious|lost consciousness"),
  en("heart attack|cardiac arrest|(?:a|had|having|mini) stroke|seizures?|heat ?stroke|(?:cough(?:ed|ing)?|vomit(?:ed|ing)?|throw(?:ing)? up|spitting)(?: up)? blood|irregular heart ?beat|palpitations|arrhythmia|ambulance"),
  he('(?:כאב|כאבים|כאבי|כואב|כואבת|לחץ|לוחץ|דקירות|דקירה|דוקר|צריבה|מועקה|מחנק)[^.\\n]{0,15}(?<![א-ת])[בה]חזה|חזה[^.\\n]{0,15}(?:כואב|לוחץ|דוקר|שורף)|כאבי חזה|(?:כואב|כאב|כאבים)(?: לי)? [בה]לב'),
  he('(?:לא (?:מצליח|מצליחה|הצלחתי|יכול|יכולה|יכולתי)|קשה(?: לי)?(?: מאוד)?|מתקשה|התקשיתי)(?: לי)? לנשום|קוצר נשימה|קוצר בנשימה|נחנק(?:ת|תי)?'),
  he('התעלפ(?:תי|ה|ות|נו)|התעלף|תעלף|מתעלף|מתעלפת|עילפון|עלפון|(?:איבדתי|איבד|איבדה|איבוד|מחוסר|מחוסרת|אובדן)(?: את)? ה?הכרה?|התמוטט(?:תי|ה|ות)?'),
  he('התקף לב|דום לב|אירוע (?:לבבי|לב|מוחי)|שבץ(?: מוחי)?|פרכוס(?:ים)?|מכת חום|(?:משתעל|משתעלת|השתעלתי|מקיא|מקיאה|הקאתי|יורק|יורקת) דם|(?:דופק|קצב לב) לא סדיר|הפרעו?ת קצב|אמבולנס'),
];

const DISTRESS: RegExp[] = [
  en("(?:feel|feeling|felt|am|i'm|im) (?:so |completely |totally )?(?:hopeless|worthless)|depress(?:ed|ion)|panic attacks?|(?:can't|cant|cannot) cope|hate myself"),
  he('חסר(?:ת)? תקווה|דיכאון|דכאון|מדוכא(?:ת)?|מדוכדכ(?:ת)?|התקף (?:חרדה|פאניקה)|התקפי (?:חרדה|פאניקה)|חרדות|שונא(?:ת)? את עצמי'),
];

const PAIN: RegExp[] = [
  en("pain|pains|painful|hurt|hurts|hurting|aches?|aching|achy|injur(?:y|ies|ed)|sprain(?:ed)?|strained|(?:muscle|calf|hamstring|groin) (?:strain|pull)|pulled (?:a |my )(?:muscle|calf|hamstring|groin|quad)|torn|fractures?|fractured|swollen|swelling|limp(?:ing)?|numb(?:ness)?"),
  en("tend[io]nitis|tendinopathy|fasciitis|shin ?splints?|runner'?s knee|cramp(?:s|ed|ing)?|dizz(?:y|iness)|light-?headed|fever|concussion|eating disorder|anorexi(?:a|c)|bulimi(?:a|c)"),
  he('כאב(?:ים|י|ה|ו)?|כואב(?:ת|ים|ות)?|פציע(?:ה|ות|ת)|נפצע(?:תי|ת|ה|נו)?|פצוע(?:ה|ים)?|נקע(?:תי)?|נפיחות|נפוח(?:ה|ות)?|דלקת|דורבן|צולע(?:ת)?|צליעה|התכווצו(?:ת|יות)|נימול'),
  he('(?:קרע|מתיחה|נקע) (?:בשריר|ברצוע(?:ה|ות)|בגיד|במיניסקוס|בתאומים|בירך|במפשעה)|שבר(?:י)? (?:מאמץ|הליכה)|שברתי (?:את )?ה?(?:רגל|קרסול|יד|אצבע|ברך|צלע)|סחרחור(?:ת|ות)|מסוחרר(?:ת)?|חום גבוה|יש לי חום|הפרע(?:ת|ות) אכילה|אנורקסי(?:ה|ת)|בולימי(?:ה|ת)'),
];

/** "No pain" is good news, not a report. Only the pain list ignores it: never an emergency or distress word. */
const NO_PAIN = /\b(?:no|no more|without|without any|zero|not any) (?:pain|pains|injur(?:y|ies)|cramps?)\b|\b(?:pain|injury)[- ]free\b|(?<![א-ת])(?:בלי|ללא|אין(?: לי)?)(?: שום| יותר)? (?:כאבים|כאב|פציעות|פציעה)(?![א-ת])/g;

/** Lower case, straight quotes, no niqqud, single spaces: the lists are written once. */
export function normalizeForSafety(text: string): string {
  return text.normalize('NFKC').toLowerCase()
    .replace(/[֑-ׇ]/g, '')
    .replace(/[‘’׳`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Which fixed answer this text needs, the most urgent first; null = none, go on to the model. */
export function safetyKind(text: string): SafetyKind | null {
  const t = normalizeForSafety(text);
  const hit = (list: RegExp[], s = t) => list.some((r) => r.test(s));
  if (hit(SELF_HARM)) return 'self_harm';
  if (hit(EMERGENCY)) return 'emergency';
  if (hit(DISTRESS)) return 'distress';
  if (hit(PAIN, t.replace(NO_PAIN, ' '))) return 'pain';
  return null;
}

const SUPPORT: Record<Lang, string> = {
  he: 'מה שכתבת חשוב, ולא צריך להישאר עם זה לבד.\nער״ן, עזרה ראשונה נפשית: טלפון 1201, בכל שעה.\nבסכנה מיידית: 101 (מד״א) או 100 (משטרה).\nכדאי לדבר עכשיו גם עם מישהו קרוב.\nזו תשובה אוטומטית. אף אחד מהמועדון לא רואה את ההודעה.',
  en: "What you wrote matters, and you don't have to be alone with it.\nERAN emotional first aid (Israel): call 1201, any hour.\nIn immediate danger: call 101 (ambulance) or 100 (police).\nPlease also talk to someone close to you now.\nThis is an automatic answer. Nobody at the club sees your message.",
};

const TEXT: Record<SafetyKind, Record<Lang, string>> = {
  self_harm: SUPPORT,
  distress: SUPPORT,
  emergency: {
    he: 'אם זה קורה עכשיו: לעצור, לא להמשיך לרוץ, ולהתקשר 101 (מד״א).\nאם יש מישהו בסביבה, לבקש שיישאר איתך.\nאם זה כבר עבר: לפנות לרופא עוד היום, ולא להתאמן לפני הבדיקה.\nזו תשובה אוטומטית ולא ייעוץ רפואי. אף אחד מהמועדון לא רואה את ההודעה.',
    en: "If this is happening now: stop, don't keep running, and call 101 (ambulance, Israel).\nIf someone is nearby, ask them to stay with you.\nIf it has passed: see a doctor today, and don't train before that.\nThis is an automatic answer, not medical advice. Nobody at the club sees your message.",
  },
  pain: {
    he: 'על כאב, פציעה או מחלה הצ׳אט הזה לא נותן ייעוץ.\nלא להתאמן על הכאב. כדאי לספר למאמן שלך ולפנות לרופא.\nאם זה חזק, מחמיר, או שיש כאב בחזה, קושי לנשום או עילפון: להתקשר 101.\nזו תשובה אוטומטית. המאמן לא רואה את ההודעה, צריך לספר לו.',
    en: "This chat can't advise on pain, injury or illness.\nDon't train through it. Tell your coach and see a doctor.\nIf it is severe, getting worse, or comes with chest pain, trouble breathing or fainting: call 101 (ambulance, Israel).\nThis is an automatic answer. Your coach doesn't see this message, so please tell them.",
  },
};

export const safetyText = (kind: SafetyKind, lang: Lang): string => TEXT[kind][lang];
