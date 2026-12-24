import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { analyses } from '@/db/schema';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

const parseId = async ({ params }: Context) => {
  const id = Number((await params).id);
  return Number.isInteger(id) && id > 0 && id < 2 ** 31 ? id : null;
};
const missing = () => Response.json({ error: '没有这条存档' }, { status: 404 });

export async function GET(_: Request, context: Context) {
  const id = await parseId(context);
  if (!id) return missing();
  try {
    const [row] = await db.select().from(analyses).where(eq(analyses.id, id));
    return row ? Response.json(row) : missing();
  } catch (err) {
    console.error('GET /api/analyses/[id]', err);
    return Response.json({ error: '读取存档失败' }, { status: 500 });
  }
}

export async function DELETE(_: Request, context: Context) {
  const id = await parseId(context);
  if (!id) return missing();
  try {
    const rows = await db.delete(analyses).where(eq(analyses.id, id)).returning({ id: analyses.id });
    return rows.length ? Response.json({ id }) : missing();
  } catch (err) {
    console.error('DELETE /api/analyses/[id]', err);
    return Response.json({ error: '删除失败' }, { status: 500 });
  }
}
