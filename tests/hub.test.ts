import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  HELLO_TIMEOUT_MS,
  RATE_LIMIT_MAX_MESSAGES,
  RATE_LIMIT_WINDOW_MS,
  TEXT_MAX_LENGTH,
  seqOf,
} from '../shared/protocol.ts';
import type {
  ChatEntry,
  Member,
  ServerMessage,
  SystemEntry,
  WelcomeMessage,
} from '../shared/protocol.ts';
import { CLOSE_POLICY_VIOLATION, createHub } from '../server/hub.ts';
import { createHistory } from '../server/history.ts';
import type { Hub, SocketLike } from '../server/hub.ts';

const EPOCH = 'ab12CD34';
const START = 1_700_000_000_000;

class FakeSocket implements SocketLike {
  readyState = 1;
  readonly frames: ServerMessage[] = [];
  closedWith: { code: number; reason: string } | null = null;
  terminated = false;
  pingCount = 0;

  send(data: string): void {
    this.frames.push(JSON.parse(data) as ServerMessage);
  }

  close(code = 1005, reason = ''): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }

  terminate(): void {
    this.terminated = true;
    this.readyState = 3;
  }

  ping(): void {
    this.pingCount += 1;
  }
}

type Frame<K extends ServerMessage['type']> = Extract<ServerMessage, { type: K }>;

function framesOf<K extends ServerMessage['type']>(socket: FakeSocket, type: K): Frame<K>[] {
  return socket.frames.filter(
    (frame): frame is Frame<K> => frame.type === type,
  );
}

function lastOf<K extends ServerMessage['type']>(socket: FakeSocket, type: K): Frame<K> {
  const frame = framesOf(socket, type).at(-1);
  if (frame === undefined) {
    assert.fail(`expected a ${type} frame, got none`);
  }
  return frame;
}

function countOf(socket: FakeSocket, type: ServerMessage['type']): number {
  return framesOf(socket, type).length;
}

function welcomeOf(socket: FakeSocket): WelcomeMessage {
  return lastOf(socket, 'welcome');
}

function codeOf(socket: FakeSocket): string {
  return lastOf(socket, 'error').code;
}

function chatEntries(socket: FakeSocket): ChatEntry[] {
  return framesOf(socket, 'chat').map((frame) => frame.entry);
}

function lastChat(socket: FakeSocket): ChatEntry {
  const entry = chatEntries(socket).at(-1);
  if (entry === undefined) {
    assert.fail('expected a chat frame, got none');
  }
  return entry;
}

function systemEntries(socket: FakeSocket): SystemEntry[] {
  return framesOf(socket, 'system').map((frame) => frame.entry);
}

function membersOf(socket: FakeSocket): Member[] {
  return lastOf(socket, 'members').members;
}

function namesOf(members: Member[]): string[] {
  return members.map((member) => member.name);
}

function createClock() {
  let current = START;
  const pending: Array<{ at: number; callback: () => void; cancelled: boolean }> = [];

  return {
    now: (): number => current,
    schedule(callback: () => void, ms: number): () => void {
      const task = { at: current + ms, callback, cancelled: false };
      pending.push(task);
      return () => {
        task.cancelled = true;
      };
    },
    advance(ms: number): void {
      const target = current + ms;
      for (;;) {
        const due = pending
          .filter((task) => !task.cancelled && task.at <= target)
          .sort((a, b) => a.at - b.at)
          .at(0);
        if (due === undefined) {
          break;
        }
        due.cancelled = true;
        current = due.at;
        due.callback();
      }
      current = target;
    },
  };
}

function makeHub() {
  const clock = createClock();
  return { hub: createHub({ epoch: EPOCH, now: clock.now, schedule: clock.schedule }), clock };
}

function helloFrame(tempId = 't_1', name = '小明', extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: 'hello', tempId, name, ...extra });
}

function chatFrame(text: string, clientMsgId = 'c1'): string {
  return JSON.stringify({ type: 'chat', clientMsgId, text });
}

function join(hub: Hub, tempId = 't_1', name = '小明', extra: Record<string, unknown> = {}) {
  const socket = new FakeSocket();
  const client = hub.add(socket);
  hub.ingest(client, helloFrame(tempId, name, extra));
  return { socket, client };
}

