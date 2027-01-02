/**
 * The website's sign-up in the 31.12 design (components/join/SignupFlow.tsx), without its drawing: the tracks, their steps, what each
 * step must hold, and what is sent. Pure, so the rules are a test. The routes are the ones the older forms use.
 */
import { DISTANCE_KM, clock, parseTime, type Distance } from './pace';
import type { HeardFrom } from './intake';
import { ageOn, cleanPhone } from '@/lib/join-flow/joiner';
import { formNameProblem, nameProblem, normalizeDisplayName } from '@/lib/names/latin';
import { phoneProblem } from '@/lib/academy/intake';

export type Track = 'club' | 'teams' | 'online' | 'u21';
export type FlowStep = 'track' | 'details' | 'marathon' | 'fallback' | 'pack' | 'run' | 'health' | 'contact';
export type Gender = 'male' | 'female';

/** The names as the club writes them. Not translated. */
export const TRACK_NAME: Record<Track, string> = {
  club: 'MADREGOT CLUB', teams: 'ACADEMY TEAMS', online: 'ONLINE PERSONAL COACHING', u21: 'UNDER 21',
};
export const isAcademy = (t: Track | null): boolean => t === 'teams' || t === 'online';

/** The marathon range of each pack, by its place. The packs themselves come from the club's list: a fourth one there shows up by
 *  itself, with its own goal until its range is added here. */
export const PACK_RANGES: readonly string[] = ['2:27–2:29', '2:32–2:34', '2:38–2:39'];

/** The track a link asks for: ?path=club, ?path=academy&track=teams|online, ?path=u21. Anything else = the person picks. */
export function trackFromQuery(q: { get(k: string): string | null } | null): Track | null {
  const path = q?.get('path');
  if (path === 'club' || path === 'u21') return path;
  const track = q?.get('track');
  return path === 'academy' && (track === 'teams' || track === 'online') ? track : null;
}

/** Where a link to the form was pressed: `ig` and `form` are the academy's own (lib/academy/intake, sourceFromParam). */
export const sourceOf = (q: { get(k: string): string | null } | null): string => { const s = q?.get('src'); return s === 'ig' || s === 'form' ? s : 'join'; };

/** What came before the form: an academy invitation, or a sign-in that found no account. */
export interface Known { first?: string; last?: string; email?: string; phone?: string }
/** Left by /auth/resolve for this tab, so an address is never in the page's own. */
export const SIGNED_IN_AS_KEY = 'signup-known';

export interface Answers {
  first: string; last: string; fullName: string;
  day: string; month: string; year: string;
  gender: Gender | null;
  weight: string; height: string; city: string;
  email: string; phone: string; parentPhone: string;
  heard: HeardFrom | null; heardOther: string;
  time: string; dist: Distance; noRace: boolean;
  /** A pack's id, 'unsure' = the coach decides, null = not answered. */
  pack: string | null;
  history: string;
  health: number | null; healthMore: string;
}
export const EMPTY: Answers = {
  first: '', last: '', fullName: '', day: '', month: '', year: '', gender: null, weight: '', height: '', city: '', email: '', phone: '', parentPhone: '',
  heard: null, heardOther: '', time: '', dist: 'marathon', noRace: false, pack: null, history: '', health: null, healthMore: '',
};

/** The steps of a track, in order. The bar shows one part for each. `fallback` stands in the marathon's place. */
export function stepsOf(track: Track | null, noMarathon: boolean): FlowStep[] {
  if (track === 'u21') return ['track', 'contact'];
  if (isAcademy(track)) return ['track', 'details', 'run', 'health'];
  return ['track', 'details', noMarathon ? 'fallback' : 'marathon', 'pack'];
}

