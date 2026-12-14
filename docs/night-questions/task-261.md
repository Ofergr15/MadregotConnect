# Task 261 — server error grouping + "שגיאות השרת" page

1. **Who may open the page?** Today: admins and the super user (same as push health). Coaches see the "for staff" screen's API refusal. **Default:** admins only. Open to coaches = one line in `api/admin/errors/route.ts`.
2. **Retention.** `server_error_groups` keeps one row per error shape per day and is never purged. At ~50 shapes a day that is ~18K rows a year. **Default:** keep; add the table to the retention purge (#261's task-168 PR) at 90 days when it lands.
3. **Paste migration 397** only after this PR is deployed? Either order works: before 397 the grouper switches itself off on the first write and the page says "waiting for migration 397". **Default:** paste with the deploy.
4. **Free-text names.** The template replaces ids, numbers, emails, URLs, quoted text and Hebrew words. A Latin first+last name written straight into an error message (e.g. `` `sync failed for ${athlete.name}` ``) would survive as text. None found by grep today. **Default:** accept; the page is admin-only.
