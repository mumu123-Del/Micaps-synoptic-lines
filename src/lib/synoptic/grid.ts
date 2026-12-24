import type { Field } from './types';

export const EARTH_RADIUS = 6371229; // m，与 GFS 一致
export const GRAVITY = 9.80665;
export const OMEGA = 7.292e-5;
export const D2R = Math.PI / 180;

/** 等间距经纬网格，行自南向北、列自西向东。 */
export class Grid {
  readonly nx: number;
  readonly ny: number;
  readonly n: number;
  readonly dLat: number;
  readonly dLon: number;
  /** 经向格距（m）。 */
  readonly dy: number;
  /** 各行纬向格距（m）。 */
  readonly dx: Float64Array;

  constructor(
    readonly lats: number[],
    readonly lons: number[],
  ) {
    this.ny = lats.length;
    this.nx = lons.length;
    this.n = this.nx * this.ny;
    if (this.nx < 5 || this.ny < 5) throw new Error('网格过小：每个方向至少需要 5 个格点');
    this.dLat = (lats[this.ny - 1] - lats[0]) / (this.ny - 1);
    this.dLon = (lons[this.nx - 1] - lons[0]) / (this.nx - 1);
    if (!(this.dLat > 0) || !(this.dLon > 0)) throw new Error('经纬度须为升序，请先调用 normalizeInput');
    const even = (axis: number[], d: number) => axis.every((x, i) => i === 0 || Math.abs(x - axis[i - 1] - d) < d * 0.02 + 1e-6);
    if (!even(lats, this.dLat) || !even(lons, this.dLon)) throw new Error('仅支持等间距经纬网格');
    this.dy = EARTH_RADIUS * D2R * this.dLat;
    this.dx = Float64Array.from(lats, (la) => EARTH_RADIUS * D2R * this.dLon * Math.max(0.05, Math.cos(la * D2R)));
  }

  /** 双线性插值；越界或参与插值的格点缺测时返回 NaN。 */
  sample(f: Field, lat: number, lon: number): number {
    const y = (lat - this.lats[0]) / this.dLat;
    const x = (lon - this.lons[0]) / this.dLon;
    if (!(y >= 0 && x >= 0 && y <= this.ny - 1 && x <= this.nx - 1)) return NaN;
    const r = Math.min(this.ny - 2, Math.floor(y));
    const c = Math.min(this.nx - 2, Math.floor(x));
    const fy = y - r;
    const fx = x - c;
    const i = r * this.nx + c;
    return (f[i] * (1 - fx) + f[i + 1] * fx) * (1 - fy) + (f[i + this.nx] * (1 - fx) + f[i + this.nx + 1] * fx) * fy;
  }
}

function centered(a: number, m: number, b: number): number {
  if (a === a && b === b) return (b - a) / 2;
  if (m !== m) return NaN;
  if (b === b) return b - m;
  if (a === a) return m - a;
  return NaN;
}

/** 向东偏导（每米）。边界与缺测邻点改用单侧差分。 */
export function ddx(g: Grid, f: Field): Float64Array {
  const out = new Float64Array(g.n);
  for (let r = 0, i = 0; r < g.ny; r++) {
    const inv = 1 / g.dx[r];
    for (let c = 0; c < g.nx; c++, i++) {
      out[i] = centered(c > 0 ? f[i - 1] : NaN, f[i], c < g.nx - 1 ? f[i + 1] : NaN) * inv;
    }
  }
  return out;
}

/** 向北偏导（每米）。 */
export function ddy(g: Grid, f: Field): Float64Array {
  const out = new Float64Array(g.n);
  const inv = 1 / g.dy;
  for (let r = 0, i = 0; r < g.ny; r++) {
    for (let c = 0; c < g.nx; c++, i++) {
      out[i] = centered(r > 0 ? f[i - g.nx] : NaN, f[i], r < g.ny - 1 ? f[i + g.nx] : NaN) * inv;
    }
  }
  return out;
}

function kernel(sigma: number): Float64Array {
  const half = Math.max(1, Math.ceil(sigma * 2.6));
  return Float64Array.from({ length: half + 1 }, (_, k) => Math.exp((-0.5 * k * k) / (sigma * sigma)));
}

