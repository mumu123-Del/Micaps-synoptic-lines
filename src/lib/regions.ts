import type { Bounds } from './synoptic/analyze';
import type { AnalysisInput, Field, LevelFields, LevelKey } from './synoptic/types';

export interface RegionSpec {
  name: string;
  /** 图面初始范围。 */
  extent: Bounds;
  /** 取数范围，大于图面以便平移时仍有等值线。 */
  data: Bounds;
  /** 识别范围，边缘 2° 只用于计算微分。 */
  domain: Bounds;
}

export const REGIONS = {
  'east-asia': {
    name: '东亚',
    extent: { south: 13, north: 56, west: 74, east: 142 },
    data: { south: 0, north: 78, west: 40, east: 176 },
    domain: { south: 6, north: 66, west: 62, east: 156 },
  },
  'north-america': {
    name: '北美',
    extent: { south: 20, north: 60, west: -130, east: -60 },
    data: { south: 5, north: 80, west: -166, east: -24 },
    domain: { south: 12, north: 70, west: -144, east: -46 },
  },
  europe: {
    name: '欧洲',
    extent: { south: 32, north: 66, west: -22, east: 48 },
    data: { south: 14, north: 84, west: -58, east: 84 },
    domain: { south: 24, north: 74, west: -36, east: 62 },
  },
} satisfies Record<string, RegionSpec>;

export type RegionId = keyof typeof REGIONS;

export const isRegion = (x: string): x is RegionId => x in REGIONS;

/** 识别结果的保留范围：去掉识别域边缘受单侧差分影响的部分。 */
export const inset = (b: Bounds, d = 2): Bounds => ({ south: b.south + d, north: b.north - d, west: b.west + d, east: b.east - d });

export function cropInput(input: AnalysisInput, b: Bounds): AnalysisInput {
  const rows = input.lats.flatMap((x, i) => (x >= b.south && x <= b.north ? [i] : []));
  const cols = input.lons.flatMap((x, i) => (x >= b.west && x <= b.east ? [i] : []));
  const nx = input.lons.length;
  const cut = (f?: Field) => {
    if (!f) return undefined;
    const out = new Float32Array(rows.length * cols.length);
    let k = 0;
    for (const r of rows) for (const c of cols) out[k++] = f[r * nx + c];
    return out;
  };
  const levels: AnalysisInput['levels'] = {};
  for (const [key, lev] of Object.entries(input.levels) as [LevelKey, LevelFields][]) {
    levels[key] = { z: cut(lev.z), t: cut(lev.t), rh: cut(lev.rh), u: cut(lev.u), v: cut(lev.v) };
  }
  return { lats: rows.map((r) => input.lats[r]), lons: cols.map((c) => input.lons[c]), levels, surfacePressure: cut(input.surfacePressure) };
}
