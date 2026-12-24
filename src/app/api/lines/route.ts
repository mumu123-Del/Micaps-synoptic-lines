import { z } from 'zod';
import { renderChart } from '@/lib/chart/svg';
import { cachedLatestCycle, packedFields } from '@/lib/gfs/cache';
import { unpackFields } from '@/lib/gfs/pack';
import { validTime, validateRequest } from '@/lib/gfs/source';
import { toAnnotations, toGeoJson } from '@/lib/micaps/adapter';
import { toDiamond14 } from '@/lib/micaps/diamond';
import { REGIONS, cropInput, inset, isRegion } from '@/lib/regions';
import { analyze } from '@/lib/synoptic/analyze';
import { mergeOptions } from '@/lib/synoptic/options';
import { LINE_KINDS, LINE_NAMES, type AnalysisInput, type AnalysisResult, type LevelKey, type LineKind } from '@/lib/synoptic/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const LEVELS = ['500', '700', '850', '925', 'surface'] as const;
const FORMATS = ['json', 'annotations', 'geojson', 'diamond14', 'diamond14-standard', 'svg'] as const;
type Format = (typeof FORMATS)[number];

const list = <T extends string>(allowed: readonly T[], name: string) =>
  z
    .string()
    .transform((s) => s.split(',').filter(Boolean))
    .refine((xs): xs is T[] => xs.every((x) => (allowed as readonly string[]).includes(x)), `${name} 只能取 ${allowed.join('、')}`);

const querySchema = z.object({
  cycle: z.string().optional(),
  hour: z.coerce.number().int().default(0),
  region: z.string().refine(isRegion, '未知区域').default('east-asia'),
  level: list(LEVELS, 'level').optional(),
  kinds: list(LINE_KINDS, 'kinds').optional(),
  minConfidence: z.coerce.number().min(0).max(1).default(0),
  format: z.enum(FORMATS).default('json'),
});

const DEFAULT_KINDS = LINE_KINDS.filter((k) => k !== 'jet' && k !== 'ridge');

function reply(format: Format, result: AnalysisResult, meta: { title: string; time: Date; forecastHour: number }, extra: Record<string, unknown> = {}) {
  const { lines } = result;
  const text = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  if (format === 'annotations') return Response.json({ ...extra, annotations: toAnnotations(lines) });
  if (format === 'geojson') return Response.json(toGeoJson(lines, extra));
  if (format === 'diamond14') return text(toDiamond14(lines, meta, 'micaps-system'));
  if (format === 'diamond14-standard') return text(toDiamond14(lines, meta, 'standard'));
  return Response.json({ ...extra, ...result });
}

const fail = (err: unknown, status: number) =>
  Response.json({ error: err instanceof z.ZodError ? err.issues.map((i) => i.message).join('；') : err instanceof Error ? err.message : '识别失败' }, { status });

/** 对 GFS 资料做识别，供其他系统直接调用。 */
export async function GET(request: Request) {
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return fail(parsed.error, 400);
  const q = parsed.data;
  const region = q.region as keyof typeof REGIONS;
  let cycle = q.cycle;
  try {
    cycle ??= await cachedLatestCycle();
  } catch (err) {
    return fail(err, 502);
  }
  try {
    validateRequest({ cycle, hour: q.hour });
  } catch (err) {
    return fail(err, 400);
  }
  try {
    const input = unpackFields((await packedFields(cycle, q.hour, region)).buffer);
    const { domain, extent, name } = REGIONS[region];
    const result = analyze(cropInput(input, domain), {
      levels: q.level as LevelKey[] | undefined,
      kinds: (q.kinds as LineKind[] | undefined) ?? DEFAULT_KINDS,
      clip: inset(domain),
    });
    result.lines = result.lines.filter((l) => l.confidence >= q.minConfidence);
    const time = validTime(cycle, q.hour);
    const title = `客观分析 GFS ${cycle} +${q.hour}h`;
    if (q.format === 'svg') {
      const level = (q.level?.[0] ?? 'surface') as LevelKey;
      const kinds = [...new Set(result.lines.map((l) => LINE_NAMES[l.kind]))].join('、');
      const svg = renderChart(input, result, { extent, level, title: `${name} ${level === 'surface' ? '地面' : `${level} hPa`}　${time.toISOString().slice(0, 16)}Z（起报 ${cycle}，+${q.hour}h）　${kinds}` });
      return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' } });
    }
    return reply(q.format, result, { title, time: validTime(cycle, 0), forecastHour: q.hour }, { cycle, hour: q.hour, validTime: time.toISOString(), region });
  } catch (err) {
    console.error('GET /api/lines', err);
    return fail(err, 502);
  }
}

const field = z.array(z.number().nullable()).max(400_000);
const layer = z.object({ z: field.optional(), t: field.optional(), rh: field.optional(), u: field.optional(), v: field.optional() });
const bodySchema = z.object({
  lats: z.array(z.number().min(-90).max(90)).min(5).max(1500),
  lons: z.array(z.number().min(-360).max(360)).min(5).max(3000),
  levels: z.partialRecord(z.enum(LEVELS), layer).refine((x) => Object.keys(x).length > 0, '至少需要一层资料'),
  surfacePressure: field.optional(),
  kinds: z.array(z.enum(LINE_KINDS as [LineKind, ...LineKind[]])).optional(),
  minConfidence: z.number().min(0).max(1).default(0),
  options: z.record(z.string(), z.unknown()).optional(),
  validTime: z.iso.datetime({ offset: true }).optional(),
  format: z.enum(['json', 'annotations', 'geojson', 'diamond14', 'diamond14-standard']).default('json'),
});

/** 对调用方提供的格点场做识别。null 表示缺测。 */
export async function POST(request: Request) {
  if (Number(request.headers.get('content-length') ?? 0) > 40_000_000) return fail(new Error('请求体超过 40 MB'), 413);
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(parsed.error, 400);
  const b = parsed.data;
  try {
    const num = (f?: (number | null)[]) => f && Float32Array.from(f, (x) => x ?? NaN);
    const levels: AnalysisInput['levels'] = {};
    for (const key of LEVELS) {
      const l = b.levels[key];
      if (l) levels[key] = { z: num(l.z), t: num(l.t), rh: num(l.rh), u: num(l.u), v: num(l.v) };
    }
    const result = analyze(
      { lats: b.lats, lons: b.lons, levels, surfacePressure: num(b.surfacePressure) },
      { options: mergeOptions(b.options), kinds: b.kinds ?? DEFAULT_KINDS },
    );
    result.lines = result.lines.filter((l) => l.confidence >= b.minConfidence);
    return reply(b.format, result, { title: '客观分析', time: new Date(b.validTime ?? Date.now()), forecastHour: 0 });
  } catch (err) {
    return fail(err, 422);
  }
}
