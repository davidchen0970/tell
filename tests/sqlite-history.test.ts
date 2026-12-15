import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { composeEntryId, seqOf } from '../shared/protocol';
import type { ChatEntry } from '../shared/protocol';
import { openDatabase } from '../server/database';
import { openSqliteHistory } from '../server/sqlite-history';
import type { History } from '../server/history';

const dirs: string[] = [];

function dbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tell-history-'));
  dirs.push(dir);
  return join(dir, 'tell.db');
}

function entry(history: History, text: string, clientMsgId?: string): ChatEntry {
  const base: ChatEntry = {
    id: history.nextId(),
    senderId: 'm1',
    senderName: '測試者',
    text,
    sentAt: 1_700_000_000_000,
  };
  return clientMsgId === undefined ? base : { ...base, clientMsgId };
}

after(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('SQLite history store', () => {
  it('an empty store returns a full window with an empty array', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    const window = history.recover(0);
    assert.equal(window.mode, 'full');
    assert.deepEqual(window.entries, []);
    assert.equal(history.size(), 0);
  });

  it('reopening the same file keeps the epoch, and the sequence number carries on from there', () => {
    const path = dbPath();
    const first = openSqliteHistory(openDatabase(path));
    first.append(entry(first, '第一則'));
    const lastSeq = seqOf(first.nextId());

    const second = openSqliteHistory(openDatabase(path));
    assert.equal(second.epoch, first.epoch);
    const continued = entry(second, '重啟後的一則');
    assert.ok(seqOf(continued.id) > lastSeq, `序號要繼續往上走，收到 ${continued.id}`);
    second.append(continued);
    assert.deepEqual(
      second.recent().map((item) => item.text),
      ['第一則', '重啟後的一則'],
    );
  });

  it('a different database has a different epoch, and lineage that does not match is not taken for the same history', () => {
    const kept = openSqliteHistory(openDatabase(dbPath()));
    kept.append(entry(kept, '舊資料庫的一則'));

    const fresh = openSqliteHistory(openDatabase(dbPath()));
    assert.notEqual(fresh.epoch, kept.epoch);
    assert.equal(fresh.size(), 0);
  });

  it('while the cursor is still inside the retained range only the delta comes back', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    const first = entry(history, '第一則');
    history.append(first);
    const second = entry(history, '第二則');
    history.append(second);

    const window = history.recover(seqOf(first.id));
    assert.equal(window.mode, 'delta');
    assert.deepEqual(
      window.entries.map((item) => item.text),
      ['第二則'],
    );
  });

  it('when the cursor is older than the retained range the gap cannot be told, so the answer falls back to the full window', () => {
    const history = openSqliteHistory(openDatabase(dbPath()), 3);
    const ids: string[] = [];
    for (const text of ['一', '二', '三', '四', '五']) {
      const item = entry(history, text);
      ids.push(item.id);
      history.append(item);
    }
    assert.equal(history.size(), 3);

    const window = history.recover(seqOf(ids[0] ?? ''));
    assert.equal(window.mode, 'full');
    assert.deepEqual(
      window.entries.map((item) => item.text),
      ['三', '四', '五'],
    );
  });

  it('taking a number without writing leaves a hole, and gap detection is still correct', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    const first = entry(history, '第一則');
    history.append(first);
    const burned = history.nextId();
    const third = entry(history, '第三則');
    history.append(third);

    assert.equal(seqOf(third.id), seqOf(burned) + 1);
    assert.deepEqual(
      history.recent().map((item) => item.text),
      ['第一則', '第三則'],
    );
    const window = history.recover(seqOf(first.id));
    assert.equal(window.mode, 'delta');
    assert.deepEqual(
      window.entries.map((item) => item.text),
      ['第三則'],
    );
  });

  it('a message without clientMsgId does not gain an extra undefined field', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    history.append(entry(history, '沒有回執編號'));
    const [stored] = history.recent();
    assert.notStrictEqual(stored, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(stored, 'clientMsgId'), false);
    assert.equal(stored?.clientMsgId, undefined);
  });

  it('a message with clientMsgId is restored exactly as it was stored', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    history.append(entry(history, '要認領的', 'c-42'));
    const [stored] = history.recent();
    assert.equal(stored?.clientMsgId, 'c-42');
  });

  it('writing the same id twice keeps only 1 copy', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    const item = entry(history, '只出現一次');
    history.append(item);
    history.append(item);
    assert.equal(history.size(), 1);
    assert.equal(history.recent()[0]?.text, '只出現一次');
  });

  it('the id is made of epoch and sequence number, and after reopening it still splits back into the same 2 parts', () => {
    const path = dbPath();
    const history = openSqliteHistory(openDatabase(path));
    const item = entry(history, '可還原的');
    history.append(item);

    const reopened = openSqliteHistory(openDatabase(path));
    const [stored] = reopened.recent();
    assert.equal(stored?.id, composeEntryId(reopened.epoch, seqOf(item.id)));
    assert.equal(seqOf(stored?.id ?? ''), seqOf(item.id));
  });
});
