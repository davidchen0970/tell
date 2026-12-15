import {
  RECONNECT_BASE_MS,
  TERMINAL_REJECT_CODES,
  RECONNECT_CAP_MS,
  RECONNECT_JITTER_MS,
  seqOf,
} from '../../shared/protocol';
import type {
  ChatEntry,
  ClientMsgId,
  Epoch,
  EntryId,
  Member,
  MemberId,
  SelfIdentity,
  ServerMessage,
  SystemEntry,
  SystemKind,
} from '../../shared/protocol';
import { parseServerMessage } from '../../shared/validate';

export type MachinePhase =
  | 'idle'
  | 'connecting'
  | 'registering'
  | 'ready'
  | 'reconnecting'
  | 'refused';

export interface ChatRow {
  kind: 'chat';
  key: string;
  entryId: EntryId | null;
  clientMsgId: ClientMsgId;
  senderId: MemberId;
  senderName: string;
  text: string;
  sentAt: number;
  state: 'sending' | 'sent' | 'failed';
  error: string | null;
  mine: boolean;
}

export interface SystemRow {
  kind: 'system';
  key: string;
  entryId: EntryId;
  variant: SystemKind;
  text: string;
  sentAt: number;
}

export type TimelineRow = ChatRow | SystemRow;

export interface MachineSnapshot {
  phase: MachinePhase;
  roomName: string | null;
  self: SelfIdentity | null;
  members: Member[];
  rows: TimelineRow[];
  queuedCount: number;
  lastError: string | null;
  refused: string | null;
  ignoredFrames: number;
}

export type MachineCommand =
  | { kind: 'open_socket' }
  | { kind: 'send'; payload: string }
  | { kind: 'schedule_retry'; delayMs: number };

export type MachineEvent =
  | { kind: 'start' }
  | { kind: 'socket_open' }
  | { kind: 'socket_closed' }
  | { kind: 'frame_raw'; raw: string }
  | { kind: 'frame'; frame: ServerMessage }
  | { kind: 'retry_now' }
  | { kind: 'local_send'; clientMsgId: ClientMsgId; text: string };

export interface Credentials {
  tempId: string;
  name: string;
}

export interface MachineOptions {
  credentials: Credentials;
  now: () => number;
  random: () => number;
}

export interface Machine {
  snapshot(): MachineSnapshot;
  dispatch(event: MachineEvent): MachineCommand[];
}

const LOCAL_ROW_PREFIX = 'local:';

function encode(payload: unknown): string {
  return JSON.stringify(payload);
}

function entryToRow(entry: ChatEntry, myId: MemberId | null): ChatRow {
  return {
    kind: 'chat',
    key: `entry:${entry.id}`,
    entryId: entry.id,
    clientMsgId: entry.clientMsgId ?? '',
    senderId: entry.senderId,
    senderName: entry.senderName,
    text: entry.text,
    sentAt: entry.sentAt,
    state: 'sent',
    error: null,
    mine: myId !== null && entry.senderId === myId,
  };
}

function systemToRow(entry: SystemEntry): SystemRow {
  return {
    kind: 'system',
    key: `entry:${entry.id}`,
    entryId: entry.id,
    variant: entry.kind,
    text: entry.text,
    sentAt: entry.sentAt,
  };
}

function orderKey(row: TimelineRow): number {
  if (row.kind === 'system') {
    return seqOf(row.entryId);
  }
  return row.entryId === null ? Number.MAX_SAFE_INTEGER : seqOf(row.entryId);
}

export function retryDelayMs(attempt: number, random: () => number): number {
  const scaled = RECONNECT_BASE_MS * 2 ** Math.max(0, attempt - 1);
  const capped = Math.min(scaled, RECONNECT_CAP_MS);
  return Math.round(capped + random() * RECONNECT_JITTER_MS);
}

export const emptySnapshot: MachineSnapshot = {
  phase: 'idle',
  roomName: null,
  self: null,
  members: [],
  rows: [],
  queuedCount: 0,
  lastError: null,
  refused: null,
  ignoredFrames: 0,
};

