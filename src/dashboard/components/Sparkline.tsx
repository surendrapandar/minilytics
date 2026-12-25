import { useId, useLayoutEffect, useRef, useState } from 'react';
import { monotonePath, scale } from '../lib/sparkline';
import { SparkSkeleton } from './Skeleton';

const TOP = 4;

/** Visitors as a line over revenue bars, on a website card. */
export function Sparkline({ series }: { series?: { visitors: number; revenue: number }[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [[width, height], setSize] = useState([0, 0]);
  const fill = useId();
  const drawn = !!series;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize([el.clientWidth, el.clientHeight]);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawn]);
  if (!series) return <SparkSkeleton />;

  const line = scale(series.map((p) => p.visitors), width, TOP, height);
  const bars = scale(series.map((p) => p.revenue), width, TOP, height);
  const barWidth = Math.min(6, (width / series.length) * 0.8);
  const path = monotonePath(line);
  return (
    <div ref={box} className="mt-3 h-20 overflow-hidden">
      {width > 0 && (
        <svg className="ml-spark block" width={width} height={height} aria-hidden>
          <defs>
            <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#6366f1" stopOpacity={0.25} />
              <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
            </linearGradient>
          </defs>
          {/* 2px taller than drawn, so only the top corners look rounded. */}
          {bars.map(([x, y], i) => y < height && <rect key={i} x={x - barWidth / 2} y={y} width={barWidth} height={height - y + 2} rx={Math.min(2, barWidth / 2)} fill="#10b981" />)}
          <path d={`${path}L${line[line.length - 1][0]},${height}L${line[0][0]},${height}Z`} fill={`url(#${fill})`} />
          <path d={path} fill="none" stroke="#6366f1" strokeWidth={2} />
        </svg>
      )}
    </div>
  );
}
