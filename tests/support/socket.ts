import assert from 'node:assert/strict';
import type {
  ChatEntry,
  Member,
  ServerMessage,
  SystemEntry,
  WelcomeMessage,
} from '../../shared/protocol.ts';
import { seqOf } from '../../shared/protocol.ts';
import { createHub } from '../../server/hub.ts';
import type { Hub, SocketLike } from '../../server/hub.ts';
import { createHistory } from '../../server/history.ts';
import type { History } from '../../server/history.ts';

export const START = 1_700_000_000_000;
export const EPOCH = 'ab12CD34';

type Frame<K extends ServerMessage['type']> = Extract<ServerMessage, { type: K }>;

export class FakeSocket implements SocketLike {
  readyState = 1;
  readonly frames: ServerMessage[] = [];
  closedWith: { code: number; reason: string } | null = null;
  terminated = false;
  pingCount = 0;

  send(data: string): void {
    this.frames.push(JSON.parse(data) as ServerMessage);
  }

  close(code = 1005, reason = ''): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }

  terminate(): void {
    this.terminated = true;
    this.readyState = 3;
  }

  ping(): void {
    this.pingCount += 1;
  }
}

export function framesOf<K extends ServerMessage['type']>(socket: FakeSocket, type: K): Frame<K>[] {
  return socket.frames.filter((frame): frame is Frame<K> => frame.type === type);
}

export function lastOf<K extends ServerMessage['type']>(socket: FakeSocket, type: K): Frame<K> {
  const frame = framesOf(socket, type).at(-1);
  if (frame === undefined) {
    assert.fail(`expected a ${type} frame, got none`);
  }
  return frame;
}

export function countOf(socket: FakeSocket, type: ServerMessage['type']): number {
  return framesOf(socket, type).length;
}

export function welcomeOf(socket: FakeSocket): WelcomeMessage {
  return lastOf(socket, 'welcome');
}

export function codeOf(socket: FakeSocket): string {
  return lastOf(socket, 'error').code;
}

export function chatEntries(socket: FakeSocket): ChatEntry[] {
  return framesOf(socket, 'chat').map((frame) => frame.entry);
}

export function lastChat(socket: FakeSocket): ChatEntry {
  const entry = chatEntries(socket).at(-1);
  if (entry === undefined) {
    assert.fail('expected a chat frame, got none');
  }
  return entry;
}

export function systemEntries(socket: FakeSocket): SystemEntry[] {
  return framesOf(socket, 'system').map((frame) => frame.entry);
}

export function membersOf(socket: FakeSocket): Member[] {
  return lastOf(socket, 'members').members;
}

export function namesOf(members: Member[]): string[] {
  return members.map((member) => member.name);
}

export function createClock(start = START) {
  let current = start;
  const pending: Array<{ at: number; callback: () => void; cancelled: boolean }> = [];

  return {
    now: (): number => current,
    schedule(callback: () => void, ms: number): () => void {
      const task = { at: current + ms, callback, cancelled: false };
      pending.push(task);
      return () => {
        task.cancelled = true;
      };
    },
    advance(ms: number): void {
      const target = current + ms;
      for (;;) {
        const due = pending
          .filter((task) => !task.cancelled && task.at <= target)
          .sort((a, b) => a.at - b.at)
          .at(0);
        if (due === undefined) {
          break;
        }
        due.cancelled = true;
        current = due.at;
        due.callback();
      }
      current = target;
    },
  };
}

export function helloFrame(tempId = 't_1', name = '小明', extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: 'hello', tempId, name, ...extra });
}

export function chatFrame(text: string, clientMsgId = 'c1'): string {
  return JSON.stringify({ type: 'chat', clientMsgId, text });
}

export function join(hub: Hub, tempId = 't_1', name = '小明', extra: Record<string, unknown> = {}) {
  const socket = new FakeSocket();
  const client = hub.add(socket);
  hub.ingest(client, helloFrame(tempId, name, extra));
  return { socket, client };
}

export function joinAs(hub: Hub, address: string, tempId = 't_1', name = '小明') {
  const socket = new FakeSocket();
  const client = hub.add(socket, { address });
  hub.ingest(client, helloFrame(tempId, name));
  return { socket, client };
}

export function lastHistorySeq(hub: Hub): number {
  return seqOf(hub.history.recent().at(-1)?.id ?? 'none.0');
}

export function firstHistorySeq(hub: Hub): number {
  const first = hub.history.recent().at(0);
  return first === undefined ? 0 : seqOf(first.id);
}

export function makeHub(history?: History, refs?: (key: string) => string) {
  const clock = createClock();
  return {
    hub: createHub({
      epoch: EPOCH,
      ...(history === undefined ? {} : { history }),
      ...(refs === undefined ? {} : { refs }),
      now: clock.now,
      schedule: clock.schedule,
    }),
    clock,
  };
}
