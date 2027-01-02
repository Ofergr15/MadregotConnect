#!/usr/bin/env python3
"""Builds src/lib/shelters/yarkon.json from the city's open GIS: the Yarkon's banks (layer 504) and the bridges over it
that can be walked (550). Water does not move: run by hand when a bridge is added. Usage: python3 scripts/build-yarkon.py"""
import json, math, os, urllib.request

B = 'https://gisn.tel-aviv.gov.il/arcgis/rest/services/IView2/MapServer'
OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'lib', 'shelters', 'yarkon.json')
# North of this line the water is the Yarkon; south of it the Ayalon runs between motorways.
SOUTH, NORTH, WEST, EAST = 32.094, 32.112, 34.768, 34.853
# The port's basin is in the same polygon as the river mouth. Nobody crosses it: with its edges in, a quay reads as the far bank.
PORT_NORTH, PORT_EAST = 32.0987, 34.7740
NOT_ON_FOOT = {211, 236}  # the two Ayalon motorway bridges, marked "cars and pedestrians" in the layer


def get(layer):
    q = 'query?where=1%3D1&outFields=*&returnGeometry=true&outSR=4326&geometryPrecision=6&f=json'
    return json.load(urllib.request.urlopen(f'{B}/{layer}/{q}', timeout=60))['features']


def metres(a, b):
    return math.hypot((a[0] - b[0]) * 94000, (a[1] - b[1]) * 110900)


def simplify(pts, tol):
    """Douglas-Peucker in metres."""
    if len(pts) < 3:
        return pts
    (ax, ay), (bx, by) = pts[0], pts[-1]
    dx, dy = (bx - ax) * 94000, (by - ay) * 110900
    n = math.hypot(dx, dy)
    best, at = 0, 0
    for i in range(1, len(pts) - 1):
        px, py = (pts[i][0] - ax) * 94000, (pts[i][1] - ay) * 110900
        d = abs(dx * py - dy * px) / n if n > 1 else math.hypot(px, py)
        if d > best:
            best, at = d, i
    return simplify(pts[:at + 1], tol)[:-1] + simplify(pts[at:], tol) if best > tol else [pts[0], pts[-1]]


def inside(p, ring):
    c = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > p[1]) != (y2 > p[1]) and p[0] < (x2 - x1) * (p[1] - y1) / (y2 - y1) + x1:
            c = not c
    return c


def without_port(line):
    """The line in pieces, without the stretches that lie in the port."""
    port = lambda p: p[0] < PORT_NORTH and p[1] < PORT_EAST
    out, run = [], [line[0]]
    for p, q in zip(line, line[1:]):
        if port(p) and port(q):
            out.append(run)
            run = [q]
        else:
            run.append(q)
    return [r for r in out + [run] if len(r) > 1]


water = [f for f in get(504) if f['attributes']['ms_mayim'] in (10, 11, 12)]
rings = [r for f in water for r in f['geometry']['rings']]
box = lambda p: SOUTH <= p[1] <= NORTH and WEST <= p[0] <= EAST
banks = []
for ring in rings:
    run = []
    for p in ring + [None]:
        if p and box(p):
            run.append(p)
        else:
            if len(run) > 1:
                banks += without_port([[round(y, 6), round(x, 6)] for x, y in simplify(run, 4)])
            run = []

bridges = []
for f in get(550):
    a = f['attributes']
    if 'הולכי רגל' not in (a['t_yeud'] or '') or a['id_gesher'] in NOT_ON_FOOT:
        continue
    for path in f['geometry']['paths']:
        pts = []
        for p, q in zip(path, path[1:]):
            k = max(1, int(metres(p, q) / 3))
            pts += [(p[0] + (q[0] - p[0]) * i / k, p[1] + (q[1] - p[1]) * i / k) for i in range(k + 1)]
        wet = [p for p in pts if box(p) and any(inside(p, r) for r in rings)]
        if wet:
            m = wet[len(wet) // 2]
            bridges.append([round(m[1], 6), round(m[0], 6)])
            break

json.dump({'banks': banks, 'bridges': bridges}, open(OUT, 'w'), separators=(',', ':'))
print(sum(map(len, banks)), 'bank points,', len(bridges), 'bridges,', os.path.getsize(OUT), 'bytes')
