/**
 * The pages a stranger reaches with no account: the landing page, login, the join
 * and register links, the academy's Instagram page and form, and /welcome — the
 * installed app's first open, where a new member signs in (onboarding v2) — and /privacy and
 * /support, the two URLs App Store Connect links to (an App Reviewer is never signed in),
 * and /terms.
 *
 * Shared by the two things that must behave differently there:
 *  - MaintenanceGate never covers them (see its header for why)
 *  - UpdatePrompt never updates on them — no "New version" sheet, no silent reload.
 *    Somebody filling in the academy form from an Instagram link is not using the
 *    app, and a reload after they come back from WhatsApp loses every field.
 */
export const PUBLIC_PATHS = ['/', '/login', '/auth', '/garmin-callback', '/join', '/register', '/academy', '/academy-register', '/u21', '/claim', '/pending-approval', '/welcome', '/privacy', '/support', '/terms', '/new-home'];

export const isPublicPath = (p: string) =>
  PUBLIC_PATHS.some((pub) => p === pub || p.startsWith(pub + '/'));
