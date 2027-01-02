import { athleteNameKeys, isSyntheticAuthEmail, nameMatchConfidence, normalizeAthleteName } from '@/lib/auth/athlete-identity';
import { normalizePhone } from '@/lib/academy/link';
import { distance } from '@/lib/join/email-typo';
import type { Lead, LeadTrack } from './leads';

/**
 * "Maybe the same person" on a sign-up that waits (Ofer, 2.1.2027). Pure rules: the reads and the joining are in ./signup-twins-server.ts.
 * Contract: docs/native-contracts/signup-twins.md.
 *
 * One mail or one account is one row already (buildLeads). This finds the same person under ANOTHER mail. It only marks: a person decides.
 * Nobody under 21 is ever in the input: a match would tell that they signed up.
 */
export const SIGNUP_TWINS_FEATURE = 'native_mgmt_signup_twins' as const;

/** `phone`: the same number. `name`: the same full name, also across Hebrew and English. `mail`: a similar name, and a mail one slip apart.
 *  `left_mail`: the address somebody left after a Strava sign-in is the mail of the other. */
export type TwinReason = 'phone' | 'name' | 'mail' | 'left_mail';
export interface Twin {
  kind: 'signup' | 'member';
  /** null for a member with no sign-up row. */
  ref: string | null;
  athleteId: string | null;
  name: string;
  track: LeadTrack | null;
  since: string | null;
  reasons: TwinReason[];
  /** The same phone with another name: maybe a family. */
  otherName: boolean;
}

export type TwinLead = Pick<Lead, 'ref' | 'refs' | 'track' | 'tracks' | 'stage' | 'name' | 'phone' | 'athleteId' | 'athleteIds' | 'emails' | 'since'>;
export interface TwinMember { id: string; name: string | null; phone: string | null; email: string | null }

/** Asks for a decision: nobody let this person in, and nobody said no. */
export const waitsForUs = (l: Pick<Lead, 'stage' | 'athleteIds'>, approved: ReadonlySet<string>): boolean =>
  !['rejected', 'archived', 'joined', 'ready'].includes(l.stage) && !l.athleteIds.some((id) => approved.has(id));

interface Keys { name: string; full: boolean; skeletons: Set<string>; phone: string | null; emails: string[]; left: string[] }
const keysOf = (name: string | null, phone: string | null, emails: Array<string | null>, left: string[]): Keys => {
  const plain = normalizeAthleteName(name);
  const full = plain.split(' ').filter((w) => w.length > 1).length >= 2;
  return {
    name: plain, full, skeletons: new Set(full ? athleteNameKeys(name) : []), phone: normalizePhone(phone),
    emails: emails.flatMap((e) => (e && !isSyntheticAuthEmail(e) ? [e.trim().toLowerCase()] : [])), left,
  };
};

const sameName = (a: Keys, b: Keys) => a.full && b.full && (a.name === b.name || [...a.skeletons].some((k) => b.skeletons.has(k)));
const near = (a: string, b: string) => a !== b && Math.abs(a.length - b.length) <= 1 && distance(a, b) === 1;

function compare(a: Keys, b: Keys): { reasons: TwinReason[]; otherName: boolean } | null {
  const reasons: TwinReason[] = [];
  const named = sameName(a, b);
  if (a.phone && a.phone === b.phone) reasons.push('phone');
  if (a.left.some((e) => b.emails.includes(e)) || b.left.some((e) => a.emails.includes(e))) reasons.push('left_mail');
  if (named) reasons.push('name');
  // Two people can be one letter apart at the same mail company: only with a name that is alike as well.
  // One shared word is a family, not a person.
  const close = nameMatchConfidence(a.name, b.name);
  const alike = named || close === 'exact' || close === 'near';
  if (alike && a.emails.some((x) => b.emails.some((y) => near(x, y)))) reasons.push('mail');
  return reasons.length ? { reasons, otherName: reasons[0] === 'phone' && !alike } : null;
}

/** Two refs in one order, whoever is named first. */
export const pairKey = (a: string, b: string): string => [a, b].sort().join(' ');

