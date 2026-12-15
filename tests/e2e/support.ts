import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAccounts } from '../../server/accounts.ts';
import { openDatabase } from '../../server/database.ts';
import { openSessions } from '../../server/sessions.ts';
import type { ChildProcess } from 'node:child_process';
import type { ClientRequest, IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import { parseServerMessage } from '../../shared/validate.ts';
import type { ServerMessage, WelcomeMessage } from '../../shared/protocol.ts';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const SESSION_COOKIE = 'tell.session';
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

export interface SeededStore {
  directory: string;
  dbPath: string;
  tokens: string[];
  cookie(index: number): string;
  dispose(): void;
}

const SEED_CODE = '424242';
export const SEED_PASSWORD = 'seed-passphrase-24680';

export async function seedPersonOn(
  db: ReturnType<typeof openDatabase>,
  address: string,
  sourceId = '127.0.0.1',
  password: string | null = SEED_PASSWORD,
): Promise<string> {
  const accounts = openAccounts(db, {
    mailer: { send: async () => undefined },
    newCode: () => SEED_CODE,
  });

  const requested = accounts.request(address, sourceId);
  if (!requested.ok) {
    throw new Error(
      `the seed account ${address} could not request a code: ${JSON.stringify(requested)}. `
      + 'Seeding uses an address nobody else asks for, so a refusal here means this address was used '
      + 'before: give the seed a fresh address rather than loosening the limiter.',
    );
  }
  const confirmed = accounts.confirm(address, SEED_CODE);
  if (!confirmed.ok) {
    throw new Error(`the seed account ${address} could not be confirmed: ${JSON.stringify(confirmed)}`);
  }
  if (password !== null) {
    const set = await accounts.setPassword(address, password);
    if (!set.ok) {
      throw new Error(`the seed account ${address} could not get a password: ${JSON.stringify(set)}`);
    }
  }
  return openSessions(db).issue(address);
}

export async function seededStore(people = 40): Promise<SeededStore> {
  const directory = mkdtempSync(join(tmpdir(), 'tell-e2e-store-'));
  const dbPath = join(directory, 'tell.db');
  const db = openDatabase(dbPath);
  const tokens: string[] = [];

  for (let index = 0; index < people; index += 1) {
    tokens.push(await seedPersonOn(db, `seed${String(index)}@e2e.test`, `10.0.${String(index >> 7)}.${String(index & 127)}`));
  }
  db.close();

  return {
    directory,
    dbPath,
    tokens,
    cookie(index) {
      const token = tokens[index];
      if (token === undefined) {
        throw new Error(`the seeded store has ${String(people)} people, index ${String(index)} was not issued`);
      }
      return `${SESSION_COOKIE}=${token}`;
    },
    dispose() {
      rmSync(directory, { recursive: true, force: true });
    },
  };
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

export class RoomClient {
  readonly frames: ServerMessage[] = [];
  private readonly socket: WebSocket;
  private readonly opened: Promise<void>;
  private settleOpen: (() => void) | null = null;
  private failOpen: ((reason: Error) => void) | null = null;
  private closeCode: number | null = null;
  private rejectedStatus: number | null = null;

  constructor(url: string, origin?: string, headers: Record<string, string> = {}) {
    this.socket = new WebSocket(url, origin === undefined ? { headers } : { origin, headers });

    this.opened = new Promise<void>((resolve, reject) => {
      this.settleOpen = () => {
        this.settleOpen = null;
        this.failOpen = null;
        resolve();
      };
      this.failOpen = (reason: Error) => {
        this.settleOpen = null;
        this.failOpen = null;
        reject(reason);
      };
    });
    this.opened.catch(() => undefined);

    this.socket.once('open', () => {
      this.settleOpen?.();
    });
    this.socket.on('error', (error: Error) => {
      this.failOpen?.(error);
    });
    this.socket.on('unexpected-response', (_req: ClientRequest, response: IncomingMessage) => {
      this.rejectedStatus = response.statusCode ?? 0;
      this.failOpen?.(new Error(`handshake refused: HTTP ${String(this.rejectedStatus)}`));
    });
    this.socket.on('close', (code: number) => {
      this.closeCode = code;
      this.failOpen?.(new Error(`connection ended before it was ready (code ${String(code)})`));
    });
    this.socket.on('message', (data: Buffer) => {
      const frame = parseServerMessage(data.toString());
      if (frame !== null) {
        this.frames.push(frame);
      }
    });
  }

  open(): Promise<void> {
    return this.opened;
  }

  async hello(
    tempId: string,
    name: string,
    extra: Record<string, unknown> = {},
  ): Promise<WelcomeMessage> {
    await this.open();
    this.socket.send(JSON.stringify({ type: 'hello', tempId, name, ...extra }));
    const frame = await this.waitFor((candidate) => candidate.type === 'welcome');
    if (frame === null || frame.type !== 'welcome') {
      assert.fail(`no welcome arrived (tempId=${tempId})`);
    }
    return frame;
  }

  sendText(clientMsgId: string, text: string): void {
    this.socket.send(JSON.stringify({ type: 'chat', clientMsgId, text }));
  }

  sendRaw(payload: string): void {
    this.socket.send(payload);
  }

  sendBinary(payload: string): void {
    this.socket.send(Buffer.from(payload));
  }

  waitFor(pred: (frame: ServerMessage) => boolean, ms = 5000): Promise<ServerMessage | null> {
    const existing = this.frames.find(pred);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve) => {
      const onFrame = () => {
        const found = this.frames.find(pred);
        if (found !== undefined) {
          clearTimeout(timer);
          this.socket.off('message', onFrame);
          resolve(found);
        }
      };
      const timer = setTimeout(() => {
        this.socket.off('message', onFrame);
        resolve(null);
      }, ms);
      this.socket.on('message', onFrame);
    });
  }

  waitForClose(ms = 5000): Promise<number | null> {
    if (this.closeCode !== null) {
      return Promise.resolve(this.closeCode);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      this.socket.once('close', (code: number) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  }

  waitForRejection(ms = 5000): Promise<number | null> {
    if (this.rejectedStatus !== null) {
      return Promise.resolve(this.rejectedStatus);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      this.socket.once('unexpected-response', () => {
        clearTimeout(timer);
        resolve(this.rejectedStatus);
      });
    });
  }

  close(): void {
    this.socket.close();
  }

  terminate(): void {
    this.socket.terminate();
  }
}
