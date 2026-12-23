import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile()],
  build: {
    // 单文件构建：把 PNG 等资源也强制 base64 内联，避免拆成独立文件
    assetsInlineLimit: 100000000,
    // 图片等静态资源内联后不单独输出
    cssCodeSplit: false,
  },
  server: { port: 5173, host: '0.0.0.0', allowedHosts: true },
});
