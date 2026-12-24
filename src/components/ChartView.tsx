'use client';

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from 'react';
import { cycloneSymbol, lineShapes, mergeShapes, windBarb } from '@/lib/chart/glyphs';
import { INK, basemapPaths, contourLevels, graticule, type Basemap } from '@/lib/chart/layers';
import { lambert, type Projection } from '@/lib/chart/projection';
import { RAMPS, paintShade, shadeField, type ShadeKey } from '@/lib/client/shade';
import type { ReviewLine } from '@/lib/review';
import { maskUnderground, type Bounds } from '@/lib/synoptic/analyze';
import { isolines } from '@/lib/synoptic/contour';
import { Grid, smooth } from '@/lib/synoptic/grid';
import { simplify } from '@/lib/synoptic/polyline';
import type { AnalysisInput, LatLon, LevelKey, PressureCenter } from '@/lib/synoptic/types';

const WORLD: [number, number] = [1200, 800];
/** 填色位图覆盖的图面范围，大于初始视野，便于平移。 */
const SHADE_BOX: [number, number, number, number] = [-420, -320, 1620, 1120];

interface Transform {
  k: number;
  x: number;
  y: number;
}

interface Contours {
  thin: Path2D;
  bold: Path2D;
  labels: { x: number; y: number; angle: number; text: string; bold: boolean }[];
}

interface Scene {
  base: Record<'land' | 'coast' | 'china' | 'province' | 'dashes' | 'grid', Path2D> | null;
  contours: Contours | null;
  barbs: { line: Path2D; flag: Path2D } | null;
  shade: HTMLCanvasElement | null;
  centers: { x: number; y: number; c: PressureCenter }[];
}

function buildContours(input: AnalysisInput, level: LevelKey, pr: Projection): Contours | null {
  const raw = maskUnderground(input.levels[level]?.z, level, input.surfacePressure);
  if (!raw) return null;
  const g = new Grid(input.lats, input.lons);
  const z = smooth(g, raw, 45);
  const rule = contourLevels(level, z);
  let thin = '';
  let bold = '';
  const labels: Contours['labels'] = [];
  for (const v of rule.levels) {
    const heavy = rule.bold(v);
    for (const line of isolines(g, z, v)) {
      if (line.length < 10) continue;
      const pts = line.map(([la, lo]) => pr.forward(la, lo));
      const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
      if (heavy) bold += d;
      else thin += d;
      let run = 90;
      for (let i = 1; i < pts.length - 1; i++) {
        run += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        if (run < 180) continue;
        run = 0;
        const a = pts[Math.max(0, i - 3)];
        const b = pts[Math.min(pts.length - 1, i + 3)];
        let angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        if (angle > Math.PI / 2) angle -= Math.PI;
        if (angle < -Math.PI / 2) angle += Math.PI;
        labels.push({ x: pts[i][0], y: pts[i][1], angle, text: rule.format(v), bold: heavy });
      }
    }
  }
  return { thin: new Path2D(thin), bold: new Path2D(bold), labels };
}

