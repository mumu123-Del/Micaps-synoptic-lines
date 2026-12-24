/**
 * 用预报员人工分析检验自动画线。
 *
 *   npx tsx scripts/verify/verify.ts wpc               北美地面锋（美国 WPC 编码锋线）
 *   npx tsx scripts/verify/verify.ts jma               东亚地面锋（日本气象厅亚太地面图矢量文件）
 *   npx tsx scripts/verify/verify.ts cma               中国地面锋与 500/700/850 hPa 槽线、切变线（中央气象台）
 *
 * 可加：calib（改用率定样本）、limit=10（只算前 10 个时次）。
 * cma 需先运行 python3 scripts/verify/cma_charts.py，从公开图片中提取人工线。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { httpFetch, loadGfs } from '../../src/lib/gfs/source';
import { analyze, type Bounds } from '../../src/lib/synoptic/analyze';
import { distKm, resample } from '../../src/lib/synoptic/polyline';
import type { Standard } from '../../src/lib/synoptic/score';
import type { AnalysisInput, LatLon, LevelKey, LineKind } from '../../src/lib/synoptic/types';
import cases from './cases.json';

const CACHE = join(tmpdir(), 'synoptic-verify');
export const CMA_FILE = join(CACHE, 'cma.json');
const FRONTS: LineKind[] = ['cold-front', 'warm-front', 'stationary-front', 'occluded-front'];

interface Line {
  kind: string;
  points: LatLon[];
  confidence?: number;
}
interface Task {
  name: string;
  dates: string[];
  region: Bounds;
  level: LevelKey;
  kinds: LineKind[];
  standard: Standard;
  truth: (cycle: string) => Promise<Line[]>;
  /** 评分范围；人工分析不覆盖的地方不计。 */
  inside: (p: LatLon) => boolean;
  /** 人工资料为离散点（中央气象台图上的符号或线上取点）。 */
  dotted?: boolean;
}

async function cached(url: string, range?: string): Promise<Uint8Array> {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, createHash('md5').update(url + (range ?? '')).digest('hex'));
  if (existsSync(file)) return new Uint8Array(readFileSync(file));
  for (let k = 0; ; k++) {
    try {
      const body = await httpFetch(url, range);
      writeFileSync(file, body);
      return body;
    } catch (err) {
      if (k >= 3) throw err;
      await new Promise((r) => setTimeout(r, 1000 * (k + 1)));
    }
  }
}

/** WPC 高精度编码（ASUS02）：每点 7 位，前 3 位为纬度×10，后 4 位为西经×10。 */
async function wpc(cycle: string): Promise<Line[]> {
  const names: Record<string, string> = { COLD: 'cold-front', WARM: 'warm-front', STNRY: 'stationary-front', OCFNT: 'occluded-front' };
  const day = `${cycle.slice(0, 4)}-${cycle.slice(4, 6)}-${cycle.slice(6, 8)}`;
  const end = new Date(Date.parse(`${day}T00:00Z`) + 2 * 86400_000).toISOString().slice(0, 10);
  const text = new TextDecoder().decode(await cached(`https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=CODSUS&limit=60&fmt=text&sdate=${day}&edate=${end}`));
  const bulletin = text.split('\u0001').find((b) => b.includes('ASUS02') && b.includes(`VALID ${cycle.slice(4)}Z`));
  if (!bulletin) throw new Error('没有该时次的 CODSUS 报文');
  const out: Line[] = [];
  let cur: Line | null = null;
  for (const row of bulletin.split(/\r?\n/)) {
    const words = row.trim().split(/\s+/);
    if (/^[A-Z$]/.test(words[0])) {
      cur = names[words[0]] ? { kind: names[words[0]], points: [] } : null;
      if (cur) out.push(cur);
      words.shift();
    }
    if (cur) for (const w of words) if (/^\d{7}$/.test(w)) cur.points.push([+w.slice(0, 3) / 10, -+w.slice(3) / 10]);
  }
  return out.filter((l) => l.points.length > 1);
}

