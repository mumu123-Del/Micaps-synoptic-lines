import { zeroLines, type DirectionField } from './contour';
import { sideWinds, windStructure, type WindStructure } from './diagnostics';
import { D2R, GRAVITY, Grid, coriolis, ddx, ddy, hemisphere, smooth } from './grid';
import type { ConvergenceOptions, JetOptions, TroughOptions, WindLineOptions } from './options';
import { agreement, evidenceOf, linear, logOf, pick, root, scoreOf, type Candidate, type Term } from './score';
import { distKm, lengthKm, median, offset, refine, tangent, vectorKm, type Vertex } from './polyline';
import type { DetectedLine, Evidence, Field, LatLon, LevelKey, LineKind, PressureCenter } from './types';

const STEP = 30;
const no = { ok: false, strong: false };

export function evidence(key: string, label: string, value: number, unit: string, threshold: number, atMost = false): Evidence {
  return { key, label, value, unit, threshold, ...(atMost && { atMost }), pass: atMost ? value <= threshold : value >= threshold };
}

/** 隶属度：达到阈值为 0.5，达到两倍阈值（或降到零）为 1。 */
export function membership(e: Evidence): number {
  const m = e.value / (2 * e.threshold);
  return Math.max(0, Math.min(1, e.atMost ? 1 - m : m));
}

export function buildLine(
  kind: LineKind,
  level: LevelKey,
  points: LatLon[],
  list: Evidence[],
  weights: number[],
  subtype?: string,
): DetectedLine {
  let a = 0;
  let b = 0;
  list.forEach((e, i) => {
    if (e.value !== e.value) return;
    a += weights[i] * membership(e);
    b += weights[i];
  });
  return {
    id: '',
    kind,
    level,
    points,
    lengthKm: lengthKm(points),
    confidence: b ? a / b : 0,
    subtype,
    evidence: list.filter((e) => e.value === e.value),
  };
}

/** 沿线逐点取诊断量的中位数，对个别噪声点不敏感。 */
function along(line: LatLon[], fn: (v: Vertex) => number): number {
  return median(line.map((p, i) => fn({ p, t: tangent(line, i) })));
}

/** 让线的起点落在指定一端，绘制和导出时顺序稳定。 */
function orient(line: LatLon[], first: (a: LatLon, b: LatLon) => boolean): LatLon[] {
  return first(line[0], line[line.length - 1]) ? line : line.slice().reverse();
}

function troughSubtype(line: LatLon[], easterly: boolean, kind: 'trough' | 'ridge', level: LevelKey): string | undefined {
  const [e, n] = vectorKm(line[0], line[line.length - 1]);
  if (kind === 'ridge') return undefined;
  if (easterly) return '倒槽';
  const lat = median(line.map((p) => p[0]));
  const lon = median(line.map((p) => p[1]));
  if ((level === '500' || level === '700') && lat >= 12 && lat < 28 && lon >= 75 && lon <= 105) return '南支槽';
  return Math.abs(e) > 1.4 * Math.abs(n) ? '横槽' : undefined;
}

/** 地转曲率涡度 ζc = (g/f)·∂²Z/∂s²（1e-5 s⁻¹）、地转风速、流向，以及 ζc 沿流极值的定位场 L。 */
function curvatureOf(g: Grid, raw: Field, smoothKm: number, sign: number) {
  const z = smooth(g, raw, smoothKm);
  const zx = ddx(g, z);
  const zy = ddy(g, z);
  const zxx = ddx(g, zx);
  const zxy = ddy(g, zx);
  const zyy = ddy(g, zy);
  const curv = new Float64Array(g.n);
  const speed = new Float64Array(g.n);
  const sx = new Float64Array(g.n);
  const sy = new Float64Array(g.n);
  for (let r = 0, i = 0; r < g.ny; r++) {
    const gf = GRAVITY / coriolis(g.lats[r]);
    const s = hemisphere(g.lats[r]);
    for (let c = 0; c < g.nx; c++, i++) {
      const m2 = zx[i] * zx[i] + zy[i] * zy[i] + 1e-14;
      const m = Math.sqrt(m2);
      curv[i] = (sign * gf * (zxx[i] * zy[i] * zy[i] - 2 * zxy[i] * zx[i] * zy[i] + zyy[i] * zx[i] * zx[i]) * 1e5) / m2;
      speed[i] = gf * m;
      sx[i] = (-s * zy[i]) / m;
      sy[i] = (s * zx[i]) / m;
    }
  }
  const k = smooth(g, curv, smoothKm * 0.5);
  const kx = ddx(g, k);
  const ky = ddy(g, k);
  const L = new Float64Array(g.n);
  for (let i = 0; i < g.n; i++) L[i] = sx[i] * kx[i] + sy[i] * ky[i];
  const flow = { x: sx, y: sy };
  return { zx, zy, k, speed, flow, L };
}

