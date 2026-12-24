import { D2R } from './grid';
import type { LatLon } from './types';

const R_KM = 6371.229;
const KM_PER_DEG = R_KM * D2R;

export function distKm(a: LatLon, b: LatLon): number {
  const dLat = (b[0] - a[0]) * D2R;
  const dLon = (b[1] - a[1]) * D2R;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * D2R) * Math.cos(b[0] * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 自某点向东 e、向北 n 平移（km）。 */
export function offset(p: LatLon, e: number, n: number): LatLon {
  return [p[0] + n / KM_PER_DEG, p[1] + e / (KM_PER_DEG * Math.max(0.05, Math.cos(p[0] * D2R)))];
}

/** a 指向 b 的局地向量（东、北，km）。 */
export function vectorKm(a: LatLon, b: LatLon): [number, number] {
  return [(b[1] - a[1]) * KM_PER_DEG * Math.cos(((a[0] + b[0]) / 2) * D2R), (b[0] - a[0]) * KM_PER_DEG];
}

function unit(v: [number, number]): [number, number] {
  const m = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / m, v[1] / m];
}

export function lengthKm(line: LatLon[]): number {
  let s = 0;
  for (let i = 1; i < line.length; i++) s += distKm(line[i - 1], line[i]);
  return s;
}

export function resample(line: LatLon[], stepKm: number): LatLon[] {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + distKm(line[i - 1], line[i]));
  const total = cum[cum.length - 1];
  if (!(total > 0)) return line.slice(0, 1);
  const n = Math.max(1, Math.round(total / stepKm));
  const out: LatLon[] = [];
  for (let i = 0, k = 0; i <= n; i++) {
    const s = (total * i) / n;
    while (k < line.length - 2 && cum[k + 1] < s) k++;
    const f = Math.min(1, (s - cum[k]) / (cum[k + 1] - cum[k] || 1));
    out.push([line[k][0] + (line[k + 1][0] - line[k][0]) * f, line[k][1] + (line[k + 1][1] - line[k][1]) * f]);
  }
  return out;
}

/** 沿线高斯平滑，两端用点反射延拓，端点保持不动。 */
export function smoothValues(vals: number[], sigma: number): number[] {
  const n = vals.length;
  if (n < 3 || !(sigma > 0)) return vals.slice();
  const half = Math.min(n - 1, Math.ceil(sigma * 2.6));
  const get = (i: number) => (i < 0 ? 2 * vals[0] - vals[-i] : i >= n ? 2 * vals[n - 1] - vals[2 * (n - 1) - i] : vals[i]);
  return vals.map((_, i) => {
    let a = 0;
    let b = 0;
    for (let k = -half; k <= half; k++) {
      const w = Math.exp((-0.5 * k * k) / (sigma * sigma));
      a += w * get(i + k);
      b += w;
    }
    return a / b;
  });
}

export function smoothLine(line: LatLon[], sigmaPts: number): LatLon[] {
  const la = smoothValues(line.map((p) => p[0]), sigmaPts);
  const lo = smoothValues(line.map((p) => p[1]), sigmaPts);
  return la.map((x, i) => [x, lo[i]]);
}

/** 第 i 点的单位切向（东、北）。 */
export function tangent(line: LatLon[], i: number, half = 2): [number, number] {
  return unit(vectorKm(line[Math.max(0, i - half)], line[Math.min(line.length - 1, i + half)]));
}

/** Douglas–Peucker 抽稀。 */
export function simplify(line: LatLon[], tolKm: number): LatLon[] {
  if (line.length < 3) return line.slice();
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ex, ey] = unit(vectorKm(line[a], line[b]));
    let worst = tolKm;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = vectorKm(line[a], line[i]);
      const d = Math.abs(x * ey - y * ex);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

/** a 中距 b 不超过 km 的点所占比例。 */
export function overlap(a: LatLon[], b: LatLon[], km: number): number {
  let hit = 0;
  for (const p of a) if (b.some((q) => Math.abs(p[0] - q[0]) * KM_PER_DEG <= km && distKm(p, q) <= km)) hit++;
  return a.length ? hit / a.length : 0;
}

function angleDeg(a: [number, number], b: [number, number]): number {
  return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) / D2R;
}

