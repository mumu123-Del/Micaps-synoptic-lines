import { isolines } from '../synoptic/contour';
import { Grid, smooth } from '../synoptic/grid';
import type { AnalysisInput, AnalysisResult, Field, LevelKey } from '../synoptic/types';
import { maskUnderground } from '../synoptic/analyze';
import basemap from './basemap.json';
import { cycloneSymbol, lineShapes, windBarb } from './glyphs';
import { INK, basemapPaths, contourLevels, graticule } from './layers';
import { lambert, type Extent } from './projection';

export interface ChartOptions {
  extent: Extent;
  level: LevelKey;
  title: string;
  width?: number;
  height?: number;
  barbs?: boolean;
}

/** 服务端/命令行出图：底图、等值线、风羽与识别结果，输出独立 SVG。 */
export function renderChart(input: AnalysisInput, result: AnalysisResult, o: ChartOptions): string {
  const width = o.width ?? 1200;
  const height = o.height ?? 860;
  const pr = lambert(o.extent, width, height, 8);
  const { forward } = pr;
  const base = basemapPaths(basemap, o.extent, forward);
  const g = new Grid(input.lats, input.lons);
  const raw = input.levels[o.level];
  const mask = (f?: Field) => maskUnderground(f, o.level, input.surfacePressure);
  const lev = raw && { z: mask(raw.z), u: mask(raw.u), v: mask(raw.v) };
  const parts: string[] = [];
  const esc = (s: string) => s.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const path = (d: string, stroke: string, w: number, extra = '') =>
    d ? `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linejoin="round" ${extra}/>` : '';

  parts.push(`<rect width="${width}" height="${height}" fill="${INK.sea}"/>`);
  parts.push(`<path d="${base.land}" fill="${INK.land}"/>`);
  parts.push(path(graticule(o.extent, forward), INK.grid, 0.7));
  parts.push(path(base.province, INK.province, 0.7), path(base.coast, INK.coast, 0.8), path(base.china, INK.china, 1.1));
  parts.push(`<path d="${base.dashes}" fill="${INK.china}"/>`);

  if (lev?.z) {
    const z = smooth(g, lev.z, 45);
    const c = contourLevels(o.level, z);
    for (const v of c.levels) {
      for (const line of isolines(g, z, v)) {
        if (line.length < 8) continue;
        const pts = line.map(([la, lo]) => forward(la, lo));
        parts.push(path(pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(''), INK.contour, c.bold(v) ? 1.6 : 0.8, 'opacity="0.75"'));
        const [lx, ly] = pts[Math.floor(pts.length / 2)];
        parts.push(`<text x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" font-size="10" fill="${INK.contour}" text-anchor="middle" stroke="${INK.land}" stroke-width="3" paint-order="stroke">${c.format(v)}</text>`);
      }
    }
  }
  if (o.barbs !== false && lev?.u && lev?.v) {
    let line = '';
    let flag = '';
    const every = Math.max(1, Math.round(2.5 / g.dLat));
    for (let r = 0; r < g.ny; r += every) {
      for (let c = 0; c < g.nx; c += every) {
        const i = r * g.nx + c;
        const [la, lo] = [g.lats[r], g.lons[c]];
        const [x, y] = forward(la, lo);
        if (x < 0 || y < 0 || x > width || y > height) continue;
        const sp = Math.hypot(lev.u[i], lev.v[i]);
        if (!(sp >= 1)) continue;
        const k = Math.cos((la * Math.PI) / 180);
        const [x2, y2] = forward(la + (0.1 * lev.v[i]) / sp, lo + (0.1 * lev.u[i]) / sp / k);
        const m = Math.hypot(x2 - x, y2 - y) || 1;
        const b = windBarb(x, y, (x2 - x) / m, (y2 - y) / m, sp, 15, la < 0);
        line += b.line;
        flag += b.flag;
      }
    }
    parts.push(path(line, INK.barb, 0.8, 'opacity="0.7"'), `<path d="${flag}" fill="${INK.barb}" opacity="0.7"/>`);
  }
  for (const l of result.lines) {
    const pts = l.points.map(([la, lo]) => forward(la, lo));
    const shapes = lineShapes(l.kind, l.level, pts, 1.1);
    for (const s of shapes) parts.push(path(s.d, INK.land, (s.width ?? 1) + 3, 'opacity="0.7"'));
    for (const s of shapes) {
      parts.push(s.fill ? `<path d="${s.d}" fill="${s.fill}"/>` : path(s.d, s.stroke!, s.width!, 'stroke-linecap="round"'));
    }
  }
  for (const c of result.centers[o.level] ?? []) {
    const [x, y] = forward(c.lat, c.lon);
    if (x < 0 || y < 0 || x > width || y > height) continue;
    if (c.kind === 'tropical') {
      parts.push(`<path d="${cycloneSymbol(x, y, 9)}" fill="#cf1f2e" fill-rule="evenodd" stroke="${INK.land}" stroke-width="0.8"/>`);
      continue;
    }
    parts.push(`<text x="${x.toFixed(1)}" y="${(y + 7).toFixed(1)}" font-size="22" font-weight="700" text-anchor="middle" fill="${c.kind === 'low' ? '#cf1f2e' : '#1546c0'}" stroke="${INK.land}" stroke-width="3" paint-order="stroke">${c.kind === 'low' ? 'D' : 'G'}</text>`);
  }
  parts.push(`<rect x="0" y="0" width="${width}" height="26" fill="${INK.land}" opacity="0.92"/><text x="12" y="18" font-size="14" fill="${INK.text}" font-family="'PingFang SC','Microsoft YaHei','Noto Sans SC',sans-serif">${esc(o.title)}</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Arial, sans-serif">${parts.join('')}</svg>`;
}