function joinAs(hub: Hub, address: string, tempId = 't_1', name = '小明') {
  const socket = new FakeSocket();
  const client = hub.add(socket, { address });
  hub.ingest(client, helloFrame(tempId, name));
  return { socket, client };
}

function lastHistorySeq(hub: Hub): number {
  return seqOf(hub.history.recent().at(-1)?.id ?? 'none.0');
}

function firstHistorySeq(hub: Hub): number {
  const first = hub.history.recent().at(0);
  return first === undefined ? 0 : seqOf(first.id);
}

describe('history window', () => {
  function filled(limit: number, count: number) {
    const history = createHistory(EPOCH, limit);
    for (let index = 0; index < count; index += 1) {
      history.append({
        id: history.nextId(),
        senderId: 'm1',
        senderName: '作者',
        text: `第${String(index)}則`,
        sentAt: START,
      });
    }
    return history;
  }

  it('old messages beyond the limit are trimmed off', () => {
    assert.equal(filled(3, 5).size(), 3);
  });

  it('when the cursor is older than the retained range the gap cannot be determined, so it falls back to the full window', () => {
    const window = filled(3, 5).recover(0);
    assert.equal(window.mode, 'full');
    assert.equal(window.entries.length, 3);
  });

  it('when the cursor lands just before the first retained entry it can answer with a delta', () => {
    const window = filled(3, 5).recover(2);
    assert.equal(window.mode, 'delta');
    assert.deepEqual(
      window.entries.map((entry) => entry.text),
      ['第2則', '第3則', '第4則'],
    );
  });

  it('when the cursor is already at the newest message it returns an empty delta', () => {
    const window = filled(3, 5).recover(5);
    assert.equal(window.mode, 'delta');
    assert.deepEqual(window.entries, []);
  });

  it('with no history it answers full with an empty array', () => {
    assert.deepEqual(createHistory(EPOCH).recover(0), { mode: 'full', entries: [] });
  });

  it('everything it returns is a copy, so changes by the caller do not pollute the history', () => {
    const history = filled(3, 5);
    const snapshot = history.recent();
    snapshot.length = 0;
    const whole = history.recover(0);
    whole.entries.length = 0;
    const missing = history.recover(2);
    missing.entries.length = 0;

    assert.equal(history.size(), 3);
    assert.equal(history.recent().length, 3);
  });
});

describe('joining the room', () => {
  it('after hello it receives its own identity and an empty history', () => {
    const { hub } = makeHub();
    const { socket } = join(hub);
    const welcome = welcomeOf(socket);

    assert.equal(welcome.epoch, EPOCH);
    assert.equal(welcome.self.tempId, 't_1');
    assert.equal(welcome.self.name, '小明');
    assert.equal(welcome.historyMode, 'full');
    assert.deepEqual(welcome.history, []);
    assert.deepEqual(namesOf(welcome.members), ['小明']);
    assert.equal(welcome.serverTime, START);
  });

  it('the joiner does not receive their own joined announcement, everyone else does', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const second = join(hub, 't_2', '小美');

    assert.equal(countOf(first.socket, 'system'), 1);
    assert.equal(countOf(second.socket, 'system'), 0);
    assert.equal(systemEntries(first.socket)[0]?.text, '小美 進入了房間');
    assert.equal(systemEntries(first.socket)[0]?.kind, 'joined');
  });

  it('what the others receive is the full presence list after the join', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    join(hub, 't_2', '小美');

    assert.deepEqual(namesOf(membersOf(first.socket)), ['小明', '小美']);
  });

  it('the 2nd member with the same name gets a suffix automatically, the first one is unaffected', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const second = join(hub, 't_2', '小明');

    assert.equal(welcomeOf(first.socket).self.name, '小明');
    assert.equal(welcomeOf(second.socket).self.name, '小明 (2)');
  });

  it('even with the suffix added it still does not exceed the name length limit', () => {
    const { hub } = makeHub();
    const long = '名'.repeat(24);
    join(hub, 't_1', long);
    const second = join(hub, 't_2', long);
    const name = welcomeOf(second.socket).self.name;

    assert.equal(name, `${'名'.repeat(20)} (2)`);
    assert.equal(Array.from(name).length, 24);
  });

  it('the 3rd member with the same name gets (3) instead of a duplicate (2)', () => {
    const { hub } = makeHub();
    join(hub, 't_1', '小明');
    join(hub, 't_2', '小明');
    const third = join(hub, 't_3', '小明');

    assert.equal(welcomeOf(third.socket).self.name, '小明 (3)');
  });

  it('anything requested before hello is sent is blocked', () => {
    const { hub } = makeHub();
    const socket = new FakeSocket();
    const client = hub.add(socket);
    hub.ingest(client, chatFrame('偷跑'));

    assert.equal(codeOf(socket), 'not_identified');
  });

  it('a repeated hello does not create a 2nd identity', () => {
    const { hub } = makeHub();
    const { socket, client } = join(hub);
    hub.ingest(client, helloFrame('t_1', '小明'));

    assert.equal(countOf(socket, 'welcome'), 1);
    assert.equal(codeOf(socket), 'invalid_type');
    assert.equal(hub.onlineCount(), 1);
  });

  it('a person who never joined the room is not counted in the presence list', () => {
    const { hub } = makeHub();
    hub.add(new FakeSocket());

    assert.equal(hub.onlineCount(), 0);
  });
});

