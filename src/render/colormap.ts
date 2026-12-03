// 溶氧色标：0(严重缺氧-深红) → 4(预警橙) → 6(黄) → 8(蓝绿) → 10+(深蓝)
// 与 WGSL 中 colormap 保持同一组停止点。
export interface ColorStop { v: number; r: number; g: number; b: number }

export const DO_RAMP: ColorStop[] = [
  { v: 0, r: 103, g: 0, b: 31 },     // #67001f
  { v: 1.5, r: 178, g: 24, b: 43 },  // #b2182b
  { v: 3, r: 239, g: 101, b: 72 },   // #ef6548
  { v: 4, r: 253, g: 174, b: 97 },   // #fdae61  预警阈值
  { v: 5, r: 254, g: 224, b: 139 },  // #fee08b
  { v: 6, r: 217, g: 239, b: 139 },  // #d9ef8b
  { v: 7, r: 145, g: 191, b: 219 },  // #91bfdb
  { v: 8, r: 44, g: 123, b: 182 },   // #2c7bb6
  { v: 10, r: 8, g: 48, b: 107 },    // #08306b
];

export function doColor(v: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const x = Math.max(0, Math.min(10, v));
  for (let i = 0; i < DO_RAMP.length - 1; i++) {
    const a = DO_RAMP[i], b = DO_RAMP[i + 1];
    if (x >= a.v && x <= b.v) {
      const t = (x - a.v) / (b.v - a.v);
      out[0] = Math.round(a.r + (b.r - a.r) * t);
      out[1] = Math.round(a.g + (b.g - a.g) * t);
      out[2] = Math.round(a.b + (b.b - a.b) * t);
      return out;
    }
  }
  const last = DO_RAMP[DO_RAMP.length - 1];
  out[0] = last.r; out[1] = last.g; out[2] = last.b;
  return out;
}

export function doColorCss(v: number): string {
  const [r, g, b] = doColor(v);
  return `rgb(${r},${g},${b})`;
}

/** 生成图例渐变 CSS */
export function doLegendGradient(): string {
  const stops = DO_RAMP.map((s) => `rgb(${s.r},${s.g},${s.b}) ${(s.v / 10) * 100}%`).join(',');
  return `linear-gradient(to right, ${stops})`;
}
