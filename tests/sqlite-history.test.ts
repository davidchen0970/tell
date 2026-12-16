import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { SYSTEM_ROOM_HANDLE, composeEntryId, seqOf } from '../shared/protocol';
import { existsSync, readFileSync } from 'node:fs';
import type { ChatEntry } from '../shared/protocol';
import { openDatabase } from '../server/database';
import { migrateHistoryToRooms, openSqliteHistory } from '../server/sqlite-history';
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
    const history = openSqliteHistory(openDatabase(dbPath()), 'system');
    const window = history.recover(0);
    assert.equal(window.mode, 'full');
    assert.deepEqual(window.entries, []);
    assert.equal(history.size(), 0);
  });

  it('reopening the same file keeps the epoch, and the sequence number carries on from there', () => {
    const path = dbPath();
    const first = openSqliteHistory(openDatabase(path), 'system');
    first.append(entry(first, '第一則'));
    const lastSeq = seqOf(first.nextId());

    const second = openSqliteHistory(openDatabase(path), 'system');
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
    const kept = openSqliteHistory(openDatabase(dbPath()), 'system');
    kept.append(entry(kept, '舊資料庫的一則'));

    const fresh = openSqliteHistory(openDatabase(dbPath()), 'system');
    assert.notEqual(fresh.epoch, kept.epoch);
    assert.equal(fresh.size(), 0);
  });

  it('while the cursor is still inside the retained range only the delta comes back', () => {
    const history = openSqliteHistory(openDatabase(dbPath()), 'system');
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
    const history = openSqliteHistory(openDatabase(dbPath()), 'system', 3);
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
    const history = openSqliteHistory(openDatabase(dbPath()), 'system');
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
    const history = openSqliteHistory(openDatabase(dbPath()), 'system');
    history.append(entry(history, '沒有回執編號'));
    const [stored] = history.recent();
    assert.notStrictEqual(stored, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(stored, 'clientMsgId'), false);
    assert.equal(stored?.clientMsgId, undefined);
  });

  it('a message with clientMsgId is restored exactly as it was stored', () => {
    const history = openSqliteHistory(openDatabase(dbPath()), 'system');
    history.append(entry(history, '要認領的', 'c-42'));
    const [stored] = history.recent();
    assert.equal(stored?.clientMsgId, 'c-42');
  });

  it('writing the same id twice keeps only 1 copy', () => {
    const history = openSqliteHistory(openDatabase(dbPath()), 'system');
    const item = entry(history, '只出現一次');
    history.append(item);
    history.append(item);
    assert.equal(history.size(), 1);
    assert.equal(history.recent()[0]?.text, '只出現一次');
  });

  it('the id is made of epoch and sequence number, and after reopening it still splits back into the same 2 parts', () => {
    const path = dbPath();
    const history = openSqliteHistory(openDatabase(path), 'system');
    const item = entry(history, '可還原的');
    history.append(item);

    const reopened = openSqliteHistory(openDatabase(path), 'system');
    const [stored] = reopened.recent();
    assert.equal(stored?.id, composeEntryId(reopened.epoch, seqOf(item.id)));
    assert.equal(seqOf(stored?.id ?? ''), seqOf(item.id));
  });
});


describe('history is 1 sequence space per room', () => {
  it('two rooms in the same file count from 1 and carry their own restart token', () => {
    const path = dbPath();
    const db = openDatabase(path);
    const lobby = openSqliteHistory(db, 'system');
    const other = openSqliteHistory(db, 'room-b');

    assert.notEqual(lobby.epoch, other.epoch, 'a restart of 1 room must not look like a restart of the other');
    lobby.append(entry(lobby, '大廳 1'));
    lobby.append(entry(lobby, '大廳 2'));
    other.append(entry(other, '房間 B 1'));

    assert.equal(lobby.size(), 2);
    assert.equal(other.size(), 1, 'the counts never cross over');
    assert.deepEqual(other.recent().map((row) => row.text), ['房間 B 1']);
    assert.equal(seqOf(lobby.recent()[0]?.id ?? ''), 1);
    assert.equal(seqOf(other.recent()[0]?.id ?? ''), 1);
  });

  it('entry ids stay unique across rooms because each room owns its token', () => {
    const db = openDatabase(dbPath());
    const ids = new Set<string>();
    for (const room of ['a', 'b', 'c']) {
      const history = openSqliteHistory(db, room);
      for (let index = 0; index < 5; index += 1) {
        const id = history.nextId();
        assert.equal(ids.has(id), false, `id ${id} repeated in another room`);
        ids.add(id);
      }
    }
    assert.equal(ids.size, 15);
  });

  it('a room reopens with the token and the counter it had before', () => {
    const path = dbPath();
    const first = openSqliteHistory(openDatabase(path), 'room-x');
    first.append(entry(first, '重啟前'));
    const reopened = openSqliteHistory(openDatabase(path), 'room-x');
    assert.equal(reopened.epoch, first.epoch);
    const next = reopened.nextId();
    assert.equal(seqOf(next), 2, 'the sequence continues where the room left it');
  });
});

