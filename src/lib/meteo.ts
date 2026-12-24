// ============================================================
// MICAPS 天气系统线客观分析核心算法库
// 槽线 / 切变线 / 辐合线 / 锋线 自动识别与绘制
// ============================================================

export const LON_MIN = 70;
export const LON_MAX = 140;
export const LAT_MIN = 15;
export const LAT_MAX = 55;
export const NX = 140; // 经向格点数
export const NY = 80; // 纬向格点数

export const DX_DEG = (LON_MAX - LON_MIN) / (NX - 1);
export const DY_DEG = (LAT_MAX - LAT_MIN) / (NY - 1);

export function lonAt(i: number) {
  return LON_MIN + i * DX_DEG;
}
export function latAt(j: number) {
  return LAT_MIN + j * DY_DEG;
}
export function idx(i: number, j: number) {
  return j * NX + i;
}

// ---------- 合成气象场生成（可随时间演变） ----------
export interface Fields {
  h: Float32Array; // 位势高度 gpm
  u: Float32Array; // 纬向风 m/s
  v: Float32Array; // 经向风 m/s
  t: Float32Array; // 温度 ℃
  rh: Float32Array; // 相对湿度 %
  vort: Float32Array; // 涡度 10^-5 /s
  div: Float32Array; // 散度 10^-5 /s
  tgrad: Float32Array; // 温度梯度 ℃/100km
  fronto: Float32Array; // 锋生函数
  curv: Float32Array; // 高度场曲率
  troughIdx: Float32Array; // 槽线指数
  shearIdx: Float32Array; // 切变线指数
  convIdx: Float32Array; // 辐合线指数
  frontIdx: Float32Array; // 锋线指数
}

function gauss(x: number, mu: number, sigma: number) {
  const d = (x - mu) / sigma;
  return Math.exp(-0.5 * d * d);
}

