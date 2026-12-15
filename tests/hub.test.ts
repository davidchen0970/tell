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
    assert.fail(`預期收到 ${type}，但一筆都沒有`);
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
    assert.fail('預期收到 chat，但一筆都沒有');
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

describe('歷史視窗', () => {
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

  it('超出上限的舊訊息被裁掉', () => {
    assert.equal(filled(3, 5).size(), 3);
  });

  it('游標早於保留範圍時無法判斷缺口，改回全量', () => {
    const window = filled(3, 5).recover(0);
    assert.equal(window.mode, 'full');
    assert.equal(window.entries.length, 3);
  });

  it('游標剛好接到保留範圍的第一筆之前時可回增量', () => {
    const window = filled(3, 5).recover(2);
    assert.equal(window.mode, 'delta');
    assert.deepEqual(
      window.entries.map((entry) => entry.text),
      ['第2則', '第3則', '第4則'],
    );
  });

  it('游標已是最新時回傳空的增量', () => {
    const window = filled(3, 5).recover(5);
    assert.equal(window.mode, 'delta');
    assert.deepEqual(window.entries, []);
  });

  it('沒有歷史時回全量空陣列', () => {
    assert.deepEqual(createHistory(EPOCH).recover(0), { mode: 'full', entries: [] });
  });

  it('回傳的都是副本，呼叫端改動不會污染歷史', () => {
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

describe('進入房間', () => {
  it('hello 之後收到自己的身分與空歷史', () => {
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

  it('自己不會收到自己的加入提示，其他人會', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const second = join(hub, 't_2', '小美');

    assert.equal(countOf(first.socket, 'system'), 1);
    assert.equal(countOf(second.socket, 'system'), 0);
    assert.equal(systemEntries(first.socket)[0]?.text, '小美 進入了房間');
    assert.equal(systemEntries(first.socket)[0]?.kind, 'joined');
  });

  it('其他人收到的是加入後的完整名單', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    join(hub, 't_2', '小美');

    assert.deepEqual(namesOf(membersOf(first.socket)), ['小明', '小美']);
  });

  it('第二個同名者自動加後綴，第一個人不受影響', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const second = join(hub, 't_2', '小明');

    assert.equal(welcomeOf(first.socket).self.name, '小明');
    assert.equal(welcomeOf(second.socket).self.name, '小明 (2)');
  });

  it('加上後綴後仍不超過名稱長度上限', () => {
    const { hub } = makeHub();
    const long = '名'.repeat(24);
    join(hub, 't_1', long);
    const second = join(hub, 't_2', long);
    const name = welcomeOf(second.socket).self.name;

    assert.equal(name, `${'名'.repeat(20)} (2)`);
    assert.equal(Array.from(name).length, 24);
  });

  it('第 3 個同名者拿到 (3) 而不是重複的 (2)', () => {
    const { hub } = makeHub();
    join(hub, 't_1', '小明');
    join(hub, 't_2', '小明');
    const third = join(hub, 't_3', '小明');

    assert.equal(welcomeOf(third.socket).self.name, '小明 (3)');
  });

  it('未送 hello 前的一切要求都被擋下', () => {
    const { hub } = makeHub();
    const socket = new FakeSocket();
    const client = hub.add(socket);
    hub.ingest(client, chatFrame('偷跑'));

    assert.equal(codeOf(socket), 'not_identified');
  });

  it('重複 hello 不會產生第 2 個身分', () => {
    const { hub } = makeHub();
    const { socket, client } = join(hub);
    hub.ingest(client, helloFrame('t_1', '小明'));

    assert.equal(countOf(socket, 'welcome'), 1);
    assert.equal(codeOf(socket), 'invalid_type');
    assert.equal(hub.onlineCount(), 1);
  });

  it('沒進過房間的人不計入在線名單', () => {
    const { hub } = makeHub();
    hub.add(new FakeSocket());

    assert.equal(hub.onlineCount(), 0);
  });
});

describe('訊息廣播', () => {
  it('發送者自己也會收到一份，且帶回原 clientMsgId', () => {
    const { hub } = makeHub();
    const sender = join(hub, 't_1', '小明');
    join(hub, 't_2', '小美');
    hub.ingest(sender.client, chatFrame('再見', 'my-42'));

    assert.equal(chatEntries(sender.socket).length, 1);
    assert.equal(lastChat(sender.socket).clientMsgId, 'my-42');
  });

  it('房內每個人拿到同一份內容與同一個 id', () => {
    const { hub } = makeHub();
    const sender = join(hub, 't_1', '小明');
    const other = join(hub, 't_2', '小美');
    hub.ingest(sender.client, chatFrame('內容', 'c1'));

    assert.equal(lastChat(sender.socket).id, lastChat(other.socket).id);
    assert.equal(lastChat(other.socket).senderName, '小明');
    assert.equal(lastChat(other.socket).senderId, welcomeOf(sender.socket).self.id);
  });

  it('id 單調遞增，排序不依賴客戶端時鐘', () => {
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

  it('加入公告會佔用序號，所以訊息序號本來就不連續', () => {
    const { hub } = makeHub();
    const { client } = join(hub);
    hub.ingest(client, chatFrame('第一則', 'c1'));
    const entry = hub.history.recent().at(0);
    if (entry === undefined) {
      assert.fail('應該留下一則歷史');
    }

    assert.ok(seqOf(entry.id) > 1, '進入房間的公告已先佔掉序號');
  });

  it('送出的文字是經過正則化的版本，不是原始輸入', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);
    hub.ingest(client, chatFrame('  兩側空白  '));

    assert.equal(lastChat(socket).text, '兩側空白');
  });

  it('訊息帶上伺服器的時間戳，不是客戶端的', () => {
    const { hub, clock } = makeHub();
    const { client, socket } = join(hub);
    clock.advance(5_000);
    hub.ingest(client, chatFrame('稍後', 'c1'));

    assert.equal(lastChat(socket).sentAt, START + 5_000);
  });

  it('拒收時帶回 clientMsgId，前端才能標記那一則氣泡', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);
    hub.ingest(client, chatFrame('a'.repeat(TEXT_MAX_LENGTH + 1), 'bad-1'));

    const failure = lastOf(socket, 'error');
    assert.equal(failure.code, 'text_too_long');
    assert.equal(failure.clientMsgId, 'bad-1');
  });

  it('壞框架照樣回錯誤但不斷線', () => {
    const { hub } = makeHub();
    const { client, socket } = join(hub);
    hub.ingest(client, '{ 壞掉的 JSON');

    assert.equal(codeOf(socket), 'invalid_json');
    assert.equal(socket.closedWith, null);
    assert.equal(socket.terminated, false);
  });

  it('未識別身分前先送 chat 不會被當成已上線的人廣播出去', () => {
    const { hub } = makeHub();
    const member = join(hub, 't_1', '小明');
    const ghost = new FakeSocket();
    hub.ingest(hub.add(ghost), chatFrame('我是幽靈'));

    assert.equal(countOf(member.socket, 'chat'), 0);
  });
});

describe('速限', () => {
  function flood(hub: Hub, client: ReturnType<Hub['add']>, idPrefix: string) {
    for (let index = 0; index < RATE_LIMIT_MAX_MESSAGES; index += 1) {
      hub.ingest(client, chatFrame(`第${String(index)}則`, `${idPrefix}${String(index)}`));
    }
  }

  it('視窗內送滿上限後，下一則被拒並帶回 clientMsgId', () => {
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

  it('時間滑過視窗後自動恢復', () => {
    const { hub, clock } = makeHub();
    const { client, socket } = join(hub);
    flood(hub, client, 'f');
    clock.advance(RATE_LIMIT_WINDOW_MS + 1);
    hub.ingest(client, chatFrame('重獲自由', 'after'));

    assert.equal(countOf(socket, 'error'), 0);
    assert.equal(countOf(socket, 'chat'), RATE_LIMIT_MAX_MESSAGES + 1);
  });

  it('速限逐條連線獨立計算', () => {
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

describe('離場', () => {
  it('其他人收到離開提示與新名單', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const second = join(hub, 't_2', '小美');

    hub.drop(first.client);

    assert.equal(systemEntries(second.socket).at(-1)?.kind, 'left');
    assert.equal(systemEntries(second.socket).at(-1)?.text, '小明 離開了房間');
    assert.deepEqual(namesOf(membersOf(second.socket)), ['小美']);
  });

  it('離開的人自己不再收到公告', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    join(hub, 't_2', '小美');
    const before = countOf(first.socket, 'system');

    hub.drop(first.client);

    assert.equal(countOf(first.socket, 'system'), before);
  });

  it('沒進過房間的人離開時不打擾任何人', () => {
    const { hub } = makeHub();
    const member = join(hub, 't_1', '小明');
    const lurkerClient = hub.add(new FakeSocket());

    hub.drop(lurkerClient);

    assert.equal(countOf(member.socket, 'system'), 0);
    assert.equal(countOf(member.socket, 'members'), 0);
  });

  it('同一條連線重複結清只公告一次離開', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const leaving = join(hub, 't_2', '小美');

    hub.drop(leaving.client);
    hub.drop(leaving.client);

    assert.equal(countOf(first.socket, 'system'), 2);
    assert.equal(systemEntries(first.socket).filter((entry) => entry.kind === 'left').length, 1);
  });

  it('只要同名者還在線上，後來者就得帶後綴', () => {
    const { hub } = makeHub();
    join(hub, 't_1', '小明');
    const collision = join(hub, 't_2', '小明');

    hub.drop(collision.client);
    assert.equal(welcomeOf(join(hub, 't_3', '小明').socket).self.name, '小明 (2)');
  });

  it('同名者全部離開後名字才被釋放', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    const collision = join(hub, 't_2', '小明');

    hub.drop(first.client);
    hub.drop(collision.client);
    assert.equal(welcomeOf(join(hub, 't_3', '小明').socket).self.name, '小明');
  });

  it('離開後在線人數下降', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_1', '小明');
    join(hub, 't_2', '小美');
    assert.equal(hub.onlineCount(), 2);

    hub.drop(first.client);
    assert.equal(hub.onlineCount(), 1);
  });
});

describe('同一個人的多條連線（匿名）', () => {
  it('同一個 tempId 開 2 條匿名連線算 2 個成員', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_same', '小明');
    const second = join(hub, 't_same', '小明');

    assert.equal(hub.onlineCount(), 2);
    assert.notEqual(welcomeOf(first.socket).self.id, welcomeOf(second.socket).self.id);
    assert.deepEqual(namesOf(welcomeOf(second.socket).members), ['小明', '小明 (2)']);
  });

  it('每條連線拿到自己的 tempId，成員 id 才是共用的那半', () => {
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

  it('斷掉其中 1 條，另一條的成員身分不受影響', () => {
    const { hub } = makeHub();
    const first = join(hub, 't_same', '小明');
    const second = join(hub, 't_same', '小明');

    hub.drop(first.client);

    assert.equal(hub.onlineCount(), 1);
    assert.equal(welcomeOf(second.socket).self.id, membersOf(second.socket)[0]?.id);
  });

  it('匿名連線的速限各算各的，1 條被擋不會連累另一條', () => {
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

describe('已驗證身分的在場群組', () => {
  const ADDR = 'reader@corp.example';

  it('同一帳號的第 2 條連線算同一個成員，且不再公告進入', () => {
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

  it('沿用成員時 hello.name 被忽略，名字由第 1 條連線決定', () => {
    const { hub } = makeHub();
    joinAs(hub, ADDR, 't_1', '小明');
    const second = joinAs(hub, ADDR, 't_2', '換個名字');

    assert.equal(welcomeOf(second.socket).self.name, '小明');
  });

  it('斷掉其中 1 條不公告離開，斷到最後 1 條才公告', () => {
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

  it('已驗證成員帶 1 個 verified，匿名成員根本沒有這個欄位', () => {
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

  it('名單上不出現地址，也不出現任何帳號識別符', () => {
    const { hub } = makeHub();
    joinAs(hub, ADDR, 't_1', '小明');
    const watcher = join(hub, 't_w', '旁觀者');
    joinAs(hub, 'other@corp.example', 't_3', '小美');

    const wire = JSON.stringify(watcher.socket.frames);
    assert.equal(wire.includes('@'), false, '下行內容不該出現任何地址');
    assert.equal(wire.includes('corp.example'), false);
    assert.equal(wire.includes(ADDR), false);
  });

  it('2 個帳號同名還是 2 個成員，第 2 個帶後綴', () => {
    const { hub } = makeHub();
    joinAs(hub, ADDR, 't_1', '小明');
    const other = joinAs(hub, 'other@corp.example', 't_2', '小明');

    assert.equal(hub.onlineCount(), 2);
    assert.equal(welcomeOf(other.socket).self.name, '小明 (2)');
  });

  it('同一個人未驗證的舊連線仍算另 1 個成員', () => {
    const { hub } = makeHub();
    const anonymous = join(hub, 't_1', '小明');
    const verified = joinAs(hub, ADDR, 't_1', '小明');

    assert.equal(hub.onlineCount(), 2);
    assert.notEqual(welcomeOf(anonymous.socket).self.id, welcomeOf(verified.socket).self.id);
  });

  it('已驗證成員走光後名字釋放，後來者拿得到原名', () => {
    const { hub } = makeHub();
    const first = joinAs(hub, ADDR, 't_1', '小明');
    hub.drop(first.client);

    assert.equal(welcomeOf(join(hub, 't_2', '小明').socket).self.name, '小明');
  });

  it('同一帳號的 2 條連線共用速限之外的身分，但額度仍各算各的', () => {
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

  it('已驗證成員的訊息記在同一個 senderId 下', () => {
    const { hub } = makeHub();
    const first = joinAs(hub, ADDR, 't_1', '小明');
    const second = joinAs(hub, ADDR, 't_2', '小明');

    hub.ingest(first.client, chatFrame('從筆電', 'c1'));
    hub.ingest(second.client, chatFrame('從手機', 'c2'));

    const ids = chatEntries(second.socket).map((entry) => entry.senderId);
    assert.deepEqual(ids, [welcomeOf(first.socket).self.id, welcomeOf(first.socket).self.id]);
  });
});

describe('重連補發', () => {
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

  it('從中間斷點回來時只拿到沒收到的部分', () => {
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

  it('已同步到最新時回傳空的增量，而不是整份歷史', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, { knownEpoch: EPOCH, knownSeq: lastHistorySeq(hub) });

    assert.equal(welcome.historyMode, 'delta');
    assert.deepEqual(welcome.history, []);
  });

  it('epoch 不同代表另一個伺服器實例，改用全量', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, { knownEpoch: 'ff00ff00', knownSeq: lastHistorySeq(hub) });

    assert.equal(welcome.historyMode, 'full');
    assert.equal(welcome.history.length, 3);
  });

  it('不帶游標時一律全量', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, {});

    assert.equal(welcome.historyMode, 'full');
    assert.equal(welcome.history.length, 3);
  });

  it('只帶一半游標時視為無效，改用全量', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, { knownSeq: lastHistorySeq(hub) });

    assert.equal(welcome.historyMode, 'full');
  });

  it('補發的訊息保留原本的發送者與順序', () => {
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

  it('補發內容與當下的完整歷史一致', () => {
    const { hub } = withThreeMessages();
    const welcome = reconnect(hub, {});

    assert.deepEqual(welcome.history, hub.history.recent());
  });
});

describe('心跳與回收', () => {
  it('第一輪標記，第二輪仍無 pong 就收掉連線', () => {
    const { hub } = makeHub();
    const { socket } = join(hub);

    hub.sweep();
    assert.equal(socket.terminated, false);
    assert.equal(socket.pingCount, 1);

    hub.sweep();
    assert.equal(socket.terminated, true);
  });

  it('回應了 pong 就不會被回收', () => {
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

  it('沒進房間的連線一樣要心跳', () => {
    const { hub } = makeHub();
    const socket = new FakeSocket();
    hub.add(socket);

    hub.sweep();
    hub.sweep();

    assert.equal(socket.terminated, true);
  });

  it('回收一條殭屍連線不影響其他人在線', () => {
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

describe('hello 容忍時間', () => {
  it('在期限內送 hello 就正常進入', () => {
    const { hub, clock } = makeHub();
    const socket = new FakeSocket();
    const client = hub.add(socket);
    clock.advance(HELLO_TIMEOUT_MS - 1);
    hub.ingest(client, helloFrame());

    assert.equal(socket.closedWith, null);
    assert.equal(welcomeOf(socket).self.name, '小明');
  });

  it('超過期限仍未表明身分就關掉，關閉碼是政策違規', () => {
    const { hub, clock } = makeHub();
    const socket = new FakeSocket();
    hub.add(socket);
    clock.advance(HELLO_TIMEOUT_MS + 1);

    assert.deepEqual(socket.closedWith, {
      code: CLOSE_POLICY_VIOLATION,
      reason: '等待 hello 逾時',
    });
  });

  it('表明身分後計時器撤銷，久留不會被踢', () => {
    const { hub, clock } = makeHub();
    const { socket } = join(hub);
    clock.advance(HELLO_TIMEOUT_MS * 10);

    assert.equal(socket.closedWith, null);
    assert.equal(hub.onlineCount(), 1);
  });
});

describe('伺服器結業', () => {
  it('關閉前先讓客戶端知道原因', () => {
    const { hub } = makeHub();
    const { socket } = join(hub);

    hub.shutdown();

    assert.equal(codeOf(socket), 'server_closing');
    assert.equal(socket.closedWith?.code, 1001);
    assert.equal(hub.onlineCount(), 0);
  });

  it('重複關閉不會拋例外', () => {
    const { hub } = makeHub();
    join(hub);
    hub.shutdown();
    hub.shutdown();

    assert.equal(hub.onlineCount(), 0);
  });
});
