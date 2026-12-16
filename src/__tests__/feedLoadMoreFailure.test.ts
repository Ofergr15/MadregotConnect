import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A failed "load more" used to be swallowed, and the IntersectionObserver re-armed the
 * moment loadingMore went back to false — the sentinel was still on screen, so it fired
 * again at once. Offline that is a request loop as fast as each one can fail, under a
 * spinner that never says what happened. Now a failure stops the auto-load and shows a
 * retry, and a fresh load (filter change, refresh) clears it.
 */
const root = join(__dirname, '..', '..');
const page = readFileSync(join(root, 'src/app/(app)/feed/page.tsx'), 'utf8');

describe('feed: a failed "load more" does not retry in a loop', () => {
  it('records the failure instead of swallowing it', () => {
    const loadMore = page.slice(page.indexOf('const loadMore = useCallback'), page.indexOf('markAppReady();'));
    expect(loadMore).toContain('setMoreFailed(true)');
    expect(loadMore).not.toMatch(/catch\s*\{\s*\/\*/);
  });

  it('keeps the observer from firing again while the last page failed', () => {
    const obs = page.slice(page.indexOf('new IntersectionObserver'), page.indexOf('const handleDelete'));
    expect(obs).toContain('!moreFailed');
    expect(obs).toMatch(/\[hasMore, loadingMore, loading, loadMore, moreFailed\]/);
  });

  it('offers a retry, and a fresh load clears the failure', () => {
    expect(page).toContain("t('loadMoreError')");
    expect(page).toMatch(/<Button onClick=\{loadMore\}>/);
    const initial = page.slice(page.indexOf('const loadInitial = useCallback'), page.indexOf('const loadMore = useCallback'));
    expect(initial).toContain('setMoreFailed(false)');
  });

  it('has the message in both languages', () => {
    for (const l of ['he', 'en']) {
      const m = JSON.parse(readFileSync(join(root, `messages/${l}.json`), 'utf8'));
      expect(typeof m.feed.loadMoreError).toBe('string');
    }
  });
});