/** The marks of every sign-up that waits, by its `ref`. `different`: the pairs (pairKey) somebody already said are two people. */
export function findTwins(input: {
  leads: readonly TwinLead[]; members: readonly TwinMember[]; approved: ReadonlySet<string>;
  /** By `signup:<id>`: the address left after a Strava sign-in. */
  left: ReadonlyMap<string, string>; different: ReadonlySet<string>;
  /** `native_mgmt_account_join` on: also somebody who was let in and has another account. Asked per pair: did somebody say these are two people? */
  accounts?: { different: (member: string, lead: TwinLead) => boolean };
}): Map<string, Twin[]> {
  const live = input.leads.filter((l) => !l.tracks.includes('u21') && !['rejected', 'archived'].includes(l.stage));
  const leadKeys = new Map(live.map((l) => [l.ref, keysOf(l.name, l.phone, l.emails, l.refs.flatMap((r) => input.left.get(r) ?? []))]));
  const memberKeys = input.members.map((m) => ({ m, k: keysOf(m.name, m.phone, [m.email], []) }));
  const out = new Map<string, Twin[]>();
  for (const l of live) {
    const waits = waitsForUs(l, input.approved);
    if (!waits && !(input.accounts && l.athleteIds.length === 1 && input.approved.has(l.athleteIds[0]))) continue;
    const mine = leadKeys.get(l.ref)!;
    const found: Twin[] = [];
    for (const o of waits ? live : []) {
      // Somebody who is in is found below, as a member.
      if (o.ref === l.ref || !waitsForUs(o, input.approved)) continue;
      if (l.refs.some((a) => o.refs.some((b) => input.different.has(pairKey(a, b))))) continue;
      const hit = compare(mine, leadKeys.get(o.ref)!);
      if (hit) found.push({ kind: 'signup', ref: o.ref, athleteId: o.athleteId, name: o.name, track: o.track, since: o.since, ...hit });
    }
    for (const { m, k } of memberKeys) {
      if (l.athleteIds.includes(m.id) || input.accounts?.different(m.id, l)) continue;
      const hit = compare(mine, k);
      // Two members with one phone are a family, and both were let in: not worth a mark.
      if (hit && (waits || !hit.otherName)) found.push({ kind: 'member', ref: null, athleteId: m.id, name: m.name ?? '—', track: null, since: null, ...hit });
    }
    if (found.length) out.set(l.ref, found.sort((a, b) => Number(a.otherName) - Number(b.otherName) || b.reasons.length - a.reasons.length));
  }
  return out;
}

// ── JOINING TWO SIGN-UPS ─────────────────────────────────────────────────────

/** What of the other form may replace what is on the one that stays. */
export type TwinField = 'name' | 'email' | 'phone' | 'pack';
export const TWIN_FIELDS: readonly TwinField[] = ['name', 'email', 'phone', 'pack'];
export const UNDO_DAYS = 30;

export interface TwinForm {
  ref: string;
  source: 'signup' | 'academy';
  name: string | null;
  email: string | null;
  phone: string | null;
  groupId: string | null;
  /** The account behind it that was not let in: made by a Strava sign-in, or by the academy's own form. */
  account: { id: string; kind: 'strava' | 'academy' } | null;
  state: 'waiting' | 'aside' | 'decided';
}

/**
 * The fields that `keep` may take from `other`; null when `keep` cannot be the one that stays.
 * A Strava sign-in always stays, because the account they sign in with is behind it, and its name and address are the account's.
 */
export function mayTake(keep: TwinForm, other: TwinForm): TwinField[] | null {
  if (other.account?.kind === 'strava') return null;
  const strava = keep.account?.kind === 'strava';
  const differs = (a: string | null, b: string | null) => !!b && a !== b;
  const out: TwinField[] = [];
  if (!strava && differs(keep.name, other.name)) out.push('name');
  // An address belongs to one account, and the one behind the other form still holds it.
  if (!strava && !other.account && differs(keep.email, other.email)) out.push('email');
  if (differs(keep.phone, other.phone)) out.push('phone');
  if (keep.source === 'signup' && other.source === 'signup' && differs(keep.groupId, other.groupId)) out.push('pack');
  return out;
}