/** 风羽按屏幕间距抽稀，纬向间隔随纬度放大，疏密一致。 */
function buildBarbs(input: AnalysisInput, level: LevelKey, pr: Projection, k: number): Scene['barbs'] {
  const u = maskUnderground(input.levels[level]?.u, level, input.surfacePressure);
  const v = input.levels[level]?.v;
  if (!u || !v) return null;
  const { lats, lons } = input;
  const nx = lons.length;
  const gap = (a: LatLon, b: LatLon) => {
    const p = pr.forward(...a);
    const q = pr.forward(...b);
    return Math.max(0.01, Math.hypot(p[0] - q[0], p[1] - q[1]) * k);
  };
  let line = '';
  let flag = '';
  const midLon = lons[nx >> 1];
  const stepR = Math.max(1, Math.round(36 / gap([lats[lats.length >> 1], midLon], [lats[(lats.length >> 1) + 1], midLon])));
  for (let r = 0; r < lats.length; r += stepR) {
    const stepC = Math.max(1, Math.round(36 / gap([lats[r], midLon], [lats[r], lons[(nx >> 1) + 1]])));
    for (let c = Math.round((r / stepR) % 2) * (stepC >> 1); c < nx; c += stepC) {
      const i = r * nx + c;
      const sp = Math.hypot(u[i], v[i]);
      if (!(sp >= 1)) continue;
      const [x, y] = pr.forward(lats[r], lons[c]);
      if (x < SHADE_BOX[0] || x > SHADE_BOX[2] || y < SHADE_BOX[1] || y > SHADE_BOX[3]) continue;
      const [x2, y2] = pr.forward(lats[r] + (0.1 * v[i]) / sp, lons[c] + (0.1 * u[i]) / sp / Math.cos((lats[r] * Math.PI) / 180));
      const m = Math.hypot(x2 - x, y2 - y) || 1;
      const b = windBarb(x * k, y * k, (x2 - x) / m, (y2 - y) / m, sp, 17, lats[r] < 0);
      line += b.line;
      flag += b.flag;
    }
  }
  return { line: new Path2D(line), flag: new Path2D(flag) };
}