export function generateFields(timeH: number, level: string): Fields {
  const h = new Float32Array(NX * NY);
  const u = new Float32Array(NX * NY);
  const v = new Float32Array(NX * NY);
  const t = new Float32Array(NX * NY);
  const rh = new Float32Array(NX * NY);

  const tt = timeH; // 小时 0-24
  // 槽线位置随时间东移
  const trough1Base = 96 + tt * 0.55; // 主槽
  const trough2Base = 122 + tt * 0.4; // 副槽
  const ridgeBase = 110 + tt * 0.5;
  // 冷锋位置
  const coldFrontBase = 102 + tt * 0.6;
  const warmFrontBase = 108 + tt * 0.45;

  const levelH0 = level === "500" ? 5800 : level === "850" ? 1450 : level === "700" ? 3000 : 60;
  const levelT0 = level === "500" ? -18 : level === "850" ? 8 : level === "700" ? -4 : 22;

  for (let j = 0; j < NY; j++) {
    const lat = latAt(j);
    for (let i = 0; i < NX; i++) {
      const lon = lonAt(i);
      const k = idx(i, j);

      // --- 位势高度场：波浪 + 槽脊 ---
      let H = levelH0;
      // 大尺度波浪
      H += 90 * Math.sin(((lon - 70) / 70) * Math.PI * 2.2 + tt * 0.05) * Math.cos(((lat - 15) / 40) * Math.PI * 0.9);
      H += 45 * Math.cos(((lat - 15) / 40) * Math.PI * 1.6);
      // 槽线：沿经度方向的低压带，略带倾斜
      const trough1Lon = trough1Base + 0.35 * (lat - 35);
      const trough2Lon = trough2Base + 0.3 * (lat - 35);
      const ridgeLon = ridgeBase + 0.25 * (lat - 35);
      H -= 110 * gauss(lon, trough1Lon, 3.2) * (0.55 + 0.45 * gauss(lat, 38, 14));
      H -= 85 * gauss(lon, trough2Lon, 3.6) * (0.5 + 0.5 * gauss(lat, 32, 12));
      H += 80 * gauss(lon, ridgeLon, 4.5) * (0.5 + 0.5 * gauss(lat, 40, 13));
      // 东北低压
      const dNE = Math.hypot(lon - (128 + tt * 0.3), lat - 42);
      H -= 95 * Math.exp(-(dNE * dNE) / (2 * 6 * 6));
      // 西南低压涡
      const dSW = Math.hypot(lon - (92 + tt * 0.2), lat - 26);
      H -= 70 * Math.exp(-(dSW * dSW) / (2 * 5 * 5));
      h[k] = H;

      // --- 温度场：纬度递减 + 冷锋/暖锋 ---
      let T = levelT0 + (35 - lat) * 0.55 + 6 * Math.sin(lon * 0.08 + tt * 0.04);
      const cfLon = coldFrontBase - 0.45 * (lat - 30);
      const wfLon = warmFrontBase - 0.3 * (lat - 30);
      // 冷锋：西侧冷、东侧暖，tanh 陡峭过渡
      T += 7 * Math.tanh((lon - cfLon) / 1.8);
      // 暖锋：东侧暖舌
      T += 5 * Math.tanh((lon - wfLon) / 2.5) * gauss(lat, 34, 10);
      // 冷空气堆
      T -= 9 * gauss(lon, cfLon - 6, 5) * gauss(lat, 36, 10);
      // 暖湿气流
      T += 6 * gauss(lon, 105, 8) * gauss(lat, 24, 7);
      t[k] = T;

      // --- 湿度 ---
      let RH = 55 + 25 * gauss(lat, 28, 9) + 18 * gauss(lon, cfLon + 2, 4) - 12 * gauss(lon, cfLon - 8, 5);
      RH += 10 * Math.sin(lon * 0.12);
      rh[k] = Math.max(15, Math.min(98, RH));
    }
  }

  // --- 地转风 + 次地转辐合分量 ---
  const g = 9.8;
  const f = 1e-4;
  const dxm = DX_DEG * 111000 * Math.cos((35 * Math.PI) / 180);
  const dym = DY_DEG * 111000;
  for (let j = 1; j < NY - 1; j++) {
    for (let i = 1; i < NX - 1; i++) {
      const k = idx(i, j);
      const dHdx = (h[idx(i + 1, j)] - h[idx(i - 1, j)]) / (2 * dxm);
      const dHdy = (h[idx(i, j + 1)] - h[idx(i, j - 1)]) / (2 * dym);
      let ug = (-g / f) * dHdy;
      let vg = (g / f) * dHdx;
      // 辐合分量：指向槽线/锋线
      const lat = latAt(j);
      const lon = lonAt(i);
      const cfLon = coldFrontBase - 0.45 * (lat - 30);
      const trough1Lon = trough1Base + 0.35 * (lat - 35);
      const conv1 = gauss(lon, cfLon, 3.5);
      const conv2 = gauss(lon, trough1Lon, 3.0);
      ug += -4.5 * conv1 * Math.sign(lon - cfLon || 1) - 3.0 * conv2 * Math.sign(lon - trough1Lon || 1);
      vg += 1.2 * conv1 * Math.sin((lat - 30) * 0.1);
      // 摩擦/边界层衰减（地面层）
      if (level === "surface") {
        ug *= 0.75;
        vg *= 0.75;
      }
      u[k] = ug;
      v[k] = vg;
    }
  }
  // 边界复制
  for (let i = 0; i < NX; i++) {
    u[idx(i, 0)] = u[idx(i, 1)];
    v[idx(i, 0)] = v[idx(i, 1)];
    u[idx(i, NY - 1)] = u[idx(i, NY - 2)];
    v[idx(i, NY - 1)] = v[idx(i, NY - 2)];
  }
  for (let j = 0; j < NY; j++) {
    u[idx(0, j)] = u[idx(1, j)];
    v[idx(0, j)] = v[idx(1, j)];
    u[idx(NX - 1, j)] = u[idx(NX - 2, j)];
    v[idx(NX - 1, j)] = v[idx(NX - 2, j)];
  }

  // --- 导数场：涡度 / 散度 / 温度梯度 / 曲率 ---
  const vort = new Float32Array(NX * NY);
  const div = new Float32Array(NX * NY);
  const tgrad = new Float32Array(NX * NY);
  const fronto = new Float32Array(NX * NY);
  const curv = new Float32Array(NX * NY);

  for (let j = 1; j < NY - 1; j++) {
    for (let i = 1; i < NX - 1; i++) {
      const k = idx(i, j);
      const dudx = (u[idx(i + 1, j)] - u[idx(i - 1, j)]) / (2 * dxm);
      const dudy = (u[idx(i, j + 1)] - u[idx(i, j - 1)]) / (2 * dym);
      const dvdx = (v[idx(i + 1, j)] - v[idx(i - 1, j)]) / (2 * dxm);
      const dvdy = (v[idx(i, j + 1)] - v[idx(i, j - 1)]) / (2 * dym);
      vort[k] = (dvdx - dudy) * 1e5;
      div[k] = (dudx + dvdy) * 1e5;

      const dTdx = (t[idx(i + 1, j)] - t[idx(i - 1, j)]) / (2 * dxm) * 100000;
      const dTdy = (t[idx(i, j + 1)] - t[idx(i, j - 1)]) / (2 * dym) * 100000;
      tgrad[k] = Math.hypot(dTdx, dTdy);

      // 锋生：温度梯度 × 变形场
      const stretch = dudx - dvdy;
      const shear = dvdx + dudy;
      const def = Math.hypot(stretch, shear) * 1e5;
      fronto[k] = tgrad[k] * def;

      // 高度场曲率（拉普拉斯）
      const d2Hdx2 = (h[idx(i + 1, j)] - 2 * h[k] + h[idx(i - 1, j)]) / (dxm * dxm);
      const d2Hdy2 = (h[idx(i, j + 1)] - 2 * h[k] + h[idx(i, j - 1)]) / (dym * dym);
      curv[k] = (d2Hdx2 + d2Hdy2) * 1e9;
    }
  }

  // --- 客观识别指数（归一化到 0~1 便于阈值） ---
  const troughIdx = new Float32Array(NX * NY);
  const shearIdx = new Float32Array(NX * NY);
  const convIdx = new Float32Array(NX * NY);
  const frontIdx = new Float32Array(NX * NY);

  // 先求范围用于归一化
  let vMax = -1e9, vMin = 1e9, dMin = 1e9, dMax = -1e9, tgMax = -1e9, cMax = -1e9, cMin = 1e9, fgMax = -1e9;
  for (let k = 0; k < NX * NY; k++) {
    vMax = Math.max(vMax, vort[k]); vMin = Math.min(vMin, vort[k]);
    dMin = Math.min(dMin, div[k]); dMax = Math.max(dMax, div[k]);
    tgMax = Math.max(tgMax, tgrad[k]);
    cMax = Math.max(cMax, curv[k]); cMin = Math.min(cMin, curv[k]);
    fgMax = Math.max(fgMax, fronto[k]);
  }
  const norm = (x: number, mn: number, mx: number) => (x - mn) / (mx - mn || 1);

  for (let k = 0; k < NX * NY; k++) {
    // 槽线指数：正曲率（谷）+ 气旋涡度
    troughIdx[k] = 0.62 * norm(curv[k], cMin, cMax) + 0.38 * norm(vort[k], vMin, vMax);
    // 切变线指数：气旋涡度（风切变）
    shearIdx[k] = norm(vort[k], vMin, vMax);
    // 辐合线指数：负散度
    convIdx[k] = norm(-div[k], -dMax, -dMin);
    // 锋线指数：锋生 + 温度梯度
    frontIdx[k] = 0.55 * norm(fronto[k], 0, fgMax) + 0.45 * norm(tgrad[k], 0, tgMax);
  }

  return { h, u, v, t, rh, vort, div, tgrad, fronto, curv, troughIdx, shearIdx, convIdx, frontIdx };
}