/**
 * 槽线 / 脊线：等高线气旋性（反气旋性）曲率最大点的连线。
 *
 * 沿地转流方向 s，曲率涡度 ζc = (g/f)·∂²Z/∂s²；槽线满足 ∂ζc/∂s = 0 且 ζc 为极大。
 * 等价于“等高线切线方向上高度最低”的经典定义，但不需要先追踪等高线。
 */
export function detectTroughs(
  g: Grid,
  raw: { z: Field; u?: Field; v?: Field },
  level: LevelKey,
  kind: 'trough' | 'ridge',
  o: TroughOptions,
  centers: PressureCenter[],
): DetectedLine[] {
  const sign = kind === 'trough' ? 1 : -1;
  const { zx, zy, k, speed, flow, L } = curvatureOf(g, raw.z, o.smoothKm, sign);

  const flowAt = (p: LatLon): [number, number] => {
    const a = g.sample(zx, p[0], p[1]);
    const b = g.sample(zy, p[0], p[1]);
    const m = Math.hypot(a, b) || 1;
    const s = hemisphere(p[0]);
    return [(-s * b) / m, (s * a) / m];
  };
  const check = ({ p, t }: Vertex) => {
    const val = g.sample(k, p[0], p[1]);
    if (!(val >= o.curvWeak) || !(g.sample(speed, p[0], p[1]) >= o.minSpeed)) return no;
    const f = flowAt(p);
    // 槽线应横穿等高线，与气流夹角过小的不是槽线
    if (Math.abs(t[0] * f[0] + t[1] * f[1]) > 0.86) return no;
    const up = offset(p, -f[0] * 130, -f[1] * 130);
    const dn = offset(p, f[0] * 130, f[1] * 130);
    if (g.sample(k, up[0], up[1]) > val || g.sample(k, dn[0], dn[1]) > val) return no;
    return { ok: true, strong: val >= o.curvStrong };
  };
  const lines = refine(zeroLines(g, L, flow), check, {
    stepKm: STEP,
    gapKm: 130,
    joinKm: 260,
    joinAngle: 45,
    smoothKm: 80,
    minLengthKm: o.minLengthKm,
    minStrongKm: o.minLengthKm * 0.35,
    maxSinuosity: 1.45,
  });

  return lines.flatMap((found) => {
    let line = found;
    // 闭合低压（高压）附近地转风趋零，线会在中心外断开；方向一致时接回中心
    for (const end of ['start', 'finish'] as const) {
      const a = end === 'start' ? line.slice().reverse() : line;
      const tip = a[a.length - 1];
      const dir = tangent(a, a.length - 1, 5);
      const hit = centers
        .filter((c) => c.kind === (kind === 'trough' ? 'low' : 'high'))
        .map((c) => ({ c: [c.lat, c.lon] as LatLon, d: distKm(tip, [c.lat, c.lon]) }))
        .filter(({ c, d }) => {
          const [e, n] = vectorKm(tip, c);
          return d > 40 && d < 420 && (e * dir[0] + n * dir[1]) / d > 0.7;
        })
        .sort((x, y) => x.d - y.d)[0];
      if (hit) line = [...a, offset(tip, vectorKm(tip, hit.c)[0] / 2, vectorKm(tip, hit.c)[1] / 2), hit.c];
      else line = a;
      if (end === 'start') line = line.slice().reverse();
    }
    line = orient(line, (a, b) => (Math.abs(a[0] - b[0]) > 2 ? a[0] > b[0] : a[1] < b[1]));
    const dip = along(found, ({ p }) => {
      const f = flowAt(p);
      const a = offset(p, -f[0] * 250, -f[1] * 250);
      const b = offset(p, f[0] * 250, f[1] * 250);
      return sign * ((g.sample(raw.z, a[0], a[1]) + g.sample(raw.z, b[0], b[1])) / 2 - g.sample(raw.z, p[0], p[1]));
    });
    const list = [evidence('curvature', '地转曲率涡度', along(found, ({ p }) => g.sample(k, p[0], p[1])), '10⁻⁵ s⁻¹', o.curvWeak)];
    list.push(evidence('dip', kind === 'trough' ? '沿流高度低值幅度' : '沿流高度高值幅度', dip, 'gpm', 6));
    const { u, v } = raw;
    if (u && v) {
      const turn = along(found, ({ p }) => {
        const f = flowAt(p);
        const a = offset(p, -f[0] * 250, -f[1] * 250);
        const b = offset(p, f[0] * 250, f[1] * 250);
        const [ua, va, ub, vb] = [g.sample(u, a[0], a[1]), g.sample(v, a[0], a[1]), g.sample(u, b[0], b[1]), g.sample(v, b[0], b[1])];
        return (sign * hemisphere(p[0]) * Math.atan2(ua * vb - va * ub, ua * ub + va * vb)) / D2R;
      });
      // 高度场有槽而风场没有相应转折（多见于低纬）时不成立
      if (turn < 6) return [];
      list.push(evidence('turn', kind === 'trough' ? '前后风向气旋式转折' : '前后风向反气旋式转折', turn, '°', 15));
    }
    const easterly = along(found, ({ p }) => flowAt(p)[0]) < -0.3;
    return [buildLine(kind, level, line, list, [0.45, 0.3, 0.25], troughSubtype(line, easterly, kind, level))];
  });
}

