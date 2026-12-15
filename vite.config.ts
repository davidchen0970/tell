import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { WS_PATH } from './shared/protocol';

const DEFAULT_SERVER_PORT = '4000';

function readableValue(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value.trim() : undefined;
}

export function devProxy(
  env: Record<string, string | undefined>,
): Record<string, { target: string; ws: true }> {
  const port = readableValue(env.PORT) ?? DEFAULT_SERVER_PORT;
  const target = readableValue(env.WS_PROXY_TARGET) ?? `ws://127.0.0.1:${port}`;
  return { [WS_PATH]: { target, ws: true } };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['WS_', 'PORT']);

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: devProxy(env),
    },
  };
});
