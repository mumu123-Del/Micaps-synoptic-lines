import type { LevelKey } from './types';

/** 脊线。涡度单位均为 1e-5 s⁻¹。 */
export interface TroughOptions {
  smoothKm: number;
  /** 地转曲率涡度：弱阈值保连续，强阈值保可信。 */
  curvWeak: number;
  curvStrong: number;
  /** 地转风速下限（m/s），剔除均压区。 */
  minSpeed: number;
  minLengthKm: number;
}

/** 槽线与切变线。 */
export interface WindLineOptions {
  /** 疏密：0 为率定值，正值画得更多，负值只留把握大的（对数几率）。 */
  density: number;
  minLengthKm: number;
  /** 槽线延伸到低压中心。 */
  reachCenter: boolean;
}

export interface ConvergenceOptions {
  smoothKm: number;
  convWeak: number;
  convStrong: number;
  /** 两侧跨线风分量之差下限（m/s）。 */
  minCrossDiff: number;
  minLengthKm: number;
}

export interface FrontOptions {
  /** 判断锋区所用的等压面。 */
  level: 'both' | '850' | '925';
  /** 疏密，含义同上。 */
  density: number;
  smoothKm: number;
  /** 候选锋区的 θse 梯度下限（K/100 km）。 */
  gradMin: number;
  /** 冷锋：法向风指向暖侧超过此值（m/s）。 */
  coldSpeed: number;
  /** 暖锋：法向风指向冷侧超过此值（m/s）。静止锋上空常有暖平流爬升，故门槛高于冷锋。 */
  warmSpeed: number;
  /** 不分析此纬度以南（北）的锋线。 */
  minLatitude: number;
  minLengthKm: number;
}

export interface JetOptions {
  smoothKm: number;
  minSpeed: number;
  minLengthKm: number;
}

export interface AnalysisOptions {
  wind: Partial<Record<LevelKey, WindLineOptions>>;
  ridge: Partial<Record<LevelKey, TroughOptions>>;
  convergence: Partial<Record<LevelKey, ConvergenceOptions>>;
  front: FrontOptions;
  jet: Partial<Record<LevelKey, JetOptions>>;
}

/** 默认阈值，按 0.25°–1° 网格率定。依据与检验结果见 docs/ALGORITHM.md。 */
export const DEFAULT_OPTIONS: AnalysisOptions = {
  wind: {
    '500': { density: 0, minLengthKm: 350, reachCenter: true },
    '700': { density: 0, minLengthKm: 350, reachCenter: true },
    '850': { density: 0, minLengthKm: 350, reachCenter: true },
    '925': { density: 0, minLengthKm: 350, reachCenter: true },
  },
  ridge: {
    '500': { smoothKm: 140, curvWeak: 1.1, curvStrong: 2, minSpeed: 5, minLengthKm: 600 },
    '700': { smoothKm: 130, curvWeak: 1.3, curvStrong: 2.2, minSpeed: 4, minLengthKm: 600 },
  },
  convergence: {
    '850': { smoothKm: 80, convWeak: 1.8, convStrong: 3, minCrossDiff: 4, minLengthKm: 350 },
    '925': { smoothKm: 80, convWeak: 1.8, convStrong: 3, minCrossDiff: 4, minLengthKm: 350 },
    surface: { smoothKm: 75, convWeak: 1.8, convStrong: 3, minCrossDiff: 4, minLengthKm: 300 },
  },
  front: {
    level: 'both',
    density: 0,
    smoothKm: 100,
    gradMin: 1.6,
    coldSpeed: 1.5,
    warmSpeed: 3.5,
    minLatitude: 18,
    minLengthKm: 300,
  },
  jet: {
    '200': { smoothKm: 100, minSpeed: 35, minLengthKm: 800 },
    '700': { smoothKm: 80, minSpeed: 16, minLengthKm: 500 },
    '850': { smoothKm: 80, minSpeed: 12, minLengthKm: 500 },
    '925': { smoothKm: 80, minSpeed: 12, minLengthKm: 500 },
  },
};

/** 用外部传入的部分参数覆盖默认值。只接受已有的键，类型不符时忽略。 */
export function mergeOptions(patch?: Record<string, unknown>): AnalysisOptions {
  const merge = <T>(base: T, over: unknown): T => {
    if (typeof base === 'number') return (typeof over === 'number' && Number.isFinite(over) ? over : base) as T;
    if (Array.isArray(base) || typeof base !== 'object' || base === null) {
      if (typeof base === 'boolean') return (typeof over === 'boolean' ? over : base) as T;
      return base === 'both' && (over === '850' || over === '925') ? (over as T) : base;
    }
    const from = (typeof over === 'object' && over !== null ? over : {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, merge(v, from[k])])) as T;
  };
  return merge(DEFAULT_OPTIONS, patch);
}