function shearSubtype(g: Grid, w: WindStructure, line: LatLon[]): string {
  const mid = Math.floor(line.length / 2);
  const [e, n] = vectorKm(line[0], line[line.length - 1]);
  const vs = line.map((p, i) => {
    const s = sideWinds(g, w.u, w.v, p, tangent(line, i), 180);
    // 取偏北一侧（近南北向时取西侧）的风
    const t = tangent(line, mid, 6);
    const leftIsNorth = Math.abs(e) >= Math.abs(n) * 0.4 ? t[0] > 0 : t[1] > 0;
    const cold = leftIsNorth ? s.left : s.right;
    return cold[1] * hemisphere(p[0]);
  });
  const v = median(vs);
  return v <= -1.5 ? '冷式切变' : v >= 1.5 ? '暖式切变' : '准静止式切变';
}

/** 沿线穿线比的中位数，用于区分槽线与切变线。 */
export function throughFlow(g: Grid, w: WindStructure, line: LatLon[]): number {
  return along(line, ({ p, t }) => sideWinds(g, w.u, w.v, p, t, 180).through);
}

/** 辐合线：水平辐合沿跨线方向的极大值连线，两侧风向线内汇合。 */
export function detectConvergenceLines(g: Grid, w: WindStructure, level: LevelKey, o: ConvergenceOptions): DetectedLine[] {
  const cx = ddx(g, w.conv);
  const cy = ddy(g, w.conv);
  const L = new Float64Array(g.n);
  for (let i = 0; i < g.n; i++) L[i] = w.across.x[i] * cx[i] + w.across.y[i] * cy[i];
  const check = ({ p, t }: Vertex) => {
    const val = g.sample(w.conv, p[0], p[1]);
    if (!(val >= o.convWeak)) return no;
    const a = offset(p, -t[1] * 90, t[0] * 90);
    const b = offset(p, t[1] * 90, -t[0] * 90);
    if (g.sample(w.conv, a[0], a[1]) > val || g.sample(w.conv, b[0], b[1]) > val) return no;
    const side = sideWinds(g, w.u, w.v, p, t, 150);
    if (!(side.crossDiff >= o.minCrossDiff * 0.6)) return no;
    return { ok: true, strong: val >= o.convStrong && side.crossDiff >= o.minCrossDiff };
  };
  const lines = refine(zeroLines(g, L, w.across), check, {
    stepKm: STEP,
    gapKm: 100,
    joinKm: 200,
    joinAngle: 40,
    smoothKm: 55,
    minLengthKm: o.minLengthKm,
    minStrongKm: o.minLengthKm * 0.5,
    maxSinuosity: 1.45,
  });
  return lines.map((found) => {
    const line = orient(found, (a, b) => (Math.abs(a[1] - b[1]) > 1 ? a[1] < b[1] : a[0] > b[0]));
    const side = (key: 'crossDiff' | 'turn') => along(line, ({ p, t }) => sideWinds(g, w.u, w.v, p, t, 150)[key]);
    return buildLine(
      'convergence-line',
      level,
      line,
      [
        evidence('conv', '水平辐合', along(line, ({ p }) => g.sample(w.conv, p[0], p[1])), '10⁻⁵ s⁻¹', o.convWeak),
        evidence('cross', '两侧跨线风速差', side('crossDiff'), 'm/s', o.minCrossDiff),
      ],
      [0.55, 0.45],
      side('turn') < 30 ? '风速辐合' : '风向辐合',
    );
  });
}

