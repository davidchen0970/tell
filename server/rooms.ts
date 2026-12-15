import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ROOMS_PER_ACCOUNT, ROOM_MEMBERS_MAX, ROOM_HANDLE_BYTES } from '../shared/protocol';
import type { RoomVisibility } from '../shared/protocol';

export interface RoomSummary {
  handle: string;
  name: string;
  ownerAddress: string | null;
  visibility: RoomVisibility;
  active: boolean;
  members: number;
  createdAt: number;
}

export interface RoomMembership {
  role: 'owner' | 'member';
  joinedAt: number | null;
}

export type JoinReason = 'not_found' | 'deactivated' | 'not_invited' | 'room_full' | 'already_in';

export type CreateReason = 'room_limit' | 'duplicate_name';

export type OwnerReason = 'not_found' | 'not_owner' | 'deactivated';

export interface Rooms {
  ensureSystem(handle: string, name: string): RoomSummary;
  create(ownerAddress: string, name: string, visibility: RoomVisibility):
    { ok: true; room: RoomSummary } | { ok: false; reason: CreateReason };
  find(handle: string, withInactive?: boolean): RoomSummary | null;
  listPublic(): RoomSummary[];
  listMine(address: string): RoomSummary[];
  membership(handle: string, address: string): RoomMembership | null;
  canJoin(handle: string, address: string): { ok: true } | { ok: false; reason: JoinReason };
  join(handle: string, address: string): { ok: true } | { ok: false; reason: JoinReason };
  leave(handle: string, address: string): boolean;
  invite(ownerAddress: string, handle: string, address: string): { ok: true } | { ok: false; reason: OwnerReason };
  uninvite(ownerAddress: string, handle: string, address: string): { ok: true } | { ok: false; reason: OwnerReason };
  pendingInvites(handle: string): string[];
  membersOf(handle: string): string[];
  ownedCount(address: string): number;
  deactivate(ownerAddress: string, handle: string): { ok: true } | { ok: false; reason: OwnerReason };
  reactivate(ownerAddress: string, handle: string): { ok: true } | { ok: false; reason: OwnerReason };
  rename(ownerAddress: string, handle: string, name: string):
    { ok: true } | { ok: false; reason: OwnerReason | CreateReason };
}

export interface RoomOptions {
  now?: () => number;
  newHandle?: () => string;
}

const INVITED_BY_COLUMN = 'invited_by';

function columnNames(handle: DatabaseSync, table: string): string[] {
  return (handle.prepare(`select name from pragma_table_info(?)`).all(table) as Array<{ name: string }>)
    .map((row) => row.name);
}

const OWNER: 'owner' = 'owner';
const MEMBER: 'member' = 'member';

function defaultHandle(): string {
  return randomBytes(ROOM_HANDLE_BYTES).toString('base64url');
}

function visibilityOf(value: string): RoomVisibility {
  return value === 'public' || value === 'invite' ? value : 'link';
}

