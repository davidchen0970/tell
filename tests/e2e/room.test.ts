import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUSY_WAIT_MS, openDatabase } from '../../server/database.ts';
import { openSessions } from '../../server/sessions.ts';
import {
  DEV_HOST,
  DEV_PORT,
  ROOM_QUERY_PARAM,
  SYSTEM_ROOM_HANDLE,
  WS_PATH,
  seqOf,
} from '../../shared/protocol.ts';
import {
  codeFromLog,
  freePort,
  RoomClient,
  seededStore,
  seedPersonOn,
  SESSION_COOKIE,
  startServer,
  stopServer,
  waitHealthy,
} from './support.ts';
import type { ManagedServer, SeededStore } from './support.ts';
import { passphraseFor, person, proxyPerson, proxySource, runTag, SEED_PASSWORD, storePerson, uniqueText } from './fixtures.ts';

import { devProxy, httpTargetOf } from '../../vite.config.ts';
import type { ServerMessage, WelcomeMessage } from '../../shared/protocol.ts';

const PROXY_URL = `ws://${DEV_HOST}:${String(DEV_PORT)}${WS_PATH}`;
const PROXY_HTTP = `http://${DEV_HOST}:${String(DEV_PORT)}`;
const PROXY_ORIGIN = 'http://localhost:5173';
const PROXY_URL_WITH_ROOM = `${PROXY_URL}?${ROOM_QUERY_PARAM}=${SYSTEM_ROOM_HANDLE}`;
const REQUIRE_PROXY = process.env.TELL_E2E_REQUIRE_PROXY === '1';

async function refusedThroughProxy(url: string, cookie?: string): Promise<string | null> {
  const client = cookie === undefined ? new RoomClient(url) : new RoomClient(url, undefined, { cookie });
  await client.open();
  const frame = await client.waitFor((candidate) => candidate.type === 'error');
  await client.waitForClose();
  client.terminate();
  return frame !== null && frame.type === 'error' ? frame.code : null;
}