const pad = (v: string) => v.padStart(2, '0');
/** "YYYY-MM-DD", or null while a part is missing or there is no such day. */
export function birthDateOf(a: Pick<Answers, 'day' | 'month' | 'year'>): string | null {
  if (!a.day || !a.month || !a.year) return null;
  const d = new Date(Date.UTC(Number(a.year), Number(a.month) - 1, Number(a.day)));
  return d.getUTCDate() === Number(a.day) && d.getUTCMonth() === Number(a.month) - 1 ? `${a.year}-${pad(a.month)}-${pad(a.day)}` : null;
}
export const MIN_AGE = 16;
export const ageNow = (a: Answers, today: string): number | null => { const b = birthDateOf(a); return b ? ageOn(b, today) : null; };
export const isMinor = (age: number | null): boolean => age !== null && age >= MIN_AGE && age < 18;

/** A time somebody could have run: 2:20 to 15:00 a kilometre. "1:45" typed for a half marathon is a minute and 45 seconds. */
export function raceTime(raw: string, dist: Distance): number | null {
  const s = parseTime(raw);
  if (s == null) return null;
  const pace = s / DISTANCE_KM[dist];
  return pace >= 140 && pace <= 900 ? s : null;
}

const between = (raw: string, lo: number, hi: number) => { const n = Number(raw.replace(',', '.')); return raw.trim() !== '' && n >= lo && n <= hi; };
const isEmail = (v: string) => /^[^\s@*]+@[^\s@*]+\.[^\s@*]{2,}$/.test(v.trim());

/** The name of each thing that is missing or wrong → the message's key. In the order it stands on the screen. */
export type Problems = Partial<Record<keyof Answers | 'birth', string>>;

export function problemsIn(step: FlowStep, track: Track, a: Answers, today: string): Problems {
  const p: Problems = {};
  const birth = () => {
    if (!a.day || !a.month || !a.year) p.birth = 'birthMissing';
    else if (!birthDateOf(a)) p.birth = 'birthNoSuchDay';
    // The academy's form has never had an age limit: its staff speak to everybody first.
    else if (!isAcademy(track) && (ageNow(a, today) ?? 0) < MIN_AGE) p.birth = 'birthUnder16';
  };
  const parent = () => {
    if (isAcademy(track) || !isMinor(ageNow(a, today))) return;
    if (!a.parentPhone.trim()) p.parentPhone = 'parentMissing';
    else if (!cleanPhone(a.parentPhone) || phoneProblem(a.parentPhone)) p.parentPhone = 'parentWrong';
  };
  if (step === 'contact') {
    if ([...a.fullName.trim()].length < 2) p.fullName = 'fullNameMissing';
    birth();
    if (!a.phone.trim()) p.phone = 'phoneMissing'; else if (phoneProblem(a.phone)) p.phone = 'phoneWrong';
    parent();
  }
  if (step === 'details') {
    for (const k of ['first', 'last'] as const) {
      if (!a[k].trim()) p[k] = `${k}Missing`;
      // The club's roster is in English letters, as on Strava and on the watch (lib/names/latin).
      else if (track === 'club' ? nameProblem(a[k]) : formNameProblem(a[k])) p[k] = track === 'club' ? 'nameLatin' : 'nameLetters';
    }
    birth();
    parent();
    if (!a.gender) p.gender = 'genderMissing';
    if (isAcademy(track)) {
      if (!between(a.weight, 25, 250)) p.weight = a.weight.trim() ? 'numberWrong' : 'weightMissing';
      if (!between(a.height, 100, 250)) p.height = a.height.trim() ? 'numberWrong' : 'heightMissing';
      if (!a.city.trim()) p.city = 'cityMissing';
    }
    if (!a.email.trim()) p.email = 'emailMissing'; else if (!isEmail(a.email)) p.email = 'emailWrong';
    if (phoneProblem(a.phone)) p.phone = 'phoneWrong';
  }
  const time = () => { if (!a.time.trim()) p.time = 'timeMissing'; else if (raceTime(a.time, a.dist) == null) p.time = 'timeWrong'; };
  if (step === 'marathon' || (step === 'fallback' && !a.noRace)) time();
  if (step === 'pack' && a.pack === null) p.pack = 'packMissing';
  if (step === 'run') { time(); if (!a.history.trim()) p.history = 'historyMissing'; }
  if (step === 'health') {
    if (a.health === null) p.health = 'healthMissing';
    else if (a.health > 0 && !a.healthMore.trim()) p.healthMore = 'healthMoreMissing';
  }
  return p;
}

