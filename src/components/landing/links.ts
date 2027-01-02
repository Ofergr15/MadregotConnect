/**
 * Where the landing page's buttons go. /register reads `?onb=v2` (lib/install/v2), the joining
 * journey; `path` preselects the club or the academy. `track` tells the academy's two ways in
 * apart: today's sign-up ignores it, the redesigned one reads it.
 */
export const LINKS = {
  signIn: '/?signin=1',
  join: '/register?onb=v2',
  club: '/register?onb=v2&path=club',
  teams: '/register?onb=v2&path=academy&track=teams',
  online: '/register?onb=v2&path=academy&track=online',
  u21: '/u21',
  business: '/support',
  terms: '/terms',
  privacy: '/privacy',
} as const;
