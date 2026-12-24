const D2R = Math.PI / 180;

export type Point = [number, number];

/** 兰勃特正形圆锥投影，标准纬线 30°N、60°N，国内天气图通用。输出以图面像素为单位，y 向下。 */
export interface Projection {
  forward: (lat: number, lon: number) => Point;
  inverse: (x: number, y: number) => [lat: number, lon: number];
  width: number;
  height: number;
}

export interface Extent {
  south: number;
  north: number;
  west: number;
  east: number;
}

export function lambert(extent: Extent, width: number, height: number, pad = 0): Projection {
  const lon0 = (extent.west + extent.east) / 2;
  const [p1, p2] = [30 * D2R, 60 * D2R];
  const tan = (p: number) => Math.tan(Math.PI / 4 + p / 2);
  const n = Math.log(Math.cos(p1) / Math.cos(p2)) / Math.log(tan(p2) / tan(p1));
  const F = (Math.cos(p1) * tan(p1) ** n) / n;
  const plane = (lat: number, lon: number): Point => {
    const rho = F / tan(Math.max(-80, Math.min(89.9, lat)) * D2R) ** n;
    const a = n * (lon - lon0) * D2R;
    return [rho * Math.sin(a), rho * Math.cos(a)];
  };
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let k = 0; k <= 40; k++) {
    const lon = extent.west + ((extent.east - extent.west) * k) / 40;
    const lat = extent.south + ((extent.north - extent.south) * k) / 40;
    for (const [x, y] of [plane(extent.south, lon), plane(extent.north, lon), plane(lat, extent.west), plane(lat, extent.east)]) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  const s = Math.min((width - 2 * pad) / (x1 - x0), (height - 2 * pad) / (y1 - y0));
  const ox = width / 2 - (s * (x0 + x1)) / 2;
  const oy = height / 2 - (s * (y0 + y1)) / 2;
  return {
    width,
    height,
    forward: (lat, lon) => {
      const [x, y] = plane(lat, lon);
      return [ox + s * x, oy + s * y];
    },
    inverse: (px, py) => {
      const x = (px - ox) / s;
      const y = (py - oy) / s;
      return [(2 * Math.atan((F / Math.hypot(x, y)) ** (1 / n)) - Math.PI / 2) / D2R, lon0 + Math.atan2(x, y) / n / D2R];
    },
  };
}
