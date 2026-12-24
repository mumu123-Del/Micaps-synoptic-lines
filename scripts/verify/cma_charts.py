"""从中央气象台公开天气图中提取预报员画的线，供 verify.ts 检验使用。

    python3 -m pip install numpy scipy pillow
    python3 scripts/verify/cma_charts.py [图片目录]

高空图（500、700、850 hPa）提取粗褐色的槽线、切变线；地面图提取锋面符号
（蓝色三角、红色半圆）的位置。图片取自中央气象台网站（近 5 天）和 Internet Archive，
只提取位置用于检验，不保存进仓库。给出图片目录时直接用已有图片，文件名如 L50_2026122300.jpg。

配准：兰勃特投影参数用图上国界、省界与底图边界对准求得，平均误差约 1.5 像素（4 km）。
"""
import concurrent.futures as cf
import json
import re
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from scipy.optimize import minimize

HERE = Path(__file__).resolve().parent
CACHE = Path(tempfile.gettempdir()) / 'synoptic-verify'
IMAGES = Path(sys.argv[1]) if len(sys.argv) > 1 else CACHE / 'cma'
CASES = json.loads((HERE / 'cases.json').read_text(encoding='utf-8'))
RAD = np.pi / 180
# 中央经线、比例、x0、y0、圆锥常数；对应 2373×1949 的图幅
LCC = np.array([105.1342, 3754.2802, 1261.9665, -1279.7917, 0.7274])
STANDARD = (2373, 1949)


def wanted():
    out = {('00', t) for part in CASES['cmaSurface'].values() for t in part}
    for level, parts in CASES['cmaUpper'].items():
        out |= {(level[:2], t) for part in parts.values() for t in part}
    return sorted(out)


def fetch(url, timeout=60, tries=3):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (chart verification)'})
            with urllib.request.urlopen(req, timeout=timeout) as res:
                return res.read()
        except Exception:
            time.sleep(2 * (k + 1))
    return b''


def download():
    IMAGES.mkdir(parents=True, exist_ok=True)
    todo = [k for k in wanted() if not (IMAGES / f'L{k[0]}_{k[1]}.jpg').exists()]
    index = {}

    def query(key):
        level, month = key
        url = ('https://web.archive.org/cdx/search/cdx?matchType=prefix&output=text&fl=timestamp,original,statuscode&limit=500'
               f'&url=image.nmc.cn/product/{month[:4]}/{month[4:]}/&filter=original:.*WESA_SFER_EGH_ACWP_L{level}_P9.*')
        for row in fetch(url).decode('utf-8', 'ignore').splitlines():
            part = row.split()
            hit = re.search(r'ACWP_L(\d\d)_P9_(\d{10})', part[1]) if len(part) == 3 and part[2] == '200' else None
            if hit and '/small/' not in part[1] and '/medium/' not in part[1]:
                index.setdefault(hit.groups(), f'https://web.archive.org/web/{part[0]}id_/{part[1]}')

    def save(key):
        level, t = key
        live = f'https://image.nmc.cn/product/{t[:4]}/{t[4:6]}/{t[6:8]}/WESA/SEVP_NMC_WESA_SFER_EGH_ACWP_L{level}_P9_{t}0000000.JPG'
        body = fetch(index.get(key, live), tries=2)
        if body[:2] == b'\xff\xd8' and len(body) > 80000:
            (IMAGES / f'L{level}_{t}.jpg').write_bytes(body)

    with cf.ThreadPoolExecutor(4) as pool:
        list(pool.map(query, sorted({(l, t[:6]) for l, t in todo})))
        list(pool.map(save, todo))
    print(f'图片 {len(list(IMAGES.glob("L*.jpg")))} 张')


def forward(p, la, lo):
    r = p[1] * np.tan((90 - la) * RAD / 2) ** p[4]
    a = p[4] * (lo - p[0]) * RAD
    return p[2] + r * np.sin(a), p[3] + r * np.cos(a)


def inverse(p, x, y):
    dx, dy = np.asarray(x) - p[2], np.asarray(y) - p[3]
    return 90 - 2 * np.arctan((np.hypot(dx, dy) / p[1]) ** (1 / p[4])) / RAD, p[0] + np.arctan2(dx, dy) / p[4] / RAD


def border_points():
    base = json.loads((HERE / '../../src/lib/chart/basemap.json').read_text())
    out = []
    for line in base['china'] + base['province']:
        q = np.array(line).reshape(-1, 2)
        for a, b in zip(q[:-1], q[1:]):
            m = max(1, int(np.hypot(*(b - a)) / 0.12))
            out += [a + (b - a) * t / m for t in range(m)]
    out = np.array(out)
    return out[(out[:, 1] > 17) & (out[:, 0] < 136)]


