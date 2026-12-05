/// <reference types="vitest/config" />
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    strictPort: true,
    // 开发时页面在 5173，接口在 8787，转发后页面看到的仍是同源地址
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/img': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
    // 不盯着照片目录和产物目录看
    watch: { ignored: ['**/原始照片/**', '**/筛选结果/**', '**/.photo-culler/**'] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
