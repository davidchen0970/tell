import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openAccounts } from '../server/accounts';
import type { Mailer } from '../server/mailer';
import { openSessions } from '../server/sessions';
import { openDatabase } from '../server/database';
import { LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS } from '../shared/protocol';

const PASSWORD = 'muted-turbo-ferret-42';
const OWNER = 'owner@corp.example';
const OUTSIDER = 'other@corp.example';
const ADMIN = 'chief@corp.example';

const silentMailer: Mailer = { send: () => {} };

function fakeKdf() {
  return {
    hash: async (password: string) => `fake$${password}`,
    verify: async (password: string, stored: string) => stored === `fake$${password}`,
  };
}

function harness(addresses: readonly string[] = []) {
  let clock = 1_700_000_000_000;
  let sequence = 0;
  const db = openDatabase(':memory:');
  const accounts = openAccounts(db, {
    mailer: silentMailer,
    administratorAddresses: addresses,
    now: () => clock,
    newCode: () => String(100_000 + (sequence += 1)),
    ...fakeKdf(),
  });
  return {
    accounts,
    db,
    advance: (ms: number) => {
      clock += ms;
    },
    verifyCode(address: string) {
      accounts.request(address, 'source');
      const code = String(100_000 + sequence);
      const outcome = accounts.confirm(address, code);
      assert.equal(outcome.ok, true, 'the code the harness just issued must confirm');
    },
  };
}

function auditRows(db: ReturnType<typeof openDatabase>, action: string) {
  return db
    .prepare('select actor, action, target from account_audit where action = ? order by at asc')
    .all(action) as Array<{ actor: string; action: string; target: string }>;
}

describe('account roles and migration', () => {
  it('gains the 3 columns without losing a row that predates them', () => {
    const db = openDatabase(':memory:');
    db.exec(`create table account (address text primary key, created_at integer not null, verified_at integer);
             insert into account (address, created_at, verified_at) values ('old@corp.example', 11, 22);`);
    const accounts = openAccounts(db, { mailer: silentMailer, ...fakeKdf() });
    assert.deepEqual(accounts.view('old@corp.example'), {
      verifiedAt: 22,
      role: 'member',
      hasPassword: false,
      displayName: null,
    });
    assert.equal(accounts.isAdministrator('old@corp.example'), false);
  });

  it('promotes the address named at startup when it first confirms a code, and nobody else', () => {
    const h = harness([ADMIN]);
    h.verifyCode(ADMIN);
    h.verifyCode(OUTSIDER);
    assert.equal(h.accounts.view(ADMIN)?.role, 'admin');
    assert.equal(h.accounts.view(ADMIN)?.hasPassword, false, 'an administrator still has to set a password');
    assert.equal(h.accounts.view(OUTSIDER)?.role, 'member');
    assert.deepEqual(auditRows(h.db, 'grant_admin').map((row) => [row.actor, row.target]), [
      ['startup', ADMIN],
    ]);
  });

  it('reports no view for an address that never verified, so callers cannot treat it as an account', () => {
    const h = harness();
    h.accounts.request(OWNER, 'source');
    assert.equal(h.accounts.view(OWNER), null);
  });
});

