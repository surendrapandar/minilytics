import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Tells the browser which page file the address needs while it is still reading index.html. Without it that file is
 * only discovered once the main script has downloaded and run: one more trip to the server before anything shows.
 */
function preloadPage(): Plugin {
  return {
    name: 'preload-page',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        const chunks = Object.values(bundle ?? {}).filter((c) => c.type === 'chunk');
        const entry = chunks.find((c) => c.isEntry)!;
        const files = (page: string) => {
          const seen = new Set<string>();
          const add = (file: string) => {
            if (file === entry.fileName || seen.has(file)) return;
            seen.add(file);
            chunks.find((c) => c.fileName === file)?.imports.forEach(add);
          };
          const chunk = chunks.find((c) => c.isDynamicEntry && c.name === page);
          if (!chunk) throw new Error(`preload-page: ${page} is not in its own file`);
          add(chunk.fileName);
          return [...seen].map((f) => `/${f}`);
        };
        // The same choice App.tsx makes, from what is known this early: the address, and whether someone was signed in.
        const map = JSON.stringify({ dashboard: files('Dashboard'), sites: files('Sites'), landing: files('Landing') });
        return [
          {
            tag: 'script',
            injectTo: 'head',
            children: `(function (f) {
        var p = location.pathname, me = null;
        try { me = localStorage.getItem('ml_me'); } catch (e) {}
        (/^\\/(site|share)\\/[\\w-]+\\/?$/.test(p) ? f.dashboard : p === '/' ? (me ? f.sites : f.landing) : []).forEach(function (h) {
          var l = document.createElement('link'); l.rel = 'modulepreload'; l.href = h; document.head.appendChild(l);
        });
      })(${map});`,
          },
        ];
      },
    },
  };
}

export default defineConfig({
  root: 'src/dashboard',
  publicDir: '../../public',
  plugins: [react(), preloadPage()],
  build: { outDir: '../../dist', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8787' },
  },
});
