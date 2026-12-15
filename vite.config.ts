import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {
  ACCOUNT_PATH_PREFIX,
  DEV_HOST,
  DEV_PORT,
  ROOM_PATH_PREFIX,
  VERIFY_PATH_PREFIX,
  WS_PATH,
} from './shared/protocol.ts';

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
    [ACCOUNT_PATH_PREFIX]: { target: httpTargetOf(wsTarget), ws: false },
    [ROOM_PATH_PREFIX]: { target: httpTargetOf(wsTarget), ws: false },
  };
}

const CODESPACE_DOMAIN = 'github.dev';

export function codespaceHosts(env: Record<string, string | undefined>): string[] {
  const name = readableValue(env.CODESPACE_NAME);
  if (name === undefined) {
    return [];
  }
  const domain = readableValue(env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN) ?? CODESPACE_DOMAIN;
  return [`${name}-${String(DEV_PORT)}.${domain}`];
}

export interface DevServer {
  host: string;
  port: number;
  proxy: Record<string, ProxyEntry>;
  allowedHosts: string[];
}

export function devServerOf(env: Record<string, string | undefined>): DevServer {
  return { host: DEV_HOST, port: DEV_PORT, proxy: devProxy(env), allowedHosts: codespaceHosts(env) };
}

export default defineConfig(({ mode }) => {
  const env = { ...process.env, ...loadEnv(mode, process.cwd(), ['WS_', 'PORT']) };

  return {
    plugins: [react(), tailwindcss()],
    server: devServerOf(env),
  };
});
