import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startServer, stopServer, waitHealthy } from '../e2e/support.ts';
import type { ManagedServer } from '../e2e/support.ts';
import { ARTIFACT_DIR, REALTIME_PORT } from './address.ts';

export interface StackOptions {
  env?: Record<string, string>;
  seed?: (dbPath: string) => Promise<void> | void;
}

export interface Stack {
  directory: string;
  dbPath: string;
  logs(): string[];
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

export async function startStack(options: StackOptions = {}): Promise<Stack> {
  const { env = {}, seed } = options;
  const directory = mkdtempSync(join(tmpdir(), 'tell-browser-'));
  const dbPath = join(directory, 'tell.db');
  assertTemporary(directory);
  if (seed !== undefined) {
    await seed(dbPath);
  }

  let current = await bringUp(dbPath, env);
  return {
    directory,
    dbPath,
    logs() {
      return current.logs;
    },
    async restart() {
      await stopServer(current);
      current = await bringUp(dbPath, env);
    },
    async dispose() {
      await stopServer(current);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function assertTemporary(directory: string): void {
  const root = resolve(tmpdir());
  if (!resolve(directory).startsWith(root)) {
    throw new Error(`the browser lane refuses to write its database outside ${root}; got ${directory}`);
  }
}

async function bringUp(dbPath: string, env: Record<string, string>): Promise<ManagedServer> {
  const server = startServer(REALTIME_PORT, { ...env, DB_PATH: dbPath });
  teeToFile(server, `realtime-${String(server.child.pid ?? 'unknown')}.log`);
  await waitHealthy(server, REALTIME_PORT);
  return server;
}

function teeToFile(server: ManagedServer, name: string): void {
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  const path = join(ARTIFACT_DIR, name);
  for (const stream of [server.child.stdout, server.child.stderr]) {
    stream?.on('data', (chunk: string) => appendFileSync(path, chunk));
  }
}
