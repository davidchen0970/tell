import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import {
  ACCOUNT_ADMIN_RESET_PATH,
  ACCOUNT_LOGIN_PATH,
  ACCOUNT_NICKNAME_PATH,
  ACCOUNT_PASSWORD_PATH,
  ACCOUNT_SESSION_REVOKE_PATH,
  ACCOUNT_SESSIONS_PATH,
  DEV_SAME_MACHINE_ORIGINS,
  MAX_FRAME_BYTES,
  MAX_HTTP_BODY_BYTES,
  REJECT_LABEL,
  ROOM_CREATE_PATH,
  ROOM_DEACTIVATE_PATH,
  ROOM_INVITE_PATH,
  ROOM_LEAVE_PATH,
  ROOM_PATHS,
  ROOM_QUERY_PARAM,
  ROOM_REACTIVATE_PATH,
  ROOM_RENAME_PATH,
  ROOM_UNINVITE_PATH,
  ROOMS_PATH,
  SESSION_TTL_MS,
  SERVER_PING_INTERVAL_MS,
  SYSTEM_ROOM_HANDLE,
  SYSTEM_ROOM_NAME,
  VERIFY_CONFIRM_PATH,
  VERIFY_REQUEST_PATH,
  VERIFY_SESSION_PATH,
  WS_PATH,
} from '../shared/protocol';
import type { AccountRole, RejectCode, RoomFailure } from '../shared/protocol';
import type { CreateReason, OwnerReason } from './rooms';
import {
  parseAdminReset,
  parseLogin,
  parseNicknameSet,
  parsePasswordSet,
  parseRoomCreate,
  parseRoomHandle,
  parseRoomInvite,
  parseRoomRename,
  parseSessionRevoke,
  parseVerifyConfirm,
  parseVerifyRequest,
} from '../shared/validate';
import { openDatabase } from './database';
import { openAccounts } from './accounts';
import { openSessions } from './sessions';
import { expireSessionCookie, issueSessionCookie, readSessionCookie } from './cookies';
import { readMailer } from './mailer';
import { CLOSE_POLICY_VIOLATION } from './hub';
import { openRoomHubs } from './room-hubs';
import { migrateHistoryToRooms, openHistoryRegistry } from './sqlite-history';
import { openMemberRefs } from './member-refs';
import { openRooms } from './rooms';

const CLOSE_UNSUPPORTED_DATA = 1003;
const CLOSE_INTERNAL_ERROR = 1011;
const FORCE_EXIT_DELAY_MS = 5_000;

const DEFAULT_PORT = 4000;
const IN_MEMORY_LABEL = ':memory:';
const DEFAULT_ALLOWED_ORIGINS = DEV_SAME_MACHINE_ORIGINS;

function readPort(): number {
  const raw = Number(process.env.PORT ?? DEFAULT_PORT);
  return Number.isSafeInteger(raw) && raw > 0 && raw < 65_536 ? raw : DEFAULT_PORT;
}

function readAllowedOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS;
  if (raw === undefined || raw.trim().length === 0) {
    return new Set(DEFAULT_ALLOWED_ORIGINS);
  }
  return new Set(
    raw
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );
}

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);

