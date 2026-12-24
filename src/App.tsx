import { useEffect, useMemo, useRef, useState } from "react";
import MapView from "./components/MapView";
import type { ChainRef, HoverInfo } from "./components/MapView";
import { detectLines, generateFields, LINE_META, LineType, NX, NY } from "./lib/meteo";

const LINE_ORDER: LineType[] = ["trough", "shear", "conv", "front"];

const LEVELS = [
  { id: "surface", short: "地面", sub: "10 m" },
  { id: "850", short: "850", sub: "低层" },
  { id: "700", short: "700", sub: "中层" },
  { id: "500", short: "500", sub: "高层" },
];

const PRESETS: { id: string; label: string; hint: string; values: Record<LineType, number> }[] = [
  { id: "strict", label: "保守", hint: "只保留最强的大值带", values: { trough: 0.78, shear: 0.74, conv: 0.65, front: 0.68 } },
  { id: "standard", label: "标准", hint: "默认档位，线数均衡", values: { trough: 0.72, shear: 0.68, conv: 0.6, front: 0.62 } },
  { id: "loose", label: "灵敏", hint: "阈值放低，弱线也画出", values: { trough: 0.64, shear: 0.6, conv: 0.52, front: 0.54 } },
];

const THRESHOLD_MIN = 0.4;
const THRESHOLD_MAX = 0.9;
const LEAD_HOURS = 24;

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 500);
}

function MiniStat({ value, label }: { value: string; label: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-1 py-1.5">
      <div className="font-mono text-[12px] font-semibold tabular-nums text-slate-800">{value}</div>
      <div className="mt-0.5 text-[10px] leading-none text-slate-500">{label}</div>
    </div>
  );
}

