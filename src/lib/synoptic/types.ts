/** 纬度、经度（度）。与 Micaps-system 的 SynopticAnnotation.points 顺序一致。 */
export type LatLon = [number, number];
export type Field = Float32Array | Float64Array | number[];

export type LineKind =
  | 'trough'
  | 'ridge'
  | 'shear-line'
  | 'convergence-line'
  | 'cold-front'
  | 'warm-front'
  | 'stationary-front'
  | 'occluded-front'
  | 'jet';

export type LevelKey = '200' | '500' | '700' | '850' | '925' | 'surface';

/** 单层要素场。行优先（先纬度后经度），缺测为 NaN。 */
export interface LevelFields {
  /** 位势高度（gpm）；地面层为海平面气压（hPa）。 */
  z?: Field;
  /** 气温（℃）。 */
  t?: Field;
  /** 相对湿度（%）。 */
  rh?: Field;
  /** 风分量（m/s）；地面层为 10 m 风。 */
  u?: Field;
  v?: Field;
}

export interface AnalysisInput {
  lats: number[];
  lons: number[];
  levels: Partial<Record<LevelKey, LevelFields>>;
  /** 地面气压（hPa），用来剔除落在地形以下的等压面资料。 */
  surfacePressure?: Field;
}

/** 一条判据的实测值与阈值，供预报员核对“为什么画在这里”。 */
export interface Evidence {
  key: string;
  label: string;
  value: number;
  unit: string;
  threshold: number;
  /** true 表示实测值应不大于阈值。 */
  atMost?: boolean;
  pass: boolean;
}

export interface DetectedLine {
  id: string;
  kind: LineKind;
  level: LevelKey;
  points: LatLon[];
  lengthKm: number;
  /**
   * 0–1。calibrated 为 true 时，是 250 km 内有人工分析线的概率（由历史人工分析率定）；
   * 否则是各判据达标程度的加权平均，0.5 表示刚好达标，不是概率。
   */
  confidence: number;
  calibrated?: boolean;
  /** 细分类型，如“横槽”“冷式切变”。 */
  subtype?: string;
  evidence: Evidence[];
}

export interface PressureCenter {
  /** tropical 为热带气旋，其环流内不分析槽线、切变线和锋线。 */
  kind: 'high' | 'low' | 'tropical';
  lat: number;
  lon: number;
  value: number;
  /** 与外圈平均值之差的绝对值。 */
  depth: number;
}

export interface AnalysisResult {
  lines: DetectedLine[];
  centers: Partial<Record<LevelKey, PressureCenter[]>>;
}

export const LINE_KINDS: LineKind[] = [
  'trough',
  'ridge',
  'shear-line',
  'convergence-line',
  'cold-front',
  'warm-front',
  'stationary-front',
  'occluded-front',
  'jet',
];

export const LINE_NAMES: Record<LineKind, string> = {
  trough: '槽线',
  ridge: '脊线',
  'shear-line': '切变线',
  'convergence-line': '辐合线',
  'cold-front': '冷锋',
  'warm-front': '暖锋',
  'stationary-front': '准静止锋',
  'occluded-front': '锢囚锋',
  jet: '急流轴',
};
