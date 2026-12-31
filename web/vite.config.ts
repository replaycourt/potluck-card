import { defineConfig } from 'vite';
export default defineConfig({
  root: import.meta.dirname,
  build: { outDir: '../dist', assetsDir: 'files', emptyOutDir: true, target: 'es2022' },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, fs: { allow: ['..'] }, proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } } },
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
});
