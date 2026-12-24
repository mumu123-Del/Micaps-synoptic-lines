'use client';

import { useEffect, useState } from 'react';
import { bjt } from '@/lib/client/time';
import { VIEWS, type ViewKey } from '@/lib/review';

export interface ArchiveRow {
  id: number;
  title: string;
  analyst: string;
  source: 'gfs' | 'file';
  cycle: string | null;
  forecastHour: number;
  validTime: string;
  region: string;
  view: ViewKey;
  createdAt: string;
  lineCount: number;
}

interface Props {
  /** 保存后递增，触发重新读取。 */
  version: number;
  onOpen: (id: number) => void;
}

export function ArchivePanel({ version, onOpen }: Props) {
  const [rows, setRows] = useState<ArchiveRow[] | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    fetch('/api/analyses')
      .then(async (res) => {
        const body = await res.json();
        if (!live) return;
        if (!res.ok) throw new Error(body.error);
        setRows(body.analyses);
        setError('');
      })
      .catch((err: Error) => live && setError(err.message || '读取存档失败'));
    return () => {
      live = false;
    };
  }, [version]);

  const remove = async (id: number) => {
    const res = await fetch(`/api/analyses/${id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok || res?.status === 404) setRows((old) => old?.filter((r) => r.id !== id) ?? null);
    else setError('删除失败，请重试');
    setConfirming(null);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {error && <p className="border-b border-rule px-4 py-3 text-sm text-alarm">{error}</p>}
      {!rows && !error && <p className="px-4 py-10 text-center text-sm text-mute">正在读取存档…</p>}
      {rows?.length === 0 && <p className="px-4 py-10 text-center text-sm text-mute">还没有存档。核对完分析线后点「保存」，会出现在这里。</p>}
      <ul>
        {rows?.map((r) => (
          <li key={r.id} className="border-b border-rule px-4 py-3">
            <p className="text-sm font-medium text-ink">{r.title}</p>
            <p className="mt-0.5 text-xs text-mute tabular-nums">
              {bjt(new Date(r.validTime))}，{VIEWS[r.view]?.full}，{r.lineCount} 条线{r.analyst && `，${r.analyst}`}
            </p>
            <div className="mt-2 flex gap-2 text-[13px]">
              <button type="button" onClick={() => onOpen(r.id)} className="h-8 rounded border border-rule bg-white px-3 text-ink hover:border-mute">
                打开
              </button>
              {confirming === r.id ? (
                <>
                  <button type="button" onClick={() => remove(r.id)} className="h-8 rounded bg-alarm px-3 text-white">
                    确认删除
                  </button>
                  <button type="button" onClick={() => setConfirming(null)} className="h-8 px-2 text-mute hover:text-ink">
                    取消
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setConfirming(r.id)} className="h-8 px-2 text-mute hover:text-alarm">
                  删除
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
