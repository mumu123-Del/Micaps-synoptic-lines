/**
 * GRIB2 单报文解码：规则经纬网格（模板 3.0），
 * 简单压缩（5.0）、复杂压缩（5.2）与带空间差分的复杂压缩（5.3，GFS 所用）。
 */
export interface GribField {
  nx: number;
  ny: number;
  /** 首格点纬度、经度；lat 随行号按 dLat 变化（GFS 为自北向南，dLat < 0）。 */
  lat0: number;
  lon0: number;
  dLat: number;
  dLon: number;
  values: Float32Array;
}

class BitReader {
  private pos = 0;
  constructor(
    private readonly b: Uint8Array,
    byteOffset: number,
  ) {
    this.pos = byteOffset * 8;
  }
  read(n: number): number {
    let v = 0;
    while (n > 0) {
      const avail = 8 - (this.pos & 7);
      const take = avail < n ? avail : n;
      v = v * (1 << take) + ((this.b[this.pos >> 3] >> (avail - take)) & ((1 << take) - 1));
      this.pos += take;
      n -= take;
    }
    return v;
  }
  align() {
    this.pos = (this.pos + 7) & ~7;
  }
}

/** GRIB 的有符号整数为“符号位 + 绝对值”。 */
function signed(v: number, bits: number): number {
  const top = 2 ** (bits - 1);
  return v >= top ? -(v - top) : v;
}

export function decodeGrib2(buf: Uint8Array): GribField {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.length < 16 || dv.getUint32(0) !== 0x47524942 || buf[7] !== 2) throw new Error('不是 GRIB2 报文');
  let at = 16;
  let grid: Omit<GribField, 'values'> | null = null;
  let rep = -1;
  let bitmap = -1;
  while (at < buf.length - 4 && dv.getUint32(at) !== 0x37373737) {
    const len = dv.getUint32(at);
    const sec = buf[at + 4];
    if (len < 5 || at + len > buf.length) throw new Error('GRIB2 报文不完整');
    if (sec === 3) {
      if (dv.getUint16(at + 12) !== 0) throw new Error('仅支持规则经纬网格的 GRIB2');
      const scan = buf[at + 71];
      if (scan & 0xb0) throw new Error(`不支持的 GRIB2 扫描方式 ${scan}`);
      grid = {
        nx: dv.getUint32(at + 30),
        ny: dv.getUint32(at + 34),
        lat0: signed(dv.getUint32(at + 46), 32) / 1e6,
        lon0: signed(dv.getUint32(at + 50), 32) / 1e6,
        dLon: dv.getUint32(at + 63) / 1e6,
        dLat: (scan & 0x40 ? 1 : -1) * (dv.getUint32(at + 67) / 1e6),
      };
    } else if (sec === 5) {
      rep = at;
    } else if (sec === 6) {
      const kind = buf[at + 5];
      if (kind === 0) bitmap = at + 6;
      else if (kind !== 255) throw new Error('不支持预定义位图的 GRIB2');
    } else if (sec === 7) {
      if (!grid || rep < 0) throw new Error('GRIB2 段次序有误');
      const packed = unpack(buf, dv, rep, at + 5);
      const total = grid.nx * grid.ny;
      if (bitmap < 0) {
        if (packed.length !== total) throw new Error('GRIB2 格点数不符');
        return { ...grid, values: packed };
      }
      const values = new Float32Array(total).fill(NaN);
      for (let i = 0, k = 0; i < total; i++) if ((buf[bitmap + (i >> 3)] >> (7 - (i & 7))) & 1) values[i] = packed[k++];
      return { ...grid, values };
    }
    at += len;
  }
  throw new Error('GRIB2 报文缺少数据段');
}

function unpack(buf: Uint8Array, dv: DataView, s5: number, data: number): Float32Array {
  const n = dv.getUint32(s5 + 5);
  const template = dv.getUint16(s5 + 9);
  const ref = dv.getFloat32(s5 + 11);
  const bin = 2 ** signed(dv.getUint16(s5 + 15), 16);
  const dec = 10 ** -signed(dv.getUint16(s5 + 17), 16);
  const bits = buf[s5 + 19];
  const out = new Float32Array(n);
  if (template === 0) {
    const r = new BitReader(buf, data);
    for (let i = 0; i < n; i++) out[i] = (ref + r.read(bits) * bin) * dec;
    return out;
  }
  if (template !== 2 && template !== 3) throw new Error(`不支持的 GRIB2 压缩模板 5.${template}`);

  const missing = buf[s5 + 22];
  const ng = dv.getUint32(s5 + 31);
  const refWidth = buf[s5 + 35];
  const widthBits = buf[s5 + 36];
  const refLength = dv.getUint32(s5 + 37);
  const lengthInc = buf[s5 + 41];
  const lastLength = dv.getUint32(s5 + 42);
  const lengthBits = buf[s5 + 46];
  const order = template === 3 ? buf[s5 + 47] : 0;
  const extra = template === 3 ? buf[s5 + 48] : 0;

  const first: number[] = [];
  let minimum = 0;
  let at = data;
  if (order > 0 && extra > 0) {
    const r = new BitReader(buf, at);
    for (let i = 0; i < order; i++) first.push(signed(r.read(extra * 8), extra * 8));
    minimum = signed(r.read(extra * 8), extra * 8);
    at += extra * (order + 1);
  }
  const r = new BitReader(buf, at);
  const refs = Float64Array.from({ length: ng }, () => r.read(bits));
  r.align();
  const widths = Int32Array.from({ length: ng }, () => r.read(widthBits) + refWidth);
  r.align();
  const lengths = Int32Array.from({ length: ng }, () => r.read(lengthBits) * lengthInc + refLength);
  r.align();
  if (ng) lengths[ng - 1] = lastLength;

  const vals = new Float64Array(n);
  let k = 0;
  for (let j = 0; j < ng; j++) {
    const w = widths[j];
    const allOnes = 2 ** (w || bits) - 1;
    for (let i = 0; i < lengths[j]; i++, k++) {
      const x = w ? r.read(w) : 0;
      const raw = w ? x : refs[j];
      const gone = missing > 0 && (raw === allOnes || (missing === 2 && raw === allOnes - 1));
      vals[k] = gone ? NaN : refs[j] + x;
    }
  }
  if (k !== n) throw new Error('GRIB2 分组长度与格点数不符');

  if (order > 0) {
    let seen = 0;
    let p1 = 0;
    let p2 = 0;
    for (let i = 0; i < n; i++) {
      if (vals[i] !== vals[i]) continue;
      if (seen < order) vals[i] = first[seen];
      else vals[i] += minimum + (order === 1 ? p1 : 2 * p1 - p2);
      p2 = p1;
      p1 = vals[i];
      seen++;
    }
  }
  for (let i = 0; i < n; i++) out[i] = (ref + vals[i] * bin) * dec;
  return out;
}
