# Race Pace — screenshots

Rendered from the engine in `src/lib/games/race-pace` (no edits), at 288×512 game pixels scaled up.

- `courses.png`: both courses, zone by zone.
- `fork.png`: Park Hayarkon at the fork (small loop, big loop, home), on each way, and the corner map.
- `valencia.png`: the Valencia Marathon route in order, start to the blue-carpet finish.
- `runners.png`, `runners-ingame.png`: the three runners to pick (club runner, Josel, Shalev), front and back.
- `kit.png`: the club singlet and the shoe; the stride, jump, slide and fall.
- `gameplay.mp4`, `givat-hamofaim.mp4`: play (a test autopilot steers; not part of the app).

## Courses

**Park Hayarkon** runs the club's own route at half its real distances: Gordon beach, north to the port, east
along the Yarkon into the park, then a fork. The lane you are in under the sign picks the way: left the small
loop, middle the big loop round Givat HaMofaim, right home (back to Gordon beach, sea on the right). A loop
brings you back to the same fork. The coast, river bank and both loops are traced from the club's runs there
(GPS route shape only); every scene is drawn in code. No map imagery or tiles are used.

**Valencia** follows the Valencia Marathon in order at one fifth of its length (8.44 km for 42.195 km):
City of Arts start, Cabanyal, Benimaclet, Blasco Ibañez, Av. del Port, the Turia, Ciutat Vella (Serranos),
Bioparc, Navarro Reverter and the blue carpet finish at sunset. Then the lap repeats.

## Choices on the start screen

- **Runner**: the club runner, Josel or Shalev, two club runners drawn from a club photo.
- **Pack**: 1, 2 or 3 reach 3:30, 3:40 or 3:45/km on the readout at top speed. The game is the same for all.
