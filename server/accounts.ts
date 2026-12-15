import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  VERIFY_ADDRESS_HOURLY_LIMIT,
  VERIFY_CODE_LENGTH,
  VERIFY_CODE_TTL_MS,
  VERIFY_MAX_ATTEMPTS,
  VERIFY_REQUEST_INTERVAL_MS,
  VERIFY_SOURCE_HOURLY_LIMIT,
  VERIFY_WINDOW_MS,
} from '../shared/protocol';
import type { VerifyFailure } from '../shared/protocol';
import type { Mailer } from './mailer';

export interface RequestOutcome {
  ok: boolean;
  reason?: VerifyFailure;
  retryAfterMs?: number;
}

export interface ConfirmOutcome extends RequestOutcome {
  verifiedAt?: number;
}

export interface Accounts {
  request(address: string, sourceId: string): RequestOutcome;
  confirm(address: string, code: string): ConfirmOutcome;
  verifiedAt(address: string): number | null;
}

export interface AccountOptions {
  mailer: Mailer;
  now?: () => number;
  newCode?: () => string;
}

const ADDRESS_TRACK = 'address';
const SOURCE_TRACK = 'source';

function codeHash(address: string, code: string): Buffer {
  return createHash('sha256').update(`${address}:${code}`).digest();
}

function sixDigits(): string {
  return String(randomInt(0, 10 ** VERIFY_CODE_LENGTH)).padStart(VERIFY_CODE_LENGTH, '0');
}

export function openAccounts(db: DatabaseSync, options: AccountOptions): Accounts {
  const { mailer } = options;
  const now = options.now ?? Date.now;
  const newCode = options.newCode ?? sixDigits;

  db.exec(`create table if not exists account (
             address text primary key,
             created_at integer not null,
             verified_at integer
           );
           create table if not exists pending_code (
             address text primary key,
             code_hash blob not null,
             created_at integer not null,
             expires_at integer not null,
             attempts integer not null
           );
           create table if not exists send_audit (
             track text not null,
             key text not null,
             sent_at integer not null
           );
           create index if not exists send_audit_lookup on send_audit (track, key, sent_at);`);

  const readPending = db.prepare('select code_hash, expires_at, attempts from pending_code where address = ?');
  const writePending = db.prepare(`insert into pending_code (address, code_hash, created_at, expires_at, attempts)
                                   values (?, ?, ?, ?, 0)
                                   on conflict(address) do update set
                                     code_hash = excluded.code_hash,
                                     created_at = excluded.created_at,
                                     expires_at = excluded.expires_at,
                                     attempts = 0`);
  const clearPending = db.prepare('delete from pending_code where address = ?');
  const bumpAttempts = db.prepare('update pending_code set attempts = attempts + 1 where address = ?');
  const insertAccount = db.prepare('insert into account (address, created_at) values (?, ?) on conflict(address) do nothing');
  const markVerified = db.prepare('update account set verified_at = ? where address = ?');
  const readVerified = db.prepare('select verified_at from account where address = ?');
  const insertAudit = db.prepare('insert into send_audit (track, key, sent_at) values (?, ?, ?)');
  const lastSent = db.prepare('select max(sent_at) as latest from send_audit where track = ? and key = ?');
  const countSent = db.prepare('select count(*) as total from send_audit where track = ? and key = ? and sent_at > ?');

  function rejected(reason: VerifyFailure, retryAfterMs: number): RequestOutcome {
    return { ok: false, reason, retryAfterMs };
  }

  function throttle(track: string, key: string, limit: number, intervalMs: number): RequestOutcome | null {
    const stamp = now();
    const latest = (lastSent.get(track, key) as { latest: number | null }).latest;
    if (latest !== null && stamp - latest < intervalMs) {
      return rejected('rate_limited', intervalMs - (stamp - latest));
    }
    if (limit < Number.POSITIVE_INFINITY) {
      const recent = (countSent.get(track, key, stamp - VERIFY_WINDOW_MS) as { total: number }).total;
      if (Number(recent) >= limit) {
        return rejected('rate_limited', VERIFY_WINDOW_MS);
      }
    }
    return null;
  }

  return {
    request(address, sourceId) {
      const stamp = now();
      const throttled = throttle(ADDRESS_TRACK, address, VERIFY_ADDRESS_HOURLY_LIMIT, VERIFY_REQUEST_INTERVAL_MS)
        ?? throttle(SOURCE_TRACK, sourceId, VERIFY_SOURCE_HOURLY_LIMIT, 0);
      if (throttled !== null) {
        return throttled;
      }

      const code = newCode();
      insertAccount.run(address, stamp);
      writePending.run(address, codeHash(address, code), stamp, stamp + VERIFY_CODE_TTL_MS);
      insertAudit.run(ADDRESS_TRACK, address, stamp);
      insertAudit.run(SOURCE_TRACK, sourceId, stamp);
      mailer.send(address, code);
      return { ok: true };
    },

    confirm(address, code) {
      const stamp = now();
      const pending = readPending.get(address) as
        | { code_hash: Uint8Array; expires_at: number; attempts: number }
        | undefined;

      if (pending === undefined) {
        timingSafeEqual(codeHash(address, code), codeHash(address, '000000'));
        return { ok: false, reason: 'invalid_code' };
      }
      if (stamp >= Number(pending.expires_at) || Number(pending.attempts) >= VERIFY_MAX_ATTEMPTS) {
        clearPending.run(address);
        return { ok: false, reason: 'invalid_code' };
      }

      const supplied = codeHash(address, code);
      const stored = new Uint8Array(pending.code_hash).subarray(0, supplied.length);
      const matched = stored.length === supplied.length && timingSafeEqual(supplied, stored);
      if (!matched) {
        bumpAttempts.run(address);
        return { ok: false, reason: 'invalid_code' };
      }

      clearPending.run(address);
      const verifiedAt = stamp;
      markVerified.run(verifiedAt, address);
      return { ok: true, verifiedAt };
    },

    verifiedAt(address) {
      const row = readVerified.get(address) as { verified_at: number | null } | undefined;
      return row?.verified_at === null || row?.verified_at === undefined ? null : Number(row.verified_at);
    },
  };
}