// ---------- 行进平方（Marching Squares）等值线提取 ----------
export interface Segment {
  x1: number; y1: number; x2: number; y2: number; // 格点坐标
  lon1: number; lat1: number; lon2: number; lat2: number;
}

export function marchingSquares(field: Float32Array, level: number): Segment[] {
  const segs: Segment[] = [];
  const interp = (va: number, vb: number) => {
    const d = vb - va;
    return d === 0 ? 0.5 : (level - va) / d;
  };
  for (let j = 0; j < NY - 1; j++) {
    for (let i = 0; i < NX - 1; i++) {
      const tl = field[idx(i, j + 1)];
      const tr = field[idx(i + 1, j + 1)];
      const br = field[idx(i + 1, j)];
      const bl = field[idx(i, j)];
      let code = 0;
      if (tl > level) code |= 8;
      if (tr > level) code |= 4;
      if (br > level) code |= 2;
      if (bl > level) code |= 1;
      if (code === 0 || code === 15) continue;

      // 边交点：top, right, bottom, left
      const top = { x: i + interp(tl, tr), y: j + 1 };
      const right = { x: i + 1, y: j + interp(tr, br) };
      const bottom = { x: i + interp(bl, br), y: j };
      const left = { x: i, y: j + interp(bl, tl) };

      const push = (a: { x: number; y: number }, b: { x: number; y: number }) => {
        segs.push({
          x1: a.x, y1: a.y, x2: b.x, y2: b.y,
          lon1: lonAt(a.x), lat1: latAt(a.y),
          lon2: lonAt(b.x), lat2: latAt(b.y),
        });
      };

      switch (code) {
        case 1: case 14: push(left, bottom); break;
        case 2: case 13: push(bottom, right); break;
        case 3: case 12: push(left, right); break;
        case 4: case 11: push(top, right); break;
        case 5: push(left, top); push(bottom, right); break;
        case 6: case 9: push(top, bottom); break;
        case 7: case 8: push(left, top); break;
        case 10: push(top, right); push(left, bottom); break;
        default: break;
      }
    }
  }
  return segs;
}

