import { zeroLines, type DirectionField } from './contour';
import { thetaSe, type WindStructure } from './diagnostics';
import { D2R, Grid, ddx, ddy, smooth } from './grid';
import type { FrontOptions } from './options';
import { distKm, lengthKm, median, offset, refine, smoothLine, smoothValues, tangent, type Vertex } from './polyline';
import { agreement, evidenceOf, linear, logOf, pick, root, scoreOf, type Candidate, type Standard, type Term } from './score';
import type { DetectedLine, Field, LatLon, PressureCenter } from './types';

const STEP = 30;
/** 地面低压与 500 hPa 低压中心相距不超过此值（km）时，视为已进入锢囚阶段。 */
const STACKED_KM = 260;

/** 判断锋线所用的资料。925 hPa 与地面资料可缺，缺项不参与评分。 */
export interface FrontFields {
  layers: { t: Field; rh: Field; pressure: number; wind: WindStructure }[];
  /** 10 m 风。 */
  surface?: WindStructure;
  mslp?: Field;
}

/**
 * 锋线评分表。权重由三套人工分析共同率定：中央气象台地面图、日本气象厅
 * 亚太地面图、美国 WPC 编码锋线。过程和检验结果见 docs/ALGORITHM.md。
 * 气温梯度、气压槽深度、深层厚度梯度、6 小时位移也试过，加入后没有提高，故未采用。
 */
export const FRONT_TERMS: Term[] = [
  { key: 'grad', label: 'θse 梯度（最强层）', unit: 'K/100km', weight: 0.78, ref: 4.2, f: logOf(0.8, 12) },
  { key: 'gradLow', label: 'θse 梯度（最低层）', unit: 'K/100km', weight: 0.77, ref: 3.7, f: logOf(0.8, 12) },
  { key: 'turn', label: '跨锋风向转折（最强层）', unit: '°', weight: 0.46, ref: 68.0, f: linear(0, 150, 60) },
  { key: 'vort', label: '低层气旋性涡度', unit: '10⁻⁵ s⁻¹', weight: 0.47, ref: 3.4, f: root(16) },
  { key: 'conv', label: '低层辐合（最强层）', unit: '10⁻⁵ s⁻¹', weight: 0.68, ref: 1.6, f: root(8) },
];

/** 各项证据都等于参考值时的对数几率、取舍门槛，以及评分到吻合概率的换算系数。 */
const FRONT_LEVELS: Record<Standard, { base: number; low: number; high: number; map: [number, number] }> = {
  'east-asia': { base: -1.74, low: -1.38, high: -1.18, map: [0.5, 1.2] },
  western: { base: 0.15, low: -0.85, high: -0.6, map: [0.85, 0.8] },
};

/** 锋线上一点的物理证据。 */
export interface FrontPoint {
  /** 指向暖侧的单位向量。 */
  n: [number, number];
  x: Record<string, number>;
  /** 近地面风的锋面法向分量（m/s），指向暖侧为正。 */
  speed: number;
  /** 位于锢囚气旋内，且满足锢囚段判据。 */
  occluded: boolean;
}

type FrontClass = 'cold-front' | 'warm-front' | 'stationary-front' | 'occluded-front';

/** 合并过短的分段，避免冷暖锋沿线频繁切换。 */
function segments(cls: FrontClass[], minPts: number): { kind: FrontClass; a: number; b: number }[] {
  const runs: { kind: FrontClass; a: number; b: number }[] = [];
  cls.forEach((kind, i) => {
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.b = i;
    else runs.push({ kind, a: i, b: i });
  });
  while (runs.length > 1) {
    let k = 0;
    for (let i = 1; i < runs.length; i++) if (runs[i].b - runs[i].a < runs[k].b - runs[k].a) k = i;
    if (runs[k].b - runs[k].a + 1 >= minPts) break;
    const prev = runs[k - 1];
    const next = runs[k + 1];
    const host = !prev ? next : !next ? prev : prev.b - prev.a >= next.b - next.a ? prev : next;
    host.a = Math.min(host.a, runs[k].a);
    host.b = Math.max(host.b, runs[k].b);
    runs.splice(k, 1);
    for (let i = runs.length - 1; i > 0; i--) {
      if (runs[i].kind === runs[i - 1].kind) {
        runs[i - 1].b = runs[i].b;
        runs.splice(i, 1);
      }
    }
  }
  return runs;
}

