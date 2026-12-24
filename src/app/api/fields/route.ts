import { cachedLatestCycle, packedFields } from '@/lib/gfs/cache';
import { validateRequest } from '@/lib/gfs/source';
import { isRegion } from '@/lib/regions';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** 不带 cycle 时返回最近完整起报时次；带 cycle 时返回该时次要素场的二进制包。 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const cycle = q.get('cycle');
  try {
    if (!cycle) return Response.json({ latest: await cachedLatestCycle() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : '查询最近时次失败' }, { status: 502 });
  }
  const hour = Number(q.get('hour') ?? 0);
  const region = q.get('region') ?? 'east-asia';
  try {
    validateRequest({ cycle, hour });
    if (!isRegion(region)) throw new Error('未知区域');
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
  try {
    return new Response(await packedFields(cycle, hour, region as 'east-asia'), {
      headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' },
    });
  } catch (err) {
    console.error('GET /api/fields', err);
    return Response.json({ error: err instanceof Error ? err.message : '读取 GFS 资料失败' }, { status: 502 });
  }
}