describe('message broadcast', () => {
  it('the sender receives a copy too, and it carries the original clientMsgId back', () => {
    const { hub } = makeHub();
    const sender = join(hub, 't_1', '小明');
    join(hub, 't_2', '小美');
    hub.ingest(sender.client, chatFrame('再見', 'my-42'));

    assert.equal(chatEntries(sender.socket).length, 1);
    assert.equal(lastChat(sender.socket).clientMsgId, 'my-42');
  });

  it('everyone in the room gets the same content and the same id', () => {
    const { hub } = makeHub();
    const sender = join(hub, 't_1', '小明');
    const other = join(hub, 't_2', '小美');
    hub.ingest(sender.client, chatFrame('內容', 'c1'));

    assert.equal(lastChat(sender.socket).id, lastChat(other.socket).id);
    assert.equal(lastChat(other.socket).senderName, '小明');
    assert.equal(lastChat(other.socket).senderId, welcomeOf(sender.socket).self.id);
  });

  it('ids increase monotonically, so ordering does not depend on the client clock', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);
    hub.ingest(client, chatFrame('第一則', 'c1'));
    hub.ingest(client, chatFrame('第二則', 'c2'));

    const ids = chatEntries(socket).map((entry) => entry.id);
    assert.equal(ids.length, 2);
    const first = ids.at(0);
    const second = ids.at(-1);
    assert.ok(first !== undefined && second !== undefined && seqOf(second) > seqOf(first));
  });

  it('a joined announcement consumes a sequence number, so message sequence numbers are not contiguous to begin with', () => {
    const { hub } = makeHub();
    const { client } = join(hub);
    hub.ingest(client, chatFrame('第一則', 'c1'));
    const entry = hub.history.recent().at(0);
    if (entry === undefined) {
      assert.fail('the history should keep 1 entry');
    }

    assert.ok(seqOf(entry.id) > 1, 'the joined announcement already consumed a sequence number');
  });

  it('the text that goes out is the normalised version, not the raw input', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);
    hub.ingest(client, chatFrame('  兩側空白  '));

    assert.equal(lastChat(socket).text, '兩側空白');
  });

  it('a message carries the server timestamp, not the client one', () => {
    const { hub, clock } = makeHub();
    const { client, socket } = join(hub);
    clock.advance(5_000);
    hub.ingest(client, chatFrame('稍後', 'c1'));

    assert.equal(lastChat(socket).sentAt, START + 5_000);
  });

  it('when it rejects it echoes clientMsgId back, so the client can mark that bubble', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);
    hub.ingest(client, chatFrame('a'.repeat(TEXT_MAX_LENGTH + 1), 'bad-1'));

    const failure = lastOf(socket, 'error');
    assert.equal(failure.code, 'text_too_long');
    assert.equal(failure.clientMsgId, 'bad-1');
  });

  it('a malformed frame still gets an error but no disconnect', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);
    hub.ingest(client, '{ 壞掉的 JSON');

    assert.equal(codeOf(socket), 'invalid_json');
    assert.equal(socket.closedWith, null);
    assert.equal(socket.terminated, false);
  });

  it('a chat sent before its identity is recognised is not broadcast as if it came from someone online', () => {
    const { hub } = makeHub();
    const member = join(hub, 't_1', '小明');
    const ghost = new FakeSocket();
    hub.ingest(hub.add(ghost), chatFrame('我是幽靈'));

    assert.equal(countOf(member.socket, 'chat'), 0);
  });
});