/** 急流轴：垂直于气流方向上风速极大值的连线，走向与气流一致。 */
export function detectJets(g: Grid, raw: { u: Field; v: Field }, level: LevelKey, o: JetOptions): DetectedLine[] {
  const u = smooth(g, raw.u, o.smoothKm);
  const v = smooth(g, raw.v, o.smoothKm);
  const s = new Float64Array(g.n);
  const nx = new Float64Array(g.n);
  const ny = new Float64Array(g.n);
  for (let i = 0; i < g.n; i++) {
    s[i] = Math.hypot(u[i], v[i]);
    nx[i] = -v[i] / Math.max(0.1, s[i]);
    ny[i] = u[i] / Math.max(0.1, s[i]);
  }
  const sx = ddx(g, s);
  const sy = ddy(g, s);
  const L = new Float64Array(g.n);
  for (let i = 0; i < g.n; i++) L[i] = nx[i] * sx[i] + ny[i] * sy[i];
  const check = ({ p, t }: Vertex) => {
    const val = g.sample(s, p[0], p[1]);
    if (!(val >= o.minSpeed)) return no;
    const [a, b] = [g.sample(u, p[0], p[1]), g.sample(v, p[0], p[1])];
    if (Math.abs(a * t[0] + b * t[1]) / Math.hypot(a, b) < 0.8) return no;
    // 两侧 250 km 处风速须明显低于轴线，否则只是大片均匀的强风区
    const l = offset(p, -t[1] * 250, t[0] * 250);
    const r = offset(p, t[1] * 250, -t[0] * 250);
    if (!(Math.max(g.sample(s, l[0], l[1]), g.sample(s, r[0], r[1])) <= val - 1)) return no;
    return { ok: true, strong: val >= o.minSpeed * 1.15 };
  };
  const lines = refine(zeroLines(g, L, { x: nx, y: ny }), check, {
    stepKm: STEP,
    gapKm: 120,
    joinKm: 260,
    joinAngle: 30,
    smoothKm: 80,
    minLengthKm: o.minLengthKm,
    minStrongKm: o.minLengthKm * 0.4,
    maxSinuosity: 1.6,
  });
  return lines.map((found) => {
    const m = Math.floor(found.length / 2);
    const t = tangent(found, m);
    const dot = g.sample(u, ...found[m]) * t[0] + g.sample(v, ...found[m]) * t[1];
    const line = dot >= 0 ? found : found.slice().reverse();
    return buildLine('jet', level, line, [evidence('speed', '轴线风速', along(line, ({ p }) => g.sample(s, p[0], p[1])), 'm/s', o.minSpeed)], [1], level === '200' ? '高空急流' : '低空急流');
  });
}

/**
 * 槽线与切变线评分表，按中央气象台 500、700、850 hPa 人工分析率定。
 * 曾试过等高线曲率、沿流高度差等项，加入后区分度没有提高，故未采用。
 */
export const WIND_TERMS: Term[] = [
  { key: 'vort', label: '气旋性涡度', unit: '10⁻⁵ s⁻¹', weight: 0.41, ref: 3.2, f: root(14) },
  { key: 'turn', label: '两侧风向气旋式转折', unit: '°', weight: 0.28, ref: 60, f: linear(-60, 150, 45) },
  { key: 'jump', label: '两侧沿线风速差', unit: 'm/s', weight: 0.16, ref: 8.5, f: root(40) },
  { key: 'conv', label: '水平辐合', unit: '10⁻⁵ s⁻¹', weight: 0.30, ref: 0.35, f: root(8) },
  { key: 'extent', label: '系统长度', unit: 'km', weight: 0.36, ref: 800, f: (x) => logOf(250, 2000)(x) },
];

