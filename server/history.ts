import { HISTORY_LIMIT, composeEntryId, seqOf } from '../shared/protocol';
import type { ChatEntry, Epoch, EntryId, HistoryMode } from '../shared/protocol';

export interface HistoryWindow {
  mode: HistoryMode;
  entries: ChatEntry[];
}

export interface History {
  readonly epoch: Epoch;
  nextId(): EntryId;
  append(entry: ChatEntry): void;
  recover(knownSeq: number): HistoryWindow;
  recent(): ChatEntry[];
  size(): number;
}

export function createHistory(epoch: Epoch, limit = HISTORY_LIMIT): History {
  const entries: ChatEntry[] = [];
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
    append(entry) {
      entries.push(entry);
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
