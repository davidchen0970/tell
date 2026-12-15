import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openDatabase } from '../server/database';
import { openRooms } from '../server/rooms';
import { ROOM_MEMBERS_MAX, ROOMS_PER_ACCOUNT } from '../shared/protocol';

const OWNER = 'owner@corp.example';
const GUEST = 'guest@corp.example';
const STRANGER = 'stranger@corp.example';

function harness() {
  let clock = 1_000;
  let issued = 0;
  const rooms = openRooms(openDatabase(':memory:'), {
    now: () => (clock += 1_000),
    newHandle: () => {
      issued += 1;
      return `room${String(issued).padStart(3, '0')}`;
    },
  });
  return {
    rooms,
    create: (name: string, visibility: 'public' | 'link' | 'invite', owner = OWNER) => {
      const made = rooms.create(owner, name, visibility);
      if (!made.ok) {
        throw new Error(`the harness could not create ${name}: ${made.reason}`);
      }
      return made.room;
    },
    handleOf: (name: string) => {
      const found = [...rooms.listPublic(), ...rooms.listMine(OWNER), ...rooms.listMine(GUEST)]
        .find((room) => room.name === name);
      if (found === undefined) {
        throw new Error(`no room named ${name} in the harness lists`);
      }
      return found.handle;
    },
  };
}

describe('room creation and listing', () => {
  it('makes the creator the 1st member and lists the room only when it is public', () => {
    const h = harness();
    const open = h.create('大廳', 'public');
    const quiet = h.create('小房間', 'link', GUEST);

    assert.deepEqual(h.rooms.listPublic().map((room) => room.name), ['大廳']);
    assert.equal(open.members, 1);
    assert.deepEqual(h.rooms.membersOf(quiet.handle), [GUEST]);
    assert.deepEqual(h.rooms.listMine(GUEST).map((room) => room.name), ['小房間']);
  });

  it('refuses a name that is already taken, ignoring case', () => {
    const h = harness();
    h.create('Lobby', 'public');
    assert.deepEqual(h.rooms.create(GUEST, 'LOBBY', 'link'), { ok: false, reason: 'duplicate_name' });
    assert.equal(h.rooms.create(GUEST, 'lobby ', 'link').ok, true, 'trailing space is a different stored value: trimming belongs to the validator, not the store');
  });

  it('counts an account up to the cap and stops there', () => {
    const h = harness();
    for (let index = 0; index < ROOMS_PER_ACCOUNT; index += 1) {
      assert.equal(h.rooms.create(OWNER, `房間${String(index)}`, 'link').ok, true);
    }
    assert.deepEqual(h.rooms.create(OWNER, `房間${String(ROOMS_PER_ACCOUNT)}`, 'link'), {
      ok: false,
      reason: 'room_limit',
    });
  });

  it('gives the slot back when the owner deactivates, because deactivating is not deleting', () => {
    const h = harness();
    for (let index = 0; index < ROOMS_PER_ACCOUNT; index += 1) {
      h.create(`房${String(index)}`, 'link');
    }
    const handle = h.handleOf('房0');
    assert.equal(h.rooms.deactivate(OWNER, handle).ok, true);
    assert.equal(h.rooms.create(OWNER, '新房間', 'link').ok, true);
    assert.deepEqual(h.rooms.find(handle, true)?.visibility, 'link', 'the deactivated room and its data are still there');
  });
});

