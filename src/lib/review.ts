import { z } from 'zod';
import { overlap } from './synoptic/polyline';
import { LINE_KINDS, type DetectedLine, type LevelKey, type LineKind } from './synoptic/types';

/** 识别结果加人工核对状态。 */
export interface ReviewLine extends DetectedLine {
  /** 人工改过位置或类型。 */
  edited?: boolean;
}

export type ViewKey = 'composite' | '500' | '700' | '850' | '925' | 'surface';

/** 对象的数字键会被排到最前，因此次序单独列出。 */
export const VIEW_ORDER: ViewKey[] = ['composite', '500', '700', '850', '925', 'surface'];

export const VIEWS: Record<ViewKey, { name: string; full: string; level: LevelKey }> = {
  composite: { name: '综合', full: '高空地面综合图', level: 'surface' },
  '500': { name: '500', full: '500 hPa 高度场', level: '500' },
  '700': { name: '700', full: '700 hPa 高度场', level: '700' },
  '850': { name: '850', full: '850 hPa 高度场', level: '850' },
  '925': { name: '925', full: '925 hPa 高度场', level: '925' },
  surface: { name: '地面', full: '海平面气压场', level: 'surface' },
};

export type Toggle = 'trough' | 'shear-line' | 'convergence-line' | 'front' | 'ridge' | 'jet';

export const TOGGLES: Record<Toggle, { name: string; sample: LineKind }> = {
  trough: { name: '槽线', sample: 'trough' },
  'shear-line': { name: '切变线', sample: 'shear-line' },
  'convergence-line': { name: '辐合线', sample: 'convergence-line' },
  front: { name: '锋线', sample: 'cold-front' },
  ridge: { name: '脊线', sample: 'ridge' },
  jet: { name: '急流轴', sample: 'jet' },
};

export const toggleOf = (kind: LineKind): Toggle => (kind.endsWith('-front') ? 'front' : (kind as Toggle));

/**
 * 某一视图应显示的线。综合图按规范的优先次序取舍：500 hPa 槽线与地面锋线优先，
 * 低层切变线、地面辐合线与锋线重合时不再重复绘制。
 */
export function linesForView<T extends DetectedLine>(lines: T[], view: ViewKey): T[] {
  if (view !== 'composite') return lines.filter((l) => l.level === VIEWS[view].level);
  const fronts = lines.filter((l) => l.level === 'surface' && l.kind.endsWith('-front'));
  const frontal = fronts.flatMap((l) => l.points);
  const shear: T[] = [];
  for (const level of ['850', '700'] as const) {
    for (const l of lines) {
      if (l.level !== level || l.kind !== 'shear-line') continue;
      if (overlap(l.points, frontal, 200) < 0.5 && !shear.some((s) => overlap(l.points, s.points, 200) > 0.5)) shear.push(l);
    }
  }
  const taken = shear.flatMap((l) => l.points);
  return [
    ...lines.filter((l) => l.level === '500' && l.kind !== 'jet'),
    ...shear,
    ...lines.filter((l) => l.level === '850' && l.kind === 'jet'),
    ...lines.filter((l) => l.level === 'surface' && l.kind === 'convergence-line' && overlap(l.points, taken, 200) < 0.5),
    ...fronts,
  ];
}

const evidence = z.object({
  key: z.string().max(40),
  label: z.string().max(60),
  value: z.number(),
  unit: z.string().max(20),
  threshold: z.number(),
  atMost: z.boolean().optional(),
  pass: z.boolean(),
});

export const reviewLineSchema = z.object({
  id: z.string().min(1).max(80),
  kind: z.enum(LINE_KINDS as [LineKind, ...LineKind[]]),
  level: z.enum(['200', '500', '700', '850', '925', 'surface']),
  points: z.array(z.tuple([z.number().min(-90).max(90), z.number().min(-360).max(360)])).min(2).max(600),
  lengthKm: z.number().min(0),
  confidence: z.number().min(0).max(1),
  calibrated: z.boolean().optional(),
  subtype: z.string().max(60).optional(),
  evidence: z.array(evidence).max(12),
  edited: z.boolean().optional(),
});
