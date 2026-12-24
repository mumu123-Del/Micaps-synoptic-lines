import type { AnalysisInput, Field, LevelFields, LevelKey } from '../synoptic/types';

/**
 * 要素场的二进制传输格式：4 字节头长度（小端）+ JSON 头 + 逐场 Int16 数据。
 * 量化误差约为该场极差的 1/65000，远小于资料本身的精度。
 */
interface Header {
  lats: [start: number, step: number, count: number];
  lons: [start: number, step: number, count: number];
  fields: { level: LevelKey | 'ps'; name: keyof LevelFields | 'ps'; offset: number; scale: number }[];
}

const GONE = -32768;

export function packFields(input: AnalysisInput): Uint8Array<ArrayBuffer> {
  const n = input.lats.length * input.lons.length;
  const list: { level: LevelKey | 'ps'; name: keyof LevelFields | 'ps'; f: Field }[] = [];
  for (const [level, lev] of Object.entries(input.levels) as [LevelKey, LevelFields][]) {
    for (const [name, f] of Object.entries(lev) as [keyof LevelFields, Field | undefined][]) if (f) list.push({ level, name, f });
  }
  if (input.surfacePressure) list.push({ level: 'ps', name: 'ps', f: input.surfacePressure });
  const axis = (a: number[]): [number, number, number] => [a[0], (a[a.length - 1] - a[0]) / (a.length - 1), a.length];
  const data = new Int16Array(n * list.length);
  const fields = list.map(({ level, name, f }, k) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const x of f) {
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    const scale = (hi - lo) / 65000 || 1;
    const offset = (hi + lo) / 2;
    for (let i = 0; i < n; i++) data[k * n + i] = f[i] === f[i] ? Math.round((f[i] - offset) / scale) : GONE;
    return { level, name, offset, scale };
  });
  const head = new TextEncoder().encode(JSON.stringify({ lats: axis(input.lats), lons: axis(input.lons), fields } satisfies Header));
  // 头部补空格，使数据区按 2 字节对齐
  const pad = head.length % 2;
  const out = new Uint8Array(4 + head.length + pad + data.byteLength);
  new DataView(out.buffer).setUint32(0, head.length + pad, true);
  out.set(head, 4);
  if (pad) out[4 + head.length] = 32;
  out.set(new Uint8Array(data.buffer), 4 + head.length + pad);
  return out;
}

export function unpackFields(buf: ArrayBuffer): AnalysisInput {
  const size = new DataView(buf).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, size))) as Header;
  const axis = ([a, d, n]: [number, number, number]) => Array.from({ length: n }, (_, i) => Math.round((a + i * d) * 1e4) / 1e4);
  const input: AnalysisInput = { lats: axis(head.lats), lons: axis(head.lons), levels: {} };
  const n = input.lats.length * input.lons.length;
  head.fields.forEach(({ level, name, offset, scale }, k) => {
    const raw = new Int16Array(buf, 4 + size + k * n * 2, n);
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = raw[i] === GONE ? NaN : raw[i] * scale + offset;
    if (level === 'ps' || name === 'ps') input.surfacePressure = f;
    else (input.levels[level] ??= {})[name] = f;
  });
  return input;
}