/**
 * 以公里为尺度的高斯平滑。平滑尺度按物理距离给定，所以同一组阈值
 * 可用于 0.25°–1° 的不同格距。缺测点不参与加权，且保持缺测。
 */
export function smooth(g: Grid, f: Field, sigmaKm: number): Float64Array {
  if (!(sigmaKm > 0)) return Float64Array.from(f);
  const num = new Float64Array(g.n);
  const den = new Float64Array(g.n);
  for (let r = 0; r < g.ny; r++) {
    const w = kernel(Math.max(0.3, (sigmaKm * 1000) / g.dx[r]));
    const base = r * g.nx;
    for (let c = 0; c < g.nx; c++) {
      let a = 0;
      let b = 0;
      const lo = Math.max(0, c - w.length + 1);
      const hi = Math.min(g.nx - 1, c + w.length - 1);
      for (let k = lo; k <= hi; k++) {
        const val = f[base + k];
        if (val !== val) continue;
        const wt = w[Math.abs(k - c)];
        a += wt * val;
        b += wt;
      }
      num[base + c] = a;
      den[base + c] = b;
    }
  }
  const w = kernel(Math.max(0.3, (sigmaKm * 1000) / g.dy));
  const out = new Float64Array(g.n);
  for (let r = 0; r < g.ny; r++) {
    const lo = Math.max(0, r - w.length + 1);
    const hi = Math.min(g.ny - 1, r + w.length - 1);
    for (let c = 0; c < g.nx; c++) {
      const i = r * g.nx + c;
      if (f[i] !== f[i]) {
        out[i] = NaN;
        continue;
      }
      let a = 0;
      let b = 0;
      for (let k = lo; k <= hi; k++) {
        const wt = w[Math.abs(k - r)];
        a += wt * num[k * g.nx + c];
        b += wt * den[k * g.nx + c];
      }
      out[i] = b > 0 ? a / b : NaN;
    }
  }
  return out;
}

/**
 * 沿经、纬两个方向各加密 k 倍（Catmull-Rom 三次插值）。
 * 1° 网格的中央差分跨度超过 200 km，会把锋区、切变线的梯度削弱三四成；
 * 先插值再求导，才能与细网格共用一组阈值。插值点邻近缺测时退回线性。
 */
export function upsample(ny: number, nx: number, f: Field, k: number): Float64Array {
  const pass = (src: Field, rows: number, cols: number, alongRow: boolean): Float64Array => {
    const outRows = alongRow ? rows : (rows - 1) * k + 1;
    const outCols = alongRow ? (cols - 1) * k + 1 : cols;
    const out = new Float64Array(outRows * outCols);
    const lines = alongRow ? rows : cols;
    const n = alongRow ? cols : rows;
    const at = (line: number, i: number) => (i < 0 || i >= n ? NaN : src[alongRow ? line * cols + i : i * cols + line]);
    for (let line = 0; line < lines; line++) {
      for (let j = 0; j <= (n - 1) * k; j++) {
        const i = Math.min(n - 2, Math.floor(j / k));
        const t = j / k - i;
        const b = at(line, i);
        const c = at(line, i + 1);
        let v: number;
        if (t === 0) v = b;
        else if (t === 1) v = c;
        else {
          const a = at(line, i - 1);
          const d = at(line, i + 2);
          const p0 = a === a ? a : 2 * b - c;
          const p3 = d === d ? d : 2 * c - b;
          v = 0.5 * (2 * b + (c - p0) * t + (2 * p0 - 5 * b + 4 * c - p3) * t * t + (3 * b - p0 - 3 * c + p3) * t * t * t);
        }
        out[alongRow ? line * outCols + j : j * outCols + line] = v;
      }
    }
    return out;
  };
  return pass(pass(f, ny, nx, true), ny, (nx - 1) * k + 1, false);
}

/** 科氏参数绝对值；低纬按 15° 取值，避免地转量发散。 */
export function coriolis(lat: number): number {
  return 2 * OMEGA * Math.sin(Math.max(15, Math.abs(lat)) * D2R);
}

/** 半球符号：气旋性涡度在两半球都换算为正值。 */
export function hemisphere(lat: number): number {
  return lat < 0 ? -1 : 1;
}