def align(rgb, border, known={}):
    """返回该图幅的投影参数；标准图幅直接用已知值，其余由边界对准求得。"""
    size = rgb.shape[1], rgb.shape[0]
    if size == STANDARD:
        return LCC
    if size in known:
        return known[size]
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    edge = (abs(r - g) < 14) & (r > 105) & (r < 165) & (r - b > 14) & (r - b < 60)
    far = np.minimum(ndi.distance_transform_edt(~edge), 60)

    def cost(q):
        x, y = forward(q, border[:, 1], border[:, 0])
        ok = (x > 60) & (x < size[0] - 60) & (y > 60) & (y < size[1] - 60)
        return np.where(ok, far[np.clip(y, 0, size[1] - 1).astype(int), np.clip(x, 0, size[0] - 1).astype(int)], 60).mean()

    def shifted(s, dx, dy):
        return LCC * [1, s, s, s, 1] + [0, 0, dx, dy, 0]

    q = min((shifted(s, dx, dy) for s in np.arange(0.94, 1.13, 0.015) for dx in range(-80, 161, 16) for dy in range(-80, 241, 16)), key=cost)
    unit = np.array([1, 60, 12, 30, 0.01])
    for _ in range(4):
        q = q + minimize(lambda z: cost(q + z * unit), np.zeros(5), method='Nelder-Mead', options={'maxiter': 600}).x * unit
    known[size] = q if cost(q) < 4 else None
    print(f'图幅 {size} 配准误差 {cost(q):.1f} 像素')
    return known[size]


def clear(mask, logo):
    """去掉图框外、台标和南海小图。"""
    h, w = mask.shape
    mask = mask.copy()
    mask[: int(0.045 * h)] = mask[int(0.955 * h):] = False
    mask[int(0.74 * h):, : int(0.165 * w)] = mask[: int(0.14 * h), int(logo * w):] = False
    return mask


def brown_lines(rgb, p):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    core = ndi.binary_erosion(clear((r > 70) & (r < 170) & (g < 55) & (b < 55) & (r - g > 45), 0.82), iterations=2)
    group, _ = ndi.label(ndi.binary_dilation(core, iterations=13))  # 与等值线相交处断开的小段归为一组
    span = {}
    for i, box in enumerate(ndi.find_objects(group), 1):
        y, x = np.nonzero((group[box] == i) & core[box])
        span[i] = np.hypot(np.ptp(y), np.ptp(x)) if len(y) else 0
    label, _ = ndi.label(ndi.binary_dilation(core, iterations=3))
    lines = []
    for i, box in enumerate(ndi.find_objects(label), 1):
        y, x = np.nonzero((label[box] == i) & core[box])
        if len(y) < 25:
            continue
        pts = np.c_[x + box[1].start, y + box[0].start].astype(float)
        if np.hypot(*np.ptp(pts, axis=0)) < 10 or span[group[int(pts[0, 1]), int(pts[0, 0])]] < 60:
            continue
        # 每 18 像素（约 50 km）取一点
        end = pts[np.argmax(((pts - pts.mean(0)) ** 2).sum(1))]
        left = np.ones(len(pts), bool)
        out = []
        for k in np.argsort(((pts - end) ** 2).sum(1)):
            if left[k]:
                d = ((pts - pts[k]) ** 2).sum(1)
                out.append(pts[d < 90].mean(0))
                left &= d > 324
        la, lo = inverse(p, *np.array(out).T)
        lines.append({'kind': 'trough', 'points': [[round(float(a), 2), round(float(o), 2)] for a, o in zip(la, lo)]})
    return lines


def front_symbols(rgb, p):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    disk = np.hypot(*np.mgrid[-4:5, -4:5]) <= 4.3
    found = []
    for color, mask in (('blue', (b > 150) & (r < 95) & (g < 95)), ('red', (r > 170) & (g < 85) & (b < 90))):
        mask = clear(mask, 0.8)
        mask[:, : int(0.032 * mask.shape[1])] = mask[:, int(0.97 * mask.shape[1]):] = False
        solid = ndi.binary_erosion(mask, disk)  # 只有实心的三角和半圆能留下，等压线和字母都会消失
        label, n = ndi.label(solid)
        for i, (y, x) in enumerate(ndi.center_of_mass(solid, label, range(1, n + 1)) if n else [], 1):
            if (label == i).sum() >= 3:
                la, lo = inverse(p, x, y)
                found.append((color, float(la), float(lo)))
    lines = []
    for color, la, lo in found:
        near = [c for c, a, o in found if 0 < np.hypot((a - la) * 111.2, (o - lo) * 111.2 * np.cos(la * RAD)) < 320]
        kind = 'stationary-front' if any(c != color for c in near) else 'cold-front' if color == 'blue' else 'warm-front'
        lines.append({'kind': kind, 'points': [[round(la, 2), round(lo, 2)]]})
    return lines


def main():
    if len(sys.argv) < 2:
        download()
    border = border_points()
    out = {'surface': {}, 'upper': {'500': {}, '700': {}, '850': {}}}
    for level, t in wanted():
        path = IMAGES / f'L{level}_{t}.jpg'
        if not path.exists():
            continue
        rgb = np.asarray(Image.open(path).convert('RGB')).astype(int)
        p = align(rgb, border)
        if p is None:
            continue
        if level == '00':
            out['surface'][t] = front_symbols(rgb, p)
        else:
            out['upper'][f'{level}0'][t] = brown_lines(rgb, p)
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / 'cma.json').write_text(json.dumps(out), encoding='utf-8')
    print('地面图', len(out['surface']), '张；高空图', {k: len(v) for k, v in out['upper'].items()})


main()
