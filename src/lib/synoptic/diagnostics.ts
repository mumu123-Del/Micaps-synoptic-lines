import { D2R, EARTH_RADIUS, Grid, ddx, ddy, hemisphere, smooth } from './grid';
import type { DirectionField } from './contour';
import { distKm, offset } from './polyline';
import type { Field, LatLon, PressureCenter } from './types';

/** 假相当位温 θse（K），Bolton (1980)。 */
export function thetaSe(tC: number, rh: number, p: number): number {
  const tk = tC + 273.15;
  const h = Math.max(3, Math.min(100, rh));
  const e = (6.112 * Math.exp((17.67 * tC) / (tC + 243.5)) * h) / 100;
  const r = (622 * e) / Math.max(1, p - e); // g/kg
  const tl = 1 / (1 / (tk - 55) - Math.log(h / 100) / 2840) + 55;
  const theta = tk * (1000 / p) ** (0.2854 * (1 - 0.28e-3 * r));
  return theta * Math.exp((3.376 / tl - 0.00254) * r * (1 + 0.81e-3 * r));
}

export interface WindStructure {
  u: Float64Array;
  v: Float64Array;
  /** 气旋性相对涡度（1e-5 s⁻¹），两半球均以气旋性为正。 */
  vort: Float64Array;
  /** 水平辐合 -D（1e-5 s⁻¹）。 */
  conv: Float64Array;
  /** 跨线方向上的气旋式切变（1e-5 s⁻¹）。 */
  shear: Float64Array;
  /** 跨线方向：风矢量变化最快的方向。 */
  across: DirectionField;
  /** 沿线风分量（m/s），符号随 across 取向而变。 */
  along: Float64Array;
}

/**
 * 风场不连续线的统一描述。
 *
 * 风速梯度张量 J = ∂(u,v)/∂(x,y) 的第一右奇异向量 n，就是风矢量变化最快的方向，
 * 也就是跨线方向；t⟂n 为沿线方向。J·n 在 t 上的投影是切变，在 n 上的投影是辐合。
 * 这样横切变、竖切变和任意走向的切变线用同一套判据；当 n 指向正北时，
 * 沿线风为零、切变为正就退化为文献中的 u=0、∂u/∂y<0、ζ>0。
 */
export function windStructure(g: Grid, uRaw: Field, vRaw: Field, sigmaKm: number): WindStructure {
  const u = smooth(g, uRaw, sigmaKm);
  const v = smooth(g, vRaw, sigmaKm);
  const ux = ddx(g, u);
  const uy = ddy(g, u);
  const vx = ddx(g, v);
  const vy = ddy(g, v);
  const make = () => new Float64Array(g.n);
  const out: WindStructure = { u, v, vort: make(), conv: make(), shear: make(), across: { x: make(), y: make() }, along: make() };
  for (let r = 0, i = 0; r < g.ny; r++) {
    const k = Math.tan(Math.max(-80, Math.min(80, g.lats[r])) * D2R) / EARTH_RADIUS;
    const s = hemisphere(g.lats[r]);
    for (let c = 0; c < g.nx; c++, i++) {
      const jxx = ux[i] - v[i] * k;
      const jyx = vx[i] + u[i] * k;
      const jxy = uy[i];
      const jyy = vy[i];
      const a = 0.5 * Math.atan2(2 * (jxx * jxy + jyx * jyy), jxx * jxx + jyx * jyx - jxy * jxy - jyy * jyy);
      const nx = Math.cos(a);
      const ny = Math.sin(a);
      const jnx = jxx * nx + jxy * ny;
      const jny = jyx * nx + jyy * ny;
      out.across.x[i] = nx;
      out.across.y[i] = ny;
      out.shear[i] = s * (nx * jny - ny * jnx) * 1e5;
      out.vort[i] = s * (jyx - jxy) * 1e5;
      out.conv[i] = -(jxx + jyy) * 1e5;
      out.along[i] = -ny * u[i] + nx * v[i];
    }
  }
  return out;
}

export interface SideWinds {
  /** 左侧（面向切向 t）与右侧的风。 */
  left: [number, number];
  right: [number, number];
  /** 两侧风向夹角（度）。 */
  turn: number;
  /** 沿线分量之差的绝对值，仅当两侧反向时有意义。 */
  alongDiff: number;
  reversed: boolean;
  /** 跨线辐合量：两侧向线内吹的分量之和（m/s）。 */
  crossDiff: number;
  /**
   * 穿线比：两侧同向穿线分量的较小值与沿线分量较大值之比。
   * 槽线两侧气流同向穿过（比值大），切变线两侧气流沿线相向（比值小或为负）。
   */
  through: number;
}