describe('the one-shot migration off the global sequence', () => {
  function legacyDatabase(): { db: ReturnType<typeof openDatabase>; path: string } {
    const path = dbPath();
    const db = openDatabase(path);
    db.exec(`create table meta (key text primary key, value text not null);
             create table message (
               seq integer primary key,
               sender_id text not null,
               sender_name text not null,
               body text not null,
               sent_at integer not null,
               client_msg_id text
             );
             insert into meta (key, value) values ('epoch', 'abcd1234'), ('issued', '2');
             insert into message (seq, sender_id, sender_name, body, sent_at, client_msg_id)
               values (1, 'm1', '舊使用者', '舊的第一則', 1700000000000, null),
                      (2, 'm2', '舊使用者二', '舊的第二則', 1700000000001, 'c2');`);
    return { db, path };
  }

  it('writes the old rows out before rebuilding, and reports what it did', () => {
    const { db, path } = legacyDatabase();
    const report = migrateHistoryToRooms(db, { databasePath: path, stamp: () => 1_700_000_000_000 });

    assert.equal(report.needed, true);
    assert.equal(report.exportedRows, 2);
    assert.notEqual(report.backupFile, null);
    assert.equal(existsSync(report.backupFile ?? ''), true);
    const backup = JSON.parse(readFileSync(report.backupFile ?? '', 'utf8')) as { messages: Array<{ body: string }> };
    assert.deepEqual(backup.messages.map((row) => row.body), ['舊的第一則', '舊的第二則']);

    const columns = db.prepare("select name from pragma_table_info('message')").all() as Array<{ name: string }>;
    assert.equal(columns.some((row) => row.name === 'room_handle'), true, 'the rebuilt table carries the room dimension');
    assert.equal((db.prepare('select count(*) as total from message').get() as { total: number }).total, 0);
  });

  it('runs once: a database already in the new shape is left alone', () => {
    const { db, path } = legacyDatabase();
    migrateHistoryToRooms(db, { databasePath: path, stamp: () => 1 });
    const second = migrateHistoryToRooms(db, { databasePath: path, stamp: () => 2 });
    assert.deepEqual(second, { needed: false, exportedRows: 0, backupFile: null, skippedReason: null });
  });

  it('a brand new database has nothing to migrate', () => {
    const report = migrateHistoryToRooms(openDatabase(dbPath()), { databasePath: ':memory:' });
    assert.equal(report.needed, false);
  });

  it('an in-memory database says plainly that nothing was kept, instead of pretending', () => {
    const db = openDatabase(':memory:');
    db.exec(`create table meta (key text primary key, value text not null);
             create table message (seq integer primary key, sender_id text not null, sender_name text not null,
                                   body text not null, sent_at integer not null, client_msg_id text);
             insert into message (seq, sender_id, sender_name, body, sent_at, client_msg_id)
               values (1, 'm1', '甲', '記憶體裡的一則', 1, null);`);
    const report = migrateHistoryToRooms(db, { databasePath: ':memory:' });
    assert.equal(report.needed, true);
    assert.equal(report.backupFile, null);
    assert.notEqual(report.skippedReason, null);
  });

  it('the system room is the room the single-room app used to be', () => {
    const db = openDatabase(dbPath());
    const history = openSqliteHistory(db, SYSTEM_ROOM_HANDLE);
    history.append(entry(history, '新格式的第一則'));
    assert.equal(history.size(), 1);
  });

  it('the reference a message was written under is read back by a later process', () => {
    const path = dbPath();
    const db = openDatabase(path);
    const history = openSqliteHistory(db, 'r_room');
    history.append(entry(history, '誰講的'), 'rAb12Cd3');
    db.close();

    // A new connection to the same file is what a restart is for this store.
    const reopened = openSqliteHistory(openDatabase(path), 'r_room');
    const window = reopened.recover(0);
    assert.equal(window.entries[0]?.authorRef, 'rAb12Cd3');
    assert.equal(
      window.entries[0]?.senderId,
      'm1',
      'the per-process id is still stored, but it is not what ownership rests on',
    );
  });

  it('a file written before the column existed still opens, and its rows read back without a reference', () => {
    const path = dbPath();
    const db = openDatabase(path);
    db.exec(`create table message (
               room_handle text not null,
               seq integer not null,
               sender_id text not null,
               sender_name text not null,
               body text not null,
               sent_at integer not null,
               client_msg_id text,
               primary key (room_handle, seq)
             );`);
    db.prepare(`insert into message (room_handle, seq, sender_id, sender_name, body, sent_at, client_msg_id)
                values ('r_old', 7, 'm3', '測試者', '舊的一則', 1700000000000, null)`).run();

    const history = openSqliteHistory(db, 'r_old');
    const window = history.recover(0);
    assert.equal(window.entries.length, 1, 'the old row survives the column being added');
    assert.equal(window.entries[0]?.authorRef, undefined, 'nothing is invented for a row that never had one');

    history.append(entry(history, '補上參照的一則'), 'rXy98Zw7');
    assert.equal(history.recover(0).entries.at(-1)?.authorRef, 'rXy98Zw7');
    db.close();
  });
});
