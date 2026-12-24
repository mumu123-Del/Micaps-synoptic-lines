import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyze } from '../src/lib/synoptic/analyze';
import { thetaSe } from '../src/lib/synoptic/diagnostics';
import { D2R, GRAVITY, coriolis } from '../src/lib/synoptic/grid';
import { DEFAULT_OPTIONS } from '../src/lib/synoptic/options';
import { distKm, tangent } from '../src/lib/synoptic/polyline';
import type { AnalysisInput, DetectedLine, LatLon, LineKind } from '../src/lib/synoptic/types';

/** 用解析函数构造要素场，系统位置事先已知，用来量化定位误差。 */
const lats = Array.from({ length: 81 }, (_, i) => 20 + i * 0.5);
const lons = Array.from({ length: 121 }, (_, i) => 90 + i * 0.5);
const field = (fn: (lat: number, lon: number) => number) => Float32Array.from(lats.flatMap((la) => lons.map((lo) => fn(la, lo))));
const run = (levels: AnalysisInput['levels'], kinds?: LineKind[]) => analyze({ lats, lons, levels }, { kinds }).lines;
const only = (lines: DetectedLine[], kind: LineKind) => lines.filter((l) => l.kind === kind);
const worst = (l: DetectedLine, err: (p: LatLon) => number) => Math.max(...l.points.map(err));
const KM = 111.2;

test('均匀西风中不出现任何线', () => {
  const z = field((la) => 5600 - 8 * (la - 40) * 10);
  const calm = { z, u: field(() => 15), v: field(() => 0), t: field(() => 5), rh: field(() => 50) };
  assert.equal(run({ '500': calm, '850': calm, surface: { ...calm, z: field(() => 1015) } }).length, 0);
});

test('西风槽：定位误差小于 60 km，脊线在下游半波长处', () => {
  // 波长 40 个经度的正弦波，槽在 110°E、脊在 130°E
  const wave = (la: number, lo: number) => 5600 - 90 * (la - 40) - 90 * Math.cos(((lo - 110) / 40) * 2 * Math.PI) * Math.exp(-(((la - 42) / 14) ** 2));
  const g = (la: number) => GRAVITY / coriolis(la);
  const h = 0.05;
  const u = field((la, lo) => (-g(la) * (wave(la + h, lo) - wave(la - h, lo))) / (2 * h * KM * 1000));
  const v = field((la, lo) => (g(la) * (wave(la, lo + h) - wave(la, lo - h))) / (2 * h * KM * 1000 * Math.cos(la * D2R)));
  const lines = run({ '500': { z: field(wave), u, v } }, ['trough', 'ridge']);
  const trough = only(lines, 'trough').find((l) => Math.abs(l.points[3][1] - 110) < 4);
  assert.ok(trough, '应识别出 110°E 的槽线');
  assert.ok(worst(trough, ([la, lo]) => Math.abs(lo - 110) * KM * Math.cos(la * D2R)) < 60);
  assert.ok(trough.points[0][0] > trough.points[trough.points.length - 1][0], '槽线应自北向南排列');
  assert.ok(only(lines, 'ridge').some((l) => Math.abs(l.points[3][1] - 130) < 4), '应识别出 130°E 的脊线');
});

test('准静止式切变线：东风与西风之间，误差小于 40 km', () => {
  const u = field((la) => -9 * Math.tanh((la - 32) / 1.2));
  const lines = run({ '850': { u, v: field(() => 0.5) } }, ['shear-line']);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].subtype, '准静止式切变');
  assert.ok(worst(lines[0], ([la]) => Math.abs(la - 32) * KM) < 40);
});

test('冷式切变线：任意走向均可识别', () => {
  // 东北—西南走向的不连续线，西北侧为北风，东南侧为西南风
  const side = (la: number, lo: number) => ((la - 35) * KM - (lo - 118) * KM * Math.cos(35 * D2R)) / Math.SQRT2;
  const mix = (a: number, b: number) => (la: number, lo: number) => (a + b) / 2 + ((a - b) / 2) * Math.tanh(side(la, lo) / 130);
  const lines = run({ '850': { u: field(mix(-1, 8)), v: field(mix(-9, 8)) } }, ['shear-line', 'trough']);
  const shear = only(lines, 'shear-line');
  assert.equal(shear.length, 1);
  assert.equal(shear[0].subtype, '冷式切变');
  assert.ok(worst(shear[0], ([la, lo]) => Math.abs(side(la, lo))) < 90);
});

test('反气旋式切变不识别为切变线', () => {
  const u = field((la) => 9 * Math.tanh((la - 32) / 1.2));
  assert.equal(run({ '850': { u, v: field(() => 0.5) } }, ['shear-line']).length, 0);
});

test('辐合线：两侧气流对吹，误差小于 40 km；辐散时不识别', () => {
  const v = (s: number) => field((la) => -s * 7 * Math.tanh((la - 30) / 1));
  const lines = run({ surface: { u: field(() => 3), v: v(1) } }, ['convergence-line']);
  assert.equal(lines.length, 1);
  assert.ok(worst(lines[0], ([la]) => Math.abs(la - 30) * KM) < 40);
  assert.equal(run({ surface: { u: field(() => 3), v: v(-1) } }, ['convergence-line']).length, 0);
});

/** 东西向锋区：北冷南暖，中心在 38°N，半宽 w 个纬度。north 为冷侧经向风。 */
function frontal(north: number, twist = 1) {
  const s = (la: number) => Math.tanh((la - 38) / 1.6);
  const t = field((la) => 8 - 8 * s(la));
  const u = field((la) => 2 - twist * 9 * s(la));
  // 冷侧偏北、暖侧偏南，锋上有约 2×10⁻⁵ s⁻¹ 的辐合
  const v = field((la) => north - 4 * twist * s(la));
  return run({ '850': { t, rh: field(() => 65), u, v }, surface: { u, v } }, ['cold-front', 'warm-front', 'stationary-front']);
}

