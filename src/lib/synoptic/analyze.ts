import { detectConvergenceLines, detectJets, detectTroughs, detectWindLines } from './detectors';
import { findCenters, findTropicalCyclones, windStructure, type WindStructure } from './diagnostics';
import { detectFronts } from './fronts';
import { Grid, upsample } from './grid';
import { DEFAULT_OPTIONS, type AnalysisOptions } from './options';
import type { Standard } from './score';
import { distKm, lengthKm, overlap } from './polyline';
import type { AnalysisInput, AnalysisResult, DetectedLine, Field, LatLon, LevelFields, LevelKey, LineKind, PressureCenter } from './types';

export interface Bounds {
  south: number;
  north: number;
  west: number;
  east: number;
}

export interface AnalyzeConfig {
  options?: AnalysisOptions;
  levels?: LevelKey[];
  kinds?: LineKind[];
  /** 画线标准，缺省按区域判断。 */
  standard?: Standard;
  /** 只保留落在此范围内的线段。分析域宜比显示域外扩数个格距。 */
  clip?: Bounds;
}

/** 将纬度降序（北→南）等排列整理为升序，并校验尺寸。 */
export function normalizeInput(input: AnalysisInput): AnalysisInput {
  const { lats, lons } = input;
  const ny = lats.length;
  const nx = lons.length;
  const flipY = ny > 1 && lats[0] > lats[ny - 1];
  const flipX = nx > 1 && lons[0] > lons[nx - 1];
  const fix = (f: Field | undefined, name: string): Field | undefined => {
    if (!f) return undefined;
    if (f.length !== nx * ny) throw new Error(`${name} 的数据量 ${f.length} 与网格 ${ny}×${nx} 不符`);
    if (!flipX && !flipY) return f;
    const out = new Float64Array(nx * ny);
    for (let r = 0; r < ny; r++) {
      for (let c = 0; c < nx; c++) out[r * nx + c] = f[(flipY ? ny - 1 - r : r) * nx + (flipX ? nx - 1 - c : c)];
    }
    return out;
  };
  const levels: AnalysisInput['levels'] = {};
  for (const [key, lev] of Object.entries(input.levels) as [LevelKey, LevelFields][]) {
    levels[key] = {
      z: fix(lev.z, `${key} 高度/气压`),
      t: fix(lev.t, `${key} 气温`),
      rh: fix(lev.rh, `${key} 相对湿度`),
      u: fix(lev.u, `${key} 纬向风`),
      v: fix(lev.v, `${key} 经向风`),
    };
  }
  return {
    lats: flipY ? lats.slice().reverse() : lats,
    lons: flipX ? lons.slice().reverse() : lons,
    levels,
    surfacePressure: fix(input.surfacePressure, '地面气压'),
  };
}

/** 粗于约 0.6° 的资料先加密，见 upsample。 */
function refineInput(input: AnalysisInput): AnalysisInput {
  const { lats, lons } = input;
  const ny = lats.length;
  const nx = lons.length;
  const k = Math.ceil(Math.max(lats[1] - lats[0], lons[1] - lons[0]) / 0.6 - 1e-6);
  if (k <= 1) return input;
  const axis = (a: number[]) => Array.from({ length: (a.length - 1) * k + 1 }, (_, i) => a[0] + ((a[a.length - 1] - a[0]) * i) / ((a.length - 1) * k));
  const fine = (f?: Field) => f && upsample(ny, nx, f, k);
  const levels: AnalysisInput['levels'] = {};
  for (const [key, l] of Object.entries(input.levels) as [LevelKey, LevelFields][]) {
    levels[key] = { z: fine(l.z), t: fine(l.t), rh: fine(l.rh), u: fine(l.u), v: fine(l.v) };
  }
  return { lats: axis(lats), lons: axis(lons), levels, surfacePressure: fine(input.surfacePressure) };
}

/** 等压面低于地面的格点没有实际资料，置为缺测。margin 为要求高出地面的气压差，绘图用默认值。 */
export function maskUnderground(f: Field | undefined, level: LevelKey, ps: Field | undefined, margin = 8): Field | undefined {
  if (!f || !ps || level === 'surface') return f;
  const limit = Number(level) + margin;
  const out = Float64Array.from(f);
  for (let i = 0; i < out.length; i++) if (!(ps[i] >= limit)) out[i] = NaN;
  return out;
}

