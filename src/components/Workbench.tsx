'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArchivePanel } from './ArchivePanel';
import { ChartView, type ChartHandle } from './ChartView';
import { ImportDialog, type ImportHandle, type ImportResult } from './ImportDialog';
import { LinePanel } from './LinePanel';
import { ThresholdPanel } from './ThresholdPanel';
import type { AnalysisJob, AnalysisReply } from '@/lib/client/analysis.worker';
import type { ShadeKey } from '@/lib/client/shade';
import { bjt, cycleDate, utcShort } from '@/lib/client/time';
import { unpackFields } from '@/lib/gfs/pack';
import { toGeoJson } from '@/lib/micaps/adapter';
import { toDiamond14, type Diamond14Dialect } from '@/lib/micaps/diamond';
import { REGIONS, isRegion, type RegionId } from '@/lib/regions';
import { TOGGLES, VIEWS, VIEW_ORDER, linesForView, toggleOf, type ReviewLine, type Toggle, type ViewKey } from '@/lib/review';
import type { Bounds } from '@/lib/synoptic/analyze';
import { DEFAULT_OPTIONS, mergeOptions, type AnalysisOptions } from '@/lib/synoptic/options';
import { lengthKm } from '@/lib/synoptic/polyline';
import { type AnalysisInput, type AnalysisResult, type LatLon, type LineKind } from '@/lib/synoptic/types';

type Source =
  | { kind: 'gfs'; cycle: string; hour: number; region: RegionId }
  | { kind: 'file'; name: string; validTime: Date; input: AnalysisInput | null; extent: Bounds };

interface Saved {
  title: string;
  analyst: string;
  source: 'gfs' | 'file';
  cycle: string | null;
  forecastHour: number;
  validTime: string;
  region: string;
  view: ViewKey;
  options: AnalysisOptions;
  lines: ReviewLine[];
}

const HOURS = Array.from({ length: 21 }, (_, i) => i * 6);
const EMPTY: AnalysisResult['centers'] = {};

const validOf = (s: Source): Date =>
  s.kind === 'file' ? s.validTime : new Date(Date.UTC(+s.cycle.slice(0, 4), +s.cycle.slice(4, 6) - 1, +s.cycle.slice(6, 8), +s.cycle.slice(8, 10) + s.hour));

const boundsOf = (input: AnalysisInput): Bounds => ({
  south: Math.max(-5, Math.min(...input.lats)),
  north: Math.min(80, Math.max(...input.lats)),
  west: Math.min(...input.lons),
  east: Math.max(...input.lons),
});