/** 日本气象厅矢量图。极射赤面投影参数由同一时次的 XML（带经纬度）与 SVG 对照求得，误差 0.05 像素。 */
async function jma(cycle: string): Promise<Line[]> {
  const raw = await cached(`https://www.data.jma.go.jp/yoho/data/wxchart/quick/${cycle.slice(0, 6)}/ASAS_COLOR_${cycle}00.svgz`);
  const svg = (raw[0] === 0x1f ? gunzipSync(raw) : Buffer.from(raw)).toString('utf8');
  const geo = ([x, y]: number[]): LatLon => {
    const a = (x - 915.0287) / 1393.0539;
    const b = (y + 140.13) / 1393.0539;
    return [90 - (360 / Math.PI) * Math.atan(Math.hypot(a, b)), 140 + (180 / Math.PI) * Math.atan2(a, b)];
  };
  const parts = [...svg.matchAll(/<(?:path|polyline)\b([^>]*)>/g)].flatMap(([, a]) => {
    const color = a.match(/class='(red|blue|occ)Line'/)?.[1];
    const d = a.match(/(?:\bd|points)='([^']+)'/)?.[1];
    if (!color || !d) return [];
    const n = [...d.matchAll(/-?\d+\.?\d*(?:e-?\d+)?/g)].map(Number);
    return [{ color, pts: Array.from({ length: n.length >> 1 }, (_, i) => [n[2 * i], n[2 * i + 1]]) }];
  });
  // 准静止锋画成首尾相接、红蓝相间的短线段
  const touch = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.6;
  const short = (k: number) => parts[k].pts.length <= 45 && parts[k].color !== 'occ';
  const still = parts.map((a, i) => short(i) && parts.some((b, j) => i !== j && short(j) && a.color !== b.color && (touch(a.pts[a.pts.length - 1], b.pts[0]) || touch(a.pts[0], b.pts[b.pts.length - 1]))));
  const kinds: Record<string, string> = { red: 'warm-front', blue: 'cold-front', occ: 'occluded-front' };
  return parts.map((a, i) => ({ kind: still[i] ? 'stationary-front' : kinds[a.color], points: a.pts.filter((_, k) => k % 3 === 0 || k === a.pts.length - 1).map(geo) }));
}

type CmaFile = { surface: Record<string, Line[]>; upper: Record<string, Record<string, Line[]>> };
const cmaData = (): CmaFile => {
  if (!existsSync(CMA_FILE)) throw new Error('请先运行 python3 scripts/verify/cma_charts.py');
  return JSON.parse(readFileSync(CMA_FILE, 'utf8'));
};

/** 中央气象台图上，右上角台标与左下角南海小图遮住的区域。 */
function hidden([la, lo]: LatLon): boolean {
  const r = 3754.28 * Math.tan(((90 - la) * Math.PI) / 360) ** 0.7274;
  const a = (0.7274 * (lo - 105.1342) * Math.PI) / 180;
  const x = 1261.97 + r * Math.sin(a);
  const y = -1279.79 + r * Math.cos(a);
  return (x > 1840 && y < 330) || (x < 440 && y > 1400) || x < 90 || x > 2290 || y < 95 || y > 1845;
}

function tasks(which: string, part: 'calib' | 'test'): Task[] {
  const box = (s: number, n: number, w: number, e: number) => ([la, lo]: LatLon) => la >= s && la <= n && lo >= w && lo <= e;
  if (which === 'wpc') {
    return [{ name: '北美地面锋（WPC）', dates: cases.wpc[part], region: { south: 17, north: 67, west: -114, east: -40 }, level: 'surface', kinds: FRONTS, standard: 'western', truth: wpc, inside: box(25, 58, -103, -52) }];
  }
  if (which === 'jma') {
    return [{ name: '东亚地面锋（日本气象厅）', dates: cases.jma[part], region: { south: 8, north: 64, west: 88, east: 162 }, level: 'surface', kinds: FRONTS, standard: 'east-asia', truth: jma, inside: box(20, 55, 100, 150) }];
  }
  if (which !== 'cma') throw new Error('参数应为 wpc、jma 或 cma');
  const data = cmaData();
  const region = { south: 8, north: 66, west: 56, east: 152 };
  const china = box(18, 55, 72, 138);
  const surface: Task = {
    name: '中国地面锋（中央气象台）',
    dates: cases.cmaSurface[part].filter((d) => data.surface[d]?.length),
    region,
    level: 'surface',
    kinds: FRONTS,
    standard: 'east-asia',
    truth: async (c) => data.surface[c],
    // 中央气象台较少分析 123°E 以东海上的锋，该区由日本气象厅的标准覆盖
    inside: (p) => china(p) && !hidden(p) && !(p[1] > 123 && p[0] < 40),
    dotted: true,
  };
  const upper = (['500', '700', '850'] as const).map<Task>((level) => ({
    name: `${level} hPa 槽线与切变线（中央气象台）`,
    dates: cases.cmaUpper[level][part].filter((d) => data.upper[level]?.[d]),
    region,
    level,
    kinds: ['trough', 'shear-line'],
    standard: 'east-asia',
    truth: async (c) => data.upper[level][c],
    inside: (p) => china(p) && !hidden(p),
    dotted: true,
  }));
  return [surface, ...upper];
}

