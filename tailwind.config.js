// Colours that change in dark mode read CSS variables (set in styles.css), so components need no dark: classes.
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const scale = (hue, shades) => Object.fromEntries(shades.map((n) => [n, v(`${hue}-${n}`)]));

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./src/dashboard/**/*.{ts,tsx,html}'],
  theme: {
    extend: {
      fontFamily: { sans: ['"Inter Variable"', 'Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'sans-serif'] },
      colors: {
        /** The page background. */
        paper: v('paper'),
        /** Cards, buttons and inputs (white in light mode). */
        surface: v('surface'),
        ink: v('ink'),
        visitors: '#6366f1', // Modern Indigo
        revenue: '#10b981', // Vibrant Emerald
        revenueSoft: v('revenue-soft'),
        visitorsSoft: v('visitors-soft'),
        // zinc-950 stays near-black in both modes (code blocks, tooltips).
        zinc: { ...scale('zinc', [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]), 950: '#09090b' },
        stone: scale('stone', [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]),
        // Only the tints (backgrounds) and the dark text shades flip; the 500-600 accents read well on both.
        amber: scale('amber', [50, 200, 700, 800, 900]),
        red: scale('red', [50, 200, 700]),
        emerald: scale('emerald', [50, 100, 200, 800]),
        violet: scale('violet', [50, 200, 700]),
        indigo: scale('indigo', [50, 100]),
        sky: scale('sky', [50, 700]),
      },
      boxShadow: {
        card: '0 1px 3px 0 rgba(0, 0, 0, 0.05), 0 1px 2px -1px rgba(0, 0, 0, 0.05)',
        elevated: '0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -2px rgba(0, 0, 0, 0.05)',
      },
    },
  },
  plugins: [],
};
