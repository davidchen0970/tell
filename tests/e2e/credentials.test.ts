import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  ACCOUNT_ADMIN_RESET_PATH,
  ACCOUNT_LOGIN_PATH,
  ACCOUNT_NICKNAME_PATH,
  ACCOUNT_PASSWORD_PATH,
  ACCOUNT_SESSION_REVOKE_PATH,
  ACCOUNT_SESSIONS_PATH,
  LOGIN_MAX_FAILURES,
  VERIFY_SESSION_PATH,
  WS_PATH,
} from '../../shared/protocol.ts';
import { codeFromLog, createClient, freePort, RoomClient, startServer, stopServer, waitHealthy } from './support.ts';
import type { Client, ManagedServer, Reply } from './support.ts';
import { passphraseFor, person, WRONG_PASSPHRASE } from './fixtures.ts';

const ADMIN_ADDRESS = person('chief');
const CHIEF_PASSWORD = passphraseFor('chief');

let server: ManagedServer | null = null;
let base = '';
const verified = new Map<string, Client>();

function fresh(): Client {
  return createClient(base, 'http://localhost:5173');
}

function bodyOf(reply: Reply): Record<string, unknown> {
  return (reply.body ?? {}) as Record<string, unknown>;
}

async function verifiedClient(address: string): Promise<Client> {
  const known = verified.get(address);
  if (known !== undefined) {
    return known;
  }
  const client = fresh();
  const requested = await client.send('POST', '/verify/request', { address });
  assert.equal(requested.status, 202, `a fresh address must be able to ask for a code: ${JSON.stringify(requested.body)}`);
  const code = await codeFromLog(server?.logs ?? [], address);
  const confirmed = await client.send('POST', '/verify/confirm', { address, code });
  assert.equal(confirmed.status, 200);
  verified.set(address, client);
  return client;
}

function setPasswordOf(client: Client, password: string): Promise<Reply> {
  return client.send('POST', ACCOUNT_PASSWORD_PATH, { newPassword: password });
}

function loginWith(address: string, password: string): Promise<Reply> {
  return fresh().send('POST', ACCOUNT_LOGIN_PATH, { address, password });
}

