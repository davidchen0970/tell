import { CLOSE_ROOM_GONE, createHub } from './hub';
import type { Hub } from './hub';
import type { History } from './history';
import type { RejectCode } from '../shared/protocol';
import type { MemberRef } from './member-refs';

export interface Admission {
  ok: boolean;
  reason?: RejectCode;
}

export interface RoomHubs {
  forRoom(handle: string): Hub;
  epochOf(handle: string): string;
  opened(): string[];
  totalMembers(): number;
  totalConnections(): number;
  sweepAll(): void;
  shutdownAll(): void;
  closeRoom(handle: string, reason: RejectCode): number;
}

export interface RoomHubOptions {
  histories: { forRoom(room: string): History };
  /** Who spoke in which room, in a form that survives a restart. See server/member-refs. */
  refs?: { forMember(room: string, key: string): MemberRef };
  nameOf?: (handle: string) => string | null;
  now?: () => number;
  schedule?: (callback: () => void, ms: number) => () => void;
}

export function openRoomHubs(options: RoomHubOptions): RoomHubs {
  const known = new Map<string, Hub>();

  function forRoom(handle: string): Hub {
    const existing = known.get(handle);
    if (existing !== undefined) {
      return existing;
    }
    const history = options.histories.forRoom(handle);
    const resolvedName = options.nameOf?.(handle) ?? null;
    const created = createHub({
      epoch: history.epoch,
      ...(options.refs === undefined ? {} : { refs: (key: string) => options.refs?.forMember(handle, key) ?? key }),
      ...(resolvedName === null ? {} : { roomName: resolvedName }),
      history,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.schedule === undefined ? {} : { schedule: options.schedule }),
    });
    known.set(handle, created);
    return created;
  }

  return {
    forRoom,

    epochOf(handle) {
      const existing = known.get(handle);
      return existing === undefined ? options.histories.forRoom(handle).epoch : existing.epoch;
    },

    opened() {
      return [...known.keys()];
    },

    totalMembers() {
      return [...known.values()].reduce((total, hub) => total + hub.onlineCount(), 0);
    },

    totalConnections() {
      return [...known.values()].reduce((total, hub) => total + hub.connections(), 0);
    },

    sweepAll() {
      for (const [handle, hub] of known) {
        try {
          hub.sweep();
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          console.log(`[ws] 掃描房間 ${handle} 失敗，其餘房間繼續：${detail}`);
        }
      }
    },

    shutdownAll() {
      for (const hub of known.values()) {
        hub.shutdown();
      }
    },

    closeRoom(handle, reason) {
      const hub = known.get(handle);
      if (hub === undefined) {
        return 0;
      }
      const closed = hub.evict(reason, CLOSE_ROOM_GONE, reason);
      known.delete(handle);
      return closed;
    },
  };
}