function readCookieSecure(): boolean {
  return TRUTHY.has((process.env.SESSION_SECURE_COOKIE ?? '').trim().toLowerCase());
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readDbPath(): string {
  const raw = process.env.DB_PATH?.trim();
  if (raw === undefined || raw.length === 0) {
    return resolve(REPO_ROOT, 'server/data/tell.db');
  }
  return raw === IN_MEMORY_LABEL ? raw : resolve(REPO_ROOT, raw);
}

function toText(data: RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  return Buffer.from(data).toString('utf8');
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.write(`HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

const PORT = readPort();
const ALLOWED_ORIGINS = readAllowedOrigins();
function readAdministratorAddresses(): string[] {
  const raw = process.env.ADMIN_ADDRESSES;
  if (raw === undefined) {
    return [];
  }
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

const ADMIN_ADDRESSES = readAdministratorAddresses();
const DB_PATH = readDbPath();
const db = openDatabase(DB_PATH);
const migration = migrateHistoryToRooms(db, { databasePath: DB_PATH });
const rooms = openRooms(db);
rooms.ensureSystem(SYSTEM_ROOM_HANDLE, SYSTEM_ROOM_NAME);
const histories = openHistoryRegistry(db);
const memberRefs = openMemberRefs(db, {
  onError: (room, error) => logFailure(`記錄房間 ${room} 的成員參照`, error),
});
const roomHubs = openRoomHubs({
  histories,
  refs: memberRefs,
  nameOf: (handle) => rooms.find(handle)?.name ?? null,
});

function admit(handle: string, address: string | null): { ok: true } | { ok: false; reason: RejectCode } {
  const room = rooms.find(handle, true);
  if (room === null) {
    return { ok: false, reason: 'room_not_found' };
  }
  if (!room.active) {
    return { ok: false, reason: 'room_deactivated' };
  }
  if (address === null) {
    return { ok: false, reason: 'sign_in_required' };
  }
  if (accounts.view(address)?.hasPassword !== true) {
    return { ok: false, reason: 'password_required' };
  }
  const outcome = rooms.canJoin(handle, address);
  if (outcome.ok) {
    guarded(`記錄到訪（房間 ${handle}）`, () => rooms.join(handle, address));
    return { ok: true };
  }
  const reason: RejectCode = outcome.reason === 'not_invited'
    ? 'not_invited'
    : outcome.reason === 'room_full'
      ? 'room_full'
      : outcome.reason === 'deactivated'
        ? 'room_deactivated'
        : 'room_not_found';
  return { ok: false, reason };
}
const accounts = openAccounts(db, {
  mailer: readMailer(process.env),
  administratorAddresses: ADMIN_ADDRESSES,
});
const sessions = openSessions(db);
const COOKIE_OPTIONS = { secure: readCookieSecure() };

function guarded(where: string, action: () => void): void {
  try {
    action();
  } catch (error) {
    logFailure(where, error);
  }
}

function guardedValue<T>(where: string, action: () => T): T | null {
  try {
    return action();
  } catch (error) {
    logFailure(where, error);
    return null;
  }
}

function logFailure(where: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  console.log(`[ws] ${where} 失敗，已略過這 1 步：${detail}`);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return typeof origin !== 'string' || ALLOWED_ORIGINS.has(origin);
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolveBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_HTTP_BODY_BYTES) {
        resolveBody(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolveBody(null));
  });
}

function handleSession(req: IncomingMessage, res: ServerResponse): void {
  if (!originAllowed(req)) {
    sendJson(res, 403, { verified: false, reason: 'invalid_request' });
    return;
  }
  const token = readSessionCookie(req.headers.cookie);
  if (req.method === 'GET') {
    sendJson(res, 200, sessionView(token));
    return;
  }
  if (req.method === 'DELETE') {
    if (token !== null) {
      sessions.revoke(token);
    }
    res.writeHead(204, { 'set-cookie': expireSessionCookie(COOKIE_OPTIONS) }).end();
    return;
  }
  sendJson(res, 403, { verified: false, reason: 'invalid_request' });
}

function sessionView(token: string | null): {
  verified: boolean;
  passwordSet?: boolean;
  role?: AccountRole;
  nickname?: string | null;
} {
  const record = token === null ? null : sessions.resolve(token);
  if (record === null) {
    return { verified: false };
  }
  const view = accounts.view(record.address);
  return {
    verified: true,
    passwordSet: view?.hasPassword === true,
    role: view?.role ?? 'member',
    nickname: view?.displayName ?? null,
  };
}

async function handleAccount(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (req.method !== 'POST' && !(pathname === ACCOUNT_SESSIONS_PATH && req.method === 'GET')) {
    return false;
  }
  if (!originAllowed(req)) {
    sendJson(res, 403, { verified: false, reason: 'invalid_request' });
    return true;
  }
  const body = await readBody(req);
  if (body === null) {
    sendJson(res, 400, { verified: false, reason: 'invalid_request' });
    return true;
  }
  const token = readSessionCookie(req.headers.cookie);
  const record = token === null ? null : sessions.resolve(token);

  if (pathname === ACCOUNT_LOGIN_PATH) {
    const parsed = parseLogin(body);
    if (!parsed.ok) {
      sendJson(res, 400, { verified: false, reason: parsed.reason });
      return true;
    }
    const outcome = await accounts.login(parsed.value.address, parsed.value.password);
    if (!outcome.ok) {
      if (outcome.reason === 'rate_limited') {
        sendJson(res, 429, {
          verified: false,
          reason: 'rate_limited',
          retryAfterMs: outcome.retryAfterMs ?? 0,
        });
        return true;
      }
      sendJson(res, 403, { verified: false, reason: 'invalid_credentials' });
      return true;
    }
    const issued = sessions.issue(parsed.value.address);
    res.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': issueSessionCookie(issued, SESSION_TTL_MS / 1000, COOKIE_OPTIONS),
    });
    res.end(JSON.stringify({ verified: true, passwordSet: true, role: outcome.role }));
    return true;
  }

  if (pathname === ACCOUNT_NICKNAME_PATH) {
    if (record === null || accounts.view(record.address) === null) {
      sendJson(res, 403, { verified: false, reason: 'forbidden' });
      return true;
    }
    const parsed = parseNicknameSet(body);
    if (!parsed.ok) {
      sendJson(res, 400, { verified: false, reason: parsed.reason });
      return true;
    }
    const outcome = accounts.setNickname(record.address, parsed.value.name);
    if (outcome === 'taken') {
      // 名字是登記制：被別的帳號拿走時要老實回 409。改動之前這裡對任何人都回 200，於是「改名成功」
      // 和「你的名字被別人覆蓋了」在畫面上是同 1 件事。
      sendJson(res, 409, { verified: true, reason: 'name_taken' });
      return true;
    }
    if (outcome === 'missing') {
      sendJson(res, 403, { verified: false, reason: 'forbidden' });
      return true;
    }
    sendJson(res, 200, { nickname: parsed.value.name });
    return true;
  }

  if (pathname === ACCOUNT_PASSWORD_PATH) {
    if (record === null || token === null) {
      sendJson(res, 403, { verified: false, reason: 'forbidden' });
      return true;
    }
    const parsed = parsePasswordSet(body);
    if (!parsed.ok) {
      sendJson(res, 400, { verified: false, reason: parsed.reason });
      return true;
    }
    const view = accounts.view(record.address);
    if (view === null) {
      sendJson(res, 403, { verified: false, reason: 'forbidden' });
      return true;
    }
    if (view.hasPassword) {
      const current = parsed.value.currentPassword;
      if (current === null || !(await accounts.matchesPassword(record.address, current))) {
        sendJson(res, 403, { verified: false, reason: 'invalid_credentials' });
        return true;
      }
    }
    const set = await accounts.setPassword(record.address, parsed.value.newPassword);
    if (!set.ok) {
      sendJson(res, 403, { verified: false, reason: set.reason });
      return true;
    }
    const others = sessions.revokeOthers(record.address, token);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ verified: true, passwordSet: true, revokedSessions: others }));
    return true;
  }

  if (pathname === ACCOUNT_SESSIONS_PATH && req.method === 'GET') {
    if (record === null || token === null) {
      sendJson(res, 403, { verified: false, reason: 'forbidden' });
      return true;
    }
    sendJson(res, 200, {
      sessions: sessions.list(record.address, token).map((entry) => ({
        handle: entry.handle,
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt,
        current: entry.current,
      })),
    });
    return true;
  }

  if (pathname === ACCOUNT_SESSION_REVOKE_PATH) {
    if (record === null || token === null) {
      sendJson(res, 403, { verified: false, reason: 'forbidden' });
      return true;
    }
    const parsed = parseSessionRevoke(body);
    if (!parsed.ok) {
      sendJson(res, 400, { verified: false, reason: parsed.reason });
      return true;
    }
    const wasCurrent = sessions
      .list(record.address, token)
      .some((entry) => entry.handle === parsed.value.handle && entry.current);
    const revoked = sessions.revokeHandle(record.address, parsed.value.handle);
    sendJson(res, 200, { revoked, current: revoked && wasCurrent });
    return true;
  }

  if (pathname === ACCOUNT_ADMIN_RESET_PATH) {
    if (record === null || !accounts.isAdministrator(record.address)) {
      sendJson(res, 403, { verified: false, reason: 'forbidden' });
      return true;
    }
    const parsed = parseAdminReset(body);
    if (!parsed.ok) {
      sendJson(res, 400, { verified: false, reason: parsed.reason });
      return true;
    }
    const cleared = accounts.clearPassword(parsed.value.address);
    const revoked = sessions.revokeAll(parsed.value.address);
    accounts.recordAdminAction(record.address, 'password_reset', parsed.value.address);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ cleared, revoked }));
    return true;
  }

  return false;
}

type StoreReason = CreateReason | OwnerReason;

function roomFailure(reason: StoreReason): RoomFailure {
  if (reason === 'not_found') {
    return 'room_not_found';
  }
  return reason === 'deactivated' ? 'room_deactivated' : reason;
}

function refusalStatus(reason: RoomFailure): number {
  if (reason === 'room_not_found') {
    return 404;
  }
  return reason === 'not_owner' ? 403 : 400;
}

function roomView(handle: string, address: string) {
  const room = rooms.find(handle, true);
  if (room === null) {
    return null;
  }
  const membership = rooms.membership(handle, address);
  const isOwner = room.ownerAddress === address;
  return {
    handle: room.handle,
    name: room.name,
    visibility: room.visibility,
    active: room.active,
    members: room.members,
    createdAt: room.createdAt,
    mine: membership !== null,
    role: membership?.role ?? null,
    pendingInvites: isOwner ? rooms.pendingInvites(handle) : undefined,
  };
}

async function handleRooms(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (!(ROOM_PATHS as string[]).includes(pathname)) {
    return false;
  }
  const wantsList = pathname === ROOMS_PATH;
  if (req.method !== (wantsList ? 'GET' : 'POST')) {
    sendJson(res, 403, { ok: false, reason: 'invalid_request' });
    return true;
  }
  if (!originAllowed(req)) {
    sendJson(res, 403, { ok: false, reason: 'invalid_request' });
    return true;
  }
  const token = readSessionCookie(req.headers.cookie);
  const record = token === null ? null : sessions.resolve(token);
  if (record === null) {
    sendJson(res, 403, { ok: false, reason: 'forbidden' });
    return true;
  }
  const address = record.address;
  if (accounts.view(address)?.hasPassword !== true) {
    sendJson(res, 403, { ok: false, reason: 'password_required' });
    return true;
  }

  if (wantsList) {
    sendJson(res, 200, {
      public: rooms.listPublic().map((room) => ({
        handle: room.handle,
        name: room.name,
        visibility: room.visibility,
        members: room.members,
        mine: rooms.membership(room.handle, address) !== null,
      })),
      mine: rooms.listMine(address).map((room) => roomView(room.handle, address)),
    });
    return true;
  }

  const body = await readBody(req);
  if (body === null) {
    sendJson(res, 400, { ok: false, reason: 'invalid_request' });
    return true;
  }

  if (pathname === ROOM_CREATE_PATH) {
    const parsed = parseRoomCreate(body);
    if (!parsed.ok) {
      sendJson(res, 400, { ok: false, reason: parsed.reason });
      return true;
    }
    const made = rooms.create(address, parsed.value.name, parsed.value.visibility);
    if (!made.ok) {
      sendJson(res, refusalStatus(roomFailure(made.reason)), { ok: false, reason: roomFailure(made.reason) });
      return true;
    }
    sendJson(res, 200, { room: roomView(made.room.handle, address) });
    return true;
  }

  const named = pathname === ROOM_RENAME_PATH ? parseRoomRename(body) : null;
  const parsedHandle = named ?? parseRoomHandle(body);
  if (!parsedHandle.ok) {
    sendJson(res, 400, { ok: false, reason: parsedHandle.reason });
    return true;
  }
  const handle = parsedHandle.value.handle;
  if (rooms.find(handle, true) === null) {
    sendJson(res, 404, { ok: false, reason: 'room_not_found' });
    return true;
  }

  if (pathname === ROOM_LEAVE_PATH) {
    const membership = rooms.membership(handle, address);
    if (membership?.role === 'owner') {
      sendJson(res, 400, { ok: false, reason: 'owner_cannot_leave' });
      return true;
    }
    sendJson(res, 200, { left: rooms.leave(handle, address) });
    return true;
  }

  if (pathname === ROOM_DEACTIVATE_PATH) {
    const done = rooms.deactivate(address, handle);
    if (!done.ok) {
      const failure = roomFailure(done.reason);
      sendJson(res, refusalStatus(failure), { ok: false, reason: failure });
      return true;
    }
    sendJson(res, 200, { evicted: roomHubs.closeRoom(handle, 'room_deactivated'), room: roomView(handle, address) });
    return true;
  }

  if (pathname === ROOM_REACTIVATE_PATH) {
    const done = rooms.reactivate(address, handle);
    if (!done.ok) {
      const failure = roomFailure(done.reason);
      sendJson(res, refusalStatus(failure), { ok: false, reason: failure });
      return true;
    }
    sendJson(res, 200, { room: roomView(handle, address) });
    return true;
  }

  if (pathname === ROOM_RENAME_PATH) {
    if (named === null || !named.ok) {
      sendJson(res, 400, { ok: false, reason: 'invalid_request' });
      return true;
    }
    const done = rooms.rename(address, handle, named.value.name);
    if (!done.ok) {
      const failure = roomFailure(done.reason);
      sendJson(res, refusalStatus(failure), { ok: false, reason: failure });
      return true;
    }
    sendJson(res, 200, { room: roomView(handle, address) });
    return true;
  }

  const parsedInvite = parseRoomInvite(body);
  if (!parsedInvite.ok) {
    sendJson(res, 400, { ok: false, reason: parsedInvite.reason });
    return true;
  }
  const invited = pathname === ROOM_INVITE_PATH
    ? rooms.invite(address, handle, parsedInvite.value.address)
    : rooms.uninvite(address, handle, parsedInvite.value.address);
  if (!invited.ok) {
      const failure = roomFailure(invited.reason);
    sendJson(res, refusalStatus(failure), { ok: false, reason: failure });
    return true;
  }
  sendJson(res, 200, { pending: rooms.pendingInvites(handle) });
  return true;
}

function readRequestedRoom(target: URL): string {
  const handle = target.searchParams.get(ROOM_QUERY_PARAM);
  return handle === null || handle.length === 0 ? SYSTEM_ROOM_HANDLE : handle;
}

async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const target = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

  if (target.pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      epoch: roomHubs.epochOf(SYSTEM_ROOM_HANDLE),
      members: roomHubs.totalMembers(),
      connections: roomHubs.totalConnections(),
      historySize: roomHubs.opened().reduce(
        (total, handle) => total + roomHubs.forRoom(handle).history.size(),
        0,
      ),
      rooms: roomHubs.opened().length,
    });
    return;
  }

  if (target.pathname === VERIFY_SESSION_PATH) {
    handleSession(req, res);
    return;
  }

  if (await handleRooms(req, res, target.pathname)) {
    return;
  }

  if (
    target.pathname === ACCOUNT_LOGIN_PATH
    || target.pathname === ACCOUNT_PASSWORD_PATH
    || target.pathname === ACCOUNT_ADMIN_RESET_PATH
    || target.pathname === ACCOUNT_SESSIONS_PATH
    || target.pathname === ACCOUNT_SESSION_REVOKE_PATH
    || target.pathname === ACCOUNT_NICKNAME_PATH
  ) {
    if (!(await handleAccount(req, res, target.pathname))) {
      sendJson(res, 403, { verified: false, reason: 'invalid_request' });
    }
    return;
  }

  const isRequest = target.pathname === VERIFY_REQUEST_PATH;
  const isConfirm = target.pathname === VERIFY_CONFIRM_PATH;
  if (!isRequest && !isConfirm) {
    res.writeHead(404).end();
    return;
  }
  if (req.method !== 'POST' || !originAllowed(req)) {
    sendJson(res, 403, { verified: false, reason: 'invalid_request' });
    return;
  }

  const body = await readBody(req);
  if (body === null) {
    sendJson(res, 400, { verified: false, reason: 'invalid_request' });
    return;
  }

  if (isConfirm) {
    const parsed = parseVerifyConfirm(body);
    if (!parsed.ok) {
      sendJson(res, 400, { verified: false, reason: parsed.reason });
      return;
    }
    const outcome = accounts.confirm(parsed.value.address, parsed.value.code);
    if (!outcome.ok) {
      sendJson(res, 403, { verified: false, reason: outcome.reason ?? 'invalid_code' });
      return;
    }
    const token = sessions.issue(parsed.value.address);
    res.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': issueSessionCookie(token, SESSION_TTL_MS / 1000, COOKIE_OPTIONS),
    });
    res.end(JSON.stringify({
      verified: true,
      passwordRequired: accounts.view(parsed.value.address)?.hasPassword !== true,
    }));
    return;
  }

  const parsed = parseVerifyRequest(body);
  if (!parsed.ok) {
    sendJson(res, 400, { reason: parsed.reason });
    return;
  }
  const outcome = accounts.request(parsed.value.address, req.socket.remoteAddress ?? 'unknown');
  if (!outcome.ok) {
    sendJson(res, 429, { reason: outcome.reason ?? 'rate_limited', retryAfterMs: outcome.retryAfterMs ?? 0 });
    return;
  }
  res.writeHead(202).end();
}

const httpServer = createServer((req, res) => {
  handleHttp(req, res).catch(() => {
    if (!res.headersSent) {
      sendJson(res, 500, { verified: false, reason: 'invalid_request' });
    } else {
      res.end();
    }
  });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

httpServer.on('upgrade', (req, socket, head) => {
  const origin = req.headers.origin;
  const originLabel = typeof origin === 'string' ? JSON.stringify(origin) : '（未提供）';

  if (typeof origin === 'string' && !ALLOWED_ORIGINS.has(origin)) {
    console.log(`[ws] 拒絕來源 ${originLabel}`);
    rejectUpgrade(socket, 403, 'Forbidden Origin');
    return;
  }

  const target = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
  if (target.pathname !== WS_PATH) {
    rejectUpgrade(socket, 404, 'Not Found');
    return;
  }

  const requestedRoom = readRequestedRoom(target);

  wss.handleUpgrade(req, socket as Duplex, head, (client) => {
    const token = readSessionCookie(req.headers.cookie);
    const record = token === null ? null : sessions.resolve(token);
    const address = record?.address ?? null;
    const admission = guardedValue(`准入判斷（房間 ${requestedRoom}）`, () => admit(requestedRoom, address));
    if (admission === null) {
      console.log(`[ws] 無法完成准入判斷（房間 ${requestedRoom}），關閉這條連線`);
      client.close(CLOSE_INTERNAL_ERROR, 'server_error');
      return;
    }
    if (!admission.ok) {
      console.log(`[ws] 拒絕進入 ${requestedRoom}：${admission.reason}（來源 ${originLabel}）`);
      client.send(JSON.stringify({
        type: 'error',
        code: admission.reason,
        message: REJECT_LABEL[admission.reason],
      }));
      client.close(CLOSE_POLICY_VIOLATION, admission.reason);
      return;
    }
    const hub = roomHubs.forRoom(requestedRoom);
    const displayName = address === null ? null : accounts.view(address)?.displayName ?? null;
    const clientState = hub.add(client, address === null
      ? undefined
      : { address, ...(displayName === null ? {} : { displayName }) });
    if (record !== null) {
      console.log(`[ws] 以已驗證的身分進入（來源 ${originLabel}）`);
    }
    console.log(`[ws] 升級成功（來源 ${originLabel}），目前 ${wss.clients.size} 條連線`);

    client.on('pong', () => guarded(`標記存活（房間 ${requestedRoom}）`, () => hub.markAlive(clientState)));
    client.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        client.close(CLOSE_UNSUPPORTED_DATA, '只接受文字框架');
        return;
      }
      guarded(`處理訊息（房間 ${requestedRoom}）`, () => hub.ingest(clientState, toText(data)));
    });
    client.on('error', (error: Error) => {
      console.log(`[ws] 連線錯誤：${error.message}`);
      client.terminate();
    });
    client.on('close', () => {
      guarded(`收掉連線（房間 ${requestedRoom}）`, () => hub.drop(clientState));
      console.log(`[ws] 連線結束，剩餘 ${wss.clients.size} 條`);
    });
  });
});

const heartbeat = setInterval(() => guarded('心跳掃描所有房間', () => roomHubs.sweepAll()), SERVER_PING_INTERVAL_MS);
heartbeat.unref();

function shutdown(signal: string): void {
  console.log(`[ws] 收到 ${signal}，通知客戶端後關閉`);
  clearInterval(heartbeat);
  roomHubs.shutdownAll();
  wss.close(() => {
    httpServer.close(() => {
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(1), FORCE_EXIT_DELAY_MS).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

httpServer.listen(PORT, '127.0.0.1', () => {
  console.log(`[ws] 即時伺服器於 http://127.0.0.1:${String(PORT)}${WS_PATH}`);
  console.log(`[ws] epoch ${roomHubs.epochOf(SYSTEM_ROOM_HANDLE)}，允許來源 ${[...ALLOWED_ORIGINS].join('、')}`);
  if (ADMIN_ADDRESSES.length > 0) {
    console.log(`[ws] 啟動指定的管理者地址 ${String(ADMIN_ADDRESSES.length)} 個`);
  }
  console.log(`[ws] 歷史存放於 ${DB_PATH === IN_MEMORY_LABEL ? '記憶體（重啟即清空）' : DB_PATH}`);
  if (migration.needed) {
    console.log(`[ws] 歷史表已重建為每房間 1 條序號，原本 ${String(migration.exportedRows)} 則`);
    console.log(migration.backupFile === null
      ? `[ws] 舊紀錄未保留：${migration.skippedReason ?? '（未說明）'}`
      : `[ws] 舊紀錄已匯出到 ${migration.backupFile}`);
  }
});
