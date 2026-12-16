import { WebSocket } from 'ws';
import {
  HELLO_TIMEOUT_MS,
  NAME_MAX_LENGTH,
  RATE_LIMIT_MAX_MESSAGES,
  RATE_LIMIT_WINDOW_MS,
  REJECT_LABEL,
} from '../shared/protocol';
import type {
  ChatEntry,
  ChatSend,
  Epoch,
  HelloMessage,
  Member,
  MemberId,
  RejectCode,
  ServerMessage,
  SystemEntry,
  SystemKind,
} from '../shared/protocol';
import { countChars, parseClientMessage, truncateChars } from '../shared/validate';
import type { ParseFailure } from '../shared/validate';
import { createHistory } from './history';
import type { History, HistoryWindow, StoredChatEntry } from './history';
import type { MemberRef } from './member-refs';

export const CLOSE_GOING_AWAY = 1001;
export const CLOSE_POLICY_VIOLATION = 1008;
export const CLOSE_ROOM_GONE = 1000;

const NAME_COLLISION_LIMIT = 50;
const ACCOUNT_PREFIX = 'account:';

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping(): void;
}

export interface ConnectionIdentity {
  address: string;
  displayName?: string | null;
}

export interface Presence {
  key: string;
  /** 這個房間為這個身分長期發的參照，只留在伺服端：不送給任何客戶端，只進歷史。 */
  ref: MemberRef;
  member: Member;
  verified: boolean;
  clients: Set<HubClient>;
}

export interface HubClient {
  socket: SocketLike;
  isAlive: boolean;
  identified: boolean;
  identity: ConnectionIdentity | null;
  presence: Presence | null;
  sentStamps: number[];
}

export interface Hub {
  readonly epoch: Epoch;
  readonly history: History;
  add(socket: SocketLike, identity?: ConnectionIdentity): HubClient;
  connections(): number;
  ingest(client: HubClient, raw: string): void;
  markAlive(client: HubClient): void;
  sweep(): void;
  drop(client: HubClient): void;
  shutdown(): void;
  evict(code: RejectCode, closeCode: number, reason: string): number;
  members(): Member[];
  onlineCount(): number;
}

export interface HubOptions {
  epoch: Epoch;
  roomName?: string;
  history?: History;
  /**
   * The durable reference for an identity in this room. Supplied by the room hub layer, which is the
   * place that knows which room this is; without it the hub falls back to a value that only lives as
   * long as the process, which is exactly the thing history must not store.
   */
  refs?: (key: string) => MemberRef;
  now?: () => number;
  schedule?: (callback: () => void, ms: number) => () => void;
}

function identityOf(client: HubClient): Member | null {
  return client.identified && client.presence !== null ? client.presence.member : null;
}

