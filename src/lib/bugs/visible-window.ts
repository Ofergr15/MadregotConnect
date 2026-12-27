/**
 * Did the page stay on screen for the whole of a timed window? (R22 G2, "page > 5 s")
 *
 * The slow watch in ClientEventReporter files "slow:page:5s" when a screen is still on its
 * spinner five seconds after the route changed. It measured wall-clock time, so a load the
 * phone put in the background (the app switched away, the screen locked, iOS freezing the
 * PWA mid-request) came back to a spinner and was filed as a slow page: the time counted
 * was the person's time away, not the page's. A window that was hidden at any point is not
 * a measurement of the page, so it is not filed. Only the silent report reads this; the
 * on-screen notice at 8 s is unchanged.
 */
type VisibilityDoc = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;

export function watchVisibleWindow(doc: VisibilityDoc): { stayedVisible: () => boolean; stop: () => void } {
  let hidden = doc.visibilityState !== 'visible';
  const onChange = () => { if (doc.visibilityState !== 'visible') hidden = true; };
  doc.addEventListener('visibilitychange', onChange);
  return {
    stayedVisible: () => !hidden && doc.visibilityState === 'visible',
    stop: () => doc.removeEventListener('visibilitychange', onChange),
  };
}