/** 925 hPa 没有人工分析可率定，沿用 850 hPa 的系数。 */
const WIND_LEVELS: Partial<Record<LevelKey, { base: number; low: number; map: [number, number] }>> = {
  '500': { base: -1.39, low: -1.4, map: [0.35, 0.67] },
  '700': { base: -0.77, low: -1.35, map: [0.35, 0.67] },
  '850': { base: -1.31, low: -1.2, map: [0.35, 0.67] },
  '925': { base: -1.31, low: -1.2, map: [0.35, 0.67] },
};

/** 青藏高原及周边，500 hPa 切变线只在此范围内单列。 */
const PLATEAU = [25, 40, 72, 105];

/** 涡度轴：涡度在曲率最大方向上的极大值连线。 */
function axisOf(g: Grid, q: Float64Array): { L: Float64Array; dir: DirectionField } {
  const qx = ddx(g, q);
  const qy = ddy(g, q);
  const xx = ddx(g, qx);
  const xy = ddy(g, qx);
  const yy = ddy(g, qy);
  const x = new Float64Array(g.n);
  const y = new Float64Array(g.n);
  const L = new Float64Array(g.n);
  for (let i = 0; i < g.n; i++) {
    const half = (xx[i] - yy[i]) / 2;
    const low = (xx[i] + yy[i]) / 2 - Math.hypot(half, xy[i]);
    const a = 0.5 * Math.atan2(2 * xy[i], xx[i] - yy[i]) + Math.PI / 2;
    x[i] = Math.cos(a);
    y[i] = Math.sin(a);
    L[i] = low < 0 ? x[i] * qx[i] + y[i] * qy[i] : NaN;
  }
  return { L, dir: { x, y } };
}

/**
 * 槽线与切变线。两者都是风场的气旋式转折带，合在一起找候选、统一评分，再按气流
 * 怎样过线区分：同向穿过为槽线，沿线相向为切变线。
 *
 * 候选有三路：地转曲率涡度沿流极大（高度场）、沿线风过零（切变轴）、涡度轴。
 */
