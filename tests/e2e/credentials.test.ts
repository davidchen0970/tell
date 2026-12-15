import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  ACCOUNT_ADMIN_RESET_PATH,
  ACCOUNT_LOGIN_PATH,
  ACCOUNT_PASSWORD_PATH,
  LOGIN_MAX_FAILURES,
  VERIFY_SESSION_PATH,
} from '../../shared/protocol.ts';
import { codeFromLog, createClient, freePort, startServer, stopServer, waitHealthy } from './support.ts';
import type { Client, ManagedServer, Reply } from './support.ts';

const ADMIN_ADDRESS = 'chief@corp.example';
const CHIEF_PASSWORD = 'chief-turbo-4242';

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
      role: 'admin',
    });

    const member = await verifiedClient('plain@corp.example');
    assert.deepEqual(bodyOf(await member.send('GET', VERIFY_SESSION_PATH)), {
      verified: true,
      passwordSet: false,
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
    });
  });

  it('a wrong password, an unregistered address and an account without a password answer identically', async () => {
    const noPassword = await verifiedClient('nopass@corp.example');
    assert.equal(bodyOf(await noPassword.send('GET', VERIFY_SESSION_PATH)).verified, true);

    const attempts = await Promise.all([
      loginWith(ADMIN_ADDRESS, 'wrong-but-long-enough'),
      loginWith('nobody@corp.example', 'wrong-but-long-enough'),
      loginWith('nopass@corp.example', 'wrong-but-long-enough'),
    ]);

    for (const attempt of attempts) {
      assert.equal(attempt.status, 403);
      assert.deepEqual(attempt.body, { verified: false, reason: 'invalid_credentials' });
    }
  });

  it('a weak password is answered with its own reason, which is not the generic malformed answer', async () => {
    const client = await verifiedClient('weak@corp.example');
    const short = await setPasswordOf(client, 'short');
    assert.equal(short.status, 400);
    assert.deepEqual(short.body, { verified: false, reason: 'weak_password' });

    const wrongType = await client.send('POST', ACCOUNT_PASSWORD_PATH, { newPassword: 42 });
    assert.equal(wrongType.status, 400);
    assert.deepEqual(wrongType.body, { verified: false, reason: 'invalid_request' });
  });

  it('changing a password proves the previous one and signs the other browsers out', async () => {
    const laptop = await verifiedClient('change@corp.example');
    assert.equal((await setPasswordOf(laptop, 'first-turbo-0001')).status, 200);

    const phone = fresh();
    assert.equal(
      (
        await phone.send('POST', ACCOUNT_LOGIN_PATH, {
          address: 'change@corp.example',
          password: 'first-turbo-0001',
        })
      ).status,
      200,
    );

    const unproved = await laptop.send('POST', ACCOUNT_PASSWORD_PATH, {
      currentPassword: 'not-the-current-one',
      newPassword: 'second-turbo-0002',
    });
    assert.equal(unproved.status, 403);
    assert.deepEqual(unproved.body, { verified: false, reason: 'invalid_credentials' });

    const changed = await laptop.send('POST', ACCOUNT_PASSWORD_PATH, {
      currentPassword: 'first-turbo-0001',
      newPassword: 'second-turbo-0002',
    });
    assert.deepEqual(changed.body, { verified: true, passwordSet: true, revokedSessions: 1 });

    const oldPassword = await loginWith('change@corp.example', 'first-turbo-0001');
    assert.equal(oldPassword.status, 403, 'the old password stops working everywhere, not only here');
    assert.deepEqual(bodyOf(await phone.send('GET', VERIFY_SESSION_PATH)), { verified: false });
  });

  it('the guess budget closes after the last allowed failure and refuses even the right password', async () => {
    const client = await verifiedClient('budget@corp.example');
    assert.equal((await setPasswordOf(client, 'budget-turbo-0003')).status, 200);

    for (let press = 0; press < LOGIN_MAX_FAILURES; press += 1) {
      const attempt = await loginWith('budget@corp.example', 'wrong-but-long-enough');
      assert.deepEqual(attempt.body, { verified: false, reason: 'invalid_credentials' });
    }

    const locked = await loginWith('budget@corp.example', 'budget-turbo-0003');
    assert.equal(locked.status, 429);
    const body = bodyOf(locked);
    assert.equal(body.reason, 'rate_limited');
    assert.equal(typeof body.retryAfterMs === 'number' && body.retryAfterMs > 0, true);
  });

  it('only an administrator can reset, and a reset kills the password and every credential', async () => {
    const target = await verifiedClient('reset@corp.example');
    assert.equal((await setPasswordOf(target, 'reset-turbo-0004')).status, 200);

    const notAdmin = await verifiedClient('plain2@corp.example');
    const refused = await notAdmin.send('POST', ACCOUNT_ADMIN_RESET_PATH, { address: 'reset@corp.example' });
    assert.equal(refused.status, 403);
    assert.deepEqual(refused.body, { verified: false, reason: 'forbidden' });

    const chief = fresh();
    assert.equal(
      (
        await chief.send('POST', ACCOUNT_LOGIN_PATH, { address: ADMIN_ADDRESS, password: CHIEF_PASSWORD })
      ).status,
      200,
    );
    const reset = await chief.send('POST', ACCOUNT_ADMIN_RESET_PATH, { address: 'reset@corp.example' });
    assert.equal(reset.status, 200);
    assert.deepEqual(bodyOf(reset), { cleared: true, revoked: 1 });

    assert.deepEqual(bodyOf(await target.send('GET', VERIFY_SESSION_PATH)), { verified: false });
    assert.equal(
      (await loginWith('reset@corp.example', 'reset-turbo-0004')).status,
      403,
      'the account has to pass a code again before it can set a password',
    );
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