/** 逐层求梯度后再合成。直接平均 θse 会在某层入地处产生假梯度。 */
function blendGradient(g: Grid, layers: Float64Array[]): { x: Float64Array; y: Float64Array } {
  const x = new Float64Array(g.n);
  const y = new Float64Array(g.n);
  const count = new Uint8Array(g.n);
  for (const f of layers) {
    const fx = ddx(g, f);
    const fy = ddy(g, f);
    for (let i = 0; i < g.n; i++) {
      if (fx[i] !== fx[i] || fy[i] !== fy[i]) continue;
      x[i] += fx[i] * 1e5;
      y[i] += fy[i] * 1e5;
      count[i]++;
    }
  }
  for (let i = 0; i < g.n; i++) {
    x[i] = count[i] ? x[i] / count[i] : NaN;
    y[i] = count[i] ? y[i] / count[i] : NaN;
  }
  return { x, y };
}

/** 一个 θse 梯度场及其定位所需的导出量。 */
interface ZoneField {
  x: Float64Array;
  y: Float64Array;
  G: Float64Array;
  Gx: Float64Array;
  Gy: Float64Array;
  /** 梯度强度沿法线的方向导数，零值线即锋区中心。 */
  L: Float64Array;
  dir: DirectionField;
}

function zoneOf(g: Grid, th: { x: Float64Array; y: Float64Array }): ZoneField {
  const G = th.x.map((a, i) => Math.hypot(a, th.y[i]));
  const dir = { x: th.x.map((a, i) => a / Math.max(1e-6, G[i])), y: th.y.map((a, i) => a / Math.max(1e-6, G[i])) };
  const Gx = ddx(g, G);
  const Gy = ddy(g, G);
  return { ...th, G, Gx, Gy, dir, L: Gx.map((a, i) => dir.x[i] * a + dir.y[i] * Gy[i]) };
}

/**
 * 锋线。先宽后严：
 *
 * 1. 候选：850、925 hPa 及两层合成的 θse 梯度，沿法线方向的极大值连线（热力锋参数 TFP = 0），门槛很宽；
 * 2. 定位：向暖侧移到 TFP 最大处（Renard & Clarke 1965；Hewson 1998），再在其附近取
 *    10 m 气旋性涡度与气压槽最强处；
 * 3. 评分：热力、动力证据加权，只保留得分足够的段；
 * 4. 分类：按近地面锋面法向风分冷锋、暖锋、准静止锋；地面与 500 hPa 低压中心
 *    重合的气旋内，靠近中心的一段判为锢囚锋。
 */
