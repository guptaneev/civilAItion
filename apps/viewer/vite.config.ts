import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  server: {
    host: '127.0.0.1', port: Number(process.env.CIVIL_UI_PORT ?? 5173), strictPort: true,
    proxy: {
      '/api/v1': {
        target: 'http://127.0.0.1:' + (process.env.CIVIL_PORT ?? 4310),
        // Fastify validates the browser Origin against the original Host.
        changeOrigin: false,
      },
    },
  },
  build: { rollupOptions: { output: { manualChunks: { three: ['three', 'three/addons/controls/OrbitControls.js'] } } }, chunkSizeWarningLimit: 600 },
});
