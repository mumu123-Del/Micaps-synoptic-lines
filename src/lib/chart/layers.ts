import type { Field, LevelKey } from '../synoptic/types';
import type { Extent, Projection } from './projection';

export const INK = {
  sea: '#e9eff1',
  land: '#fbf8f1',
  coast: '#9aa7ab',
  china: '#6d6658',
  province: '#cfc8b8',
  grid: '#cfd8da',
  contour: '#2f4a8a',
  barb: '#3f4a4d',
  text: '#1f2a2d',
};

export function linePath(flat: number[], project: Projection['forward'], lonShift = 0, close = false): string {
  let d = '';
  for (let i = 0; i < flat.length; i += 2) {
    const [x, y] = project(flat[i + 1], flat[i] + lonShift);
    d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return close ? `${d}Z` : d;
}

/** 折线是否与范围相交；返回需要的经度平移量（处理跨 180° 的区域）。 */
export function shiftInto(flat: number[], e: Extent): number | null {
  for (const s of [0, 360, -360]) {
    for (let i = 0; i < flat.length; i += 2) {
      const lon = flat[i] + s;
      if (lon >= e.west - 12 && lon <= e.east + 12 && flat[i + 1] >= e.south - 12 && flat[i + 1] <= e.north + 12) return s;
    }
  }
  return null;
}

export interface Basemap {
  land: number[][];
  coast: number[][];
  china: number[][];
  province: number[][];
  dashes: number[][];
}

export function basemapPaths(basemap: Basemap, extent: Extent, project: Projection['forward']) {
  const pick = (lines: number[][], close = false) =>
    lines
      .map((l) => {
        const s = shiftInto(l, extent);
        return s === null ? '' : linePath(l, project, s, close);
      })
      .join('');
  return {
    land: pick(basemap.land, true),
    coast: pick(basemap.coast),
    china: pick(basemap.china),
    province: pick(basemap.province),
    dashes: pick(basemap.dashes, true),
  };
}

export function graticule(extent: Extent, project: Projection['forward'], step = 10): string {
  let d = '';
  const from = (x: number) => Math.ceil(x / step) * step;
  for (let lon = from(extent.west); lon <= extent.east; lon += step) {
    for (let lat = extent.south, k = 0; lat <= extent.north; lat += 1, k++) {
      const [x, y] = project(lat, lon);
      d += `${k ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
  }
  for (let lat = from(extent.south); lat <= extent.north; lat += step) {
    for (let lon = extent.west, k = 0; lon <= extent.east; lon += 1, k++) {
      const [x, y] = project(lat, lon);
      d += `${k ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
  }
  return d;
}

/** 等值线间隔：高度场 40 gpm（低层 20/30），海平面气压 2.5 hPa。 */
export function contourLevels(level: LevelKey, f: Field): { step: number; levels: number[]; bold: (v: number) => boolean; format: (v: number) => string } {
  const step = level === 'surface' ? 2.5 : level === '500' ? 40 : level === '200' ? 80 : level === '700' ? 30 : 20;
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of f) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  const levels: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) levels.push(v);
  return {
    step,
    levels,
    bold: (v) => (level === '500' ? v === 5880 : level === 'surface' ? v % 10 === 0 : Math.round(v / step) % 5 === 0),
    format: (v) => (level === 'surface' ? `${v}` : `${Math.round(v / 10)}`),
  };
}
