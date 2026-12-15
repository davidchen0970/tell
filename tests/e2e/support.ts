import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { ChildProcess } from 'node:child_process';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const READY_TIMEOUT_MS = 25_000;

export interface ManagedServer {
  child: ChildProcess;
  logs: string[];
}

export function startServer(port: number, extraEnv: Record<string, string> = {}): ManagedServer {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(port), DB_PATH: ':memory:', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs: string[] = [];
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => logs.push(chunk));
  child.stderr?.on('data', (chunk: string) => logs.push(chunk));
  return { child, logs };
}

export function stopServer(server: ManagedServer): Promise<void> {
  return new Promise((resolve) => {
    server.child.once('exit', () => {
      resolve();
    });
    server.child.kill('SIGTERM');
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

export async function waitHealthy(server: ManagedServer, port: number): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    if (server.child.exitCode !== null) {
      throw new Error(
        `the server exited early with code ${String(server.child.exitCode)}:\n${server.logs.join('')}`,
      );
    }
    if (await healthy(port)) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`the server was not ready within ${String(READY_TIMEOUT_MS)} ms:\n${server.logs.join('')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

export async function healthy(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

export interface Reply {
  status: number;
  body: unknown;
  cookie: string | null;
}

function cookieValue(header: string | null, name: string): string | null {
  if (header === null) {
    return null;
  }
  const pair = header.split(';')[0] ?? '';
  const index = pair.indexOf('=');
  return index < 0 ? null : pair.slice(index + 1);
}

export function createClient(base: string, origin: string) {
  let session: string | null = null;

  async function send(
    method: string,
    path: string,
    payload?: unknown,
  ): Promise<Reply> {
    const headers: Record<string, string> = { origin };
    if (session !== null) {
      headers.cookie = `tell.session=${session}`;
    }
    const init: RequestInit = { method, headers };
    if (payload !== undefined) {
      init.body = JSON.stringify(payload);
    }
    const response = await fetch(base + path, init);
    const setCookie = response.headers.get('set-cookie');
    const value = cookieValue(setCookie, 'tell.session');
    if (value !== null && value.length > 0) {
      session = value;
    } else if (setCookie !== null && setCookie.includes('Max-Age=0')) {
      session = null;
    }
    const text = await response.text();
    return { status: response.status, body: text.length === 0 ? null : JSON.parse(text), cookie: session };
  }

  return {
    send,
    get session() {
      return session;
    },
    useSession(token: string | null) {
      session = token;
    },
  };
}

export type Client = ReturnType<typeof createClient>;

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const CODE_TIMEOUT_MS = 5_000;

export async function codeFromLog(logs: string[], address: string): Promise<string> {
  const pattern = new RegExp(`\\[mail\\].*${escapeForRegExp(address.toLowerCase())}.*[0-9]{6}\\s*$`, 'gmi');
  const deadline = Date.now() + CODE_TIMEOUT_MS;
  for (;;) {
    const text = logs.join('');
    let found = '';
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
      const digits = (match[0].match(/([0-9]{6})\s*$/) ?? [])[1] ?? '';
      if (digits.length === 6) {
        found = digits;
      }
    }
    if (found.length === 6) {
      return found;
    }
    if (Date.now() > deadline) {
      throw new Error(`no verification code for ${address} in the log:\n${text}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
