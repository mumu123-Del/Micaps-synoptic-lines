import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Fields, LineType, LINE_META, Chain, Detection,
  LON_MIN, LON_MAX, LAT_MIN, LAT_MAX, NX, NY,
  lonAt, latAt, idx, sampleField, marchingSquares, chainSegments, niceLevels,
} from "../lib/meteo";
import { LAND_POLYGONS } from "../lib/land";

export interface HoverInfo {
  lon: number;
  lat: number;
  h: number;
  t: number;
  vort: number;
  div: number;
}

export interface ChainRef {
  lt: LineType;
  index: number;
}

interface Props {
  fields: Fields;
  detections: Record<LineType, Detection>;
  show: Record<LineType, boolean>;
  selectedLine: LineType | null;
  activeChain: ChainRef | null;
  showContours: boolean;
  showBarbs: boolean;
  showGrid: boolean;
  onHover?: (info: HoverInfo | null) => void;
  onPickLine?: (ref: ChainRef | null) => void;
}

interface Layout {
  w: number;
  h: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  plotW: number;
  plotH: number;
  X: (lon: number) => number;
  Y: (lat: number) => number;
  lonAtX: (x: number) => number;
  latAtY: (y: number) => number;
}

function makeLayout(w: number, h: number): Layout {
  const compact = w < 560;
  const padL = compact ? 36 : 48;
  const padR = 12;
  const padT = 14;
  const padB = compact ? 26 : 32;
  const plotW = Math.max(20, w - padL - padR);
  const plotH = Math.max(20, h - padT - padB);
  return {
    w, h, padL, padR, padT, padB, plotW, plotH,
    X: (lon) => padL + ((lon - LON_MIN) / (LON_MAX - LON_MIN)) * plotW,
    Y: (lat) => padT + (1 - (lat - LAT_MIN) / (LAT_MAX - LAT_MIN)) * plotH,
    lonAtX: (x) => LON_MIN + ((x - padL) / plotW) * (LON_MAX - LON_MIN),
    latAtY: (y) => LAT_MIN + (1 - (y - padT) / plotH) * (LAT_MAX - LAT_MIN),
  };
}

const LINE_ORDER: LineType[] = ["trough", "shear", "conv", "front"];

// 线型样式：线宽、虚线、端点
const LINE_STYLE: Record<LineType, { width: number; dash: number[]; cap: CanvasLineCap }> = {
  trough: { width: 2.1, dash: [9, 4], cap: "butt" },
  shear: { width: 2.1, dash: [12, 4, 2.5, 4], cap: "butt" },
  conv: { width: 2.6, dash: [0.1, 4.2], cap: "round" },
  front: { width: 2.3, dash: [], cap: "round" },
};

interface Mark {
  x: number;
  y: number;
  tx: number;
  ty: number;
}

