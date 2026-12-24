import type { Grid } from './grid';
import type { Field, LatLon } from './types';

/** 单位方向场。只看走向，不分正反。 */
export interface DirectionField {
  x: Field;
  y: Field;
}

/**
 * 追踪标量场 L 的零值线，亚格点精度。
 *
 * 特征线往往写成 L = 方向·梯度 = 0，而方向由特征向量给出时正反号任意，
 * 直接找变号会得到假线。传入 dir 后，每条格边先把两端方向调成同向再判断变号。
 */
export function zeroLines(g: Grid, L: Field, dir?: DirectionField): LatLon[][] {
  const { nx, ny, n } = g;
  // 边编号：[0,n) 为 (r,c)-(r,c+1)，[n,2n) 为 (r,c)-(r+1,c)
  const cross = new Float64Array(2 * n).fill(NaN);
  const test = (i: number, j: number): number => {
    const a = L[i];
    let b = L[j];
    if (a !== a || b !== b) return NaN;
    if (dir && dir.x[i] * dir.x[j] + dir.y[i] * dir.y[j] < 0) b = -b;
    if (a > 0 === b > 0) return NaN;
    const t = a / (a - b);
    return t === t ? t : 0.5;
  };
  for (let r = 0; r < ny; r++) {
    for (let c = 0; c < nx; c++) {
      const i = r * nx + c;
      if (c < nx - 1) cross[i] = test(i, i + 1);
      if (r < ny - 1) cross[n + i] = test(i, i + nx);
    }
  }

  const at = (e: number): LatLon => {
    const i = e < n ? e : e - n;
    const r = Math.floor(i / nx);
    const c = i % nx;
    return e < n ? [g.lats[r], g.lons[c] + cross[e] * g.dLon] : [g.lats[r] + cross[e] * g.dLat, g.lons[c]];
  };

  const nb = [new Int32Array(2 * n).fill(-1), new Int32Array(2 * n).fill(-1)];
  const link = (a: number, b: number) => {
    nb[nb[0][a] < 0 ? 0 : 1][a] = b;
    nb[nb[0][b] < 0 ? 0 : 1][b] = a;
  };
  const span = (a: number, b: number) => {
    const p = at(a);
    const q = at(b);
    return Math.hypot((p[0] - q[0]) / g.dLat, (p[1] - q[1]) / g.dLon);
  };
  const hit = [0, 0, 0, 0];
  for (let r = 0; r < ny - 1; r++) {
    for (let c = 0; c < nx - 1; c++) {
      const i = r * nx + c;
      const bottom = i;
      const top = i + nx;
      const left = n + i;
      const right = n + i + 1;
      let m = 0;
      if (cross[bottom] === cross[bottom]) hit[m++] = bottom;
      if (cross[right] === cross[right]) hit[m++] = right;
      if (cross[top] === cross[top]) hit[m++] = top;
      if (cross[left] === cross[left]) hit[m++] = left;
      if (m === 2) {
        link(hit[0], hit[1]);
      } else if (m === 4) {
        if (span(bottom, left) + span(top, right) <= span(bottom, right) + span(top, left)) {
          link(bottom, left);
          link(top, right);
        } else {
          link(bottom, right);
          link(top, left);
        }
      } else if (m === 3) {
        // 方向场奇点：连接最长的一对，舍弃多余交点
        let best: [number, number] = [hit[0], hit[1]];
        for (const pair of [[hit[0], hit[2]], [hit[1], hit[2]]] as [number, number][]) {
          if (span(...pair) > span(...best)) best = pair;
        }
        link(...best);
      }
    }
  }

  const seen = new Uint8Array(2 * n);
  const lines: LatLon[][] = [];
  const walk = (start: number, closed: boolean) => {
    const line: LatLon[] = [];
    let e = start;
    while (e >= 0 && !seen[e]) {
      seen[e] = 1;
      line.push(at(e));
      const a = nb[0][e];
      const b = nb[1][e];
      e = a >= 0 && !seen[a] ? a : b >= 0 && !seen[b] ? b : -1;
    }
    if (closed && line.length > 3) line.push(line[0]);
    if (line.length > 1) lines.push(line);
  };
  for (let e = 0; e < 2 * n; e++) if (!seen[e] && nb[0][e] >= 0 && nb[1][e] < 0) walk(e, false);
  for (let e = 0; e < 2 * n; e++) if (!seen[e] && nb[0][e] >= 0) walk(e, true);
  return lines;
}

/** 等值线（用于底图绘制）。 */
export function isolines(g: Grid, f: Field, level: number): LatLon[][] {
  const shifted = new Float64Array(g.n);
  for (let i = 0; i < g.n; i++) shifted[i] = f[i] - level;
  return zeroLines(g, shifted);
}