export function segmentsLengthKm(segs: Segment[]): number {
  let L = 0;
  for (const s of segs) {
    const dx = (s.lon2 - s.lon1) * 111 * Math.cos(((s.lat1 + s.lat2) / 2) * Math.PI / 180);
    const dy = (s.lat2 - s.lat1) * 111;
    L += Math.hypot(dx, dy);
  }
  return L;
}

export function meanIntensity(field: Float32Array, segs: Segment[]): number {
  if (!segs.length) return 0;
  let s = 0;
  for (const sg of segs) {
    const i = Math.round(sg.x1), j = Math.round(sg.y1);
    if (i >= 0 && i < NX && j >= 0 && j < NY) s += field[idx(i, j)];
  }
  return s / segs.length;
}

// ---------- 中国轮廓（简化多边形，lon/lat） ----------
export const CHINA_OUTLINE: [number, number][] = [
  [73.5, 39.5], [75, 42], [78, 44], [80, 45.5], [82, 46], [85, 47.5], [87, 49], [90, 49.5],
  [92, 49], [95, 49.5], [98, 50], [100, 50.5], [103, 49.5], [106, 49.5], [109, 50], [112, 50],
  [115, 50.5], [118, 50], [121, 50.5], [124, 50], [126.5, 50], [128, 49], [130, 48], [132, 46.5],
  [133, 44], [131, 42.5], [130, 42], [128, 41], [126.5, 40.5], [124.5, 40], [122.5, 39], [121, 38.5],
  [120, 37.5], [122, 37.5], [122.5, 36], [120.5, 35], [119.5, 34.5], [120.5, 33], [121.5, 31.5],
  [121.5, 30], [120, 28.5], [118.5, 25], [117, 23.5], [114, 22.5], [110, 20.5], [108.5, 18.5],
  [108, 16], [107, 15.5], [106.5, 20], [105, 21.5], [103, 22], [100, 22.5], [98, 22], [97.5, 24],
  [97, 26], [95, 28], [92, 27.5], [90, 28], [88, 28.5], [85, 28], [82, 28.5], [80, 30], [78, 32],
  [76, 34], [74, 36], [73.5, 37.5], [73.5, 39.5],
];

export const TAIWAN: [number, number][] = [
  [120, 25.3], [121.9, 25.3], [121.9, 22.6], [120.1, 22.6], [120, 25.3],
];
export const HAINAN: [number, number][] = [
  [108.8, 20.1], [110.6, 20.1], [110.9, 19.2], [109, 18.2], [108.7, 19], [108.8, 20.1],
];

export type LineType = "trough" | "shear" | "conv" | "front";

export const LINE_META: Record<LineType, { name: string; en: string; color: string; desc: string; unit: string }> = {
  trough: { name: "槽线", en: "Trough", color: "#2563eb", desc: "高度场曲率 + 气旋涡度", unit: "指数" },
  shear: { name: "切变线", en: "Shear Line", color: "#9333ea", desc: "气旋涡度极大带", unit: "10⁻⁵/s" },
  conv: { name: "辐合线", en: "Convergence", color: "#059669", desc: "负散度极大带", unit: "10⁻⁵/s" },
  front: { name: "锋线", en: "Front", color: "#dc2626", desc: "锋生函数 + 温度梯度", unit: "指数" },
};
