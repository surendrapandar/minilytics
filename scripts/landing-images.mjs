// Compresses the homepage screenshots (public/landing/*.png, kept as the originals) to the WebP files the page uses.
// Run after replacing a screenshot: node scripts/landing-images.mjs
import { readdirSync, statSync } from 'node:fs';
import sharp from 'sharp';

const dir = 'public/landing/';
const kb = (f) => `${Math.round(statSync(f).size / 1000)} kB`;
for (const f of readdirSync(dir).filter((f) => f.endsWith('.png'))) {
  const out = dir + f.replace('.png', '.webp');
  await sharp(dir + f).webp({ quality: 85, effort: 6, smartSubsample: true }).toFile(out);
  console.log(f, kb(dir + f), '→', kb(out));
}
// The one at the top of the page also comes in half the width, for phones.
const small = dir + 'dashboard-1080.webp';
await sharp(dir + 'dashboard.png').resize(1080).webp({ quality: 85, effort: 6, smartSubsample: true }).toFile(small);
console.log('dashboard-1080.webp', kb(small));
