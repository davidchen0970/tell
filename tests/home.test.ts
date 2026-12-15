import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  homeStage,
  handleFromSearch,
  parseRoomLists,
  roomActions,
  roomLabel,
  roomUrl,
} from '../src/lib/home.ts';
import type { RoomCard } from '../src/lib/home.ts';

function card(overrides: Partial<RoomCard> = {}): RoomCard {
  return {
    handle: 'h1',
    name: '測試間',
    visibility: 'public',
    members: 1,
    active: true,
    role: null,
    pendingInvites: null,
    ...overrides,
  };
}

describe('the 1 question the home page answers first', () => {
  it('shows nothing until the session is known, because a flash of the wrong page is worse', () => {
    assert.equal(homeStage({ loading: true, verified: false, nickname: null }), 'loading');
  });

  it('asks a person who is not signed in to sign in, and offers no room list', () => {
    assert.equal(homeStage({ loading: false, verified: false, nickname: '已有名字但沒登入' }), 'signing-in');
  });

  it('asks for a name once, after signing in, before showing any room', () => {
    assert.equal(homeStage({ loading: false, verified: true, nickname: null }), 'naming');
    assert.equal(homeStage({ loading: false, verified: true, nickname: '' }), 'naming');
    assert.equal(homeStage({ loading: false, verified: true, nickname: '老張' }), 'rooms');
  });
});

describe('what a person may do to a room, by role and state', () => {
  it('gives the owner everything except leaving, because the server refuses that too', () => {
    assert.deepEqual(roomActions(card({ role: 'owner' })), ['enter', 'deactivate', 'rename', 'invites']);
  });

  it('gives a member entering and leaving only', () => {
    assert.deepEqual(roomActions(card({ role: 'member' })), ['enter', 'leave']);
  });

  it('gives a stranger only entering, which is what a public room is for', () => {
    assert.deepEqual(roomActions(card({ role: null })), ['enter']);
  });

  it('offers a deactivated room only to its owner, and not as a place to enter', () => {
    assert.deepEqual(roomActions(card({ role: 'owner', active: false })), ['reactivate', 'rename', 'invites']);
    assert.deepEqual(roomActions(card({ role: 'member', active: false })), []);
    assert.deepEqual(roomActions(card({ role: null, active: false })), []);
  });

  it('labels the state a person acts on, not the field that stores it', () => {
    assert.equal(roomLabel(card({ role: 'owner' })), '我是房東');
    assert.equal(roomLabel(card({ active: false })), '已停用');
    assert.equal(roomLabel(card({ visibility: 'invite' })), '受邀制');
    assert.equal(roomLabel(card({ visibility: 'link' })), '不列榜');
  });
});

describe('the list body a server answers with, read defensively', () => {
  it('keeps the rows it understands and drops the rest', () => {
    const lists = parseRoomLists({
      public: [card({ handle: 'a', name: '好的' }), { handle: 1 }, null, 'nope'],
      mine: [card({ handle: 'b', name: '我的', role: 'owner', pendingInvites: ['x@corp.example'] })],
    });

    assert.deepEqual(lists.public.map((room) => room.handle), ['a']);
    assert.deepEqual(lists.mine[0]?.pendingInvites, ['x@corp.example']);
  });

  it('treats a missing or wrong-shaped body as 2 empty lists rather than throwing', () => {
    assert.deepEqual(parseRoomLists(undefined), { public: [], mine: [] });
    assert.deepEqual(parseRoomLists(null), { public: [], mine: [] });
    assert.deepEqual(parseRoomLists({ public: 'not a list' }), { public: [], mine: [] });
  });

  it('reads the room a page asks for, and treats an empty one as no request', () => {
    assert.equal(handleFromSearch('?room=h1'), 'h1');
    assert.equal(handleFromSearch('?room='), null);
    assert.equal(handleFromSearch(''), null);
    assert.equal(handleFromSearch('?other=1&room=h2'), 'h2');
  });

  it('builds an address that survives a handle needing no escaping and one that does', () => {
    assert.equal(roomUrl('h1', '/'), '/?room=h1');
    assert.equal(roomUrl('a-b_c', '/chat'), '/chat?room=a-b_c', 'a real handle is base64url, so it needs nothing');
    assert.equal(roomUrl('a b', '/'), '/?room=a+b', 'a name with a space still round-trips: the query encodes it');
    assert.equal(handleFromSearch(new URL(roomUrl('a b', '/'), 'http://x').search), 'a b');
  });
});