test('锋线类型随冷空气进退改变，位置在锋区暖侧', () => {
  for (const [wind, kind] of [[-7, 'cold-front'], [7, 'warm-front'], [0, 'stationary-front']] as [number, LineKind][]) {
    const lines = frontal(wind);
    assert.deepEqual([...new Set(lines.map((l) => l.kind))], [kind]);
    const mid = lines[0].points[Math.floor(lines[0].points.length / 2)];
    assert.ok(mid[0] < 38 && mid[0] > 35, `锋线应略偏暖侧，实为 ${mid[0]}`);
  }
});

test('锋面符号朝向：行进方向左侧为符号侧', () => {
  const left = (l: DetectedLine) => tangent(l.points, Math.floor(l.points.length / 2))[0]; // >0 向东行进，左侧为北
  assert.ok(left(frontal(-7)[0]) < 0, '冷锋三角应指向南方暖侧');
  assert.ok(left(frontal(7)[0]) > 0, '暖锋半圆应指向北方冷侧');
});

test('只有温度对比而无气旋性涡度时不画锋', () => {
  assert.equal(frontal(-7, -1).length, 0);
});

test('热带气旋环流内不画槽线与切变线，并标出中心', () => {
  const c: LatLon = [24, 125];
  const at = (la: number, lo: number) => {
    const r = distKm([la, lo], c);
    const a = Math.atan2(la - c[0], (lo - c[1]) * Math.cos(c[0] * D2R));
    const vt = 32 * (r / 90) * Math.exp(1 - r / 90) * 0.7 + 6 * Math.exp(-(((r - 250) / 200) ** 2));
    return { r, u: -vt * Math.sin(a), v: vt * Math.cos(a) };
  };
  const u = field((la, lo) => at(la, lo).u);
  const v = field((la, lo) => at(la, lo).v);
  const z = field((la, lo) => 1500 - 260 * Math.exp(-((at(la, lo).r / 260) ** 2)));
  const t = field((la, lo) => -4 + 4 * Math.exp(-((at(la, lo).r / 250) ** 2)));
  const res = analyze({ lats, lons, levels: { '850': { z, u, v }, '500': { t } } });
  assert.equal(res.lines.filter((l) => l.kind !== 'jet').length, 0);
  assert.equal(res.centers['850']!.filter((x) => x.kind === 'tropical').length, 1);
});

test('纬度自北向南排列的资料结果相同', () => {
  const u = field((la) => -9 * Math.tanh((la - 32) / 1.2));
  const flip = (f: Float32Array) => Float32Array.from(f, (_, i) => f[(lats.length - 1 - Math.floor(i / lons.length)) * lons.length + (i % lons.length)]);
  const v = field(() => 0.5);
  const a = run({ '850': { u, v } }, ['shear-line']);
  const b = analyze({ lats: lats.slice().reverse(), lons, levels: { '850': { u: flip(u), v: flip(v) } } }, { kinds: ['shear-line'] }).lines;
  assert.deepEqual(a, b);
});

test('数据量与网格不符时报错', () => {
  assert.throws(() => analyze({ lats, lons, levels: { '850': { u: [1, 2], v: [1, 2] } } }), /与网格/);
});

test('θse 与 Bolton (1980) 参考值一致', () => {
  // 1000 hPa、25℃、相对湿度 70%：约 339 K
  assert.ok(Math.abs(thetaSe(25, 70, 1000) - 339) < 1.5);
});

/** 梅雨锋型：气温梯度很弱、湿度梯度强，850 hPa 锋区比 925 hPa 偏北 1.5 个纬度。 */
const meiyu = (() => {
  const side = (la: number, at: number) => Math.tanh((la - at) / 1.2);
  const layer = (at: number) => ({
    t: field((la) => 18 - 1.5 * side(la, at)),
    rh: field((la) => 68 - 24 * side(la, at)),
    u: field((la) => 4 - 8 * side(la, at)),
    v: field((la) => -3 * side(la, at)),
  });
  const low = layer(31.5);
  return { '850': layer(33), '925': low, surface: { u: low.u, v: low.v } };
})();
const FRONTS: LineKind[] = ['cold-front', 'warm-front', 'stationary-front', 'occluded-front'];

test('两层锋区错开时仍是一条连续锋线，不断开、不重复', () => {
  const lines = run(meiyu, FRONTS);
  const lonsOf = lines.flatMap((l) => l.points.map((p) => p[1]));
  assert.ok(Math.max(...lonsOf) - Math.min(...lonsOf) > 50, '应横贯整个区域');
  const total = lines.reduce((a, l) => a + l.lengthKm, 0);
  assert.ok(total < 6200, `总长 ${total.toFixed(0)} km，应只有一条（东西跨度约 5600 km）`);
  assert.ok(lines.every((l) => l.calibrated && l.confidence > 0.2 && l.confidence < 0.95));
});

test('疏密调低时线变少或不变，调高时不减少', () => {
  const length = (density: number) =>
    analyze({ lats, lons, levels: meiyu }, { kinds: FRONTS, options: { ...DEFAULT_OPTIONS, front: { ...DEFAULT_OPTIONS.front, density } } }).lines.reduce((a, l) => a + l.lengthKm, 0);
  const [few, normal, many] = [-3, 0, 1.5].map(length);
  assert.ok(few <= normal && normal <= many + 1 && few < many, `${few} ${normal} ${many}`);
});