/** POST /api/public/signup. The birth date, a parent's phone and the gender go apart: only staff who approve get them. */
export function clubBody(a: Answers, today: string) {
  const secs = a.noRace ? null : raceTime(a.time, a.dist);
  return {
    email: a.email.trim(), ...(a.pack && a.pack !== 'unsure' ? { groupId: a.pack } : {}),
    fullName: normalizeDisplayName(`${a.first} ${a.last}`), phone: a.phone.trim(), onb: 'v2',
    intake: { bestDistance: secs ? a.dist : null, bestSeconds: secs, noRace: a.noRace, heardFrom: a.heard, heardWho: a.heard === 'other' ? a.heardOther.trim() : '', academyInterest: false },
    personal: { birthDate: birthDateOf(a), gender: a.gender, ...(isMinor(ageNow(a, today)) ? { guardianPhone: a.parentPhone.trim() } : {}) },
  };
}

// The academy's stored answers, word for word as its own form keeps them (app/academy-register): its cards and mails read these.
const FOCUS = { teams: 'שילוב של תכנית און ליין עם מפגשים פיזיים', online: 'רק תכנית אימון און ליין ומעקב' } as const;
export const HEALTH_STORED = ['בריא לחלוטין', 'יש בעיה רפואית כרונית', 'נוטל תרופות באופן קבוע', 'היו בעיות עבר שאינן כרגע'] as const;
const HEARD_STORED: Partial<Record<HeardFrom, string>> = { instagram: 'אינסטגרם', facebook: 'פייסבוק', 'club-member': 'חברים' };
const HEARD_OTHER: Partial<Record<HeardFrom, string>> = { 'saw-us': 'ראו אותנו רצים', race: 'מרוץ' };

/** POST /api/academy/register. The invitation's token keeps the form on the card it was sent from. */
export function academyBody(track: 'teams' | 'online', a: Answers, from: { src?: string; inviteToken?: string | null } = {}) {
  const secs = raceTime(a.time, a.dist);
  const firstName = normalizeDisplayName(a.first), lastName = normalizeDisplayName(a.last);
  const heard = a.heard ? HEARD_STORED[a.heard] ?? 'אחר' : undefined;
  const other = a.heard ? (a.heard === 'other' ? a.heardOther.trim() : HEARD_OTHER[a.heard]) : undefined;
  return {
    name: `${firstName} ${lastName}`, email: a.email.trim(), phone: a.phone.trim(), src: from.src ?? 'join', ...(from.inviteToken ? { inviteToken: from.inviteToken } : {}),
    intake: {
      firstName, lastName, focus: FOCUS[track], birthDate: birthDateOf(a),
      ...(a.gender ? { gender: a.gender === 'male' ? 'גבר' : 'אישה' } : {}),
      weight: a.weight.trim(), height: a.height.trim(), city: a.city.trim(),
      runningHistory: a.history.trim(),
      ...(secs ? { achievements: `${a.dist === 'half' ? 'חצי מרתון' : '10 ק״מ'} ${clock(secs)} (בשנה האחרונה)`, bestDistance: a.dist, bestSeconds: secs } : {}),
      medicalHistory: HEALTH_STORED[a.health ?? 0], ...(a.health ? { medicalDetails: a.healthMore.trim() } : {}),
      ...(heard ? { hearAbout: heard } : {}), ...(other ? { hearAboutOther: other } : {}),
    },
  };
}

/** POST /api/u21/contact: these four and nothing else, or it is refused whole. */
export function u21Body(a: Answers, today: string) {
  return { fullName: a.fullName.trim(), birthDate: birthDateOf(a), phone: a.phone.trim(), ...(isMinor(ageNow(a, today)) ? { parentPhone: a.parentPhone.trim() } : {}) };
}
