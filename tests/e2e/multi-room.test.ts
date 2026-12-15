import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEV_SAME_MACHINE_ORIGINS,
  ROOM_QUERY_PARAM,
  SYSTEM_ROOM_HANDLE,
  SYSTEM_ROOM_NAME,
  WS_PATH,
} from '../../shared/protocol.ts';
import { openDatabase } from '../../server/database.ts';
import { openRooms } from '../../server/rooms.ts';
import {
  RoomClient,
  codeFromLog,
  createClient,
  freePort,
  seededStore,
  seedPersonOn,
  startServer,
  stopServer,
  waitHealthy,
} from './support.ts';
import type { Client, ManagedServer, SeededStore } from './support.ts';
import { passphraseFor, person, witnessPerson, witnessSource } from './fixtures.ts';
import type { RejectMessage, ServerMessage } from '../../shared/protocol.ts';

const ORIGIN = DEV_SAME_MACHINE_ORIGINS[0] ?? 'http://127.0.0.1:5173';
const WITNESS_PASSWORD = passphraseFor('witness');
const OWNER = person('ownerE2e');
const GUEST = person('guestE2e');
const STRANGER = person('strangerE2e');
const LINK_ROOM = 'seed-link';
const PRIVATE_ROOM = 'seed-invite';

let server: ManagedServer | null = null;
let base = '';
let wsBase = '';
let directory = '';
const tokens: string[] = [];

function witness(index = 0, room?: string): RoomClient {
  const token = tokens[index];
  if (token === undefined) {
    throw new Error(`no seeded credential at index ${String(index)}`);
  }
  return new RoomClient(wsUrl(room), ORIGIN, { cookie: `tell.session=${token}` });
}

function wsUrl(room?: string): string {
  if (room === undefined) {
    return wsBase;
  }
  return `${wsBase}?${ROOM_QUERY_PARAM}=${room}`;
}

async function signIn(address: string): Promise<Client> {
  const client = createClient(base, ORIGIN);
  await client.send('POST', '/verify/request', { address });
  const code = await codeFromLog(server?.logs ?? [], address);
  const confirmed = await client.send('POST', '/verify/confirm', { address, code });
  assert.deepEqual(confirmed.body, { verified: true, passwordRequired: true }, `sign-in failed for ${address}`);
  const withPassword = await client.send('POST', '/account/password', { newPassword: WITNESS_PASSWORD });
  assert.equal(withPassword.status, 200, `sign-in for ${address} could not finish with a password`);
  return client;
}

function errorCode(client: RoomClient): string | null {
  const frame = client.frames.find((candidate): candidate is RejectMessage => candidate.type === 'error');
  return frame === undefined ? null : frame.code;
}

function chatTexts(client: RoomClient): string[] {
  return client.frames
    .filter((frame: ServerMessage) => frame.type === 'chat')
    .map((frame) => (frame.type === 'chat' ? frame.entry.text : ''));
}

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'tell-rooms-'));
  const dbPath = join(directory, 'tell.db');

  const seeded = openDatabase(dbPath);
  const handles = [LINK_ROOM, PRIVATE_ROOM];
  const rooms = openRooms(seeded, { newHandle: () => String(handles.shift()) });
  assert.equal(rooms.create(OWNER, '連結房間', 'link').ok, true);
  assert.equal(rooms.create(OWNER, '受邀房間', 'invite').ok, true);
  assert.deepEqual(
    rooms.listMine(OWNER).map((room) => [room.handle, room.visibility]),
    [[LINK_ROOM, 'link'], [PRIVATE_ROOM, 'invite']],
  );

  for (let index = 0; index < 12; index += 1) {
    tokens.push(await seedPersonOn(seeded, witnessPerson(index), witnessSource(index)));
  }

  const port = await freePort();
  server = startServer(port, { DB_PATH: dbPath });
  await waitHealthy(server, port);
  base = `http://127.0.0.1:${String(port)}`;
  wsBase = `ws://127.0.0.1:${String(port)}${WS_PATH}`;
});

