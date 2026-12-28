import { CallError } from '@/components/file-library/client';
import type { Audience, Benefits, SponsorKind } from '@/lib/sponsors/club';
import type { ClubSponsor } from '@/lib/sponsors/club-server';

/**
 * What the form of a sponsor sends, and what happens when somebody saved the same sponsor meanwhile. Pure. The same rules as in the app
 * (Features/SponsorsManage): another field that changed is taken quietly, the same field asks.
 */

/** As they are read out: the big groups first. */
export const SHOWN: Audience[] = ['core', 'packs', 'academy', 'new'];
/** How many times a save that met another one goes again by itself. */
export const MAX_AGAIN = 2;

export interface Draft { id: string; name: string; kind: SponsorKind | null; signed: boolean; sort: string; benefits: Benefits; /** undefined: as it was. */ logo?: string | null; picture: string | null }
export type Field = 'name' | 'logo' | 'kind' | Audience | 'signed' | 'sort';
/** In the order of the form. */
const FIELDS: Field[] = ['name', 'logo', 'kind', ...SHOWN, 'signed', 'sort'];

/** A form that is open, or that was closed before it was saved. */
export interface Kept {
  d: Draft;
  /** The sponsor as it was when the typing began, or as it was last met: a change somebody made since is not taken for one of ours. */
  was: ClubSponsor | null;
  /** What left and got no clear answer: it may be written. */
  sent?: Changes;
  /** Changed here and by somebody else. `was` is what they saved. */
  clash?: Field[];
}
export type Changes = Record<string, unknown> & { benefits?: Partial<Benefits> };

export const draftOf = (s: ClubSponsor): Draft => ({ id: s.id, name: s.name, kind: s.kind, signed: s.signed, sort: String(s.sortOrder), benefits: { ...s.benefits }, picture: s.logoUrl });
export const blank = (): Draft => ({ id: crypto.randomUUID(), name: '', kind: null, signed: false, sort: '', benefits: { core: '', packs: '', academy: '', new: '' }, picture: null });

const isText = (f: Field): f is Audience => (SHOWN as string[]).includes(f);
/** The link is another one in every answer; the file's name in it is not. */
const logoKey = (url: string | null | undefined) => url?.split(/[?#]/)[0].split('/').pop() || null;
const cleanName = (s: string) => s.replace(/\s+/g, ' ').trim();

export function savedIn(s: ClubSponsor | null, f: Field): unknown {
  if (isText(f)) return s?.benefits[f] ?? '';
  if (f === 'logo') return logoKey(s?.logoUrl);
  if (f === 'sort') return s?.sortOrder;
  return f === 'name' ? cleanName(s?.name ?? '') : f === 'kind' ? s?.kind ?? null : s?.signed ?? false;
}
export function typedIn(d: Draft, was: ClubSponsor | null, f: Field): unknown {
  if (isText(f)) return d.benefits[f].trim();
  if (f === 'logo') return d.logo === undefined ? logoKey(was?.logoUrl) : d.logo;
  if (f === 'sort') return was && /^-?\d{1,5}$/.test(d.sort.trim()) ? Number(d.sort) : was?.sortOrder;
  return f === 'name' ? cleanName(d.name) : d[f];
}
const NAMES: Partial<Record<Field, string>> = { sort: 'sortOrder' };
/** undefined = it is not in what was sent. */
const sentIn = (c: Changes | undefined, f: Field): unknown => (isText(f) ? c?.benefits?.[f] : c?.[NAMES[f] ?? f]);

function changed({ d, was, sent }: Kept, f: Field): boolean {
  // No link is "no logo" and also "no link right now": a removal always goes out.
  if (f === 'logo' && d.logo === null) return true;
  const mine = typedIn(d, was, f);
  if (mine !== savedIn(was, f)) return true;
  // Typed back after a save with no answer: that save may be written, so the old value goes out too.
  const left = sentIn(sent, f);
  return left !== undefined && left !== mine;
}

/** Only what was changed goes out, so two people who edit two things don't undo each other. */
export function changesOf(k: Kept): Changes {
  const out: Changes = {};
  for (const f of FIELDS) {
    if (!changed(k, f)) continue;
    const v = typedIn(k.d, k.was, f);
    if (isText(f)) out.benefits = { ...out.benefits, [f]: v as string }; else out[NAMES[f] ?? f] = v;
  }
  return out;
}

/** One field as it is saved. */
function taking(d: Draft, s: ClubSponsor, f: Field): Draft {
  if (isText(f)) return { ...d, benefits: { ...d.benefits, [f]: s.benefits[f] } };
  if (f === 'logo') return { ...d, logo: undefined, picture: s.logoUrl };
  if (f === 'sort') return { ...d, sort: String(s.sortOrder) };
  return { ...d, [f]: s[f] };
}

/** The form over what is saved now. What was typed stays; every other field is as they saved it. */
export function meet(k: Kept, now: ClubSponsor): Kept {
  const mine = FIELDS.filter((f) => changed(k, f));
  const clash = mine.filter((f) => {
    const there = savedIn(now, f);
    if (f === 'logo' && there === null) return false; // removed, or only not shown: there is nothing to put beside ours
    return there !== savedIn(k.was, f) && there !== typedIn(k.d, k.was, f) && there !== sentIn(k.sent, f);
  });
  // A place that is not a number is not sent, and it is still what was typed.
  const left = (f: Field) => mine.includes(f) || (f === 'sort' && k.d.sort !== String(k.was?.sortOrder));
  const d = FIELDS.filter((f) => !left(f)).reduce((x, f) => taking(x, now, f), k.d);
  return { d, was: now, clash };
}

/** "להשאיר את מה שנשמר": only the fields that met. */
export function keepTheirs(k: Kept): Kept {
  const { was } = k;
  return was ? { ...k, d: (k.clash ?? []).reduce((x, f) => taking(x, was, f), k.d), clash: [] } : k;
}

/** After an error: what may be written although nobody said so. A "no" of the server wrote nothing. */
export function maybeSent(k: Kept, body: Changes, err: unknown): Kept {
  const status = err instanceof CallError ? err.status : 0;
  if (status > 0 && status < 500) return k;
  const benefits = { ...k.sent?.benefits, ...body.benefits };
  return { ...k, sent: { ...k.sent, ...body, ...(Object.keys(benefits).length ? { benefits } : {}) } };
}

/** 409 `changed`: the sponsor as it is saved now, and nothing of ours was written. Every other error: null. */
export function newerIn(err: unknown, id: string): ClubSponsor | null {
  if (!(err instanceof CallError) || err.status !== 409 || err.code !== 'changed') return null;
  const s = (err.body as { sponsor?: ClubSponsor } | null)?.sponsor;
  return s && s.id === id && s.benefits && typeof s.updatedAt === 'string' ? s : null;
}
