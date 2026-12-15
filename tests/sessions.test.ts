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

describe('登入憑證', () => {
  it('發出去的憑證認得回來，並帶回對應的帳號', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);

    assert.notEqual(token, null);
    assert.equal(h.sessions.resolve(token)?.address, ADDR);
  });

  it('憑證是 32 個位元組的隨機值，不是可猜的序號', () => {
    const db = openDatabase(':memory:');
    const sessions = openSessions(db);
    const first = sessions.issue(ADDR);
    const second = sessions.issue(ADDR);

    assert.equal(Buffer.from(first, 'base64url').length, SESSION_BYTES);
    assert.notEqual(first, second);
  });

  it('資料庫裡找不到明文憑證', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);
    const rows = h.db.prepare('select token_hash, address from session').all();
    const dumped = JSON.stringify(rows);

    assert.equal(dumped.includes(token), false);
    assert.equal(Buffer.from((rows[0] as { token_hash: Uint8Array }).token_hash).length, 32);
    assert.equal(dumped.includes(ADDR), true, '地址本身是要留下來分組的');
  });

  it('不明憑證換不到任何東西', () => {
    const h = harness();
    h.sessions.issue(ADDR);

    assert.equal(h.sessions.resolve('who-is-this-unknown-token'), null);
  });

  it('到期後認不出來，那筆資料也一併清掉', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);

    h.advance(SESSION_TTL_MS);

    assert.equal(h.sessions.resolve(token), null);
    assert.equal((h.db.prepare('select count(*) as total from session').get() as { total: number }).total, 0);
  });

  it('到期前 1 毫秒仍然有效', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);

    h.advance(SESSION_TTL_MS - 1);

    assert.equal(h.sessions.resolve(token)?.address, ADDR);
  });

  it('簽出只失效手上這 1 份', () => {
    const h = harness();
    const laptop = h.sessions.issue(ADDR);
    const phone = h.sessions.issue(ADDR);

    h.sessions.revoke(laptop);

    assert.equal(h.sessions.resolve(laptop), null);
    assert.equal(h.sessions.resolve(phone)?.address, ADDR);
  });

  it('簽出不認識的憑證不會弄壞任何事', () => {
    const h = harness();
    const token = h.sessions.issue(ADDR);

    h.sessions.revoke('never-issued-token-value');

    assert.equal(h.sessions.resolve(token)?.address, ADDR);
  });

  it('同一帳號的第 11 份擠掉最舊的那份', () => {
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

  it('淘汰只看同一個帳號，別人幾份都不受影響', () => {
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

  it('下次發言順手清掉已過期的，不留垃圾', () => {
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

  it('沒發過憑證的帳號計數是 0', () => {
    const h = harness();

    assert.equal(h.sessions.count('ghost@corp.example'), 0);
  });
});
