// 生成 src/lib/land.ts：Natural Earth 110m 陆地数据 → 裁切到工作台区域 → 抽稀 → 内嵌
// 数据来源：https://github.com/nvkelso/natural-earth-vector（public domain）
// 用法：node scripts/prepare-land.mjs [本地 geojson 路径或 URL]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC =
  process.argv[2] ??
  "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson";

// 与 src/lib/meteo.ts 中的绘图范围保持一致
const LON_MIN = 70, LON_MAX = 140, LAT_MIN = 15, LAT_MAX = 55;
const TOLERANCE = 0.07; // 抽稀容差（度）

const raw = /^https?:/.test(SRC)
  ? await fetch(SRC).then((r) => {
      if (!r.ok) throw new Error(`下载失败：HTTP ${r.status}`);
      return r.text();
    })
  : fs.readFileSync(SRC, "utf8");
const geo = JSON.parse(raw);

// Sutherland–Hodgman：把环裁切到经纬矩形内
function clipRing(ring) {
  const edges = [
    { inside: (p) => p[0] >= LON_MIN, cut: (a, b) => cut(a, b, 0, LON_MIN, true) },
    { inside: (p) => p[0] <= LON_MAX, cut: (a, b) => cut(a, b, 0, LON_MAX, false) },
    { inside: (p) => p[1] >= LAT_MIN, cut: (a, b) => cut(a, b, 1, LAT_MIN, true) },
    { inside: (p) => p[1] <= LAT_MAX, cut: (a, b) => cut(a, b, 1, LAT_MAX, false) },
  ];
  function cut(a, b, axis, value) {
    const t = (value - a[axis]) / (b[axis] - a[axis] || 1e-12);
    return axis === 0 ? [value, a[1] + (b[1] - a[1]) * t] : [a[0] + (b[0] - a[0]) * t, value];
  }
  let out = ring;
  for (const e of edges) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i], prev = input[(i + input.length - 1) % input.length];
      const ci = e.inside(cur), pi = e.inside(prev);
      if (ci) {
        if (!pi) out.push(e.cut(prev, cur));
        out.push(cur);
      } else if (pi) out.push(e.cut(prev, cur));
    }
    if (!out.length) break;
  }
  return out;
}

function area(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(s) / 2;
}

// Douglas–Peucker（对闭合环先找最远点，避免首尾相同时退化）
function simplify(ring, tol) {
  if (ring.length < 4) return ring;
  const sqTol = tol * tol;
  const sqSegDist = (p, a, b) => {
    let x = a[0], y = a[1], dx = b[0] - x, dy = b[1] - y;
    if (dx || dy) {
      const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) { x = b[0]; y = b[1]; } else if (t > 0) { x += dx * t; y += dy * t; }
    }
    dx = p[0] - x; dy = p[1] - y;
    return dx * dx + dy * dy;
  };
  const dp = (pts, first, last, keep) => {
    if (last <= first + 1) return;
    let maxD = 0, idx = -1;
    for (let i = first + 1; i < last; i++) {
      const d = sqSegDist(pts[i], pts[first], pts[last]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > sqTol) { keep[idx] = 1; dp(pts, first, idx, keep); dp(pts, idx, last, keep); }
  };
  const closed = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
  const pts = closed ? ring.slice(0, -1) : ring.slice();
  if (pts.length < 4) return closed ? [...pts, pts[0]] : pts;

  if (!closed) {
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    dp(pts, 0, pts.length - 1, keep);
    return pts.filter((_, i) => keep[i]);
  }

  // 闭合环：以最远点对把环切成两段，各自抽稀后再拼回
  let a = 0, b = 0, maxD = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (d > maxD) { maxD = d; a = i; }
  }
  maxD = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - pts[a][0]) ** 2 + (pts[i][1] - pts[a][1]) ** 2;
    if (d > maxD) { maxD = d; b = i; }
  }
  // 以 a 为起点绕环展开（末尾补回 a，闭合）
  const seq = [], orig = [];
  for (let j = 0; j < pts.length; j++) {
    const k = (a + j) % pts.length;
    seq.push(pts[k]); orig.push(k);
  }
  seq.push(pts[a]); orig.push(a);
  const p = orig.indexOf(b, 1); // b 在展开序列中的位置
  const keep = new Uint8Array(seq.length);
  keep[0] = keep[seq.length - 1] = 1;
  keep[p] = 1;
  dp(seq, 0, p, keep);
  dp(seq, p, seq.length - 1, keep);
  const out = [];
  for (let j = 0; j < seq.length - 1; j++) if (keep[j]) out.push(seq[j]);
  out.push(out[0]);
  return out;
}

const polys = [];
let before = 0, after = 0;
for (const f of geo.features) {
  const g = f.geometry;
  if (!g) continue;
  const list = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  for (const poly of list) {
    const outer = poly[0];
    before += outer.length;
    const clipped = clipRing(outer);
    if (clipped.length < 3 || area(clipped) < 0.01) continue;
    let simple = simplify(clipped, TOLERANCE);
    if (simple.length > 1 && simple[0][0] === simple[simple.length - 1][0] && simple[0][1] === simple[simple.length - 1][1]) {
      simple = simple.slice(0, -1);
    }
    // 四舍五入到 0.01° 并去掉重复点
    const ring = [];
    for (const [lon, lat] of simple) {
      const p = [Math.round(lon * 100) / 100, Math.round(lat * 100) / 100];
      const last = ring[ring.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) ring.push(p);
    }
    if (ring.length >= 3 && area(ring) > 0.002) {
      polys.push(ring);
      after += ring.length;
    }
  }
}

polys.sort((a, b) => area(b) - area(a));

const body = polys.map((r) => "  [" + r.map((p) => `[${p[0]},${p[1]}]`).join(",") + "],").join("\n");
const out = `// 本文件由 scripts/prepare-land.mjs 自动生成，请勿手工编辑。
// 数据：Natural Earth 1:110m land（public domain，naturalearthdata.com）
// 范围：${LON_MIN}–${LON_MAX}°E / ${LAT_MIN}–${LAT_MAX}°N，抽稀容差 ${TOLERANCE}°，共 ${polys.length} 个多边形 / ${after} 个顶点。
export const LAND_POLYGONS: [number, number][][] = [
${body}
];
`;
fs.mkdirSync(path.join(ROOT, "src/lib"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "src/lib/land.ts"), out, "utf8");
console.log(`land.ts: ${polys.length} polygons, ${before} → ${after} vertices, ${(out.length / 1024).toFixed(1)} KB`);
