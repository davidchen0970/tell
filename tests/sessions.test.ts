import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SESSION_BYTES, SESSION_MAX_PER_ADDRESS, SESSION_TTL_MS } from '../shared/protocol';
import { openDatabase } from '../server/database';
import { openSessions } from '../server/sessions';

const ADDR = 'reader@corp.example';
const OTHER = 'other@corp.example';

function harness(start = 1_700_000_000_000) {
  let clock = start;
  let sequence = 0;
  const db = openDatabase(':memory:');
  const sessions = openSessions(db, {
    now: () => clock,
    newToken: () => `token-${String(sequence += 1).padStart(12, '0')}`,
  });
  return {
    db,
    sessions,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('sign-in credentials', () => {
  it('an issued credential is recognised on the way back and resolves to its account', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);

    assert.notEqual(token, null);
    assert.equal(h.sessions.resolve(token)?.address, ADDR);
  });

  it('a credential is 32 bytes of random value, not a guessable sequence number', () => {
    const db = openDatabase(':memory:');
    const sessions = openSessions(db);
    const first = sessions.issue(ADDR);
    const second = sessions.issue(ADDR);

    assert.equal(Buffer.from(first, 'base64url').length, SESSION_BYTES);
    assert.notEqual(first, second);
  });

  it('the plaintext credential is nowhere to be found in the database', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);
    const rows = h.db.prepare('select token_hash, address from session').all();
    const dumped = JSON.stringify(rows);

    assert.equal(dumped.includes(token), false);
    assert.equal(Buffer.from((rows[0] as { token_hash: Uint8Array }).token_hash).length, 32);
    assert.equal(dumped.includes(ADDR), true, 'the address itself is kept, it is what groups credentials');
  });

  it('an unknown credential exchanges for nothing', () => {
    const h = harness();
    h.sessions.issue(ADDR);

    assert.equal(h.sessions.resolve('who-is-this-unknown-token'), null);
  });

  it('once expired it is no longer recognised, and its row is cleared out too', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);

    h.advance(SESSION_TTL_MS);

    assert.equal(h.sessions.resolve(token), null);
    assert.equal((h.db.prepare('select count(*) as total from session').get() as { total: number }).total, 0);
  });

  it('1 millisecond before expiry it is still valid', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);

    h.advance(SESSION_TTL_MS - 1);

    assert.equal(h.sessions.resolve(token)?.address, ADDR);
  });

  it('signing out invalidates only the 1 credential in hand', () => {
    const h = harness();
    const laptop = h.sessions.issue(ADDR);
    const phone = h.sessions.issue(ADDR);

    h.sessions.revoke(laptop);

    assert.equal(h.sessions.resolve(laptop), null);
    assert.equal(h.sessions.resolve(phone)?.address, ADDR);
  });

  it('signing out an unrecognised credential breaks nothing', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);

    h.sessions.revoke('never-issued-token-value');

    assert.equal(h.sessions.resolve(token)?.address, ADDR);
  });

  it('the 11th credential for one account evicts the oldest one', () => {
    const h = harness();
    const tokens: string[] = [];
    for (let index = 0; index < SESSION_MAX_PER_ADDRESS; index += 1) {
      tokens.push(h.sessions.issue(ADDR));
      h.advance(1);
    }
    assert.equal(h.sessions.count(ADDR), SESSION_MAX_PER_ADDRESS);

    const newest = h.sessions.issue(ADDR);

    assert.equal(h.sessions.count(ADDR), SESSION_MAX_PER_ADDRESS);
    assert.equal(h.sessions.resolve(tokens[0] ?? ''), null);
    assert.equal(h.sessions.resolve(tokens[1] ?? '')?.address, ADDR);
    assert.equal(h.sessions.resolve(newest)?.address, ADDR);
  });

  it('eviction looks only at the same account, and however many credentials another account holds, none are touched', () => {
    const h = harness();
    const mine: string[] = [];
    for (let index = 0; index < SESSION_MAX_PER_ADDRESS; index += 1) {
      mine.push(h.sessions.issue(ADDR));
      h.advance(1);
    }
    h.sessions.issue(OTHER);
    h.sessions.issue(OTHER);

    assert.equal(h.sessions.count(OTHER), 2);
    assert.equal(h.sessions.count(ADDR), SESSION_MAX_PER_ADDRESS);
    assert.equal(h.sessions.resolve(mine[0] ?? '')?.address, ADDR);
  });

  it('the next write clears out the expired rows in passing, leaving no garbage', () => {
    const h = harness();
    const stale = h.sessions.issue(ADDR);
    h.advance(SESSION_TTL_MS + 1);
    assert.equal(
      (h.db.prepare('select count(*) as total from session').get() as { total: number }).total,
      1,
      '還沒有人碰資料庫之前，那筆過期的還在',
    );

    h.sessions.issue(OTHER);

    assert.equal(h.sessions.count(ADDR), 0);
    assert.equal(h.sessions.resolve(stale), null);
  });

  it('an account that was never issued a credential counts 0', () => {
    const h = harness();

    assert.equal(h.sessions.count('ghost@corp.example'), 0);
  });
});
