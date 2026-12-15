import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';

export const IN_MEMORY = ':memory:';
export const BUSY_WAIT_MS = 500;

export function openDatabase(path: string): DatabaseSync {
  if (path !== IN_MEMORY) {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec(`pragma busy_timeout = ${String(BUSY_WAIT_MS)}`);
  return db;
}