function paint(ctx: CanvasRenderingContext2D, scene: Scene, t: Transform, w: number, h: number, dpr: number) {
  const world = () => ctx.setTransform(dpr * t.k, 0, 0, dpr * t.k, dpr * t.x, dpr * t.y);
  const screen = () => ctx.setTransform(dpr, 0, 0, dpr, dpr * t.x, dpr * t.y);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = INK.sea;
  ctx.fillRect(0, 0, w, h);
  world();
  ctx.lineJoin = 'round';
  const stroke = (p: Path2D, color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width / t.k;
    ctx.stroke(p);
  };
  const { base, contours, barbs } = scene;
  if (base) {
    ctx.fillStyle = INK.land;
    ctx.fill(base.land);
  }
  if (scene.shade) {
    ctx.globalAlpha = 0.85;
    ctx.drawImage(scene.shade, SHADE_BOX[0], SHADE_BOX[1], SHADE_BOX[2] - SHADE_BOX[0], SHADE_BOX[3] - SHADE_BOX[1]);
    ctx.globalAlpha = 1;
  }
  if (base) {
    stroke(base.grid, INK.grid, 0.7);
    stroke(base.province, INK.province, 0.7);
    stroke(base.coast, INK.coast, 0.8);
    stroke(base.china, INK.china, 1.1);
    ctx.fillStyle = INK.china;
    ctx.fill(base.dashes);
  }
  if (contours) {
    ctx.globalAlpha = 0.72;
    stroke(contours.thin, INK.contour, 0.8);
    stroke(contours.bold, INK.contour, 1.6);
    ctx.globalAlpha = 1;
  }
  if (barbs) {
    screen();
    ctx.globalAlpha = 0.62;
    ctx.strokeStyle = ctx.fillStyle = INK.barb;
    ctx.lineWidth = 0.9;
    ctx.stroke(barbs.line);
    ctx.fill(barbs.flag);
    ctx.globalAlpha = 1;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  if (contours) {
    const used: [number, number][] = [];
    for (const l of contours.labels) {
      const x = l.x * t.k + t.x;
      const y = l.y * t.k + t.y;
      if (x < 0 || y < 0 || x > w || y > h || used.some((u) => Math.abs(u[0] - x) < 74 && Math.abs(u[1] - y) < 30)) continue;
      used.push([x, y]);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(l.angle);
      ctx.font = `${l.bold ? 600 : 400} 10.5px Arial, sans-serif`;
      ctx.strokeStyle = INK.land;
      ctx.lineWidth = 3.5;
      ctx.strokeText(l.text, 0, 0);
      ctx.fillStyle = INK.contour;
      ctx.fillText(l.text, 0, 0);
      ctx.restore();
    }
  }
  for (const { x, y, c } of scene.centers) {
    const px = x * t.k + t.x;
    const py = y * t.k + t.y;
    if (px < -20 || py < -20 || px > w + 20 || py > h + 20) continue;
    if (c.kind === 'tropical') {
      const p = new Path2D(cycloneSymbol(px, py, 10));
      ctx.strokeStyle = INK.land;
      ctx.lineWidth = 2.5;
      ctx.stroke(p);
      ctx.fillStyle = '#c4231f';
      ctx.fill(p, 'evenodd');
      continue;
    }
    ctx.font = '700 21px Arial, sans-serif';
    ctx.strokeStyle = INK.land;
    ctx.lineWidth = 4;
    const text = c.kind === 'low' ? 'D' : 'G';
    ctx.strokeText(text, px, py);
    ctx.fillStyle = c.kind === 'low' ? '#c4231f' : '#1546c0';
    ctx.fillText(text, px, py);
  }
}

export interface ChartHandle {
  /** 导出当前视野，2 倍分辨率。 */
  toPng: (caption: string) => Promise<Blob>;
}

interface Props {
  ref?: Ref<ChartHandle>;
  input: AnalysisInput | null;
  extent: Bounds;
  level: LevelKey;
  shade: ShadeKey;
  lines: ReviewLine[];
  centers: PressureCenter[];
  selectedId: string | null;
  /** 综合图上在线端标注层次。 */
  tagLevels: boolean;
  onSelect: (id: string | null) => void;
  onMove: (id: string, points: LatLon[]) => void;
  children?: ReactNode;
}

type Drag = { mode: 'pan'; moved: boolean; line: string | null } | { mode: 'handle'; id: string; index: number; points: LatLon[] };

export function ChartView({ ref, input, extent, level, shade, lines, centers, selectedId, tagLevels, onSelect, onMove, children }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const [view, setView] = useState<{ extent: Bounds; t: Transform } | null>(null);
  const [basemap, setBasemap] = useState<Basemap | null>(null);
  const [cursor, setCursor] = useState<LatLon | null>(null);
  const [draft, setDraft] = useState<{ id: string; points: LatLon[] } | null>(null);
  const pointers = useRef(new Map<number, [number, number]>());
  const drag = useRef<Drag | null>(null);

  useEffect(() => {
    let live = true;
    void import('@/lib/chart/basemap.json').then((m) => {
      if (live) setBasemap(m.default as Basemap);
    });
    const el = boxRef.current!;
    const watch = new ResizeObserver(() => setSize([el.clientWidth, el.clientHeight]));
    watch.observe(el);
    return () => {
      live = false;
      watch.disconnect();
    };
  }, []);

  const pr = useMemo(() => lambert(extent, WORLD[0], WORLD[1]), [extent]);
  const [w, h] = size;
  const fit = useMemo<Transform>(() => {
    const k = Math.max(w / WORLD[0], h / WORLD[1]) || 1;
    return { k, x: (w - WORLD[0] * k) / 2, y: (h - WORLD[1] * k) / 2 };
  }, [w, h]);
  // 换区域后回到初始视野；同一区域内保留用户的平移和缩放
  const t = view && view.extent === extent ? view.t : fit;

  const zoomAt = useCallback(
    (px: number, py: number, factor: number) => {
      setView((prev) => {
        const cur = prev && prev.extent === extent ? prev.t : fit;
        const k = Math.max(fit.k * 0.55, Math.min(fit.k * 12, cur.k * factor));
        const r = k / cur.k;
        return { extent, t: { k, x: px - (px - cur.x) * r, y: py - (py - cur.y) * r } };
      });
    },
    [extent, fit],
  );

  useEffect(() => {
    const el = boxRef.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = el.getBoundingClientRect();
      zoomAt(e.clientX - b.left, e.clientY - b.top, Math.exp(-e.deltaY * 0.0016));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomAt]);

  const base = useMemo<Scene['base']>(() => {
    if (!basemap) return null;
    // 底图范围取得比图面大，平移时不露边
    const wide = { south: Math.max(-10, extent.south - 25), north: Math.min(88, extent.north + 28), west: extent.west - 45, east: extent.east + 45 };
    const p = basemapPaths(basemap, wide, pr.forward);
    return {
      land: new Path2D(p.land),
      coast: new Path2D(p.coast),
      china: new Path2D(p.china),
      province: new Path2D(p.province),
      dashes: new Path2D(p.dashes),
      grid: new Path2D(graticule({ south: Math.max(-10, wide.south), north: Math.min(80, wide.north), west: Math.floor(wide.west / 10) * 10, east: Math.ceil(wide.east / 10) * 10 }, pr.forward)),
    };
  }, [basemap, extent, pr]);
  const contours = useMemo(() => (input && w ? buildContours(input, level, pr) : null), [input, level, pr, w]);
  const barbs = useMemo(() => (input && w ? buildBarbs(input, level, pr, t.k) : null), [input, level, pr, t.k, w]);
  const shadeMap = useMemo(() => {
    if (!input || shade === 'none' || !w) return null;
    const field = shadeField(input, level, shade);
    return field && paintShade(field, shade, pr, SHADE_BOX);
  }, [input, level, shade, pr, w]);
  const scene = useMemo<Scene>(
    () => ({
      base,
      contours,
      barbs,
      shade: shadeMap,
      centers: centers.map((c) => {
        const [x, y] = pr.forward(c.lat, c.lon);
        return { x, y, c };
      }),
    }),
    [base, contours, barbs, shadeMap, centers, pr],
  );

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx || !w || !h) return;
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      paint(ctx, scene, t, w, h, dpr);
    });
    return () => cancelAnimationFrame(id);
  }, [scene, t, w, h]);

  const glyph = w < 640 ? 0.9 : 1.08;
  const drawn = useMemo(
    () =>
      lines.map((line) => {
        const source = draft?.id === line.id ? draft.points : line.points;
        const pts = source.map(([la, lo]) => {
          const [x, y] = pr.forward(la, lo);
          return [x * t.k, y * t.k] as [number, number];
        });
        return {
          line,
          shapes: mergeShapes(lineShapes(line.kind, line.level, pts, glyph)),
          spine: pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(''),
          head: pts[0],
        };
      }),
    [lines, draft, pr, t.k, glyph],
  );

  const selected = lines.find((l) => l.id === selectedId);
  const handles = useMemo(() => {
    if (!selected) return [];
    if (draft?.id === selected.id) return draft.points;
    return simplify(selected.points, 30);
  }, [selected, draft]);

  useImperativeHandle(ref, () => ({
    toPng: async (caption) => {
      const canvas = document.createElement('canvas');
      canvas.width = w * 2;
      canvas.height = h * 2;
      const ctx = canvas.getContext('2d')!;
      paint(ctx, scene, t, w, h, 2);
      ctx.setTransform(2, 0, 0, 2, 2 * t.x, 2 * t.y);
      ctx.lineCap = ctx.lineJoin = 'round';
      for (const { shapes } of drawn) {
        for (const pass of ['halo', 'ink']) {
          for (const s of shapes) {
            const p = new Path2D(s.d);
            if (pass === 'halo' && s.stroke) {
              ctx.strokeStyle = 'rgba(251,248,241,0.75)';
              ctx.lineWidth = (s.width ?? 1) + 3;
              ctx.stroke(p);
            } else if (pass === 'ink' && s.fill) {
              ctx.fillStyle = s.fill;
              ctx.fill(p);
            } else if (pass === 'ink' && s.stroke) {
              ctx.strokeStyle = s.stroke;
              ctx.lineWidth = s.width ?? 1;
              ctx.stroke(p);
            }
          }
        }
      }
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      ctx.font = '600 13px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(caption).width;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(12, h - 42, tw + 24, 30);
      ctx.strokeStyle = '#1f2a2d';
      ctx.lineWidth = 1;
      ctx.strokeRect(12.5, h - 41.5, tw + 23, 29);
      ctx.fillStyle = '#1f2a2d';
      ctx.fillText(caption, 24, h - 26);
      return new Promise<Blob>((ok, bad) => canvas.toBlob((b) => (b ? ok(b) : bad(new Error('生成图片失败'))), 'image/png'));
    },
  }));

  const local = (e: ReactPointerEvent): [number, number] => {
    const b = boxRef.current!.getBoundingClientRect();
    return [e.clientX - b.left, e.clientY - b.top];
  };
  const toGeo = (x: number, y: number): LatLon => pr.inverse((x - t.x) / t.k, (y - t.y) / t.k);

  const down = (e: ReactPointerEvent) => {
    const el = e.target as Element;
    if (el.closest('[data-ui]')) return;
    boxRef.current!.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    const handle = el.closest<SVGElement>('[data-handle]');
    if (handle && selected) {
      drag.current = { mode: 'handle', id: selected.id, index: Number(handle.dataset.handle), points: handles.slice() };
    } else {
      drag.current = { mode: 'pan', moved: pointers.current.size > 1, line: el.closest<SVGElement>('[data-line]')?.dataset.line ?? null };
    }
  };

  const move = (e: ReactPointerEvent) => {
    const here = local(e);
    setCursor(toGeo(...here));
    const prev = pointers.current.get(e.pointerId);
    const d = drag.current;
    if (!prev || !d) return;
    if (d.mode === 'handle') {
      d.points = d.points.map((p, i) => (i === d.index ? toGeo(...here) : p));
      setDraft({ id: d.id, points: d.points });
      return;
    }
    const others = [...pointers.current].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
    pointers.current.set(e.pointerId, here);
    if (others.length) {
      const [ox, oy] = others[0];
      const before = Math.hypot(prev[0] - ox, prev[1] - oy);
      const after = Math.hypot(here[0] - ox, here[1] - oy);
      if (before > 10 && after > 10) zoomAt((here[0] + ox) / 2, (here[1] + oy) / 2, after / before);
      return;
    }
    const [dx, dy] = [here[0] - prev[0], here[1] - prev[1]];
    if (!d.moved && Math.hypot(dx, dy) < 4) {
      pointers.current.set(e.pointerId, prev);
      return;
    }
    d.moved = true;
    setView({ extent, t: { k: t.k, x: t.x + dx, y: t.y + dy } });
  };

  const up = (e: ReactPointerEvent) => {
    pointers.current.delete(e.pointerId);
    const d = drag.current;
    if (pointers.current.size) return;
    drag.current = null;
    if (d?.mode === 'handle') {
      if (draft) onMove(d.id, d.points);
      setDraft(null);
    } else if (d && !d.moved) onSelect(d.line);
  };

  const readout = useMemo(() => {
    if (!cursor || !input) return null;
    const g = new Grid(input.lats, input.lons);
    const lev = input.levels[level];
    const at = (f?: ArrayLike<number>) => (f ? g.sample(f as number[], ...cursor) : NaN);
    const z = at(lev?.z);
    const [u, v] = [at(lev?.u), at(lev?.v)];
    if (z !== z && u !== u) return null;
    const speed = Math.hypot(u, v);
    const dir = Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360);
    return [
      z === z && (level === 'surface' ? `${z.toFixed(1)} hPa` : `${Math.round(z)} gpm`),
      speed === speed && `${dir}° ${speed.toFixed(1)} m/s`,
    ].filter(Boolean) as string[];
  }, [cursor, input, level]);
  const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;

  return (
    <div
      ref={boxRef}
      className="relative h-full w-full cursor-grab touch-none overflow-hidden bg-sea select-none active:cursor-grabbing"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={() => setCursor(null)}
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />
      <svg className="absolute inset-0 h-full w-full" role="img" aria-label={`天气图，共 ${lines.length} 条分析线，明细见结果列表`}>
        <g transform={`translate(${t.x} ${t.y})`} strokeLinejoin="round" strokeLinecap="round">
          {drawn.map(({ line, shapes, spine, head }) => (
            <g key={line.id} data-line={line.id} className="cursor-pointer">
              {line.id === selectedId && <path d={spine} fill="none" stroke="#f2b632" strokeOpacity={0.55} strokeWidth={15} />}
              {shapes.map((s, i) => s.stroke && <path key={`h${i}`} d={s.d} fill="none" stroke={INK.land} strokeOpacity={0.75} strokeWidth={(s.width ?? 1) + 3} />)}
              {shapes.map((s, i) => (
                <path key={i} d={s.d} fill={s.fill ?? 'none'} stroke={s.stroke} strokeWidth={s.width} />
              ))}
              <path d={spine} fill="none" stroke="transparent" strokeWidth={18} pointerEvents="stroke" />
              {tagLevels && line.level !== 'surface' && head && (
                <text x={head[0]} y={head[1] - 9} textAnchor="middle" fontSize={11} fontWeight={600} fill={INK.text} stroke={INK.land} strokeWidth={3} paintOrder="stroke">
                  {line.level}
                </text>
              )}
            </g>
          ))}
          {handles.map(([la, lo], i) => {
            const [x, y] = pr.forward(la, lo);
            return (
              <g key={i} data-handle={i} className="cursor-move">
                <circle cx={x * t.k} cy={y * t.k} r={13} fill="transparent" />
                <circle cx={x * t.k} cy={y * t.k} r={4.5} fill="#fff" stroke={INK.text} strokeWidth={1.6} />
              </g>
            );
          })}
        </g>
      </svg>

      <div data-ui className="absolute right-3 bottom-3 flex flex-col items-end gap-2">
        {shade !== 'none' && shadeMap && <ShadeLegend shade={shade} masked={!!input?.surfacePressure && (level !== 'surface' || shade === 'thse' || shade === 'temp')} />}
        <div className="flex items-center gap-2">
          {cursor && readout && (
            <p className="hidden rounded bg-white/90 px-2 py-1 text-xs text-ink tabular-nums sm:block">
              {Math.abs(cursor[0]).toFixed(1)}°{cursor[0] >= 0 ? 'N' : 'S'} {Math.abs(wrap(cursor[1])).toFixed(1)}°{wrap(cursor[1]) >= 0 ? 'E' : 'W'}
              {readout.map((x) => (
                <span key={x} className="ml-2.5 whitespace-nowrap">
                  {x}
                </span>
              ))}
            </p>
          )}
          <div className="flex overflow-hidden rounded border border-rule bg-white">
            {(
              [
                ['−', '缩小', () => zoomAt(w / 2, h / 2, 1 / 1.4)],
                ['+', '放大', () => zoomAt(w / 2, h / 2, 1.4)],
                ['⤢', '恢复初始视野', () => setView(null)],
              ] as [string, string, () => void][]
            ).map(([text, name, run]) => (
              <button key={name} type="button" aria-label={name} title={name} onClick={run} className="h-9 w-9 border-l border-rule text-base text-ink first:border-l-0 hover:bg-accent-soft">
                {text}
              </button>
            ))}
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}

function ShadeLegend({ shade, masked }: { shade: Exclude<ShadeKey, 'none'>; masked: boolean }) {
  const { name, unit, steps } = RAMPS[shade];
  const every = steps.length > 10 ? 6 : 1;
  return (
    <div className="rounded bg-white/90 px-2 py-1.5 text-[11px] leading-none text-ink">
      <p className="mb-1.5">
        {name}（{unit}）
      </p>
      <div className="flex">
        {steps.map(([v, color], i) => (
          <span key={v} className={every === 1 ? 'w-7' : 'w-2'}>
            <span className="block h-2.5" style={{ background: color }} />
            <span className="mt-1 block h-3 whitespace-nowrap tabular-nums">{i % every === 0 ? v : ''}</span>
          </span>
        ))}
      </div>
      {masked && <p className="mt-1 text-mute">空白处地面高于该等压面</p>}
    </div>
  );
}