export function openRooms(db: DatabaseSync, options: RoomOptions = {}): Rooms {
  const now = options.now ?? Date.now;
  const newHandle = options.newHandle ?? defaultHandle;

  db.exec(`create table if not exists room (
             handle text primary key,
             name text not null collate nocase,
             owner_address text,
             visibility text not null,
             active integer not null,
             created_at integer not null,
             deactivated_at integer
           );
           create table if not exists room_member (
             room_handle text not null,
             address text not null,
             role text not null,
             invited_at integer not null,
             invited_by text,
             joined_at integer,
             primary key (room_handle, address)
           );
           create index if not exists room_member_address on room_member (address, joined_at);`);

  if (!columnNames(db, 'room_member').includes(INVITED_BY_COLUMN)) {
    db.exec(`alter table room_member add column ${INVITED_BY_COLUMN} text`);
  }

  const insertRoom = db.prepare(`insert into room (handle, name, owner_address, visibility, active, created_at)
                                 values (?, ?, ?, ?, 1, ?)`);
  const insertSystemRoom = db.prepare(`insert into room (handle, name, owner_address, visibility, active, created_at)
                                       values (?, ?, null, 'public', 1, ?)
                                       on conflict(handle) do nothing`);
  const readRoom = db.prepare(`select handle, name, owner_address, visibility, active, created_at,
                                      (select count(*) from room_member m
                                        where m.room_handle = r.handle and m.joined_at is not null) as members
                               from room r where r.handle = ?`);
  const publicRooms = db.prepare(`select handle, name, owner_address, visibility, active, created_at,
                                         (select count(*) from room_member m
                                           where m.room_handle = r.handle and m.joined_at is not null) as members
                                  from room r where r.active = 1 and r.visibility = 'public'
                                  order by members desc, created_at asc`);
  const myRooms = db.prepare(`select r.handle, r.name, r.owner_address, r.visibility, r.active, r.created_at,
                                     (select count(*) from room_member m
                                       where m.room_handle = r.handle and m.joined_at is not null) as members
                              from room r
                              join room_member me on me.room_handle = r.handle and me.address = ?
                              order by r.active desc, r.created_at asc`);
  const ownedCount = db.prepare('select count(*) as total from room where owner_address = ? and active = 1');
  const nameTaken = db.prepare('select 1 as taken from room where name = ? and active = 1');
  const renameRoom = db.prepare('update room set name = ? where handle = ?');
  const readMembership = db.prepare('select role, joined_at from room_member where room_handle = ? and address = ?');
  const inviteRow = db.prepare(`insert into room_member (room_handle, address, role, invited_at)
                                values (?, ?, ?, ?)
                                on conflict(room_handle, address) do nothing`);
  const dropInvite = db.prepare(`delete from room_member
                                 where room_handle = ? and address = ? and joined_at is null and invited_by is not null`);
  const nameInviter = db.prepare('update room_member set invited_by = ? where room_handle = ? and address = ?');
  const markLeft = db.prepare('update room_member set joined_at = null where room_handle = ? and address = ?');
  const markJoined = db.prepare('update room_member set joined_at = ? where room_handle = ? and address = ?');
  const invitedList = db.prepare(`select address from room_member
                                  where room_handle = ? and invited_by is not null and joined_at is null
                                  order by invited_at asc`);
  const memberList = db.prepare(`select address from room_member
                                 where room_handle = ? and joined_at is not null
                                 order by joined_at asc`);
  const setDeactivated = db.prepare('update room set active = 0, deactivated_at = ? where handle = ?');
  const setActivated = db.prepare('update room set active = 1, deactivated_at = null where handle = ?');

  function rowToSummary(row: {
    handle: string;
    name: string;
    owner_address: string | null;
    visibility: string;
    active: number;
    created_at: number;
    members: number;
  }): RoomSummary {
    return {
      handle: row.handle,
      name: row.name,
      ownerAddress: row.owner_address,
      visibility: visibilityOf(row.visibility),
      active: Number(row.active) === 1,
      members: Number(row.members),
      createdAt: Number(row.created_at),
    };
  }

  function ownedReason(address: string, handle: string, allowInactive = false): OwnerReason | null {
    const room = find(handle, true);
    if (room === null) {
      return 'not_found';
    }
    if (room.ownerAddress !== address) {
      return 'not_owner';
    }
    if (!allowInactive && !room.active) {
      return 'deactivated';
    }
    return null;
  }

  function joinOutcome(handle: string, address: string): { ok: true } | { ok: false; reason: JoinReason } {
    const room = find(handle, true);
    if (room === null) {
      return { ok: false, reason: 'not_found' };
    }
    if (!room.active) {
      return { ok: false, reason: 'deactivated' };
    }
    const membership = membershipOf(handle, address);
    if (membership?.joinedAt !== null && membership?.joinedAt !== undefined) {
      return { ok: false, reason: 'already_in' };
    }
    if (room.visibility === 'invite' && membership === null) {
      return { ok: false, reason: 'not_invited' };
    }
    if (room.members >= ROOM_MEMBERS_MAX && membership?.role !== OWNER) {
      return { ok: false, reason: 'room_full' };
    }
    const stamp = now();
    if (membership === null) {
      inviteRow.run(handle, address, MEMBER, stamp);
    }
    markJoined.run(stamp, handle, address);
    return { ok: true };
  }

  function find(handle: string, withInactive = false): RoomSummary | null {
    const row = readRoom.get(handle) as Parameters<typeof rowToSummary>[0] | undefined;
    if (row === undefined) {
      return null;
    }
    const summary = rowToSummary(row);
    return summary.active || withInactive ? summary : null;
  }

  function membershipOf(handle: string, address: string): RoomMembership | null {
    const row = readMembership.get(handle, address) as { role: string; joined_at: number | null } | undefined;
    if (row === undefined) {
      return null;
    }
    return { role: row.role === OWNER ? OWNER : MEMBER, joinedAt: row.joined_at === null ? null : Number(row.joined_at) };
  }

  return {
    ensureSystem(handle, name) {
      const stamp = now();
      insertSystemRoom.run(handle, name, stamp);
      const existing = find(handle, true);
      if (existing === null) {
        throw new Error(`系統房間 ${handle} 建立後讀不到，資料層狀態異常。`);
      }
      return existing;
    },

    create(ownerAddress, name, visibility) {
      if (Number((ownedCount.get(ownerAddress) as { total: number }).total) >= ROOMS_PER_ACCOUNT) {
        return { ok: false, reason: 'room_limit' };
      }
      if (nameTaken.get(name) !== undefined) {
        return { ok: false, reason: 'duplicate_name' };
      }
      const stamp = now();
      const handle = newHandle();
      insertRoom.run(handle, name, ownerAddress, visibility, stamp);
      inviteRow.run(handle, ownerAddress, OWNER, stamp);
      markJoined.run(stamp, handle, ownerAddress);
      const room = find(handle, true);
      return room === null ? { ok: false, reason: 'duplicate_name' } : { ok: true, room };
    },

    find,
    listPublic() {
      return (publicRooms.all() as Parameters<typeof rowToSummary>[0][]).map(rowToSummary);
    },

    listMine(address) {
      return (myRooms.all(address) as Parameters<typeof rowToSummary>[0][]).map(rowToSummary);
    },

    membership: membershipOf,

    canJoin(handle, address) {
      const room = find(handle, true);
      if (room === null) {
        return { ok: false, reason: 'not_found' };
      }
      if (!room.active) {
        return { ok: false, reason: 'deactivated' };
      }
      const current = membershipOf(handle, address);
      if (current?.joinedAt !== null && current?.joinedAt !== undefined) {
        return { ok: true };
      }
      if (room.visibility === 'invite' && current === null) {
        return { ok: false, reason: 'not_invited' };
      }
      if (room.members >= ROOM_MEMBERS_MAX && current?.role !== OWNER) {
        return { ok: false, reason: 'room_full' };
      }
      return { ok: true };
    },

    join: joinOutcome,

    leave(handle, address) {
      const membership = membershipOf(handle, address);
      if (membership === null || membership.role === OWNER || membership.joinedAt === null) {
        return false;
      }
      return Number(markLeft.run(handle, address).changes) > 0;
    },

    invite(ownerAddress, handle, address) {
      const reason = ownedReason(ownerAddress, handle);
      if (reason !== null) {
        return { ok: false, reason };
      }
      inviteRow.run(handle, address, MEMBER, now());
      nameInviter.run(ownerAddress, handle, address);
      return { ok: true };
    },

    uninvite(ownerAddress, handle, address) {
      const reason = ownedReason(ownerAddress, handle);
      if (reason !== null) {
        return { ok: false, reason };
      }
      dropInvite.run(handle, address);
      return { ok: true };
    },

    pendingInvites(handle) {
      return (invitedList.all(handle) as Array<{ address: string }>).map((row) => row.address);
    },

    membersOf(handle) {
      return (memberList.all(handle) as Array<{ address: string }>).map((row) => row.address);
    },

    ownedCount(address) {
      return Number((ownedCount.get(address) as { total: number }).total);
    },

    deactivate(ownerAddress, handle) {
      const reason = ownedReason(ownerAddress, handle);
      if (reason !== null) {
        return { ok: false, reason };
      }
      setDeactivated.run(now(), handle);
      return { ok: true };
    },

    reactivate(ownerAddress, handle) {
      const room = find(handle, true);
      if (room === null) {
        return { ok: false, reason: 'not_found' };
      }
      if (room.ownerAddress !== ownerAddress) {
        return { ok: false, reason: 'not_owner' };
      }
      if (room.active) {
        return { ok: true };
      }
      if (nameTaken.get(room.name) !== undefined) {
        return { ok: false, reason: 'deactivated' };
      }
      setActivated.run(handle);
      return { ok: true };
    },

    rename(ownerAddress, handle, name) {
      const reason = ownedReason(ownerAddress, handle, true);
      if (reason !== null) {
        return { ok: false, reason };
      }
      const clash = nameTaken.get(name);
      if (clash !== undefined) {
        return { ok: false, reason: 'duplicate_name' };
      }
      renameRoom.run(name, handle);
      return { ok: true };
    },
  };

}