/** 可用的最大格距（度）。 */
const MAX_SPACING = 1.5;

/**
 * 识别时允许等压面低于地面的幅度（hPa，约 300 m）。这个范围内模式的外推值仍能反映
 * 边界层状况；若一律屏蔽，会漏掉蒙古高原、黄土高原、云贵一带的锋和切变线。
 */
const ANALYSIS_MARGIN = -35;

/** 未经人工分析率定的线（辐合线），达标程度低于此值不画。 */
const MIN_MEMBERSHIP = 0.6;

/** 按分析域中心选择画线标准：东亚用中央气象台、日本气象厅的疏密，其余用 WPC 的。 */
export function standardFor(g: Grid): Standard {
  const lon = (((g.lons[0] + g.lons[g.nx - 1]) / 2 + 540) % 360) - 180;
  const lat = (g.lats[0] + g.lats[g.ny - 1]) / 2;
  return lat > 0 && lon >= 60 && lon <= 180 ? 'east-asia' : 'western';
}

const CENTER_RULES: Partial<Record<LevelKey, [sigma: number, radius: number, depth: number]>> = {
  '500': [90, 420, 12],
  '700': [90, 400, 9],
  '850': [90, 400, 9],
  surface: [90, 400, 1.2],
};

/** 近乎重合的线只留可信度高、较长的一条。 */
function dropDuplicates(lines: DetectedLine[], km: number): DetectedLine[] {
  const kept: DetectedLine[] = [];
  for (const line of lines.slice().sort((a, b) => b.confidence * b.lengthKm - a.confidence * a.lengthKm)) {
    if (!kept.some((k) => overlap(line.points, k.points, km) > 0.6)) kept.push(line);
  }
  return kept;
}

/** 保留满足条件的最长一段；不足 300 km 则舍去。 */
function keepWhere(line: DetectedLine, test: (p: LatLon) => boolean): DetectedLine[] {
  const inside = line.points.map(test);
  if (inside.every(Boolean)) return [line];
  let best: [number, number] = [0, -1];
  for (let i = 0; i < inside.length; i++) {
    if (!inside[i]) continue;
    let j = i;
    while (j + 1 < inside.length && inside[j + 1]) j++;
    if (j - i > best[1] - best[0]) best = [i, j];
    i = j;
  }
  const points = line.points.slice(best[0], best[1] + 1);
  const km = lengthKm(points);
  return km >= 300 ? [{ ...line, points, lengthKm: km }] : [];
}

/** 校验网格，不合要求时抛出可直接展示给用户的说明。 */
export function checkGrid({ lats, lons }: Pick<AnalysisInput, 'lats' | 'lons'>): Grid {
  const g = new Grid(lats, lons);
  if (g.dLat > MAX_SPACING || g.dLon > MAX_SPACING) {
    throw new Error(`格距 ${g.dLat.toFixed(2)}°×${g.dLon.toFixed(2)}° 过粗，无法分辨锋区和切变线。请使用不大于 ${MAX_SPACING}° 的资料，建议 0.25°–1°`);
  }
  return g;
}

