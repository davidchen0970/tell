import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const WS_PROXY_TARGET = process.env.WS_PROXY_TARGET ?? 'ws://127.0.0.1:4000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/ws': {
        target: WS_PROXY_TARGET,
        ws: true,
      },
    },
  },
});
