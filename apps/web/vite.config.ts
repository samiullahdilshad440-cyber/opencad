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
    },
  },
  server: { port: Number(process.env.PORT) || 5174, strictPort: true },
  build: { sourcemap: true },
});
