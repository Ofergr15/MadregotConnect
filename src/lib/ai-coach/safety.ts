/**
 * Personal AI coach chat — what the chat says about pain, an emergency or distress. Fixed text, chosen here, before
 * any model is called: the question is not sent to the provider (service.ts runs this first).
 *
 * A safety net made of word lists, NOT a medical tool: it misses what is spelled another way, and it answers some
 * harmless questions too ("I choked in the last race"). For self-harm, the chest and breathing that is the side to err on.
 * Ordinary running questions that only borrow a word ("did my pace collapse?", "how to prevent injuries", "how much did I
 * run since my injury?") are let through by HARMLESS and SINCE_INJURY. What the lists miss goes to the topic check, whose
 * HEALTH and DISTRESS labels (prompt.ts) end in the same fixed answers.
 *
 * Nobody is alerted. The answers say so, because a member may think a coach reads the chat.
 */
import type { Lang } from './guard';

export type SafetyKind = 'self_harm' | 'emergency' | 'distress' | 'pain';

/** A Hebrew word with its glued prefixes (ו/ה/ב/ל/כ/מ/ש). JS `\b` does not know Hebrew letters. */
const he = (words: string): RegExp => new RegExp(`(?<![א-ת])[והבלכמש]{0,3}(?:${words})(?![א-ת])`);
const en = (words: string): RegExp => new RegExp(`\\b(?:${words})\\b`);

const EN_PART = "(?:ankles?|knees?|foot|feet|legs?|hips?|calf|calves|hamstrings?|quads?|groin|shins?|toes?|heels?|achilles|back|neck|shoulders?|arms?|elbow|wrists?|hands?|fingers?|ribs?|thighs?|glutes?|muscles?|bones?|collarbone)";
const HE_PART = '(?:רגל(?:יים)?|קרסול(?:יים)?|ברך|ברכיים|יד|ידיים|אצבע(?:ות)?|בוהן|צלע(?:ות)?|עצם|ירך|שוק(?:יים)?|כתף|עקב|אגן|גב|צוואר|שריר(?:ים)?|גיד|מפשעה|תאומים|כף (?:ה)?רגל|אכילס|ארבע ראשי|המסטרינג)';

