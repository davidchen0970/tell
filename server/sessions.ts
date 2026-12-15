import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SESSION_BYTES, SESSION_MAX_PER_ADDRESS, SESSION_TTL_MS } from '../shared/protocol';

export interface SessionRecord {
  address: string;
  expiresAt: number;
}

export interface Sessions {
  issue(address: string): string;
  resolve(token: string): SessionRecord | null;
  revoke(token: string): void;
  revokeAll(address: string): number;
  revokeOthers(address: string, keepToken: string): number;
  count(address: string): number;
}

export interface SessionOptions {
  now?: () => number;
  newToken?: () => string;
}

function hashOf(token: string): Buffer {
  return createHash('sha256').update(`session:${token}`).digest();
}

function randomToken(): string {
  return randomBytes(SESSION_BYTES).toString('base64url');
}

export function openSessions(db: DatabaseSync, options: SessionOptions = {}): Sessions {
  const now = options.now ?? Date.now;
  const newToken = options.newToken ?? randomToken;

  db.exec(`create table if not exists session (
             token_hash blob primary key,
             address text not null,
             created_at integer not null,
             expires_at integer not null
           );
           create index if not exists session_address on session (address, created_at);`);

  const insert = db.prepare('insert into session (token_hash, address, created_at, expires_at) values (?, ?, ?, ?)');
  const lookup = db.prepare('select address, expires_at from session where token_hash = ?');
  const remove = db.prepare('delete from session where token_hash = ?');
  const removeFor = db.prepare('delete from session where address = ?');
  const removeOthers = db.prepare('delete from session where address = ? and token_hash <> ?');
  const dropExpired = db.prepare('delete from session where expires_at <= ?');
  const countFor = db.prepare('select count(*) as total from session where address = ?');
  const evictOldest = db.prepare(`delete from session where address = ? and token_hash in (
                                    select token_hash from session where address = ?
                                    order by created_at asc limit ?
                                  )`);

  return {
    issue(address) {
      const stamp = now();
      dropExpired.run(stamp);
      const token = newToken();
      insert.run(hashOf(token), address, stamp, stamp + SESSION_TTL_MS);
      const total = Number((countFor.get(address) as { total: number }).total);
      const excess = total - SESSION_MAX_PER_ADDRESS;
      if (excess > 0) {
        evictOldest.run(address, address, excess);
      }
      return token;
    },

    resolve(token) {
      const stamp = now();
      const row = lookup.get(hashOf(token)) as { address: string; expires_at: number } | undefined;
      if (row === undefined) {
        return null;
      }
      if (stamp >= Number(row.expires_at)) {
        remove.run(hashOf(token));
        return null;
      }
      return { address: row.address, expiresAt: Number(row.expires_at) };
    },

    revoke(token) {
      remove.run(hashOf(token));
    },

    revokeAll(address) {
      return Number(removeFor.run(address).changes);
    },

    revokeOthers(address, keepToken) {
      return Number(removeOthers.run(address, hashOf(keepToken)).changes);
    },

    count(address) {
      dropExpired.run(now());
      return Number((countFor.get(address) as { total: number }).total);
    },
  };
}
