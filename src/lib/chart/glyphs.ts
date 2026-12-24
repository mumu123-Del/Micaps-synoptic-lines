import type { LevelKey, LineKind } from '../synoptic/types';
import type { Point } from './projection';

/** 可直接用于 SVG <path> 或 Canvas Path2D 的图元。 */
export interface Shape {
  d: string;
  stroke?: string;
  width?: number;
  fill?: string;
}

const BROWN = '#8a4b12';
const RED = '#c4231f';
const COLD = '#1546c0';
const LEVEL_JET: Partial<Record<LevelKey, string>> = { '200': '#6d28d9', '500': COLD, '700': BROWN, '850': RED, '925': '#6b7280' };

/**
 * 分层配色依据 DB21/T 2487—2026《中尺度对流天气分析技术规范》：
 * 槽线棕色；700 hPa 切变线棕色、850 hPa 红色；925 hPa 辐合线灰色、地面黑色；急流按层分色。
 */
export function lineColor(kind: LineKind, level: LevelKey): string {
  switch (kind) {
    case 'cold-front':
    case 'stationary-front':
      return COLD;
    case 'warm-front':
      return WARM;
    case 'occluded-front':
      return '#7a1fa2';
    case 'shear-line':
      return level === '850' ? RED : level === '925' ? '#6b7280' : BROWN;
    case 'convergence-line':
      return level === 'surface' ? '#20282b' : level === '925' ? '#6b7280' : RED;
    case 'jet':
      return LEVEL_JET[level] ?? '#6d28d9';
    case 'ridge':
      return '#b4632a';
    default:
      return BROWN;
  }
}

const WARM = '#cf1f2e';

interface Sample {
  x: number;
  y: number;
  tx: number;
  ty: number;
}

const f = (x: number) => x.toFixed(1);

