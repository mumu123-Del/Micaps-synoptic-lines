"""生成 src/lib/chart/basemap.json。仅用标准库，需要联网。

海岸线：Natural Earth 1:50m（公有领域），经 world-atlas 分发。
中国国界、省界、南海断续线：阿里云 DataV.GeoAtlas。
不绘制其他国家的国界。
"""
import json
import math
from collections import defaultdict
from pathlib import Path
from urllib.request import urlopen

LAND = 'https://cdn.jsdelivr.net/npm/world-atlas@2/land-50m.json'
CHINA = 'https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json'
OUT = Path(__file__).resolve().parent.parent / 'src/lib/chart/basemap.json'


def fetch(url):
    with urlopen(url, timeout=60) as res:
        return json.load(res)


def simplify(pts, tol):
    if len(pts) < 3:
        return pts
    keep = {0, len(pts) - 1}
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = pts[a], pts[b]
        dx, dy = x2 - x1, y2 - y1
        norm = math.hypot(dx, dy)
        worst, at = tol, -1
        for i in range(a + 1, b):
            px, py = pts[i][0] - x1, pts[i][1] - y1
            d = abs(px * dy - py * dx) / norm if norm else math.hypot(px, py)
            if d > worst:
                worst, at = d, i
        if at > 0:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [pts[i] for i in sorted(keep)]


def flat(pts):
    return [round(v, 2) for p in pts for v in p]


def land_rings():
    topo = fetch(LAND)
    sx, sy = topo['transform']['scale']
    tx, ty = topo['transform']['translate']
    arcs = []
    for arc in topo['arcs']:
        x = y = 0
        line = []
        for dx, dy in arc:
            x += dx
            y += dy
            line.append((x * sx + tx, y * sy + ty))
        arcs.append(line)
    rings = []
    for geom in topo['objects']['land']['geometries']:
        for poly in geom['arcs']:
            for ring in poly:
                pts = []
                for k in ring:
                    seg = arcs[k] if k >= 0 else arcs[~k][::-1]
                    pts += seg[1:] if pts else seg
                rings.append(pts)
    return rings


def chain(edges):
    """把无序的边首尾相接成折线。"""
    nb = defaultdict(list)
    for a, b in edges:
        nb[a].append(b)
        nb[b].append(a)
    left = {tuple(sorted(e)) for e in edges}
    lines = []

    def walk(start):
        line = [start]
        while True:
            here = line[-1]
            step = next((q for q in nb[here] if tuple(sorted((here, q))) in left), None)
            if step is None:
                return line
            left.discard(tuple(sorted((here, step))))
            line.append(step)
            if len(nb[step]) != 2:
                return line

    for node in [p for p, q in nb.items() if len(q) != 2]:
        while any(tuple(sorted((node, q))) in left for q in nb[node]):
            lines.append(walk(node))
    while left:
        lines.append(walk(next(iter(left))[0]))
    return lines


def main():
    count = defaultdict(int)
    dashes = []
    for feat in fetch(CHINA)['features']:
        geom = feat['geometry']
        polys = geom['coordinates'] if geom['type'] == 'MultiPolygon' else [geom['coordinates']]
        for poly in polys:
            for ring in poly:
                pts = [(round(x, 3), round(y, 3)) for x, y in ring]
                if str(feat['properties'].get('adcode')).endswith('JD'):
                    dashes.append(flat(simplify(pts, 0.01)))
                    continue
                for a, b in zip(pts, pts[1:]):
                    if a != b:
                        count[tuple(sorted((a, b)))] += 1
    outer = [simplify(l, 0.02) for l in chain([e for e, n in count.items() if n == 1])]
    inner = [simplify(l, 0.03) for l in chain([e for e, n in count.items() if n > 1])]
    outer = [l for l in outer if max(abs(l[0][0] - p[0]) + abs(l[0][1] - p[1]) for p in l) > 0.12]

    near = {(round(x * 4 + i), round(y * 4 + j)) for l in outer for x, y in l for i in (-1, 0, 1) for j in (-1, 0, 1)}
    land, coast = [], []
    for ring in land_rings():
        if max(p[1] for p in ring) < -10:
            continue
        slim = simplify(ring, 0.04)
        if len(slim) < 4:
            continue
        land.append(flat(slim))
        run = []
        for p in slim + [None]:
            # 中国海岸改用 DataV 的线，避免两套数据重影；日界线与极点的接缝不画
            if p is None or (round(p[0] * 4), round(p[1] * 4)) in near or abs(p[0]) > 179.9 or p[1] < -89:
                if len(run) > 1:
                    coast.append(flat(run))
                run = []
            else:
                run.append(p)
    data = {'land': land, 'coast': coast, 'china': [flat(l) for l in outer], 'province': [flat(l) for l in inner], 'dashes': dashes}
    OUT.write_text(json.dumps(data, separators=(',', ':')), encoding='utf-8')
    print({k: (len(v), sum(map(len, v)) // 2) for k, v in data.items()}, OUT.stat().st_size, 'bytes')


main()