describe('admission, the 3 ways in', () => {
  it('lets anyone into a public or a link room, and lists only the public one', () => {
    const h = harness();
    const open = h.create('公開間', 'public');
    const quiet = h.create('連結間', 'link', GUEST);

    assert.equal(h.rooms.join(open.handle, STRANGER).ok, true);
    assert.equal(h.rooms.join(quiet.handle, STRANGER).ok, true);
    assert.equal(h.rooms.listPublic().length, 1);
  });

  it('keeps an invite room closed until the owner invites, and remembers the invitation after a visit', () => {
    const h = harness();
    const privateRoom = h.create('私人間', 'invite', GUEST);

    assert.deepEqual(h.rooms.join(privateRoom.handle, STRANGER), { ok: false, reason: 'not_invited' });
    assert.deepEqual(h.rooms.invite(GUEST, privateRoom.handle, STRANGER), { ok: true });
    assert.deepEqual(h.rooms.pendingInvites(privateRoom.handle), [STRANGER]);
    assert.equal(h.rooms.join(privateRoom.handle, STRANGER).ok, true);
    assert.deepEqual(h.rooms.pendingInvites(privateRoom.handle), [], 'an accepted invitation is not pending any more');

    assert.equal(h.rooms.leave(privateRoom.handle, STRANGER), true);
    assert.deepEqual(h.rooms.membersOf(privateRoom.handle), [GUEST]);
    assert.equal(h.rooms.canJoin(privateRoom.handle, STRANGER).ok, true, 'the invitation outlives the visit');
  });

  it('refuses a room nobody created, which is a different answer from not being invited', () => {
    const h = harness();
    assert.deepEqual(h.rooms.join('room999', STRANGER), { ok: false, reason: 'not_found' });
  });

  it('fills up at the cap but never locks the owner out of their own room', () => {
    const h = harness();
    const room = h.create('爆滿間', 'public');
    for (let index = 0; index < ROOM_MEMBERS_MAX - 1; index += 1) {
      assert.equal(h.rooms.join(room.handle, `person${String(index)}@corp.example`).ok, true);
    }
    assert.deepEqual(h.rooms.join(room.handle, 'last@corp.example'), { ok: false, reason: 'room_full' });
    assert.deepEqual(h.rooms.join(room.handle, OWNER), { ok: false, reason: 'already_in' }, 'the owner is inside already, so the cap never applies to them');
  });

  it('reports an existing membership instead of counting the person twice', () => {
    const h = harness();
    const room = h.create('一次就好', 'public');
    assert.equal(h.rooms.join(room.handle, GUEST).ok, true);
    assert.deepEqual(h.rooms.join(room.handle, GUEST), { ok: false, reason: 'already_in' });
    assert.equal(h.rooms.find(room.handle)?.members, 2, 'the creator and the guest, counted once');
  });
});

describe('an invitation and a visit are 2 different facts', () => {
  it('does not list a visitor as invited, because the owner never invited them', () => {
    const h = harness();
    const room = h.create('公開間', 'public');
    assert.equal(h.rooms.join(room.handle, GUEST).ok, true);

    assert.deepEqual(h.rooms.pendingInvites(room.handle), [], 'the home page would otherwise tell the owner they invited a stranger');
    assert.deepEqual(h.rooms.membersOf(room.handle), [OWNER, GUEST]);
  });

  it('lists a real invitation, and an accepted one stops being pending', () => {
    const h = harness();
    const room = h.create('邀請間', 'invite');
    h.rooms.invite(OWNER, room.handle, GUEST);
    assert.deepEqual(h.rooms.pendingInvites(room.handle), [GUEST]);

    h.rooms.join(room.handle, GUEST);
    assert.deepEqual(h.rooms.pendingInvites(room.handle), []);
    assert.equal(h.rooms.canJoin(room.handle, GUEST).ok, true, 'the invitation outlives the visit');
  });

  it('revokes an invitation without touching a membership, so uninviting a visitor cannot log them out', () => {
    const h = harness();
    const room = h.create('混合間', 'public');
    h.rooms.invite(OWNER, room.handle, STRANGER);
    assert.equal(h.rooms.join(room.handle, GUEST).ok, true);

    assert.equal(h.rooms.uninvite(OWNER, room.handle, GUEST).ok, true);
    assert.deepEqual(h.rooms.membersOf(room.handle), [OWNER, GUEST], 'a visitor who was never invited keeps their seat');

    assert.equal(h.rooms.uninvite(OWNER, room.handle, STRANGER).ok, true);
    assert.deepEqual(h.rooms.pendingInvites(room.handle), []);
  });
});