/** 沿屏幕折线按固定弧长间隔取点，并返回各点的单位切向量 */
function marksAlong(pts: [number, number][], spacing: number): Mark[] {
  const parts: { x1: number; y1: number; x2: number; y2: number; l: number }[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dy = pts[i][1] - pts[i - 1][1];
    const l = Math.hypot(dx, dy);
    if (l < 1e-6) continue;
    parts.push({ x1: pts[i - 1][0], y1: pts[i - 1][1], x2: pts[i][0], y2: pts[i][1], l });
    total += l;
  }
  const out: Mark[] = [];
  if (!total) return out;
  const first = Math.min(total / 2, spacing * 0.6);
  for (let s = first; s < total; s += spacing) {
    let acc = 0;
    for (const g of parts) {
      if (s <= acc + g.l) {
        const t = (s - acc) / g.l;
        out.push({
          x: g.x1 + (g.x2 - g.x1) * t,
          y: g.y1 + (g.y2 - g.y1) * t,
          tx: (g.x2 - g.x1) / g.l,
          ty: (g.y2 - g.y1) / g.l,
        });
        break;
      }
      acc += g.l;
    }
  }
  return out;
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 标准风羽：杆指向风的来向，短羽 5 kt、长羽 10 kt、三角旗 50 kt */
function drawBarb(ctx: CanvasRenderingContext2D, x: number, y: number, u: number, v: number) {
  const spd = Math.hypot(u, v);
  if (spd < 0.8) return;
  const kt = spd * 1.94384;
  if (kt < 2.5) {
    ctx.beginPath();
    ctx.arc(x, y, 2.4, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }
  const from = Math.atan2(-v, u) + Math.PI; // 来向（canvas y 向下）
  const dx = Math.cos(from), dy = Math.sin(from);
  const len = 23;
  // 羽片方向：流向左侧偏转 60°（北半球惯例）
  const flowX = -dx, flowY = -dy;
  const fx = 0.5 * flowX + 0.866 * flowY;
  const fy = -0.866 * flowX + 0.5 * flowY;

  let pennants = Math.floor(kt / 50);
  let rem = kt - pennants * 50;
  let longs = Math.floor(rem / 10);
  rem -= longs * 10;
  let shorts = rem >= 5 ? 1 : 0;
  // 杆长有限：符号总数不超过 4 个
  while (pennants + longs + shorts > 4) {
    if (shorts > 0) shorts -= 1;
    else if (longs > 0) longs -= 1;
    else break;
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + dx * len, y + dy * len);
  ctx.stroke();

  const symbols: number[] = [];
  for (let n = 0; n < pennants; n++) symbols.push(3);
  for (let n = 0; n < longs; n++) symbols.push(2);
  for (let n = 0; n < shorts; n++) symbols.push(1);

  let cursor = len - 2;
  for (const sym of symbols) {
    const px = x + dx * cursor, py = y + dy * cursor;
    if (sym === 3) {
      const bx = x + dx * (cursor - 7.5), by = y + dy * (cursor - 7.5);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(bx, by);
      ctx.lineTo(px + fx * 8.2, py + fy * 8.2);
      ctx.closePath();
      ctx.fill();
      cursor -= 9.5;
    } else {
      const size = sym === 2 ? 8.2 : 4.2;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + fx * size, py + fy * size);
      ctx.stroke();
      cursor -= 4.8;
    }
    if (cursor < 3) break;
  }
  ctx.restore();
}

export default function MapView({
  fields, detections, show, selectedLine, activeChain,
  showContours, showBarbs, showGrid, onHover, onPickLine,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  const hitRef = useRef<{ lt: LineType; index: number; pts: [number, number][] }[]>([]);
  const lastEmitRef = useRef(0);
  const [size, setSize] = useState({ w: 760, h: 520 });

  // 自适应尺寸（画布绝对定位，观察容器即可，不会形成回环）
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      const next = { w: Math.max(280, Math.round(r.width)), h: Math.max(240, Math.round(r.height)) };
      setSize((prev) => (prev.w === next.w && prev.h === next.h ? prev : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(() => makeLayout(size.w, size.h), [size.w, size.h]);

  // 底图等值线：随场或开关变化，与交互无关
  const iso = useMemo(() => {
    if (!showContours) return null;
    let hMin = Infinity, hMax = -Infinity, tMin = Infinity, tMax = -Infinity;
    for (let k = 0; k < fields.h.length; k++) {
      const hv = fields.h[k], tv = fields.t[k];
      if (hv < hMin) hMin = hv;
      if (hv > hMax) hMax = hv;
      if (tv < tMin) tMin = tv;
      if (tv > tMax) tMax = tv;
    }
    const hLevels = niceLevels(hMin, hMax, 7);
    const tLevels = niceLevels(tMin, tMax, 6);
    const byLength = (a: Chain, b: Chain) => b.lengthKm - a.lengthKm;
    return {
      h: hLevels.map((level) => ({
        level,
        chains: chainSegments(marchingSquares(fields.h, level)).filter((c) => c.lengthKm >= 150).sort(byLength),
      })),
      t: tLevels.map((level) => ({
        level,
        chains: chainSegments(marchingSquares(fields.t, level)).filter((c) => c.lengthKm >= 200).sort(byLength),
      })),
    };
  }, [fields, showContours]);

  const drawBase = useCallback(() => {
    const canvas = baseRef.current;
    if (!canvas) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const { w, h, padL, padT, plotW, plotH, X, Y, lonAtX, latAtY } = layout;
    const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const plotR = padL + plotW, plotB = padT + plotH;
    const lonStep = plotW < 380 ? 20 : 10;
    const latStep = plotH < 230 ? 20 : 10;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);

    // 绘图区裁切
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    // 海洋底色
    const sea = ctx.createLinearGradient(0, padT, 0, plotB);
    sea.addColorStop(0, "#eaf2fb");
    sea.addColorStop(1, "#d8e6f4");
    ctx.fillStyle = sea;
    ctx.fillRect(padL, padT, plotW, plotH);

    // 陆地（Natural Earth 1:110m，见 src/lib/land.ts）
    ctx.fillStyle = "#f7f2e6";
    ctx.strokeStyle = "#a9b6c5";
    ctx.lineWidth = 1;
    ctx.lineJoin = "round";
    for (const ring of LAND_POLYGONS) {
      ctx.beginPath();
      for (let i = 0; i < ring.length; i++) {
        const px = X(ring[i][0]), py = Y(ring[i][1]);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // 经纬网
    if (showGrid) {
      ctx.strokeStyle = "rgba(100,116,139,0.22)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      for (let lon = Math.ceil(LON_MIN / lonStep) * lonStep; lon <= LON_MAX + 1e-6; lon += lonStep) {
        ctx.moveTo(X(lon), padT);
        ctx.lineTo(X(lon), plotB);
      }
      for (let lat = Math.ceil(LAT_MIN / latStep) * latStep; lat <= LAT_MAX + 1e-6; lat += latStep) {
        ctx.moveTo(padL, Y(lat));
        ctx.lineTo(plotR, Y(lat));
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 高度场 / 温度场等值线
    if (iso) {
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(51,65,85,0.46)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const group of iso.h) {
        for (const c of group.chains) {
          for (let i = 0; i < c.pts.length; i++) {
            const px = X(c.pts[i][0]), py = Y(c.pts[i][1]);
            if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
        }
      }
      ctx.stroke();

      ctx.strokeStyle = "rgba(194,65,12,0.42)";
      ctx.beginPath();
      for (const group of iso.t) {
        for (const c of group.chains) {
          for (let i = 0; i < c.pts.length; i++) {
            const px = X(c.pts[i][0]), py = Y(c.pts[i][1]);
            if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
        }
      }
      ctx.stroke();
    }

    // 风羽
    if (showBarbs) {
      const step = plotW < 420 ? 10 : 8;
      ctx.strokeStyle = "rgba(51,65,85,0.86)";
      ctx.fillStyle = "rgba(51,65,85,0.86)";
      ctx.lineWidth = 1;
      for (let j = Math.floor(step / 2); j < NY; j += step) {
        for (let i = Math.floor(step / 2); i < NX; i += step) {
          const k = idx(i, j);
          drawBarb(ctx, X(lonAt(i)), Y(latAt(j)), fields.u[k], fields.v[k]);
        }
      }
    }

    // 识别线
    const visible = LINE_ORDER.filter((t) => show[t]);
    const drawOrder = [
      ...visible.filter((t) => t !== selectedLine),
      ...visible.filter((t) => t === selectedLine),
    ];
    const hits: { lt: LineType; index: number; pts: [number, number][] }[] = [];

    for (const lt of drawOrder) {
      const meta = LINE_META[lt];
      const st = LINE_STYLE[lt];
      const chains = detections[lt].chains;
      const focused = selectedLine === lt;
      const dimmed = selectedLine !== null && !focused;
      const alpha = dimmed ? 0.42 : 1;
      const width = focused ? st.width + 0.9 : st.width;

      // 先收集屏幕坐标，供绘制、符号布置与点击命中共用
      const projected = chains.map((c: Chain) => c.pts.map((p) => [X(p[0]), Y(p[1])] as [number, number]));
      projected.forEach((pts, index) => hits.push({ lt, index, pts }));

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = meta.color;
      ctx.fillStyle = meta.color;
      ctx.lineWidth = width;
      ctx.lineCap = st.cap;
      ctx.lineJoin = "round";
      ctx.setLineDash(st.dash);

      // 高亮折线的白色衬底
      if (activeChain && activeChain.lt === lt && projected[activeChain.index]) {
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = "rgba(255,255,255,0.92)";
        ctx.lineWidth = width + 5;
        ctx.setLineDash([]);
        ctx.lineCap = "round";
        ctx.beginPath();
        const pts = projected[activeChain.index];
        for (let i = 0; i < pts.length; i++) {
          if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]); else ctx.lineTo(pts[i][0], pts[i][1]);
        }
        ctx.stroke();
        ctx.restore();
      }

      ctx.beginPath();
      for (const pts of projected) {
        for (let i = 0; i < pts.length; i++) {
          if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]); else ctx.lineTo(pts[i][0], pts[i][1]);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // 锋线：沿折线等距加三角（冷锋）/半圆（暖锋）标记
      if (lt === "front") {
        const offDeg = 1.1 / (LAT_MAX - LAT_MIN);
        for (const pts of projected) {
          if (pts.length < 2) continue;
          const marks = marksAlong(pts, 34);
          if (!marks.length) continue;

          // 逐点判定暖空气一侧（法向取切向的右手侧）
          const warmSide = marks.map((m) => {
            const nx = -m.ty, ny = m.tx;
            const off = offDeg * plotH;
            const lonA = lonAtX(m.x + nx * off), latA = latAtY(m.y + ny * off);
            const lonB = lonAtX(m.x - nx * off), latB = latAtY(m.y - ny * off);
            if (lonA < LON_MIN || lonA > LON_MAX || latA < LAT_MIN || latA > LAT_MAX ||
                lonB < LON_MIN || lonB > LON_MAX || latB < LAT_MIN || latB > LAT_MAX) return 0;
            const d = sampleField(fields.t, lonA, latA) - sampleField(fields.t, lonB, latB);
            return Math.abs(d) < 0.05 ? 0 : d > 0 ? 1 : -1;
          });

          // 法向风分量（指向暖侧为正）：为正说明冷空气推动锋面 → 冷锋型三角；否则为暖锋型半圆
          let vote = 0;
          marks.forEach((m, n) => {
            const s = warmSide[n] || 1;
            const nx = -m.ty * s, ny = m.tx * s;
            const lon = lonAtX(m.x), lat = latAtY(m.y);
            if (lon < LON_MIN || lon > LON_MAX || lat < LAT_MIN || lat > LAT_MAX) return;
            vote += sampleField(fields.u, lon, lat) * nx - sampleField(fields.v, lon, lat) * ny;
          });
          const coldType = vote >= 0;

          ctx.beginPath();
          marks.forEach((m, n) => {
            const s = warmSide[n] || 1;
            // 标记朝向：冷锋指向暖侧（移动方向），暖锋指向冷侧
            const dir = coldType ? s : -s;
            const nx = -m.ty * dir, ny = m.tx * dir;
            if (coldType) {
              const half = 4.2;
              ctx.moveTo(m.x - m.tx * half, m.y - m.ty * half);
              ctx.lineTo(m.x + nx * 7.2, m.y + ny * 7.2);
              ctx.lineTo(m.x + m.tx * half, m.y + m.ty * half);
              ctx.closePath();
            } else {
              // 半圆（两段三次贝塞尔逼近）
              const r = 4.3, k = 0.5523 * r;
              const ax = m.x + m.tx * r, ay = m.y + m.ty * r;
              const bx = m.x + nx * r, by = m.y + ny * r;
              const cx = m.x - m.tx * r, cy = m.y - m.ty * r;
              ctx.moveTo(ax, ay);
              ctx.bezierCurveTo(ax + nx * k, ay + ny * k, bx + m.tx * k, by + m.ty * k, bx, by);
              ctx.bezierCurveTo(bx - m.tx * k, by - m.ty * k, cx + nx * k, cy + ny * k, cx, cy);
              ctx.closePath();
            }
          });
          ctx.fill();
        }
      }
      ctx.restore();
    }

    hitRef.current = hits;
    ctx.restore(); // 取消裁切

    // 等值线数值标注：沿切线旋转、白底遮挡，带重叠避让
    if (iso) {
      const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
      const overlaps = (r: { x1: number; y1: number; x2: number; y2: number }) =>
        placed.some((p) => !(r.x2 < p.x1 - 3 || r.x1 > p.x2 + 3 || r.y2 < p.y1 - 3 || r.y1 > p.y2 + 3));
      const margin = 30;
      const labelFamily = "600 10.5px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.save();
      ctx.font = labelFamily;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const annotate = (chains: Chain[], level: number, fill: string, minChainPx: number) => {
        const text = `${Math.round(level)}`;
        const tw = ctx.measureText(text).width + 9;
        const th = 15;
        for (const c of chains.slice(0, 3)) {
          const pts = c.pts.map((p) => [X(p[0]), Y(p[1])] as [number, number]);
          let len = 0;
          for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
          if (len < minChainPx) continue;
          const marks = marksAlong(pts, 9);
          if (!marks.length) continue;
          const mid = (marks.length - 1) / 2;
          const cands = marks.filter((m) => m.x > padL + margin && m.x < plotR - margin && m.y > padT + margin && m.y < plotB - margin);
          cands.sort((a, b) => Math.abs(marks.indexOf(a) - mid) - Math.abs(marks.indexOf(b) - mid));
          for (const m of cands) {
            let ang = Math.atan2(m.ty, m.tx);
            if (ang > Math.PI / 2) ang -= Math.PI;
            else if (ang < -Math.PI / 2) ang += Math.PI;
            const cos = Math.cos(ang), sin = Math.sin(ang);
            const hw = (tw / 2) * Math.abs(cos) + (th / 2) * Math.abs(sin);
            const hh = (tw / 2) * Math.abs(sin) + (th / 2) * Math.abs(cos);
            const rect = { x1: m.x - hw, y1: m.y - hh, x2: m.x + hw, y2: m.y + hh };
            if (overlaps(rect)) continue;
            if (rect.x1 < padL + 4 || rect.x2 > plotR - 4 || rect.y1 < padT + 4 || rect.y2 > plotB - 4) continue;
            placed.push(rect);
            ctx.save();
            ctx.translate(m.x, m.y);
            ctx.rotate(ang);
            ctx.fillStyle = "rgba(255,255,255,0.88)";
            roundedRect(ctx, -tw / 2, -th / 2, tw, th, 4);
            ctx.fill();
            ctx.fillStyle = fill;
            ctx.fillText(text, 0, 0.5);
            ctx.restore();
            break;
          }
        }
      };

      for (const group of iso.t) annotate(group.chains, group.level, "rgba(154,52,18,0.9)", 78);
      for (const group of iso.h) annotate(group.chains, group.level, "rgba(30,41,59,0.94)", 62);
      ctx.restore();
    }

    // 坐标轴标注
    ctx.font = "10px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
    ctx.fillStyle = "#64748b";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let lon = Math.ceil(LON_MIN / lonStep) * lonStep; lon <= LON_MAX - 1e-6; lon += lonStep) {
      const px = X(lon);
      if (px < padL + 14 || px > plotR - 14) continue;
      ctx.fillText(`${lon}°E`, px, plotB + 7);
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let lat = Math.ceil(LAT_MIN / latStep) * latStep; lat <= LAT_MAX - 1e-6; lat += latStep) {
      const py = Y(lat);
      if (py < padT + 8 || py > plotB - 8) continue;
      ctx.fillText(`${lat}°N`, padL - 7, py);
    }

    // 图框
    ctx.strokeStyle = "#8494a8";
    ctx.lineWidth = 1.1;
    ctx.strokeRect(padL, padT, plotW, plotH);
  }, [fields, detections, show, selectedLine, activeChain, iso, showBarbs, showGrid, layout]);

  const drawOverlay = useCallback(() => {
    const canvas = overlayRef.current;
    if (!canvas) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const { w, h, padT, plotW, plotH, padL } = layout;
    const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const hv = hoverRef.current;
    if (!hv) return;

    ctx.strokeStyle = "rgba(15,23,42,0.42)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(hv.x, padT);
    ctx.lineTo(hv.x, padT + plotH);
    ctx.moveTo(padL, hv.y);
    ctx.lineTo(padL + plotW, hv.y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(hv.x, hv.y, 4, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255,255,255,0.95)";
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }, [layout]);

  useEffect(() => { drawBase(); }, [drawBase]);
  useEffect(() => { drawOverlay(); }, [drawOverlay]);

  const insidePlot = (x: number, y: number) =>
    x >= layout.padL && x <= layout.padL + layout.plotW && y >= layout.padT && y <= layout.padT + layout.plotH;

  const handleMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!insidePlot(x, y)) {
      if (hoverRef.current) {
        hoverRef.current = null;
        drawOverlay();
        onHover?.(null);
      }
      return;
    }
    hoverRef.current = { x, y };
    drawOverlay();
    const now = performance.now();
    if (now - lastEmitRef.current > 40) {
      lastEmitRef.current = now;
      const lon = layout.lonAtX(x), lat = layout.latAtY(y);
      onHover?.({
        lon, lat,
        h: sampleField(fields.h, lon, lat),
        t: sampleField(fields.t, lon, lat),
        vort: sampleField(fields.vort, lon, lat),
        div: sampleField(fields.div, lon, lat),
      });
    }
  };

  const handleLeave = () => {
    if (!hoverRef.current) return;
    hoverRef.current = null;
    drawOverlay();
    onHover?.(null);
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onPickLine) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!insidePlot(x, y)) return;
    let best: ChainRef | null = null;
    let bestD = 9;
    for (const hit of hitRef.current) {
      const pts = hit.pts;
      for (let i = 1; i < pts.length; i++) {
        const d = distToSegment(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
        if (d < bestD) {
          bestD = d;
          best = { lt: hit.lt, index: hit.index };
        }
      }
    }
    onPickLine(best);
  };

  return (
    <div ref={wrapRef} className="relative h-full w-full select-none">
      <canvas
        ref={baseRef}
        id="synoptic-map-canvas"
        aria-label="天气系统线客观分析图"
        role="img"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />
      <canvas
        ref={overlayRef}
        className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
        onPointerMove={handleMove}
        onPointerLeave={handleLeave}
        onClick={handleClick}
      />
    </div>
  );
}
