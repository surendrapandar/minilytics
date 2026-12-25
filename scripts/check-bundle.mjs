// Fails when a page downloads more JavaScript than its budget (gzipped), counting everything it needs before it can
// draw. Runs after `npm run build`. If a budget has to grow, raise it here in the same change, knowingly.
import { readFileSync, rmSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BUDGETS_KB = {
  Landing: 70,
  Login: 62,
  Sites: 82,
  Dashboard: 90, // without the chart, which draws a moment later
  Settings: 88,
  OverviewChart: 200, // the dashboard with its chart
};

const dist = new URL('../dist/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('.vite/manifest.json', dist), 'utf8'));
// The manifest is only for this check: don't publish it.
rmSync(new URL('.vite', dist), { recursive: true });
const size = (file) => gzipSync(readFileSync(new URL(file, dist))).length / 1000;

/** The entry, the page, and every file they import up front. */
function needed(key, seen = new Set()) {
  if (seen.has(key)) return seen;
  seen.add(key);
  for (const i of manifest[key].imports ?? []) needed(i, seen);
  return seen;
}

let over = false;
for (const [page, budget] of Object.entries(BUDGETS_KB)) {
  const chunk = Object.keys(manifest).find((k) => manifest[k].name === page && manifest[k].isDynamicEntry);
  if (!chunk) throw new Error(`${page} is not in its own file any more`);
  const keys = needed(chunk, needed('index.html'));
  const kb = [...keys].reduce((n, k) => n + size(manifest[k].file), 0);
  const bad = kb > budget;
  over ||= bad;
  console.log(`${bad ? '✗' : '✓'} ${page.padEnd(16)} ${kb.toFixed(1).padStart(6)} kB of ${budget} kB`);
}
if (over) {
  console.error('A page is over its JavaScript budget (scripts/check-bundle.mjs).');
  process.exit(1);
}