export function frontCandidates(g: Grid, f: FrontFields, o: Pick<FrontOptions, 'smoothKm' | 'gradMin' | 'minLatitude'>, base: number, lows: PressureCenter[], upper: PressureCenter[]): Candidate<FrontPoint>[] {
  const thetas = f.layers.map((l) => smooth(g, Float64Array.from(l.t, (x, i) => thetaSe(x, l.rh[i], l.pressure)), o.smoothKm));
  const each = thetas.map((x) => zoneOf(g, blendGradient(g, [x])));
  // 锋面随高度倾斜，两层位置错开时合成场会削弱以至断开（梅雨锋常见），故各层单独再找一遍
  const zoneFields = thetas.length > 1 ? [zoneOf(g, blendGradient(g, thetas)), ...each] : each;
  const pres = f.mslp && smooth(g, f.mslp, 60);
  const warm = smooth(g, f.layers[0].t, o.smoothKm);
  const winds = f.layers.map((l) => l.wind);

  const normalIn = (q: ZoneField, p: LatLon): [number, number] => {
    const a = g.sample(q.x, ...p);
    const b = g.sample(q.y, ...p);
    const m = Math.hypot(a, b) || 1;
    return [a / m, b / m];
  };
  const along = (p: LatLon, n: [number, number], s: number): LatLon => offset(p, n[0] * s, n[1] * s);
  /** 沿法线一段内的最大值；全部缺测时为 NaN。 */
  const top = (field: Field, p: LatLon, n: [number, number], from: number, to: number) => {
    let best = NaN;
    for (let s = from; s <= to; s += 30) {
      const x = g.sample(field, ...along(p, n, s));
      if (x === x && !(x <= best)) best = x;
    }
    return best;
  };
  const vortNear = (p: LatLon, n: [number, number], from: number, to: number) => {
    const all = winds.map((w) => top(w.vort, p, n, from, to)).filter((x) => x === x);
    return all.length ? Math.max(...all) : NaN;
  };

  // 锢囚气旋趋于正压：地面与 500 hPa 低压中心基本重合
  const mature = lows.filter((c) => c.depth >= 4 && upper.some((x) => x.kind === 'low' && distKm([c.lat, c.lon], [x.lat, x.lon]) <= STACKED_KM));
  /** 锢囚段：锢囚气旋中心附近；或向外延伸但锋线暖侧气温又转冷（两侧都是冷空气）。 */
  const isOccluded = (p: LatLon, n: [number, number]) => {
    const d = Math.min(Infinity, ...mature.map((c) => distKm(p, [c.lat, c.lon])));
    if (d > 1000) return false;
    if (d <= 450) return true;
    let peak = -Infinity;
    let at = 0;
    for (let s = 0; s <= 300; s += 25) {
      const x = g.sample(warm, ...along(p, n, s));
      if (x > peak) {
        peak = x;
        at = s;
      }
    }
    for (let s = at; s <= at + 350; s += 25) if (peak - g.sample(warm, ...along(p, n, s)) >= 0.3) return true;
    return false;
  };

  const no = { ok: false, strong: false };
  const check = (q: ZoneField) => ({ p, t }: Vertex) => {
    const val = g.sample(q.G, ...p);
    if (Math.abs(p[0]) < o.minLatitude || !(val >= o.gradMin)) return no;
    const n = normalIn(q, p);
    if (Math.abs(n[0] * t[0] + n[1] * t[1]) > 0.75) return no;
    if (g.sample(q.G, ...along(p, n, 90)) > val || g.sample(q.G, ...along(p, n, -90)) > val) return no;
    const vort = vortNear(p, n, -90, 180);
    // 只有温度对比而没有气旋性切变的是海陆、地形差异，不是锋
    if (!(vort >= 0.5)) return no;
    const support = val / 3 + vort / 4;
    return { ok: support >= 0.7, strong: support >= 0.9 };
  };
  return zoneFields.flatMap((q) =>
    refine(zeroLines(g, q.L, q.dir), check(q), { stepKm: STEP, gapKm: 150, joinKm: 280, joinAngle: 50, smoothKm: 60, minLengthKm: 250, minStrongKm: 100, maxSinuosity: 2.4 }).map((zone) => {
      const ns = zone.map((p) => normalIn(q, p));
      const points = locate(q, zone, ns);
      const data = points.map((p, i) => measure(p, zone[i], ns[i]));
      return { points, data, score: data.map((d) => scoreOf(FRONT_TERMS, base, d.x)) };
    }),
  );

  /** 由锋区中心求地面锋线位置。 */
  function locate(q: ZoneField, zone: LatLon[], ns: [number, number][]): LatLon[] {
    const shift = zone.map((p, i) => {
      let best = -Infinity;
      let at = 60;
      let prev = Infinity;
      for (let s = 0; s <= 300; s += 20) {
        const at2 = along(p, ns[i], s);
        const here = g.sample(q.G, ...at2);
        if (!(here <= prev + 0.05)) break;
        prev = here;
        const tfp = -(ns[i][0] * g.sample(q.Gx, ...at2) + ns[i][1] * g.sample(q.Gy, ...at2));
        if (tfp > best) {
          best = tfp;
          at = s;
        }
      }
      return at;
    });
    const med = shift.map((_, i) => median(shift.slice(Math.max(0, i - 3), i + 4)));
    const base = smoothValues(med, 3).map((s) => Math.max(0, s));
    // 地面锋位于气压槽内、风向突变处：以两者强度加权，在 TFP 位置附近求重心
    const moved = base.map((s0, i) => {
      let sum = 0;
      let weight = 0;
      for (let s = s0 - 200; s <= s0 + 200; s += 25) {
        const c = along(zone[i], ns[i], s);
        const v = f.surface ? g.sample(f.surface.vort, ...c) : NaN;
        const d = pres ? g.sample(pres, ...along(c, ns[i], 120)) + g.sample(pres, ...along(c, ns[i], -120)) - 2 * g.sample(pres, ...c) : NaN;
        const w = Math.exp(((v === v ? v / 2 : 0) + (d === d ? d : 0)) * 3.5 - ((s - s0) / 130) ** 2);
        sum += w * s;
        weight += w;
      }
      return sum / weight;
    });
    const s = smoothValues(moved, 3);
    return smoothLine(zone.map((p, i) => along(p, ns[i], s[i])), 1.6);
  }

  function measure(p: LatLon, c: LatLon, n: [number, number]): FrontPoint {
    let sum = 0;
    let count = 0;
    for (const s of [-160, -80, 0, 60]) {
      const q = along(p, n, s);
      const a = g.sample(winds[0].u, ...q) * n[0] + g.sample(winds[0].v, ...q) * n[1];
      const b = f.surface ? g.sample(f.surface.u, ...q) * n[0] + g.sample(f.surface.v, ...q) * n[1] : a;
      const x = a === a ? 0.6 * b + 0.4 * a : b;
      if (x === x) {
        sum += x;
        count++;
      }
    }
    // 梅雨锋一类的锋近地面信号弱，风切变主要在 850 hPa，故取各低层中最强的一层
    const low = f.surface ? [f.surface, ...winds] : winds;
    let turn = NaN;
    let conv = NaN;
    for (const w of low) {
      const a = along(p, n, -170);
      const b = along(p, n, 170);
      const [u1, v1, u2, v2] = [g.sample(w.u, ...a), g.sample(w.v, ...a), g.sample(w.u, ...b), g.sample(w.v, ...b)];
      const angle = Math.acos(Math.max(-1, Math.min(1, (u1 * u2 + v1 * v2) / Math.max(1e-6, Math.hypot(u1, v1) * Math.hypot(u2, v2))))) / D2R;
      if (angle === angle && !(angle <= turn)) turn = angle;
      const c = top(w.conv, p, n, -90, 120);
      if (c === c && !(c <= conv)) conv = c;
    }
    const grads = each.map((x) => top(x.G, c, n, -90, 120)).filter((x) => x === x);
    return {
      n,
      x: { grad: grads.length ? Math.max(...grads) : NaN, gradLow: grads.length ? grads[grads.length - 1] : NaN, turn, vort: vortNear(p, n, -90, 120), conv },
      speed: count ? sum / count : NaN,
      occluded: isOccluded(p, n),
    };
  }
}

