import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import { MAX_FRAME_BYTES, MAX_HTTP_BODY_BYTES, SERVER_PING_INTERVAL_MS, WS_PATH } from '../shared/protocol';
import { parseVerifyConfirm, parseVerifyRequest } from '../shared/validate';
import { openDatabase } from './database';
import { openAccounts } from './accounts';
import { readMailer } from './mailer';
import { createHub, CLOSE_POLICY_VIOLATION } from './hub';
import { openSqliteHistory } from './sqlite-history';

const VERIFY_REQUEST_PATH = '/verify/request';
const VERIFY_CONFIRM_PATH = '/verify/confirm';

const CLOSE_UNSUPPORTED_DATA = 1003;
const FORCE_EXIT_DELAY_MS = 5_000;

const DEFAULT_PORT = 4000;
const IN_MEMORY_LABEL = ':memory:';
const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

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
const DB_PATH = readDbPath();
const db = openDatabase(DB_PATH);
const history = openSqliteHistory(db);
const accounts = openAccounts(db, { mailer: readMailer(process.env) });
const hub = createHub({ epoch: history.epoch, history });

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

async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const target = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

  if (target.pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      epoch: hub.epoch,
      members: hub.onlineCount(),
      historySize: hub.history.size(),
    });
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
    sendJson(res, 200, { verified: true });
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

  wss.handleUpgrade(req, socket as Duplex, head, (client) => {
    const clientState = hub.add(client);
    console.log(`[ws] 升級成功（來源 ${originLabel}），目前 ${wss.clients.size} 條連線`);

    client.on('pong', () => hub.markAlive(clientState));
    client.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        client.close(CLOSE_UNSUPPORTED_DATA, '只接受文字框架');
        return;
      }
      hub.ingest(clientState, toText(data));
    });
    client.on('error', (error: Error) => {
      console.log(`[ws] 連線錯誤：${error.message}`);
      client.terminate();
    });
    client.on('close', () => {
      hub.drop(clientState);
      console.log(`[ws] 連線結束，剩餘 ${wss.clients.size} 條`);
    });
  });
});

const heartbeat = setInterval(() => hub.sweep(), SERVER_PING_INTERVAL_MS);
heartbeat.unref();

function shutdown(signal: string): void {
  console.log(`[ws] 收到 ${signal}，通知客戶端後關閉`);
  clearInterval(heartbeat);
  hub.shutdown();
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
  console.log(`[ws] epoch ${hub.epoch}，允許來源 ${[...ALLOWED_ORIGINS].join('、')}`);
  console.log(`[ws] 歷史存放於 ${DB_PATH === IN_MEMORY_LABEL ? '記憶體（重啟即清空）' : DB_PATH}`);
});
