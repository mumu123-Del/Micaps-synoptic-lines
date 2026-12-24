'use client';

import { lineShapes } from '@/lib/chart/glyphs';
import { TOGGLES, type ReviewLine, type Toggle } from '@/lib/review';
import { membership } from '@/lib/synoptic/detectors';
import { LINE_KINDS, LINE_NAMES, type LevelKey, type LineKind } from '@/lib/synoptic/types';

export function Glyph({ kind, level, width = 44 }: { kind: LineKind; level: LevelKey; width?: number }) {
  // 锋线缩得更小，使准静止锋、锢囚锋能同时显出两种符号
  const shapes = lineShapes(kind, level, [[3, 12], [width / 2, 12], [width - 3, 12]], kind.endsWith('-front') ? 0.58 : 0.72);
  return (
    <svg width={width} height={20} viewBox={`0 0 ${width} 20`} aria-hidden className="shrink-0" strokeLinecap="round">
      {shapes.map((s, i) => (
        <path key={i} d={s.d} fill={s.fill ?? 'none'} stroke={s.stroke} strokeWidth={s.width} />
      ))}
    </svg>
  );
}

const levelName = (l: LevelKey) => (l === 'surface' ? '地面' : `${l} hPa`);
const place = ([la, lo]: [number, number]) => {
  const x = ((((lo + 180) % 360) + 360) % 360) - 180;
  return `${Math.abs(la).toFixed(0)}°${la >= 0 ? 'N' : 'S'} ${Math.abs(x).toFixed(0)}°${x >= 0 ? 'E' : 'W'}`;
};

interface Props {
  lines: ReviewLine[];
  counts: Record<Toggle, number>;
  visible: Record<Toggle, boolean>;
  minConfidence: number;
  selectedId: string | null;
  removed: number;
  busy: boolean;
  onToggle: (t: Toggle) => void;
  onConfidence: (x: number) => void;
  onSelect: (id: string | null) => void;
  onKind: (id: string, kind: LineKind) => void;
  onFlip: (id: string) => void;
  onRemove: (id: string) => void;
  onRestore: () => void;
}

export function LinePanel(p: Props) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-rule px-4 py-3">
        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="显示的线型">
          {(Object.keys(TOGGLES) as Toggle[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={p.visible[key]}
              onClick={() => p.onToggle(key)}
              className={`flex h-9 items-center justify-between rounded border px-2 text-[13px] ${p.visible[key] ? 'border-accent bg-accent-soft text-ink' : 'border-rule bg-white text-mute hover:border-mute'}`}
            >
              <span>{TOGGLES[key].name}</span>
              <span className="tabular-nums">{p.counts[key]}</span>
            </button>
          ))}
        </div>
        <label className="mt-3 flex items-center gap-3 text-[13px] text-mute">
          <span className="shrink-0">可信度不低于</span>
          <input type="range" min={0} max={0.95} step={0.05} value={p.minConfidence} onChange={(e) => p.onConfidence(+e.target.value)} className="min-w-0 flex-1 accent-accent" />
          <span className="w-9 text-right text-ink tabular-nums">{Math.round(p.minConfidence * 100)}%</span>
        </label>
      </div>

      {p.removed > 0 && (
        <div className="flex items-center justify-between border-b border-rule bg-paper px-4 py-2 text-[13px]">
          <span className="text-mute">已删除 {p.removed} 条</span>
          <button type="button" onClick={p.onRestore} className="font-medium text-accent hover:underline">
            撤销上一次删除
          </button>
        </div>
      )}

      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {p.lines.map((l) => {
          const open = l.id === p.selectedId;
          return (
            <li key={l.id} className={`border-b border-rule ${open ? 'bg-paper' : ''}`}>
              <button type="button" aria-expanded={open} onClick={() => p.onSelect(open ? null : l.id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-paper">
                <Glyph kind={l.kind} level={l.level} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="text-sm font-medium text-ink">{LINE_NAMES[l.kind]}</span>
                    {l.subtype && l.subtype !== LINE_NAMES[l.kind] && <span className="truncate text-xs text-mute">{l.subtype}</span>}
                    {l.edited && <span className="shrink-0 text-xs text-accent">已修改</span>}
                  </span>
                  <span className="mt-0.5 block text-xs text-mute tabular-nums">
                    {levelName(l.level)}，{Math.round(l.lengthKm / 10) * 10} km
                  </span>
                </span>
                <span className="shrink-0 text-right text-sm text-ink tabular-nums" title={l.calibrated ? '250 km 内有人工分析线的概率' : '判据达标程度，未经人工分析检验'}>
                  {l.calibrated ? `${Math.round(l.confidence * 100)}%` : <span className="text-mute">达标 {l.confidence.toFixed(2)}</span>}
                </span>
              </button>
              {open && <Detail line={l} {...p} />}
            </li>
          );
        })}
        {!p.lines.length && (
          <li className="px-4 py-10 text-center text-sm text-mute">{p.busy ? '正在识别…' : '当前视图没有符合条件的线。可调低可信度下限，或在「阈值」中把疏密调高。'}</li>
        )}
      </ul>
    </div>
  );
}

