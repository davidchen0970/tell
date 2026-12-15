import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openDatabase } from '../server/database';
import { openAccounts } from '../server/accounts';
import type { Mailer } from '../server/mailer';
import {
  VERIFY_CODE_TTL_MS,
  VERIFY_MAX_ATTEMPTS,
  VERIFY_REQUEST_INTERVAL_MS,
  VERIFY_SOURCE_HOURLY_LIMIT,
  VERIFY_WINDOW_MS,
} from '../shared/protocol';

interface Sent {
  address: string;
  code: string;
}

function harness(start = 1_700_000_000_000) {
  const sent: Sent[] = [];
  let clock = start;
  let sequence = 0;
  const mailer: Mailer = {
    send(address, code) {
      sent.push({ address, code });
    },
  };
  const db = openDatabase(':memory:');
  const accounts = openAccounts(db, {
    mailer,
    now: () => clock,
    newCode: () => String(100_000 + (sequence += 1)),
  });
  return {
    accounts,
    db,
    sent,
    advance: (ms: number) => {
      clock += ms;
    },
    lastCode: () => sent[sent.length - 1]?.code ?? '',
  };
}

const NORMALIZED = 'reader.example+tag@mail-corp.com';

describe('accounts and verification codes', () => {
  it('requesting sends a 6 digit verification code through the mailer interface', () => {
    const h = harness();
    const outcome = h.accounts.request(NORMALIZED, '127.0.0.1');
    assert.equal(outcome.ok, true);
    assert.equal(h.sent.length, 1);
    assert.match(h.lastCode(), /^\d{6}$/);
  });

  it('the correct verification code puts the address into the verified state', () => {
    const h = harness();
    h.accounts.request(NORMALIZED, '127.0.0.1');
    const outcome = h.accounts.confirm(NORMALIZED, h.lastCode());
    assert.equal(outcome.ok, true);
    assert.equal(h.accounts.verifiedAt(NORMALIZED), 1_700_000_000_000);
  });

  it('the same verification code cannot be used a 2nd time', () => {
    const h = harness();
    h.accounts.request(NORMALIZED, '127.0.0.1');
    const code = h.lastCode();
    assert.equal(h.accounts.confirm(NORMALIZED, code).ok, true);
    const again = h.accounts.confirm(NORMALIZED, code);
    assert.equal(again.ok, false);
    assert.equal(again.reason, 'invalid_code');
  });

  it('once the validity period is exceeded the verification code is void', () => {
    const h = harness();
    h.accounts.request(NORMALIZED, '127.0.0.1');
    const code = h.lastCode();
    h.advance(VERIFY_CODE_TTL_MS + 1);
    assert.equal(h.accounts.confirm(NORMALIZED, code).ok, false);
  });

  it('after the wrong attempts are exhausted, confirming fails even when the verification code is correct', () => {
    const h = harness();
    h.accounts.request(NORMALIZED, '127.0.0.1');
    const code = h.lastCode();
    for (let attempt = 0; attempt < VERIFY_MAX_ATTEMPTS; attempt += 1) {
      assert.equal(h.accounts.confirm(NORMALIZED, '000000').ok, false);
    }
    assert.equal(h.accounts.confirm(NORMALIZED, code).ok, false);
  });

  it('an unknown address and a wrong verification code give exactly the same response shape', () => {
    const h = harness();
    h.accounts.request(NORMALIZED, '127.0.0.1');
    const wrongCode = h.accounts.confirm(NORMALIZED, '000000');
    const unknownAddress = h.accounts.confirm('nobody@example.com', '123456');
    assert.deepEqual(unknownAddress, wrongCode);
  });

  it('a repeat request within 60 seconds is rate limited and reports how long to wait', () => {
    const h = harness();
    assert.equal(h.accounts.request(NORMALIZED, '127.0.0.1').ok, true);
    const second = h.accounts.request(NORMALIZED, '127.0.0.1');
    assert.equal(second.ok, false);
    assert.equal(second.reason, 'rate_limited');
    assert.equal(second.retryAfterMs, VERIFY_REQUEST_INTERVAL_MS);

    h.advance(VERIFY_REQUEST_INTERVAL_MS);
    assert.equal(h.accounts.request(NORMALIZED, '127.0.0.1').ok, true);
  });

  it('the hourly cap for one address is 5 requests', () => {
    const h = harness();
    for (let round = 0; round < 5; round += 1) {
      assert.equal(h.accounts.request(NORMALIZED, '127.0.0.1').ok, true, `第 ${String(round + 1)} 次應該放行`);
      h.advance(VERIFY_REQUEST_INTERVAL_MS);
    }
    const sixth = h.accounts.request(NORMALIZED, '127.0.0.1');
    assert.equal(sixth.ok, false);
    assert.equal(sixth.reason, 'rate_limited');

    h.advance(VERIFY_WINDOW_MS);
    assert.equal(h.accounts.request(NORMALIZED, '127.0.0.1').ok, true);
  });

  it('the hourly cap for one source is 20 requests, counted separately from the address', () => {
    const h = harness();
    for (let index = 0; index < VERIFY_SOURCE_HOURLY_LIMIT; index += 1) {
      const outcome = h.accounts.request(`person${String(index)}@example.com`, '10.0.0.9');
      assert.equal(outcome.ok, true);
      h.advance(1);
    }
    const blocked = h.accounts.request('person99@example.com', '10.0.0.9');
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'rate_limited');

    const otherSource = h.accounts.request('person99@example.com', '10.0.0.10');
    assert.equal(otherSource.ok, true);
  });

  it('the plaintext verification code is nowhere to be found in the database', () => {
    const h = harness();
    h.accounts.request(NORMALIZED, '127.0.0.1');
    const code = h.lastCode();
    const rows = h.db.prepare('select code_hash from pending_code').all() as { code_hash: Uint8Array }[];
    const stored = Buffer.from(rows[0]?.code_hash ?? new Uint8Array());
    assert.equal(stored.length, 32);
    assert.equal(stored.toString('utf8').includes(code), false);
    const dumped = h.db.prepare('select * from pending_code').all();
    assert.equal(JSON.stringify(dumped).includes(code), false);
  });

  it('requesting again invalidates the previous verification code', () => {
    const h = harness();
    h.accounts.request(NORMALIZED, '127.0.0.1');
    const stale = h.lastCode();
    h.advance(VERIFY_REQUEST_INTERVAL_MS);
    h.accounts.request(NORMALIZED, '127.0.0.1');
    assert.equal(h.accounts.confirm(NORMALIZED, stale).ok, false);
    assert.equal(h.accounts.confirm(NORMALIZED, h.lastCode()).ok, true);
  });

  it('a verification code is bound to its address, so a code issued to another address does not pass', () => {
    const h = harness();
    h.accounts.request('a@example.com', '127.0.0.1');
    const codeForA = h.lastCode();
    h.advance(VERIFY_REQUEST_INTERVAL_MS);
    h.accounts.request('b@example.com', '127.0.0.1');
    assert.equal(h.accounts.confirm('b@example.com', codeForA).ok, false);
  });

  it('an address that never requested one still reports as unverified', () => {
    const h = harness();
    assert.equal(h.accounts.verifiedAt('ghost@example.com'), null);
  });
});
