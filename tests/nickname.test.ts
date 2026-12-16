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
    assert.equal(accounts.setNickname('me@corp.example', '大Wolf'), 'saved');
    assert.equal(accounts.view('me@corp.example')?.displayName, '大Wolf');

    assert.equal(accounts.setNickname('me@corp.example', '改掉了'), 'saved');
    assert.equal(accounts.view('me@corp.example')?.displayName, '改掉了');
  });

  it('refuses to name an account that does not exist', () => {
    const { accounts } = opened();
    assert.equal(accounts.setNickname('nobody@corp.example', '幽靈'), 'missing');
  });

  it('refuses to hand a name to a 2nd account while the 1st still holds it', () => {
    const { accounts, verify } = opened();
    verify('first@corp.example');
    verify('second@corp.example');

    assert.equal(accounts.setNickname('first@corp.example', '小明'), 'saved');
    assert.equal(accounts.setNickname('second@corp.example', '小明'), 'taken');
    assert.equal(
      accounts.view('second@corp.example')?.displayName,
      null,
      'a refused registration leaves the account unnamed rather than silently renamed',
    );
    assert.equal(accounts.view('first@corp.example')?.displayName, '小明', 'the holder keeps what it registered');

    // 放下名字之後那個名字才會開放；這也證明拒絕不是永久性的。
    assert.equal(accounts.setNickname('first@corp.example', '換人了'), 'saved');
    assert.equal(accounts.setNickname('second@corp.example', '小明'), 'saved');
  });

  it('treats a name that differs only by letter case as the same name', () => {
    const { accounts, verify } = opened();
    verify('a@corp.example');
    verify('b@corp.example');

    assert.equal(accounts.setNickname('a@corp.example', 'BigWolf'), 'saved');
    assert.equal(
      accounts.setNickname('b@corp.example', 'bigwolf'),
      'taken',
      'otherwise ownership of a name would still be decided by who typed which letters first',
    );
    assert.equal(
      accounts.setNickname('b@corp.example', 'big wolf'),
      'saved',
      'adding a space is a different name, and the layer that folds whitespace already ran upstream',
    );
  });

  it('does not read re-saving your own name as somebody stealing it', () => {
    const { accounts, verify } = opened();
    verify('me@corp.example');

    assert.equal(accounts.setNickname('me@corp.example', '同一個'), 'saved');
    assert.equal(accounts.setNickname('me@corp.example', '同一個'), 'saved');
  });

  it('leaves a database that already holds 1 name twice alone', () => {
    // 這輪改動之前寫下的資料庫，可能已經有 2 個帳號共用同 1 個名字。不能出錯，也不能擅自改任何人的名字。
    const db = openDatabase(':memory:');
    const accounts = openAccounts(db, { mailer: silentMailer, newCode: () => CODE });
    for (const address of ['a@corp.example', 'b@corp.example']) {
      accounts.request(address, '127.0.0.1');
      accounts.confirm(address, CODE);
    }
    // 寫成同 1 個名字這件事要繞過 API 做，因為從這輪改動起，API 已經不允許它發生了。
    accounts.setNickname('a@corp.example', '同名的');
    db.prepare('update account set display_name = ? where address = ?').run('同名的', 'b@corp.example');

    assert.equal(accounts.view('b@corp.example')?.displayName, '同名的', 'nobody is renamed behind their back');
    assert.equal(
      accounts.setNickname('a@corp.example', '同名的'),
      'saved',
      're-saving what the row already says is not a conflict with the other holder',
    );
    assert.equal(
      accounts.setNickname('a@corp.example', '第 3 個名字'),
      'saved',
      'and moving away is never blocked by the duplicate',
    );
    assert.equal(
      accounts.setNickname('a@corp.example', '同名的'),
      'taken',
      'coming back to it is a refusal, not a claim: whoever holds the registration owns the name',
    );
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
