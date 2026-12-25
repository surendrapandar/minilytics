// The shapes of a website card's small chart, worked out here so the page doesn't need the chart library.

/** A smooth line through the points that never overshoots them (monotone cubic, the curve the big chart uses too). */
export function monotonePath(points: [number, number][]): string {
  const n = points.length;
  if (!n) return '';
  const f = (v: number) => +v.toFixed(2);
  let d = `M${f(points[0][0])},${f(points[0][1])}`;
  if (n === 1) return d;
  const dx: number[] = [], slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1][0] - points[i][0]);
    slope.push((points[i + 1][1] - points[i][1]) / dx[i]);
  }
  const t: number[] = new Array(n);
  for (let i = 1; i < n - 1; i++) {
    const a = slope[i - 1], b = slope[i];
    const p = (a * dx[i] + b * dx[i - 1]) / (dx[i - 1] + dx[i]);
    t[i] = a * b <= 0 ? 0 : Math.sign(a) * Math.min(Math.abs(a), Math.abs(b), Math.abs(p) / 2) * 2;
  }
  t[0] = n > 2 ? (3 * slope[0] - t[1]) / 2 : slope[0];
  t[n - 1] = n > 2 ? (3 * slope[n - 2] - t[n - 2]) / 2 : slope[n - 2];
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[i + 1], h = dx[i] / 3;
    d += `C${f(x0 + h)},${f(y0 + h * t[i])},${f(x1 - h)},${f(y1 - h * t[i + 1])},${f(x1)},${f(y1)}`;
  }
  return d;
}

/** Places `values` over `width`: one slot each, the largest at `top`, zero at `bottom`. */
export function scale(values: number[], width: number, top: number, bottom: number) {
  const max = Math.max(0, ...values);
  const slot = width / Math.max(1, values.length);
  return values.map((v, i): [number, number] => [(i + 0.5) * slot, max > 0 ? bottom - (Math.max(0, v) / max) * (bottom - top) : bottom]);
}