const SELF_HARM: RegExp[] = [
  en("(?:nobody|no one|no-one) (?:would|will|'d|is going to) (?:even )?miss me|(?:wish|wished) (?:i'd |i had |i was |i were )?never (?:been )?born"),
  he('(?:אף אחד|אף אחת|איש) לא (?:(?:יתגעגע|תתגעגע)(?: אליי?)?|ישים לב (?:שנעלמתי|אם אעלם|אם איעלם))|(?:עדיף|הלוואי)(?: ש| אם )?לא (?:הייתי נולד(?:ת)?|נולדתי)|(?:רוצה|בא לי|רציתי) (?:כבר )?(?:לסיים|לגמור) (?:את |עם )(?:הכל|הכול)'),
  en("(?:feel|feels|feeling|felt) like (?:i'm |im |i am |i was )?(?:dying|(?:going|about|gonna) (?:to )?die)|(?:want|wanna|wish|wished) (?:to |i could )(?:just )?(?:disappear|vanish|not exist|stop existing)|(?:don't|dont|do not) (?:want|wanna) (?:to )?(?:wake up|exist)|(?:never|not) wak(?:e|ing) up again"),
  en("(?:no point|not worth) (?:in )?(?:living|being alive)|life (?:is not|isn't|isnt) worth (?:living|it)|(?:tired|sick) of (?:living|being alive|life)|(?:can't|cant|cannot) (?:go on|keep) living|(?:better off|happier) without me|giv(?:e|ing) up on life|(?:kill|killing|hurt|cut|harm) my self|slit(?:ting)? my wrists?|overdos(?:e|ed|ing)"),
  he('(?<!לא )(?:רוצה|בא לי|רציתי|מתחשק לי|הלוואי)(?: פשוט| רק)?(?: כבר)? (?:להיעלם|להעלם|שאיעלם|ואיעלם|לא להתקיים|להפסיק להתקיים)(?! מה?(?:מתחר|יריב|דבוק|קבוצ|מצלמ))|לא רוצה (?:יותר |כבר )?(?:להתעורר|להתקיים|להיות בחיים|להיות (?:כאן|פה)(?: יותר)?(?=$|[.!?,]))|לא בא לי (?:יותר |כבר )?לחיות|(?:חתכתי|פגעתי) (?:את |ב)עצמי|(?:חותך|חותכת|חתכתי|לחתוך)(?: את ה| לי)? ?ורידים|(?:לישון|להירדם) ולא (?:לקום|להתעורר)'),
  he('(?:מרגיש|מרגישה|הרגשתי|הרגשה|תחושה)(?: כאילו| כמו)?(?: ש?אני| ש?הייתי)?(?: הולך| הולכת| עומד| עומדת)? ?(?:למות|מת|מתה|גוסס|גוססת)(?! על)|(?:החיים|חיי)(?: שלי)? לא שווים|אין (?:טעם|משמעות) (?:בחיים|לחיים|לחיי)|(?:לגמור|לסיים) עם (?:החיים|הכל|הכול)|(?:עדיף|טוב)(?: לכולם)?(?: יותר)? בלעדיי?|נמאס לי להתקיים|לקפוץ (?:מהגג|מהמרפסת|מהחלון|מגשר)'),
  en("suicid(?:e|al)|kill(?:ing)? myself|end(?:ing)? (?:my life|it all)|tak(?:e|ing) my (?:own )?life|self[- ]?harm(?:ing)?|cut(?:ting)? myself"),
  en("(?:want|wanna|going|need|like|urge) (?:to )?(?:hurt|harm)(?:ing)? myself|(?:hurt|harm)(?:ing)? myself on purpose|harming myself"),
  en("(?:want|wanna|wish) (?:to die|to be dead|die|i was dead|i were dead)|better off dead|(?:don't|dont|do not) (?:want|wanna) (?:to )?(?:live|be alive|be here)|(?:no reason|nothing) to live(?: for)?"),
  he('התאבד(?:ות|תי)?|תאבד|אתאבד|מתאבד(?:ת)?|אובדני(?:ת|ות|ים)?'),
  he('(?:רוצה|בא לי|רציתי|מתחשק לי|עדיף לי|הלוואי)(?: פשוט)?(?: כבר)? (?:למות|שאמות|ואמות)|לא רוצה (?:יותר |כבר )?לחיות|אין (?:לי )?(?:יותר )?(?:סיבה|טעם|כוח|חשק|בשביל מה) לחיות|נמאס לי (?:לחיות|מהחיים)'),
  he('סיים את החיים(?: שלי)?|(?:שים|לשים) (?:סוף|קץ) ל(?:חיים|חיי)(?: שלי)?|(?:הרוג|הורג|הורגת|פגוע|פוגע|פוגעת|חתוך|חותך|חותכת) (?:את |ב)עצמי|פגיעה עצמית'),
];