describe('rate limit', () => {
  function flood(hub: Hub, client: ReturnType<Hub['add']>, idPrefix: string) {
    for (let index = 0; index < RATE_LIMIT_MAX_MESSAGES; index += 1) {
      hub.ingest(client, chatFrame(`第${String(index)}則`, `${idPrefix}${String(index)}`));
    }
  }

  it('after the limit is filled within the window the next message is refused and echoes clientMsgId back', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);
    flood(hub, client, 'f');

    assert.equal(countOf(socket, 'chat'), RATE_LIMIT_MAX_MESSAGES);
    assert.equal(countOf(socket, 'error'), 0);

    hub.ingest(client, chatFrame('超額', 'overflow'));
    const failure = lastOf(socket, 'error');
    assert.equal(failure.code, 'rate_limited');
    assert.equal(failure.clientMsgId, 'overflow');
  });

  it('once time slides past the window it recovers on its own', () => {
    const { hub, clock } = makeHub();
    const { client, socket } = join(hub);
    flood(hub, client, 'f');
    clock.advance(RATE_LIMIT_WINDOW_MS + 1);
    hub.ingest(client, chatFrame('重獲自由', 'after'));

    assert.equal(countOf(socket, 'error'), 0);
    assert.equal(countOf(socket, 'chat'), RATE_LIMIT_MAX_MESSAGES + 1);
  });

  it('the rate limit is counted independently for each connection', () => {
    const { hub } = makeHub();
    const heavy = join(hub, 't_1', '忙碌者');
    const bystander = join(hub, 't_2', '旁觀者');
    flood(hub, heavy.client, 'f');
    hub.ingest(heavy.client, chatFrame('被擋', 'f20'));
    hub.ingest(bystander.client, chatFrame('我還能說話', 'b1'));

    assert.equal(codeOf(heavy.socket), 'rate_limited');
    assert.equal(countOf(bystander.socket, 'error'), 0);
    assert.equal(lastChat(bystander.socket).text, '我還能說話');
  });
});

describe('leaving the room', () => {
  it('the others receive the left announcement and the new presence list', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const second = join(hub, 't_2', '小美');

    hub.drop(first.client);

    assert.equal(systemEntries(second.socket).at(-1)?.kind, 'left');
    assert.equal(systemEntries(second.socket).at(-1)?.text, '小明 離開了房間');
    assert.deepEqual(namesOf(membersOf(second.socket)), ['小美']);
  });

  it('the person who left receives no further announcements', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    join(hub, 't_2', '小美');
    const before = countOf(first.socket, 'system');

    hub.drop(first.client);

    assert.equal(countOf(first.socket, 'system'), before);
  });

  it('when someone who never joined the room leaves, nobody is disturbed', () => {
    const { hub } = makeHub();
    const member = join(hub, 't_1', '小明');
    const lurkerClient = hub.add(new FakeSocket());

    hub.drop(lurkerClient);

    assert.equal(countOf(member.socket, 'system'), 0);
    assert.equal(countOf(member.socket, 'members'), 0);
  });

  it('settling the same connection twice announces left only once', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const leaving = join(hub, 't_2', '小美');

    hub.drop(leaving.client);
    hub.drop(leaving.client);

    assert.equal(countOf(first.socket, 'system'), 2);
    assert.equal(systemEntries(first.socket).filter((entry) => entry.kind === 'left').length, 1);
  });

  it('as long as a member with that name is still online, a later joiner has to carry a suffix', () => {
    const { hub } = makeHub();
    join(hub, 't_1', '小明');
    const collision = join(hub, 't_2', '小明');

    hub.drop(collision.client);
    assert.equal(welcomeOf(join(hub, 't_3', '小明').socket).self.name, '小明 (2)');
  });

  it('the name is released only after every member with that name has left', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const collision = join(hub, 't_2', '小明');

    hub.drop(first.client);
    hub.drop(collision.client);
    assert.equal(welcomeOf(join(hub, 't_3', '小明').socket).self.name, '小明');
  });

  it('the online count drops after someone leaves', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    join(hub, 't_2', '小美');
    assert.equal(hub.onlineCount(), 2);

    hub.drop(first.client);
    assert.equal(hub.onlineCount(), 1);
  });
});