function Detail({ line, onKind, onFlip, onRemove }: { line: ReviewLine } & Props) {
  return (
    <div className="px-4 pb-4">
      <p className="text-xs text-mute tabular-nums">
        {place(line.points[0])} 至 {place(line.points[line.points.length - 1])}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-mute">
        {line.calibrated
          ? `按历史人工分析率定，同类线约 ${Math.round(line.confidence * 100)}% 能在 250 km 内找到预报员画的线。`
          : '此类线没有人工分析可供率定，数值只表示判据达标程度。'}
      </p>
      <table className="mt-2 w-full text-xs">
        <caption className="sr-only">判据实测值与参考值</caption>
        <thead className="text-left text-mute">
          <tr>
            <th className="pb-1 font-normal">判据</th>
            <th className="pb-1 text-right font-normal">实测</th>
            <th className="pb-1 pl-3 text-right font-normal">参考值</th>
          </tr>
        </thead>
        <tbody>
          {line.evidence.map((e) => (
            <tr key={e.key} className="border-t border-rule align-top">
              <td className="py-1.5 pr-2 text-ink">
                {e.label}
                <span className="relative mt-1 block h-1 w-full rounded-full bg-rule" aria-hidden>
                  <span className={`absolute inset-y-0 left-0 rounded-full ${e.pass ? 'bg-accent' : 'bg-mute'}`} style={{ width: `${membership(e) * 100}%` }} />
                  <span className="absolute -inset-y-0.5 left-1/2 w-px bg-ink" />
                </span>
              </td>
              <td className={`py-1.5 text-right whitespace-nowrap tabular-nums ${e.pass ? 'font-medium text-ink' : 'text-mute'}`}>
                {e.value.toFixed(1)} {e.unit}
              </td>
              <td className="py-1.5 pl-3 text-right whitespace-nowrap text-mute tabular-nums">
                {e.atMost ? '≤' : '≥'} {Number(e.threshold.toFixed(2))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
        <label className="flex items-center gap-2 text-mute">
          改为
          <select value={line.kind} onChange={(e) => onKind(line.id, e.target.value as LineKind)} className="h-8 rounded border border-rule bg-white px-2 text-ink">
            {LINE_KINDS.map((k) => (
              <option key={k} value={k}>
                {LINE_NAMES[k]}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => onFlip(line.id)} className="h-8 rounded border border-rule bg-white px-2.5 text-ink hover:border-mute">
          翻转朝向
        </button>
        <button type="button" onClick={() => onRemove(line.id)} className="h-8 rounded border border-rule bg-white px-2.5 text-alarm hover:border-alarm">
          删除
        </button>
      </div>
      <p className="mt-2 text-xs text-mute">在图上拖动白色圆点可调整位置。</p>
    </div>
  );
}