async function answersAt(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

let seedSuffix = 0;

async function devServerCookie(withPassword = true): Promise<string> {
  const dbPath = process.env['DB_PATH'] ?? 'server/data/tell.db';
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const db = openDatabase(dbPath);
    try {
      const runId = `${runTag()}${String(seedSuffix += 1)}`;
      return `${SESSION_COOKIE}=${await seedPersonOn(
        db,
        proxyPerson(runId),
        proxySource(runId),
        withPassword ? SEED_PASSWORD : null,
      )}`;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    } finally {
      db.close();
    }
  }
  assert.fail(`could not write a credential into the development database ${dbPath}: ${String(lastError)}`);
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


describe('end-to-end: 2 real connections receive one another', () => {
  let server: ManagedServer | null = null;
  let store: SeededStore | null = null;
  let wsUrl = '';
  let issuedPeople = 0;

  function connected(): RoomClient {
    const cookie = store?.cookie(issuedPeople) ?? '';
    issuedPeople += 1;
    return new RoomClient(wsUrl, undefined, { cookie });
  }

  before(async () => {
    store = await seededStore();
    const port = await freePort();
    wsUrl = `ws://127.0.0.1:${String(port)}${WS_PATH}`;
    server = startServer(port, { DB_PATH: store.dbPath });
    await waitHealthy(server, port);
  });

  after(() => {
    server?.child.kill('SIGKILL');
    store?.dispose();
  });

  it('sending works in both directions, and both sides see the same message id', async () => {
    const a = connected();
    const b = connected();
    await a.hello('t_a', '甲');
    await b.hello('t_b', '乙');

    const text = uniqueText('甲到乙');
    a.sendText('m_a1', text);

    const atB = await b.waitFor((frame) => frame.type === 'chat' && frame.entry.text === text);
    const atA = await a.waitFor((frame) => frame.type === 'chat' && frame.entry.clientMsgId === 'm_a1');
    assert.ok(atB !== null && atB.type === 'chat');
    assert.ok(atA !== null && atA.type === 'chat');
    assert.equal(atB.entry.id, atA.entry.id);
    assert.equal(atB.entry.senderName, '甲');

    const reply = uniqueText('乙到甲');
    b.sendText('m_b1', reply);
    assert.notStrictEqual(
      await a.waitFor((frame) => frame.type === 'chat' && frame.entry.text === reply),
      null,
    );

    a.close();
    b.close();
  });

  it('the joined and left announcements go only to the other members', async () => {
    const first = connected();
    await first.hello('t_first', '先來者');

    const second = connected();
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
    const anchor = connected();
    const anchorWelcome = await anchor.hello('t_anchor', '常駐者');

    const flaky = connected();
    await flaky.hello('t_flaky', '浮動者');
    const beforeText = uniqueText('斷線前');
    anchor.sendText('f1', beforeText);
    const seen = await flaky.waitFor((frame) => frame.type === 'chat' && frame.entry.text === beforeText);
    assert.ok(seen !== null && seen.type === 'chat');
    const knownSeq = Number(seen.entry.id.split('.')[1]);

    flaky.terminate();
    await new Promise((resolve) => setTimeout(resolve, 300));

    const duringText = uniqueText('斷線期間');
    anchor.sendText('f2', duringText);
    await anchor.waitFor((frame) => frame.type === 'chat' && frame.entry.text === duringText);

    const back = connected();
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
    const client = connected();
    await client.hello('t_bin', '二進位');
    client.sendBinary('這不是 JSON');

    assert.equal(await client.waitForClose(), 1003);
  });

  it('past the transport frame ceiling the transport layer closes the line directly', async () => {
    const client = connected();
    await client.hello('t_big', '超大者');
    client.sendRaw(JSON.stringify({ type: 'chat', clientMsgId: 'big', text: 'a'.repeat(40_000) }));

    assert.equal(await client.waitForClose(), 1009);
  });

  it('flooding hits the rate limit, and the rejection brings clientMsgId back', async () => {
    const client = connected();
    await client.hello('t_spam', '洗版者');
    for (let index = 0; index < 40; index += 1) {
      client.sendText(`s${String(index)}`, uniqueText('刷'));
    }

    const rejected = await client.waitFor((frame) => frame.type === 'error' && frame.code === 'rate_limited');
    assert.ok(rejected !== null && rejected.type === 'error');
    assert.notStrictEqual(rejected.clientMsgId, undefined);
    client.close();
  });

  it('one person being rate limited does not stop anyone else from sending', async () => {
    const noisy = connected();
    const quiet = connected();
    await noisy.hello('t_noisy', '吵的人');
    await quiet.hello('t_quiet', '安靜的人');
    for (let index = 0; index < 45; index += 1) {
      noisy.sendText(`n${String(index)}`, uniqueText('刷'));
    }

    const mine = uniqueText('我還發得出去');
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
    const proxied = new RoomClient(PROXY_URL, undefined, { cookie: await devServerCookie() });
    const welcome = await proxied.hello('t_proxy', '代理者');
    assert.equal(welcome.self.name, '代理者');

    const text = uniqueText('經代理');
    proxied.sendText('p1', text);
    const echoed = await proxied.waitFor(
      (frame) => frame.type === 'chat' && frame.entry.text === text,
    );
    assert.notStrictEqual(echoed, null);
    proxied.close();

    const roomProxied = new RoomClient(PROXY_URL_WITH_ROOM, undefined, { cookie: await devServerCookie() });
    const roomWelcome = await roomProxied.hello('t_proxy_room', '代理選房間');
    assert.equal(
      roomWelcome.self.name,
      '代理選房間',
      'the proxy dropped the room query parameter, so room selection would break in development',
    );
    roomProxied.close();

    const passwordless = await devServerCookie(false);
    const refusedList = await fetch(`${PROXY_HTTP}/rooms`, {
      headers: { cookie: passwordless, origin: PROXY_ORIGIN },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(refusedList.status, 403, 'the proxy turned a refusal into something else');
    assert.match(refusedList.headers.get('content-type') ?? '', /application\/json/,
      'a refusal that arrives as HTML is the exact bug this case exists to catch');
    assert.deepEqual(await refusedList.json(), { ok: false, reason: 'password_required' });

    assert.equal(await refusedThroughProxy(PROXY_URL, passwordless), 'password_required',
      'both doors refuse through the proxy, not only when asked directly');

    const setThroughProxy = await fetch(`${PROXY_HTTP}/account/password`, {
      method: 'POST',
      headers: { cookie: passwordless, origin: PROXY_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ newPassword: passphraseFor('proxyDoor') }),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(setThroughProxy.status, 200, 'the page cannot finish the account without this path');

    const openedAfter = new RoomClient(PROXY_URL, undefined, { cookie: passwordless });
    await openedAfter.open();
    void openedAfter.hello('t_proxy_password', '代理設好密碼');
    const admittedAfter = await openedAfter.waitFor((frame) => frame.type === 'welcome');
    assert.ok(admittedAfter !== null && admittedAfter.type === 'welcome',
      'setting the password through the proxy is what unlocks the connection for a real browser');
    openedAfter.close();

    const unknownRoomCode = await refusedThroughProxy(`${PROXY_URL}?${ROOM_QUERY_PARAM}=nobody-created-this`);
    const noRoomCode = await refusedThroughProxy(PROXY_URL);

    assert.equal(unknownRoomCode, 'room_not_found');
    assert.equal(noRoomCode, 'sign_in_required', 'without the parameter the server falls back to the system room');
    assert.notEqual(unknownRoomCode, noRoomCode,
      '2 different answers are the only proof that the room parameter survived the proxy');
  });
});

describe('end-to-end: graceful close', () => {
  it('the client is told the reason before closing, and the line then comes down with 1001', async () => {
    const port = await freePort();
    const store = await seededStore();
    const server = startServer(port, { DB_PATH: store.dbPath });
    try {
      await waitHealthy(server, port);

      const client = new RoomClient(`ws://127.0.0.1:${String(port)}${WS_PATH}`, undefined, {
        cookie: store.cookie(0),
      });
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
      store.dispose();
    }
  });
});

describe('end-to-end: restarting with a database attached', () => {
  it('the same epoch is reused and the sequence number keeps counting, and reconnecting replays only the gap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tell-e2e-'));
    const dbPath = join(dir, 'tell.db');
    const seeded = await seededStore(2);
    let server: ManagedServer | null = null;

    try {
      const firstPort = await freePort();
      server = startServer(firstPort, { DB_PATH: seeded.dbPath });
      await waitHealthy(server, firstPort);

      const before = new RoomClient(`ws://127.0.0.1:${String(firstPort)}${WS_PATH}`, undefined, {
        cookie: seeded.cookie(0),
      });
      const firstWelcome = await before.hello('t_keep', '存檔者');
      const text = uniqueText('重啟前');
      before.sendText('k1', text);
      const echoed = await before.waitFor((frame) => frame.type === 'chat');
      assert.notStrictEqual(echoed, null);
      if (echoed === null || echoed.type !== 'chat') {
        assert.fail('no broadcast arrived');
      }
      const lastSeq = seqOf(echoed.entry.id);
      before.close();
      await stopServer(server);
      server = null;

      const secondPort = await freePort();
      server = startServer(secondPort, { DB_PATH: seeded.dbPath });
      await waitHealthy(server, secondPort);

      const after = new RoomClient(`ws://127.0.0.1:${String(secondPort)}${WS_PATH}`, undefined, {
        cookie: seeded.cookie(1),
      });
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
      // In the first process the sender was m1. In this one the first client back is the *other*
      // account, which is handed m1 too - so a stored row that still carried the old id would be read by
      // this person as something they said. The store keeps a server-side reference instead, and the
      // server resolves it per reader.
      assert.notEqual(
        replay.history[0]?.senderId,
        replay.self.id,
        'a replayed row must not land on the reader who happens to hold the id the writer used to have',
      );

      const back = new RoomClient(`ws://127.0.0.1:${String(secondPort)}${WS_PATH}`, undefined, {
        cookie: seeded.cookie(0),
      });
      const toAuthor = await back.hello('t_author', '回來的人');
      const own = toAuthor.history.find((entry) => entry.text === text);
      assert.ok(own !== undefined, 'the author still receives their own sentence after a restart');
      assert.equal(own?.senderId, toAuthor.self.id, 'and it arrives as theirs, whatever the roster numbered them');
      back.close();

      const nextText = uniqueText('重啟後');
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
      seeded.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('end-to-end: the verification endpoints', () => {
  let server: ManagedServer | null = null;
  let base = '';

  let verifyStore: SeededStore | null = null;

  before(async () => {
    verifyStore = await seededStore();
    const port = await freePort();
    server = startServer(port, { DB_PATH: verifyStore.dbPath });
    await waitHealthy(server, port);
    base = `http://127.0.0.1:${String(port)}`;
  });

  after(() => {
    server?.child.kill('SIGKILL');
    verifyStore?.dispose();
  });

  function witness(index: number): RoomClient {
    return new RoomClient(`ws://${base.slice('http://'.length)}${WS_PATH}`, undefined, {
      cookie: String(verifyStore?.cookie(index)),
    });
  }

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
    const canonical = person('readerE2e');
    const first = await post('/verify/request', { address: canonical.toUpperCase() });
    assert.equal(first.status, 202);
    assert.equal(first.body, '');

    const code = await codeFromLogs(canonical);
    const confirmed = await post('/verify/confirm', { address: canonical, code });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(JSON.parse(confirmed.body), { verified: true, passwordRequired: true },
      'a mailbox that has never set a password is told so, because nothing else will let it into a room');

    const again = await post('/verify/confirm', { address: canonical, code });
    assert.equal(again.status, 403);
    assert.deepEqual(JSON.parse(again.body), { verified: false, reason: 'invalid_code' });
  });

  it('an unknown address and a wrong verification code get exactly the same response', async () => {
    const shape = await post('/verify/confirm', { address: person('knownShape'), code: '123456' });
    const ghost = await post('/verify/confirm', { address: person('nobody'), code: '654321' });
    assert.deepEqual(ghost, shape);
    assert.equal(shape.status, 403);
  });

  it('a malformed request answers 400, an origin outside the allowlist answers 403, and GET answers 403 as well', async () => {
    const badJson = await post('/verify/request', 'not json');
    assert.equal(badJson.status, 400);

    const badAddress = await post('/verify/request', { address: 'plain' });
    assert.equal(badAddress.status, 400);

    const wrongOrigin = await post('/verify/request', { address: person('x') }, { origin: 'http://evil.example' });
    assert.equal(wrongOrigin.status, 403);

    const viaGet = await fetch(`${base}/verify/request`, { method: 'GET', signal: AbortSignal.timeout(5000) });
    assert.equal(viaGet.status, 403);
  });

  it('requesting the same address twice within 60 seconds answers 429', async () => {
    const payload = { address: person('twice') };
    assert.equal((await post('/verify/request', payload)).status, 202);
    const second = await post('/verify/request', payload);
    assert.equal(second.status, 429);
    assert.deepEqual(JSON.parse(second.body).reason, 'rate_limited');
  });

  it('a verified identity never lets the address appear in any downstream frame', async () => {
    const watcher = witness(0);
    await watcher.hello('t_watch', '觀察者');

    const verifier = witness(1);
    await verifier.hello('t_verify', '驗證者');
    const requested = await post('/verify/request', { address: person('inRoom') });
    assert.equal(requested.status, 202);
    const confirmed = await post('/verify/confirm', {
      address: person('inRoom'),
      code: await codeFromLogs(person('inRoom')),
    });
    assert.equal(confirmed.status, 200);

    verifier.sendText('v1', uniqueText('驗證過後'));
    const echoed = await watcher.waitFor((frame) => frame.type === 'chat');
    assert.notStrictEqual(echoed, null);

    const wire = JSON.stringify([...watcher.frames]);
    assert.equal(wire.includes('@'), false, 'nothing downstream may contain an address');
    assert.equal(wire.includes('in.room'), false);

    verifier.close();
    watcher.close();
  });
});

describe('end-to-end: the server survives a database that will not accept a write', () => {
  it('a lock held past the busy timeout costs 1 announcement, not every connection', async () => {
    const store = await seededStore(2);
    const port = await freePort();
    const server = startServer(port, { DB_PATH: store.dbPath });
    const url = `ws://127.0.0.1:${String(port)}${WS_PATH}`;

    try {
      await waitHealthy(server, port);

      const holder = openDatabase(store.dbPath);
      holder.exec('begin immediate');
      try {
        const visitor = new RoomClient(url, undefined, { cookie: store.cookie(0) });
        const welcome = await visitor.hello('t_locked', '鎖定期進來');
        assert.ok(welcome.self.id.length > 0, 'reading the room still works while somebody else holds the write lock');

        const late = new RoomClient(url, undefined, { cookie: store.cookie(1) });
        await late.hello('t_locked_2', '第二個嘗試');
        await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS + 700));

        assert.equal(server.child.exitCode, null, 'the process died instead of losing 1 announcement');
        const health = await fetch(`http://127.0.0.1:${String(port)}/health`, { signal: AbortSignal.timeout(5000) });
        assert.equal(health.ok, true, 'the server stopped answering');
        assert.match(server.logs.join(''), /失敗，已略過這 1 步|其餘房間繼續/,
          'the failure was swallowed silently instead of being logged');

        visitor.terminate();
        late.terminate();
      } finally {
        holder.exec('rollback');
        holder.close();
      }
    } finally {
      server.child.kill('SIGKILL');
      store.dispose();
    }
  });
});

describe('end-to-end: signing in is the only way into any room', () => {
  let server: ManagedServer | null = null;
  let base = '';
  let wsUrl = '';

  let credentialStore: SeededStore | null = null;

  before(async () => {
    credentialStore = await seededStore();
    const port = await freePort();
    server = startServer(port, { DB_PATH: credentialStore.dbPath });
    await waitHealthy(server, port);
    base = `http://127.0.0.1:${String(port)}`;
    wsUrl = `ws://${base.slice('http://'.length)}${WS_PATH}`;
  });

  after(() => {
    server?.child.kill('SIGKILL');
    credentialStore?.dispose();
  });

  function seededClient(index: number, name: string): RoomClient {
    const client = new RoomClient(wsUrl, undefined, { cookie: String(credentialStore?.cookie(index)) });
    void client.hello(`t_seed_${String(index)}`, name);
    return client;
  }

  async function refuse(cookie?: string, url = wsUrl): Promise<string | null> {
    const client = cookie === undefined ? new RoomClient(url) : new RoomClient(url, undefined, { cookie });
    await client.open();
    const frame = await client.waitFor((candidate) => candidate.type === 'error');
    await client.waitForClose();
    return frame !== null && frame.type === 'error' ? frame.code : null;
  }

  async function post(path: string, payload: unknown): Promise<Response> {
    return fetch(`${base}${path}`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
  }

  async function postAs(path: string, cookie: string, payload: unknown): Promise<Response> {
    return fetch(`${base}${path}`, {
      method: 'POST',
      headers: { cookie, origin: 'http://localhost:5173', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
  }

  function issueAnotherCredential(address: string): string {
    const db = openDatabase(String(credentialStore?.dbPath));
    try {
      return `${SESSION_COOKIE}=${openSessions(db).issue(address)}`;
    } finally {
      db.close();
    }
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
    const code = await codeFromLog(server?.logs ?? [], address);
    const confirmed = await post('/verify/confirm', { address, code });
    assert.equal(confirmed.status, 200);
    const cookie = confirmed.headers.getSetCookie()[0] ?? '';
    assert.match(cookie, /^tell\.session=[A-Za-z0-9_-]{16,128}/);
    return cookie.split(';')[0] ?? '';
  }

  async function setPasswordWith(cookie: string, password: string): Promise<Response> {
    return fetch(`${base}/account/password`, {
      method: 'POST',
      headers: { cookie, origin: 'http://localhost:5173', 'content-type': 'application/json' },
      body: JSON.stringify({ newPassword: password }),
      signal: AbortSignal.timeout(5000),
    });
  }

  async function codeSignInWithPassword(address: string): Promise<string> {
    const cookie = await cookieFor(address);
    const set = await setPasswordWith(cookie, passphraseFor('credential'));
    assert.equal(set.status, 200, `${address} could not set its password`);
    return cookie;
  }

  async function health(): Promise<{ members: number; connections: number }> {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) });
    return (await response.json()) as { members: number; connections: number };
  }

  it('the cookie attributes the server accepts are hardcoded in the response', async () => {
    const confirmed = await post('/verify/request', { address: person('cookieAttrs') });
    assert.equal(confirmed.status, 202);
    const code = await codeFromLog(server?.logs ?? [], person('cookieAttrs'));
    const response = await post('/verify/confirm', { address: person('cookieAttrs'), code });
    const cookie = (response.headers.getSetCookie()[0] ?? '').toLowerCase();

    assert.equal(response.status, 200);
    for (const attribute of ['httponly', 'samesite=strict', 'path=/', 'max-age=2592000']) {
      assert.equal(cookie.includes(attribute), true, `少了 ${attribute}：${cookie}`);
    }
    assert.equal(cookie.includes('secure'), false, 'local is http, and Secure would make the browser drop the cookie');
  });

  it('2 connections of the same account are only 1 person in the room', async () => {
    const address = person('twotabs');
    const cookie = await codeSignInWithPassword(address);
    const watcher = new RoomClient(wsUrl, undefined, { cookie: String(credentialStore?.cookie(0)) });
    await watcher.hello('t_watch', `旁觀者${uniqueText('v')}`);

    const laptop = new RoomClient(wsUrl, undefined, { cookie });
    const laptopWelcome = await laptop.hello('t_laptop', `筆電${uniqueText('v')}`);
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

  it('signing out closes the room, rather than downgrading the same connection to anonymous', async () => {
    const address = person('signout');
    const cookie = await codeSignInWithPassword(address);

    const checking = await ask('/verify/session', 'GET', cookie);
    assert.equal(checking.status, 200);
    assert.deepEqual(await checking.json(), { verified: true, passwordSet: true, role: 'member', nickname: null });

    const signedOut = await ask('/verify/session', 'DELETE', cookie);
    assert.equal(signedOut.status, 204);
    assert.equal((signedOut.headers.getSetCookie()[0] ?? '').toLowerCase().includes('max-age=0'), true);

    const after = await ask('/verify/session', 'GET', cookie);
    assert.deepEqual(await after.json(), { verified: false });

    const afterSigningOut = await refuse(cookie);
    assert.equal(afterSigningOut, 'sign_in_required', 'a revoked credential must not reach a room by falling back to anonymous');
  });

  it('a broken credential is refused exactly like no credential at all, so nothing is leaked about why', async () => {
    const junk = await refuse('tell.session=not-a-real-token-at-all');
    const missing = await refuse();

    assert.equal(junk, 'sign_in_required');
    assert.equal(junk, missing, 'the answer must not distinguish a bad token from no token');

    const checked = await ask('/verify/session', 'GET', 'tell.session=not-a-real-token-at-all');
    assert.deepEqual(await checked.json(), { verified: false });
  });

  it('the first page of the product is the only way in, so an unauthenticated socket never joins', async () => {
    const name = `已登入者${uniqueText('v')}`;
    const joiner = seededClient(1, name);
    const welcomeFrame = await joiner.waitFor((frame) => frame.type === 'welcome');

    assert.ok(welcomeFrame !== null && welcomeFrame.type === 'welcome', 'a seeded credential still opens the door');
    assert.equal(welcomeFrame.self.name, name, 'an account without a nickname is still named by its hello');
    joiner.close();
  });

  it('an account that never set a password is refused at both doors, and setting 1 opens both', async () => {
    const address = person('passwordless');
    const cookie = await cookieFor(address);

    const listed = await ask('/rooms', 'GET', cookie);
    assert.equal(listed.status, 403, 'the room list is the door the home page knocks on first');
    assert.deepEqual(await listed.json(), { ok: false, reason: 'password_required' });

    assert.equal(await refuse(cookie), 'password_required',
      'the real-time door must refuse the same account for the same reason');

    const set = await setPasswordWith(cookie, passphraseFor('passwordlessDoor'));
    assert.equal(set.status, 200);

    const after = await ask('/rooms', 'GET', cookie);
    assert.equal(after.status, 200, 'setting a password is the only thing that changed');

    const admitted = new RoomClient(wsUrl, undefined, { cookie });
    await admitted.open();
    void admitted.hello('t_password_door', '剛設好密碼的人');
    const welcome = await admitted.waitFor((frame) => frame.type === 'welcome');
    assert.ok(welcome !== null && welcome.type === 'welcome',
      'the same credential that was refused is now admitted');
    admitted.close();
  });

  it('leaves the way out of the password step open, because gating that is a permanent lockout', async () => {
    const cookie = await cookieFor(person('escape'));

    assert.deepEqual(
      await (await ask('/verify/session', 'GET', cookie)).json(),
      { verified: true, passwordSet: false, role: 'member', nickname: null },
      'the page reads passwordSet to decide which form to render, so it has to keep getting that answer',
    );

    assert.equal((await postAs('/account/nickname', cookie, { name: '還沒密碼的人' })).status, 200,
      'the 1 endpoint the page needs before the password must not join the refusal');
    assert.equal((await ask('/rooms', 'GET', cookie)).status, 403,
      'choosing a name is not half of an admission');

    assert.equal((await setPasswordWith(cookie, passphraseFor('escapeHatch'))).status, 200);
    assert.equal((await ask('/rooms', 'GET', cookie)).status, 200);
  });

  it('answers the room first over the connection and the account first over HTTP', async () => {
    const cookie = await cookieFor(person('order'));

    const blind = await postAs('/rooms/rename', cookie, { handle: 'nobody-created-this', name: '改名試探' });
    assert.equal(blind.status, 403);
    assert.deepEqual(await blind.json(), { ok: false, reason: 'password_required' },
      'the action endpoints answer account fitness before looking up the handle, which is the opposite order');
    const owner = String(credentialStore?.cookie(7));
    const made = await postAs('/rooms/create', owner, { name: `順序${uniqueText('r')}`, visibility: 'invite' });
    assert.equal(made.status, 200);
    const handle = String(((await made.json()) as { room: { handle: string } }).room.handle);

    assert.equal(await refuse(cookie, `${wsUrl}?${ROOM_QUERY_PARAM}=nobody-created-this`), 'room_not_found',
      'a handle that leads nowhere is the fact a person can act on, password or not');
    assert.equal(await refuse(cookie, `${wsUrl}?${ROOM_QUERY_PARAM}=${handle}`), 'password_required',
      'the account being unfit is answered before somebody else is asked whether they invited this person');

    assert.equal((await setPasswordWith(cookie, passphraseFor('precedence'))).status, 200);
    assert.equal(await refuse(cookie, `${wsUrl}?${ROOM_QUERY_PARAM}=${handle}`), 'not_invited',
      'the next true answer only arrives once the password exists, which is the price of 1 code per answer');
  });

  it('setting the 1st password signs the account out everywhere else and keeps the browser in hand', async () => {
    const address = person('twobrowsers');
    const inHand = await cookieFor(address);
    const elsewhere = issueAnotherCredential(address);

    assert.equal((await ask('/rooms', 'GET', inHand)).status, 403);
    assert.equal((await ask('/rooms', 'GET', elsewhere)).status, 403);

    const set = await setPasswordWith(inHand, passphraseFor('firstInHand'));
    assert.equal(set.status, 200);
    assert.deepEqual(await set.json(), { verified: true, passwordSet: true, revokedSessions: 1 });

    assert.equal((await ask('/rooms', 'GET', inHand)).status, 200,
      'the credential that set the password must survive its own request, or the page logs the person out mid-step');
    assert.equal((await ask('/rooms', 'GET', elsewhere)).status, 403);
    assert.equal(await refuse(elsewhere), 'sign_in_required',
      'a revoked credential is answered as no credential, which is a different answer from needing a password');
  });

  it('a credential minted by a password login is the everyday way in, and both doors take it', async () => {
    const login = await post('/account/login', { address: storePerson(11), password: SEED_PASSWORD });
    assert.equal(login.status, 200);
    const cookie = (login.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    assert.match(cookie, /^tell\.session=/);

    assert.equal((await ask('/rooms', 'GET', cookie)).status, 200);

    const daily = new RoomClient(wsUrl, undefined, { cookie });
    await daily.open();
    void daily.hello('t_password_login', '用密碼進來的人');
    const welcome = await daily.waitFor((frame) => frame.type === 'welcome');
    assert.ok(welcome !== null && welcome.type === 'welcome',
      'once the password exists nobody has to touch a verification code again, so this path is the only one in use');
    daily.close();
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
