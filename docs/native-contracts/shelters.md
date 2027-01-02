# Public shelters of Tel Aviv-Yafo

`GET /api/shelters`, any signed-in member. No parameters, and it must never get one: **the location stays on the phone**.
The button itself is behind `shelter_button` (off); the route answers either way.

```json
{
  "at": "2027-01-01T23:38:00.000Z",
  "source": "city",
  "shelters": [{ "id": "…", "name": "מקלט 421", "kind": "מקלט ציבורי", "address": "…", "lat": 32.0831, "lng": 34.7697, "opens": "auto", "hint": "" }]
}
```

- `opens`: `auto` opens by itself in an emergency, `always` is open 24 hours, `unknown`: the city does not say. Write "לא רשום אם פתוח", never "פתוח".
- `hint`: how to get in, the city's words. May be empty.
- `source` `saved`: the city did not answer, this is the last good copy; `at` is its time. Show `at` with the credit to the municipality.
- Places with closing hours, a manual door or for subscribers only are not in the list.
- The app carries `src/lib/shelters/snapshot.json` and `yarkon.json` in its bundle, and uses them when there is no answer.
- The rules for the nearest (river, street factor, 200 m in time, unknown costs 200 m) are `src/lib/shelters/nearest.ts`. Same numbers in the app.
- Google Maps: `https://www.google.com/maps/dir/?api=1&destination=LAT,LNG&travelmode=walking&dir_action=navigate`, without an origin.
- Outside Tel Aviv-Yafo (`inCity`, `border.json`) the city's list is not used. `googleKey` (absent when it is not set) lets **the phone** ask Google Places itself:
  rules in `src/lib/shelters/google.ts` (500 m, then 2 km; our own distance decides, never Google's order; names of shelters only; nothing is stored). The request carries
  `Referer: https://www.madregot.app/`, because the key is limited to our address. The screen says that the location goes to Google and credits "Google Maps". No key or no answer: Google Maps' search link.
