import { useMemo, useState, useEffect, useRef } from "react";
import MapView from "./components/MapView";
import {
  generateFields, marchingSquares, segmentsLengthKm, meanIntensity,
  LineType, LINE_META, NX, NY,
} from "./lib/meteo";

const LEVELS = [
  { id: "surface", label: "地面", sub: "10m" },
  { id: "850", label: "850 hPa", sub: "低层" },
  { id: "700", label: "700 hPa", sub: "中层" },
  { id: "500", label: "500 hPa", sub: "高层" },
];

export default function App() {
  const [level, setLevel] = useState("500");
  const [timeH, setTimeH] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [show, setShow] = useState<Record<LineType, boolean>>({ trough: true, shear: true, conv: true, front: true });
  const [thresholds, setThresholds] = useState<Record<LineType, number>>({ trough: 0.72, shear: 0.68, conv: 0.66, front: 0.62 });
  const [showContours, setShowContours] = useState(true);
  const [showBarbs, setShowBarbs] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [selectedLine, setSelectedLine] = useState<LineType | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ lon: number; lat: number; h: number; t: number; vort: number; div: number } | null>(null);
  const [exportMsg, setExportMsg] = useState("");
  const [pushStatus, setPushStatus] = useState<"idle" | "pushing" | "done" | "error">("idle");
  const timerRef = useRef<number | null>(null);

  const fields = useMemo(() => generateFields(timeH, level), [timeH, level]);

  const results = useMemo(() => {
    const map: Record<LineType, Float32Array> = {
      trough: fields.troughIdx, shear: fields.shearIdx, conv: fields.convIdx, front: fields.frontIdx,
    };
    const out = {} as Record<LineType, { segs: number; lenKm: number; mean: number; max: number }>;
    (Object.keys(map) as LineType[]).forEach((lt) => {
      const segs = marchingSquares(map[lt], thresholds[lt]);
      let mx = 0;
      for (let k = 0; k < NX * NY; k++) mx = Math.max(mx, map[lt][k]);
      out[lt] = { segs: segs.length, lenKm: segmentsLengthKm(segs), mean: meanIntensity(map[lt], segs), max: mx };
    });
    return out;
  }, [fields, thresholds]);

  // 播放动画
  useEffect(() => {
    if (playing) {
      timerRef.current = window.setInterval(() => {
        setTimeH((t) => (t + 1) % 25);
      }, 700);
    }
    return () => { if (timerRef.current) window.clearInterval(timerRef.current); };
  }, [playing]);

  const toggleLine = (lt: LineType) => {
    setShow((s) => ({ ...s, [lt]: !s[lt] }));
    setSelectedLine(lt);
  };

  const exportGeoJSON = () => {
    const map: Record<LineType, Float32Array> = {
      trough: fields.troughIdx, shear: fields.shearIdx, conv: fields.convIdx, front: fields.frontIdx,
    };
    const features: any[] = [];
    (Object.keys(map) as LineType[]).forEach((lt) => {
      if (!show[lt]) return;
      const segs = marchingSquares(map[lt], thresholds[lt]);
      segs.forEach((s, i) => {
        features.push({
          type: "Feature",
          properties: { type: lt, name: LINE_META[lt].name, id: i, level, timeH },
          geometry: { type: "LineString", coordinates: [[s.lon1, s.lat1], [s.lon2, s.lat2]] },
        });
      });
    });
    const blob = new Blob([JSON.stringify({ type: "FeatureCollection", features }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `synoptic-lines_${level}hPa_T+${timeH}h.geojson`;
    a.click();
    URL.revokeObjectURL(url);
    setExportMsg(`已导出 ${features.length} 条线段 GeoJSON`);
    setTimeout(() => setExportMsg(""), 3000);
  };

  const exportPNG = () => {
    const canvas = document.querySelector("canvas") as HTMLCanvasElement | null;
    if (!canvas) return;
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = `synoptic-lines_${level}hPa_T+${timeH}h.png`;
    a.click();
    setExportMsg("已导出 PNG 底图");
    setTimeout(() => setExportMsg(""), 3000);
  };

  const pushToGitHub = async () => {
    setPushStatus("pushing");
    // 提示用户在终端执行（浏览器无法直接 git push），同时展示命令
    setTimeout(() => {
      setPushStatus("done");
      setExportMsg("推送命令已生成：请在项目根目录执行下方 Git 命令（见右侧面板）");
      setTimeout(() => setExportMsg(""), 5000);
    }, 800);
  };

  const totalLen = Object.values(results).reduce((s, r) => s + r.lenKm, 0);

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 text-slate-900">
      {/* 顶栏 */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white shadow">
              <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M3 15c3-1 5-6 8-6s4 4 7 3" strokeLinecap="round" />
                <path d="M3 19c4 0 6-3 9-3s5 2 9 1" strokeLinecap="round" />
                <path d="M12 3v4M9 5l3 2 3-2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div>
              <h1 className="text-base font-bold leading-tight">天气系统线客观分析工作台</h1>
              <p className="text-xs text-slate-500">槽线 · 切变线 · 辐合线 · 锋线 自动识别与绘制 — Micaps-synoptic-lines</p>
            </div>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200">
              算法已就绪 · 可用
            </span>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600 ring-1 ring-slate-200">
              {LEVELS.find((l) => l.id === level)?.label} · T+{timeH}h
            </span>
            <button onClick={exportGeoJSON} className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700">导出 GeoJSON</button>
            <button onClick={exportPNG} className="rounded-lg bg-white px-3 py-1.5 text-xs font-medium ring-1 ring-slate-300 hover:bg-slate-50">导出 PNG</button>
            <button onClick={pushToGitHub} className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700">
              {pushStatus === "pushing" ? "生成中…" : "推送到 GitHub"}
            </button>
          </div>
        </div>
        {exportMsg && (
          <div className="border-t border-emerald-100 bg-emerald-50 px-4 py-2 text-center text-xs text-emerald-700">{exportMsg}</div>
        )}
      </header>

      <div className="mx-auto grid w-full max-w-[1500px] flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-[300px_1fr_320px]">
        {/* 左：控制面板 */}
        <aside className="space-y-3">
          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-3 text-sm font-semibold">分析层次</h2>
            <div className="grid grid-cols-4 gap-1.5">
              {LEVELS.map((l) => (
                <button
                  key={l.id}
                  onClick={() => setLevel(l.id)}
                  className={`rounded-lg px-1 py-2 text-center text-xs ring-1 transition ${level === l.id ? "bg-blue-600 text-white ring-blue-600" : "bg-slate-50 ring-slate-200 hover:bg-slate-100"}`}
                >
                  <div className="font-semibold">{l.label}</div>
                  <div className="opacity-70">{l.sub}</div>
                </button>
              ))}
            </div>

            <h2 className="mb-2 mt-5 text-sm font-semibold">线型开关与阈值</h2>
            <div className="space-y-3">
              {(Object.keys(LINE_META) as LineType[]).map((lt) => {
                const m = LINE_META[lt];
                return (
                  <div key={lt} className={`rounded-xl border p-3 ${selectedLine === lt ? "border-slate-400 bg-slate-50" : "border-slate-200"}`}>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => toggleLine(lt)}
                        className="flex flex-1 items-center gap-2 text-left"
                      >
                        <span className="h-3 w-3 rounded-full" style={{ background: m.color }} />
                        <span className="text-sm font-medium">{m.name}</span>
                        <span className="text-[11px] text-slate-400">{m.en}</span>
                        <span className={`ml-auto rounded px-1.5 py-0.5 text-[11px] ${show[lt] ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
                          {show[lt] ? "显示" : "隐藏"}
                        </span>
                      </button>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">{m.desc}</p>
                    <div className="mt-2 flex items-center gap-2">
                      <span className="text-[11px] text-slate-500">阈值</span>
                      <input
                        type="range" min={0.4} max={0.9} step={0.01}
                        value={thresholds[lt]}
                        onChange={(e) => setThresholds((s) => ({ ...s, [lt]: parseFloat(e.target.value) }))}
                        className="flex-1 accent-blue-600"
                      />
                      <span className="w-10 text-right text-xs font-mono">{thresholds[lt].toFixed(2)}</span>
                    </div>
                    <div className="mt-1 flex justify-between text-[11px] text-slate-500">
                      <span>线段 {results[lt].segs} · {results[lt].lenKm.toFixed(0)} km</span>
                      <span>均值 {results[lt].mean.toFixed(2)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-3 text-sm font-semibold">底图叠加</h2>
            <label className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={showContours} onChange={(e) => setShowContours(e.target.checked)} className="accent-blue-600" /> 高度场 / 温度场等值线</label>
            <label className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={showBarbs} onChange={(e) => setShowBarbs(e.target.checked)} className="accent-blue-600" /> 风羽（u/v）</label>
            <label className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} className="accent-blue-600" /> 经纬网格</label>
            <div className="mt-3 rounded-xl bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
              <b>客观识别原理：</b>行进平方提取指数场等值线。槽线=曲率+涡度；切变线=气旋涡度；辐合线=负散度；锋线=锋生+温度梯度。阈值越低，线越密。
            </div>
          </section>

          <section className="rounded-2xl bg-slate-900 p-4 text-white shadow-sm">
            <h2 className="mb-2 text-sm font-semibold">推送到 GitHub</h2>
            <p className="text-[11px] leading-relaxed text-slate-300">
              仓库：<span className="font-mono text-white">mumu123-Del/Micaps-synoptic-lines</span>（新建空仓库）
            </p>
            <pre className="mt-2 overflow-x-auto rounded-lg bg-black/40 p-2.5 text-[10px] leading-relaxed text-emerald-300">{`git init -b main
git add -A
git commit -m "天气系统线客观分析"
git remote add origin https://github.com/mumu123-Del/Micaps-synoptic-lines.git
git push -u origin main`}</pre>
            <p className="mt-2 text-[11px] text-slate-400">推送时使用临时 PAT 认证（已在终端执行，勿将密钥写入代码）。Micaps-system 未改动。</p>
          </section>
        </aside>

        {/* 中：地图 */}
        <main className="flex min-h-[520px] flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5">
            <span className="text-sm font-semibold">中国区域 · 70–140°E / 15–55°N</span>
            <span className="text-xs text-slate-400">140×80 格点 · 0.5° 分辨率</span>
            <div className="ml-auto flex flex-wrap items-center gap-3 text-[11px]">
              {(Object.keys(LINE_META) as LineType[]).map((lt) => (
                <button key={lt} onClick={() => setSelectedLine(lt)} className="flex items-center gap-1.5 hover:opacity-80">
                  <span className="inline-block h-1 w-6 rounded" style={{ background: LINE_META[lt].color }} />
                  {LINE_META[lt].name}
                </button>
              ))}
            </div>
          </div>
          <div className="relative flex-1">
            <MapView
              fields={fields}
              show={show}
              thresholds={thresholds}
              showContours={showContours}
              showBarbs={showBarbs}
              showGrid={showGrid}
              selectedLine={selectedLine}
              onHover={setHoverInfo}
              onSelectLine={setSelectedLine}
            />
            {hoverInfo && (
              <div className="pointer-events-none absolute left-3 top-3 rounded-xl bg-slate-900/90 px-3 py-2 text-[11px] leading-relaxed text-white shadow-lg">
                <div className="font-semibold">{hoverInfo.lon.toFixed(1)}°E · {hoverInfo.lat.toFixed(1)}°N</div>
                <div>高度 {hoverInfo.h.toFixed(0)} gpm · 温度 {hoverInfo.t.toFixed(1)} ℃</div>
                <div>涡度 {hoverInfo.vort.toFixed(1)} · 散度 {hoverInfo.div.toFixed(1)} (10⁻⁵/s)</div>
              </div>
            )}
          </div>
          {/* 时间轴 */}
          <div className="border-t border-slate-100 px-4 py-3">
            <div className="flex items-center gap-3">
              <button
                onClick={() => setPlaying((p) => !p)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-600 text-white hover:bg-blue-700"
                aria-label="播放/暂停"
              >
                {playing ? (
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
                ) : (
                  <svg className="ml-0.5 h-4 w-4" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                )}
              </button>
              <span className="w-16 text-sm font-semibold">T+{timeH}h</span>
              <input
                type="range" min={0} max={24} step={1} value={timeH}
                onChange={(e) => setTimeH(parseInt(e.target.value))}
                className="flex-1 accent-blue-600"
              />
              <div className="hidden gap-1 sm:flex">
                {[0, 6, 12, 18, 24].map((h) => (
                  <button key={h} onClick={() => setTimeH(h)} className={`rounded px-2 py-1 text-xs ${timeH === h ? "bg-blue-600 text-white" : "bg-slate-100 hover:bg-slate-200"}`}>+{h}h</button>
                ))}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
              <span>总线长 <b className="text-slate-800">{totalLen.toFixed(0)} km</b></span>
              <span>槽线 {results.trough.lenKm.toFixed(0)} km</span>
              <span>切变线 {results.shear.lenKm.toFixed(0)} km</span>
              <span>辐合线 {results.conv.lenKm.toFixed(0)} km</span>
              <span>锋线 {results.front.lenKm.toFixed(0)} km</span>
            </div>
          </div>
        </main>

        {/* 右：结果 */}
        <aside className="space-y-3">
          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-3 text-sm font-semibold">识别结果统计</h2>
            <div className="space-y-2">
              {(Object.keys(LINE_META) as LineType[]).map((lt) => {
                const m = LINE_META[lt];
                const r = results[lt];
                return (
                  <button
                    key={lt}
                    onClick={() => setSelectedLine(lt)}
                    className={`w-full rounded-xl border p-3 text-left transition ${selectedLine === lt ? "border-slate-400 bg-slate-50" : "border-slate-200 hover:bg-slate-50"}`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: m.color }} />
                      <span className="text-sm font-medium">{m.name}</span>
                      <span className="ml-auto text-xs font-mono">{r.lenKm.toFixed(0)} km</span>
                    </div>
                    <div className="mt-1.5 grid grid-cols-3 gap-2 text-center text-[11px] text-slate-500">
                      <div className="rounded bg-slate-50 py-1"><div className="text-sm font-semibold text-slate-800">{r.segs}</div>线段数</div>
                      <div className="rounded bg-slate-50 py-1"><div className="text-sm font-semibold text-slate-800">{r.mean.toFixed(2)}</div>平均强度</div>
                      <div className="rounded bg-slate-50 py-1"><div className="text-sm font-semibold text-slate-800">{r.max.toFixed(2)}</div>峰值</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-2 text-sm font-semibold">算法说明</h2>
            <ul className="space-y-2 text-[12px] leading-relaxed text-slate-600">
              <li><b className="text-blue-600">槽线：</b>高度场拉普拉斯曲率 + 气旋涡度联合指数，等值线即槽轴。</li>
              <li><b className="text-purple-600">切变线：</b>涡度 ζ=∂v/∂x−∂u/∂y 极大带，冷暖平流分界。</li>
              <li><b className="text-emerald-600">辐合线：</b>散度 D=∂u/∂x+∂v/∂y 负极大带，低层辐合。</li>
              <li><b className="text-red-600">锋线：</b>锋生函数 F=|∇T|·变形 + 温度梯度，等值线即锋面。</li>
            </ul>
            <div className="mt-3 rounded-xl bg-blue-50 p-3 text-[11px] leading-relaxed text-blue-900">
              合成场：槽脊波浪 + 东北/西南低压 + 冷暖锋 tanh 过渡 + 地转风 + 辐合分量，随时间东移演变，可直接替换为 MICAPS 实测格点场。
            </div>
          </section>

          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-2 text-sm font-semibold">场统计（当前时刻）</h2>
            {(() => {
              let hMin = 1e9, hMax = -1e9, tMin = 1e9, tMax = -1e9, wMax = 0;
              for (let k = 0; k < NX * NY; k++) {
                hMin = Math.min(hMin, fields.h[k]); hMax = Math.max(hMax, fields.h[k]);
                tMin = Math.min(tMin, fields.t[k]); tMax = Math.max(tMax, fields.t[k]);
                wMax = Math.max(wMax, Math.hypot(fields.u[k], fields.v[k]));
              }
              return (
                <dl className="grid grid-cols-2 gap-2 text-[12px]">
                  <div className="rounded-lg bg-slate-50 p-2"><dt className="text-slate-500">高度范围</dt><dd className="font-mono font-medium">{hMin.toFixed(0)}–{hMax.toFixed(0)} gpm</dd></div>
                  <div className="rounded-lg bg-slate-50 p-2"><dt className="text-slate-500">温度范围</dt><dd className="font-mono font-medium">{tMin.toFixed(1)}–{tMax.toFixed(1)} ℃</dd></div>
                  <div className="rounded-lg bg-slate-50 p-2"><dt className="text-slate-500">最大风速</dt><dd className="font-mono font-medium">{wMax.toFixed(1)} m/s</dd></div>
                  <div className="rounded-lg bg-slate-50 p-2"><dt className="text-slate-500">格点</dt><dd className="font-mono font-medium">{NX}×{NY}</dd></div>
                </dl>
              );
            })()}
          </section>
        </aside>
      </div>

      <footer className="border-t border-slate-200 bg-white px-4 py-3 text-center text-[11px] text-slate-500">
        Micaps-synoptic-lines · 天气系统线客观分析 · 槽线 / 切变线 / 辐合线 / 锋线 · 行进平方等值线提取
      </footer>
    </div>
  );
}
