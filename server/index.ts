import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import { EPOCH_PATTERN, MAX_FRAME_BYTES, SERVER_PING_INTERVAL_MS } from '../shared/protocol';
import { createHub, CLOSE_POLICY_VIOLATION } from './hub';

const CLOSE_UNSUPPORTED_DATA = 1003;
const FORCE_EXIT_DELAY_MS = 5_000;

const DEFAULT_PORT = 4000;
const DEFAULT_WS_PATH = '/ws';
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

function createEpoch(): string {
  const candidate = randomBytes(4).toString('hex');
  if (!EPOCH_PATTERN.test(candidate)) {
    throw new Error('產生不出合法的 epoch，隨機源行為異常。');
  }
  return candidate;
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
const WS_PATH = process.env.WS_PATH ?? DEFAULT_WS_PATH;
const ALLOWED_ORIGINS = readAllowedOrigins();
const hub = createHub({ epoch: createEpoch() });

const httpServer = createServer((req, res) => {
  if (req.url !== '/health') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      ok: true,
      epoch: hub.epoch,
      members: hub.onlineCount(),
      historySize: hub.history.size(),
    }),
  );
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
});
