import { useEffect, useRef, useState } from 'react';

/**
 * Refresh with a spin you can actually see: a click always gives at least one full turn, the icon keeps
 * turning while `loading`, and it only stops at the end of a turn (never frozen mid-rotation).
 * Loads that start on their own (auto-refresh, period change) spin it too.
 */
export function RefreshButton({ loading, onClick, className = '', title = 'Refresh' }: { loading: boolean; onClick: () => void; className?: string; title?: string }) {
  const [spinning, setSpinning] = useState(false);
  const loadingRef = useRef(loading);
  loadingRef.current = loading;

  useEffect(() => {
    if (loading) setSpinning(true);
  }, [loading]);

  return (
    <button
      className={`transition-[color,background-color,border-color,box-shadow,transform] duration-150 active:scale-90 ${className}`}
      onClick={() => {
        setSpinning(true);
        onClick();
      }}
      aria-label="Refresh"
      aria-busy={loading}
      title={title}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={spinning ? 'ml-spin' : ''}
        onAnimationIteration={() => !loadingRef.current && setSpinning(false)}
        aria-hidden
      >
        <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
        <path d="M21 3v5h-5" />
      </svg>
    </button>
  );
}