describe('what an owner can do to a room', () => {
  it('refuses every owner action to a person who does not own the room', () => {
    const h = harness();
    const room = h.create('主人的間', 'public');
    assert.deepEqual(h.rooms.deactivate(STRANGER, room.handle), { ok: false, reason: 'not_owner' });
    assert.deepEqual(h.rooms.invite(STRANGER, room.handle, GUEST), { ok: false, reason: 'not_owner' });
    assert.deepEqual(h.rooms.rename(STRANGER, room.handle, '改名失敗'), { ok: false, reason: 'not_owner' });
  });

  it('deactivates, refuses entry while down, and returns under the same handle', () => {
    const h = harness();
    const room = h.create('暫時休息', 'public');
    assert.equal(h.rooms.join(room.handle, GUEST).ok, true);

    assert.equal(h.rooms.deactivate(OWNER, room.handle).ok, true);
    assert.equal(h.rooms.find(room.handle), null, 'an inactive room is invisible to the default lookup');
    assert.deepEqual(h.rooms.join(room.handle, STRANGER), { ok: false, reason: 'deactivated' });
    assert.deepEqual(h.rooms.listPublic(), []);

    assert.equal(h.rooms.reactivate(OWNER, room.handle).ok, true);
    assert.deepEqual(h.rooms.membersOf(room.handle), [OWNER, GUEST], 'the members came back with the data');
  });

  it('will not reactivate into a name somebody else took while it was down', () => {
    const h = harness();
    const room = h.create('同一個名字', 'public');
    h.rooms.deactivate(OWNER, room.handle);
    h.create('同一個名字', 'link', GUEST);
    assert.deepEqual(h.rooms.reactivate(OWNER, room.handle), { ok: false, reason: 'deactivated' });
  });

  it("renames within the owner's rights and refuses a clash", () => {
    const h = harness();
    const first = h.create('第一間', 'public');
    h.create('第二間', 'public', GUEST);
    assert.equal(h.rooms.rename(OWNER, first.handle, '改好了').ok, true);
    assert.deepEqual(h.rooms.rename(OWNER, first.handle, '第二間'), { ok: false, reason: 'duplicate_name' });
  });

  it('does not let the owner leave, because leaving would strand the room without anybody able to open it', () => {
    const h = harness();
    const room = h.create('無主之地', 'public');
    assert.equal(h.rooms.leave(room.handle, OWNER), false);
    assert.deepEqual(h.rooms.membersOf(room.handle), [OWNER]);
  });
});

describe('the order the 2 lists arrive in', () => {
  it('puts the fullest public room first, because that is the sentence PROTOCOL makes', () => {
    const h = harness();
    h.create('zeta', 'public');
    const middle = h.create('mid', 'public');
    h.create('alpha', 'public');
    const busy = h.create('busy', 'public');

    assert.equal(h.rooms.join(busy.handle, GUEST).ok, true);
    assert.equal(h.rooms.join(busy.handle, STRANGER).ok, true);
    assert.equal(h.rooms.join(middle.handle, STRANGER).ok, true);

    assert.deepEqual(
      h.rooms.listPublic().map((room) => room.name),
      ['busy', 'mid', 'zeta', 'alpha'],
      'headcount dominates and a tie falls back to age; alphabetical output would mean the sort changed silently',
    );
  });

  it('keeps a tied room ahead of a newcomer, so a room cannot buy its way to the top by being created later', () => {
    const h = harness();
    h.create('older', 'public');
    h.create('newer', 'public');

    assert.deepEqual(h.rooms.listPublic().map((room) => room.name), ['older', 'newer']);
  });

  it('lists what a person belongs to with the live rooms first, then by age', () => {
    const h = harness();
    h.create('older', 'public');
    const down = h.create('zulu', 'link');
    h.create('newer', 'public');

    assert.equal(h.rooms.deactivate(OWNER, down.handle).ok, true);

    assert.deepEqual(
      h.rooms.listMine(OWNER).map((room) => room.name),
      ['older', 'newer', 'zulu'],
      'a room that is down stays visible to its owner, but never above the live ones',
    );
  });
});