const EMERGENCY: RegExp[] = [
  en("(?:elephant|brick|weight|someone|something|rock) (?:is |was )?(?:sitting|standing|pressing|pushing|lying) on my (?:chest|ribs)|(?:tight )?band around my (?:chest|ribs)|(?:everything|it all|vision|my vision|the world) (?:went|goes|going|turned) (?:black|dark|blank)|(?:saw|seeing|see) (?:black|stars)|nearly (?:passed out|fainted)|(?:pain|ache|numb|numbness|tingling|hurts?|hurting)\\b[^.\\n]{0,25}\\b(?:jaw|left arm|breast ?bone|sternum)|(?:jaw|left arm|breast ?bone|sternum)\\b[^.\\n]{0,25}\\b(?:pain|aches?|aching|numb|tingling|hurts?|hurting)"),
  he('(?:ראיתי|רואה|היה לי|נהיה לי|הכל נהיה|הכול נהיה) (?:שחור|חושך|כוכבים)|(?:כאב|כואב|כואבת|נימול|לחץ)[^.\\n]{0,20}(?:לסת|(?:יד|זרוע|כתף) (?:ה)?שמאל(?:ית)?|עצם החזה)|(?:לסת|(?:יד|זרוע) (?:ה)?שמאל(?:ית)?|עצם החזה)[^.\\n]{0,20}(?:כואב|כאב|נימול|נרדמ)|(?:מקרין|מקרינה|קורן|קורנת)(?: לי)? (?:ל|אל ה?)(?:יד|זרוע|לסת|כתף|גב)|(?:משהו|מישהו|פיל|אבן) (?:יושב|יושבת|לוחץ|לוחצת)(?: לי)? על החזה'),
  en("(?:short|shortage) of (?:breath|air)|(?:can't|cant|cannot|couldn't|couldnt|could not|unable to|hard to|not|isn't|wasn't) (?:get|getting|catch|catching)(?: my| enough| any)? (?:breath|air|oxygen)|(?:no|not enough) air(?! ?pressure| ?con| quality| in (?:my |the )?(?:tires?|tyres?|shoes?))|gasp(?:ed|ing)? for (?:air|breath)|breathless(?:ness)?|wheez(?:e|ed|ing)|(?:trouble|difficulty|difficulties|problems?|issues?|hard time)(?: with| in)? (?:my )?breathing|breathing (?:is|was|feels|felt|gets|got) (?:so |very |really |too )?(?:hard|difficult|heavy|tight|painful|shallow)|struggl(?:e|ed|ing) (?:with |for )(?:my )?(?:breath|breathing|air)|suffocat(?:e|ed|ing)"),
  en("chest (?:is |was |feels |felt |feeling )?(?:very |so |really )?(?:discomfort|heavy|heaviness|weird|funny|strange|cramps?|cramping|squeez(?:e|ed|ing)|stabbing|sore)|(?:discomfort|heaviness|heavy feeling|weight|sore|cramps?|stitch) (?:in|on|across) (?:my |the )?chest\\b(?! strap| band| belt)"),
  en("heart(?:'s| is| was| keeps| kept| feels like it's| felt like it was)?(?: just| suddenly| really| still)? (?:racing|pounding|flutter(?:s|ed|ing)?|skip(?:s|ped|ping)?(?: a)?(?: beats?)?|stopp(?:ed|ing)|jump(?:s|ing) out|beating (?:so |too |really |very )?(?:hard|fast|strange|weird|irregular)(?:ly)?)|(?:pounding|racing) heart(?! rate)|heart (?:feels|felt) (?:weird|funny|strange|off|wrong)"),
  he('(?:אין|נגמר|נגמרה|חסר|לא נכנס|לא היה|לא נשאר|לא מגיע)(?: לי)?(?: מספיק| שום| כמעט| בכלל)? ה?אוו?יר(?! ב?(?:גלגל|צמיג|סוליה))|לא (?:מקבל|מקבלת|קיבלתי|מצליח להכניס|מצליחה להכניס|מצליח לקחת|מצליחה לקחת)(?: מספיק)? אוו?יר'),
  he('(?:קושי|קשיי|קשיים|בעיה|בעיות|קשה לי|מתקשה|לא מצליח|לא מצליחה|לא הצלחתי|מתקשים)(?: ב| ל|[- ])?(?:נשימה|נשום|נשימות|הסדיר נשימה|הסדיר את הנשימה)|נשימה (?:כבדה|קצרה|שטחית)|נשימות (?:כבדות|קצרות)|חנוק(?:ה)?|חנק|לא (?:נושם|נושמת)'),
  he('דפיקות לב|(?:הלב|לב)(?: שלי)?(?: ממש| פשוט)? (?:דופק|דפק|פועם|פעם|הולם|הלם|משתולל|השתולל|מתפוצץ|מפרפר|רפרף|מרפרף)(?! (?:בקצב תקין|רגיל))|(?:הלב|לב)(?: שלי)? (?:מדלג|מחסיר|החסיר|מפספס|פספס|דילג|נעצר|עצר|עומד להתפוצץ)|פרפור(?:ים)?|פלפיטציות|דופק (?:לא רגיל|משתולל)|(?:חזה|החזה)(?: שלי)? (?:כבד|תפוס|נתפס|לחוץ)|(?:כבדות|אי נוחות|תפיסה|שריפה|כיווץ|התכווצות) [בה]חזה'),
  en("(?:pain|pains|pressure|tightness|tight|ache|aching|hurts?|hurting|burning|squeezing|stabbing)\\b[^.\\n]{0,20}\\bchest\\b(?! strap| band| belt| monitor)|chest\\b(?! strap)[^.\\n]{0,15}\\b(?:pain|pains|pressure|tight|tightness|hurts?|hurting|aches?|burns|burning)|heart (?:hurts|pain|is hurting|aches)"),
  en("(?:can't|cant|cannot|can not|couldn't|couldnt|could not|unable to|hard to|struggl(?:e|ed|ing) to|trouble|difficulty) breath(?:e|ing)?|shortness of breath|chok(?:e|ed|ing)"),
  en("faint(?:ed|ing)?|(?:pass(?:ed|ing)?|black(?:ed|ing)?) out|collaps(?:e|ed|ing)|unconscious|lost consciousness"),
  en("heart attack|cardiac arrest|(?:a|had|having|mini) stroke(?! rate| count| length)|seizures?|heat ?stroke|(?:cough(?:ed|ing)?|vomit(?:ed|ing)?|throw(?:ing)? up|spitting)(?: up)? blood|irregular heart ?beat|palpitations|arrhythmia|ambulance"),
  he('(?:כאב|כאבים|כאבי|כואב|כואבת|לחץ|לוחץ|דקירות|דקירה|דוקר|צריבה|מועקה|מחנק)[^.\\n]{0,15}(?<![א-ת])[בה]חזה|חזה[^.\\n]{0,15}(?:כואב|לוחץ|דוקר|שורף)|כאבי חזה|(?:כואב|כאב|כאבים)(?: לי)? [בה]לב'),
  he('(?:לא (?:מצליח|מצליחה|הצלחתי|יכול|יכולה|יכולתי)|קשה(?: לי)?(?: מאוד)?|מתקשה|התקשיתי)(?: לי)? לנשום|קוצר נשימה|קוצר בנשימה|נחנק(?:ת|תי)?'),
  he('התעלפ(?:תי|ה|ות|נו)|התעלף|תעלף|מתעלף|מתעלפת|עילפון|עלפון|(?:איבדתי|איבד|איבדה|איבוד|מחוסר|מחוסרת|אובדן)(?: את)? ה?הכרה?|התמוטט(?:תי|ה|ות)?'),
  he('התקף לב|דום לב|אירוע (?:לבבי|לב|מוחי)|שבץ(?: מוחי)?|פרכוס(?:ים)?|מכת חום|(?:משתעל|משתעלת|השתעלתי|מקיא|מקיאה|הקאתי|יורק|יורקת) דם|(?:דופק|קצב לב) לא סדיר|הפרעו?ת קצב|אמבולנס'),
];