/** 对一个时次做完整分析。纯函数，浏览器、Node 和测试共用。 */
export function analyze(rawInput: AnalysisInput, config: AnalyzeConfig = {}): AnalysisResult {
  const tidy = normalizeInput(rawInput);
  checkGrid(tidy);
  const input = refineInput(tidy);
  const o = config.options ?? DEFAULT_OPTIONS;
  const g = new Grid(input.lats, input.lons);
  const wants = (k: LineKind) => !config.kinds || config.kinds.includes(k);
  const levels = (Object.keys(input.levels) as LevelKey[]).filter((k) => !config.levels || config.levels.includes(k));
  const masked = (key: LevelKey): LevelFields => {
    const lev = input.levels[key] ?? {};
    const m = (f?: Field) => maskUnderground(f, key, input.surfacePressure, ANALYSIS_MARGIN);
    return { z: m(lev.z), t: m(lev.t), rh: m(lev.rh), u: m(lev.u), v: m(lev.v) };
  };

  const low = masked('850');
  const mid = masked('500');
  const tropical = low.z && low.u && low.v && mid.t ? findTropicalCyclones(g, { z: low.z, u: low.u, v: low.v }, { t: mid.t }) : [];
  const isTropical = (c: PressureCenter) => tropical.some((t) => distKm([c.lat, c.lon], [t.lat, t.lon]) < 250);

  const centers: Partial<Record<LevelKey, PressureCenter[]>> = {};
  let lines: DetectedLine[] = [];
  for (const key of levels) {
    const lev = masked(key);
    const rule = CENTER_RULES[key];
    if (lev.z && rule) centers[key] = findCenters(g, lev.z, ...rule).filter((c) => !isTropical(c));

    if (lev.z && o.ridge[key] && wants('ridge')) {
      lines.push(...detectTroughs(g, { z: lev.z, u: lev.u, v: lev.v }, key, 'ridge', o.ridge[key]!, centers[key] ?? []));
    }
    if (lev.u && lev.v) {
      const wind = o.wind[key] ? detectWindLines(g, { z: lev.z, u: lev.u, v: lev.v }, key, o.wind[key]!, centers[key] ?? []) : [];
      lines.push(...wind.filter((l) => wants(l.kind)));
      if (o.convergence[key] && wants('convergence-line')) {
        const conv = dropDuplicates(detectConvergenceLines(g, windStructure(g, lev.u, lev.v, o.convergence[key]!.smoothKm), key, o.convergence[key]!), 120);
        // 槽线、切变线本身就是辐合带，重合的不再重复画
        const drawn = wind.flatMap((l) => l.points);
        lines.push(...conv.filter((c) => c.confidence >= MIN_MEMBERSHIP && overlap(c.points, drawn, 150) < 0.5));
      }
      if (o.jet[key] && wants('jet')) lines.push(...dropDuplicates(detectJets(g, { u: lev.u, v: lev.v }, key, o.jet[key]!), 150));
    }
  }

  const frontKinds: LineKind[] = ['cold-front', 'warm-front', 'stationary-front', 'occluded-front'];
  if ((!config.levels || config.levels.includes('surface')) && frontKinds.some(wants)) {
    const layers = (['850', '925'] as const).flatMap((key) => {
      if (o.front.level !== 'both' && o.front.level !== key) return [];
      const l = masked(key);
      return l.t && l.rh && l.u && l.v ? [{ t: l.t, rh: l.rh, pressure: Number(key), wind: windStructure(g, l.u, l.v, 80) }] : [];
    });
    if (layers.length) {
      const sfc = input.levels.surface;
      const lows = (centers.surface ?? (sfc?.z ? findCenters(g, sfc.z, ...CENTER_RULES.surface!) : [])).filter((c) => c.kind === 'low' && !isTropical(c));
      const upper = centers['500'] ?? (mid.z ? findCenters(g, mid.z, ...CENTER_RULES['500']!) : []);
      const surface = sfc?.u && sfc.v ? windStructure(g, sfc.u, sfc.v, 80) : undefined;
      const fronts = detectFronts(g, { layers, surface, mslp: sfc?.z }, o.front, config.standard ?? standardFor(g), lows, upper).filter((f) => wants(f.kind));
      const frontal = fronts.flatMap((f) => f.points);
      lines = lines.filter((l) => l.level !== 'surface' || l.kind !== 'convergence-line' || overlap(l.points, frontal, 180) < 0.5);
      lines.push(...fronts);
    }
  }

  // 热带气旋环流内的槽线、切变线没有天气学意义；余下不足一半的整条舍去
  for (const t of tropical) {
    lines = lines.flatMap((l) =>
      l.kind === 'jet' ? [l] : keepWhere(l, (p) => distKm(p, [t.lat, t.lon]) > 450).filter((k) => k.lengthKm > l.lengthKm * 0.5),
    );
  }
  const b = config.clip;
  if (b) lines = lines.flatMap((l) => keepWhere(l, ([la, lo]) => la >= b.south && la <= b.north && lo >= b.west && lo <= b.east));
  const seq: Record<string, number> = {};
  lines.forEach((l) => {
    const key = `${l.kind}-${l.level}`;
    seq[key] = (seq[key] ?? 0) + 1;
    l.id = `${key}-${seq[key]}`;
  });
  for (const key of Object.keys(centers) as LevelKey[]) centers[key]!.push(...tropical);
  return { lines, centers };
}
