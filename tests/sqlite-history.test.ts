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

describe('SQLite 歷史存放', () => {
  it('空的存放回全量空陣列', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    const window = history.recover(0);
    assert.equal(window.mode, 'full');
    assert.deepEqual(window.entries, []);
    assert.equal(history.size(), 0);
  });

  it('同一個檔案重開後沿用 epoch，序號也接續', () => {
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

  it('換過資料庫時 epoch 不同，對不上的血緣不會被當成同一份歷史', () => {
    const kept = openSqliteHistory(openDatabase(dbPath()));
    kept.append(entry(kept, '舊資料庫的一則'));

    const fresh = openSqliteHistory(openDatabase(dbPath()));
    assert.notEqual(fresh.epoch, kept.epoch);
    assert.equal(fresh.size(), 0);
  });

  it('游標仍在保留範圍內時只回增量', () => {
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

  it('游標早於保留範圍時無法判斷缺口，改回全量', () => {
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

  it('取了號卻沒寫入時留下洞，判斷缺口仍然正確', () => {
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

  it('沒有 clientMsgId 的訊息不會多出一個 undefined 欄位', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    history.append(entry(history, '沒有回執編號'));
    const [stored] = history.recent();
    assert.notStrictEqual(stored, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(stored, 'clientMsgId'), false);
    assert.equal(stored?.clientMsgId, undefined);
  });

  it('帶 clientMsgId 的訊息原樣還原', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    history.append(entry(history, '要認領的', 'c-42'));
    const [stored] = history.recent();
    assert.equal(stored?.clientMsgId, 'c-42');
  });

  it('同一個 id 重複寫入只留一份', () => {
    const history = openSqliteHistory(openDatabase(dbPath()));
    const item = entry(history, '只出現一次');
    history.append(item);
    history.append(item);
    assert.equal(history.size(), 1);
    assert.equal(history.recent()[0]?.text, '只出現一次');
  });

  it('id 由 epoch 與序號組成，重開後仍然可拆回同樣的兩段', () => {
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