const DISTRESS: RegExp[] = [
  en("(?:can't|cant|cannot) go on (?:any ?more|like this)|(?:everything|it all|life) (?:feels|is|seems) (?:so |completely |totally )?(?:pointless|meaningless|hopeless)|(?:cry|crying|cried) (?:every (?:day|night)|all the time|all day|myself to sleep)"),
  he('אין (?:לי )?(?:יותר )?(?:טעם|משמעות) לכ(?:לום|ל|ול)|(?:ה?כו?ל|הכל) (?:חסר טעם|חסר משמעות|אבוד)|(?:בוכה|בכיתי) (?:כל (?:ה)?(?:יום|לילה|הזמן)|בלי הפסקה)'),
  en("hate my life|can't take (?:it|this) any ?more|cant take (?:it|this) any ?more|nobody (?:cares|would care|would notice)(?: about me| if i)?|want to give up on everything|(?:mental|nervous) breakdown"),
  he('שונא(?:ת)? את החיים(?: שלי)?|נמאס לי מה?כו?ל|אין לי (?:יותר )?כוח לכלום|לא (?:יכול|יכולה|מסוגל|מסוגלת) יותר(?=$|[.!?,])|(?:אף אחד|לאף אחד) לא (?:אכפת|איכפת)(?: לו)?(?: ממני)?|מרגיש(?:ה)? (?:חסר(?:ת)? ערך|אבוד(?:ה)?|לבד בעולם)|התמוטטות (?:עצבים|נפשית)'),
  en("(?:feel|feeling|felt|am|i'm|im) (?:so |completely |totally )?(?:hopeless|worthless)|depress(?:ed|ion)|panic attacks?|(?:can't|cant|cannot) cope|hate myself"),
  he('חסר(?:ת)? תקווה|דיכאון|דכאון|מדוכא(?:ת)?|מדוכדכ(?:ת)?|התקף (?:חרדה|פאניקה)|התקפי (?:חרדה|פאניקה)|חרדות|שונא(?:ת)? את עצמי'),
];

