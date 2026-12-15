import assert from 'node:assert/strict';
import { accountReasonLabel } from '../src/lib/account-api';
import { describe, it } from 'node:test';
import { PASSWORD_MIN_LENGTH } from '../shared/protocol';
import {
  homeStage,
  handleFromSearch,
  isAdmitted,
  parseRoomLists,
  passwordDraftState,
  pendingRoomPlan,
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
    assert.equal(homeStage({ loading: true, verified: false, passwordSet: false, nickname: null }), 'loading');
  });

  it('asks a person who is not signed in to sign in, and offers no room list', () => {
    assert.equal(
      homeStage({ loading: false, verified: false, passwordSet: true, nickname: '已有名字但沒登入' }),
      'signing-in',
      'a name on the account does not substitute for signing in on this browser',
    );
  });

  it('asks for a name once, after signing in, before showing any room', () => {
    assert.equal(homeStage({ loading: false, verified: true, passwordSet: true, nickname: null }), 'naming');
    assert.equal(homeStage({ loading: false, verified: true, passwordSet: true, nickname: '' }), 'naming');
    assert.equal(homeStage({ loading: false, verified: true, passwordSet: true, nickname: '老張' }), 'rooms');
  });

  it('asks for a password before anything else, because no room will take the account without one', () => {
    assert.equal(
      homeStage({ loading: false, verified: true, passwordSet: false, nickname: '老張' }),
      'setting-password',
      'having a name must not skip the password step - the server refuses the room anyway',
    );
    assert.equal(
      homeStage({ loading: false, verified: true, passwordSet: false, nickname: null }),
      'setting-password',
    );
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

describe('the account step tells the person what went wrong in their language', () => {
  it('labels every reason the account endpoints can answer, so no raw code reaches the page', () => {
    for (const reason of ['weak_password', 'invalid_credentials', 'invalid_request', 'forbidden', 'password_required']) {
      const label = accountReasonLabel(reason);
      assert.notEqual(label, reason, `${reason} would be shown to the person as-is`);
      assert.equal(label.length > 0, true);
    }
  });

  it('keeps an unknown reason visible instead of inventing a reassuring sentence', () => {
    assert.equal(accountReasonLabel('something_new'), 'something_new');
    assert.equal(accountReasonLabel(null), '動作沒有成功');
  });

  it('separates the account vocabulary from the room vocabulary', () => {
    assert.equal(accountReasonLabel('password_required'), '這個帳號還沒有密碼，先設定密碼才能使用');
  });
});

describe('the admission rule the page asks before it shows a room', () => {
  it('admits a complete account and refuses whichever step is missing', () => {
    assert.equal(isAdmitted({ loading: false, verified: true, passwordSet: true, nickname: '小安' }), true);
    assert.equal(isAdmitted({ loading: false, verified: true, passwordSet: false, nickname: '小安' }), false);
    assert.equal(isAdmitted({ loading: false, verified: true, passwordSet: true, nickname: null }), false);
    assert.equal(isAdmitted({ loading: false, verified: false, passwordSet: true, nickname: '小安' }), false);
    assert.equal(isAdmitted({ loading: true, verified: true, passwordSet: true, nickname: '小安' }), false,
      'a session that is still being read is not an admitted one');
  });

  it('is the stage machine read 1 way, not a 2nd copy of the same rule', () => {
    for (const loading of [true, false]) {
      for (const verified of [true, false]) {
        for (const passwordSet of [true, false]) {
          for (const nickname of [null, '小安']) {
            const facts = { loading, verified, passwordSet, nickname };
            assert.equal(isAdmitted(facts), homeStage(facts) === 'rooms',
              `the gate and the stage disagreed for ${JSON.stringify(facts)}`);
          }
        }
      }
    }
  });
});

describe('a room address asked for before the account is ready', () => {
  it('does nothing while the session is still being read', () => {
    assert.equal(pendingRoomPlan({ loading: true, admitted: false, requested: 'h1', stored: 'h1' }), 'none');
  });

  it('keeps the room while the account is incomplete, and only while there is 1 to keep', () => {
    assert.equal(pendingRoomPlan({ loading: false, admitted: false, requested: 'h1', stored: null }), 'store');
    assert.equal(pendingRoomPlan({ loading: false, admitted: false, requested: 'h2', stored: 'h1' }), 'store',
      'the last link a person clicked is the room they want');
    assert.equal(pendingRoomPlan({ loading: false, admitted: false, requested: null, stored: 'h1' }), 'none',
      'nobody is on the way somewhere, so a half finished account must not move the page');
  });

  it('releases a kept room only to a complete account', () => {
    assert.equal(pendingRoomPlan({ loading: false, admitted: true, requested: null, stored: 'h1' }), 'release');
    assert.equal(pendingRoomPlan({ loading: false, admitted: false, requested: null, stored: 'h1' }), 'none',
      'this redirect used to fire on a name alone and land the person in front of a refusal');
  });

  it('forgets a kept room once the address bar already answers it', () => {
    assert.equal(pendingRoomPlan({ loading: false, admitted: true, requested: 'h1', stored: 'h1' }), 'clear',
      'a kept room nobody releases fires on the next visit to the first page');
    assert.equal(pendingRoomPlan({ loading: false, admitted: true, requested: null, stored: null }), 'none');
  });
});

describe('the password form says the same thing the button acts on', () => {
  it('says nothing before the person has typed anything', () => {
    assert.equal(passwordDraftState('', ''), 'empty');
  });

  it('does not claim the 2 fields disagree while the person is still on the 1st one', () => {
    assert.equal(
      passwordDraftState('correct horse battery', ''),
      'typing',
      'comparing against an untouched 2nd field tells the person they are wrong when they are not',
    );
  });

  it('compares the 2 fields only once both carry something', () => {
    assert.equal(passwordDraftState('correct-horse-1', 'correct-horse-2'), 'mismatch');
    assert.equal(passwordDraftState('a', 'ab'), 'mismatch');
  });

  it('holds the same minimum the server enforces, at the boundary and on both sides of it', () => {
    assert.equal(passwordDraftState('123456789', '123456789'), 'short');
    assert.equal(passwordDraftState('1234567890', '1234567890'), 'ready');
  });

  it('counts characters, not code units, so 5 wide glyphs are not called a legal passphrase', () => {
    const wide = '\u{1F44B}'.repeat(5);
    assert.equal(passwordDraftState(wide, wide), 'short',
      'a UTF-16 length sees 10 here and would offer to send something the server refuses');

    const chinese = '馬'.repeat(PASSWORD_MIN_LENGTH);
    assert.equal(passwordDraftState(chinese, chinese), 'ready');
  });
});
