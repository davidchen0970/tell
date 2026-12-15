import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openDatabase } from '../server/database';
import { openHistoryRegistry } from '../server/sqlite-history';
import { openRoomHubs } from '../server/room-hubs';
import type { RoomHubs } from '../server/room-hubs';
import { CLOSE_ROOM_GONE } from '../server/hub';
import type { HubClient, SocketLike } from '../server/hub';
import { REJECT_LABEL } from '../shared/protocol';
import { FakeSocket, framesOf, join, makeHub, namesOf, welcomeOf } from './support/socket';

const LOBBY = 'system';
const OTHER = 'room-b';

interface Harness {
  rooms: RoomHubs;
  clock: ReturnType<typeof makeHub>['clock'];
}

function registry(): Harness {
  const histories = openHistoryRegistry(openDatabase(':memory:'));
  const withClock = makeHub();
  return {
    rooms: openRoomHubs({
      histories,
      now: withClock.clock.now,
      schedule: withClock.clock.schedule,
    }),
    clock: withClock.clock,
  };
}

function speak(hub: ReturnType<RoomHubs['forRoom']>, client: HubClient, text: string, clientMsgId: string): void {
  hub.ingest(client, JSON.stringify({ type: 'chat', clientMsgId, text }));
}

describe('1 hub per room', () => {
  it('hands back the same hub for the same room, because 2 hubs would be 2 rooms', () => {
    const { rooms } = registry();
    assert.equal(rooms.forRoom(LOBBY), rooms.forRoom(LOBBY));
    assert.notEqual(rooms.forRoom(LOBBY), rooms.forRoom(OTHER));
  });

  it('keeps presence inside the room it belongs to', () => {
    const { rooms } = registry();
    join(rooms.forRoom(LOBBY), 't_1', '大廳客');
    join(rooms.forRoom(OTHER), 't_2', 'B 房客');

    assert.deepEqual(namesOf(rooms.forRoom(LOBBY).members()), ['大廳客']);
    assert.deepEqual(namesOf(rooms.forRoom(OTHER).members()), ['B 房客']);
    assert.equal(rooms.totalMembers(), 2);
    assert.equal(rooms.totalConnections(), 2);
  });

  it('gives every room its own restart token and its own message counter', () => {
    const { rooms } = registry();
    const lobby = rooms.forRoom(LOBBY);
    const other = rooms.forRoom(OTHER);

    const lobbySpeaker = join(lobby, 't_1', '甲');
    const otherSpeaker = join(other, 't_2', '乙');
    speak(lobby, lobbySpeaker.client, '大廳訊息', 'c1');
    speak(other, otherSpeaker.client, 'B 房訊息', 'c2');

    assert.equal(lobby.history.size(), 1);
    assert.equal(other.history.size(), 1);
    assert.notEqual(lobby.epoch, other.epoch, 'the 2 rooms announce themselves as 2 separate histories');
    assert.notEqual(
      lobby.history.recent()[0]?.id,
      other.history.recent()[0]?.id,
      'the 1st message of each room cannot be mistaken for the same message',
    );
  });

  it('sweeps every opened room, so a dead socket in room B is not kept alive by room A', () => {
    const { rooms } = registry();
    const lobbySocket = new FakeSocket();
    const otherSocket = new FakeSocket();
    const lobbyClient = rooms.forRoom(LOBBY).add(lobbySocket);
    const otherClient = rooms.forRoom(OTHER).add(otherSocket);
    rooms.forRoom(LOBBY).markAlive(lobbyClient);
    rooms.forRoom(OTHER).markAlive(otherClient);

    rooms.sweepAll();

    assert.equal(lobbySocket.pingCount, 1);
    assert.equal(otherSocket.pingCount, 1);
  });

  it('counts only the rooms that were actually opened, which is what the health endpoint reports', () => {
    const { rooms } = registry();
    assert.deepEqual(rooms.opened(), []);
    rooms.forRoom(LOBBY);
    rooms.forRoom(OTHER);
    assert.deepEqual(rooms.opened(), [LOBBY, OTHER]);
  });
});

describe('closing a room with a reason', () => {
  it('shows the reason inside the room before removing anybody, and reports how many left', () => {
    const { rooms } = registry();
    const hub = rooms.forRoom(LOBBY);
    const first = join(hub, 't_1', '甲');
    const second = join(hub, 't_2', '乙');

    const evicted = rooms.closeRoom(LOBBY, 'room_deactivated');

    assert.equal(evicted, 2);
    for (const { socket } of [first, second]) {
      const errors = framesOf(socket, 'error');
      assert.equal(errors.length, 1, 'the reason arrives as 1 frame, not 2');
      assert.equal(errors[0]?.code, 'room_deactivated');
      assert.equal(errors[0]?.message, REJECT_LABEL.room_deactivated);
      assert.deepEqual(socket.closedWith, { code: CLOSE_ROOM_GONE, reason: 'room_deactivated' });
    }
    assert.equal(rooms.totalConnections(), 0);
  });

  it('forgets the room, so reopening it is a fresh hub over the same history', () => {
    const { rooms } = registry();
    const hub = rooms.forRoom(LOBBY);
    const speaker = join(hub, 't_1', '甲');
    speak(hub, speaker.client, '停用前', 'c1');

    rooms.closeRoom(LOBBY, 'room_deactivated');
    assert.deepEqual(rooms.opened(), []);

    const reopened = rooms.forRoom(LOBBY);
    assert.notEqual(reopened, hub);
    assert.equal(reopened.epoch, hub.epoch, 'the room is the same room, so it keeps its restart token');
    assert.equal(reopened.history.size(), 1, 'the history survived the eviction, only the people left');
  });

  it('says nothing when the room was never opened, because nobody was inside', () => {
    const { rooms } = registry();
    assert.equal(rooms.closeRoom('never-opened', 'room_not_found'), 0);
  });

  it('hands a newcomer to a reopened room the retained history, not an empty room', () => {
    const { rooms } = registry();
    const hub = rooms.forRoom(LOBBY);
    const speaker = join(hub, 't_1', '甲');
    speak(hub, speaker.client, '停用前寫的', 'c1');
    rooms.closeRoom(LOBBY, 'room_deactivated');

    const socket = new FakeSocket();
    const client = rooms.forRoom(LOBBY).add(socket);
    rooms.forRoom(LOBBY).ingest(client, JSON.stringify({ type: 'hello', tempId: 't_2', name: '新來的' }));

    const welcome = welcomeOf(socket);
    assert.equal(welcome.historyMode, 'full');
    assert.deepEqual(welcome.history.map((entry) => entry.text), ['停用前寫的']);
  });
});
