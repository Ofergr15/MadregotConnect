/**
 * apple-app-site-association for universal links into the native app.
 *
 * Scoped ONLY to the paths the app handles (ios PushTap.swift → DeepLink + NotificationRoute):
 *  - /join/<token>                 member invite (src/app/join/[token])
 *  - /academy-register?i=<token>   academy invite (query key `i`, read in
 *                                  src/app/academy-register/page.tsx)
 *  - /feed?item=<feed item id>     one post / run in the feed (src/app/(app)/feed, the url every
 *                                  kudos / like / comment push carries) — only WITH the query key,
 *                                  so a bare /feed link stays in the browser
 *  - /feed?activity=<activity id>  one run by its activity id (the activity_synced push)
 *  - /dashboard/activities/<id>    the PWA's run page (src/app/(app)/dashboard/activities/[activityId])
 *  - /open?to=<path>               the staff-mail door (lib/open-in-app.ts: every approval / "waiting" mail
 *                                  button) — only WITH `to`; the app routes the target path (n3, 22.12)
 * No webcredentials, no other paths. The app also needs the Associated Domains
 * entitlement `applinks:www.madregot.app` (native side). The apex madregot.app
 * redirects to www, and Apple does not follow redirects for this file, so links on
 * the apex only open the app once the apex serves it directly.
 */
export const AASA_APP_ID = 'V7D6R3AB64.app.madregot.ios';

export const AASA = {
  applinks: {
    details: [
      {
        appIDs: [AASA_APP_ID],
        components: [
          { '/': '/join/*', comment: 'Member invite' },
          { '/': '/academy-register*', comment: 'Academy invite (?i=<token>)' },
          { '/': '/feed', '?': { item: '?*' }, comment: 'One feed item (?item=<id>)' },
          { '/': '/feed', '?': { activity: '?*' }, comment: 'One run by activity id (?activity=<id>)' },
          { '/': '/dashboard/activities/?*', comment: 'One run page (/dashboard/activities/<id>)' },
          { '/': '/open', '?': { to: '?*' }, comment: 'Staff mail door (?to=<path>)' },
        ],
      },
    ],
  },
} as const;
