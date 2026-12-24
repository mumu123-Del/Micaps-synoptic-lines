import { distKm, lengthKm } from './polyline';
import type { Evidence, LatLon } from './types';

/**
 * 画线标准。物理判据的权重各地通用，差别只在预报员画线的疏密：
 * east-asia 按中央气象台、日本气象厅率定，western 按美国 WPC 率定。
 */
export type Standard = 'east-asia' | 'western';

export interface Term {
  key: string;
  label: string;
  unit: string;
  weight: number;
  /** 参考值，取率定样本中“有人工线”与“无人工线”两组中位数之间。 */
  ref: number;
  /** 变换后与画线可能性（对数几率）近似成线性。 */
  f: (x: number) => number;
}

export const root = (max: number) => (x: number) => Math.sqrt(Math.max(0, Math.min(max, x)));
export const logOf = (min: number, max: number) => (x: number) => Math.log(Math.max(min, Math.min(max, x)));
export const linear = (min: number, max: number, unit: number) => (x: number) => Math.max(min, Math.min(max, x)) / unit;

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** 对数几率 = base + Σ 权重·(f(实测) − f(参考值))。缺测项按参考值计，不加分也不减分。 */
export function scoreOf(terms: Term[], base: number, x: Record<string, number>): number {
  let z = base;
  for (const t of terms) {
    const v = x[t.key];
    if (v === v && v !== undefined) z += t.weight * (t.f(v) - t.f(t.ref));
  }
  return z;
}

export function evidenceOf(terms: Term[], x: Record<string, number>): Evidence[] {
  return terms.flatMap((t) => {
    const value = x[t.key];
    return value === value && value !== undefined ? [{ key: t.key, label: t.label, value, unit: t.unit, threshold: t.ref, pass: value >= t.ref }] : [];
  });
}

export interface Candidate<T> {
  points: LatLon[];
  data: T[];
  /** 逐点对数几率。 */
  score: number[];
}

export interface PickRule {
  /** 滞后阈值（对数几率）：全线不低于 low，且至少一处达到 high。 */
  low: number;
  high: number;
  minLengthKm: number;
  /** 与更可信的线相距不足此值的部分舍去。 */
  apartKm: number;
}

/** 沿线平滑评分，截取得分足够的段，再按可信度依次去重。 */
export function pick<T>(items: Candidate<T>[], o: PickRule): (Candidate<T> & { mean: number })[] {
  const cut = (c: Candidate<T>, a: number, b: number): Candidate<T> => ({ points: c.points.slice(a, b + 1), data: c.data.slice(a, b + 1), score: c.score.slice(a, b + 1) });
  const pool: { c: Candidate<T>; mean: number; rank: number }[] = [];
  for (const it of items) {
    const n = it.points.length;
    const z = it.score.map((_, i) => {
      let a = 0;
      let b = 0;
      for (let k = Math.max(0, i - 11); k <= Math.min(n - 1, i + 11); k++) {
        const w = Math.exp(-0.5 * ((k - i) / 4) ** 2);
        a += w * it.score[k];
        b += w;
      }
      return a / b;
    });
    let start = -1;
    let last = -1;
    const flush = () => {
      if (start < 0) return;
      const c = cut({ ...it, score: z }, start, last);
      const km = lengthKm(c.points);
      if (Math.max(...c.score) >= o.high && km >= o.minLengthKm) {
        const mean = c.score.reduce((a, b) => a + b, 0) / c.score.length;
        pool.push({ c, mean, rank: sigmoid(mean) * Math.min(1.6, (km / 600) ** 0.35) });
      }
      start = -1;
    };
    for (let i = 0; i < n; i++) {
      if (!(z[i] >= o.low)) continue;
      if (start >= 0 && i - last > 4) flush();
      if (start < 0) start = i;
      last = i;
    }
    flush();
  }
  pool.sort((a, b) => b.rank - a.rank);
  const out: (Candidate<T> & { mean: number })[] = [];
  for (const { c } of pool) {
    const free = c.points.map((p) => !out.some((q) => q.points.some((r) => Math.abs(r[0] - p[0]) * 111 < o.apartKm && distKm(r, p) < o.apartKm)));
    let best: [number, number] = [0, -1];
    for (let i = 0; i < free.length; i++) {
      if (!free[i]) continue;
      let j = i;
      while (j + 1 < free.length && free[j + 1]) j++;
      if (j - i > best[1] - best[0]) best = [i, j];
      i = j;
    }
    const kept = cut(c, ...best);
    if (kept.points.length < 4 || lengthKm(kept.points) < o.minLengthKm) continue;
    out.push({ ...kept, mean: kept.score.reduce((a, b) => a + b, 0) / kept.score.length });
  }
  return out;
}

/** 评分换算为“250 km 内有人工分析线”的概率，系数由率定样本回归得到。 */
export function agreement(mean: number, [a, b]: [number, number]): number {
  return sigmoid(a + b * mean);
}