async function run(t: Task, limit: number) {
  const auto: LatLon[][] = [];
  const man: LatLon[][] = [];
  const kinds: { a: string[]; m: string[] }[] = [];
  const conf: number[][] = [];
  for (const cycle of t.dates.slice(0, limit)) {
    let truth: Line[];
    let input: AnalysisInput;
    try {
      truth = await t.truth(cycle);
      input = await loadGfs({ cycle, hour: 0, region: t.region }, cached);
    } catch (err) {
      console.error(`跳过 ${cycle}：${err instanceof Error ? err.message : err}`);
      continue;
    }
    const floor = (t.level === 'surface' ? 850 : Number(t.level)) + 8;
    const ok = (p: LatLon) => t.inside(p) && input.surfacePressure![Math.round((p[0] - input.lats[0]) * 2) * input.lons.length + Math.round((p[1] - input.lons[0]) * 2)] >= floor;
    const dots = (lines: Line[], raw: boolean) => lines.flatMap((l) => (raw ? l.points : resample(l.points, 50)).filter(ok).map((p) => ({ p, k: l.kind, c: l.confidence ?? 1 })));
    const a = dots(analyze(input, { levels: [t.level], kinds: t.kinds, standard: t.standard }).lines, false);
    const m = dots(truth, !!t.dotted);
    auto.push(a.map((x) => x.p));
    man.push(m.map((x) => x.p));
    kinds.push({ a: a.map((x) => x.k), m: m.map((x) => x.k) });
    conf.push(a.map((x) => x.c));
  }
  const nearest = (p: LatLon, set: LatLon[]) => {
    let d = Infinity;
    let at = -1;
    set.forEach((q, i) => {
      if (Math.abs(q[0] - p[0]) > 12) return;
      const x = distKm(p, q);
      if (x < d) {
        d = x;
        at = i;
      }
    });
    return { d, at };
  };
  const score = (shift: number) => {
    const gaps: number[] = [];
    const toMan: { d: number; same: boolean; c: number }[] = [];
    auto.forEach((a, i) => {
      const j = (i + shift) % auto.length;
      for (const p of man[j]) gaps.push(nearest(p, a).d);
      a.forEach((p, q) => {
        const n = nearest(p, man[j]);
        toMan.push({ d: n.d, same: n.at >= 0 && kinds[j].m[n.at] === kinds[i].a[q], c: conf[i][q] });
      });
    });
    const rate = (xs: number[], km: number) => xs.filter((d) => d <= km).length / xs.length;
    const csi = (km: number) => 1 / (1 / rate(gaps, km) + 1 / rate(toMan.map((x) => x.d), km) - 1);
    const hits = gaps.filter((d) => d <= 250).sort((a, b) => a - b);
    const typed = toMan.filter((x) => x.d <= 250);
    return { gaps, toMan, pod: rate(gaps, 250), sr: rate(toMan.map((x) => x.d), 250), csi250: csi(250), csi150: csi(150), median: hits[hits.length >> 1], type: typed.filter((x) => x.same).length / typed.length };
  };
  const pct = (x: number) => `${(100 * x).toFixed(0)}%`;
  const line = (n: string, s: ReturnType<typeof score>) => console.log(`  ${n}  命中 ${pct(s.pod)}  吻合 ${pct(s.sr)}  CSI ${s.csi250.toFixed(3)}（150 km 内 ${s.csi150.toFixed(3)}）  中位误差 ${s.median?.toFixed(0)} km${t.kinds === FRONTS ? `  类型一致 ${pct(s.type)}` : ''}`);
  console.log(`${t.name}，${auto.length} 个时次`);
  const s = score(0);
  line('自动分析', s);
  if (auto.length > 6) line('日期错配（随机基线）', score(5));
  const bins = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((b) => [b, s.toMan.filter((x) => x.c >= b && x.c < b + 0.1)] as const).filter(([, x]) => x.length > 20);
  console.log(`  标称概率与实际吻合率：${bins.map(([b, x]) => `${pct(b)}–${pct(b + 0.1)} → ${pct(x.filter((q) => q.d <= 250).length / x.length)}`).join('，')}`);
}

async function main() {
  const args = process.argv.slice(2);
  const part = args.includes('calib') ? 'calib' : 'test';
  const limit = Number(args.find((a) => a.startsWith('limit='))?.slice(6) ?? Infinity);
  for (const t of tasks(args[0] ?? '', part)) await run(t, limit);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
