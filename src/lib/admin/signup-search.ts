// חיפוש נרשמים: one search over everybody who signed up, in every track and every state (Ofer, 1.1.2027). Pure: the
// reads are in ./signup-search-server.ts. One row per person comes from buildLeads (./leads.ts), and so does the stage.

import { teammateHref } from '@/lib/athletes/profile-link';
import { personMatches } from '@/lib/search/match';
import type { LeadTrack } from './leads';
import type { SignupAsked } from './signup-answers';

export const SIGNUP_SEARCH_MIN = 2;
export const SIGNUP_SEARCH_LIMIT = 30;

/** Where the person stands. 'step': on the academy's way in, and `step` says what they wait for. */
export const SIGNUP_STATES = ['waiting', 'step', 'approved', 'in', 'blocked', 'joined', 'contacted', 'file', 'rejected', 'archived', 'removed'] as const;
export type SignupState = (typeof SIGNUP_STATES)[number];

export interface SignupHit {
  ref: string;
  /** Every form of theirs, as `<source>:<id>`. Empty: an account with no form. */
  refs: string[];
  name: string;
  track: LeadTrack;
  tracks: LeadTrack[];
  state: SignupState;
  /** Only with 'step': the academy stage they wait for (lib/academy/funnel.ts). */
  step: string | null;
  since: string | null;
  email: string | null;
  phone: string | null;
  athleteId: string | null;
  /** What they asked for in the form. Only with `native_mgmt_signup_answers`, for whoever reads that form already. */
  asked?: SignupAsked;
}

/** What is searched: the hit, and the other names and addresses of the same person. */
export interface SignupPerson extends SignupHit { names: string[]; emails: string[] }

/** One way to write a number: digits, and 972 as 0. */
export const phoneDigits = (v: string | null | undefined): string =>
  (v ?? '').replace(/\D/g, '').replace(/^(00)?972(?=\d)/, '0').replace(/^00(?=5)/, '0');

/** Typed as a number: digits with what people put between them, and enough of them to mean somebody. */
const typedPhone = (q: string): string | null =>
  (/^[\d\s+().-]+$/.test(q) && phoneDigits(q).length >= 4 ? phoneDigits(q) : null);

export function findSignups(people: SignupPerson[], query: string): SignupPerson[] {
  const q = query.trim();
  if (q.length < SIGNUP_SEARCH_MIN) return [];
  const phone = typedPhone(q);
  return people
    .filter((p) => (phone
      ? phoneDigits(p.phone).includes(phone)
      : p.names.some((n) => personMatches(n, q)) || p.emails.some((e) => e.toLowerCase().includes(q.toLowerCase()))))
    .sort((a, b) => (b.since ?? '').localeCompare(a.since ?? ''));
}

/** `stage` as buildLeads gives it. */
export function signupState(p: { track: LeadTrack; stage: string; source: string | null; removed: boolean }): Pick<SignupHit, 'state' | 'step'> {
  const is = (state: SignupState, step: string | null = null) => ({ state, step });
  if (p.removed) return is('removed');
  if (p.stage === 'archived' || p.stage === 'joined' || p.stage === 'rejected') return is(p.stage);
  if (p.track === 'academy') {
    // The academy's old file opened the card, and they sent nothing yet.
    return p.source === 'import' && p.stage === 'form' ? is('file') : is('step', p.stage);
  }
  if (p.track === 'u21') {
    if (p.stage === 'accepted') return is('joined');
    if (p.stage === 'declined' || p.stage === 'not_relevant') return is('archived');
    return is(p.stage === 'reviewed' || p.stage === 'contacted' ? 'contacted' : 'waiting');
  }
  if (p.stage === 'blocked') return is('blocked');
  if (p.stage === 'never') return is('approved');
  return is(p.stage === 'setup' || p.stage === 'ready' ? 'in' : 'waiting');
}

/** The screen where staff handle this person. */
export function signupHref(h: Pick<SignupHit, 'ref' | 'refs' | 'track' | 'state' | 'email' | 'name' | 'athleteId'>): string {
  const q = encodeURIComponent(h.email ?? h.name);
  if (h.state === 'removed') return `/dashboard/entry-queue?at=removed&q=${q}`;
  if (h.track === 'u21') return '/dashboard/u21-contact';
  if (h.track === 'academy' && h.state !== 'archived') {
    const card = h.refs.find((r) => r.startsWith('academy:'));
    if (card && h.state !== 'file') return `/dashboard/academy?tab=funnel&candidate=${card.slice('academy:'.length)}`;
    return '/dashboard/academy';
  }
  if (h.track === 'academy') return '/dashboard/academy?tab=funnel';
  if (h.state === 'rejected') return '/dashboard/settings?tab=registrations';
  const profile = h.state === 'in' ? teammateHref(h.athleteId) : null;
  if (profile) return profile;
  return `/dashboard/entry-queue?at=all&q=${q}`;
}
