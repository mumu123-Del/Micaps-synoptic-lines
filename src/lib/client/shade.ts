import type { Projection } from '../chart/projection';
import { maskUnderground } from '../synoptic/analyze';
import { thetaSe, windStructure } from '../synoptic/diagnostics';
import { Grid, smooth } from '../synoptic/grid';
import type { AnalysisInput, LevelKey } from '../synoptic/types';

export type ShadeKey = 'none' | 'vort' | 'conv' | 'thse' | 'temp';

interface Ramp {
  name: string;
  unit: string;
  /** 分级下界与颜色。 */
  steps: [from: number, color: string][];
  /** 低于首级时是否仍按首级填色。 */
  open?: boolean;
}

/** 填色只用来核对判据，颜色压得较淡，避免盖过分析线。 */
export const RAMPS: Record<Exclude<ShadeKey, 'none'>, Ramp> = {
  vort: {
    name: '气旋性涡度',
    unit: '10⁻⁵ s⁻¹',
    steps: [[2, '#fdeed3'], [4, '#fbd9a5'], [6, '#f6bb77'], [9, '#ec9654'], [13, '#d96b3b'], [20, '#b9442c']],
  },
  conv: {
    name: '水平辐合',
    unit: '10⁻⁵ s⁻¹',
    steps: [[1, '#e2f0e4'], [2, '#c1e0c8'], [3, '#97cba6'], [5, '#68b083'], [8, '#3d8f64'], [12, '#1f6e4b']],
  },
  thse: {
    name: 'θse',
    unit: 'K',
    open: true,
    steps: Array.from({ length: 28 }, (_, i) => [248 + i * 4, `hsl(${Math.round(232 - i * 8.3)} 60% 79%)`] as [number, string]),
  },
  temp: {
    name: '气温',
    unit: '℃',
    open: true,
    steps: Array.from({ length: 20 }, (_, i) => [-40 + i * 4, `hsl(${Math.round(232 - i * 11.6)} 60% 81%)`] as [number, string]),
  },
};

/** 地面视图的热力场取自判锋所用的 850 hPa。 */
export function shadeField(input: AnalysisInput, level: LevelKey, key: Exclude<ShadeKey, 'none'>): { grid: Grid; values: Float64Array } | null {
  const grid = new Grid(input.lats, input.lons);
  const ps = input.surfacePressure;
  const wind = input.levels[level];
  if (key === 'vort' || key === 'conv') {
    if (!wind?.u || !wind.v) return null;
    const w = windStructure(grid, maskUnderground(wind.u, level, ps)!, maskUnderground(wind.v, level, ps)!, 80);
    return { grid, values: key === 'vort' ? w.vort : w.conv };
  }
  const from: LevelKey = level === 'surface' ? '850' : level;
  const thermal = input.levels[from];
  if (!thermal?.t || (key === 'thse' && !thermal.rh)) return null;
  const t = maskUnderground(thermal.t, from, ps)!;
  const raw = key === 'thse' ? Float64Array.from(t, (x, i) => thetaSe(x, thermal.rh![i], +from)) : t;
  return { grid, values: smooth(grid, raw, 60) };
}

/** 把填色场按投影绘成位图。返回的画布覆盖 box（图面坐标），分辨率减半。 */
export function paintShade(field: { grid: Grid; values: Float64Array }, key: Exclude<ShadeKey, 'none'>, pr: Projection, box: [number, number, number, number]): HTMLCanvasElement {
  const res = 0.6;
  const [x0, y0, x1, y1] = box;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((x1 - x0) * res);
  canvas.height = Math.round((y1 - y0) * res);
  const ctx = canvas.getContext('2d')!;
  const { steps, open } = RAMPS[key];
  // 借画布把 CSS 颜色转成 RGB
  const probe = document.createElement('canvas');
  probe.width = steps.length;
  probe.height = 1;
  const p = probe.getContext('2d', { willReadFrequently: true })!;
  steps.forEach(([, color], i) => {
    p.fillStyle = color;
    p.fillRect(i, 0, 1, 1);
  });
  const rgb = p.getImageData(0, 0, steps.length, 1).data;
  const img = ctx.createImageData(canvas.width, canvas.height);
  for (let j = 0, k = 0; j < canvas.height; j++) {
    for (let i = 0; i < canvas.width; i++, k += 4) {
      const [lat, lon] = pr.inverse(x0 + i / res, y0 + j / res);
      const v = field.grid.sample(field.values, lat, lon);
      if (v !== v || (!open && v < steps[0][0])) continue;
      let s = steps.length - 1;
      while (s > 0 && v < steps[s][0]) s--;
      img.data[k] = rgb[s * 4];
      img.data[k + 1] = rgb[s * 4 + 1];
      img.data[k + 2] = rgb[s * 4 + 2];
      img.data[k + 3] = 200;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
