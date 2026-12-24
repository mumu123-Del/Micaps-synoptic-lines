const pad = (n: number) => String(n).padStart(2, '0');

/** 北京时，如“2026年12月23日20时”。 */
export function bjt(d: Date): string {
  const t = new Date(d.getTime() + 8 * 3600_000);
  return `${t.getUTCFullYear()}年${t.getUTCMonth() + 1}月${t.getUTCDate()}日${pad(t.getUTCHours())}时`;
}

/** 世界时，如“23日12Z”。 */
export const utcShort = (d: Date) => `${d.getUTCDate()}日${pad(d.getUTCHours())}Z`;

export const cycleDate = (cycle: string) => `${cycle.slice(0, 4)}-${cycle.slice(4, 6)}-${cycle.slice(6, 8)}`;
