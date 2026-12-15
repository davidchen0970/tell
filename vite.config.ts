import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VERIFY_PATH_PREFIX, WS_PATH } from './shared/protocol';

const DEFAULT_SERVER_PORT = '4000';

function readableValue(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value.trim() : undefined;
}

export interface ProxyEntry {
  target: string;
  ws: boolean;
}

export function httpTargetOf(wsTarget: string): string {
  return wsTarget.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
}

export function devProxy(env: Record<string, string | undefined>): Record<string, ProxyEntry> {
  const port = readableValue(env.PORT) ?? DEFAULT_SERVER_PORT;
  const wsTarget = readableValue(env.WS_PROXY_TARGET) ?? `ws://127.0.0.1:${port}`;
  return {
    [WS_PATH]: { target: wsTarget, ws: true },
    [VERIFY_PATH_PREFIX]: { target: httpTargetOf(wsTarget), ws: false },
  };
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
