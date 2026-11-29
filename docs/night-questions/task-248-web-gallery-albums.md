# Task 183 — photo gallery albums

- **Which week should the gallery group by?** Default shipped: the *plan* week (Sunday–Saturday), because a photo folder is a club session and sessions are planned Sun–Sat. Not the activity week. Event albums take every folder dated inside the event's `[date, end_date]`. `GET /api/photos/albums?by=week|event` (keyset `cursor`) and `GET /api/photos/albums/photos?key=` (offset paging) use the existing signing (mirrored copy, else a signed Drive link), member-only. Open: Monday weeks instead, and should videos be in albums too (photos only for now)?
