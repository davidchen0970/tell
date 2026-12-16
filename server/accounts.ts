import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  VERIFY_ADDRESS_HOURLY_LIMIT,
  VERIFY_CODE_LENGTH,
  VERIFY_CODE_TTL_MS,
  VERIFY_MAX_ATTEMPTS,
  VERIFY_REQUEST_INTERVAL_MS,
  VERIFY_SOURCE_HOURLY_LIMIT,
  VERIFY_WINDOW_MS,
} from '../shared/protocol';
import type { AccountRole, AuthFailure, VerifyFailure } from '../shared/protocol';
import { hashPassword, verifyPassword } from './passwords';
import type { Mailer } from './mailer';

export interface RequestOutcome {
  ok: boolean;
  reason?: VerifyFailure;
  retryAfterMs?: number;
}

export interface ConfirmOutcome extends RequestOutcome {
  verifiedAt?: number;
}

export interface AccountView {
  verifiedAt: number;
  role: AccountRole;
  hasPassword: boolean;
  displayName: string | null;
}

export type LoginOutcome =
  | { ok: true; verifiedAt: number; role: AccountRole }
  | { ok: false; reason: AuthFailure | VerifyFailure; retryAfterMs?: number };

export type SetPasswordOutcome = { ok: true } | { ok: false; reason: AuthFailure };

/**
 * 改名登記的 3 種結果。`taken` 是這條改動的重點：名字的所從屬從「房間裡誰先用到就算誰的」改成
 * 「帳號登記了才算誰的」，所以同一個名字不可能同時寫在 2 個帳號上。
 */
export type NicknameOutcome = 'saved' | 'taken' | 'missing';

export interface Accounts {
  request(address: string, sourceId: string): RequestOutcome;
  confirm(address: string, code: string): ConfirmOutcome;
  verifiedAt(address: string): number | null;
  view(address: string): AccountView | null;
  login(address: string, password: string): Promise<LoginOutcome>;
  matchesPassword(address: string, password: string): Promise<boolean>;
  setPassword(address: string, password: string): Promise<SetPasswordOutcome>;
  clearPassword(address: string): boolean;
  setNickname(address: string, name: string): NicknameOutcome;
  isAdministrator(address: string): boolean;
  recordAdminAction(actor: string, action: string, target: string): void;
}

export interface AccountOptions {
  mailer: Mailer;
  administratorAddresses?: readonly string[];
  now?: () => number;
  newCode?: () => string;
  hash?: (password: string) => Promise<string>;
  verify?: (password: string, stored: string) => Promise<boolean>;
}

const ADDRESS_TRACK = 'address';
const SOURCE_TRACK = 'source';
const MEMBER_ROLE: AccountRole = 'member';
const ADMIN_ROLE: AccountRole = 'admin';

function codeHash(address: string, code: string): Buffer {
  return createHash('sha256').update(`${address}:${code}`).digest();
}

