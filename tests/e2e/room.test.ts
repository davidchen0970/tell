import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { DEV_HOST, DEV_PORT, WS_PATH, seqOf } from '../../shared/protocol.ts';
import { devProxy, httpTargetOf } from '../../vite.config.ts';
import { parseServerMessage } from '../../shared/validate.ts';
import type { ServerMessage, WelcomeMessage } from '../../shared/protocol.ts';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PROXY_URL = `ws://${DEV_HOST}:${String(DEV_PORT)}${WS_PATH}`;
const READY_TIMEOUT_MS = 25_000;
const REQUIRE_PROXY = process.env.TELL_E2E_REQUIRE_PROXY === '1';

function stopped(server: ManagedServer): Promise<void> {
  return new Promise((resolve) => {
    server.child.once('exit', () => {
      resolve();
    });
    server.child.kill('SIGTERM');
  });
}

function freePort(): Promise<number> {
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

class RoomClient {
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

interface ManagedServer {
  child: ChildProcess;
  logs: string[];
}

function startServer(port: number, extraEnv: Record<string, string> = {}): ManagedServer {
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

async function healthy(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

async function waitHealthy(server: ManagedServer, port: number): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    if (server.child.exitCode !== null) {
      throw new Error(
        `伺服端提前退出（code ${String(server.child.exitCode)}）：\n${server.logs.join('')}`,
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

async function answersAt(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

const proxyUpstreamUrl = (): string =>
  `${httpTargetOf(devProxy(process.env)[WS_PATH]?.target ?? '')}/health`;

async function missingProxyDependency(): Promise<string | undefined> {
  if (!(await answersAt(`http://${DEV_HOST}:${String(DEV_PORT)}/`))) {
    return `the dev server is not up on ${DEV_HOST}:${String(DEV_PORT)}`;
  }
  const upstream = proxyUpstreamUrl();
  if (!(await answersAt(upstream))) {
    return `the dev server is up, but the real-time server it proxies to is not answering ${upstream}`;
  }
  return undefined;
}

const tag = (label: string): string =>
  `${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

describe('end-to-end: 2 real connections receive one another', () => {
  let server: ManagedServer | null = null;
  let wsUrl = '';

  before(async () => {
    const port = await freePort();
    wsUrl = `ws://127.0.0.1:${String(port)}${WS_PATH}`;
    server = startServer(port);
    await waitHealthy(server, port);
  });

  after(() => {
    server?.child.kill('SIGKILL');
  });

  it('sending works in both directions, and both sides see the same message id', async () => {
    const a = new RoomClient(wsUrl);
    const b = new RoomClient(wsUrl);
    await a.hello('t_a', '甲');
    await b.hello('t_b', '乙');

    const text = tag('甲到乙');
    a.sendText('m_a1', text);

    const atB = await b.waitFor((frame) => frame.type === 'chat' && frame.entry.text === text);
    const atA = await a.waitFor((frame) => frame.type === 'chat' && frame.entry.clientMsgId === 'm_a1');
    assert.ok(atB !== null && atB.type === 'chat');
    assert.ok(atA !== null && atA.type === 'chat');
    assert.equal(atB.entry.id, atA.entry.id);
    assert.equal(atB.entry.senderName, '甲');

    const reply = tag('乙到甲');
    b.sendText('m_b1', reply);
    assert.notStrictEqual(
      await a.waitFor((frame) => frame.type === 'chat' && frame.entry.text === reply),
      null,
    );

    a.close();
    b.close();
  });

  it('the joined and left announcements go only to the other members', async () => {
    const first = new RoomClient(wsUrl);
    await first.hello('t_first', '先來者');

    const second = new RoomClient(wsUrl);
    const secondWelcome = await second.hello('t_second', '後來者');
    assert.equal(secondWelcome.members.length, 2);

    const joined = await first.waitFor(
      (frame) => frame.type === 'system' && frame.entry.text.includes('後來者'),
    );
    assert.ok(joined !== null && joined.type === 'system');
    assert.equal(joined.entry.kind, 'joined');
    assert.equal(
      second.frames.some((frame) => frame.type === 'system'),
      false,
    );

    second.close();
    const left = await first.waitFor((frame) => frame.type === 'system' && frame.entry.kind === 'left');
    assert.notStrictEqual(left, null);
    first.close();
  });

  it('after reconnecting only the part that was not received is replayed', async () => {
    const anchor = new RoomClient(wsUrl);
    const anchorWelcome = await anchor.hello('t_anchor', '常駐者');

    const flaky = new RoomClient(wsUrl);
    await flaky.hello('t_flaky', '浮動者');
    const beforeText = tag('斷線前');
    anchor.sendText('f1', beforeText);
    const seen = await flaky.waitFor((frame) => frame.type === 'chat' && frame.entry.text === beforeText);
    assert.ok(seen !== null && seen.type === 'chat');
    const knownSeq = Number(seen.entry.id.split('.')[1]);

    flaky.terminate();
    await new Promise((resolve) => setTimeout(resolve, 300));

    const duringText = tag('斷線期間');
    anchor.sendText('f2', duringText);
    await anchor.waitFor((frame) => frame.type === 'chat' && frame.entry.text === duringText);

    const back = new RoomClient(wsUrl);
    const welcome = await back.hello('t_flaky', '浮動者', {
      knownEpoch: anchorWelcome.epoch,
      knownSeq,
    });

    assert.equal(welcome.historyMode, 'delta');
    assert.deepEqual(welcome.history.map((entry) => entry.text), [duringText]);
    anchor.close();
    back.close();
  });

  it('an origin outside the allowlist is refused with 403, rather than dropped in silence', async () => {
    const evil = new RoomClient(wsUrl, 'http://evil.example');

    assert.equal(await evil.waitForRejection(), 403);
    evil.terminate();
  });

  it('a binary frame is closed with 1003', async () => {
    const client = new RoomClient(wsUrl);
    await client.hello('t_bin', '二進位');
    client.sendBinary('這不是 JSON');

    assert.equal(await client.waitForClose(), 1003);
  });

  it('past the transport frame ceiling the transport layer closes the line directly', async () => {
    const client = new RoomClient(wsUrl);
    await client.hello('t_big', '超大者');
    client.sendRaw(JSON.stringify({ type: 'chat', clientMsgId: 'big', text: 'a'.repeat(40_000) }));

    assert.equal(await client.waitForClose(), 1009);
  });

  it('flooding hits the rate limit, and the rejection brings clientMsgId back', async () => {
    const client = new RoomClient(wsUrl);
    await client.hello('t_spam', '洗版者');
    for (let index = 0; index < 40; index += 1) {
      client.sendText(`s${String(index)}`, tag('刷'));
    }

    const rejected = await client.waitFor((frame) => frame.type === 'error' && frame.code === 'rate_limited');
    assert.ok(rejected !== null && rejected.type === 'error');
    assert.notStrictEqual(rejected.clientMsgId, undefined);
    client.close();
  });

  it('one person being rate limited does not stop anyone else from sending', async () => {
    const noisy = new RoomClient(wsUrl);
    const quiet = new RoomClient(wsUrl);
    await noisy.hello('t_noisy', '吵的人');
    await quiet.hello('t_quiet', '安靜的人');
    for (let index = 0; index < 45; index += 1) {
      noisy.sendText(`n${String(index)}`, tag('刷'));
    }

    const mine = tag('我還發得出去');
    quiet.sendText('q1', mine);
    assert.notStrictEqual(
      await quiet.waitFor((frame) => frame.type === 'chat' && frame.entry.text === mine),
      null,
    );
    noisy.close();
    quiet.close();
  });

  it('the path through the Vite proxy behaves the same as connecting directly', async (t) => {
    const missing = await missingProxyDependency();
    if (missing !== undefined && REQUIRE_PROXY) {
      throw new Error(`the proxy path is required, but ${missing}`);
    }
    if (missing !== undefined) {
      t.skip(`${missing}, so the proxy path was not exercised this round`);
      return;
    }
    const proxied = new RoomClient(PROXY_URL);
    const welcome = await proxied.hello('t_proxy', '代理者');
    assert.equal(welcome.self.name, '代理者');

    const text = tag('經代理');
    proxied.sendText('p1', text);
    const echoed = await proxied.waitFor(
      (frame) => frame.type === 'chat' && frame.entry.text === text,
    );
    assert.notStrictEqual(echoed, null);
    proxied.close();
  });
});

describe('end-to-end: graceful close', () => {
  it('the client is told the reason before closing, and the line then comes down with 1001', async () => {
    const port = await freePort();
    const server = startServer(port);
    try {
      await waitHealthy(server, port);

      const client = new RoomClient(`ws://127.0.0.1:${String(port)}${WS_PATH}`);
      await client.hello('t_bye', '留守者');

      server.child.kill('SIGTERM');

      const notice = await client.waitFor(
        (frame) => frame.type === 'error' && frame.code === 'server_closing',
      );
      assert.ok(notice !== null && notice.type === 'error');
      assert.ok(notice.message.length > 0);
      assert.equal(await client.waitForClose(), 1001);
    } finally {
      server.child.kill('SIGKILL');
    }
  });
});

describe('end-to-end: restarting with a database attached', () => {
  it('the same epoch is reused and the sequence number keeps counting, and reconnecting replays only the gap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tell-e2e-'));
    const dbPath = join(dir, 'tell.db');
    let server: ManagedServer | null = null;

    try {
      const firstPort = await freePort();
      server = startServer(firstPort, { DB_PATH: dbPath });
      await waitHealthy(server, firstPort);

      const before = new RoomClient(`ws://127.0.0.1:${String(firstPort)}${WS_PATH}`);
      const firstWelcome = await before.hello('t_keep', '存檔者');
      const text = tag('重啟前');
      before.sendText('k1', text);
      const echoed = await before.waitFor((frame) => frame.type === 'chat');
      assert.notStrictEqual(echoed, null);
      if (echoed === null || echoed.type !== 'chat') {
        assert.fail('no broadcast arrived');
      }
      const lastSeq = seqOf(echoed.entry.id);
      before.close();
      await stopped(server);
      server = null;

      const secondPort = await freePort();
      server = startServer(secondPort, { DB_PATH: dbPath });
      await waitHealthy(server, secondPort);

      const after = new RoomClient(`ws://127.0.0.1:${String(secondPort)}${WS_PATH}`);
      const replay = await after.hello('t_other', '後來者', {
        knownEpoch: firstWelcome.epoch,
        knownSeq: lastSeq - 1,
      });
      assert.equal(replay.epoch, firstWelcome.epoch, 'a restart keeps the same lineage');
      assert.equal(replay.historyMode, 'delta', 'a cursor inside the retained range replays only the gap');
      assert.deepEqual(
        replay.history.map((entry) => entry.text),
        [text],
      );
      assert.equal(replay.history[0]?.id, echoed.entry.id, 'the same message keeps the same id across a restart');

      const nextText = tag('重啟後');
      after.sendText('k2', nextText);
      const next = await after.waitFor(
        (frame) => frame.type === 'chat' && frame.entry.text === nextText,
      );
      assert.notStrictEqual(next, null);
      if (next !== null && next.type === 'chat') {
        assert.ok(seqOf(next.entry.id) > lastSeq, 'sequence numbers keep counting up and never reset to zero');
      }
      after.close();
    } finally {
      server?.child.kill('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('end-to-end: the verification endpoints', () => {
  let server: ManagedServer | null = null;
  let base = '';

  before(async () => {
    const port = await freePort();
    server = startServer(port);
    await waitHealthy(server, port);
    base = `http://127.0.0.1:${String(port)}`;
  });

  after(() => {
    server?.child.kill('SIGKILL');
  });

  async function post(
    path: string,
    payload: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: string }> {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      headers,
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, body: await response.text() };
  }

  async function codeFromLogs(address: string, ms = 5000): Promise<string> {
    const wanted = address.toLowerCase();
    const pattern = new RegExp(`給 ${wanted} 的驗證碼是 (\\d{6})`, 'g');
    const deadline = Date.now() + ms;
    for (;;) {
      const text = (server?.logs ?? []).join('');
      let found = '';
      for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        found = match[1] ?? '';
      }
      if (found.length > 0) {
        return found;
      }
      if (Date.now() > deadline) {
        throw new Error(`no verification code for ${wanted} in the log:\n${text}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it('requesting answers 202, the verification code is written to the log, and confirming answers verified:true', async () => {
    const first = await post('/verify/request', { address: 'Reader.E2E@Corp.Example' });
    assert.equal(first.status, 202);
    assert.equal(first.body, '');

    const code = await codeFromLogs('reader.e2e@corp.example');
    const confirmed = await post('/verify/confirm', { address: 'reader.e2e@corp.example', code });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(JSON.parse(confirmed.body), { verified: true });

    const again = await post('/verify/confirm', { address: 'reader.e2e@corp.example', code });
    assert.equal(again.status, 403);
    assert.deepEqual(JSON.parse(again.body), { verified: false, reason: 'invalid_code' });
  });

  it('an unknown address and a wrong verification code get exactly the same response', async () => {
    const shape = await post('/verify/confirm', { address: 'known.shape@corp.example', code: '123456' });
    const ghost = await post('/verify/confirm', { address: 'nobody@corp.example', code: '654321' });
    assert.deepEqual(ghost, shape);
    assert.equal(shape.status, 403);
  });

  it('a malformed request answers 400, an origin outside the allowlist answers 403, and GET answers 403 as well', async () => {
    const badJson = await post('/verify/request', 'not json');
    assert.equal(badJson.status, 400);

    const badAddress = await post('/verify/request', { address: 'plain' });
    assert.equal(badAddress.status, 400);

    const wrongOrigin = await post('/verify/request', { address: 'x@corp.example' }, { origin: 'http://evil.example' });
    assert.equal(wrongOrigin.status, 403);

    const viaGet = await fetch(`${base}/verify/request`, { method: 'GET', signal: AbortSignal.timeout(5000) });
    assert.equal(viaGet.status, 403);
  });

  it('requesting the same address twice within 60 seconds answers 429', async () => {
    const payload = { address: 'twice@corp.example' };
    assert.equal((await post('/verify/request', payload)).status, 202);
    const second = await post('/verify/request', payload);
    assert.equal(second.status, 429);
    assert.deepEqual(JSON.parse(second.body).reason, 'rate_limited');
  });

  it('a verified identity never lets the address appear in any downstream frame', async () => {
    const wsUrl = `ws://${base.slice('http://'.length)}${WS_PATH}`;
    const watcher = new RoomClient(wsUrl);
    await watcher.hello('t_watch', '觀察者');

    const verifier = new RoomClient(wsUrl);
    await verifier.hello('t_verify', '驗證者');
    const requested = await post('/verify/request', { address: 'in.room@corp.example' });
    assert.equal(requested.status, 202);
    const confirmed = await post('/verify/confirm', {
      address: 'in.room@corp.example',
      code: await codeFromLogs('in.room@corp.example'),
    });
    assert.equal(confirmed.status, 200);

    verifier.sendText('v1', tag('驗證過後'));
    const echoed = await watcher.waitFor((frame) => frame.type === 'chat');
    assert.notStrictEqual(echoed, null);

    const wire = JSON.stringify([...watcher.frames]);
    assert.equal(wire.includes('@'), false, 'nothing downstream may contain an address');
    assert.equal(wire.includes('in.room'), false);

    verifier.close();
    watcher.close();
  });
});

describe('end-to-end: entering the room with a credential', () => {
  let server: ManagedServer | null = null;
  let base = '';
  let wsUrl = '';

  before(async () => {
    const port = await freePort();
    server = startServer(port);
    await waitHealthy(server, port);
    base = `http://127.0.0.1:${String(port)}`;
    wsUrl = `ws://${base.slice('http://'.length)}${WS_PATH}`;
  });

  after(() => {
    server?.child.kill('SIGKILL');
  });

  async function post(path: string, payload: unknown): Promise<Response> {
    return fetch(`${base}${path}`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
  }

  async function ask(path: string, method: string, cookie: string): Promise<Response> {
    return fetch(`${base}${path}`, {
      method,
      headers: cookie.length > 0 ? { cookie } : {},
      signal: AbortSignal.timeout(5000),
    });
  }

  async function cookieFor(address: string): Promise<string> {
    const requested = await post('/verify/request', { address });
    assert.equal(requested.status, 202);
    const code = await codeFromLog(server ?? undefined, address);
    const confirmed = await post('/verify/confirm', { address, code });
    assert.equal(confirmed.status, 200);
    const cookie = confirmed.headers.getSetCookie()[0] ?? '';
    assert.match(cookie, /^tell\.session=[A-Za-z0-9_-]{16,128}/);
    return cookie.split(';')[0] ?? '';
  }

  async function codeFromLog(target: ManagedServer | undefined, address: string): Promise<string> {
    const pattern = new RegExp(`給 ${address.toLowerCase()} 的驗證碼是 (\\d{6})`, 'g');
    const deadline = Date.now() + 5000;
    for (;;) {
      const text = (target?.logs ?? []).join('');
      let found = '';
      for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        found = match[1] ?? '';
      }
      if (found.length > 0) {
        return found;
      }
      if (Date.now() > deadline) {
        throw new Error(`no verification code for ${address} in the log:\\n${text}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async function health(): Promise<{ members: number; connections: number }> {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) });
    return (await response.json()) as { members: number; connections: number };
  }

  it('the cookie attributes the server accepts are hardcoded in the response', async () => {
    const confirmed = await post('/verify/request', { address: 'attrs@corp.example' });
    assert.equal(confirmed.status, 202);
    const code = await codeFromLog(server ?? undefined, 'attrs@corp.example');
    const response = await post('/verify/confirm', { address: 'attrs@corp.example', code });
    const cookie = (response.headers.getSetCookie()[0] ?? '').toLowerCase();

    assert.equal(response.status, 200);
    for (const attribute of ['httponly', 'samesite=strict', 'path=/', 'max-age=2592000']) {
      assert.equal(cookie.includes(attribute), true, `少了 ${attribute}：${cookie}`);
    }
    assert.equal(cookie.includes('secure'), false, 'local is http, and Secure would make the browser drop the cookie');
  });

  it('2 connections of the same account are only 1 person in the room', async () => {
    const address = 'twotabs@corp.example';
    const cookie = await cookieFor(address);
    const watcher = new RoomClient(wsUrl);
    await watcher.hello('t_watch', `旁觀者${tag('v')}`);

    const laptop = new RoomClient(wsUrl, undefined, { cookie });
    const laptopWelcome = await laptop.hello('t_laptop', `筆電${tag('v')}`);
    const phone = new RoomClient(wsUrl, undefined, { cookie });
    const phoneWelcome = await phone.hello('t_phone', '手機名字不該生效');

    assert.equal(laptopWelcome.self.id, phoneWelcome.self.id);
    assert.equal(phoneWelcome.self.name, laptopWelcome.self.name);
    const roster = phoneWelcome.members.filter((member) => member.id === laptopWelcome.self.id);
    assert.equal(roster.length, 1);
    assert.equal(roster[0]?.verified, true);
    assert.equal(watcher.frames.filter((frame) => frame.type === 'system').length, 1);

    const status = await health();
    assert.equal(status.connections, status.members + 1, '3 connections are worth 2 people');

    phone.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(watcher.frames.filter((frame) => frame.type === 'system').length, 1);

    laptop.close();
    await watcher.waitFor((frame) => frame.type === 'system' && frame.entry.kind === 'left');
    const left = watcher.frames.filter((frame) => frame.type === 'system' && frame.entry.kind === 'left');
    assert.equal(left.length, 1);

    phone.terminate();
    laptop.terminate();
    watcher.close();
  });

  it('after signing out, the same credential no longer reaches a verified identity', async () => {
    const address = 'signout@corp.example';
    const cookie = await cookieFor(address);

    const checking = await ask('/verify/session', 'GET', cookie);
    assert.equal(checking.status, 200);
    assert.deepEqual(await checking.json(), { verified: true });

    const signedOut = await ask('/verify/session', 'DELETE', cookie);
    assert.equal(signedOut.status, 204);
    assert.equal((signedOut.headers.getSetCookie()[0] ?? '').toLowerCase().includes('max-age=0'), true);

    const after = await ask('/verify/session', 'GET', cookie);
    assert.deepEqual(await after.json(), { verified: false });

    const anonymous = new RoomClient(wsUrl, undefined, { cookie });
    const welcome = await anonymous.hello('t_after', `簽出後${tag('v')}`);
    const mine = welcome.members.find((member) => member.id === welcome.self.id);
    assert.equal(mine?.verified, undefined);

    anonymous.close();
  });

  it('a broken credential degrades to an anonymous connection, blocking nothing and reporting no error', async () => {
    const junk = new RoomClient(wsUrl, undefined, { cookie: 'tell.session=not-a-real-token-at-all' });
    const welcome = await junk.hello('t_junk', `壞憑證${tag('v')}`);
    const mine = welcome.members.find((member) => member.id === welcome.self.id);

    assert.equal(mine?.verified, undefined);
    const checked = await ask('/verify/session', 'GET', 'tell.session=not-a-real-token-at-all');
    assert.deepEqual(await checked.json(), { verified: false });
    junk.close();
  });

  it('the credential endpoints enforce the origin allowlist too, so a cross-site request gets nothing in', async () => {
    const crossSite = await fetch(`${base}/verify/session`, {
      headers: { origin: 'http://evil.example' },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(crossSite.status, 403);

    const wrongMethod = await ask('/verify/session', 'POST', '');
    assert.equal(wrongMethod.status, 403);
  });
});