/** Catmull-Rom 加密后按弧长等距取样。 */
function sampleCurve(pts: Point[], step: number): Sample[] {
  const dense: Point[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 2));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const c = (a: number, b: number, d: number, e: number) =>
        0.5 * (2 * b + (d - a) * t + (2 * a - 5 * b + 4 * d - e) * t * t + (3 * b - a - 3 * d + e) * t * t * t);
      dense.push([c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  dense.push(pts[pts.length - 1]);
  const out: Sample[] = [];
  let need = 0;
  for (let i = 1; i < dense.length; i++) {
    const [ax, ay] = dense[i - 1];
    const [bx, by] = dense[i];
    const d = Math.hypot(bx - ax, by - ay);
    if (!d) continue;
    const tx = (bx - ax) / d;
    const ty = (by - ay) / d;
    while (need <= d) {
      out.push({ x: ax + tx * need, y: ay + ty * need, tx, ty });
      need += step;
    }
    need -= d;
  }
  return out;
}

function polyline(s: Sample[], off = 0): string {
  return s.map((p, i) => `${i ? 'L' : 'M'}${f(p.x + p.ty * off)} ${f(p.y - p.tx * off)}`).join('');
}

/**
 * 生成天气系统线的标准符号。屏幕坐标 y 向下，(ty, -tx) 为行进方向左侧，
 * 与识别算法输出的点序约定一致：冷锋三角在左侧（暖侧），暖锋半圆在左侧（冷侧）。
 */
export function lineShapes(kind: LineKind, level: LevelKey, pts: Point[], scale = 1): Shape[] {
  const color = lineColor(kind, level);
  if (pts.length < 2) return [];
  const step = 2;
  const s = sampleCurve(pts, step);
  if (s.length < 4) return [];
  const w = 2.4 * scale;
  const at = (d: number) => s[Math.min(s.length - 1, Math.round(d / step))];
  const total = (s.length - 1) * step;

  if (kind === 'trough') return [{ d: polyline(s), stroke: color, width: w * 1.15 }];

  if (kind === 'ridge') {
    const amp = 3.6 * scale;
    const half = 6 * scale;
    let d = '';
    for (let k = 0, x = 0; x <= total; x += half, k++) {
      const p = at(x);
      const o = k % 2 ? amp : -amp;
      d += `${k ? 'L' : 'M'}${f(p.x + p.ty * o)} ${f(p.y - p.tx * o)}`;
    }
    return [{ d, stroke: color, width: 1.7 * scale }];
  }

  if (kind === 'shear-line') {
    const gap = 2.7 * scale;
    return [
      { d: polyline(s, gap), stroke: color, width: 1.8 * scale },
      { d: polyline(s, -gap), stroke: color, width: 1.8 * scale },
    ];
  }

  if (kind === 'convergence-line') {
    // 带交叉标记的粗断线
    const unit = 24 * scale;
    const n = Math.max(1, Math.round(total / unit));
    const u = total / n;
    const c = 3.6 * scale;
    let dash = '';
    let mark = '';
    for (let k = 0; k < n; k++) {
      const a = Math.round((k * u + u * 0.22) / step);
      const b = Math.round((k * u + u * 0.78) / step);
      dash += polyline(s.slice(a, b + 1));
      if (k === 0) continue;
      const p = at(k * u);
      const [ax, ay] = [(p.tx + p.ty) * c * 0.72, (p.ty - p.tx) * c * 0.72];
      mark += `M${f(p.x - ax)} ${f(p.y - ay)}L${f(p.x + ax)} ${f(p.y + ay)}M${f(p.x + ay)} ${f(p.y - ax)}L${f(p.x - ay)} ${f(p.y + ax)}`;
    }
    return [
      { d: dash, stroke: color, width: w },
      { d: mark, stroke: color, width: 1.6 * scale },
    ];
  }

  if (kind === 'jet') {
    const e = s[s.length - 1];
    const a = 13 * scale;
    const b = 6 * scale;
    const head = `M${f(e.x + e.tx * a * 0.5)} ${f(e.y + e.ty * a * 0.5)}L${f(e.x - e.tx * a * 0.6 + e.ty * b)} ${f(e.y - e.ty * a * 0.6 - e.tx * b)}L${f(e.x - e.tx * a * 0.6 - e.ty * b)} ${f(e.y - e.ty * a * 0.6 + e.tx * b)}Z`;
    return [
      { d: polyline(s), stroke: color, width: 3 * scale },
      { d: head, fill: color },
    ];
  }

  // 锋线：实线加等距符号
  const out: Shape[] = [];
  const space = 27 * scale;
  const r = 5.6 * scale;
  const count = Math.max(1, Math.floor((total - r) / space));
  const start = (total - (count - 1) * space) / 2;
  const colorAt = (k: number) => (kind === 'stationary-front' && k % 2 ? WARM : color);
  if (kind === 'stationary-front') {
    const edge = (k: number) => Math.max(0, Math.min(total, start + (k - 0.5) * space));
    for (let k = 0; k < count; k++) {
      const a = k === 0 ? 0 : edge(k);
      const b = k === count - 1 ? total : edge(k + 1);
      out.push({ d: polyline(s.slice(Math.round(a / step), Math.round(b / step) + 1)), stroke: colorAt(k), width: w });
    }
  } else {
    out.push({ d: polyline(s), stroke: color, width: w });
  }
  for (let k = 0; k < count; k++) {
    const p = at(start + k * space);
    const round = kind === 'warm-front' || ((kind === 'occluded-front' || kind === 'stationary-front') && k % 2 === 1);
    // 准静止锋的半圆画在另一侧
    const side = kind === 'stationary-front' && round ? -1 : 1;
    const ax = f(p.x - p.tx * r);
    const ay = f(p.y - p.ty * r);
    const bx = f(p.x + p.tx * r);
    const by = f(p.y + p.ty * r);
    const d = round
      ? `M${ax} ${ay}A${f(r)} ${f(r)} 0 0 ${side > 0 ? 1 : 0} ${bx} ${by}Z`
      : `M${ax} ${ay}L${f(p.x + p.ty * r * 1.7 * side)} ${f(p.y - p.tx * r * 1.7 * side)}L${bx} ${by}Z`;
    out.push({ d, fill: colorAt(k) });
  }
  return out;
}

/** 风羽：半羽 2 m/s、全羽 4 m/s、风旗 20 m/s（国内标准）。u、v 为图面方向分量，北半球羽在左侧。 */
export function windBarb(x: number, y: number, dx: number, dy: number, speed: number, size: number, south = false): { line: string; flag: string } {
  let n = Math.round(speed / 2);
  if (n < 1) return { line: '', flag: '' };
  // 杆指向来风方向
  const [ux, uy] = [-dx, -dy];
  const h = south ? -1 : 1;
  const [px, py] = [-uy * h, ux * h];
  const barb = size * 0.42;
  const gap = size * 0.16;
  let line = `M${f(x)} ${f(y)}L${f(x + ux * size)} ${f(y + uy * size)}`;
  let flag = '';
  let at = size;
  const p = (a: number, b: number) => `${f(x + ux * a + px * b)} ${f(y + uy * a + py * b)}`;
  if (n === 1) at = size - gap;
  while (n >= 10) {
    flag += `M${p(at, 0)}L${p(at - gap * 0.3, barb)}L${p(at - gap * 1.5, 0)}Z`;
    at -= gap * 1.8;
    n -= 10;
  }
  while (n > 0) {
    const long = n >= 2 ? 1 : 0.5;
    line += `M${p(at, 0)}L${p(at + gap * 0.9 * long, barb * long)}`;
    at -= gap;
    n -= 2;
  }
  return { line, flag };
}

/** 热带气旋符号（北半球气旋式旋臂），以 evenodd 填充。 */
export function cycloneSymbol(x: number, y: number, r: number): string {
  const c = `M${f(x - r * 0.62)} ${f(y)}a${f(r * 0.62)} ${f(r * 0.62)} 0 1 0 ${f(r * 1.24)} 0a${f(r * 0.62)} ${f(r * 0.62)} 0 1 0 ${f(-r * 1.24)} 0Z`;
  const eye = `M${f(x - r * 0.26)} ${f(y)}a${f(r * 0.26)} ${f(r * 0.26)} 0 1 0 ${f(r * 0.52)} 0a${f(r * 0.26)} ${f(r * 0.26)} 0 1 0 ${f(-r * 0.52)} 0Z`;
  const arm = (s: number) =>
    `M${f(x + s * r * 0.62)} ${f(y)}Q${f(x + s * r * 0.66)} ${f(y - s * r * 0.95)} ${f(x - s * r * 0.25)} ${f(y - s * r * 1.35)}Q${f(x + s * r * 0.1)} ${f(y - s * r * 0.9)} ${f(x)} ${f(y - s * r * 0.61)}Z`;
  return c + eye + arm(1) + arm(-1);
}

/** 合并同色同宽的图元，减少 DOM 节点。 */
export function mergeShapes(shapes: Shape[]): Shape[] {
  const out = new Map<string, Shape>();
  for (const s of shapes) {
    const key = `${s.fill ?? ''}|${s.stroke ?? ''}|${s.width ?? ''}`;
    const hit = out.get(key);
    if (hit) hit.d += s.d;
    else out.set(key, { ...s });
  }
  return [...out.values()];
}