describe('multiple connections from one person (anonymous)', () => {
  it('2 anonymous connections from the same tempId count as 2 members', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_same', '小明');
    const second = join(hub, 't_same', '小明');

    assert.equal(hub.onlineCount(), 2);
    assert.notEqual(welcomeOf(first.socket).self.id, welcomeOf(second.socket).self.id);
    assert.deepEqual(namesOf(welcomeOf(second.socket).members), ['小明', '小明 (2)']);
  });

  it('each connection gets its own tempId, the member id is the shared half', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_same', '小明');
    const second = join(hub, 't_other', '小明');

    assert.equal(welcomeOf(first.socket).self.tempId, 't_same');
    assert.equal(welcomeOf(second.socket).self.tempId, 't_other');
    assert.deepEqual(
      welcomeOf(second.socket).members.map((member) => member.id),
      [welcomeOf(first.socket).self.id, welcomeOf(second.socket).self.id],
    );
  });

  it('dropping 1 of the two connections does not affect the member identity of the other', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_same', '小明');
    const second = join(hub, 't_same', '小明');

    hub.drop(first.client);

    assert.equal(hub.onlineCount(), 1);
    assert.equal(welcomeOf(second.socket).self.id, membersOf(second.socket)[0]?.id);
  });

  it('anonymous connections are rate limited separately, 1 blocked connection does not implicate the other', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_same', '小明');
    const second = join(hub, 't_same', '小明');

    for (let index = 0; index < RATE_LIMIT_MAX_MESSAGES; index += 1) {
      hub.ingest(first.client, chatFrame(`第${String(index)}則`, `c${String(index)}`));
    }
    hub.ingest(first.client, chatFrame('超額', 'c_over'));
    hub.ingest(second.client, chatFrame('照樣過', 'c_other'));

    assert.equal(lastOf(first.socket, 'error').code, 'rate_limited');
    assert.equal(lastChat(second.socket).text, '照樣過');
  });
});