export function createMachine(options: MachineOptions): Machine {
  const { credentials, now, random } = options;

  let phase: MachinePhase = 'idle';
  let attempt = 0;
  let self: SelfIdentity | null = null;
  let members: Member[] = [];
  let rows: TimelineRow[] = [];
  let serverEpoch: Epoch | null = null;
  let knownSeq = 0;
  let lastError: string | null = null;
  let refused: string | null = null;
  let roomName: string | null = null;
  let ignoredFrames = 0;

  const pending = new Map<ClientMsgId, { text: string; createdAt: number; inFlight: boolean }>();
  const unqueued: Array<{ clientMsgId: ClientMsgId; text: string }> = [];

  function pendingRow(clientMsgId: ClientMsgId, text: string, createdAt: number, error: string | null): ChatRow {
    return {
      kind: 'chat',
      key: `${LOCAL_ROW_PREFIX}${clientMsgId}`,
      entryId: null,
      clientMsgId,
      senderId: self?.id ?? '',
      senderName: self?.name ?? credentials.name,
      text,
      sentAt: createdAt,
      state: error === null ? 'sending' : 'failed',
      error,
      mine: true,
    };
  }

  function indexOfKey(key: string): number {
    return rows.findIndex((row) => row.key === key);
  }

  function putRow(row: TimelineRow): void {
    const at = indexOfKey(row.key);
    if (at === -1) {
      rows.push(row);
    } else {
      rows[at] = row;
    }
    rows.sort((a, b) => orderKey(a) - orderKey(b));
  }

  function noteFrom(entry: ChatEntry): number {
    const seq = seqOf(entry.id);
    return seq > knownSeq ? seq : knownSeq;
  }

  function connect(): MachineCommand[] {
    phase = 'connecting';
    refused = null;
    return [{ kind: 'open_socket' }];
  }

  function reconnectLater(): MachineCommand[] {
    attempt += 1;
    phase = 'reconnecting';
    for (const record of pending.values()) {
      record.inFlight = false;
    }
    return [{ kind: 'schedule_retry', delayMs: retryDelayMs(attempt, random) }];
  }

  function helloPayload(): string {
    const base: Record<string, unknown> = {
      type: 'hello',
      tempId: credentials.tempId,
      name: credentials.name,
    };
    if (serverEpoch !== null && knownSeq > 0) {
      base['knownEpoch'] = serverEpoch;
      base['knownSeq'] = knownSeq;
    }
    return encode(base);
  }

  function flushPending(): MachineCommand[] {
    const commands: MachineCommand[] = [];
    for (const [clientMsgId, record] of pending) {
      if (record.inFlight) {
        continue;
      }
      record.inFlight = true;
      commands.push({
        kind: 'send',
        payload: encode({ type: 'chat', clientMsgId, text: record.text }),
      });
    }
    return commands;
  }

  function adoptHistory(history: ChatEntry[], mode: 'full' | 'delta'): void {
    const localRows = rows.filter(
      (row) => row.kind === 'chat' && row.entryId === null && pending.has(row.clientMsgId),
    );
    if (mode === 'full') {
      rows = [...history.map((entry) => entryToRow(entry, self?.id ?? null)), ...localRows];
    } else {
      for (const entry of history) {
        if (indexOfKey(`entry:${entry.id}`) === -1) {
          rows.push(entryToRow(entry, self?.id ?? null));
        }
      }
      rows.sort((a, b) => orderKey(a) - orderKey(b));
    }
    for (const entry of history) {
      knownSeq = noteFrom(entry);
    }
  }

  function applyWelcome(frame: Extract<ServerMessage, { type: 'welcome' }>): MachineCommand[] {
    const changedServer = serverEpoch !== null && serverEpoch !== frame.epoch;
    roomName = frame.roomName ?? null;
    self = frame.self;
    members = frame.members;
    serverEpoch = frame.epoch;
    phase = 'ready';
    attempt = 0;
    lastError = null;

    if (frame.historyMode === 'full' || changedServer) {
      adoptHistory(frame.history, 'full');
    } else {
      adoptHistory(frame.history, 'delta');
    }

    for (const row of rows) {
      if (row.kind === 'chat' && row.entryId === null) {
        row.senderId = frame.self.id;
        row.senderName = frame.self.name;
      }
    }

    return flushPending();
  }

  function applyChat(entry: ChatEntry): MachineCommand[] {
    knownSeq = noteFrom(entry);
    const clientMsgId = entry.clientMsgId;
    if (clientMsgId !== undefined) {
      pending.delete(clientMsgId);
      const superseded = indexOfKey(`${LOCAL_ROW_PREFIX}${clientMsgId}`);
      if (superseded !== -1) {
        rows.splice(superseded, 1);
      }
    }
    const duplicate = indexOfKey(`entry:${entry.id}`);
    if (duplicate !== -1) {
      rows.splice(duplicate, 1);
    }
    putRow(entryToRow(entry, self?.id ?? null));
    return [];
  }

  function applyError(frame: Extract<ServerMessage, { type: 'error' }>): MachineCommand[] {
    if (frame.clientMsgId === undefined) {
      lastError = frame.message;
      if (TERMINAL_REJECT_CODES.includes(frame.code)) {
        refused = frame.message;
      }
      return [];
    }
    const record = pending.get(frame.clientMsgId);
    pending.delete(frame.clientMsgId);
    const at = indexOfKey(`${LOCAL_ROW_PREFIX}${frame.clientMsgId}`);
    if (at !== -1) {
      const row = rows[at];
      if (row !== undefined && row.kind === 'chat') {
        rows[at] = { ...row, state: 'failed', error: frame.message };
      }
    } else if (record !== undefined) {
      putRow(pendingRow(frame.clientMsgId, record.text, record.createdAt, frame.message));
    }
    lastError = frame.message;
    return [];
  }

  function queueOrSend(clientMsgId: ClientMsgId, text: string): MachineCommand[] {
    const createdAt = now();
    putRow(pendingRow(clientMsgId, text, createdAt, null));

    if (phase !== 'ready') {
      unqueued.push({ clientMsgId, text });
      pending.set(clientMsgId, { text, createdAt, inFlight: false });
      return [];
    }
    pending.set(clientMsgId, { text, createdAt, inFlight: true });
    return [{ kind: 'send', payload: encode({ type: 'chat', clientMsgId, text }) }];
  }

  function drainUnqueuedIntoPending(): void {
    while (unqueued.length > 0) {
      const next = unqueued.shift();
      if (next !== undefined && !pending.has(next.clientMsgId)) {
        pending.set(next.clientMsgId, { text: next.text, createdAt: now(), inFlight: false });
      }
    }
  }

  function snapshot(): MachineSnapshot {
    return {
      phase,
      roomName,
      self,
      members,
      rows: [...rows],
      queuedCount: pending.size,
      lastError,
      refused,
      ignoredFrames,
    };
  }

  function applyFrame(frame: ServerMessage): MachineCommand[] {
    switch (frame.type) {
      case 'welcome':
        return applyWelcome(frame);
      case 'chat':
        return applyChat(frame.entry);
      case 'system':
        knownSeq = Math.max(knownSeq, seqOf(frame.entry.id));
        if (indexOfKey(`entry:${frame.entry.id}`) === -1) {
          putRow(systemToRow(frame.entry));
        }
        return [];
      case 'members':
        members = frame.members;
        return [];
      case 'error':
        return applyError(frame);
      case 'pong':
        return [];
      default:
        return [];
    }
  }

  function dispatch(event: MachineEvent): MachineCommand[] {
    switch (event.kind) {
      case 'start':
        return connect();

      case 'retry_now':
        return connect();

      case 'socket_open':
        phase = 'registering';
        drainUnqueuedIntoPending();
        return [{ kind: 'send', payload: helloPayload() }];

      case 'socket_closed':
        if (refused !== null) {
          phase = 'refused';
          return [];
        }
        return reconnectLater();

      case 'frame_raw': {
        const frame = parseServerMessage(event.raw);
        if (frame === null) {
          ignoredFrames += 1;
          return [];
        }
        return applyFrame(frame);
      }

      case 'frame':
        return applyFrame(event.frame);

      case 'local_send':
        return queueOrSend(event.clientMsgId, event.text);

      default:
        return [];
    }
  }

  return { snapshot, dispatch };
}
