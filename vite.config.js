import { defineConfig } from 'vite';
export default defineConfig({
  base: './',
  server: { port: 5199, strictPort: true },
  optimizeDeps: { include: ['@tensorflow/tfjs', '@tensorflow/tfjs-backend-wasm', '@spotify/basic-pitch'] },
  build: { outDir: 'dist', chunkSizeWarningLimit: 6000, target: 'chrome114' },
});