after(async () => {
  if (server !== null) {
    await stopServer(server);
  }
  rmSync(directory, { recursive: true, force: true });
});

describe('end-to-end: the room is chosen when the connection is made', () => {
  it('names the room in the welcome, which is what the header shows instead of a handle', async () => {
    const client = witness(0);
    const welcome = await client.hello('t_named', '大廳客');

    assert.equal(welcome.self.name, '大廳客');
    assert.equal(welcome.roomName, SYSTEM_ROOM_NAME, 'the header has to say which room this is, not the handle');
    client.terminate();
  });

  it('refuses even the system room to a connection that is not signed in', async () => {
    const client = new RoomClient(wsUrl());
    await client.open();
    await client.waitFor((frame) => frame.type === 'error');

    assert.equal(errorCode(client), 'sign_in_required');
    assert.equal(await client.waitForClose(), 1008);
  });

  it('treats an empty room parameter as no parameter, which is what the client already assumes', async () => {
    const client = new RoomClient(`${wsBase}?${ROOM_QUERY_PARAM}=`, ORIGIN, {
      cookie: `tell.session=${String(tokens[1])}`,
    });
    const welcome = await client.hello('t_empty', '空參數');

    assert.equal(welcome.self.name, '空參數', 'an empty handle used to answer room_not_found while the client meant the lobby');
    client.terminate();
  });

  it('refuses a handle nobody created, and says it is missing rather than closed', async () => {
    const client = new RoomClient(wsUrl('no-such-room'));
    await client.open();
    const frame = await client.waitFor((candidate) => candidate.type === 'error');

    assert.equal(frame !== null && frame.type === 'error' ? frame.code : null, 'room_not_found');
    assert.equal(await client.waitForClose(), 1008);
  });

  it('refuses an anonymous person a room that is not the system room, and names signing in as the way in', async () => {
    const client = new RoomClient(wsUrl(LINK_ROOM));
    await client.open();
    await client.waitFor((candidate) => candidate.type === 'error');

    assert.equal(errorCode(client), 'sign_in_required');
    assert.equal(await client.waitForClose(), 1008);
  });

  it('admits a signed-in person into a link room that is not listed anywhere', async () => {
    const signedIn = await signIn(GUEST);
    const client = new RoomClient(wsUrl(LINK_ROOM), ORIGIN, {
      cookie: `tell.session=${String(signedIn.session)}`,
    });
    const welcome = await client.hello('t_link', '連結客');

    assert.deepEqual(welcome.history, [], 'the room is new, and that is not an error');
    client.terminate();
  });

  it('keeps 2 rooms apart: presence and messages never cross', async () => {
    const owner = await signIn(OWNER);
    const lobby = new RoomClient(wsUrl(), ORIGIN, { cookie: `tell.session=${String(owner.session)}` });
    const lobbyWelcome = await lobby.hello('t_lobby', '大廳的人');
    assert.deepEqual(lobbyWelcome.members.map((member) => member.name), ['大廳的人']);

    const elsewhere = new RoomClient(wsUrl(LINK_ROOM), ORIGIN, {
      cookie: `tell.session=${String(owner.session)}`,
    });
    await elsewhere.hello('t_elsewhere', '另一個房間的人');

    lobby.sendText('c_lobby_1', '只有大廳看得到');
    const arrived = await lobby.waitFor((candidate) => candidate.type === 'chat');
    assert.ok(arrived !== null, 'the lobby message was never echoed');

    const namesInLobby = lobby.frames
      .filter((frame: ServerMessage) => frame.type === 'members')
      .map((frame) => (frame.type === 'members' ? frame.members.map((member) => member.name).join(',') : ''));
    assert.ok(
      namesInLobby.every((names) => !names.includes('另一個房間的人')),
      `the lobby learned about somebody outside it: ${namesInLobby.join(' | ')}`,
    );
    assert.deepEqual(chatTexts(elsewhere), [], 'the other room received a message that was not its own');

    lobby.terminate();
    elsewhere.terminate();
  });

  it('refuses a signed-in stranger an invite room, then admits them once the owner names them', async () => {
    const stranger = await signIn(STRANGER);
    const refused = new RoomClient(wsUrl(PRIVATE_ROOM), ORIGIN, {
      cookie: `tell.session=${String(stranger.session)}`,
    });
    await refused.open();
    await refused.waitFor((candidate) => candidate.type === 'error');

    assert.equal(errorCode(refused), 'not_invited');
    assert.equal(await refused.waitForClose(), 1008);

    const seeded = openDatabase(join(directory, 'tell.db'));
    const rooms = openRooms(seeded);
    const privateHandle = rooms.listMine(OWNER).find((room) => room.name === '受邀房間')?.handle;
    assert.ok(privateHandle !== undefined);
    assert.equal(rooms.invite(OWNER, privateHandle, STRANGER).ok, true);

    const admitted = new RoomClient(wsUrl(PRIVATE_ROOM), ORIGIN, {
      cookie: `tell.session=${String(stranger.session)}`,
    });
    const welcome = await admitted.hello('t_invited', '受邀者');
    assert.equal(welcome.self.name, '受邀者');
    admitted.terminate();
  });
});

