import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { expect } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { ROOM_CREATE_PATH, ROOM_QUERY_PARAM, SESSION_COOKIE_NAME, SESSION_TTL_MS } from '../../shared/protocol.ts';
import { startServer, stopServer, waitHealthy } from '../e2e/support.ts';
import type { ManagedServer } from '../e2e/support.ts';
import { ARTIFACT_DIR, BASE_URL, REALTIME_PORT } from './address.ts';
import { seedWorld } from './seed.ts';
import type { PersonWish, SeededPerson } from './seed.ts';

export type { SeededPerson } from './seed.ts';

export interface StackOptions {
  env?: Record<string, string>;
  /** The people this file needs. They are written into the database before the server starts. */
  people?: PersonWish[];
}

export interface Stack {
  directory: string;
  dbPath: string;
  people: Record<string, SeededPerson>;
  logs(): string[];
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

export async function startStack(options: StackOptions = {}): Promise<Stack> {
  const { env = {}, people = [] } = options;
  const directory = mkdtempSync(join(tmpdir(), 'tell-browser-'));
  const dbPath = join(directory, 'tell.db');
  assertTemporary(directory);

  let seeded: Record<string, SeededPerson> = {};
  if (people.length > 0) {
    seeded = await seedWorld(dbPath, people);
  }

  let current = await bringUp(dbPath, env);
  return {
    directory,
    dbPath,
    people: seeded,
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

export function person(stack: Stack, role: string): SeededPerson {
  const found = stack.people[role];
  if (found === undefined) {
    const seededRoles = Object.keys(stack.people).join(', ');
    throw new Error(
      `this file asked for the person "${role}" but never seeded it; seeded roles were: ${seededRoles || '(none)'}. `
      + 'Add it to the people list passed to startStack rather than signing up through the page, because the '
      + 'code the running server prints is random and the request endpoint limits each source.',
    );
  }
  return found;
}

/**
 * A page that is already signed in, without going through the sign-in form: the credential is placed in
 * the browser's own jar the same way the server would have placed it, so everything after this point is
 * the browser deciding when to send it, which is the half no other lane can test.
 */
export async function signIn(context: BrowserContext, who: SeededPerson, credential = 0): Promise<void> {
  const token = who.tokens[credential];
  if (token === undefined) {
    throw new Error(
      `the person ${who.role} was seeded with ${String(who.tokens.length)} credential(s) but the case asked `
        + `for number ${String(credential)}; raise the credentials count in the people list`,
    );
  }
  await context.addCookies([
    {
      // Playwright wants url or domain+path, never both; url alone is what makes the jar place this
      // under 127.0.0.1 rather than under some parent domain the page does not use.
      name: SESSION_COOKIE_NAME,
      value: token,
      url: BASE_URL,
      httpOnly: true,
      secure: false,
      sameSite: 'Strict',
      // The server sets a 30 day Max-Age, so the injected jar is a persistent cookie as well. A lane
      // that only had a session cookie would silently skip whatever that difference is worth.
      expires: Math.floor(Date.now() / 1000) + SESSION_TTL_MS / 1000,
    },
  ]);
}

/**
 * Rooms are created over the same endpoint the page uses, with the seeded credential attached by hand.
 * Doing it here rather than in the database keeps the room's handle, membership row and sequence start
 * coming from the production code path.
 */
export async function createRoom(who: SeededPerson, name: string, visibility: 'public' | 'link' | 'invite'): Promise<string> {
  const response = await fetch(`${BASE_URL}${ROOM_CREATE_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE_NAME}=${who.tokens[0] ?? ''}` },
    body: JSON.stringify({ name, visibility }),
  });
  const body = (await response.json().catch(() => null)) as { room?: { handle?: unknown } } | null;
  const handle = body?.room?.handle;
  if (!response.ok || typeof handle !== 'string') {
    throw new Error(
      `the browser lane could not create the room "${name}" for ${who.role}: HTTP ${String(response.status)} `
        + `${JSON.stringify(body)}. The response is the server's own, so read the reason in it rather than `
        + 'loosening this helper',
    );
  }
  return handle;
}

export function roomPath(handle: string): string {
  return `/?${ROOM_QUERY_PARAM}=${encodeURIComponent(handle)}`;
}

/**
 * The room's own list of rows. The page has other lists (the presence area is 1), so a case that counts
 * "list items" without saying which list is counting the wrong thing.
 */
export function messageRowTexts(page: Page): Promise<string[]> {
  return page
    .locator('main ul')
    .first()
    .locator('> li')
    .evaluateAll((rows) => rows.map((row) => (row.textContent ?? '').trim()));
}

export function rowsHoldingCount(page: Page, marker: string): Promise<number> {
  return messageRowTexts(page).then((rows) => rows.filter((row) => row.includes(marker)).length);
}

/**
 * Asserts on the rows that contain a marker rather than on a count, because the failure message then
 * carries the text of every copy it found. "2 rows, both the same message" and "2 rows, one of them an
 * arrival announcement" are different defects, and a bare count cannot tell them apart.
 */
export function rowsHolding(page: Page, marker: string) {
  return expect.poll(async () => {
    const rows = await messageRowTexts(page);
    return rows.filter((row) => row.includes(marker));
  }, { timeout: 10_000 });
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