export function createHub(options: HubOptions): Hub {
  const { epoch } = options;
  const now = options.now ?? Date.now;
  const schedule =
    options.schedule ??
    ((callback, ms) => {
      const timer = setTimeout(callback, ms);
      timer.unref();
      return () => clearTimeout(timer);
    });

  const clients = new Map<SocketLike, HubClient>();
  const presences = new Map<string, Presence>();
  const helloTimers = new Map<SocketLike, () => void>();
  const history = options.history ?? createHistory(epoch);
  let issuedMembers = 0;
  let issuedAnonymous = 0;

  const localRefs = new Map<string, MemberRef>();
  function refOf(key: string): MemberRef {
    if (options.refs !== undefined) {
      return options.refs(key);
    }
    const known = localRefs.get(key);
    if (known !== undefined) {
      return known;
    }
    const created = `p${String(localRefs.size + 1)}`;
    localRefs.set(key, created);
    return created;
  }

  function send(client: HubClient, message: ServerMessage): void {
    deliver(client, JSON.stringify(message));
  }

  function deliver(client: HubClient, payload: string): void {
    if (client.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      client.socket.send(payload);
    } catch {
      client.isAlive = false;
    }
  }

  function broadcast(message: ServerMessage, except?: HubClient): void {
    const payload = JSON.stringify(message);
    for (const client of clients.values()) {
      if (client.identified && client !== except) {
        deliver(client, payload);
      }
    }
  }

  function reject(client: HubClient, failure: ParseFailure): void {
    const message: ServerMessage =
      failure.clientMsgId === undefined
        ? { type: 'error', code: failure.code, message: failure.message }
        : { type: 'error', code: failure.code, message: failure.message, clientMsgId: failure.clientMsgId };
    send(client, message);
  }

  function rejectCode(client: HubClient, code: RejectCode): void {
    reject(client, { code, message: REJECT_LABEL[code] });
  }

  function members(): Member[] {
    const list: Member[] = [];
    for (const presence of presences.values()) {
      list.push(presence.member);
    }
    return list.sort((a, b) => a.joinedAt - b.joinedAt);
  }

  function closeWith(client: HubClient, code: number, reason: string): void {
    try {
      client.socket.close(code, reason);
    } catch {
      client.socket.terminate();
    }
  }

  function resolveName(candidate: string): string {
    const taken = new Set(members().map((member) => member.name));
    if (!taken.has(candidate)) {
      return candidate;
    }
    for (let attempt = 2; attempt <= NAME_COLLISION_LIMIT; attempt += 1) {
      const suffix = ` (${attempt})`;
      const candidateName = `${truncateChars(candidate, NAME_MAX_LENGTH - countChars(suffix))}${suffix}`;
      if (!taken.has(candidateName)) {
        return candidateName;
      }
    }
    return `${truncateChars(candidate, NAME_MAX_LENGTH - 5)}#${String(now() % 1000)}`;
  }

  function windowFor(message: HelloMessage): HistoryWindow {
    if (message.knownEpoch === epoch && message.knownSeq !== undefined) {
      return history.recover(message.knownSeq);
    }
    return { mode: 'full', entries: history.recent() };
  }

  function announce(kind: SystemKind, text: string, except: HubClient): void {
    const entry: SystemEntry = { id: history.nextId(), kind, text, sentAt: now() };
    broadcast({ type: 'system', entry }, except);
    broadcast({ type: 'members', members: members() }, except);
  }

  function applyHello(client: HubClient, message: HelloMessage): void {
    const helloTimer = helloTimers.get(client.socket);
    if (helloTimer) {
      helloTimer();
      helloTimers.delete(client.socket);
    }
    if (client.identified) {
      rejectCode(client, 'invalid_type');
      return;
    }

    const identity = client.identity;
    const key = identity === null
      ? `anon:${String(issuedAnonymous += 1)}`
      : `account:${identity.address}`;
    const existing = presences.get(key);
    const sharing = existing !== undefined;
    const requested = identity?.displayName ?? message.name;
    const presence = existing ?? newPresence(key, requested);
    const renamed = sharing && identity?.displayName !== undefined
      && identity.displayName !== null
      && identity.displayName !== presence.member.name;
    if (renamed) {
      presence.member.name = resolveName(String(identity?.displayName));
    }
    client.presence = presence;
    presence.clients.add(client);
    client.identified = true;

    const window = windowFor(message);
    const member = presence.member;
    send(client, {
      type: 'welcome',
      epoch,
      ...(options.roomName === undefined ? {} : { roomName: options.roomName }),
      self: { id: member.id, tempId: message.tempId, name: member.name },
      members: members(),
      historyMode: window.mode,
      history: window.entries.map(asRow),
      serverTime: now(),
    });
    if (sharing) {
      if (renamed) {
        broadcast({ type: 'members', members: members() });
      }
      return;
    }
    announce('joined', `${member.name} 進入了房間`, client);
  }

  function newPresence(key: string, requested: string): Presence {
    const verified = key.startsWith(ACCOUNT_PREFIX);
    issuedMembers += 1;
    const member: Member = {
      id: `m${String(issuedMembers)}`,
      name: resolveName(requested),
      joinedAt: now(),
      ...(verified ? { verified: true as const } : {}),
    };
    const presence: Presence = { key, ref: refOf(key), member, verified, clients: new Set<HubClient>() };
    presences.set(key, presence);
    return presence;
  }

  /**
   * A stored row knows the reference of whoever wrote it; a reader only knows the ids this process
   * handed out. So the reference is resolved here, per row: to that identity's current id while it is in
   * the room, and otherwise to a stand-in that cannot collide with a presence-list id. A restart
   * renumbers everyone and the old rows start pointing at whoever happens to hold the old number, which
   * is how somebody else's sentence ends up rendered as yours.
   */
  function asRow(entry: StoredChatEntry): ChatEntry {
    const base: ChatEntry = {
      id: entry.id,
      senderId: entry.authorRef === undefined ? entry.senderId : currentIdOf(entry.authorRef),
      senderName: entry.senderName,
      text: entry.text,
      sentAt: entry.sentAt,
    };
    return entry.clientMsgId === undefined ? base : { ...base, clientMsgId: entry.clientMsgId };
  }

  function currentIdOf(ref: MemberRef): MemberId {
    for (const presence of presences.values()) {
      if (presence.ref === ref) {
        return presence.member.id;
      }
    }
    return `x${ref}`;
  }

  function allowSend(client: HubClient): boolean {
    const cutoff = now() - RATE_LIMIT_WINDOW_MS;
    client.sentStamps = client.sentStamps.filter((stamp) => stamp > cutoff);
    if (client.sentStamps.length >= RATE_LIMIT_MAX_MESSAGES) {
      return false;
    }
    client.sentStamps.push(now());
    return true;
  }

  function applyChat(client: HubClient, message: ChatSend): void {
    const member = identityOf(client);
    if (member === null) {
      rejectCode(client, 'not_identified');
      return;
    }
    if (!allowSend(client)) {
      reject(client, {
        code: 'rate_limited',
        message: REJECT_LABEL.rate_limited,
        clientMsgId: message.clientMsgId,
      });
      return;
    }
    const entry: ChatEntry = {
      id: history.nextId(),
      senderId: member.id,
      senderName: member.name,
      text: message.text,
      sentAt: now(),
      clientMsgId: message.clientMsgId,
    };
    // 參照跟著這 1 筆存進伺服端，不放進 entry：entry 會原樣廣播給房間裡每一個人，
    // 那個值一旦到了客戶端手上，就不再只是伺服端自己用的內部值。
    history.append(entry, client.presence?.ref);
    broadcast({ type: 'chat', entry });
  }

  function applyPing(client: HubClient): void {
    send(client, { type: 'pong', serverTime: now() });
  }

  function ingest(client: HubClient, raw: string): void {
    const outcome = parseClientMessage(raw);
    if (!outcome.ok) {
      reject(client, outcome.failure);
      return;
    }
    const message = outcome.message;
    if (message.type === 'hello') {
      applyHello(client, message);
      return;
    }
    if (!client.identified) {
      rejectCode(client, 'not_identified');
      return;
    }
    if (message.type === 'chat') {
      applyChat(client, message);
      return;
    }
    applyPing(client);
  }

  function add(socket: SocketLike, identity?: ConnectionIdentity): HubClient {
    const client: HubClient = {
      socket,
      isAlive: true,
      identified: false,
      identity: identity ?? null,
      presence: null,
      sentStamps: [],
    };
    clients.set(socket, client);
    const cancel = schedule(() => {
      if (!client.identified) {
        closeWith(client, CLOSE_POLICY_VIOLATION, '等待 hello 逾時');
      }
    }, HELLO_TIMEOUT_MS);
    helloTimers.set(socket, cancel);
    return client;
  }

  function markAlive(client: HubClient): void {
    client.isAlive = true;
  }

  function sweep(): void {
    for (const client of clients.values()) {
      if (!client.isAlive) {
        client.socket.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.socket.ping();
      } catch {
        client.socket.terminate();
      }
    }
  }

  function drop(client: HubClient): void {
    const cancel = helloTimers.get(client.socket);
    if (cancel) {
      cancel();
      helloTimers.delete(client.socket);
    }
    if (!clients.delete(client.socket)) {
      return;
    }
    const presence = client.presence;
    client.presence = null;
    if (presence === null) {
      return;
    }
    presence.clients.delete(client);
    if (presence.clients.size > 0) {
      return;
    }
    presences.delete(presence.key);
    announce('left', `${presence.member.name} 離開了房間`, client);
  }

  function shutdown(): void {
    for (const cancel of helloTimers.values()) {
      cancel();
    }
    helloTimers.clear();
    for (const client of clients.values()) {
      send(client, { type: 'error', code: 'server_closing', message: REJECT_LABEL.server_closing });
    }
    for (const client of clients.values()) {
      closeWith(client, CLOSE_GOING_AWAY, '伺服器關閉');
    }
    clients.clear();
    presences.clear();
  }

  function evict(code: RejectCode, closeCode: number, reason: string): number {
    const leaving = [...clients.values()];
    for (const cancel of helloTimers.values()) {
      cancel();
    }
    helloTimers.clear();
    for (const client of leaving) {
      send(client, { type: 'error', code, message: REJECT_LABEL[code] });
    }
    for (const client of leaving) {
      closeWith(client, closeCode, reason);
    }
    clients.clear();
    presences.clear();
    return leaving.length;
  }

  return {
    epoch,
    history,
    add,
    ingest,
    markAlive,
    sweep,
    drop,
    shutdown,
    evict,
    members,
    onlineCount: () => members().length,
    connections: () => clients.size,
  };
}