describe('end-to-end: health across rooms', () => {
  let quietServer: ManagedServer | null = null;
  let quietBase = '';
  let quietWs = '';
  let quietStore: SeededStore | null = null;

  before(async () => {
    const port = await freePort();
    quietStore = await seededStore(4);
    quietServer = startServer(port, { DB_PATH: quietStore.dbPath });
    await waitHealthy(quietServer, port);
    quietBase = `http://127.0.0.1:${String(port)}`;
    quietWs = `ws://127.0.0.1:${String(port)}${WS_PATH}`;
  });

  after(async () => {
    if (quietServer !== null) {
      await stopServer(quietServer);
    }
    quietStore?.dispose();
  });

  async function health(): Promise<{ rooms: number; members: number; connections: number; historySize: number }> {
    const response = await fetch(`${quietBase}/health`, { signal: AbortSignal.timeout(5000) });
    return (await response.json()) as { rooms: number; members: number; connections: number; historySize: number };
  }

  it('starts with no room live, because a hub exists only once somebody is in it', async () => {
    const fresh = await health();
    assert.deepEqual(
      { rooms: fresh.rooms, members: fresh.members, connections: fresh.connections },
      { rooms: 0, members: 0, connections: 0 },
      'nobody has connected, so no room should be counted as live',
    );
  });

  it('counts the rooms that are live and adds their people together', async () => {
    const before = await health();
    assert.equal(before.members, 0, 'a server nobody has entered cannot report members');

    const lobby = new RoomClient(quietWs, ORIGIN, { cookie: String(quietStore?.cookie(0)) });
    await lobby.hello('t_health_a', '健康檢查甲');
    const oneRoom = await health();
    assert.equal(oneRoom.rooms, 1, 'the 1 room with a person in it is live');
    assert.equal(oneRoom.members, 1);

    const elsewhere = new RoomClient(`${quietWs}?${ROOM_QUERY_PARAM}=${SYSTEM_ROOM_HANDLE}`, ORIGIN, {
      cookie: String(quietStore?.cookie(1)),
    });
    await elsewhere.hello('t_health_b', '健康檢查乙');
    const stillOne = await health();
    assert.equal(stillOne.rooms, 1, 'the same handle entered twice is still 1 room');
    assert.equal(stillOne.members, 2, 'both people are counted together, not per room');

    lobby.terminate();
    elsewhere.terminate();
  });

  it('keeps the totals honest after everybody leaves, which is what an operator reads', async () => {
    const inside = new RoomClient(quietWs, ORIGIN, { cookie: String(quietStore?.cookie(2)) });
    await inside.hello('t_health_c', '短暫訪問');
    inside.terminate();
    const deadline = Date.now() + 5000;
    for (;;) {
      const snapshot = await health();
      if (snapshot.members === 0) {
        assert.equal(snapshot.rooms, 1, 'the room stays live until a new entry needs it, and the count is what matters');
        break;
      }
      if (Date.now() > deadline) {
        assert.fail('the member count never returned to zero after the last person left');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });
});
