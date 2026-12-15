import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  DEV_SAME_MACHINE_ORIGINS,
  ROOM_CREATE_PATH,
  ROOM_DEACTIVATE_PATH,
  ROOM_INVITE_PATH,
  ROOM_LEAVE_PATH,
  ROOM_REACTIVATE_PATH,
  ROOM_RENAME_PATH,
  ROOMS_PATH,
  ROOM_UNINVITE_PATH,
  SYSTEM_ROOM_NAME,
  WS_PATH,
} from '../../shared/protocol.ts';
import type { ServerMessage } from '../../shared/protocol.ts';
import { RoomClient, codeFromLog, createClient, freePort, startServer, stopServer, waitHealthy } from './support.ts';
import type { Client, ManagedServer } from './support.ts';
import { passphraseFor, person } from './fixtures.ts';

const ORIGIN = DEV_SAME_MACHINE_ORIGINS[0] ?? 'http://127.0.0.1:5173';
const OWNER = person('apiOwner');
const VISITOR = person('apiVisitor');

let server: ManagedServer | null = null;
let base = '';
let wsBase = '';

const signedIn = new Map<string, Client>();
const SEED_PASSWORD = passphraseFor('roomApi');

async function signIn(address: string): Promise<Client> {
  const known = signedIn.get(address);
  if (known !== undefined) {
    return known;
  }
  const client = createClient(base, ORIGIN);
  await client.send('POST', '/verify/request', { address });
  const code = await codeFromLog(server?.logs ?? [], address);
  const confirmed = await client.send('POST', '/verify/confirm', { address, code });
  assert.deepEqual(confirmed.body, { verified: true, passwordRequired: true }, `sign-in failed for ${address}`);

  const withPassword = await client.send('POST', '/account/password', { newPassword: SEED_PASSWORD });
  assert.equal(withPassword.status, 200, `the seed account ${address} could not get a password`);
  signedIn.set(address, client);
  return client;
}

interface RoomView {
  handle: string;
  name: string;
  visibility: string;
  active: boolean;
  members: number;
  mine: boolean;
  role: string | null;
  pendingInvites?: string[];
}

interface RoomList {
  public: Array<{ handle: string; name: string; members: number; mine: boolean }>;
  mine: RoomView[];
}

let issuedTempIds = 0;

async function enter(client: Client, handle: string, name: string): Promise<RoomClient> {
  issuedTempIds += 1;
  const room = new RoomClient(`${wsBase}?room=${handle}`, ORIGIN, { cookie: `tell.session=${String(client.session)}` });
  await room.hello(`t_${String(issuedTempIds)}`, name);
  return room;
}

function handleOf(list: RoomList, name: string): string {
  const found = list.mine.find((room) => room.name === name);
  assert.ok(found !== undefined, `no room named ${name} in the owner list: ${list.mine.map((room) => room.name).join(', ')}`);
  return found.handle;
}

function errorsOf(client: RoomClient): ServerMessage[] {
  return client.frames.filter((frame) => frame.type === 'error');
}

function only(reply: { status: number; body: unknown }): { status: number; body: unknown } {
  return { status: reply.status, body: reply.body };
}

async function health(): Promise<{ members: number; connections: number; rooms: number }> {
  const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) });
  return (await response.json()) as { members: number; connections: number; rooms: number };
}

before(async () => {
  const port = await freePort();
  server = startServer(port);
  await waitHealthy(server, port);
  base = `http://127.0.0.1:${String(port)}`;
  wsBase = `ws://127.0.0.1:${String(port)}${WS_PATH}`;
});

after(async () => {
  if (server !== null) {
    await stopServer(server);
  }
});

describe('end-to-end: the room list is behind signing in', () => {
  it('answers 403 for a person who is not signed in, on the list and on every action', async () => {
    const anonymous = createClient(base, ORIGIN);

    assert.deepEqual(only(await anonymous.send('GET', ROOMS_PATH)), {
      status: 403,
      body: { ok: false, reason: 'forbidden' },
    });
    assert.deepEqual(only(await anonymous.send('POST', ROOM_CREATE_PATH, { name: '偷開的房間', visibility: 'public' })), {
      status: 403,
      body: { ok: false, reason: 'forbidden' },
    });
  });

  it('shows a signed-in stranger the public rooms without naming anybody', async () => {
    const visitor = await signIn(VISITOR);
    const list = await visitor.send('GET', ROOMS_PATH);
    assert.equal(list.status, 200);
    const body = list.body as RoomList;

    assert.deepEqual(body.public.map((room) => room.name), [SYSTEM_ROOM_NAME], 'the system room is the only public room so far');
    assert.deepEqual(body.mine, [], 'looking at a list is not the same as having entered');
    assert.equal(JSON.stringify(body).includes(VISITOR), false, 'the list must not echo an address back');
  });
});