function sixDigits(): string {
  return String(randomInt(0, 10 ** VERIFY_CODE_LENGTH)).padStart(VERIFY_CODE_LENGTH, '0');
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`select name from pragma_table_info('${table}')`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

export function openAccounts(db: DatabaseSync, options: AccountOptions): Accounts {
  const { mailer } = options;
  const now = options.now ?? Date.now;
  const newCode = options.newCode ?? sixDigits;
  const hash = options.hash ?? hashPassword;
  const verify = options.verify ?? verifyPassword;
  const administrators = new Set(options.administratorAddresses ?? []);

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
           create index if not exists send_audit_lookup on send_audit (track, key, sent_at);
           create table if not exists login_attempt (
             address text primary key,
             failures integer not null,
             first_at integer not null,
             last_at integer not null
           );
           create table if not exists account_audit (
             at integer not null,
             actor text not null,
             action text not null,
             target text not null
           );`);

  if (!hasColumn(db, 'account', 'password_hash')) {
    db.exec('alter table account add column password_hash text');
  }
  if (!hasColumn(db, 'account', 'role')) {
    db.exec(`alter table account add column role text not null default '${MEMBER_ROLE}'`);
  }
  if (!hasColumn(db, 'account', 'display_name')) {
    db.exec('alter table account add column display_name text');
  }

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
  const readAccount = db.prepare(
    'select verified_at, password_hash, role, display_name from account where address = ?',
  );
  const updateNickname = db.prepare('update account set display_name = ? where address = ?');
  // 1 個名字同時只屬於 1 個帳號，所以登記前要問過：比對忽略大小寫（`lower` 只對 ASCII 有意義，
  // 中文名字本來就是逐字比對）。空白與隱形字元在到這裡之前已由 parseNickname 收攏，
  // 「小明 」與「小明」不會是 2 個名字。
  const holderOfNickname = db.prepare(`select address from account
                                        where address <> ?
                                          and display_name is not null
                                          and lower(display_name) = lower(?)
                                        limit 1`);
  const writePassword = db.prepare('update account set password_hash = ? where address = ?');
  const dropPassword = db.prepare('update account set password_hash = null where address = ?');
  const promoteAdmin = db.prepare(`update account set role = ? where address = ?`);
  const insertAudit = db.prepare('insert into send_audit (track, key, sent_at) values (?, ?, ?)');
  const insertAccountAudit = db.prepare('insert into account_audit (at, actor, action, target) values (?, ?, ?, ?)');
  const lastSent = db.prepare('select max(sent_at) as latest from send_audit where track = ? and key = ?');
  const countSent = db.prepare('select count(*) as total from send_audit where track = ? and key = ? and sent_at > ?');
  const readAttempt = db.prepare('select failures, first_at from login_attempt where address = ?');
  const openAttempt = db.prepare(`insert into login_attempt (address, failures, first_at, last_at)
                                  values (?, 1, ?, ?)
                                  on conflict(address) do update set
                                    failures = failures + 1,
                                    last_at = excluded.last_at`);
  const resetWindow = db.prepare('delete from login_attempt where address = ?');

  let burnedHash: Promise<string> | null = null;

  function burnHash(): Promise<string> {
    if (burnedHash === null) {
      burnedHash = hash('a password that exists only to spend the same time as a real check');
    }
    return burnedHash;
  }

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

  function readRow(address: string): {
    verified_at: number | null;
    password_hash: string | null;
    role: string;
    display_name: string | null;
  } | undefined {
    return readAccount.get(address) as
      | { verified_at: number | null; password_hash: string | null; role: string; display_name: string | null }
      | undefined;
  }

  function lockoutMsLeft(stamp: number, firstAt: number): number {
    return firstAt + LOGIN_WINDOW_MS - stamp;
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
      if (administrators.has(address)) {
        promoteAdmin.run(ADMIN_ROLE, address);
        insertAccountAudit.run(stamp, 'startup', 'grant_admin', address);
      }
      return { ok: true, verifiedAt };
    },

    verifiedAt(address) {
      const row = readVerified.get(address) as { verified_at: number | null } | undefined;
      return row?.verified_at === null || row?.verified_at === undefined ? null : Number(row.verified_at);
    },

    view(address) {
      const row = readRow(address);
      if (row === undefined || row.verified_at === null) {
        return null;
      }
      return {
        verifiedAt: Number(row.verified_at),
        role: row.role === ADMIN_ROLE ? ADMIN_ROLE : MEMBER_ROLE,
        hasPassword: row.password_hash !== null,
        displayName: typeof row.display_name === 'string' && row.display_name.length > 0 ? row.display_name : null,
      };
    },

    async login(address, password) {
      const stamp = now();
      const attempt = readAttempt.get(address) as { failures: number; first_at: number } | undefined;
      if (
        attempt !== undefined
        && Number(attempt.failures) >= LOGIN_MAX_FAILURES
        && stamp - Number(attempt.first_at) < LOGIN_WINDOW_MS
      ) {
        return { ok: false, reason: 'rate_limited', retryAfterMs: lockoutMsLeft(stamp, Number(attempt.first_at)) };
      }

      const row = readRow(address);
      const stored = row?.password_hash ?? null;
      const matched = stored !== null && (await verify(password, stored));
      if (stored === null) {
        await burnHash();
      }

      if (!matched || row === undefined || row.verified_at === null) {
        openAttempt.run(address, stamp, stamp);
        return { ok: false, reason: 'invalid_credentials' };
      }

      resetWindow.run(address);
      return {
        ok: true,
        verifiedAt: Number(row.verified_at),
        role: row.role === ADMIN_ROLE ? ADMIN_ROLE : MEMBER_ROLE,
      };
    },

    async matchesPassword(address, password) {
      const stored = readRow(address)?.password_hash ?? null;
      if (stored === null) {
        await burnHash();
        return false;
      }
      return verify(password, stored);
    },

    async setPassword(address, password) {
      const row = readRow(address);
      if (row === undefined || row.verified_at === null) {
        return { ok: false, reason: 'invalid_credentials' };
      }
      const hadPassword = row.password_hash !== null;
      writePassword.run(await hash(password), address);
      insertAccountAudit.run(now(), address, hadPassword ? 'password_changed' : 'password_set', address);
      return { ok: true };
    },

    setNickname(address, name) {
      const row = readRow(address);
      if (row === undefined) {
        return 'missing';
      }
      if (row.display_name === name) {
        // 存的內容跟已經存的一模 1 樣：這沒有要向任何人申請的東西，也不能被講成「搶名字失敗」。
        return 'saved';
      }
      // 檢查與寫入之間沒有 await，同 1 個處理序裡不會插進另 1 個改名請求，所以「先問再寫」在這台
      // 伺服端是原子的。真正會打破它的是 2 個處理序共用同 1 個資料庫檔案，而那個情境本來就不支援；
      // 要支援時補的是 1 張唯一索引，而不是在這裡加鎖。
      if (holderOfNickname.get(address, name) !== undefined) {
        return 'taken';
      }
      updateNickname.run(name, address);
      return 'saved';
    },

    clearPassword(address) {
      const changed = Number(dropPassword.run(address).changes) > 0;
      if (changed) {
        resetWindow.run(address);
      }
      return changed;
    },

    isAdministrator(address) {
      return readRow(address)?.role === ADMIN_ROLE;
    },

    recordAdminAction(actor, action, target) {
      insertAccountAudit.run(now(), actor, action, target);
    },
  };
}