describe('presence group of a verified identity', () => {
  const ADDR = 'reader@corp.example';

  it('the 2nd connection of the same account counts as the same member, and no joined announcement is sent again', () => {
    const { hub } = makeHub();
    const first = joinAs(hub, ADDR, 't_1', '小明');
    const watcher = join(hub, 't_w', '旁觀者');
    const before = countOf(watcher.socket, 'system');

    const second = joinAs(hub, ADDR, 't_2', '小明');

    assert.equal(hub.onlineCount(), 2);
    assert.equal(hub.connections(), 3);
    assert.equal(countOf(watcher.socket, 'system'), before);
    assert.deepEqual(welcomeOf(second.socket).self, {
      id: welcomeOf(first.socket).self.id,
      tempId: 't_2',
      name: '小明',
    });
  });

  it('when an existing member is reused hello.name is ignored, the name is decided by the first connection', () => {
    const { hub } = makeHub();
    joinAs(hub, ADDR, 't_1', '小明');
    const second = joinAs(hub, ADDR, 't_2', '換個名字');

    assert.equal(welcomeOf(second.socket).self.name, '小明');
  });

  it('dropping 1 of them sends no left announcement, only the last one dropping sends it', () => {
    const { hub } = makeHub();
    const watcher = join(hub, 't_w', '旁觀者');
    const first = joinAs(hub, ADDR, 't_1', '小明');
    const second = joinAs(hub, ADDR, 't_2', '小明');

    hub.drop(first.client);
    assert.equal(countOf(watcher.socket, 'system'), 1);
    assert.equal(hub.onlineCount(), 2);

    hub.drop(second.client);
    assert.equal(hub.onlineCount(), 1);
    const entries = systemEntries(watcher.socket);
    assert.equal(entries.at(-1)?.kind, 'left');
    assert.equal(entries.at(-1)?.text, '小明 離開了房間');
  });

  it('a verified member carries 1 verified field, an anonymous member has no such field at all', () => {
    const { hub } = makeHub();
    const verified = joinAs(hub, ADDR, 't_1', '小明');
    const anonymous = join(hub, 't_2', '小美');

    const roster = welcomeOf(anonymous.socket).members;
    const mine = roster.find((member) => member.name === '小明');
    const theirs = roster.find((member) => member.name === '小美');
    assert.equal(mine?.verified, true);
    assert.equal(Object.prototype.hasOwnProperty.call(theirs ?? {}, 'verified'), false);
    assert.equal(welcomeOf(verified.socket).self.name, '小明');
  });

  it('the presence list shows no address and no account identifier', () => {
    const { hub } = makeHub();
    joinAs(hub, ADDR, 't_1', '小明');
    const watcher = join(hub, 't_w', '旁觀者');
    joinAs(hub, 'other@corp.example', 't_3', '小美');

    const wire = JSON.stringify(watcher.socket.frames);
    assert.equal(wire.includes('@'), false, '下行內容不該出現任何地址');
    assert.equal(wire.includes('corp.example'), false);
    assert.equal(wire.includes(ADDR), false);
  });

  it('2 accounts with the same name are still 2 members, the 2nd carries a suffix', () => {
    const { hub } = makeHub();
    joinAs(hub, ADDR, 't_1', '小明');
    const other = joinAs(hub, 'other@corp.example', 't_2', '小明');

    assert.equal(hub.onlineCount(), 2);
    assert.equal(welcomeOf(other.socket).self.name, '小明 (2)');
  });

  it('an unverified older connection from the same person still counts as 1 more member', () => {
    const { hub } = makeHub();
    const anonymous = join(hub, 't_1', '小明');
    const verified = joinAs(hub, ADDR, 't_1', '小明');

    assert.equal(hub.onlineCount(), 2);
    assert.notEqual(welcomeOf(anonymous.socket).self.id, welcomeOf(verified.socket).self.id);
  });

  it('once every connection of a verified member is gone the name is released, a later joiner gets the original name', () => {
    const { hub } = makeHub();
    const first = joinAs(hub, ADDR, 't_1', '小明');
    hub.drop(first.client);

    assert.equal(welcomeOf(join(hub, 't_2', '小明').socket).self.name, '小明');
  });

  it('2 connections of the same account share the identity but not the rate limit, the budget is still counted separately', () => {
    const { hub } = makeHub();
    const first = joinAs(hub, ADDR, 't_1', '小明');
    const second = joinAs(hub, ADDR, 't_2', '小明');

    for (let index = 0; index < RATE_LIMIT_MAX_MESSAGES; index += 1) {
      hub.ingest(first.client, chatFrame(`第${String(index)}則`, `c${String(index)}`));
    }
    hub.ingest(first.client, chatFrame('超額', 'c_over'));
    hub.ingest(second.client, chatFrame('照樣過', 'c_other'));

    assert.equal(lastOf(first.socket, 'error').code, 'rate_limited');
    assert.equal(lastChat(second.socket).text, '照樣過');
  });

  it('messages from a verified member are recorded under the same senderId', () => {
    const { hub } = makeHub();
    const first = joinAs(hub, ADDR, 't_1', '小明');
    const second = joinAs(hub, ADDR, 't_2', '小明');

    hub.ingest(first.client, chatFrame('從筆電', 'c1'));
    hub.ingest(second.client, chatFrame('從手機', 'c2'));

    const ids = chatEntries(second.socket).map((entry) => entry.senderId);
    assert.deepEqual(ids, [welcomeOf(first.socket).self.id, welcomeOf(first.socket).self.id]);
  });
});