describe('password login rules', () => {
  it('sets a password only on a verified address, and says so by refusing the unverified one', async () => {
    const h = harness();
    h.accounts.request(OWNER, 'source');
    assert.deepEqual(await h.accounts.setPassword(OWNER, PASSWORD), {
      ok: false,
      reason: 'invalid_credentials',
    });
    h.verifyCode(OWNER);
    assert.deepEqual(await h.accounts.setPassword(OWNER, PASSWORD), { ok: true });
    assert.equal(h.accounts.view(OWNER)?.hasPassword, true);
  });

  it('a wrong password and an unknown address answer the same thing, with the same field names', async () => {
    const h = harness();
    h.verifyCode(OWNER);
    await h.accounts.setPassword(OWNER, PASSWORD);
    const wrong = await h.accounts.login(OWNER, 'not-the-password-at-all');
    const unknown = await h.accounts.login(OUTSIDER, PASSWORD);
    assert.deepEqual(wrong, unknown);
    assert.deepEqual(wrong, { ok: false, reason: 'invalid_credentials' });
  });

  it('the budget is 10 failures, and the 11th press is refused even with the right password', async () => {
    const h = harness();
    h.verifyCode(OWNER);
    await h.accounts.setPassword(OWNER, PASSWORD);
    for (let press = 0; press < LOGIN_MAX_FAILURES; press += 1) {
      assert.deepEqual(await h.accounts.login(OWNER, 'wrong'), { ok: false, reason: 'invalid_credentials' });
    }
    assert.deepEqual(await h.accounts.login(OWNER, PASSWORD), {
      ok: false,
      reason: 'rate_limited',
      retryAfterMs: LOGIN_WINDOW_MS,
    });
  });

  it('the window restarting is what makes the lockout temporary, not a permanent lock', async () => {
    const h = harness();
    h.verifyCode(OWNER);
    await h.accounts.setPassword(OWNER, PASSWORD);
    for (let press = 0; press < LOGIN_MAX_FAILURES; press += 1) {
      await h.accounts.login(OWNER, 'wrong');
    }
    h.advance(LOGIN_WINDOW_MS);
    assert.deepEqual(await h.accounts.login(OWNER, PASSWORD), {
      ok: true,
      verifiedAt: h.accounts.view(OWNER)?.verifiedAt,
      role: 'member',
    });
  });

  it('a successful login clears the failures, so 9 bad tries a day forever is not a lockout', async () => {
    const h = harness();
    h.verifyCode(OWNER);
    await h.accounts.setPassword(OWNER, PASSWORD);
    for (let press = 0; press < LOGIN_MAX_FAILURES - 1; press += 1) {
      await h.accounts.login(OWNER, 'wrong');
    }
    assert.equal((await h.accounts.login(OWNER, PASSWORD)).ok, true);
    for (let press = 0; press < LOGIN_MAX_FAILURES - 1; press += 1) {
      await h.accounts.login(OWNER, 'wrong');
    }
    assert.deepEqual(await h.accounts.login(OWNER, 'wrong'), {
      ok: false,
      reason: 'invalid_credentials',
    });
  });

  it('an account that has no password cannot be logged into with any password', async () => {
    const h = harness();
    h.verifyCode(OWNER);
    assert.deepEqual(await h.accounts.login(OWNER, PASSWORD), {
      ok: false,
      reason: 'invalid_credentials',
    });
    assert.equal(await h.accounts.matchesPassword(OWNER, PASSWORD), false);
  });

  it('changing a password requires the previous one to have matched, and the record says which of the 2 happened', async () => {
    const h = harness();
    h.verifyCode(OWNER);
    await h.accounts.setPassword(OWNER, PASSWORD);
    assert.equal(await h.accounts.matchesPassword(OWNER, PASSWORD), true);
    assert.equal(await h.accounts.matchesPassword(OWNER, 'other-password-entirely'), false);
    await h.accounts.setPassword(OWNER, 'second-muted-turbo-42');
    assert.deepEqual(
      auditRows(h.db, 'password_set').map((row) => row.actor),
      [OWNER],
    );
    assert.deepEqual(
      auditRows(h.db, 'password_changed').map((row) => row.actor),
      [OWNER],
    );
    assert.equal(await h.accounts.matchesPassword(OWNER, PASSWORD), false, 'the old value stops working');
    assert.equal(await h.accounts.matchesPassword(OWNER, 'second-muted-turbo-42'), true);
  });

  it('an administrator reset removes the password and the record names actor and target', async () => {
    const h = harness([ADMIN]);
    h.verifyCode(ADMIN);
    h.verifyCode(OWNER);
    await h.accounts.setPassword(OWNER, PASSWORD);
    assert.equal(h.accounts.clearPassword(OWNER), true);
    h.accounts.recordAdminAction(ADMIN, 'password_reset', OWNER);
    assert.equal(h.accounts.isAdministrator(OWNER), false);
    assert.equal(await h.accounts.matchesPassword(OWNER, PASSWORD), false);
    assert.deepEqual(
      auditRows(h.db, 'password_reset').map((row) => [row.actor, row.action, row.target]),
      [[ADMIN, 'password_reset', OWNER]],
    );
    assert.equal(h.accounts.clearPassword('nobody@corp.example'), false);
  });

  it('the shipped wiring uses the real key derivation, so a fake in these tests cannot hide a mistake', async () => {
    let clock = 1_700_000_000_000;
    let sequence = 0;
    const accounts = openAccounts(openDatabase(':memory:'), {
      mailer: silentMailer,
      now: () => (clock += 1),
      newCode: () => String(200_000 + (sequence += 1)),
    });
    accounts.request(OWNER, 'source');
    assert.equal(accounts.confirm(OWNER, String(200_000 + sequence)).ok, true);
    assert.deepEqual(await accounts.setPassword(OWNER, PASSWORD), { ok: true });
    assert.equal((await accounts.login(OWNER, PASSWORD)).ok, true);
    assert.equal((await accounts.login(OWNER, 'wrong-password-here')).ok, false);
  });
});

describe('credential revocation', () => {
  it('revoking others keeps exactly the credential in hand', () => {
    const db = openDatabase(':memory:');
    const sessions = openSessions(db);
    const first = sessions.issue(OWNER);
    const second = sessions.issue(OWNER);
    const third = sessions.issue(OWNER);
    assert.equal(sessions.count(OWNER), 3);
    assert.equal(sessions.revokeOthers(OWNER, second), 2);
    assert.equal(sessions.resolve(second)?.address, OWNER);
    assert.equal(sessions.resolve(first), null);
    assert.equal(sessions.resolve(third), null);
  });

  it('a reset logs the account out everywhere, including the browser that is open right now', () => {
    const db = openDatabase(':memory:');
    const sessions = openSessions(db);
    sessions.issue(OWNER);
    sessions.issue(OWNER);
    sessions.issue(OUTSIDER);
    assert.equal(sessions.revokeAll(OWNER), 2);
    assert.equal(sessions.count(OWNER), 0);
    assert.equal(sessions.count(OUTSIDER), 1);
  });
});
