import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { EPOCH_PATTERN, HISTORY_LIMIT, composeEntryId, seqOf } from '../shared/protocol';
import type { ChatEntry, Epoch, EntryId, HistoryMode } from '../shared/protocol';
import type { History, HistoryWindow } from './history';

const IN_MEMORY = ':memory:';
const EPOCH_KEY = 'epoch';
const ISSUED_KEY = 'issued';

interface Row {
  seq: number;
  sender_id: string;
  sender_name: string;
  body: string;
  sent_at: number;
  client_msg_id: string | null;
}

export function randomEpoch(): Epoch {
  const candidate = randomBytes(4).toString('hex');
  if (!EPOCH_PATTERN.test(candidate)) {
    throw new Error('產生不出合法的 epoch，隨機源行為異常。');
  }
  return candidate;
}

function readMeta(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

function writeMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, value);
}

function toEntry(row: Row, epoch: Epoch): ChatEntry {
  const base: ChatEntry = {
    id: composeEntryId(epoch, Number(row.seq)),
    senderId: row.sender_id,
    senderName: row.sender_name,
    text: row.body,
    sentAt: Number(row.sent_at),
  };
  return row.client_msg_id === null ? base : { ...base, clientMsgId: row.client_msg_id };
}

export function openSqliteHistory(path: string, limit = HISTORY_LIMIT): History {
  const persistent = path !== IN_MEMORY;
  if (persistent) {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const db = new DatabaseSync(path);

  db.exec(`create table if not exists meta (
             key text primary key,
             value text not null
           );
           create table if not exists message (
             seq integer primary key,
             sender_id text not null,
             sender_name text not null,
             body text not null,
             sent_at integer not null,
             client_msg_id text
           );`);

  const storedEpoch = readMeta(db, EPOCH_KEY);
  const epoch = storedEpoch ?? randomEpoch();
  if (storedEpoch === undefined) {
    writeMeta(db, EPOCH_KEY, epoch);
  }

  const highestStored = db.prepare('select coalesce(max(seq), 0) as top from message').get() as { top: number };
  const storedIssued = Number(readMeta(db, ISSUED_KEY) ?? '0');
  let issued = Math.max(Number(highestStored.top), Number.isNaN(storedIssued) ? 0 : storedIssued);
  if (issued > 0) {
    writeMeta(db, ISSUED_KEY, String(issued));
  }

  const selectAll = db.prepare('select seq, sender_id, sender_name, body, sent_at, client_msg_id from message order by seq asc');
  const selectAfter = db.prepare('select seq, sender_id, sender_name, body, sent_at, client_msg_id from message where seq > ? order by seq asc');
  const insertMessage = db.prepare(`insert into message (seq, sender_id, sender_name, body, sent_at, client_msg_id)
                                    values (?, ?, ?, ?, ?, ?)
                                    on conflict(seq) do update set
                                      sender_id = excluded.sender_id,
                                      sender_name = excluded.sender_name,
                                      body = excluded.body,
                                      sent_at = excluded.sent_at,
                                      client_msg_id = excluded.client_msg_id`);
  const prune = db.prepare('delete from message where seq <= ?');

  function rows(statement = selectAll): ChatEntry[] {
    return (statement.all() as unknown as Row[]).map((row) => toEntry(row, epoch));
  }

  return {
    epoch,
    nextId(): EntryId {
      issued += 1;
      writeMeta(db, ISSUED_KEY, String(issued));
      return composeEntryId(epoch, issued);
    },
    append(entry: ChatEntry): void {
      const seq = seqOf(entry.id);
      if (seq <= 0) {
        throw new Error(`寫入歷史需要合法的 id，收到 ${entry.id}`);
      }
      insertMessage.run(seq, entry.senderId, entry.senderName, entry.text, entry.sentAt, entry.clientMsgId ?? null);
      prune.run(issued - limit);
    },
    recover(knownSeq: number): HistoryWindow {
      const retained = rows();
      if (retained.length === 0) {
        return { mode: 'full' satisfies HistoryMode, entries: [] };
      }
      const oldest = seqOf(retained[0]?.id ?? '');
      if (knownSeq + 1 < oldest) {
        return { mode: 'full' satisfies HistoryMode, entries: retained };
      }
      return {
        mode: 'delta' satisfies HistoryMode,
        entries: (selectAfter.all(knownSeq) as unknown as Row[]).map((row) => toEntry(row, epoch)),
      };
    },
    recent(): ChatEntry[] {
      return rows();
    },
    size(): number {
      return (db.prepare('select count(*) as total from message').get() as { total: number }).total;
    },
  };
}
