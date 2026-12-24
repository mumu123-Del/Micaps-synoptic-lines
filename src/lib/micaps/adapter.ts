/**
 * 与 Micaps-system 的数据结构对接。类型在此重新声明，不依赖对方仓库；
 * 字段以其 src/lib/types.ts 的 LiveGridPayload 和 SynopticAnnotation 为准。
 */
import type { AnalysisInput, DetectedLine, LevelKey, LineKind } from '../synoptic/types';
import { LINE_NAMES } from '../synoptic/types';
import { exportPoints } from './diamond';

export interface LiveGridLike {
  level: string;
  lats: number[];
  lons: number[];
  /** [时次][格点]；高空为位势什米，地面为海平面气压。 */
  primary: number[][];
  temp: number[][];
  rh: number[][];
  windSpeed: number[][];
  windDir: number[][];
}

/** 把同一网格、同一时次的若干层 LiveGridPayload 合成分析输入。 */
export function fromLiveGrids(grids: LiveGridLike[], timeIndex: number): AnalysisInput {
  if (!grids.length) throw new Error('没有格点资料');
  const [first] = grids;
  const input: AnalysisInput = { lats: first.lats, lons: first.lons, levels: {} };
  for (const g of grids) {
    if (g.lats.length !== first.lats.length || g.lons.length !== first.lons.length) throw new Error('各层网格不一致');
    const speed = g.windSpeed[timeIndex];
    const dir = g.windDir[timeIndex];
    if (!speed) throw new Error(`没有第 ${timeIndex} 个时次`);
    const rad = (i: number) => (dir[i] * Math.PI) / 180;
    input.levels[g.level as LevelKey] = {
      z: g.level === 'surface' ? g.primary[timeIndex] : g.primary[timeIndex].map((x) => x * 10),
      t: g.temp[timeIndex],
      rh: g.rh[timeIndex],
      u: speed.map((s, i) => -s * Math.sin(rad(i))),
      v: speed.map((s, i) => -s * Math.cos(rad(i))),
    };
  }
  return input;
}

/** Micaps-system 已有的标注类型。它没有辐合线，以切变线加标签表示。 */
type AnnotationKind = Exclude<LineKind, 'convergence-line'>;

export interface Annotation {
  id: string;
  kind: AnnotationKind;
  points: [number, number][];
  label?: string;
  level: LevelKey;
  createdAt: string;
}

const hostKind = (k: LineKind): AnnotationKind => (k === 'convergence-line' ? 'shear-line' : k);

export function lineLabel(l: DetectedLine): string {
  const frontal = l.kind.endsWith('-front');
  return !frontal && l.subtype ? (l.subtype.includes('急流') || l.subtype.includes('槽') || l.subtype.includes('切变') ? l.subtype : `${l.subtype}线`) : LINE_NAMES[l.kind];
}

export function toAnnotations(lines: DetectedLine[], createdAt = new Date().toISOString()): Annotation[] {
  return lines.map((l) => ({ id: `auto-${l.id}`, kind: hostKind(l.kind), points: exportPoints(l), label: lineLabel(l), level: l.level, createdAt }));
}

/** GeoJSON。kind 可被 Micaps-system 直接导入，lineType 保留原始类型。 */
export function toGeoJson(lines: DetectedLine[], meta: Record<string, unknown> = {}) {
  return {
    type: 'FeatureCollection' as const,
    ...meta,
    features: lines.map((l) => ({
      type: 'Feature' as const,
      properties: {
        id: l.id,
        kind: hostKind(l.kind),
        lineType: l.kind,
        label: lineLabel(l),
        level: l.level,
        lengthKm: Math.round(l.lengthKm),
        confidence: Math.round(l.confidence * 100) / 100,
        calibrated: !!l.calibrated,
        evidence: l.evidence,
      },
      geometry: { type: 'LineString' as const, coordinates: exportPoints(l).map(([la, lo]) => [lo, la]) },
    })),
  };
}
