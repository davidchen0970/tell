import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ID_PATTERN } from '../shared/protocol';

/**
 * The reference this room keeps for 1 identity. Deliberately declared here rather than in
 * shared/protocol: it is never part of the protocol - not upstream, not downstream - and exists only so
 * the store can say which identity wrote a row. The short `m1` ids the presence list shows are minted
 * per process and renumbered on restart, so they cannot be what history rests on.
 */
export type MemberRef = string;

const ACCOUNT_PREFIX = 'account:';

export interface MemberRefs {
  /**
   * The durable reference for 1 identity in 1 room. The same account rejoining the same room, from any
   * browser and after any number of restarts, gets the same value back.
   */
  forMember(room: string, key: string): MemberRef;
}

export interface MemberRefOptions {
  now?: () => number;
  /** A reference that could not be written has to be said out loud, not swallowed quietly. */
  onError?: (room: string, error: unknown) => void;
}

/**
 * History has to say who spoke, and the short member id the roster uses is minted per process, so it
 * cannot be what history stores: after a restart the first person back takes over `m1` and inherits
 * everything whoever `m1` used to be said. This table is the durable half - a random per-(room,
 * identity) token kept server-side, so no message has to carry anything about the account itself.
 *
 * Joining a room must not depend on being able to write. A room that somebody else has locked is still
 * a room people can read and talk in, so a reference that cannot be persisted falls back to a value
 * that lives as long as this process, and the failure is logged rather than hidden. The degraded case
 * is 1 identity holding 2 references until the store accepts a write again; that is strictly better
 * than refusing the door.
 */
export function openMemberRefs(db: DatabaseSync, options: MemberRefOptions = {}): MemberRefs {
  const now = options.now ?? Date.now;

  db.exec(`create table if not exists member_ref (
             room_handle text not null,
             member_key text not null,
             member_ref text not null,
             created_at integer not null,
             primary key (room_handle, member_key)
           );`);

  const find = db.prepare('select member_ref from member_ref where room_handle = ? and member_key = ?');
  const add = db.prepare(`insert into member_ref (room_handle, member_key, member_ref, created_at)
                          values (?, ?, ?, ?)
                          on conflict(room_handle, member_key) do nothing`);
  const taken = db.prepare('select 1 as hit from member_ref where room_handle = ? and member_ref = ?');
  const countRoom = db.prepare('select count(*) as total from member_ref where room_handle = ?');

  const processLocal = new Map<string, MemberRef>();
  function localToken(scope: string, key: string): MemberRef {
    const known = processLocal.get(`${scope}\u0000${key}`);
    if (known !== undefined) {
      return known;
    }
    const created = `p${String(processLocal.size + 1)}`;
    processLocal.set(`${scope}\u0000${key}`, created);
    return created;
  }

  // 1 collision here would attribute messages to the wrong person, so it is checked rather than
  // assumed away on the size of the random space.
  function mint(room: string): MemberRef {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = randomBytes(6).toString('base64url').replace(/[-_]/g, '').slice(0, 8);
      if (!ID_PATTERN.test(candidate) || candidate.length < 6) {
        continue;
      }
      if (taken.get(room, candidate) === undefined) {
        return candidate;
      }
    }
    const total = Number((countRoom.get(room) as { total: number }).total);
    return `r${String(total + 1)}`;
  }

  return {
    forMember(room, key) {
      if (!key.startsWith(ACCOUNT_PREFIX)) {
        // An anonymous identity has nothing durable to point at: it is not an account, and it is not
        // allowed into a room. It still needs a value, so it gets one for as long as this process lives.
        return localToken('anon', key);
      }

      try {
        const found = find.get(room, key) as { member_ref: string } | undefined;
        if (found !== undefined) {
          return found.member_ref;
        }
        const created = mint(room);
        add.run(room, key, created, now());
        return created;
      } catch (error) {
        if (options.onError !== undefined) {
          options.onError(room, error);
        }
        return localToken(room, key);
      }
    },
  };
}
