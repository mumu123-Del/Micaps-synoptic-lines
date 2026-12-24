import type { DetectedLine, Field, LevelKey, LineKind } from '../synoptic/types';
import { LINE_NAMES } from '../synoptic/types';
import { simplify } from '../synoptic/polyline';

/** MICAPS 第 4 类（标量格点）与第 11 类（U、V 格点）文件。 */
export interface DiamondGrid {
  type: 4 | 11;
  title: string;
  /** 起报时间（世界时或北京时，随文件约定，原样保留）。 */
  time: { year: number; month: number; day: number; hour: number };
  forecastHour: number;
  level: number;
  lats: number[];
  lons: number[];
  /** 第 4 类为标量值；第 11 类为纬向风。 */
  values: Float32Array;
  /** 仅第 11 类：经向风。 */
  v?: Float32Array;
}

const MISSING = 9990;

export function parseDiamondGrid(text: string): DiamondGrid {
  const head = text.trim().match(/^diamond\s+(\d+)[ \t]*([^\r\n]*)/i);
  if (!head) throw new Error('不是 MICAPS 文本格式：缺少 diamond 文件头');
  const type = Number(head[1]);
  if (type !== 4 && type !== 11) throw new Error(`仅支持 MICAPS 第 4、11 类格点资料，此文件为第 ${type} 类`);
  const nums = text.trim().slice(head[0].length).trim().split(/\s+/).map(Number);
  const [yy, month, day, hour, forecastHour, level, dLon, dLat, lon0, , lat0] = nums;
  const nLon = nums[12];
  const nLat = nums[13];
  const start = type === 4 ? 19 : 14;
  const count = nLon * nLat;
  if (![nLon, nLat].every((n) => Number.isInteger(n) && n >= 5) || !dLon || !dLat) throw new Error('格点头无效：格数或格距有误');
  if (count > 1_000_000) throw new Error('格点数超过 100 万');
  const need = start + count * (type === 11 ? 2 : 1);
  if (nums.length < need) throw new Error(`数据不完整：应有 ${need - start} 个数，实有 ${Math.max(0, nums.length - start)} 个`);
  const read = (at: number) =>
    Float32Array.from({ length: count }, (_, i) => {
      const x = nums[at + i];
      return Number.isFinite(x) && Math.abs(x) < MISSING ? x : NaN;
    });
  const round = (x: number) => Math.round(x * 1e4) / 1e4;
  return {
    type,
    title: head[2].trim(),
    time: { year: yy < 100 ? (yy < 50 ? 2000 : 1900) + yy : yy, month, day, hour },
    forecastHour,
    level,
    // 纬距为负表示自北向南排列，由分析入口统一整理
    lats: Array.from({ length: nLat }, (_, i) => round(lat0 + i * dLat)),
    lons: Array.from({ length: nLon }, (_, i) => round(lon0 + i * dLon)),
    values: read(start),
    ...(type === 11 && { v: read(start + count) }),
  };
}

/** 高度场单位换算：MICAPS 常用位势什米，算法使用位势米。按标准大气高度判断量级。 */
export function heightToGpm(values: Field, level: LevelKey): Float32Array {
  const expect = { '200': 11800, '500': 5570, '700': 3010, '850': 1460, '925': 760, surface: 0 }[level];
  let sum = 0;
  let n = 0;
  for (const x of values) {
    if (x === x) {
      sum += x;
      n++;
    }
  }
  const k = expect && n && sum / n < expect * 0.3 ? 10 : 1;
  return Float32Array.from(values, (x) => x * k);
}

/**
 * 第 14 类的线型编码有两套：
 * - standard：MICAPS 数据格式说明（4 静止锋、5 锢囚锋），没有切变线等编码，以槽线加标注表示；
 * - micaps-system：Micaps-system 仓库 micapsFormat.ts 的编码（4 锢囚锋、5 准静止锋，另有 6–8）。
 * 两者的 4、5 含义相反，导出时务必选对。
 */
export type Diamond14Dialect = 'standard' | 'micaps-system';

const CODES: Record<Diamond14Dialect, Record<LineKind, number>> = {
  standard: {
    trough: 1,
    'cold-front': 2,
    'warm-front': 3,
    'stationary-front': 4,
    'occluded-front': 5,
    ridge: 1,
    'shear-line': 1,
    'convergence-line': 1,
    jet: 1,
  },
  'micaps-system': {
    trough: 1,
    'cold-front': 2,
    'warm-front': 3,
    'occluded-front': 4,
    'stationary-front': 5,
    ridge: 6,
    'shear-line': 7,
    'convergence-line': 7,
    jet: 8,
  },
};

const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** 抽稀到 8 km 误差以内，并把经度归到 -180–180。 */
export function exportPoints(line: DetectedLine): [number, number][] {
  return simplify(line.points, 8).map(([la, lo]) => [Math.round(la * 100) / 100, Math.round(wrap(lo) * 100) / 100]);
}

export function toDiamond14(lines: DetectedLine[], meta: { title: string; time: Date; forecastHour: number }, dialect: Diamond14Dialect): string {
  const { time } = meta;
  const out = [
    `diamond 14 ${meta.title.replace(/\s+/g, '_')}`,
    `${time.getUTCFullYear() % 100} ${time.getUTCMonth() + 1} ${time.getUTCDate()} ${time.getUTCHours()} ${meta.forecastHour}`,
    'LINES: 0',
    `LINES_SYMBOL: ${lines.length}`,
  ];
  for (const l of lines) {
    const pts = exportPoints(l);
    out.push(`${CODES[dialect][l.kind]} 2 ${pts.length}`);
    for (let i = 0; i < pts.length; i += 4) {
      out.push(pts.slice(i, i + 4).map(([la, lo]) => `${lo.toFixed(2)} ${la.toFixed(2)} 0.00`).join(' '));
    }
    // 标准编码只有槽线和四类锋线，其余类型用标注说明
    const named = dialect === 'standard' && CODES.standard[l.kind] === 1 && l.kind !== 'trough';
    const mid = pts[pts.length >> 1];
    out.push(named ? `${LINE_NAMES[l.kind]} 1 ${mid[1].toFixed(2)} ${mid[0].toFixed(2)} 0.00` : 'NoLabel 0');
  }
  out.push('SYMBOLS: 0', 'CLOSED_CONTOURS: 0', 'STATION_SITUATION', 'WEATHER_REGION: 0', 'FILLAREA: 0');
  return `${out.join('\n')}\n`;
}
