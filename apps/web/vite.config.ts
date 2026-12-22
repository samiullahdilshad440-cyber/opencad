import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const pkg = (p: string) => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Consume workspace packages from source: instant HMR across the kernel and the shell.
  resolve: {
    alias: {
      '@opencad/cad-core': pkg('cad-core/src/index.ts'),
      '@opencad/renderer': pkg('renderer/src/index.ts'),
      '@opencad/cad-io': pkg('cad-io/src/index.ts'),
    },
  },
  server: {
    port: Number(process.env.PORT) || 5174,
    strictPort: true,
    // Same-origin API in development: cookies stay first-party and no CORS is needed.
    proxy: { '/v1': { target: process.env.API_URL ?? 'http://127.0.0.1:4000', changeOrigin: false, ws: true } },
  },
  build: { sourcemap: true },
});