/** 锋线：从候选中按评分取舍、去重，再分类。 */
export function detectFronts(g: Grid, f: FrontFields, o: FrontOptions, standard: Standard, lows: PressureCenter[], upper: PressureCenter[]): DetectedLine[] {
  const level = FRONT_LEVELS[standard];
  const picked = pick(frontCandidates(g, f, o, level.base, lows, upper), { low: level.low - o.density, high: level.high - o.density, minLengthKm: o.minLengthKm, apartKm: 180 });
  const out: DetectedLine[] = [];
  for (const line of picked) {
    const speeds = smoothValues(line.data.map((d) => (d.speed === d.speed ? d.speed : 0)), 5);
    const cls = speeds.map<FrontClass>((s, i) => (line.data[i].occluded ? 'occluded-front' : s > o.coldSpeed ? 'cold-front' : s < -o.warmSpeed ? 'warm-front' : 'stationary-front'));
    for (const seg of segments(cls, Math.ceil(270 / STEP))) {
      // 相邻分段共用端点，图上不留缝
      const end = Math.min(line.points.length, seg.b + 2);
      const data = line.data.slice(seg.a, end);
      const score = line.score.slice(seg.a, end);
      const speed = median(speeds.slice(seg.a, end));
      const m = data[Math.floor(data.length / 2)].n;
      const flip = seg.kind === 'warm-front' || (seg.kind === 'occluded-front' && speed < 0);
      const points = facing(line.points.slice(seg.a, end), flip ? [-m[0], -m[1]] : m);
      const x = Object.fromEntries(FRONT_TERMS.map((t) => [t.key, median(data.map((d) => d.x[t.key]))]));
      out.push({
        id: '',
        kind: seg.kind,
        level: 'surface',
        points,
        lengthKm: lengthKm(points),
        confidence: agreement(score.reduce((a, b) => a + b, 0) / score.length, level.map),
        calibrated: true,
        subtype: `法向风 ${speed >= 0 ? '+' : '−'}${Math.abs(speed).toFixed(1)} m/s`,
        evidence: evidenceOf(FRONT_TERMS, x),
      });
    }
  }
  return out;
}

/** 锋面符号画在行进方向左侧：冷锋与准静止锋以暖侧为左，暖锋以冷侧为左。 */
function facing(points: LatLon[], side: [number, number]): LatLon[] {
  let dot = 0;
  for (let i = 0; i < points.length; i++) {
    const t = tangent(points, i);
    dot += -t[1] * side[0] + t[0] * side[1];
  }
  return dot >= 0 ? points : points.slice().reverse();
}
