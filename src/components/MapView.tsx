import { useEffect, useRef, useState, useCallback } from "react";
import {
  Fields, Segment, LineType, LINE_META,
  LON_MIN, LON_MAX, LAT_MIN, LAT_MAX, NX, NY,
  CHINA_OUTLINE, TAIWAN, HAINAN, lonAt, latAt, idx,
  marchingSquares,
} from "../lib/meteo";

interface Props {
  fields: Fields;
  show: Record<LineType, boolean>;
  thresholds: Record<LineType, number>;
  showContours: boolean;
  showBarbs: boolean;
  showGrid: boolean;
  selectedLine: LineType | null;
  onHover?: (info: { lon: number; lat: number; h: number; t: number; vort: number; div: number } | null) => void;
  onSelectLine?: (t: LineType) => void;
}

export default function MapView({ fields, show, thresholds, showContours, showBarbs, showGrid, selectedLine, onHover, onSelectLine }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 900, h: 560 });
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);

  // 自适应尺寸
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.max(320, r.width), h: Math.max(280, r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const W = size.w, H = size.h;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padL = 44, padR = 16, padT = 18, padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const X = (lon: number) => padL + ((lon - LON_MIN) / (LON_MAX - LON_MIN)) * plotW;
    const Y = (lat: number) => padT + (1 - (lat - LAT_MIN) / (LAT_MAX - LAT_MIN)) * plotH;
    const gx = (gi: number) => X(lonAt(gi));
    const gy = (gj: number) => Y(latAt(gj));

    // 背景：海洋渐变
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#eef4fb");
    bg.addColorStop(1, "#dbe8f5");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 陆地填充（中国）
    const drawPoly = (pts: [number, number][], fill: string, stroke: string) => {
      ctx.beginPath();
      pts.forEach(([lon, lat], i) => {
        const x = X(lon), y = Y(lat);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };
    drawPoly(CHINA_OUTLINE, "#fdf6e3", "#94a3b8");
    drawPoly(TAIWAN, "#fdf6e3", "#94a3b8");
    drawPoly(HAINAN, "#fdf6e3", "#94a3b8");

    // 经纬网格
    if (showGrid) {
      ctx.strokeStyle = "rgba(100,116,139,0.22)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.font = "10px sans-serif";
      ctx.fillStyle = "#64748b";
      for (let lon = 80; lon <= 130; lon += 10) {
        ctx.beginPath(); ctx.moveTo(X(lon), padT); ctx.lineTo(X(lon), padT + plotH); ctx.stroke();
        ctx.fillText(lon + "°E", X(lon) - 12, padT + plotH + 16);
      }
      for (let lat = 20; lat <= 50; lat += 10) {
        ctx.beginPath(); ctx.moveTo(padL, Y(lat)); ctx.lineTo(padL + plotW, Y(lat)); ctx.stroke();
        ctx.fillText(lat + "°N", 8, Y(lat) + 3);
      }
      ctx.setLineDash([]);
    }

    // 背景等值线（高度场）
    if (showContours) {
      ctx.strokeStyle = "rgba(71,85,105,0.35)";
      ctx.lineWidth = 1;
      const base = Math.floor(Math.min(...fields.h) / 40) * 40;
      for (let lvl = base; lvl < base + 400; lvl += 40) {
        const segs = marchingSquares(fields.h, lvl);
        ctx.beginPath();
        for (const s of segs) {
          ctx.moveTo(gx(s.x1), gy(s.y1));
          ctx.lineTo(gx(s.x2), gy(s.y2));
        }
        ctx.stroke();
      }
      // 温度等值线（淡橙）
      ctx.strokeStyle = "rgba(217,119,6,0.28)";
      for (let lvl = -20; lvl <= 30; lvl += 5) {
        const segs = marchingSquares(fields.t, lvl);
        ctx.beginPath();
        for (const s of segs) {
          ctx.moveTo(gx(s.x1), gy(s.y1));
          ctx.lineTo(gx(s.x2), gy(s.y2));
        }
        ctx.stroke();
      }
    }

    // 风羽
    if (showBarbs) {
      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 1.1;
      const step = 6;
      for (let j = step; j < NY - step; j += step) {
        for (let i = step; i < NX - step; i += step) {
          const k = idx(i, j);
          const uu = fields.u[k], vv = fields.v[k];
          const spd = Math.hypot(uu, vv);
          if (spd < 2) continue;
          const x = gx(i), y = gy(j);
          const ang = Math.atan2(-vv, uu); // canvas y 向下
          const len = 12 + Math.min(10, spd * 0.35);
          const ex = x + Math.cos(ang) * len;
          const ey = y + Math.sin(ang) * len;
          ctx.beginPath();
          ctx.moveTo(x, y); ctx.lineTo(ex, ey);
          // 羽尾
          const bx = ex - Math.cos(ang) * 6, by = ey - Math.sin(ang) * 6;
          const px = Math.cos(ang + Math.PI / 2), py = Math.sin(ang + Math.PI / 2);
          ctx.moveTo(bx, by); ctx.lineTo(bx + px * 5, by + py * 5);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(x, y, 1.6, 0, Math.PI * 2);
          ctx.fillStyle = "#334155";
          ctx.fill();
        }
      }
    }

    // 识别线
    const order: LineType[] = ["trough", "shear", "conv", "front"];
    for (const lt of order) {
      if (!show[lt]) continue;
      const meta = LINE_META[lt];
      const fieldMap: Record<LineType, Float32Array> = {
        trough: fields.troughIdx, shear: fields.shearIdx, conv: fields.convIdx, front: fields.frontIdx,
      };
      const segs: Segment[] = marchingSquares(fieldMap[lt], thresholds[lt]);
      const isSel = selectedLine === lt;
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = isSel ? 3.2 : 2.2;
      ctx.globalAlpha = isSel ? 1 : 0.88;
      if (lt === "trough") ctx.setLineDash([8, 3]);
      else if (lt === "conv") ctx.setLineDash([2, 3]);
      else ctx.setLineDash([]);
      ctx.beginPath();
      for (const s of segs) {
        ctx.moveTo(gx(s.x1), gy(s.y1));
        ctx.lineTo(gx(s.x2), gy(s.y2));
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      // 锋线三角标记 / 槽线标记
      if (lt === "front" && segs.length > 20) {
        ctx.fillStyle = meta.color;
        const every = Math.max(1, Math.floor(segs.length / 40));
        for (let n = 0; n < segs.length; n += every) {
          const s = segs[n];
          const mx = gx((s.x1 + s.x2) / 2), my = gy((s.y1 + s.y2) / 2);
          const ang = Math.atan2(gy(s.y2) - gy(s.y1), gx(s.x2) - gx(s.x1));
          ctx.save();
          ctx.translate(mx, my);
          ctx.rotate(ang);
          ctx.beginPath();
          ctx.moveTo(0, 0); ctx.lineTo(-7, -4); ctx.lineTo(-7, 4); ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }
      if (lt === "trough" && segs.length > 20) {
        ctx.fillStyle = meta.color;
        const every = Math.max(1, Math.floor(segs.length / 30));
        for (let n = 0; n < segs.length; n += every) {
          const s = segs[n];
          const mx = gx((s.x1 + s.x2) / 2), my = gy((s.y1 + s.y2) / 2);
          ctx.beginPath();
          ctx.arc(mx, my, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 悬停十字
    if (hover) {
      ctx.strokeStyle = "rgba(15,23,42,0.5)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hover.x, padT); ctx.lineTo(hover.x, padT + plotH);
      ctx.moveTo(padL, hover.y); ctx.lineTo(padL + plotW, hover.y);
      ctx.stroke();
    }

    // 边框
    ctx.strokeStyle = "#64748b";
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, plotW, plotH);
  }, [fields, show, thresholds, showContours, showBarbs, showGrid, selectedLine, size, hover]);

  useEffect(() => { draw(); }, [draw]);

  const handleMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    setHover({ x: mx, y: my });
    const padL = 44, padT = 18;
    const plotW = size.w - padL - 16, plotH = size.h - padT - 30;
    const lon = LON_MIN + ((mx - padL) / plotW) * (LON_MAX - LON_MIN);
    const lat = LAT_MIN + (1 - (my - padT) / plotH) * (LAT_MAX - LAT_MIN);
    if (lon < LON_MIN || lon > LON_MAX || lat < LAT_MIN || lat > LAT_MAX) { onHover?.(null); return; }
    const i = Math.round((lon - LON_MIN) / ((LON_MAX - LON_MIN) / (NX - 1)));
    const j = Math.round((lat - LAT_MIN) / ((LAT_MAX - LAT_MIN) / (NY - 1)));
    const k = idx(Math.max(0, Math.min(NX - 1, i)), Math.max(0, Math.min(NY - 1, j)));
    onHover?.({ lon, lat, h: fields.h[k], t: fields.t[k], vort: fields.vort[k], div: fields.div[k] });
  };

  return (
    <div ref={wrapRef} className="relative h-full w-full">
      <canvas
        ref={canvasRef}
        className="block cursor-crosshair"
        onMouseMove={handleMove}
        onMouseLeave={() => { setHover(null); onHover?.(null); }}
        onClick={() => {
          // 点击图例切换选中：这里切换锋线演示
          if (onSelectLine) onSelectLine("front");
        }}
      />
    </div>
  );
}