export default function App() {
  const [level, setLevel] = useState("500");
  const [timeH, setTimeH] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [show, setShow] = useState<Record<LineType, boolean>>({ trough: true, shear: true, conv: true, front: true });
  const [thresholds, setThresholds] = useState<Record<LineType, number>>({ ...PRESETS[1].values });
  const [showContours, setShowContours] = useState(true);
  const [showBarbs, setShowBarbs] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [selectedLine, setSelectedLine] = useState<LineType | null>(null);
  const [activeChain, setActiveChain] = useState<ChainRef | null>(null);
  const [hoverInfo, setHoverInfo] = useState<HoverInfo | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const fields = useMemo(() => generateFields(timeH, level), [timeH, level]);
  const detections = useMemo(() => detectLines(fields, thresholds), [fields, thresholds]);

  const notify = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3400);
  };

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  // 动画播放：时间前进时清掉高亮的折线，避免序号错位
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setActiveChain(null);
      setTimeH((t) => (t >= LEAD_HOURS ? 0 : t + 1));
    }, 650);
    return () => window.clearInterval(id);
  }, [playing]);

  const levelLabel = LEVELS.find((l) => l.id === level)?.id === "surface" ? "地面" : `${level} hPa`;

  const totals = useMemo(() => {
    let lenKm = 0, lines = 0;
    for (const lt of LINE_ORDER) {
      lenKm += detections[lt].lenKm;
      lines += detections[lt].chains.length;
    }
    return { lenKm, lines };
  }, [detections]);

  const fieldStats = useMemo(() => {
    let hMin = Infinity, hMax = -Infinity, tMin = Infinity, tMax = -Infinity, wMax = 0;
    for (let k = 0; k < NX * NY; k++) {
      const hv = fields.h[k], tv = fields.t[k];
      if (hv < hMin) hMin = hv;
      if (hv > hMax) hMax = hv;
      if (tv < tMin) tMin = tv;
      if (tv > tMax) tMax = tv;
      const sp = Math.hypot(fields.u[k], fields.v[k]);
      if (sp > wMax) wMax = sp;
    }
    return { hMin, hMax, tMin, tMax, wMax };
  }, [fields]);

  const currentPreset = PRESETS.find((p) => LINE_ORDER.every((lt) => Math.abs(p.values[lt] - thresholds[lt]) < 1e-9))?.id ?? null;

  const activeInfo = useMemo(() => {
    if (!activeChain) return null;
    const c = detections[activeChain.lt].chains[activeChain.index];
    if (!c) return null;
    return { lt: activeChain.lt, rank: activeChain.index + 1, lenKm: c.lengthKm, closed: c.closed };
  }, [activeChain, detections]);

  const selectType = (lt: LineType) => {
    setSelectedLine((prev) => (prev === lt ? null : lt));
    setActiveChain(null);
  };

  const toggleShow = (lt: LineType) => {
    setShow((s) => ({ ...s, [lt]: !s[lt] }));
  };

  const changeLevel = (id: string) => {
    setLevel(id);
    setActiveChain(null);
  };

  const changeTime = (h: number) => {
    setTimeH(Math.max(0, Math.min(LEAD_HOURS, h)));
    setActiveChain(null);
  };

  const setThreshold = (lt: LineType, value: number) => {
    setThresholds((s) => ({ ...s, [lt]: Math.max(THRESHOLD_MIN, Math.min(THRESHOLD_MAX, value)) }));
    setActiveChain(null);
  };

  const applyPreset = (id: string) => {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    setThresholds({ ...p.values });
    setActiveChain(null);
  };

  const handlePick = (ref: ChainRef | null) => {
    if (!ref) {
      if (selectedLine || activeChain) {
        setSelectedLine(null);
        setActiveChain(null);
      }
      return;
    }
    if (activeChain && activeChain.lt === ref.lt && activeChain.index === ref.index) {
      setActiveChain(null);
      return;
    }
    setSelectedLine(ref.lt);
    setActiveChain(ref);
  };

  const exportGeoJSON = () => {
    const features: Record<string, unknown>[] = [];
    for (const lt of LINE_ORDER) {
      if (!show[lt]) continue;
      detections[lt].chains.forEach((c, i) => {
        features.push({
          type: "Feature",
          properties: {
            line_type: lt,
            line_name: LINE_META[lt].name,
            rank: i + 1,
            length_km: Number(c.lengthKm.toFixed(1)),
            closed: c.closed,
            threshold: thresholds[lt],
            level: levelLabel,
            lead_hours: timeH,
          },
          geometry: { type: "LineString", coordinates: c.pts.map(([lon, lat]) => [Number(lon.toFixed(3)), Number(lat.toFixed(3))]) },
        });
      });
    }
    if (!features.length) {
      notify("当前没有可见的识别线可导出");
      return;
    }
    const fc = {
      type: "FeatureCollection",
      name: "synoptic-lines",
      metadata: {
        generator: "Micaps-synoptic-lines",
        field_source: "synthetic demo fields（合成资料演示场，非实测）",
        level: levelLabel,
        lead_hours: timeH,
        thresholds,
        grid: { lon: [70, 140], lat: [15, 55], nx: NX, ny: NY },
      },
      features,
    };
    downloadBlob(new Blob([JSON.stringify(fc)], { type: "application/geo+json" }), `synoptic-lines_${level}_T+${timeH}h.geojson`);
    notify(`已导出 ${features.length} 条折线（GeoJSON）`);
  };

  const exportPNG = () => {
    const canvas = document.getElementById("synoptic-map-canvas") as HTMLCanvasElement | null;
    if (!canvas || !canvas.toBlob) {
      notify("当前环境不支持画布导出");
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        notify("导出失败，请重试");
        return;
      }
      downloadBlob(blob, `synoptic-lines_${level}_T+${timeH}h.png`);
      notify(`已导出当前图面（PNG，${canvas.width}×${canvas.height}）`);
    }, "image/png");
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 text-slate-900">
      {/* 顶栏 */}
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[1560px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-sky-600 to-indigo-700 text-white shadow-sm">
              <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="M3 8c3-1.2 4.6-4.6 7.4-4.6S14.6 6.6 17.6 6" strokeLinecap="round" />
                <path d="M3.5 12.5c4 0 5.6-2.6 8.6-2.6 2.7 0 4.4 2 8.4 1.2" strokeLinecap="round" />
                <path d="M4 17c3.6.3 6-1.8 9.4-1.8 2.4 0 4.2 1 6.6 1" strokeLinecap="round" />
                <circle cx="9.2" cy="8" r="0.9" fill="currentColor" stroke="none" />
                <circle cx="14.4" cy="12.2" r="0.9" fill="currentColor" stroke="none" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="text-[15px] font-bold leading-tight text-slate-900 sm:text-base">天气系统线客观分析工作台</h1>
              <p className="text-[11px] leading-tight text-slate-500 sm:text-xs">槽线 · 切变线 · 辐合线 · 锋线 — 自动识别与绘制</p>
            </div>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800 ring-1 ring-amber-200">合成资料演示场</span>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] tabular-nums text-slate-600 ring-1 ring-slate-200">
              {levelLabel} · T+{timeH}h
            </span>
            <button onClick={exportGeoJSON} className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900">
              导出 GeoJSON
            </button>
            <button onClick={exportPNG} className="rounded-lg bg-white px-3 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-300 transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500">
              导出 PNG
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-[1560px] flex-1 grid-cols-1 gap-4 px-4 py-4 sm:px-6 lg:grid-cols-[318px_minmax(0,1fr)] xl:grid-cols-[330px_minmax(0,1fr)_340px]">
        {/* 左：控制面板 */}
        <aside className="order-2 min-w-0 space-y-4 lg:order-none lg:sticky lg:top-[76px] lg:self-start">
          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-2.5 text-sm font-semibold text-slate-800">分析层次</h2>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="分析层次">
              {LEVELS.map((l) => (
                <button
                  key={l.id}
                  onClick={() => changeLevel(l.id)}
                  aria-pressed={level === l.id}
                  className={`rounded-lg px-1 py-2 text-center ring-1 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 ${
                    level === l.id ? "bg-slate-900 text-white ring-slate-900" : "bg-slate-50 text-slate-700 ring-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <span className="block text-[12px] font-semibold leading-tight">{l.short}</span>
                  <span className={`block text-[10px] leading-tight ${level === l.id ? "text-slate-300" : "text-slate-400"}`}>{l.sub}</span>
                </button>
              ))}
            </div>

            <h2 className="mb-2.5 mt-5 text-sm font-semibold text-slate-800">阈值档位</h2>
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="阈值档位">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => applyPreset(p.id)}
                  aria-pressed={currentPreset === p.id}
                  title={p.hint}
                  className={`rounded-lg px-2 py-1.5 text-xs font-medium ring-1 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 ${
                    currentPreset === p.id ? "bg-blue-600 text-white ring-blue-600" : "bg-slate-50 text-slate-700 ring-slate-200 hover:bg-slate-100"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
              {currentPreset ? PRESETS.find((p) => p.id === currentPreset)?.hint : "已在档位基础上手动微调各线阈值。"}
            </p>
          </section>

          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-3 text-sm font-semibold text-slate-800">识别线</h2>
            <div className="space-y-2.5">
              {LINE_ORDER.map((lt) => {
                const m = LINE_META[lt];
                const d = detections[lt];
                const isSel = selectedLine === lt;
                return (
                  <div key={lt} className={`rounded-xl border p-3 transition ${isSel ? "border-slate-400 bg-slate-50" : "border-slate-200 bg-white"}`}>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => selectType(lt)}
                        aria-pressed={isSel}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500"
                      >
                        <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: m.color }} aria-hidden="true" />
                        <span className="truncate text-sm font-medium text-slate-800">{m.name}</span>
                        <span className="truncate text-[11px] text-slate-400">{m.en}</span>
                      </button>
                      <button
                        role="switch"
                        aria-checked={show[lt]}
                        aria-label={`${m.name} 显示开关`}
                        onClick={() => toggleShow(lt)}
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 ${
                          show[lt] ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-100 text-slate-500 ring-slate-200"
                        }`}
                      >
                        {show[lt] ? "显示" : "隐藏"}
                      </button>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">{m.desc}</p>
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="range"
                        min={THRESHOLD_MIN}
                        max={THRESHOLD_MAX}
                        step={0.01}
                        value={thresholds[lt]}
                        onChange={(e) => setThreshold(lt, parseFloat(e.target.value))}
                        aria-label={`${m.name}阈值`}
                        className="min-w-0 flex-1 accent-slate-800"
                      />
                      <span className="w-9 shrink-0 text-right font-mono text-xs tabular-nums text-slate-700">{thresholds[lt].toFixed(2)}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap justify-between gap-x-3 text-[11px] tabular-nums text-slate-500">
                      <span><b className="font-semibold text-slate-700">{d.chains.length}</b> 条 · {d.lenKm.toFixed(0)} km</span>
                      <span>均值 {d.mean.toFixed(2)} · 峰值 {d.peak.toFixed(2)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              阈值为归一化指数（0–1）的等值线取值，越低线越密、范围越大；短于 120 km 的碎片不计入统计。
            </p>
          </section>

          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-2.5 text-sm font-semibold text-slate-800">底图叠加</h2>
            <div className="space-y-1.5">
              <label className="flex cursor-pointer items-center gap-2 py-0.5 text-[13px] text-slate-700">
                <input type="checkbox" checked={showContours} onChange={(e) => setShowContours(e.target.checked)} className="accent-slate-800" />
                高度场 / 温度场等值线
                <span className="ml-auto flex items-center gap-1 text-[10px] text-slate-400">
                  <i className="inline-block h-[2px] w-4 bg-slate-500/60" aria-hidden="true" />高
                  <i className="ml-1 inline-block h-[2px] w-4 bg-orange-700/60" aria-hidden="true" />温
                </span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 py-0.5 text-[13px] text-slate-700">
                <input type="checkbox" checked={showBarbs} onChange={(e) => setShowBarbs(e.target.checked)} className="accent-slate-800" />
                风羽（u / v，5 kt 短羽 · 10 kt 长羽 · 50 kt 旗）
              </label>
              <label className="flex cursor-pointer items-center gap-2 py-0.5 text-[13px] text-slate-700">
                <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} className="accent-slate-800" />
                经纬网格
              </label>
            </div>
          </section>
        </aside>

        {/* 中：分析图（窄屏时排在最前，打开即是图面） */}
        <section className="order-1 flex min-w-0 flex-col gap-4 lg:order-none">
          <div className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-slate-100 px-4 py-2.5">
              <h2 className="text-sm font-semibold text-slate-800">分析图</h2>
              <span className="text-[11px] tabular-nums text-slate-400">70–140°E / 15–55°N · 0.5° 网格 · 140×80</span>
              <span className="hidden text-[11px] text-slate-400 lg:inline">悬停读值 · 点击识别线高亮</span>
              <div className="ml-auto flex flex-wrap items-center gap-1.5" role="group" aria-label="图例（点击选中线型）">
                {LINE_ORDER.map((lt) => (
                  <button
                    key={lt}
                    onClick={() => selectType(lt)}
                    aria-pressed={selectedLine === lt}
                    title={`${LINE_META[lt].name}：${LINE_META[lt].desc}`}
                    className={`flex items-center gap-1.5 rounded-full px-2 py-1 text-[11px] ring-1 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 ${
                      selectedLine === lt ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    <span className="h-[3px] w-5 rounded-full" style={{ background: LINE_META[lt].color, opacity: show[lt] ? 1 : 0.3 }} aria-hidden="true" />
                    {LINE_META[lt].name}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative h-[340px] w-full sm:h-[440px] md:h-[520px] lg:h-[min(68vh,720px)]">
              <MapView
                fields={fields}
                detections={detections}
                show={show}
                selectedLine={selectedLine}
                activeChain={activeChain}
                showContours={showContours}
                showBarbs={showBarbs}
                showGrid={showGrid}
                onHover={setHoverInfo}
                onPickLine={handlePick}
              />
              {hoverInfo && (
                <div className="pointer-events-none absolute left-3 top-3 max-w-[calc(100%-24px)] rounded-xl bg-slate-900/90 px-3 py-2 text-[11px] leading-relaxed text-white shadow-lg">
                  <div className="font-semibold tabular-nums">{hoverInfo.lon.toFixed(1)}°E · {hoverInfo.lat.toFixed(1)}°N</div>
                  <div className="tabular-nums text-slate-200">高度 {hoverInfo.h.toFixed(0)} gpm · 温度 {hoverInfo.t.toFixed(1)} ℃</div>
                  <div className="tabular-nums text-slate-200">涡度 {hoverInfo.vort.toFixed(1)} · 散度 {hoverInfo.div.toFixed(1)}（10⁻⁵ s⁻¹）</div>
                </div>
              )}
              {activeInfo && (
                <div className="pointer-events-none absolute right-3 top-3 max-w-[calc(100%-24px)] rounded-xl bg-white/95 px-3 py-1.5 text-[11px] font-medium text-slate-700 shadow ring-1 ring-slate-200 tabular-nums">
                  已选中 {LINE_META[activeInfo.lt].name} 第 {activeInfo.rank} 长折线 · {activeInfo.lenKm.toFixed(0)} km{activeInfo.closed ? " · 闭合" : ""}
                </div>
              )}
            </div>

            {/* 时间轴 */}
            <div className="border-t border-slate-100 px-4 pb-3 pt-3">
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setPlaying((p) => !p)}
                  aria-label={playing ? "暂停时间演变" : "播放时间演变"}
                  aria-pressed={playing}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white transition hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
                >
                  {playing ? (
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
                  ) : (
                    <svg className="ml-0.5 h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                  )}
                </button>
                <span className="w-14 shrink-0 text-sm font-semibold tabular-nums">T+{timeH}h</span>
                <input
                  type="range"
                  min={0}
                  max={LEAD_HOURS}
                  step={1}
                  value={timeH}
                  onChange={(e) => changeTime(parseInt(e.target.value, 10))}
                  aria-label="预报时效（小时）"
                  className="min-w-0 flex-1 accent-slate-900"
                />
                <div className="hidden shrink-0 gap-1 sm:flex" role="group" aria-label="快捷时效">
                  {[0, 6, 12, 18, 24].map((h) => (
                    <button
                      key={h}
                      onClick={() => changeTime(h)}
                      aria-pressed={timeH === h}
                      className={`rounded px-2 py-1 text-xs tabular-nums transition ${timeH === h ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
                    >
                      +{h}h
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] tabular-nums text-slate-500">
                <span>识别线 <b className="text-slate-800">{totals.lines}</b> 条 · 总线长 <b className="text-slate-800">{totals.lenKm.toFixed(0)}</b> km</span>
                {LINE_ORDER.map((lt) => (
                  <span key={lt} className="flex items-center gap-1.5">
                    <i className="inline-block h-[3px] w-4 rounded-full" style={{ background: LINE_META[lt].color }} aria-hidden="true" />
                    {LINE_META[lt].name} {detections[lt].chains.length} 条 / {detections[lt].lenKm.toFixed(0)} km
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* 右：结果与说明 */}
        <aside className="order-2 min-w-0 space-y-4 lg:order-none xl:sticky xl:top-[76px] xl:self-start">
          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-3 text-sm font-semibold text-slate-800">识别结果统计</h2>
            <div className="space-y-2">
              {LINE_ORDER.map((lt) => {
                const m = LINE_META[lt];
                const d = detections[lt];
                const n = d.chains.length;
                const isSel = selectedLine === lt;
                return (
                  <button
                    key={lt}
                    onClick={() => selectType(lt)}
                    aria-pressed={isSel}
                    className={`block w-full rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 ${
                      isSel ? "border-slate-400 bg-slate-50" : "border-slate-200 hover:bg-slate-50"
                    } ${show[lt] ? "" : "opacity-60"}`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: m.color }} aria-hidden="true" />
                      <span className="text-sm font-medium text-slate-800">{m.name}</span>
                      <span className="ml-auto font-mono text-xs tabular-nums text-slate-600">{d.lenKm.toFixed(0)} km</span>
                    </div>
                    <div className="mt-2 grid grid-cols-4 gap-1.5">
                      <MiniStat value={String(n)} label="线数" />
                      <MiniStat value={n ? (d.lenKm / n).toFixed(0) : "—"} label="均长 km" />
                      <MiniStat value={d.mean.toFixed(2)} label="指数均值" />
                      <MiniStat value={d.peak.toFixed(2)} label="指数峰值" />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-2.5 text-sm font-semibold text-slate-800">算法说明</h2>
            <ul className="space-y-3">
              {LINE_ORDER.map((lt) => (
                <li key={lt}>
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: LINE_META[lt].color }} aria-hidden="true" />
                    <span className="text-[13px] font-medium text-slate-800">{LINE_META[lt].name}</span>
                    <span className="text-[11px] text-slate-500">— {LINE_META[lt].desc}</span>
                  </div>
                  <code className="mt-1 block rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-slate-700 break-words">{LINE_META[lt].formula}</code>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
              流程：格点场 → 差分求涡度、散度、温度梯度、锋生函数与高度场曲率 → 归一化为四类指数场 → 行进平方提取等值线 → 拼成折线，
              按球面弧长统计长度、沿线均值和峰值。
            </p>
          </section>

          <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-2.5 text-sm font-semibold text-slate-800">场统计（当前时刻）</h2>
            <dl className="grid grid-cols-2 gap-2 text-[12px]">
              <div className="rounded-lg bg-slate-50 p-2">
                <dt className="text-[11px] text-slate-500">高度范围</dt>
                <dd className="font-mono font-medium tabular-nums text-slate-800">{fieldStats.hMin.toFixed(0)}–{fieldStats.hMax.toFixed(0)} gpm</dd>
              </div>
              <div className="rounded-lg bg-slate-50 p-2">
                <dt className="text-[11px] text-slate-500">温度范围</dt>
                <dd className="font-mono font-medium tabular-nums text-slate-800">{fieldStats.tMin.toFixed(1)}–{fieldStats.tMax.toFixed(1)} ℃</dd>
              </div>
              <div className="rounded-lg bg-slate-50 p-2">
                <dt className="text-[11px] text-slate-500">最大风速</dt>
                <dd className="font-mono font-medium tabular-nums text-slate-800">{fieldStats.wMax.toFixed(1)} m/s</dd>
              </div>
              <div className="rounded-lg bg-slate-50 p-2">
                <dt className="text-[11px] text-slate-500">格点</dt>
                <dd className="font-mono font-medium tabular-nums text-slate-800">{NX}×{NY}</dd>
              </div>
            </dl>
          </section>

          <section className="rounded-2xl bg-amber-50/70 p-4 ring-1 ring-amber-200">
            <h2 className="mb-1.5 text-sm font-semibold text-amber-900">数据口径</h2>
            <p className="text-[11px] leading-relaxed text-amber-900/80">
              当前图面为<strong className="font-semibold">合成资料演示场</strong>（槽脊波列、东北低压、西南低压涡、冷暖锋 tanh 过渡、地转风与辐合分量，随时间东移），
              用于演示与自检识别流程，<strong className="font-semibold">不代表真实天气</strong>。
            </p>
            <p className="mt-2 text-[11px] leading-relaxed text-amber-900/80">
              接入实测资料：将 MICAPS 格点场整理为 <code className="rounded bg-amber-100/70 px-1 font-mono text-[10px]">src/lib/meteo.ts</code> 中
              <code className="rounded bg-amber-100/70 px-1 font-mono text-[10px]">Fields</code> 的同名字段（h / u / v / t / rh 及派生量），
              指数计算、等值线提取、绘图与导出链路无需改动。
            </p>
          </section>
        </aside>
      </main>

      <footer className="border-t border-slate-200 bg-white px-4 py-3 text-center text-[11px] leading-relaxed text-slate-500">
        Micaps-synoptic-lines · 天气系统线客观分析工作台 · 槽线 / 切变线 / 辐合线 / 锋线 ·
        <span className="whitespace-nowrap"> 行进平方等值线 + 折线拼接</span>
        <span className="mt-1 block text-slate-400">
          仓库 github.com/mumu123-Del/Micaps-synoptic-lines · 海岸线底图 Natural Earth（public domain）
        </span>
      </footer>

      {toast && (
        <div role="status" className="fixed bottom-5 left-1/2 z-30 -translate-x-1/2 rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
