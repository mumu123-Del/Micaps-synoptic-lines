'use client';

import type { ViewKey } from '@/lib/review';
import { DEFAULT_OPTIONS, type AnalysisOptions } from '@/lib/synoptic/options';

type Path = [keyof AnalysisOptions, ...string[]];
interface Item {
  path: Path;
  label: string;
  unit: string;
  range: [min: number, max: number, step: number];
}

const VORT = '10⁻⁵ s⁻¹';

const density = (path: Path): Item => ({ path, label: '疏密（负值少而准，正值多而全）', unit: '', range: [-1.5, 1.5, 0.1] });
const wind = (level: string): Item[] => [
  density(['wind', level, 'density']),
  { path: ['wind', level, 'minLengthKm'], label: '最短长度', unit: 'km', range: [200, 1200, 50] },
];
const ridge = (level: string): Item[] => [
  { path: ['ridge', level, 'curvWeak'], label: '曲率涡度，延伸段', unit: VORT, range: [0.6, 5, 0.1] },
  { path: ['ridge', level, 'curvStrong'], label: '曲率涡度，主体段', unit: VORT, range: [1, 8, 0.1] },
  { path: ['ridge', level, 'minLengthKm'], label: '最短长度', unit: 'km', range: [300, 1500, 50] },
];
const conv = (level: string): Item[] => [
  { path: ['convergence', level, 'convWeak'], label: '水平辐合，延伸段', unit: VORT, range: [0.5, 6, 0.1] },
  { path: ['convergence', level, 'convStrong'], label: '水平辐合，主体段', unit: VORT, range: [1, 10, 0.2] },
  { path: ['convergence', level, 'minLengthKm'], label: '最短长度', unit: 'km', range: [200, 1200, 50] },
];
const FRONT: Item[] = [
  density(['front', 'density']),
  { path: ['front', 'gradMin'], label: 'θse 梯度下限', unit: 'K/100km', range: [0.8, 5, 0.1] },
  { path: ['front', 'coldSpeed'], label: '冷锋：法向风大于', unit: 'm/s', range: [0.5, 6, 0.1] },
  { path: ['front', 'warmSpeed'], label: '暖锋：反向法向风大于', unit: 'm/s', range: [0.5, 8, 0.1] },
  { path: ['front', 'minLengthKm'], label: '最短长度', unit: 'km', range: [200, 1200, 50] },
];

const GROUPS: Record<ViewKey, [string, Item[]][]> = {
  composite: [['地面锋线', FRONT], ['500 hPa 槽线', wind('500')], ['850 hPa 切变线、槽线', wind('850')]],
  '500': [['槽线、高原切变线', wind('500')], ['脊线', ridge('500')]],
  '700': [['槽线、切变线', wind('700')], ['脊线', ridge('700')]],
  '850': [['槽线、切变线', wind('850')], ['辐合线', conv('850')]],
  '925': [['槽线、切变线', wind('925')], ['辐合线', conv('925')]],
  surface: [['锋线', FRONT], ['辐合线', conv('surface')]],
};

function read(o: AnalysisOptions, path: Path): number {
  return path.reduce<unknown>((x, k) => (x as Record<string, unknown>)[k], o) as number;
}

function write(o: AnalysisOptions, path: Path, value: unknown): AnalysisOptions {
  const set = (node: Record<string, unknown>, [k, ...rest]: string[]): Record<string, unknown> => ({
    ...node,
    [k]: rest.length ? set(node[k] as Record<string, unknown>, rest) : value,
  });
  return set(o as unknown as Record<string, unknown>, path) as unknown as AnalysisOptions;
}

interface Props {
  view: ViewKey;
  options: AnalysisOptions;
  edits: number;
  onChange: (o: AnalysisOptions) => void;
}

export function ThresholdPanel({ view, options, edits, onChange }: Props) {
  const showLevel = view === 'surface' || view === 'composite';
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6">
      <div className="flex items-center justify-between gap-3 py-3 text-[13px]">
        <p className="text-mute">{edits ? `调整后会重新识别，已有的 ${edits} 处人工修改将丢弃。` : '调整后自动重新识别。'}</p>
        <button
          type="button"
          disabled={options === DEFAULT_OPTIONS}
          onClick={() => onChange(DEFAULT_OPTIONS)}
          className="h-8 shrink-0 rounded border border-rule bg-white px-2.5 text-ink hover:border-mute disabled:text-mute disabled:opacity-60"
        >
          恢复默认
        </button>
      </div>
      {showLevel && (
        <label className="flex items-center justify-between border-t border-rule py-3 text-[13px] text-ink">
          判断锋区所用等压面
          <select value={options.front.level} onChange={(e) => onChange(write(options, ['front', 'level'], e.target.value))} className="h-8 rounded border border-rule bg-white px-2">
            <option value="both">850 与 925 hPa</option>
            <option value="850">850 hPa</option>
            <option value="925">925 hPa</option>
          </select>
        </label>
      )}
      {GROUPS[view].map(([title, items]) => (
        <fieldset key={title} className="border-t border-rule pt-3 pb-4">
          <legend className="float-left mb-2 w-full text-sm font-medium text-ink">{title}</legend>
          <div className="clear-both space-y-3">
            {items.map((it) => {
              const value = read(options, it.path);
              const base = read(DEFAULT_OPTIONS, it.path);
              return (
                <label key={it.path.join('.')} className="block text-[13px]">
                  <span className="flex justify-between gap-2">
                    <span className="text-mute">{it.label}</span>
                    <span className={`tabular-nums ${value === base ? 'text-ink' : 'font-medium text-accent'}`}>
                      {value > 0 && it.range[0] < 0 ? '+' : ''}
                      {value} {it.unit}
                    </span>
                  </span>
                  <input
                    type="range"
                    min={it.range[0]}
                    max={it.range[1]}
                    step={it.range[2]}
                    value={value}
                    onChange={(e) => onChange(write(options, it.path, +e.target.value))}
                    className="mt-1 w-full accent-accent"
                  />
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
