export type LonLat = [number, number];
const RAD = Math.PI / 180;
const EARTH_M = 6_371_008.8;

export function distance(a: LonLat, b: LonLat): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

const toVector = ([lon, lat]: LonLat) => {
  const c = Math.cos(lat * RAD);
  return [c * Math.cos(lon * RAD), c * Math.sin(lon * RAD), Math.sin(lat * RAD)] as const;
};

/** Centre of the smallest-ish cap holding the points, and its angular radius in degrees. */
export function capOf(points: readonly LonLat[]): { center: LonLat; radius: number } {
  let x = 0, y = 0, z = 0;
  for (const point of points) {
    const v = toVector(point);
    x += v[0]; y += v[1]; z += v[2];
  }
  const norm = Math.hypot(x, y, z) || 1;
  const center: LonLat = [Math.atan2(y, x) / RAD, Math.asin(z / norm) / RAD];
  const radius = Math.max(0.05, ...points.map((point) => distance(center, point) / EARTH_M / RAD));
  return { center, radius: Math.min(90, radius) };
}

export function greatCircle(a: LonLat, b: LonLat, steps = 64): LonLat[] {
  const d = distance(a, b) / EARTH_M;
  if (d < 1e-9) return [a, b];
  const va = toVector(a), vb = toVector(b);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const f = i / steps;
    const p = Math.sin((1 - f) * d) / Math.sin(d), q = Math.sin(f * d) / Math.sin(d);
    const [x, y, z] = [0, 1, 2].map((n) => p * va[n]! + q * vb[n]!) as [number, number, number];
    return [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
  });
}

export function bearing(a: LonLat, b: LonLat): number {
  const dLon = (b[0] - a[0]) * RAD;
  const y = Math.sin(dLon) * Math.cos(b[1] * RAD);
  const x = Math.cos(a[1] * RAD) * Math.sin(b[1] * RAD) - Math.sin(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.cos(dLon);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
