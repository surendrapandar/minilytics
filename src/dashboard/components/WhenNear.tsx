import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Mounts its children once the page is scrolled to within a screen or so of them, and keeps them from then on. */
export function WhenNear({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setNear(true), { rootMargin: '400px 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [near]);
  return near ? <>{children}</> : <div ref={ref} className={className} />;
}
