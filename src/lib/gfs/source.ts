import type { Bounds } from '../synoptic/analyze';
import type { AnalysisInput, LevelFields, LevelKey } from '../synoptic/types';
import { decodeGrib2 } from './grib2';

export interface GfsRequest {
  /** 起报时间，YYYYMMDDHH（UTC），时次为 00/06/12/18。 */
  cycle: string;
  /** 预报时效（小时）。 */
  hour: number;
  region: Bounds;
}

type Fetcher = (url: string, range?: string) => Promise<Uint8Array>;

/** NOAA 公开数据桶存有 2021 年以来的资料；NOMADS 只保留近 10 天，作备用。 */
const MIRRORS = ['https://noaa-gfs-bdp-pds.s3.amazonaws.com', 'https://nomads.ncep.noaa.gov/pub/data/nccf/com/gfs/prod'];

const UPPER: LevelKey[] = ['500', '700', '850', '925'];

interface Want {
  name: string;
  layer: string;
  put: (input: AnalysisInput, f: Float32Array) => void;
}

function wanted(): Want[] {
  const at = (key: LevelKey, field: keyof LevelFields) => (input: AnalysisInput, f: Float32Array) => {
    (input.levels[key] ??= {})[field] = f;
  };
  const list: Want[] = [];
  for (const key of UPPER) {
    const layer = `${key} mb`;
    list.push({ name: 'HGT', layer, put: at(key, 'z') }, { name: 'UGRD', layer, put: at(key, 'u') }, { name: 'VGRD', layer, put: at(key, 'v') });
    if (key !== '700') list.push({ name: 'TMP', layer, put: at(key, 't') });
    if (key === '850' || key === '925') list.push({ name: 'RH', layer, put: at(key, 'rh') });
  }
  list.push(
    { name: 'PRMSL', layer: 'mean sea level', put: at('surface', 'z') },
    { name: 'UGRD', layer: '10 m above ground', put: at('surface', 'u') },
    { name: 'VGRD', layer: '10 m above ground', put: at('surface', 'v') },
    { name: 'PRES', layer: 'surface', put: (input, f) => (input.surfacePressure = f) },
  );
  return list;
}

export async function httpFetch(url: string, range?: string): Promise<Uint8Array> {
  const res = await fetch(url, {
    headers: range ? { Range: range } : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  if (range ? res.status !== 206 : !res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

function filePath({ cycle, hour }: Pick<GfsRequest, 'cycle' | 'hour'>): string {
  const day = cycle.slice(0, 8);
  const hh = cycle.slice(8, 10);
  return `gfs.${day}/${hh}/atmos/gfs.t${hh}z.pgrb2.0p50.f${String(hour).padStart(3, '0')}`;
}

export function validateRequest({ cycle, hour }: Pick<GfsRequest, 'cycle' | 'hour'>): void {
  if (!/^\d{8}(00|06|12|18)$/.test(cycle)) throw new Error('起报时间格式应为 YYYYMMDDHH，时次为 00、06、12 或 18（UTC）');
  if (!Number.isInteger(hour) || hour < 0 || hour > 240 || hour % 3) throw new Error('预报时效应为 0–240 小时，间隔 3 小时');
}

export function validTime(cycle: string, hour: number): Date {
  return new Date(Date.UTC(+cycle.slice(0, 4), +cycle.slice(4, 6) - 1, +cycle.slice(6, 8), +cycle.slice(8, 10) + hour));
}

/** 按 .idx 索引只取所需报文（约 20 个、共 5 MB），裁剪到区域后返回。 */
export async function loadGfs(req: GfsRequest, get: Fetcher = httpFetch): Promise<AnalysisInput> {
  validateRequest(req);
  const path = filePath(req);
  let base = '';
  let index = '';
  const errors: string[] = [];
  for (const mirror of MIRRORS) {
    try {
      index = new TextDecoder().decode(await get(`${mirror}/${path}.idx`));
      base = mirror;
      break;
    } catch (err) {
      errors.push(`${new URL(mirror).hostname}: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (!base) throw new Error(`没有取到 GFS ${req.cycle} +${req.hour}h 的索引（${errors.join('；')}）`);

  const rows = index
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(':'));
  const spans = new Map<string, string>();
  rows.forEach((row, i) => {
    const key = `${row[3]}|${row[4]}`;
    if (!spans.has(key)) spans.set(key, `bytes=${row[1]}-${rows[i + 1] ? +rows[i + 1][1] - 1 : ''}`);
  });

  const { region } = req;
  const step = 0.5;
  const ny = Math.round((region.north - region.south) / step) + 1;
  const nx = Math.round((region.east - region.west) / step) + 1;
  const input: AnalysisInput = {
    lats: Array.from({ length: ny }, (_, r) => region.south + r * step),
    lons: Array.from({ length: nx }, (_, c) => region.west + c * step),
    levels: {},
  };

  const queue = wanted();
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const span = spans.get(`${job.name}|${job.layer}`);
      if (!span) throw new Error(`GFS 文件中没有 ${job.name} ${job.layer}`);
      const field = decodeGrib2(await get(`${base}/${path}`, span));
      const out = new Float32Array(nx * ny);
      const pa = job.name === 'PRMSL' || job.name === 'PRES' ? 0.01 : 1;
      const k = job.name === 'TMP' ? -273.15 : 0;
      for (let r = 0; r < ny; r++) {
        const row = Math.round((input.lats[r] - field.lat0) / field.dLat);
        for (let c = 0; c < nx; c++) {
          const col = Math.round((((input.lons[c] - field.lon0) % 360) + 360) / field.dLon) % field.nx;
          out[r * nx + c] = field.values[row * field.nx + col] * pa + k;
        }
      }
      job.put(input, out);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return input;
}

/** 最近一个已完整发布的起报时次：以 120 小时预报的索引已存在为准。 */
export async function latestCycle(now = new Date(), get: Fetcher = httpFetch): Promise<string> {
  const base = Math.floor((now.getTime() - 3.5 * 3600_000) / (6 * 3600_000)) * 6 * 3600_000;
  for (let k = 0; k < 6; k++) {
    const cycle = new Date(base - k * 6 * 3600_000).toISOString().replace(/[-T:]/g, '').slice(0, 10);
    for (const mirror of MIRRORS) {
      try {
        await get(`${mirror}/${filePath({ cycle, hour: 120 })}.idx`);
        return cycle;
      } catch {
        // 该时次尚未完整发布，或此镜像不可用
      }
    }
  }
  throw new Error('最近 36 小时内没有取到完整的 GFS 资料，请检查网络');
}
