import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { decodeGrib2 } from '../src/lib/gfs/grib2';
import { packFields, unpackFields } from '../src/lib/gfs/pack';
import { fromLiveGrids, toAnnotations, toGeoJson } from '../src/lib/micaps/adapter';
import { combine, guessElement, levelOf } from '../src/lib/micaps/combine';
import { heightToGpm, parseDiamondGrid, toDiamond14 } from '../src/lib/micaps/diamond';
import { analyze } from '../src/lib/synoptic/analyze';
import { DEFAULT_OPTIONS, mergeOptions } from '../src/lib/synoptic/options';
import type { DetectedLine, LineKind } from '../src/lib/synoptic/types';

const line = (kind: LineKind, points: [number, number][]): DetectedLine => ({ id: `${kind}-1`, kind, level: 'surface', points, lengthKm: 500, confidence: 0.8, evidence: [] });
const meta = { title: '测试 图', time: new Date('2024-07-01T00:00Z'), forecastHour: 24 };

test('GRIB2 解码与 eccodes 结果一致', () => {
  // GFS 2024-07-01 00Z 1° 500 hPa 高度，复杂压缩加二阶空间差分；参考值由 ECMWF eccodes 解出
  const f = decodeGrib2(new Uint8Array(readFileSync(join(__dirname, 'fixtures/gfs_1p00_hgt500.grib2'))));
  assert.deepEqual([f.nx, f.ny, f.lat0, f.dLat, f.dLon], [360, 181, 90, -1, 1]);
  const at = (la: number, lo: number) => f.values[(90 - la) * 360 + lo];
  assert.ok(Math.abs(at(40, 116) - 5745.19) < 0.01);
  assert.ok(Math.abs(at(30, 120) - 5841.71) < 0.01);
  assert.ok(Math.abs(f.values.reduce((a, b) => a + b, 0) / f.values.length - 5579.5886) < 0.01);
});

test('损坏或非 GRIB2 的数据报错', () => {
  assert.throws(() => decodeGrib2(new Uint8Array(64)), /不是 GRIB2/);
});

test('要素场打包后误差可忽略，缺测保持缺测', () => {
  const z = Float32Array.from({ length: 30 }, (_, i) => 5000 + i * 31.7);
  z[7] = NaN;
  const out = unpackFields(packFields({ lats: [10, 10.5, 11, 11.5, 12], lons: [100, 100.5, 101, 101.5, 102, 102.5], levels: { '500': { z } }, surfacePressure: z }).buffer);
  assert.deepEqual(out.lons, [100, 100.5, 101, 101.5, 102, 102.5]);
  const got = out.levels['500']!.z!;
  z.forEach((x, i) => (i === 7 ? assert.ok(Number.isNaN(got[i])) : assert.ok(Math.abs(got[i] - x) < 0.02)));
  assert.equal(out.surfacePressure!.length, 30);
});

const grid4 = (title: string, level: number, fill: (i: number) => number | string, step = 1) =>
  `diamond 4 ${title}\n24 07 01 08 0 ${level}\n${step} -${step} 100 ${100 + 5 * step} ${30 + 4 * step} 30\n6 5 4 0 100 1 0\n${Array.from({ length: 30 }, (_, i) => fill(i)).join(' ')}\n`;

test('读取第 4 类：自北向南排列、9999 缺测、位势什米换算', () => {
  const g = parseDiamondGrid(grid4('24070108 500hPa高度', 500, (i) => (i === 3 ? 9999 : 580 + (i % 6))));
  assert.deepEqual([g.type, g.level, g.lats[0], g.lats[4], g.lons.length], [4, 500, 34, 30, 6]);
  assert.ok(Number.isNaN(g.values[3]));
  assert.equal(heightToGpm(g.values, '500')[0], 5800);
  assert.equal(heightToGpm(Float32Array.of(5800, 5810), '500')[0], 5800);
  const input = combine([{ grid: g, level: '500', element: 'z' }]);
  assert.equal(input.lats[0], 30, '应整理为自南向北');
});

test('读取第 11 类与要素识别', () => {
  const text = `diamond 11 850风\n24 7 1 8 0 850\n1 1 100 105 30 34\n6 5\n${Array(30).fill(3).join(' ')}\n${Array(30).fill(-4).join(' ')}`;
  const g = parseDiamondGrid(text);
  assert.deepEqual([g.values[0], g.v![0], guessElement(g)], [3, -4, 'wind']);
  assert.equal(guessElement(parseDiamondGrid(grid4('温度', 850, () => 12))), 't');
  assert.equal(guessElement(parseDiamondGrid(grid4('无标题', 850, (i) => 40 + i))), 'rh');
  assert.deepEqual([levelOf(0), levelOf(850), levelOf(600), levelOf(9999)], ['surface', '850', null, 'surface']);
});

