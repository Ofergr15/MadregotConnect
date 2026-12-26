/**
 * The words lib/search/name-sound.ts knows. A copy of the app's: ios/Madregot/Features/People/NameSound.swift.
 * A line added here is added there too, or the server finds a person the app then hides.
 */

/** The ways each Hebrew letter is written in Latin. */
export const SOUNDS: Record<string, string[]> = {
  א: [''], ב: ['b', 'v'], ג: ['g', 'j'], ד: ['d'],
  ה: ['h'], ו: ['v', 'w', 'oo', 'ou', 'o', 'u'], ז: ['z', 'j'], ח: ['ch', 'kh', 'h'],
  ט: ['th', 't'], י: ['iy', 'yi', 'ee', 'ie', 'ey', 'y', 'i'], כ: ['ch', 'kh', 'k', 'c'], ל: ['l'],
  מ: ['m'], נ: ['n'], ס: ['s'], ע: [''],
  פ: ['ph', 'p', 'f'], צ: ['tz', 'ts', 'z', 'c'], ק: ['ck', 'k', 'c', 'q'], ר: ['r'],
  ש: ['sch', 'sh', 's'], ת: ['th', 't'],
};

/** Names whose Hebrew leaves out the i or o they are said with: whole names only, any of these spellings. */
export const KNOWN: Array<[hebrew: string, latin: string]> = [
  ['דוד', 'david'], ['מרים', 'miriam'], ['שמעון', 'shimon simon'], ['יצחק', 'yitzhak yitzchak itzhak itzchak isaac'],
  ['בנימין', 'binyamin benjamin'], ['רבקה', 'rivka rebecca'], ['כהן', 'cohen kohen'], ['משה', 'moshe moses'],
  ['שלמה', 'shlomo solomon'], ['יעקב', 'yaakov yakov yaacov jacob'], ['דב', 'dov'], ['אהרן', 'aharon aaron aron'],
  ['אהרון', 'aharon aaron aron'], ['נח', 'noach noah'], ['נעה', 'noa noah'], ['נגה', 'noga'],
  ['זהר', 'zohar'], ['אהד', 'ohad'], ['עמרי', 'omri'], ['אמרי', 'imri'],
  ['ענבר', 'inbar'], ['ענבל', 'inbal'], ['עפרה', 'ofra'], ['עפר', 'ofer'],
  ['עדו', 'ido'], ['נעמי', 'naomi noemi'], ['גיא', 'guy'], ['גלעד', 'gilad'],
  ['הלל', 'hillel'], ['שמחה', 'simcha'], ['יגאל', 'yigal'], ['נסים', 'nissim'],
  ['נמרוד', 'nimrod'], ['מזרחי', 'mizrahi mizrachi'], ['ליאו', 'leo'], ['יהונתן', 'yonatan jonathan'],
  ['יהודית', 'judith'], ['יהושע', 'joshua yehoshua'], ['אסנת', 'osnat'], ['עפרי', 'ofri'],
  ['נעם', 'noam'], ['גדעון', 'gideon gidon'], ['בעז', 'boaz'], ['הלה', 'hila'],
  ['שפרה', 'shifra'], ['עדית', 'idit'], ['חזקאל', 'yehezkel ezekiel'], ['עמנואל', 'immanuel emanuel'],
  ['מתתיהו', 'matityahu'], ['יבגני', 'evgeny evgeni'], ['מישל', 'michelle'], ['פיטר', 'peter'],
  ['גון', 'john'], ['שון', 'sean shawn'], ['שפירא', 'shapiro'], ['ניקול', 'nicole'],
  ['נוימן', 'neuman neumann'], ['פול', 'paul'], ['זילברמן', 'silberman'], ['זוסמן', 'sussman'],
  ['מירב', 'merav meirav'], ['איתי', 'etay'], ['יסמין', 'jasmine'], ['גבריאל', 'gabriel gabi'],
];

/** Common first names (and a few surnames) as Hebrew writes them: a Latin name that is one of these is not another of them. */
export const COMMON = [
  'אביב אבי אביגיל אביחי אביטל אבירם אבנר אברהם אדם אדר אוהד אור אורה אורי אורית אורלי אורן אושר איה',
  'אייל איילת אילה אילן אילנה אילת איתי איתמר איתן אלה אלון אלונה אלי אליהו אליסף אלירן אלכס אלכסנדר',
  'אלמוג אלעד אמיר אמנון אסף אסתר אפרת אריאל אריה ארז אתי בועז בר ברוך ברק גאיה גבי גבריאל גיל גילה',
  'גילי גל גלי גלית גדי דביר דבורה דורון דור דורית דליה דן דנה דני דניאל דניאלה דפנה דקל דרור הגר הדס',
  'הדר הילה הראל ורד זאב זיו זיוה חגי חגית חוה חי חיים חיה חן חנן טל טלי טליה יאיר יהודה יהלי יובל',
  'יוחאי יונה יונתן יוסי יוסף יעל יערה ירדן ירון ירדנה יריב לאה ליאור ליאורה ליאת ליה ליהי לילך לימור',
  'לינוי לירון לירז לירן מאור מאיה מאיר מאירה מור מורן מוטי מיה מיטל מיכאל מיכל מיכה מירב מירי מנחם מרב',
  'מרים משה נאור נאווה נדב נוי נועה נועם נורית ניצן ניר נילי נטע נטלי נתן נתנאל סיגל סיון סתיו עדי עדן',
  'עדנה עומר עומרי עופר עידו עידן עינב עינת עמוס עמית ענת ערן פנינה פלג צבי צחי צילה קובי קרן ראובן',
  'רביב רבקה רונית רון רוני רונן רות רועי רותם רז רחל רם רן רונה רינה רינת רפאל רעות שגיא שגית שולה',
  'שושנה שחר שי שיר שירה שירי שירלי שלומי שלומית שמואל שמעון שני שקד שרה שרון שרית תאיר תהילה תום תומר',
  'תמי תמיר תמר אופיר אופק אופירה אוריאל אורטל אלדד אליה דוד דודי דינה דלית הלל יניב יואב יואל כרמל',
  'כרמית לוי כהן מזל מתן נגה עוז עוזי עמרי ענבל ענבר ציון צור קורן רוית שאול שיראל דהן שירן מירן',
].join(' ').split(' ');

/** Both scripts on one set of consonants; vowels, ח, h, ch and kh are left out. */
export const SKELETON: Record<string, string> = {
  ב: 'b', ו: 'b', ג: 'g', ד: 'd', ז: 'z', ט: 't', כ: 'k', ק: 'k', ל: 'l', מ: 'm', נ: 'n', ס: 's',
  ש: 's', פ: 'p', צ: 'c', ר: 'r', ת: 't', w: 'b', v: 'b', b: 'b', f: 'p', p: 'p', c: 'k', k: 'k',
  q: 'k', s: 's', z: 'z', t: 't', d: 'd', g: 'g', j: 'g', l: 'l', m: 'm', n: 'n', r: 'r', x: 'ks',
};