function download(name: string, body: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(body);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function Workbench() {
  const [source, setSource] = useState<Source | null>(null);
  const [input, setInput] = useState<AnalysisInput | null>(null);
  const [options, setOptions] = useState<AnalysisOptions>(DEFAULT_OPTIONS);
  const [lines, setLines] = useState<ReviewLine[]>([]);
  const [removed, setRemoved] = useState<ReviewLine[]>([]);
  const [centers, setCenters] = useState<AnalysisResult['centers']>(EMPTY);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<ViewKey>('composite');
  const [shade, setShade] = useState<ShadeKey>('none');
  const [visible, setVisible] = useState<Record<Toggle, boolean>>({ trough: true, 'shear-line': true, 'convergence-line': true, front: true, ridge: false, jet: false });
  const [minConfidence, setMinConfidence] = useState(0);
  const [tab, setTab] = useState<'lines' | 'params' | 'archive'>('lines');
  const [status, setStatus] = useState<'locating' | 'loading' | 'analyzing' | 'ready' | 'error'>('locating');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [archiveVersion, setArchiveVersion] = useState(0);
  const [saving, setSaving] = useState(false);

  const chart = useRef<ChartHandle>(null);
  const importer = useRef<ImportHandle>(null);
  const worker = useRef<Worker | null>(null);
  const job = useRef(0);
  const load = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 打开存档时保留其中的线，识别结果只用于高低中心。 */
  const keep = useRef<ReviewLine[] | null>(null);
  /** 打开存档时可信度下限临时归零，离开存档后恢复。 */
  const floor = useRef<number | null>(null);
  const [latest, setLatest] = useState<string | null>(null);

  const recognize = useCallback((data: AnalysisInput, opts: AnalysisOptions, domain?: Bounds) => {
    worker.current ??= new Worker(new URL('../lib/client/analysis.worker.ts', import.meta.url), { type: 'module' });
    const id = ++job.current;
    setStatus('analyzing');
    worker.current.onmessage = ({ data: reply }: MessageEvent<AnalysisReply>) => {
      if (reply.id !== job.current) return;
      if ('error' in reply) {
        setError(reply.error);
        setStatus('error');
        return;
      }
      setLines(keep.current ?? reply.result.lines);
      keep.current = null;
      setCenters(reply.result.centers);
      setRemoved([]);
      setSelectedId(null);
      setStatus('ready');
    };
    worker.current.onerror = () => {
      worker.current?.terminate();
      worker.current = null;
      setError('识别线程启动失败，请刷新页面后重试');
      setStatus('error');
    };
    worker.current.postMessage({ id, input: data, options: opts, domain } satisfies AnalysisJob);
  }, []);

  const open = useCallback(
    async (next: Source, opts: AnalysisOptions, saved: ReviewLine[] | null = null) => {
      load.current?.abort();
      keep.current = saved;
      if (!saved && floor.current !== null) {
        setMinConfidence(floor.current);
        floor.current = null;
      }
      const ctrl = new AbortController();
      load.current = ctrl;
      setSource(next);
      setError('');
      setNotice('');
      if (next.kind === 'file') {
        setInput(next.input);
        if (next.input) recognize(next.input, opts);
        else {
          setLines(keep.current ?? []);
          keep.current = null;
          setCenters(EMPTY);
          setStatus('ready');
        }
        return;
      }
      setStatus('loading');
      try {
        const res = await fetch(`/api/fields?cycle=${next.cycle}&hour=${next.hour}&region=${next.region}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `读取资料失败（HTTP ${res.status}）`);
        const data = unpackFields(await res.arrayBuffer());
        if (ctrl.signal.aborted) return;
        setInput(data);
        recognize(data, opts, REGIONS[next.region].domain);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setError(err instanceof Error ? err.message : '读取资料失败');
        setStatus('error');
      }
    },
    [recognize],
  );

  const openLatest = useCallback(async (region: RegionId = 'east-asia', opts: AnalysisOptions = DEFAULT_OPTIONS) => {
    setStatus('locating');
    setError('');
    try {
      const res = await fetch('/api/fields');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setLatest(body.latest);
      await open({ kind: 'gfs', cycle: body.latest, hour: 0, region }, opts);
    } catch (err) {
      setError(err instanceof Error ? err.message : '查询最近时次失败');
      setStatus('error');
    }
  }, [open]);

  useEffect(() => {
    const id = setTimeout(() => void openLatest(), 0);
    return () => {
      clearTimeout(id);
      load.current?.abort();
      worker.current?.terminate();
      worker.current = null;
    };
  }, [openLatest]);

  const changeOptions = (o: AnalysisOptions) => {
    setOptions(o);
    if (!input || !source) return;
    if (timer.current) clearTimeout(timer.current);
    const domain = source.kind === 'gfs' ? REGIONS[source.region].domain : undefined;
    timer.current = setTimeout(() => recognize(input, o, domain), 160);
  };

  const inView = useMemo(() => linesForView(lines, view), [lines, view]);
  const counts = useMemo(() => {
    const c = Object.fromEntries(Object.keys(TOGGLES).map((k) => [k, 0])) as Record<Toggle, number>;
    for (const l of inView) if (l.edited || l.confidence >= minConfidence) c[toggleOf(l.kind)]++;
    return c;
  }, [inView, minConfidence]);
  const shown = useMemo(() => {
    const order = Object.keys(TOGGLES);
    return inView
      .filter((l) => visible[toggleOf(l.kind)] && (l.edited || l.confidence >= minConfidence))
      .sort((a, b) => order.indexOf(toggleOf(a.kind)) - order.indexOf(toggleOf(b.kind)) || b.confidence - a.confidence);
  }, [inView, visible, minConfidence]);
  const edits = lines.filter((l) => l.edited).length + removed.length;

  const update = (id: string, fn: (l: ReviewLine) => ReviewLine) => setLines((old) => old.map((l) => (l.id === id ? { ...fn(l), edited: true } : l)));
  const move = (id: string, points: LatLon[]) => update(id, (l) => ({ ...l, points, lengthKm: lengthKm(points) }));
  const flip = (id: string) => update(id, (l) => ({ ...l, points: l.points.slice().reverse() }));
  const setKind = (id: string, kind: LineKind) =>
    update(id, (l) => {
      // 暖锋符号朝冷侧，其余锋朝暖侧；互换时反转点序，使符号仍指向正确一侧
      const turn = (l.kind === 'warm-front') !== (kind === 'warm-front') && l.kind.endsWith('-front') && kind.endsWith('-front');
      return { ...l, kind, subtype: undefined, points: turn ? l.points.slice().reverse() : l.points };
    });
  const remove = (id: string) => {
    const hit = lines.find((l) => l.id === id);
    if (!hit) return;
    setRemoved((old) => [...old, hit]);
    setLines((old) => old.filter((l) => l.id !== id));
    setSelectedId(null);
  };
  const restore = () => {
    const last = removed[removed.length - 1];
    if (!last) return;
    setRemoved((old) => old.slice(0, -1));
    setLines((old) => [...old, last]);
    setSelectedId(last.id);
  };

  const valid = source && validOf(source);
  const place = source?.kind === 'gfs' ? REGIONS[source.region].name : '';
  const sourceText = source?.kind === 'gfs' ? `GFS 0.5°，${utcShort(validOf({ ...source, hour: 0 }))} 起报 +${source.hour}h` : (source?.name ?? '');
  const heading = `${place}${/^\d/.test(VIEWS[view].full) ? ' ' : ''}${VIEWS[view].full}`;
  const caption = valid ? `${heading}　${bjt(valid)}（北京时）　${sourceText}` : '';
  const stamp = valid ? valid.toISOString().replace(/[-:T]/g, '').slice(0, 10) : '';

  const exportAs = async (type: string) => {
    if (!source || !valid) return;
    const name = `lines_${view}_${stamp}`;
    if (type === 'png') {
      const blob = await chart.current?.toPng(caption);
      if (blob) download(`${name}.png`, blob);
    } else if (type === 'geojson') {
      download(`${name}.geojson`, new Blob([JSON.stringify(toGeoJson(shown, { validTime: valid.toISOString(), source: sourceText }), null, 1)], { type: 'application/geo+json' }));
    } else {
      const hour = source.kind === 'gfs' ? source.hour : 0;
      const text = toDiamond14(shown, { title: `客观分析_${VIEWS[view].name}`, time: new Date(valid.getTime() - hour * 3600_000), forecastHour: hour }, type as Diamond14Dialect);
      download(`${name}.14`, new Blob([text], { type: 'text/plain' }));
    }
    setNotice(`已导出 ${shown.length} 条线`);
  };

  const save = async (form: FormData) => {
    if (!source || !valid) return;
    setSaving(true);
    setError('');
    const body = {
      title: String(form.get('title') ?? ''),
      analyst: String(form.get('analyst') ?? ''),
      source: source.kind,
      cycle: source.kind === 'gfs' ? source.cycle : null,
      forecastHour: source.kind === 'gfs' ? source.hour : 0,
      validTime: valid.toISOString(),
      region: source.kind === 'gfs' ? source.region : JSON.stringify(Object.values(source.extent).map((x) => Math.round(x))),
      view,
      options,
      // 低于可信度下限的线没有显示，也不入库
      lines: lines.filter((l) => l.edited || l.confidence >= minConfidence),
    };
    const res = await fetch('/api/analyses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const reply = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      setError(reply?.error ?? '保存失败，请检查网络');
      return;
    }
    setNotice(`已保存「${body.title}」，${body.lines.length} 条线`);
    setArchiveVersion((v) => v + 1);
    (document.getElementById('save-form') as HTMLElement | null)?.hidePopover();
  };

  const openSaved = async (id: number) => {
    const res = await fetch(`/api/analyses/${id}`).catch(() => null);
    const row = (await res?.json().catch(() => null)) as Saved | null;
    if (!res?.ok || !row) {
      setError('打开存档失败');
      return;
    }
    // 旧存档的参数结构可能不同，只取仍然有效的部分
    const saved = mergeOptions(row.options as unknown as Record<string, unknown>);
    setOptions(saved);
    setView(row.view);
    floor.current ??= minConfidence;
    setMinConfidence(0);
    setTab('lines');
    if (row.source === 'gfs' && row.cycle && isRegion(row.region)) {
      await open({ kind: 'gfs', cycle: row.cycle, hour: row.forecastHour, region: row.region }, saved, row.lines);
    } else {
      const [south, north, west, east] = JSON.parse(row.region) as number[];
      await open({ kind: 'file', name: `${row.title}（要素场未入库）`, validTime: new Date(row.validTime), input: null, extent: { south, north, west, east } }, saved, row.lines);
    }
    setNotice(`已打开「${row.title}」`);
  };

  const importFiles = (r: ImportResult) => {
    // 直接切到有资料的视图
    const has = (k: ViewKey) => k !== 'composite' && !!r.input.levels[VIEWS[k].level];
    setView(has('500') && has('surface') ? 'composite' : (VIEW_ORDER.find(has) ?? 'composite'));
    setTab('lines');
    void open({ kind: 'file', name: r.name, validTime: r.validTime, input: r.input, extent: boundsOf(r.input) }, options);
  };

  const step = (patch: Partial<Extract<Source, { kind: 'gfs' }>>) => {
    const from = source?.kind === 'gfs' ? source : { kind: 'gfs' as const, cycle: latest ?? '', hour: 0, region: 'east-asia' as RegionId };
    if (from.cycle || patch.cycle) void open({ ...from, ...patch }, options);
  };

  const gfs = source?.kind === 'gfs' ? source : null;
  const extent = source?.kind === 'file' ? source.extent : REGIONS[gfs?.region ?? 'east-asia'].extent;
  const busy = status === 'locating' || status === 'loading' || status === 'analyzing';
  const field = 'h-9 rounded border border-rule bg-white px-2 text-sm text-ink hover:border-mute disabled:opacity-50';

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <header className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-rule bg-white px-4 py-2.5">
        <h1 className="font-song text-lg font-bold tracking-wide text-ink">天气系统线客观分析</h1>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="起报日期（世界时）"
            min="2021-01-01"
            max={latest ? cycleDate(latest) : undefined}
            value={gfs ? cycleDate(gfs.cycle) : ''}
            onChange={(e) => e.target.value && step({ cycle: e.target.value.replaceAll('-', '') + (gfs?.cycle.slice(8) ?? '00') })}
            className={`${field} tabular-nums`}
          />
          <select aria-label="起报时次" value={gfs?.cycle.slice(8) ?? '00'} disabled={!gfs} onChange={(e) => gfs && step({ cycle: gfs.cycle.slice(0, 8) + e.target.value })} className={field}>
            {['00', '06', '12', '18'].map((h) => (
              <option key={h} value={h}>
                {h}Z 起报
              </option>
            ))}
          </select>
          <div className="flex">
            <button type="button" aria-label="前一时效" disabled={!gfs || gfs.hour < 6} onClick={() => gfs && step({ hour: gfs.hour - 6 })} className={`${field} rounded-r-none px-3`}>
              ‹
            </button>
            <select aria-label="预报时效" value={gfs?.hour ?? 0} disabled={!gfs} onChange={(e) => step({ hour: +e.target.value })} className={`${field} -mx-px rounded-none tabular-nums`}>
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {h ? `+${h}h` : '分析场'}
                </option>
              ))}
            </select>
            <button type="button" aria-label="后一时效" disabled={!gfs || gfs.hour >= 120} onClick={() => gfs && step({ hour: gfs.hour + 6 })} className={`${field} rounded-l-none px-3`}>
              ›
            </button>
          </div>
          <select aria-label="区域" value={gfs?.region ?? 'east-asia'} disabled={!gfs} onChange={(e) => step({ region: e.target.value as RegionId })} className={field}>
            {Object.entries(REGIONS).map(([id, r]) => (
              <option key={id} value={id}>
                {r.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void openLatest(gfs?.region, options)} className={`${field} px-3`}>
            最近时次
          </button>
          <button type="button" onClick={() => importer.current?.open()} className={`${field} px-3`}>
            打开本地文件
          </button>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section className="relative h-[68dvh] min-h-80 lg:h-auto lg:min-w-0 lg:flex-1" aria-label="天气图">
          <ChartView
            ref={chart}
            input={input}
            extent={extent}
            level={VIEWS[view].level}
            shade={shade}
            lines={shown}
            centers={centers[VIEWS[view].level] ?? []}
            selectedId={selectedId}
            tagLevels={view === 'composite'}
            onSelect={(id) => {
              setSelectedId(id);
              if (id) setTab('lines');
            }}
            onMove={move}
          >
            <div data-ui className="absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2">
              <div className="flex overflow-hidden rounded border border-rule bg-white" role="tablist" aria-label="图层次">
                {VIEW_ORDER.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={view === k}
                    onClick={() => {
                      setView(k);
                      setSelectedId(null);
                    }}
                    className={`h-9 border-l border-rule px-3 text-sm whitespace-nowrap first:border-l-0 ${view === k ? 'bg-ink text-white' : 'text-ink hover:bg-accent-soft'}`}
                  >
                    {VIEWS[k].name}
                  </button>
                ))}
              </div>
              <label className="flex h-9 items-center gap-1.5 rounded border border-rule bg-white pl-2.5 text-sm text-mute">
                填色
                <select value={shade} onChange={(e) => setShade(e.target.value as ShadeKey)} className="h-full rounded bg-white pr-1 text-ink">
                  <option value="none">无</option>
                  <option value="vort">涡度</option>
                  <option value="conv">辐合</option>
                  <option value="thse">θse</option>
                  <option value="temp">气温</option>
                </select>
              </label>
            </div>

            {valid && (
              <div data-ui className="absolute bottom-3 left-3 max-w-[calc(100%-9.5rem)] border border-ink bg-white p-[3px]">
                <div className="border border-ink px-3 py-1.5 text-ink">
                  <p className="font-song text-[15px] leading-snug font-bold">
                    {heading}
                  </p>
                  <p className="text-xs leading-relaxed tabular-nums">{bjt(valid)}（北京时）</p>
                  <p className="text-xs leading-relaxed text-mute tabular-nums">{sourceText}</p>
                </div>
              </div>
            )}

            {(busy || status === 'error') && (
              <div className="pointer-events-none absolute inset-x-0 top-16 flex justify-center px-4">
                <div data-ui role="status" className="pointer-events-auto flex max-w-md items-center gap-3 rounded border border-rule bg-white px-4 py-2.5 text-sm shadow-sm">
                  {busy ? (
                    <>
                      <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-rule border-t-accent motion-reduce:animate-none" aria-hidden />
                      {status === 'locating' ? '正在查询最近的 GFS 时次…' : status === 'loading' ? '正在读取 GFS 资料，约 5 MB…' : '正在识别…'}
                    </>
                  ) : (
                    <>
                      <span className="text-alarm">{error}</span>
                      <button type="button" onClick={() => (source ? void open(source, options) : void openLatest())} className="shrink-0 font-medium text-accent hover:underline">
                        重试
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </ChartView>
        </section>

        <aside className="flex min-h-[28rem] flex-col border-t border-rule bg-white lg:min-h-0 lg:w-[22.5rem] lg:border-t-0 lg:border-l" aria-label="分析结果">
          <div className="flex items-center justify-between border-b border-rule px-2">
            <div role="tablist" aria-label="面板" className="flex">
              {([['lines', '结果'], ['params', '阈值'], ['archive', '存档']] as const).map(([k, n]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={tab === k}
                  onClick={() => setTab(k)}
                  className={`h-11 border-b-2 px-3 text-sm ${tab === k ? 'border-ink font-medium text-ink' : 'border-transparent text-mute hover:text-ink'}`}
                >
                  {n}
                  {k === 'lines' && <span className="ml-1.5 tabular-nums">{shown.length}</span>}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 pr-2">
              <select
                aria-label="导出"
                value=""
                disabled={!shown.length}
                onChange={(e) => void exportAs(e.target.value)}
                className="h-8 w-[4.6rem] rounded border border-rule bg-white px-1.5 text-[13px] text-ink hover:border-mute disabled:opacity-50"
              >
                <option value="" disabled>
                  导出
                </option>
                <option value="micaps-system">MICAPS 14 类（Micaps-system 编码）</option>
                <option value="standard">MICAPS 14 类（标准编码）</option>
                <option value="geojson">GeoJSON</option>
                <option value="png">PNG 图片</option>
              </select>
              <button type="button" popoverTarget="save-form" disabled={!lines.length} className="h-8 rounded bg-accent px-3 text-[13px] font-medium text-white hover:bg-ink disabled:opacity-40">
                保存
              </button>
            </div>
          </div>

          <form
            id="save-form"
            popover="auto"
            action={save}
            className="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-md border border-rule bg-white p-5 text-ink backdrop:bg-ink/40"
          >
            <h2 className="font-song text-lg font-bold">保存分析</h2>
            <label className="mt-4 block text-sm text-mute">
              标题
              <input name="title" required maxLength={120} key={caption} defaultValue={valid ? `${bjt(valid)}${place}${view === 'composite' || view === 'surface' ? VIEWS[view].name : `${view} hPa `}分析` : ''} className="mt-1 h-10 w-full rounded border border-rule px-3 text-ink" />
            </label>
            <label className="mt-3 block text-sm text-mute">
              分析人（可不填）
              <input name="analyst" maxLength={40} className="mt-1 h-10 w-full rounded border border-rule px-3 text-ink" />
            </label>
            {error && status !== 'error' && (
              <p role="alert" className="mt-3 text-sm text-alarm">
                {error}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" popoverTarget="save-form" popoverTargetAction="hide" className="h-9 rounded border border-rule px-4 text-sm hover:border-mute">
                取消
              </button>
              <button type="submit" disabled={saving} className="h-9 rounded bg-accent px-4 text-sm font-medium text-white hover:bg-ink disabled:opacity-50">
                {saving ? '正在保存…' : '保存'}
              </button>
            </div>
          </form>

          {(notice || (error && status !== 'error')) && (
            <p role="status" className={`border-b border-rule px-4 py-2 text-[13px] ${error ? 'text-alarm' : 'text-mute'}`}>
              {error || notice}
            </p>
          )}

          {tab === 'lines' && (
            <LinePanel
              lines={shown}
              counts={counts}
              visible={visible}
              minConfidence={minConfidence}
              selectedId={selectedId}
              removed={removed.length}
              busy={busy}
              onToggle={(k) => setVisible((old) => ({ ...old, [k]: !old[k] }))}
              onConfidence={setMinConfidence}
              onSelect={setSelectedId}
              onKind={setKind}
              onFlip={flip}
              onRemove={remove}
              onRestore={restore}
            />
          )}
          {tab === 'params' && <ThresholdPanel view={view} options={options} edits={edits} onChange={changeOptions} />}
          {tab === 'archive' && <ArchivePanel version={archiveVersion} onOpen={(id) => void openSaved(id)} />}
          <p className="border-t border-rule px-4 py-2 text-xs leading-relaxed text-mute">
            百分比是与预报员画法吻合的概率，由历史人工分析率定；“达标”只表示判据满足程度。结果供参考，需人工核对。
          </p>
        </aside>
      </main>
      <ImportDialog ref={importer} onImport={importFiles} />
    </div>
  );
}