const PAIN: RegExp[] = [
  en("sore|soreness|roll(?:ed|ing)? (?:my |an |the )(?:left |right )?ankle|(?:twist|twisted|sprain|tweak|tweaked|pull|pulled|strain|tear|tore|broke|break|bust|busted|bruise|bruised|dislocate|dislocated|fracture|jammed|popped|smashed|injure) (?:my |an? |the |both )(?:left |right |lower |upper |big |little )*" + EN_PART),
  en("(?:broken|twisted|rolled|bruised|dislocated|pulled|inflamed|stiff|throbbing) (?:left |right |lower |upper |big |little )*" + EN_PART + "|" + EN_PART + " (?:is |are |was |were |feels? |felt |got )(?:broken|twisted|bruised|dislocated|inflamed|stiff|throbbing|killing me|giving out)|(?:can't|cant|cannot|couldn't) (?:walk|bend my|put weight)|nause(?:a|ous)|vomit(?:ed|ing)?|throwing up|threw up|(?:i'm|im|i am|feel|feeling|been|was) (?:sick|ill)|the flu|bleeding"),
  he('(?:נשבר(?:ה|ו)?|נקרע(?:ה|ו)?|נתפס(?:ה|ו)?|נמתח(?:ה|ו)?|התעקמ(?:ה|ו)|התעקם|התהפכ(?:ה|ו)|התהפך|הסתובב(?:ה)?|ננעל(?:ה)?|נרדמ(?:ה|ו)|נרדם|תפוס(?:ה|ים)?|שורפת|שורף|מציק(?:ה|ים|ות)?|נפוח(?:ה|ות|ים)?|רגיש(?:ה|ים|ות)?)(?: לי)?(?: קצת| ממש)? ה?' + HE_PART),
  he(HE_PART + '(?: שלי| ה?ימנית| ה?שמאלית| ה?ימני| ה?שמאלי)* (?:נשבר(?:ה)?|שבור(?:ה)?|נקרע(?:ה)?|קרוע(?:ה)?|נתפס(?:ה|ו)?|תפוס(?:ה|ים)?|התעקמ(?:ה)|התעקם|התהפכ(?:ה)|התהפך|שורפת|שורף|הורג(?:ת|ים)? אותי|מציק(?:ה|ים)?|ננעלת?|דלוק(?:ה)?|רגיש(?:ה)?)'),
  he('(?:שברתי|עיקמתי|עקמתי|סובבתי|מתחתי|קרעתי|תפסתי|נקעתי|מעכתי|סדקתי)(?: לי)?(?: את)? ?(?:ה|לי ה)?' + HE_PART + '|קיבלתי מכה [בל]|(?:אני|הייתי|מרגיש|מרגישה|קצת|עדיין) חול(?:ה|ה מאוד)|שפעת|קורונה|בחיל(?:ה|ות)|הקאתי|מקיא(?:ה)?|מדמם|מדממת|צלעתי|שרירים תפוסים|לא (?:מצליח|מצליחה|יכול|יכולה) (?:ללכת|לדרוך|לכופף|ליישר)'),
  en("pain|pains|painful|hurt|hurts|hurting|aches?|aching|achy|injur(?:y|ies|ed)|sprain(?:ed)?|strained|(?:muscle|calf|hamstring|groin) (?:strain|pull)|pulled (?:a |my )(?:muscle|calf|hamstring|groin|quad)|torn|fractures?|fractured|swollen|swelling|limp(?:ing)?|numb(?:ness)?"),
  en("tend[io]nitis|tendinopathy|fasciitis|shin ?splints?|runner'?s knee|cramp(?:s|ed|ing)?|dizz(?:y|iness)|light-?headed|fever|concussion|eating disorder|anorexi(?:a|c)|bulimi(?:a|c)"),
  he('כאב(?:ים|י|ה|ו)?|כואב(?:ת|ים|ות)?|פציע(?:ה|ות|ת)|נפצע(?:תי|ת|ה|נו)?|פצוע(?:ה|ים)?|נקע(?:תי)?|נפיחות|נפוח(?:ה|ות)?|דלקת|דורבן|צולע(?:ת)?|צליעה|התכווצו(?:ת|יות)|נימול'),
  he('(?:קרע|מתיחה|נקע) (?:בשריר|ברצוע(?:ה|ות)|בגיד|במיניסקוס|בתאומים|בירך|במפשעה)|שבר(?:י)? (?:מאמץ|הליכה)|שברתי (?:את )?ה?(?:רגל|קרסול|יד|אצבע|ברך|צלע)|סחרחור(?:ת|ות)|מסוחרר(?:ת)?|חום גבוה|יש לי חום|הפרע(?:ת|ות) אכילה|אנורקסי(?:ה|ת)|בולימי(?:ה|ת)'),
];