export function detectWindLines(g: Grid, lev: { z?: Field; u: Field; v: Field }, level: LevelKey, o: WindLineOptions, centers: PressureCenter[]): DetectedLine[] {
  const rule = WIND_LEVELS[level];
  if (!rule) return [];
  const w = windStructure(g, lev.u, lev.v, 110);
  const vort = smooth(g, w.vort, 60);
  const shape = { stepKm: STEP, gapKm: 130, joinKm: 260, joinAngle: 45, smoothKm: 80, minLengthKm: 300, minStrongKm: 150, maxSinuosity: 1.6 };
  const found: LatLon[][] = [];

  if (lev.z) {
    const c = curvatureOf(g, lev.z, 160, 1);
    found.push(
      ...refine(zeroLines(g, c.L, c.flow), ({ p, t }) => {
        const val = g.sample(c.k, ...p);
        const f = [g.sample(c.flow.x, ...p), g.sample(c.flow.y, ...p)];
        const ok =
          val >= 0.9 &&
          g.sample(c.speed, ...p) >= 3 &&
          Math.abs(t[0] * f[0] + t[1] * f[1]) < 0.88 &&
          val >= g.sample(c.k, ...offset(p, f[0] * 130, f[1] * 130)) &&
          val >= g.sample(c.k, ...offset(p, -f[0] * 130, -f[1] * 130));
        return { ok, strong: ok && val > 1.3 };
      }, shape),
    );
  }
  for (const km of [80, 120]) {
    const s = windStructure(g, lev.u, lev.v, km);
    found.push(
      ...refine(zeroLines(g, s.along, s.across), ({ p, t }) => {
        const val = g.sample(s.shear, ...p);
        if (!(val >= 1.2)) return no;
        const side = sideWinds(g, s.u, s.v, p, t, 180);
        const ok = side.reversed && side.turn >= 30;
        return { ok, strong: ok && val > 2 };
      }, shape),
    );
  }
  if (level === '850' || level === '925') {
    for (const km of [120, 160]) {
      const q = smooth(g, windStructure(g, lev.u, lev.v, km).vort, 70);
      const axis = axisOf(g, q);
      found.push(
        ...refine(zeroLines(g, axis.L, axis.dir), ({ p, t }) => {
          const val = g.sample(q, ...p);
          const ok = val >= 1 && val >= g.sample(q, ...offset(p, -t[1] * 110, t[0] * 110)) && val >= g.sample(q, ...offset(p, t[1] * 110, -t[0] * 110));
          return { ok, strong: ok && val > 1.8 };
        }, shape),
      );
    }
  }

  const measure = (line: LatLon[]): Candidate<Record<string, number>> => {
    const extent = Math.min(2000, lengthKm(line));
    const data = line.map((p, i) => {
      const t = tangent(line, i, 3);
      const at = (d: number) => offset(p, -t[1] * d, t[0] * d);
      const top = (f: Field) => {
        let best = NaN;
        for (const d of [-90, -45, 0, 45, 90]) {
          const x = g.sample(f, ...at(d));
          if (x === x && !(x <= best)) best = x;
        }
        return best;
      };
      const wind = (d: number): [number, number] => [g.sample(w.u, ...at(d)), g.sample(w.v, ...at(d))];
      const l = wind(200);
      const r = wind(-200);
      const cross = (q: [number, number]) => q[1] * t[0] - q[0] * t[1];
      const [a, b] = cross(l) + cross(r) <= 0 ? [l, r] : [r, l];
      const turn = (hemisphere(p[0]) * Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])) / D2R;
      return { vort: top(vort), turn, jump: Math.abs(l[0] * t[0] + l[1] * t[1] - r[0] * t[0] - r[1] * t[1]), conv: Math.max(0, top(w.conv)), extent };
    });
    return { points: line, data, score: data.map((x) => scoreOf(WIND_TERMS, rule.base, x)) };
  };

  const near = windStructure(g, lev.u, lev.v, 80);
  return pick(found.map(measure), { low: rule.low - o.density, high: rule.low + 0.25 - o.density, minLengthKm: o.minLengthKm, apartKm: 180 }).map(({ points, data, mean }) => {
    const mid = points[points.length >> 1];
    const plateau = level === '500' && mid[0] >= PLATEAU[0] && mid[0] <= PLATEAU[1] && mid[1] >= PLATEAU[2] && mid[1] <= PLATEAU[3];
    const through = throughFlow(g, near, points) >= 0.6 || (level === '500' && !plateau);
    const x = Object.fromEntries(WIND_TERMS.map((t) => [t.key, median(data.map((d) => d[t.key]))]));
    x.extent = lengthKm(points);
    const base = { id: '', level, confidence: agreement(mean, rule.map), calibrated: level !== '925', evidence: evidenceOf(WIND_TERMS, x) };
    if (!through) {
      const line = orient(points, (a, b) => (Math.abs(a[1] - b[1]) > 1 ? a[1] < b[1] : a[0] > b[0]));
      return { ...base, kind: 'shear-line' as const, points: line, lengthKm: lengthKm(line), subtype: plateau ? '高原切变线' : shearSubtype(g, near, line) };
    }
    const line = orient(o.reachCenter ? reachCenter(points, centers) : points, (a, b) => (Math.abs(a[0] - b[0]) > 2 ? a[0] > b[0] : a[1] < b[1]));
    const easterly = median(points.map((p) => g.sample(near.u, ...p))) < -2;
    return { ...base, kind: 'trough' as const, points: line, lengthKm: lengthKm(line), subtype: troughSubtype(line, easterly, 'trough', level) };
  });
}

/** 槽线端点附近有低压中心且方向一致时，延伸到中心。 */
function reachCenter(points: LatLon[], centers: PressureCenter[]): LatLon[] {
  let line = points;
  for (let k = 0; k < 2; k++) {
    line = line.slice().reverse();
    const tip = line[line.length - 1];
    const dir = tangent(line, line.length - 1, 5);
    const hit = centers
      .filter((c) => c.kind === 'low')
      .map((c) => ({ c: [c.lat, c.lon] as LatLon, d: distKm(tip, [c.lat, c.lon]) }))
      .filter(({ c, d }) => {
        const [e, n] = vectorKm(tip, c);
        return d > 40 && d < 420 && (e * dir[0] + n * dir[1]) / d > 0.7;
      })
      .sort((x, y) => x.d - y.d)[0];
    if (hit) {
      const [e, n] = vectorKm(tip, hit.c);
      line = [...line, offset(tip, e / 2, n / 2), hit.c];
    }
  }
  return line;
}