/** 首尾相近且走向一致的线段依次并接，总是先接代价最小的一对。 */
export function joinLines(input: LatLon[][], gapKm: number, maxAngle: number): LatLon[][] {
  const lines = input.map((l) => l.slice());
  for (;;) {
    let best: { cost: number; i: number; j: number; ri: boolean; rj: boolean } | null = null;
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        for (const ri of [false, true]) {
          for (const rj of [false, true]) {
            const p = ri ? lines[i][0] : lines[i][lines[i].length - 1];
            const q = rj ? lines[j][lines[j].length - 1] : lines[j][0];
            if (Math.abs(p[0] - q[0]) * KM_PER_DEG > gapKm) continue;
            const d = distKm(p, q);
            if (d > gapKm) continue;
            const a = ri ? lines[i].slice().reverse() : lines[i];
            const b = rj ? lines[j].slice().reverse() : lines[j];
            const ta = tangent(a, a.length - 1, 4);
            const tb = tangent(b, 0, 4);
            const turn = angleDeg(ta, tb);
            if (turn > maxAngle) continue;
            // 间隙较大时，连线方向也要与两端一致，避免把平行线错接
            if (d > 60) {
              const link = unit(vectorKm(p, q));
              if (angleDeg(ta, link) > maxAngle || angleDeg(link, tb) > maxAngle) continue;
            }
            const cost = d + turn * 2;
            if (!best || cost < best.cost) best = { cost, i, j, ri, rj };
          }
        }
      }
    }
    if (!best) return lines;
    const a = best.ri ? lines[best.i].reverse() : lines[best.i];
    const b = best.rj ? lines[best.j].reverse() : lines[best.j];
    lines.splice(best.j, 1);
    lines[best.i] = a.concat(b);
  }
}

export function median(vals: number[]): number {
  const s = vals.filter((x) => x === x).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface Vertex {
  p: LatLon;
  /** 单位切向（东、北）。 */
  t: [number, number];
}

export interface RefineOptions {
  stepKm: number;
  /** 判据短暂不满足时允许跨越的距离。 */
  gapKm: number;
  joinKm: number;
  joinAngle: number;
  smoothKm: number;
  minLengthKm: number;
  /** 达到强阈值的累计长度下限。 */
  minStrongKm: number;
  /** 弧长与端点直线距离之比的上限，剔除打卷的线。 */
  maxSinuosity: number;
}

/**
 * 候选零值线 → 成品线：重采样、逐点核验、滞后阈值（弱阈值保连续、
 * 强阈值保可信）、并接、平滑、长度与弯曲度筛选。
 */
export function refine(
  raw: LatLon[][],
  check: (v: Vertex) => { ok: boolean; strong: boolean },
  o: RefineOptions,
): LatLon[][] {
  const pieces: LatLon[][] = [];
  const gapPts = Math.round(o.gapKm / o.stepKm);
  for (const chain of raw) {
    if (lengthKm(chain) < o.stepKm * 2) continue;
    let line = smoothLine(resample(chain, o.stepKm), 1.4);
    if (line.length < 3) continue;
    let ok = line.map((p, i) => check({ p, t: tangent(line, i) }).ok);
    // 闭合线：把起点转到不满足处，避免一条线被起点切成两段
    if (distKm(line[0], line[line.length - 1]) < 1) {
      const k = ok.indexOf(false);
      if (k > 0) {
        line = [...line.slice(k), ...line.slice(1, k + 1)];
        ok = [...ok.slice(k), ...ok.slice(1, k + 1)];
      }
    }
    let start = -1;
    let last = -1;
    const flush = () => {
      if (start >= 0 && last - start >= 2) pieces.push(line.slice(start, last + 1));
      start = -1;
    };
    for (let i = 0; i < line.length; i++) {
      if (!ok[i]) continue;
      if (start >= 0 && i - last - 1 > gapPts) flush();
      if (start < 0) start = i;
      last = i;
    }
    flush();
  }
  const out: LatLon[][] = [];
  for (const joined of joinLines(pieces, o.joinKm, o.joinAngle)) {
    const line = smoothLine(resample(joined, o.stepKm), o.smoothKm / o.stepKm);
    const len = lengthKm(line);
    if (len < o.minLengthKm) continue;
    if (len > o.maxSinuosity * Math.max(1, distKm(line[0], line[line.length - 1]))) continue;
    const strong = line.filter((p, i) => check({ p, t: tangent(line, i) }).strong).length;
    if (strong * o.stepKm < o.minStrongKm) continue;
    out.push(line);
  }
  return out;
}
