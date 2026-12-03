# Task 248 — web gallery albums

**Q:** `/dashboard/photos/albums` is a new page next to the Drive photos page (`/dashboard/photos`). Should the photos page get an "אלבומים" switch at the top, or should albums replace its home once #289/#322 are in?
**Safe default (shipped):** a separate page, no link from the photos page yet, behind `native_photos` (the app's gallery flag, default off). Member-only through the #289 routes (`requireMember`); the viewer has no save/share, so the signed links are never opened in a tab.