describe('reconnect replay', () => {
  function withThreeMessages() {
    const { hub, clock } = makeHub();
    const author = join(hub, 't_1', '作者');
    hub.ingest(author.client, chatFrame('第一則', 'a1'));
    hub.ingest(author.client, chatFrame('第二則', 'a2'));
    hub.ingest(author.client, chatFrame('第三則', 'a3'));
    return { hub, clock, author };
  }

  function reconnect(hub: Hub, extra: Record<string, unknown>) {
    const socket = new FakeSocket();
    hub.ingest(hub.add(socket), helloFrame('t_9', '回線者', extra));
    return welcomeOf(socket);
  }

  it('returning from a break in the middle it receives only the part it missed', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, {
      knownEpoch: EPOCH,
      knownSeq: firstHistorySeq(hub) - 1,
    });

    assert.equal(welcome.historyMode, 'delta');
    assert.deepEqual(
      welcome.history.map((entry) => entry.text),
      ['第一則', '第二則', '第三則'],
    );
  });

  it('when it is already up to date it returns an empty delta, not the whole history', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, { knownEpoch: EPOCH, knownSeq: lastHistorySeq(hub) });

    assert.equal(welcome.historyMode, 'delta');
    assert.deepEqual(welcome.history, []);
  });

  it('a different epoch is a different lineage, so it switches to the full window', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, { knownEpoch: 'ff00ff00', knownSeq: lastHistorySeq(hub) });

    assert.equal(welcome.historyMode, 'full');
    assert.equal(welcome.history.length, 3);
  });

  it('without a cursor it is always the full window', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, {});

    assert.equal(welcome.historyMode, 'full');
    assert.equal(welcome.history.length, 3);
  });

  it('a half cursor counts as invalid, so it switches to the full window', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, { knownSeq: lastHistorySeq(hub) });

    assert.equal(welcome.historyMode, 'full');
  });

  it('replayed messages keep their original sender and order', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, {});

    assert.deepEqual(
      welcome.history.map((entry) => entry.text),
      ['第一則', '第二則', '第三則'],
    );
    assert.deepEqual(
      welcome.history.map((entry) => entry.senderName),
      ['作者', '作者', '作者'],
    );
  });

  it('the replayed content matches the complete history at that moment', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, {});

    assert.deepEqual(welcome.history, hub.history.recent());
  });
});

describe('heartbeat and sweep', () => {
  it('the first round marks it, the 2nd round with still no pong terminates the connection', () => {
    const { hub } = makeHub();
    const { socket } = join(hub);

    hub.sweep();
    assert.equal(socket.terminated, false);
    assert.equal(socket.pingCount, 1);

    hub.sweep();
    assert.equal(socket.terminated, true);
  });

  it('answering with pong keeps a connection from being swept', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);

    for (let round = 0; round < 5; round += 1) {
      hub.sweep();
      hub.markAlive(client);
    }

    assert.equal(socket.terminated, false);
    assert.equal(socket.closedWith, null);
    assert.equal(socket.pingCount, 5);
  });

  it('a connection that never joined the room still needs the heartbeat', () => {
    const { hub } = makeHub();
    const socket = new FakeSocket();
    hub.add(socket);

    hub.sweep();
    hub.sweep();

    assert.equal(socket.terminated, true);
  });

  it('sweeping 1 zombie connection does not affect anyone else staying online', () => {
    const { hub } = makeHub();
    const healthy = join(hub, 't_1', '小明');
    const zombie = new FakeSocket();
    hub.add(zombie);

    hub.sweep();
    hub.markAlive(healthy.client);
    hub.sweep();

    assert.equal(zombie.terminated, true);
    assert.equal(healthy.socket.terminated, false);
    assert.equal(hub.onlineCount(), 1);
  });
});

describe('hello tolerance', () => {
  it('sending hello within the deadline joins normally', () => {
    const { hub, clock } = makeHub();
    const socket = new FakeSocket();
    const client = hub.add(socket);
    clock.advance(HELLO_TIMEOUT_MS - 1);
    hub.ingest(client, helloFrame());

    assert.equal(socket.closedWith, null);
    assert.equal(welcomeOf(socket).self.name, '小明');
  });

  it('still unidentified past the deadline it is closed, with the policy violation close code', () => {
    const { hub, clock } = makeHub();
    const socket = new FakeSocket();
    hub.add(socket);
    clock.advance(HELLO_TIMEOUT_MS + 1);

    assert.deepEqual(socket.closedWith, {
      code: CLOSE_POLICY_VIOLATION,
      reason: '等待 hello 逾時',
    });
  });

  it('once the identity is declared the timer is cancelled, staying a long time does not get the connection kicked', () => {
    const { hub, clock } = makeHub();
    const { socket } = join(hub);
    clock.advance(HELLO_TIMEOUT_MS * 10);

    assert.equal(socket.closedWith, null);
    assert.equal(hub.onlineCount(), 1);
  });
});

describe('server shutdown', () => {
  it('the client is told the reason before the close', () => {
    const { hub } = makeHub();
    const { socket } = join(hub);

    hub.shutdown();

    assert.equal(codeOf(socket), 'server_closing');
    assert.equal(socket.closedWith?.code, 1001);
    assert.equal(hub.onlineCount(), 0);
  });

  it('shutting down twice does not throw an exception', () => {
    const { hub } = makeHub();
    join(hub);
    hub.shutdown();
    hub.shutdown();

    assert.equal(hub.onlineCount(), 0);
  });
});
