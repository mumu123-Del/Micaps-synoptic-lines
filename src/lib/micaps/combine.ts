import { checkGrid, normalizeInput } from '../synoptic/analyze';
import type { AnalysisInput, LevelKey } from '../synoptic/types';
import { heightToGpm, type DiamondGrid } from './diamond';

export type Element = 'z' | 't' | 'rh' | 'wind';

export const ELEMENT_NAMES: Record<Element, string> = { z: '高度 / 海平面气压', t: '气温', rh: '相对湿度', wind: '风（U、V）' };

const LEVELS: LevelKey[] = ['200', '500', '700', '850', '925'];

/** 文件头的层次值对应的层；0、9999 及 1000 以上视为地面。 */
export function levelOf(level: number): LevelKey | null {
  if (level === 0 || level > 1000) return 'surface';
  return LEVELS.find((l) => Number(l) === level) ?? null;
}

/** 按标题和数值范围猜测第 4 类文件的要素，供用户确认。 */
export function guessElement(g: DiamondGrid): Element {
  if (g.type === 11) return 'wind';
  const t = g.title.toLowerCase();
  if (/高度|位势|气压|height|hgt|geop|mslp|prmsl|press/.test(t)) return 'z';
  if (/相对湿度|湿度|\brh\b|humid|rhum/.test(t)) return 'rh';
  if (/温度|气温|temp|tmp/.test(t)) return 't';
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of g.values) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  if (hi > 110) return 'z';
  return lo >= 0 && hi > 60 ? 'rh' : 't';
}

/** 把若干 MICAPS 格点文件合成分析输入。所有文件须在同一网格上。 */
export function combine(items: { grid: DiamondGrid; level: LevelKey; element: Element }[]): AnalysisInput {
  if (!items.length) throw new Error('没有可用的文件');
  const [{ grid: first }] = items;
  const input: AnalysisInput = { lats: first.lats, lons: first.lons, levels: {} };
  const seen = new Set<string>();
  for (const { grid: g, level, element } of items) {
    if (g.lats.length !== first.lats.length || g.lons.length !== first.lons.length || g.lats[0] !== first.lats[0] || g.lons[0] !== first.lons[0]) {
      throw new Error(`「${g.title || '未命名'}」与其他文件的网格不一致`);
    }
    const key = `${level}-${element}`;
    if (seen.has(key)) throw new Error(`${level === 'surface' ? '地面' : `${level} hPa`} ${ELEMENT_NAMES[element]} 重复，请只保留一个文件`);
    seen.add(key);
    const lev = (input.levels[level] ??= {});
    if (element === 'wind') {
      if (!g.v) throw new Error(`「${g.title}」不是第 11 类风场文件`);
      lev.u = g.values;
      lev.v = g.v;
    } else {
      lev[element] = element === 'z' ? heightToGpm(g.values, level) : g.values;
    }
  }
  // MICAPS 文件多为自北向南排列，统一整理后再交给绘图与识别
  const tidy = normalizeInput(input);
  checkGrid(tidy);
  return tidy;
}
