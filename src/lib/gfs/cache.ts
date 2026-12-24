import { REGIONS, type RegionId } from '../regions';
import { packFields } from './pack';
import { latestCycle, loadGfs } from './source';

/** 进程内缓存：每个时次约 1.6 MB，保留最近 12 个；同一请求并发时只取一次数。 */
const LIMIT = 12;
const store = ((globalThis as typeof globalThis & { __gfsCache?: Map<string, Promise<Uint8Array<ArrayBuffer>>> }).__gfsCache ??= new Map());

export function packedFields(cycle: string, hour: number, region: RegionId): Promise<Uint8Array<ArrayBuffer>> {
  const key = `${cycle}+${hour}@${region}`;
  const hit = store.get(key);
  if (hit) {
    store.delete(key);
    store.set(key, hit);
    return hit;
  }
  const job = loadGfs({ cycle, hour, region: REGIONS[region].data }).then(packFields);
  store.set(key, job);
  job.catch(() => store.delete(key));
  while (store.size > LIMIT) store.delete(store.keys().next().value as string);
  return job;
}

let latest: { at: number; cycle: string } | null = null;

export async function cachedLatestCycle(): Promise<string> {
  if (!latest || Date.now() - latest.at > 10 * 60_000) latest = { at: Date.now(), cycle: await latestCycle() };
  return latest.cycle;
}
