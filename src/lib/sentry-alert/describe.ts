/**
 * What an alert says, in words the owner can act on: how urgent, what broke, where and in which version.
 *
 * Nothing from the payload is ever copied into the text. The words come from the fixed lists here, the level from the
 * rule's own name ("P0 · …"), and the version only in one of two checked shapes. A message or a title is looked at to
 * choose a word, never shown.
 */
export type AlertLevel = 'P0' | 'P1' | 'P2' | 'P3';
export interface AlertFacts {
  level: AlertLevel | null;
  what: keyof typeof WHAT;
  area: 'app' | 'server' | null;
  /** The app's build ("54"), or the first 7 of the server's commit. */
  version: string | null;
}

const WHAT = {
  down: { he: 'האתר או השרת לא עונים', en: 'The site or the server is down' },
  garmin: { he: 'תקלה ב-Garmin', en: 'Garmin fails' },
  signup: { he: 'תקלה בהרשמה', en: 'Sign-up fails' },
  signin: { he: 'תקלה בכניסה', en: 'Sign-in fails' },
  cron: { he: 'תקלה במשימת רקע', en: 'A background job fails' },
  push: { he: 'תקלה בהתראות', en: 'Notifications fail' },
  other: { he: 'תקלה חדשה', en: 'New error' },
} as const;

/** The first that fits. Garmin before sign-in: its address holds "authenticate". */
const LOOKS_LIKE: Array<[keyof typeof WHAT, RegExp]> = [
  ['down', /\b(uptime|downtime)\b/i],
  ['garmin', /garmin/i],
  ['cron', /\bcron\b|check-in|api\/cron\//i],
  ['signup', /sign-?up|public\/join|api\/join|register/i],
  ['signin', /sign-?in|api\/auth\/|\blogin\b|token refresh/i],
  ['push', /\bpush\b|notification|apns/i],
];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 500) : '');

const IOS_RELEASE = /^madregot-ios@\d+(?:\.\d+){1,3}\+(\d{1,5}(?:\.\d{1,4})?)$/;
const COMMIT = /^[0-9a-f]{40}$/i;

function tagsOf(v: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of Array.isArray(v) ? v : []) {
    const pair = Array.isArray(t) ? t : [obj(t)?.key, obj(t)?.value];
    if (typeof pair[0] === 'string' && typeof pair[1] === 'string') out.set(pair[0], pair[1].slice(0, 200));
  }
  return out;
}

export function alertFacts(body: unknown): AlertFacts {
  const data = obj(obj(body)?.data);
  const event = obj(data?.event);
  const issue = obj(data?.issue);
  const tags = tagsOf(event?.tags);
  const rule = text(data?.triggered_rule);

  const releaseObj = obj(event?.release);
  const release = text(event?.release) || text(releaseObj?.version) || tags.get('sentry:release') || tags.get('release') || '';
  const build = IOS_RELEASE.exec(release)?.[1] ?? null;
  const commit = COMMIT.test(release) ? release.slice(0, 7).toLowerCase() : null;
  const platform = text(event?.platform) || text(issue?.platform);

  const clues = [
    tags.get('route'), tags.get('transaction'), tags.get('monitor.slug') && 'cron', tags.get('garmin_step') && 'garmin',
    text(event?.transaction), text(event?.culprit), text(event?.title), text(event?.message), text(issue?.title), text(issue?.culprit),
  ].filter(Boolean).join('\n');

  return {
    level: (/^(P[0-3])\b/.exec(rule)?.[1] as AlertLevel | undefined) ?? null,
    what: LOOKS_LIKE.find(([, re]) => re.test(clues))?.[0] ?? 'other',
    area: build || platform === 'cocoa' ? 'app' : commit || platform === 'javascript' || platform === 'node' ? 'server' : null,
    version: build ?? commit,
  };
}

/** `shortId` is shape-checked by issueFromPayload. */
export function alertText(facts: AlertFacts, shortId: string, locale: string): { title: string; body: string } {
  const en = locale === 'en';
  const what = WHAT[facts.what][en ? 'en' : 'he'];
  const where = facts.area === 'app' ? (en ? 'App' : 'באפליקציה') : facts.area === 'server' ? (en ? 'Server' : 'בשרת') : null;
  const version = facts.version ? `${en ? 'version' : 'גרסה'} ${facts.version}` : null;
  return {
    title: facts.level ? `${facts.level} · ${what}` : what,
    body: [where, version, shortId].filter(Boolean).join(' · '),
  };
}
