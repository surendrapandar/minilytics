import { describe, expect, it } from 'vitest';
import { monotonePath, scale } from '../src/dashboard/lib/sparkline';

const numbers = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);

describe('website card chart', () => {
  it('puts the largest value at the top and zero at the bottom, one slot each', () => {
    expect(scale([0, 5, 10, 5], 100, 4, 80)).toEqual([[12.5, 80], [37.5, 42], [62.5, 4], [87.5, 42]]);
  });

  it('stays flat at the bottom with nothing to show', () => {
    expect(scale([0, 0], 10, 4, 80).map(([, y]) => y)).toEqual([80, 80]);
    expect(monotonePath([])).toBe('');
    expect(monotonePath([[5, 80]])).toBe('M5,80');
  });

  it('goes through every point and never past them', () => {
    const pts = scale([0, 0, 90, 3, 3, 40, 41, 0], 80, 4, 80);
    const d = monotonePath(pts);
    const all = numbers(d);
    const ys = all.filter((_, i) => i % 2);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(4);
    expect(Math.max(...ys)).toBeLessThanOrEqual(80);
    const ends = d.split('C').slice(1).map((c) => numbers(c).slice(4));
    expect(ends).toEqual(pts.slice(1).map(([x, y]) => [x, +y.toFixed(2)]));
  });
});
