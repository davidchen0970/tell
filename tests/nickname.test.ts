import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NAME_MAX_LENGTH } from '../shared/protocol.ts';
import { parseNickname } from '../shared/validate.ts';
import { openDatabase } from '../server/database.ts';
import { openAccounts } from '../server/accounts.ts';
import { createHub } from '../server/hub.ts';
import { FakeSocket, helloFrame, namesOf, membersOf, welcomeOf } from './support/socket';

const silentMailer = { send: async () => undefined };
const CODE = '246810';

function opened() {
  const accounts = openAccounts(openDatabase(':memory:'), {
    mailer: silentMailer,
    newCode: () => CODE,
  });
  return {
    accounts,
    verify: (address: string) => {
      const requested = accounts.request(address, '127.0.0.1');
      assert.equal(requested.ok, true, `the harness could not request a code for ${address}`);
      const confirmed = accounts.confirm(address, CODE);
      assert.equal(confirmed.ok, true, `the harness could not confirm ${address}`);
    },
  };
}

describe('a nickname is 1 account setting, not 1 connection label', () => {
  it('stores the name and reads it back on every view of the account', () => {
    const { accounts, verify } = opened();
    verify('me@corp.example');

    assert.equal(accounts.view('me@corp.example')?.displayName, null, 'a fresh account has no name yet, which is not the same as a name of empty string');
    assert.equal(accounts.setNickname('me@corp.example', '大Wolf'), true);
    assert.equal(accounts.view('me@corp.example')?.displayName, '大Wolf');

    assert.equal(accounts.setNickname('me@corp.example', '改掉了'), true);
    assert.equal(accounts.view('me@corp.example')?.displayName, '改掉了');
  });

  it('refuses to name an account that does not exist', () => {
    const { accounts } = opened();
    assert.equal(accounts.setNickname('nobody@corp.example', '幽靈'), false);
  });

  it('accepts exactly the same limits a member name always had', () => {
    assert.deepEqual(parseNickname('  小明  '), { ok: true, value: '小明' });
    assert.equal(parseNickname('名'.repeat(NAME_MAX_LENGTH)).ok, true);
    assert.deepEqual(parseNickname('名'.repeat(NAME_MAX_LENGTH + 1)), { ok: false, reason: 'invalid_request' });
    assert.deepEqual(parseNickname('  '), { ok: false, reason: 'invalid_request' });
    assert.deepEqual(parseNickname(42), { ok: false, reason: 'invalid_request' });
  });
});

describe('the room shows the account name, not whatever the connection asked for', () => {
  const EPOCH = 'ab12CD34';

  it('uses the stored name even when hello asks for another one', () => {
    const hub = createHub({ epoch: EPOCH, now: () => 1, schedule: () => () => undefined });
    const socket = new FakeSocket();
    const client = hub.add(socket, { address: 'me@corp.example', displayName: '帳號上的名字' });
    hub.ingest(client, helloFrame('t_1', '臨時想叫的名字'));

    assert.equal(welcomeOf(socket).self.name, '帳號上的名字');
    assert.deepEqual(namesOf(hub.members()), ['帳號上的名字']);
  });

  it('renames the member when the account was renamed while they were inside', () => {
    const hub = createHub({ epoch: EPOCH, now: () => 1, schedule: () => () => undefined });
    const first = new FakeSocket();
    const watcher = new FakeSocket();
    const me = hub.add(first, { address: 'me@corp.example', displayName: '第一版' });
    hub.ingest(me, helloFrame('t_me', 'x'));
    hub.ingest(hub.add(watcher, { address: 'watch@corp.example', displayName: '旁觀' }), helloFrame('t_watch', '旁觀'));

    assert.deepEqual(namesOf(hub.members()), ['第一版', '旁觀']);

    const second = new FakeSocket();
    const again = hub.add(second, { address: 'me@corp.example', displayName: '第二版' });
    hub.ingest(again, helloFrame('t_me_2', '第二版'));

    assert.deepEqual(namesOf(membersOf(watcher)), ['第二版', '旁觀'], 'the roster the watcher holds still says 第一版');
    assert.equal(hub.members().length, 2, 'a rename is not a new person joining');
    assert.equal(welcomeOf(second).self.name, '第二版');
  });

  it('leaves an anonymous connection to name itself, because there is no account to read', () => {
    const hub = createHub({ epoch: EPOCH, now: () => 1, schedule: () => () => undefined });
    const socket = new FakeSocket();
    const client = hub.add(socket);
    hub.ingest(client, helloFrame('t_1', '自取的'));

    assert.equal(welcomeOf(socket).self.name, '自取的');
  });
});