describe('end-to-end: accounts, passwords and the administrator', () => {
  before(async () => {
    const port = await freePort();
    server = startServer(port, { ADMIN_ADDRESSES: ADMIN_ADDRESS });
    await waitHealthy(server, port);
    base = `http://127.0.0.1:${String(port)}`;
  });

  after(async () => {
    if (server !== null) {
      await stopServer(server);
    }
  });

  it('the address named at startup is an administrator as soon as its code is confirmed, before any password', async () => {
    const chief = await verifiedClient(ADMIN_ADDRESS);
    assert.deepEqual(bodyOf(await chief.send('GET', VERIFY_SESSION_PATH)), {
      verified: true,
      passwordSet: false,
      nickname: null,
      role: 'admin',
    });

    const member = await verifiedClient(person('plain'));
    assert.deepEqual(bodyOf(await member.send('GET', VERIFY_SESSION_PATH)), {
      verified: true,
      passwordSet: false,
      nickname: null,
      role: 'member',
    });
  });

  it('a verified account sets its first password without proving an old one', async () => {
    const chief = await verifiedClient(ADMIN_ADDRESS);
    const set = await setPasswordOf(chief, CHIEF_PASSWORD);
    assert.equal(set.status, 200);
    assert.deepEqual(bodyOf(set), { verified: true, passwordSet: true, revokedSessions: 0 });
  });

  it('logging in with a password hands out a credential that reads the same session', async () => {
    const signedIn = fresh();
    const login = await signedIn.send('POST', ACCOUNT_LOGIN_PATH, {
      address: ADMIN_ADDRESS,
      password: CHIEF_PASSWORD,
    });
    assert.equal(login.status, 200);
    assert.deepEqual(bodyOf(login), { verified: true, passwordSet: true, role: 'admin' });
    assert.notEqual(signedIn.session, null);
    assert.deepEqual(bodyOf(await signedIn.send('GET', VERIFY_SESSION_PATH)), {
      verified: true,
      passwordSet: true,
      role: 'admin',
      nickname: null,
    });
  });

  it('a wrong password, an unregistered address and an account without a password answer identically', async () => {
    const noPassword = await verifiedClient(person('nopass'));
    assert.equal(bodyOf(await noPassword.send('GET', VERIFY_SESSION_PATH)).verified, true);

    const attempts = await Promise.all([
      loginWith(ADMIN_ADDRESS, WRONG_PASSPHRASE),
      loginWith(person('nobody'), WRONG_PASSPHRASE),
      loginWith(person('nopass'), WRONG_PASSPHRASE),
    ]);

    for (const attempt of attempts) {
      assert.equal(attempt.status, 403);
      assert.deepEqual(attempt.body, { verified: false, reason: 'invalid_credentials' });
    }
  });

  it('a weak password is answered with its own reason, which is not the generic malformed answer', async () => {
    const client = await verifiedClient(person('weak'));
    const short = await setPasswordOf(client, 'short');
    assert.equal(short.status, 400);
    assert.deepEqual(short.body, { verified: false, reason: 'weak_password' });

    const wrongType = await client.send('POST', ACCOUNT_PASSWORD_PATH, { newPassword: 42 });
    assert.equal(wrongType.status, 400);
    assert.deepEqual(wrongType.body, { verified: false, reason: 'invalid_request' });
  });

  it('changing a password proves the previous one and signs the other browsers out', async () => {
    const laptop = await verifiedClient(person('change'));
    assert.equal((await setPasswordOf(laptop, passphraseFor('changeFirst'))).status, 200);

    const phone = fresh();
    assert.equal(
      (
        await phone.send('POST', ACCOUNT_LOGIN_PATH, {
          address: person('change'),
          password: passphraseFor('changeFirst'),
        })
      ).status,
      200,
    );

    const unproved = await laptop.send('POST', ACCOUNT_PASSWORD_PATH, {
      currentPassword: 'not-the-current-one',
      newPassword: passphraseFor('changeSecond'),
    });
    assert.equal(unproved.status, 403);
    assert.deepEqual(unproved.body, { verified: false, reason: 'invalid_credentials' });

    const changed = await laptop.send('POST', ACCOUNT_PASSWORD_PATH, {
      currentPassword: passphraseFor('changeFirst'),
      newPassword: passphraseFor('changeSecond'),
    });
    assert.deepEqual(changed.body, { verified: true, passwordSet: true, revokedSessions: 1 });

    const oldPassword = await loginWith(person('change'), passphraseFor('changeFirst'));
    assert.equal(oldPassword.status, 403, 'the old password stops working everywhere, not only here');
    assert.deepEqual(bodyOf(await phone.send('GET', VERIFY_SESSION_PATH)), { verified: false });
  });

  it('the guess budget closes after the last allowed failure and refuses even the right password', async () => {
    const client = await verifiedClient(person('budget'));
    assert.equal((await setPasswordOf(client, passphraseFor('budget'))).status, 200);

    for (let press = 0; press < LOGIN_MAX_FAILURES; press += 1) {
      const attempt = await loginWith(person('budget'), WRONG_PASSPHRASE);
      assert.deepEqual(attempt.body, { verified: false, reason: 'invalid_credentials' });
    }

    const locked = await loginWith(person('budget'), passphraseFor('budget'));
    assert.equal(locked.status, 429);
    const body = bodyOf(locked);
    assert.equal(body.reason, 'rate_limited');
    assert.equal(typeof body.retryAfterMs === 'number' && body.retryAfterMs > 0, true);
  });

  it('only an administrator can reset, and a reset kills the password and every credential', async () => {
    const target = await verifiedClient(person('reset'));
    assert.equal((await setPasswordOf(target, passphraseFor('resetTarget'))).status, 200);

    const notAdmin = await verifiedClient(person('plain2'));
    const refused = await notAdmin.send('POST', ACCOUNT_ADMIN_RESET_PATH, { address: person('reset') });
    assert.equal(refused.status, 403);
    assert.deepEqual(refused.body, { verified: false, reason: 'forbidden' });

    const chief = fresh();
    assert.equal(
      (
        await chief.send('POST', ACCOUNT_LOGIN_PATH, { address: ADMIN_ADDRESS, password: CHIEF_PASSWORD })
      ).status,
      200,
    );
    const reset = await chief.send('POST', ACCOUNT_ADMIN_RESET_PATH, { address: person('reset') });
    assert.equal(reset.status, 200);
    assert.deepEqual(bodyOf(reset), { cleared: true, revoked: 1 });

    assert.deepEqual(bodyOf(await target.send('GET', VERIFY_SESSION_PATH)), { verified: false });
    assert.equal(
      (await loginWith(person('reset'), passphraseFor('resetTarget'))).status,
      403,
      'the account has to pass a code again before it can set a password',
    );
  });

  it('the credential list marks the one in hand and shows no secret', async () => {
    const laptop = await verifiedClient(person('devices'));
    assert.equal((await setPasswordOf(laptop, passphraseFor('devices'))).status, 200);

    const phone = fresh();
    assert.equal(
      (
        await phone.send('POST', ACCOUNT_LOGIN_PATH, {
          address: person('devices'),
          password: passphraseFor('devices'),
        })
      ).status,
      200,
    );

    const listed = await laptop.send('GET', ACCOUNT_SESSIONS_PATH);
    assert.equal(listed.status, 200);
    const entries = (bodyOf(listed).sessions ?? []) as Array<Record<string, unknown>>;
    assert.equal(entries.length, 2);
    assert.equal(entries.filter((entry) => entry.current === true).length, 1);
    for (const entry of entries) {
      assert.equal(typeof entry.handle === 'string' && /^[0-9a-f]{10}$/i.test(entry.handle as string), true);
      assert.equal(laptop.session?.includes(String(entry.handle)), false, 'a handle must not be a prefix of the credential');
    }
    const fromPhone = (bodyOf(await phone.send('GET', ACCOUNT_SESSIONS_PATH)).sessions ?? []) as Array<
      Record<string, unknown>
    >;
    assert.deepEqual(
      fromPhone.map((entry) => entry.handle).sort(),
      entries.map((entry) => entry.handle).sort(),
      'the account sees the same credentials whichever browser it asks from',
    );
    assert.equal(
      fromPhone.filter((entry) => entry.current === true).length,
      1,
      'and exactly 1 of them is the one asking',
    );
  });

  it('revoking a listed credential kills that one and leaves the others working', async () => {
    const laptop = await verifiedClient(person('devices'));
    const entries = (bodyOf(await laptop.send('GET', ACCOUNT_SESSIONS_PATH)).sessions ?? []) as Array<
      Record<string, unknown>
    >;
    const other = entries.find((entry) => entry.current !== true);
    assert.notEqual(other, undefined);

    const revoked = await laptop.send('POST', ACCOUNT_SESSION_REVOKE_PATH, { handle: other?.handle });
    assert.deepEqual(revoked.body, { revoked: true, current: false });

    const stillHere = await laptop.send('GET', VERIFY_SESSION_PATH);
    assert.equal(bodyOf(stillHere).verified, true);

    const kickedOut = fresh();
    assert.equal(
      (
        await kickedOut.send('POST', ACCOUNT_LOGIN_PATH, {
          address: person('devices'),
          password: passphraseFor('devices'),
        })
      ).status,
      200,
      'the phone can sign in again, but its old credential is gone',
    );
  });

  it('revoking the credential in hand says so, so the page can stop believing it is signed in', async () => {
    const laptop = await verifiedClient(person('devices'));
    const mine = (bodyOf(await laptop.send('GET', ACCOUNT_SESSIONS_PATH)).sessions ?? []) as Array<
      Record<string, unknown>
    >;
    const current = mine.find((entry) => entry.current === true);
    const revoked = await laptop.send('POST', ACCOUNT_SESSION_REVOKE_PATH, { handle: current?.handle });
    assert.deepEqual(revoked.body, { revoked: true, current: true });
    assert.deepEqual(bodyOf(await laptop.send('GET', VERIFY_SESSION_PATH)), { verified: false });
  });

  it('a handle that is not shaped like one is refused, and somebody else handle revokes nothing of mine', async () => {
    const owner = fresh();
    assert.equal(
      (
        await owner.send('POST', ACCOUNT_LOGIN_PATH, {
          address: person('devices'),
          password: passphraseFor('devices'),
        })
      ).status,
      200,
      'the previous case revoked this browser credential, so sign in again',
    );
    const mine = (bodyOf(await owner.send('GET', ACCOUNT_SESSIONS_PATH)).sessions ?? []) as Array<
      Record<string, unknown>
    >;
    const stolen = mine[0]?.handle;

    const peer = await verifiedClient(person('peer'));
    const refused = await peer.send('POST', ACCOUNT_SESSION_REVOKE_PATH, { handle: stolen });
    assert.deepEqual(refused.body, { revoked: false, current: false });
    assert.equal(bodyOf(await owner.send('GET', VERIFY_SESSION_PATH)).verified, true);

    const malformed = await owner.send('POST', ACCOUNT_SESSION_REVOKE_PATH, { handle: '../../etc' });
    assert.equal(malformed.status, 400);
    assert.deepEqual(malformed.body, { verified: false, reason: 'invalid_request' });

    const anonymous = fresh();
    assert.equal((await anonymous.send('GET', ACCOUNT_SESSIONS_PATH)).status, 403);
  });

  it('without a credential nothing can be set, and a foreign origin is refused before the body is read', async () => {
    const anonymous = fresh();
    const refused = await anonymous.send('POST', ACCOUNT_PASSWORD_PATH, { newPassword: 'no-session-here-1' });
    assert.equal(refused.status, 403);
    assert.deepEqual(refused.body, { verified: false, reason: 'forbidden' });

    assert.equal((await fetch(`${base}${ACCOUNT_LOGIN_PATH}`)).status, 403);
    assert.equal(
      (
        await fetch(`${base}${ACCOUNT_LOGIN_PATH}`, {
          method: 'POST',
          headers: { origin: 'http://evil.example' },
          body: JSON.stringify({ address: ADMIN_ADDRESS, password: CHIEF_PASSWORD }),
        })
      ).status,
      403,
    );
  });
});

