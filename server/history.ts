import { HISTORY_LIMIT, composeEntryId, seqOf } from '../shared/protocol';
import type { ChatEntry, Epoch, EntryId, HistoryMode } from '../shared/protocol';
import type { MemberRef } from './member-refs';

/**
 * A stored row, plus the server-side reference of whoever wrote it. This type never goes on the wire:
 * the short `senderId` it carries was written by whatever process stored the row, and those ids are
 * renumbered on every restart, so the hub resolves `authorRef` into the id the reader in front of it
 * should see before anything is sent.
 */
export interface StoredChatEntry extends ChatEntry {
  authorRef?: MemberRef;
}

export interface HistoryWindow {
  mode: HistoryMode;
  entries: StoredChatEntry[];
}

export interface History {
  readonly epoch: Epoch;
  nextId(): EntryId;
  /** `authorRef` is kept by the store and is never part of the entry that gets broadcast. */
  append(entry: ChatEntry, authorRef?: MemberRef): void;
  recover(knownSeq: number): HistoryWindow;
  recent(): StoredChatEntry[];
  size(): number;
}

export function createHistory(epoch: Epoch, limit = HISTORY_LIMIT): History {
  const entries: StoredChatEntry[] = [];
  let issued = 0;

  function oldestSeq(): number {
    const first = entries[0];
    return first === undefined ? 0 : seqOf(first.id);
  }

  return {
    epoch,
    nextId() {
      issued += 1;
      return composeEntryId(epoch, issued);
    },
    append(entry, authorRef) {
      entries.push(authorRef === undefined ? entry : { ...entry, authorRef });
      if (entries.length > limit) {
        entries.splice(0, entries.length - limit);
      }
    },
    recover(knownSeq) {
      if (entries.length === 0) {
        return { mode: 'full', entries: [] };
      }
      if (knownSeq + 1 < oldestSeq()) {
        return { mode: 'full', entries: [...entries] };
      }
      return {
        mode: 'delta',
        entries: entries.filter((entry) => seqOf(entry.id) > knownSeq),
      };
    },
    recent() {
      return [...entries];
    },
    size() {
      return entries.length;
    },
  };
}
