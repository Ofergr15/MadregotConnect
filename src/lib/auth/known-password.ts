import { createHash } from 'crypto';

/**
 * Is this password on the public list of leaked ones (Have I Been Pwned, "range")? Only the first five characters of its SHA-1 leave
 * the server, and the answer is padded, so its length says nothing. No key and no account. Asked only when a password is chosen.
 *
 * Throws when there was no answer: the person is told to try again, and nothing is saved.
 */
const LIST = 'https://api.pwnedpasswords.com/range/';
const WAIT_MS = 2_500;

export async function isKnownPassword(password: string): Promise<boolean> {
  const hash = createHash('sha1').update(password.normalize('NFKC'), 'utf8').digest('hex').toUpperCase();
  const res = await fetch(`${LIST}${hash.slice(0, 5)}`, { cache: 'no-store', headers: { 'Add-Padding': 'true' }, signal: AbortSignal.timeout(WAIT_MS) });
  if (!res.ok) throw Object.assign(new Error('the list did not answer'), { code: `list_${res.status}` });
  const rest = hash.slice(5);
  // A padding line has the count 0.
  return (await res.text()).split('\n').some((line) => {
    const [tail, count] = line.trim().split(':');
    return tail === rest && Number(count) > 0;
  });
}
