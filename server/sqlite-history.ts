import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { EPOCH_PATTERN, HISTORY_LIMIT, composeEntryId, seqOf } from '../shared/protocol';
import type { ChatEntry, Epoch, EntryId, HistoryMode } from '../shared/protocol';
import type { MemberRef } from './member-refs';
import type { History, HistoryWindow, StoredChatEntry } from './history';

const EPOCH_SUFFIX = 'epoch';
const ISSUED_SUFFIX = 'issued';
const LEGACY_EPOCH_KEY = 'epoch';
const LEGACY_ISSUED_KEY = 'issued';
const ROOM_COLUMN = 'room_handle';

const META_SCHEMA = `create table if not exists meta (
             key text primary key,
             value text not null
           );`;

const SENDER_REF_COLUMN = 'sender_ref';

const MESSAGE_SCHEMA = `create table if not exists message (
             room_handle text not null,
             seq integer not null,
             sender_id text not null,
             sender_ref text,
             sender_name text not null,
             body text not null,
             sent_at integer not null,
             client_msg_id text,
             primary key (room_handle, seq)
           );
           create index if not exists message_room_seq on message (room_handle, seq);`;

interface Row {
  seq: number;
  sender_id: string;
  sender_ref: string | null;
  sender_name: string;
  body: string;
  sent_at: number;
  client_msg_id: string | null;
}

export interface MigrationReport {
  needed: boolean;
  exportedRows: number;
  backupFile: string | null;
  skippedReason: string | null;
}

export function randomEpoch(): Epoch {
  const candidate = randomBytes(4).toString('hex');
  if (!EPOCH_PATTERN.test(candidate)) {
    throw new Error('產生不出合法的 epoch，隨機源行為異常。');
  }
  return candidate;
}

function metaKey(room: string, suffix: string): string {
  return `${suffix}:${room}`;
}

function readMeta(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

function writeMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, value);
}

function toEntry(row: Row, epoch: Epoch): StoredChatEntry {
  const base: StoredChatEntry = {
    id: composeEntryId(epoch, Number(row.seq)),
    senderId: row.sender_id,
    senderName: row.sender_name,
    text: row.body,
    sentAt: Number(row.sent_at),
  };
  const withAuthor: StoredChatEntry =
    row.sender_ref === null || row.sender_ref === undefined
      ? base
      : { ...base, authorRef: row.sender_ref };
  return row.client_msg_id === null ? withAuthor : { ...withAuthor, clientMsgId: row.client_msg_id };
}

/** 既有的資料庫檔案不會因為_schema 字串變了_就長出新欄位，所以要自己補。 */
function ensureSenderRefColumn(db: DatabaseSync): void {
  if (!tableExists(db, 'message')) {
    return;
  }
  const columns = db.prepare("select name from pragma_table_info('message')").all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === SENDER_REF_COLUMN)) {
    db.exec(`alter table message add column ${SENDER_REF_COLUMN} text`);
  }
}

function hasRoomColumn(db: DatabaseSync): boolean {
  const rows = db.prepare("select name from pragma_table_info('message')").all() as Array<{ name: string }>;
  return rows.some((row) => row.name === ROOM_COLUMN);
}

function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db.prepare('select 1 as found from sqlite_master where type = ? and name = ?').get('table', table) as
    | { found: number }
    | undefined;
  return row !== undefined;
}

export function migrateHistoryToRooms(
  db: DatabaseSync,
  options: { databasePath: string; backupDirectory?: string; stamp?: () => number } = {
    databasePath: ':memory:',
  },
): MigrationReport {
  db.exec(META_SCHEMA);
  const hadTable = tableExists(db, 'message');
  if (!hadTable || hasRoomColumn(db)) {
    return { needed: false, exportedRows: 0, backupFile: null, skippedReason: null };
  }

  const rows = db.prepare(`select seq, sender_id, sender_name, body, sent_at, client_msg_id
                           from message order by seq asc`).all() as unknown as Row[];

  let backupFile: string | null = null;
  let skippedReason: string | null = null;
  const directory = options.backupDirectory ?? options.databasePath;

  if (options.databasePath === ':memory:' || directory === undefined || directory.length === 0) {
    skippedReason = '記憶體資料庫沒有對應的目錄，舊紀錄隨進程一起消失';
  } else {
    const where = existsSync(directory) && !directory.endsWith('.db') ? directory : dirnameOf(directory);
    const stamp = (options.stamp?.() ?? Date.now()).toString();
    const target = join(where, `history-before-rooms-${stamp}.json`);
    try {
      writeFileSync(target, `${JSON.stringify({ migratedAt: stamp, messages: rows }, null, 2)}\n`, 'utf8');
      backupFile = target;
    } catch {
      skippedReason = '寫不出備份檔，仍然繼續遷移：舊格式已經無法保留';
    }
  }

  db.exec('drop table message');
  db.exec(MESSAGE_SCHEMA);
  db.prepare('delete from meta where key in (?, ?)').run(LEGACY_EPOCH_KEY, LEGACY_ISSUED_KEY);

  return { needed: true, exportedRows: rows.length, backupFile, skippedReason };
}

function dirnameOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index > 0 ? path.slice(0, index) : '.';
}

export function openSqliteHistory(
  db: DatabaseSync,
  room: string,
  limit = HISTORY_LIMIT,
): History {
  db.exec(META_SCHEMA);
  db.exec(MESSAGE_SCHEMA);

  const epochKey = metaKey(room, EPOCH_SUFFIX);
  const issuedKey = metaKey(room, ISSUED_SUFFIX);

  const storedEpoch = readMeta(db, epochKey);
  const epoch = storedEpoch ?? randomEpoch();
  if (storedEpoch === undefined) {
    writeMeta(db, epochKey, epoch);
  }

  const highestStored = db.prepare(`select coalesce(max(seq), 0) as top from message where room_handle = ?`).get(room) as { top: number };
  const storedIssued = Number(readMeta(db, issuedKey) ?? '0');
  let issued = Math.max(Number(highestStored.top), Number.isNaN(storedIssued) ? 0 : storedIssued);
  if (issued > 0) {
    writeMeta(db, issuedKey, String(issued));
  }

  ensureSenderRefColumn(db);

  const selectAll = db.prepare(`select seq, sender_id, sender_ref, sender_name, body, sent_at, client_msg_id
                                from message where room_handle = ? order by seq asc`);
  const selectAfter = db.prepare(`select seq, sender_id, sender_ref, sender_name, body, sent_at, client_msg_id
                                  from message where room_handle = ? and seq > ? order by seq asc`);
  const insertMessage = db.prepare(`insert into message (room_handle, seq, sender_id, sender_ref, sender_name, body, sent_at, client_msg_id)
                                    values (?, ?, ?, ?, ?, ?, ?, ?)
                                    on conflict(room_handle, seq) do update set
                                      sender_id = excluded.sender_id,
                                      sender_ref = excluded.sender_ref,
                                      sender_name = excluded.sender_name,
                                      body = excluded.body,
                                      sent_at = excluded.sent_at,
                                      client_msg_id = excluded.client_msg_id`);
  const prune = db.prepare('delete from message where room_handle = ? and seq <= ?');
  const countRoom = db.prepare('select count(*) as total from message where room_handle = ?');

  function rows(after?: number): StoredChatEntry[] {
    const found = after === undefined ? selectAll.all(room) : selectAfter.all(room, after);
    return (found as unknown as Row[]).map((row) => toEntry(row, epoch));
  }

  return {
    epoch,
    nextId(): EntryId {
      issued += 1;
      writeMeta(db, issuedKey, String(issued));
      return composeEntryId(epoch, issued);
    },
    append(entry: ChatEntry, authorRef?: MemberRef): void {
      const seq = seqOf(entry.id);
      if (seq <= 0) {
        throw new Error(`寫入歷史需要合法的 id，收到 ${entry.id}`);
      }
      insertMessage.run(
        room,
        seq,
        entry.senderId,
        authorRef ?? null,
        entry.senderName,
        entry.text,
        entry.sentAt,
        entry.clientMsgId ?? null,
      );
      prune.run(room, issued - limit);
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
        entries: rows(knownSeq),
      };
    },
    recent(): ChatEntry[] {
      return rows();
    },
    size(): number {
      return Number((countRoom.get(room) as { total: number }).total);
    },
  };
}

export function openHistoryRegistry(
  db: DatabaseSync,
  limit = HISTORY_LIMIT,
): { forRoom(room: string): History } {
  const known = new Map<string, History>();
  return {
    forRoom(room) {
      const existing = known.get(room);
      if (existing !== undefined) {
        return existing;
      }
      const opened = openSqliteHistory(db, room, limit);
      known.set(room, opened);
      return opened;
    },
  };
}