test('错误文件给出原因', () => {
  assert.throws(() => parseDiamondGrid('hello'), /diamond 文件头/);
  assert.throws(() => parseDiamondGrid('diamond 1 地面\n24 7 1 8 1'), /第 1 类/);
  assert.throws(() => parseDiamondGrid(grid4('x', 500, () => 1).replace(/ 1\n$/, '\n')), /数据不完整/);
});

test('14 类两套编码：静止锋与锢囚锋的 4、5 含义相反', () => {
  const lines = [line('stationary-front', [[30, 110], [31, 115]]), line('occluded-front', [[40, 120], [42, 124]]), line('shear-line', [[28, 108], [30, 116]])];
  const codes = (d: 'standard' | 'micaps-system') => toDiamond14(lines, meta, d).split('\n').filter((r) => /^\d+ 2 \d+$/.test(r)).map((r) => +r.split(' ')[0]);
  assert.deepEqual(codes('standard'), [4, 5, 1]);
  assert.deepEqual(codes('micaps-system'), [5, 4, 7]);
  assert.match(toDiamond14(lines, meta, 'standard'), /^diamond 14 测试_图\n24 7 1 0 24\n/);
  assert.match(toDiamond14(lines, meta, 'standard'), /切变线 1 /);
});

test('输出给 Micaps-system 的类型和经度范围符合其校验规则', () => {
  const [a] = toAnnotations([line('convergence-line', [[30, 178], [31, 184]])]);
  assert.equal(a.kind, 'shear-line');
  assert.equal(a.label, '辐合线');
  assert.ok(a.points.every(([la, lo]) => Math.abs(la) <= 90 && Math.abs(lo) <= 180));
  const geo = toGeoJson([line('convergence-line', [[30, 110], [31, 115]])]);
  assert.deepEqual([geo.features[0].properties.kind, geo.features[0].properties.lineType], ['shear-line', 'convergence-line']);
});

const lats = (d: number) => Array.from({ length: Math.round(30 / d) + 1 }, (_, i) => 20 + i * d);
const lons = (d: number) => Array.from({ length: Math.round(40 / d) + 1 }, (_, i) => 95 + i * d);
const shear = (d: number) => {
  const u = lats(d).flatMap((la) => lons(d).map(() => -9 * Math.tanh((la - 32) / 1.2)));
  return analyze({ lats: lats(d), lons: lons(d), levels: { '850': { u, v: u.map(() => 0.5) } } }, { kinds: ['shear-line'] }).lines;
};

test('0.25°、0.5°、1° 资料得到相同位置和相近强度', () => {
  const strength = [0.25, 0.5, 1].map((d) => {
    const lines = shear(d);
    assert.equal(lines.length, 1, `${d}° 应识别出一条切变线`);
    assert.ok(lines[0].points.every(([la]) => Math.abs(la - 32) < 0.2));
    return lines[0].evidence[0].value;
  });
  assert.ok(Math.max(...strength) / Math.min(...strength) < 1.12, strength.join(' '));
});

test('Micaps-system 的 4°×6° 实时网格被明确拒绝', () => {
  const g = { level: '850', lats: Array.from({ length: 12 }, (_, i) => 12 + i * 4), lons: Array.from({ length: 14 }, (_, i) => 68 + i * 6) };
  const zero = [Array(168).fill(0)];
  const input = fromLiveGrids([{ ...g, primary: [Array(168).fill(150)], temp: zero, rh: zero, windSpeed: [Array(168).fill(10)], windDir: [Array(168).fill(270)] }], 0);
  assert.equal(input.levels['850']!.z![0], 1500);
  assert.ok(Math.abs(input.levels['850']!.u![0] - 10) < 1e-9, '270° 风应为西风');
  assert.throws(() => analyze(input), /过粗/);
});

test('参数覆盖只接受已知键和正确类型', () => {
  const o = mergeOptions({ front: { gradMin: 2.2, level: '925', coldSpeed: 'fast', foo: 1 }, bogus: {} });
  assert.deepEqual([o.front.gradMin, o.front.level, o.front.coldSpeed], [2.2, '925', DEFAULT_OPTIONS.front.coldSpeed]);
  assert.ok(!('bogus' in o) && !('foo' in o.front));
});
