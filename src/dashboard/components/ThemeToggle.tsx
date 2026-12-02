import { setTheme, useThemePref, type ThemePref } from '../lib/theme';
import { Dropdown } from './Dropdown';

const Sun = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);
const Moon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
  </svg>
);
const Monitor = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </svg>
);

export const THEME_OPTIONS: { value: ThemePref; label: string; Icon: () => JSX.Element }[] = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
];

/** Toolbar button: shows the current choice, opens Light / Dark / System. */
export function ThemeToggle({ className = 'btn h-11 w-11 px-0' }: { className?: string }) {
  const pref = useThemePref();
  const { Icon, label } = THEME_OPTIONS.find((o) => o.value === pref)!;
  return (
    <Dropdown
      align="right"
      button={
        <button className={className} aria-label={`Theme: ${label}`} title={`Theme: ${label}`} aria-haspopup="menu">
          <Icon />
        </button>
      }
    >
      {(close) =>
        THEME_OPTIONS.map((o) => (
          <button
            key={o.value}
            role="menuitemradio"
            aria-checked={pref === o.value}
            className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-zinc-100 ${pref === o.value ? 'bg-zinc-50 font-semibold text-zinc-900' : 'text-zinc-600'}`}
            onClick={() => {
              close();
              setTheme(o.value);
            }}
          >
            <o.Icon /> {o.label}
            {pref === o.value && <span className="ml-auto">✓</span>}
          </button>
        ))
      }
    </Dropdown>
  );
}

/** The same choice as one row of three buttons, for inside a menu. */
export function ThemeSegmented() {
  const pref = useThemePref();
  return (
    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs text-zinc-700">
      <span>Theme</span>
      <div className="flex rounded-lg border border-zinc-200 p-0.5" role="radiogroup" aria-label="Theme">
        {THEME_OPTIONS.map((o) => (
          <button
            key={o.value}
            role="radio"
            aria-checked={pref === o.value}
            aria-label={o.label}
            title={o.label}
            className={`rounded-md p-1.5 transition-colors ${pref === o.value ? 'bg-zinc-100 text-zinc-900' : 'text-zinc-500 hover:text-zinc-900'}`}
            onClick={() => setTheme(o.value)}
          >
            <o.Icon />
          </button>
        ))}
      </div>
    </div>
  );
}
