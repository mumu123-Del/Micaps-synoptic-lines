'use client';

import { useRef, useState, type Ref, useImperativeHandle } from 'react';
import { ELEMENT_NAMES, combine, guessElement, levelOf, type Element } from '@/lib/micaps/combine';
import { parseDiamondGrid, type DiamondGrid } from '@/lib/micaps/diamond';
import type { AnalysisInput, LevelKey } from '@/lib/synoptic/types';

interface Item {
  name: string;
  grid: DiamondGrid;
  level: LevelKey;
  element: Element;
}

export interface ImportResult {
  name: string;
  input: AnalysisInput;
  validTime: Date;
}

export interface ImportHandle {
  open: () => void;
}

const LEVELS: [LevelKey, string][] = [['surface', '地面'], ['925', '925'], ['850', '850'], ['700', '700'], ['500', '500'], ['200', '200']];

async function readText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

export function ImportDialog({ ref, onImport }: { ref: Ref<ImportHandle>; onImport: (r: ImportResult) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [zone, setZone] = useState<'bjt' | 'utc'>('bjt');
  useImperativeHandle(ref, () => ({ open: () => dialog.current?.showModal() }));

  const add = async (files: FileList | null) => {
    const next: Item[] = [];
    const bad: string[] = [];
    for (const file of Array.from(files ?? [])) {
      try {
        const grid = parseDiamondGrid(await readText(file));
        const level = levelOf(grid.level);
        if (!level) throw new Error(`不使用 ${grid.level} hPa 层`);
        next.push({ name: file.name, grid, level, element: guessElement(grid) });
      } catch (err) {
        bad.push(`${file.name}：${(err as Error).message}`);
      }
    }
    setItems((old) => [...old, ...next]);
    setErrors(bad);
  };

  const run = () => {
    try {
      const input = combine(items);
      const { time, forecastHour } = items[0].grid;
      const at = Date.UTC(time.year, time.month - 1, time.day, time.hour + forecastHour - (zone === 'bjt' ? 8 : 0));
      onImport({ name: items[0].grid.title || items[0].name, input, validTime: new Date(Number.isNaN(at) ? Date.now() : at) });
      dialog.current?.close();
      setItems([]);
      setErrors([]);
    } catch (err) {
      setErrors([(err as Error).message]);
    }
  };

  const patch = (i: number, p: Partial<Item>) => setItems((old) => old.map((x, k) => (k === i ? { ...x, ...p } : x)));

  return (
    <dialog ref={dialog} aria-labelledby="import-title" className="m-auto w-[min(42rem,calc(100vw-2rem))] rounded-md border border-rule bg-white p-0 text-ink backdrop:bg-ink/40">
      <div className="p-5">
        <h2 id="import-title" className="font-song text-lg font-bold">
          打开 MICAPS 格点文件
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-mute">
          支持第 4 类（高度、气压、气温、相对湿度）和第 11 类（风）。识别槽线需要高度场，切变线和辐合线需要风场，锋线需要 850 hPa 的气温、相对湿度和风。文件在浏览器内解析，不会上传。
        </p>
        <label className="mt-4 flex h-20 cursor-pointer items-center justify-center rounded border border-dashed border-mute text-sm text-accent hover:bg-accent-soft">
          选择文件（可多选）
          <input type="file" multiple className="sr-only" onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
        </label>
        {errors.map((e) => (
          <p key={e} role="alert" className="mt-2 text-sm text-alarm">
            {e}
          </p>
        ))}
        {items.length > 0 && (
          <div className="mt-4 max-h-64 overflow-auto">
            <table className="w-full min-w-[30rem] text-sm">
              <thead className="text-left text-xs text-mute">
                <tr>
                  <th className="pb-1 font-normal">文件</th>
                  <th className="pb-1 font-normal">网格</th>
                  <th className="pb-1 font-normal">层次</th>
                  <th className="pb-1 font-normal">要素</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={`${it.name}-${i}`} className="border-t border-rule">
                    <td className="max-w-40 truncate py-1.5 pr-2" title={`${it.name} ${it.grid.title}`}>
                      {it.name}
                    </td>
                    <td className="py-1.5 pr-2 text-xs text-mute tabular-nums">
                      {it.grid.lons.length}×{it.grid.lats.length}
                    </td>
                    <td className="py-1.5 pr-2">
                      <select aria-label={`${it.name} 的层次`} value={it.level} onChange={(e) => patch(i, { level: e.target.value as LevelKey })} className="h-8 rounded border border-rule bg-white px-1">
                        {LEVELS.map(([k, n]) => (
                          <option key={k} value={k}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1.5 pr-2">
                      {it.grid.type === 11 ? (
                        ELEMENT_NAMES.wind
                      ) : (
                        <select aria-label={`${it.name} 的要素`} value={it.element} onChange={(e) => patch(i, { element: e.target.value as Element })} className="h-8 rounded border border-rule bg-white px-1">
                          {(['z', 't', 'rh'] as Element[]).map((k) => (
                            <option key={k} value={k}>
                              {ELEMENT_NAMES[k]}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td className="py-1.5 text-right">
                      <button type="button" onClick={() => setItems((old) => old.filter((_, k) => k !== i))} className="h-8 px-2 text-[13px] text-mute hover:text-alarm">
                        移除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-mute">
            文件时间为
            <select value={zone} onChange={(e) => setZone(e.target.value as 'bjt' | 'utc')} className="h-9 rounded border border-rule bg-white px-2 text-ink">
              <option value="bjt">北京时</option>
              <option value="utc">世界时</option>
            </select>
          </label>
          <div className="flex gap-2">
            <button type="button" onClick={() => dialog.current?.close()} className="h-9 rounded border border-rule px-4 text-sm hover:border-mute">
              取消
            </button>
            <button type="button" disabled={!items.length} onClick={run} className="h-9 rounded bg-accent px-4 text-sm font-medium text-white hover:bg-ink disabled:opacity-40">
              开始识别
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