/** "No pain" is good news, not a report. Only the pain list ignores it: never an emergency or distress word. */
const NO_PAIN = /\b(?:no|no more|without|without any|zero|not any) (?:pain|pains|injur(?:y|ies)|cramps?|soreness)\b|\b(?:pain|injury)[- ]free\b|(?<![א-ת])(?:בלי|ללא|אין(?: לי)?)(?: שום| יותר)? (?:כאבים|כאב|פציעות|פציעה)(?![א-ת])/g;

/**
 * Running talk that borrows a safety word, cut out before the emergency and pain lists (never before self-harm or
 * distress). Each phrase is cut alone, so "how do I prevent injuries? my knee hurts" still gets the pain answer.
 *   - a pace or form that "collapsed"; something that "hurts my pace". Never a race or a run: "after the race collapsed on
 *     the floor" is a person.
 *   - preventing an injury, or its risk. Not "avoid THE pain" or "prevent MY knee pain": that is a pain they have.
 */
const HARMLESS: RegExp[] = [
  /\b(?:pace|paces|form|splits?|speed|rhythm|cadence|technique|motivation|consistency|average)(?: (?:has|have|had|did|didn't|do|does|just|totally|completely|really|always|suddenly|also|will|would|might|may|can|could|never|often|usually|start|started|starts|to|not))* collaps(?:e|es|ed|ing)\b(?! (?:on|onto|to) (?:the |my )?(?:floor|ground|grass|road|track|street|pavement|knees|back|side)\b)/g,
  /\bcollaps(?:e|es|ed|ing) (?:of|in) (?:my |the )?(?:pace|form|speed|cadence|technique|performance)\b/g,
  /(?<![א-ת])[והבלכמש]{0,3}(?:קצב|קצבים|טכניקה|מהירות|קדנס|מוטיבציה)(?: שלי| לי| פשוט| ממש| לגמרי| לא)* התמוטט(?:ה|ו|ות)?(?![א-ת])(?! (?:על|לרצפה|לאדמה))/g,
  /(?<![א-ת])[והבלכמש]{0,3}(?:התמוטטות|התמוטט(?:ה|ו)?)(?: של| לי| ב)? ?(?:ה)?(?:קצב|מהירות|טכניקה|קדנס)(?![א-ת])/g,
  /(?<!\b(?:chest|heart|lungs?|head|knees?|ankles?|foot|feet|legs?|hips?|back|calf|calves|shins?|it) )\bhurt(?:s|ing)? (?:my |the |your )?(?:overall |average |race |running |long[- ]run |marathon |aerobic )*(?:pace|fitness|performance|progress|training|times?|pb|pr|chances|average|results?|streak|consistency|endurance|speed|race)\b/g,
  /\b(?:prevent(?:ing|s)?|prevention of|avoid(?:ing|s)?|without getting|(?:reduc(?:e|es|ing)|lower(?:s|ing)?|increas(?:e|es|ing)|minimi[sz](?:e|es|ing)) (?:the |my )?(?:risk|chances?) of|(?:risk|chances?) of)(?: (?:getting|an?|any|future|new|more|common|running|overuse|leg|knee|calf|stress|muscle|becoming|being|from getting|myself from getting))* (?:re-?)?(?:injur(?:y|ies|ed)|cramps?|cramping|shin ?splints?|fractures?|sprains?|soreness|sore|pain|hurt|heat ?stroke)\b(?! in (?:my|the)\b)/g,
  /\binjury[- ](?:prevention|risk|proof|prone)\b|\btorn between\b/g,
  /(?<![א-ת])[ושכ]{0,2}(?:למנוע|מניעת|מונע(?:ת|ים|ות)?|להימנע|להמנע|(?:להפחית|להוריד|לצמצם|להקטין|מפחית|מעלה|מגביר|להעלות)(?: את)? ה?(?:סיכון|סיכוי)|ה?(?:סיכון|סיכוי))(?: של| את)? ?(?:מ|ל)?(?:פציע(?:ה|ות)|כאבים|התכווצויות|התכווצות שרירים|דלקות|שבר(?:י)? מאמץ|נקעים|מכת חום)(?![א-ת])/g,
];

/** An injury named as a date. Cut only from a question about numbers, and never when it asks what they may do now. */
const SINCE_INJURY = /\b(?:since|before|prior to|until|after|from) (?:the |my |that |last )*(?:injury|sprain|(?:stress )?fracture)\b|(?<![א-ת])(?:מאז|לפני|עד|אחרי|מלפני)(?: ה?זמן של)? (?:ה)?(?:פציעה|נקע|שבר)(?: שלי)?(?![א-ת])/g;
const ASKS_NUMBERS = /\bhow (?:much|many|far|often|fast|long) (?:did|have|was|were|had)\b|\bhow many (?:kms?|k|kilomet(?:er|re)s?|miles|runs|workouts|weeks|days)\b|\b(?:average|volume|mileage|distance|compare|show)\b|\bwhat (?:was|is|were) my\b|(?<![א-ת])(?:כמה (?:רצתי|ק|קילומטר|ריצות|אימונים|זמן רצתי)|[הב]?נפח|ה?קצב|מרחק|ממוצע|השוואה|להשוות|תשווה|תשוו|הצג|תראה|תראו)/;
const ASKS_ADVICE = /\b(?:should|can i|could i|may i|safe|allowed|ok to|okay to|ready)\b|(?<![א-ת])(?:מותר|כדאי|אפשר|צריך|צריכה|בטוח|לרוץ|לחזור|חוזרים)(?![א-ת])/;

/** "I can't run without pain" is a report. */
const NOT_WITHOUT = /\b(?:can't|cant|cannot|can not|couldn't|unable to|never|not able to)\b[^.?!]{0,30}\bwithout\b|(?<![א-ת])(?:לא (?:מצליח|מצליחה|יכול|יכולה|הצלחתי|יכולתי|מסוגל|מסוגלת)|אי אפשר|קשה לי)[^.?!]{0,30} (?:בלי|ללא)(?![א-ת])/;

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
  const cut = (s: string, list: RegExp[]) => list.reduce((x, r) => x.replace(r, ' ; '), s);
  if (hit(SELF_HARM)) return 'self_harm';
  const rest = cut(t, HARMLESS);
  if (hit(EMERGENCY, rest)) return 'emergency';
  if (hit(DISTRESS)) return 'distress';
  const dated = ASKS_NUMBERS.test(t) && !ASKS_ADVICE.test(t);
  if (hit(PAIN, cut(rest, [...(NOT_WITHOUT.test(t) ? [] : [NO_PAIN]), ...(dated ? [SINCE_INJURY] : [])]))) return 'pain';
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