describe('end-to-end: the nickname belongs to the account', () => {
  let nicknameServer: ManagedServer | null = null;
  let nicknameBase = '';

  before(async () => {
    const port = await freePort();
    nicknameServer = startServer(port);
    await waitHealthy(nicknameServer, port);
    nicknameBase = `http://127.0.0.1:${String(port)}`;
  });

  after(async () => {
    if (nicknameServer !== null) {
      await stopServer(nicknameServer);
    }
  });

  async function signedIn(address: string): Promise<Client> {
    const client = createClient(nicknameBase, 'http://localhost:5173');
    await client.send('POST', '/verify/request', { address });
    const code = await codeFromLog(nicknameServer?.logs ?? [], address);
    const confirmed = await client.send('POST', '/verify/confirm', { address, code });
    assert.deepEqual(confirmed.body, { verified: true, passwordRequired: true });
    const withPassword = await client.send('POST', '/account/password', { newPassword: passphraseFor('nickname') });
    assert.equal(withPassword.status, 200, `${address} could not set its seed password`);
    return client;
  }

  it('refuses to name an account for a person who is not signed in', async () => {
    const anonymous = createClient(nicknameBase, 'http://localhost:5173');
    assert.deepEqual(await anonymous.send('POST', ACCOUNT_NICKNAME_PATH, { name: '路人甲' }), {
      status: 403,
      body: { verified: false, reason: 'forbidden' },
      cookie: null,
    });
  });

  it('keeps the name across sessions, which is the whole point of owning it on the account', async () => {
    const me = await signedIn(person('nameOwner'));
    const set = await me.send('POST', ACCOUNT_NICKNAME_PATH, { name: '  老張  ' });
    assert.deepEqual(set.body, { nickname: '老張' }, 'the answer carries the stored name, not what was typed');

    const session = await me.send('GET', VERIFY_SESSION_PATH);
    assert.equal(bodyOf(session).nickname, '老張');

    const refused = await me.send('POST', ACCOUNT_NICKNAME_PATH, { name: '名'.repeat(25) });
    assert.equal(refused.status, 400);
    const afterRefusal = await me.send('GET', VERIFY_SESSION_PATH);
    assert.equal(bodyOf(afterRefusal).nickname, '老張', 'a refused rename changed nothing');
  });

  it('refuses to give a 2nd account a name the 1st has already registered', async () => {
    const first = await signedIn(person('nameFirst'));
    const second = await signedIn(person('nameSecond'));

    assert.deepEqual(
      (await first.send('POST', ACCOUNT_NICKNAME_PATH, { name: 'OnlyOne' })).body,
      { nickname: 'OnlyOne' },
    );

    const clash = await second.send('POST', ACCOUNT_NICKNAME_PATH, { name: 'OnlyOne' });
    assert.equal(clash.status, 409, 'the answer says the name belongs to somebody else');
    assert.equal(bodyOf(clash).reason, 'name_taken');

    // 大小寫不同也是同 1 個名字，否則登記制還是會退化成比誰先打對字母。
    const letters = await second.send('POST', ACCOUNT_NICKNAME_PATH, { name: 'onlyone' });
    assert.equal(letters.status, 409, 'a case variant of a registered name is the same name');

    const stillUnnamed = await second.send('GET', VERIFY_SESSION_PATH);
    assert.equal(bodyOf(stillUnnamed).nickname, null, 'the refused account is still unnamed, not renamed');

    // 放棄名字之後那個名字才會開放，所以拒絕不是永久性判決。
    assert.equal((await first.send('POST', ACCOUNT_NICKNAME_PATH, { name: '換人了' })).status, 200);
    assert.equal((await second.send('POST', ACCOUNT_NICKNAME_PATH, { name: 'OnlyOne' })).status, 200);
  });

  it('shows the account name in the room even when the connection asks for another one', async () => {
    const me = await signedIn(person('roomName'));
    assert.deepEqual((await me.send('POST', ACCOUNT_NICKNAME_PATH, { name: '帳號名' })).body, { nickname: '帳號名' });

    const address = `${nicknameBase.replace('http', 'ws')}${WS_PATH}`;
    const client = new RoomClient(address, 'http://localhost:5173', {
      cookie: `tell.session=${String(me.session)}`,
    });
    const welcome = await client.hello('t_nick', '連線想叫的別名');
    assert.equal(welcome.self.name, '帳號名', 'the room still showed what the connection asked for');
    client.terminate();
  });
});