/** 在线两侧各 d 公里处取风，检验风向是否确实突变。 */
export function sideWinds(g: Grid, u: Field, v: Field, p: LatLon, t: [number, number], d: number): SideWinds {
  const nx = -t[1];
  const ny = t[0];
  const l = offset(p, nx * d, ny * d);
  const r = offset(p, -nx * d, -ny * d);
  const left: [number, number] = [g.sample(u, l[0], l[1]), g.sample(v, l[0], l[1])];
  const right: [number, number] = [g.sample(u, r[0], r[1]), g.sample(v, r[0], r[1])];
  const al = left[0] * t[0] + left[1] * t[1];
  const ar = right[0] * t[0] + right[1] * t[1];
  const cl = left[0] * nx + left[1] * ny;
  const cr = right[0] * nx + right[1] * ny;
  const sl = Math.hypot(...left);
  const sr = Math.hypot(...right);
  const cos = (left[0] * right[0] + left[1] * right[1]) / Math.max(1e-6, sl * sr);
  return {
    left,
    right,
    turn: Math.acos(Math.max(-1, Math.min(1, cos))) / D2R,
    alongDiff: Math.abs(al - ar),
    reversed: al * ar < 0,
    crossDiff: cr - cl,
    through: Math.min(cl * Math.sign(cl + cr), cr * Math.sign(cl + cr)) / Math.max(0.5, Math.abs(al), Math.abs(ar)),
  };
}

/** 高低中心：平滑后在 radiusKm 内为极值，且与外圈平均差不小于 minDepth。 */
export function findCenters(g: Grid, raw: Field, sigmaKm: number, radiusKm: number, minDepth: number): PressureCenter[] {
  const z = smooth(g, raw, sigmaKm);
  const out: PressureCenter[] = [];
  const reach = Math.ceil((radiusKm * 1000) / g.dy);
  for (let r = 2; r < g.ny - 2; r++) {
    for (let c = 2; c < g.nx - 2; c++) {
      const i = r * g.nx + c;
      const val = z[i];
      if (val !== val) continue;
      let lo = true;
      let hi = true;
      for (const j of [i - 1, i + 1, i - g.nx, i + g.nx, i - g.nx - 1, i - g.nx + 1, i + g.nx - 1, i + g.nx + 1]) {
        if (!(z[j] >= val)) lo = false;
        if (!(z[j] <= val)) hi = false;
      }
      if (lo === hi) continue;
      const here: LatLon = [g.lats[r], g.lons[c]];
      const wide = Math.ceil((radiusKm * 1000) / g.dx[r]);
      let extreme = true;
      for (let rr = Math.max(0, r - reach); extreme && rr <= Math.min(g.ny - 1, r + reach); rr++) {
        for (let cc = Math.max(0, c - wide); cc <= Math.min(g.nx - 1, c + wide); cc++) {
          const x = z[rr * g.nx + cc];
          if ((lo ? x < val : x > val) && distKm(here, [g.lats[rr], g.lons[cc]]) <= radiusKm) {
            extreme = false;
            break;
          }
        }
      }
      if (!extreme) continue;
      let sum = 0;
      let n = 0;
      for (let k = 0; k < 16; k++) {
        const a = (k * Math.PI) / 8;
        const q = offset(here, radiusKm * Math.cos(a), radiusKm * Math.sin(a));
        const x = g.sample(z, q[0], q[1]);
        if (x === x) {
          sum += x;
          n++;
        }
      }
      const depth = Math.abs(sum / n - val);
      if (n < 12 || depth < minDepth) continue;
      out.push({ kind: lo ? 'low' : 'high', lat: here[0], lon: here[1], value: raw[i], depth });
    }
  }
  return out;
}

/**
 * 热带气旋：38° 以南的低层低压，150–250 km 处整圈为气旋式环流且平均切向风 ≥ 10 m/s，
 * 中层（500 hPa）为暖心。温带气旋中层为冷心，不会被误判。
 */
export function findTropicalCyclones(
  g: Grid,
  low: { z: Field; u: Field; v: Field },
  mid: { t: Field },
): PressureCenter[] {
  const u = smooth(g, low.u, 35);
  const v = smooth(g, low.v, 35);
  return findCenters(g, low.z, 50, 300, 6)
    .filter((c) => c.kind === 'low' && Math.abs(c.lat) >= 5 && Math.abs(c.lat) <= 38)
    .filter((c) => {
      const here: LatLon = [c.lat, c.lon];
      const s = hemisphere(c.lat);
      const ring = (km: number, fn: (q: LatLon, a: number) => number) =>
        Array.from({ length: 16 }, (_, k) => {
          const a = (k * Math.PI) / 8;
          return fn(offset(here, km * Math.cos(a), km * Math.sin(a)), a);
        }).filter((x) => x === x);
      const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / Math.max(1, x.length);
      const spin = (km: number) => ring(km, (q, a) => s * (-Math.sin(a) * g.sample(u, ...q) + Math.cos(a) * g.sample(v, ...q)));
      const strong = [150, 250].some((km) => {
        const vt = spin(km);
        return vt.length >= 12 && mean(vt) >= 10 && Math.min(...vt) > 0;
      });
      if (!strong) return false;
      const core = mean(ring(60, (q) => g.sample(mid.t, ...q)));
      const around = mean(ring(700, (q) => g.sample(mid.t, ...q)));
      return core - around >= 0.8;
    })
    .map((c) => ({ ...c, kind: 'tropical' as const }));
}
