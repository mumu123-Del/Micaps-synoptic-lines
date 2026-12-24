import { desc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { analyses } from '@/db/schema';
import { reviewLineSchema } from '@/lib/review';
import { mergeOptions } from '@/lib/synoptic/options';

export const dynamic = 'force-dynamic';

const createSchema = z.object({
  title: z.string().trim().min(1, '请填写标题').max(120),
  analyst: z.string().trim().max(40).default(''),
  source: z.enum(['gfs', 'file']),
  cycle: z.string().regex(/^\d{10}$/).nullable(),
  forecastHour: z.number().int().min(0).max(384),
  validTime: z.iso.datetime(),
  region: z.string().max(40),
  view: z.enum(['composite', '500', '700', '850', '925', 'surface']),
  options: z.record(z.string(), z.unknown()),
  lines: z.array(reviewLineSchema).max(600),
});

export async function GET() {
  try {
    const rows = await db
      .select({
        id: analyses.id,
        title: analyses.title,
        analyst: analyses.analyst,
        source: analyses.source,
        cycle: analyses.cycle,
        forecastHour: analyses.forecastHour,
        validTime: analyses.validTime,
        region: analyses.region,
        view: analyses.view,
        createdAt: analyses.createdAt,
        lineCount: sql<number>`jsonb_array_length(${analyses.lines})`,
      })
      .from(analyses)
      .orderBy(desc(analyses.createdAt))
      .limit(100);
    return Response.json({ analyses: rows });
  } catch (err) {
    console.error('GET /api/analyses', err);
    return Response.json({ error: '读取存档失败，请检查数据库连接' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues.map((i) => i.message).join('；') }, { status: 400 });
  const { validTime, options, ...rest } = parsed.data;
  try {
    const [row] = await db
      .insert(analyses)
      .values({ ...rest, validTime: new Date(validTime), options: mergeOptions(options) })
      .returning({ id: analyses.id });
    return Response.json({ id: row.id }, { status: 201 });
  } catch (err) {
    console.error('POST /api/analyses', err);
    return Response.json({ error: '保存失败，请检查数据库连接' }, { status: 500 });
  }
}