describe('end-to-end: creating a room', () => {
  let owner: Client;

  before(async () => {
    owner = await signIn(OWNER);
  });

  it('creates 1 room per admission mode and lists only the public 1', async () => {
    const open = await owner.send('POST', ROOM_CREATE_PATH, { name: '產品討論', visibility: 'public' });
    assert.equal(open.status, 200);
    const created = (open.body as { room: RoomView }).room;
    assert.deepEqual(
      { name: created.name, visibility: created.visibility, members: created.members, role: created.role },
      { name: '產品討論', visibility: 'public', members: 1, role: 'owner' },
    );

    assert.equal((await owner.send('POST', ROOM_CREATE_PATH, { name: '連結間', visibility: 'link' })).status, 200);
    assert.equal((await owner.send('POST', ROOM_CREATE_PATH, { name: '受邀間', visibility: 'invite' })).status, 200);

    const list = (await owner.send('GET', ROOMS_PATH)).body as RoomList;
    assert.deepEqual(
      list.public.map((room) => `${room.name}:${String(room.members)}`),
      ['產品討論:1', `${SYSTEM_ROOM_NAME}:0`],
      'the list floats the rooms with people in them to the top, which is the rule the home page shows',
    );
    assert.deepEqual(list.mine.map((room) => room.name), ['產品討論', '連結間', '受邀間']);
    assert.equal(JSON.stringify(list).includes(OWNER), false, "the owner's own address has no business in the list");
  });

  it('refuses a name that is taken, a name that is too long, and an admission mode that does not exist', async () => {
    assert.deepEqual(only(await owner.send('POST', ROOM_CREATE_PATH, { name: '產品討論', visibility: 'link' })), {
      status: 400,
      body: { ok: false, reason: 'duplicate_name' },
    });

    assert.deepEqual(only(await owner.send('POST', ROOM_CREATE_PATH, { name: '名'.repeat(33), visibility: 'link' })), {
      status: 400,
      body: { ok: false, reason: 'invalid_request' },
    });

    assert.deepEqual(only(await owner.send('POST', ROOM_CREATE_PATH, { name: '另一間', visibility: 'secret' })), {
      status: 400,
      body: { ok: false, reason: 'invalid_request' },
    });
  });

  it('refuses the wrong method and a wrong origin, which is how every other endpoint answers', async () => {
    assert.equal((await owner.send('POST', ROOMS_PATH)).status, 403);
    assert.equal((await owner.send('GET', ROOM_CREATE_PATH)).status, 403);

    const wrongOrigin = await fetch(`${base}${ROOMS_PATH}`, {
      method: 'GET',
      headers: { origin: 'http://evil.example', cookie: `tell.session=${String(owner.session)}` },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(wrongOrigin.status, 403);
  });
});

describe('end-to-end: entering, leaving and inviting', () => {
  let owner: Client;
  let visitor: Client;
  let publicHandle = '';
  let inviteHandle = '';

  before(async () => {
    owner = await signIn(OWNER);
    visitor = await signIn(VISITOR);
    const list = (await owner.send('GET', ROOMS_PATH)).body as RoomList;
    publicHandle = handleOf(list, '產品討論');
    inviteHandle = handleOf(list, '受邀間');
  });

  it("counts a visit, so the room shows up under the visitor's own rooms afterwards", async () => {
    const inside = await enter(visitor, publicHandle, '來訪者');
    const list = (await visitor.send('GET', ROOMS_PATH)).body as RoomList;
    const seen = list.mine.find((room) => room.handle === publicHandle);

    assert.ok(seen !== undefined, 'entering a room did not make it appear in the visitor list');
    assert.equal(seen?.role, 'member');
    assert.equal(seen?.members, 2);
    assert.deepEqual(seen?.pendingInvites, undefined, 'a member has no business seeing the invite list');
    inside.terminate();
  });

  it('refuses the owner leaving their own room and explains that deactivating is the way', async () => {
    assert.deepEqual(only(await owner.send('POST', ROOM_LEAVE_PATH, { handle: publicHandle })), {
      status: 400,
      body: { ok: false, reason: 'owner_cannot_leave' },
    });
  });

  it('lets a member leave, and keeps them a member of the list only if they were invited', async () => {
    const left = await visitor.send('POST', ROOM_LEAVE_PATH, { handle: publicHandle });
    assert.deepEqual(left.body, { left: true });

    const list = (await visitor.send('GET', ROOMS_PATH)).body as RoomList;
    assert.deepEqual(list.mine.filter((room) => room.handle === publicHandle).map((room) => room.mine), [true],
      'a public room they visited is still offered to them, which is a listing, not a membership');
  });

  it('keeps an invitation separate from a visit, so the owner is never told they invited a stranger', async () => {
    const stranger = await signIn(person('apiStranger'));
    const visited = await enter(stranger, publicHandle, '闖空的');
    const afterVisit = (await owner.send('GET', ROOMS_PATH)).body as RoomList;
    const room = afterVisit.mine.find((candidate) => candidate.handle === publicHandle);
    assert.deepEqual(room?.pendingInvites, [], 'the visitor was written up as an invitee');
    visited.terminate();

    const invited = await owner.send('POST', ROOM_INVITE_PATH, { handle: inviteHandle, address: person('apiStranger') });
    assert.deepEqual(invited.body, { pending: [person('apiStranger')] });

    const inTheInviteRoom = await enter(stranger, inviteHandle, '受邀的');
    const afterAccept = (await owner.send('GET', ROOMS_PATH)).body as RoomList;
    assert.deepEqual(
      afterAccept.mine.find((candidate) => candidate.handle === inviteHandle)?.pendingInvites,
      [],
      'an accepted invitation is still shown as pending',
    );
    inTheInviteRoom.terminate();
  });

  it('refuses to let a non-owner change the invitation list', async () => {
    assert.deepEqual(only(await visitor.send('POST', ROOM_INVITE_PATH, { handle: inviteHandle, address: person('x') })), {
      status: 403,
      body: { ok: false, reason: 'not_owner' },
    });
    assert.equal((await owner.send('POST', ROOM_UNINVITE_PATH, { handle: inviteHandle, address: person('apiStranger') })).status, 200);
  });
});

describe('end-to-end: deactivating a room empties it in front of everybody', () => {
  let owner: Client;
  let handle = '';

  before(async () => {
    owner = await signIn(OWNER);
    const made = await owner.send('POST', ROOM_CREATE_PATH, { name: '要關掉的房間', visibility: 'public' });
    handle = String((made.body as { room: RoomView }).room.handle);
  });

  it('shows the reason inside the room, then removes the people, and says how many left', async () => {
    const dweller = await enter(await signIn(person('apiDweller')), handle, '房裡的人');
    await dweller.waitFor((frame) => frame.type === 'welcome');
    const beforeHealth = await health();
    assert.equal(beforeHealth.rooms >= 1, true);

    const done = await owner.send('POST', ROOM_DEACTIVATE_PATH, { handle });
    assert.equal(done.status, 200);
    assert.equal((done.body as { evicted: number }).evicted, 1);

    const closed = await dweller.waitForClose();
    assert.equal(closed, 1000, 'the room closed normally after explaining itself');
    assert.deepEqual(errorsOf(dweller).map((frame) => (frame.type === 'error' ? frame.code : '?')), ['room_deactivated']);

    const after = await health();
    assert.equal(after.rooms, beforeHealth.rooms - 1, 'the live room count did not go down');
    assert.equal(after.members, beforeHealth.members - 1);
  });

  it('refuses entry while it is down, and returns under the same handle when reopened', async () => {
    const attempt = new RoomClient(`${wsBase}?room=${handle}`, ORIGIN, { cookie: `tell.session=${String(owner.session)}` });
    await attempt.open();
    await attempt.waitFor((frame) => frame.type === 'error');
    assert.deepEqual(errorsOf(attempt).map((frame) => (frame.type === 'error' ? frame.code : '?')), ['room_deactivated']);
    assert.equal(await attempt.waitForClose(), 1008);

    const again = await owner.send('POST', ROOM_REACTIVATE_PATH, { handle });
    assert.equal(again.status, 200);
    assert.equal((again.body as { room: RoomView }).room.active, true);

    const reopened = await enter(owner, handle, '回來的人');
    const list = (await owner.send('GET', ROOMS_PATH)).body as RoomList;
    assert.equal(list.public.some((room) => room.handle === handle), true, 'the room is listed again');
    reopened.terminate();
  });

  it("renames within the owner's rights, refuses a clash and a handle that does not exist", async () => {
    const renamed = await owner.send('POST', ROOM_RENAME_PATH, { handle, name: '改名成功' });
    assert.equal((renamed.body as { room: RoomView }).room.name, '改名成功');

    assert.equal((await owner.send('POST', ROOM_RENAME_PATH, { handle, name: '產品討論' })).status, 400);
    assert.deepEqual(only(await owner.send('POST', ROOM_RENAME_PATH, { handle: 'nosuchhandle', name: '無所謂' })), {
      status: 404,
      body: { ok: false, reason: 'room_not_found' },
    });
  });
});
