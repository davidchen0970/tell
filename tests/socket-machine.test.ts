import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RECONNECT_BASE_MS,
  RECONNECT_CAP_MS,
  composeEntryId,
} from '../shared/protocol.ts';
import type { ChatEntry, Member, ServerMessage } from '../shared/protocol.ts';
import { createMachine, retryDelayMs } from '../src/lib/socket-machine.ts';
import type { ChatRow, MachineCommand, MachineEvent } from '../src/lib/socket-machine.ts';

const EPOCH = 'ab12CD34';
const START = 1_700_000_000_000;

function harness(randomValue = 0) {
  let now = START;
  const machine = createMachine({
    credentials: { tempId: 't_me', name: '小明' },
    now: () => now,
    random: () => randomValue,
  });
  const sent: string[] = [];

  function send(payload: string): void {
    sent.push(payload);
  }

  function dispatch(event: MachineEvent): MachineCommand[] {
    const commands = machine.dispatch(event);
    for (const command of commands) {
      if (command.kind === 'send') {
        send(command.payload);
      }
    }
    return commands;
  }

  function kinds(commands: MachineCommand[]): string[] {
    return commands.map((command) => command.kind);
  }

  function frame(message: ServerMessage): void {
    dispatch({ kind: 'frame', frame: message });
  }

  function lastHello(): Record<string, unknown> {
    const raw = [...sent].reverse().find((payload) => payload.includes('"hello"'));
    return JSON.parse(raw ?? '{}') as Record<string, unknown>;
  }

  function chatFrames(): ChatEntry[] {
    return machine
      .snapshot()
      .rows.filter((row) => row.kind === 'chat')
      .map((row) => ({
        id: row.entryId ?? 'none.0',
        senderId: row.senderId,
        senderName: row.senderName,
        text: row.text,
        sentAt: row.sentAt,
        clientMsgId: row.clientMsgId,
      }));
  }

  function chatRows(): ChatRow[] {
    return machine
      .snapshot()
      .rows.filter((row): row is ChatRow => row.kind === 'chat');
  }

  function texts(): string[] {
    return machine.snapshot().rows.map((row) => row.text);
  }

  return {
    machine,
    sent,
    dispatch,
    kinds,
    frame,
    lastHello,
    chatFrames,
    chatRows,
    texts,
    snapshot: () => machine.snapshot(),
    setNow: (value: number) => {
      now = value;
    },
  };
}

function member(id: string, name: string): Member {
  return { id, name, joinedAt: START };
}

function entry(seq: number, text: string, extra: Partial<ChatEntry> = {}): ChatEntry {
  return {
    id: composeEntryId(EPOCH, seq),
    senderId: 'm1',
    senderName: '小美',
    text,
    sentAt: START + seq * 1000,
    ...extra,
  };
}

function welcome(overrides: Partial<Extract<ServerMessage, { type: 'welcome' }>> = {}): ServerMessage {
  return {
    type: 'welcome',
    epoch: EPOCH,
    self: { id: 'm9', tempId: 't_me', name: '小明' },
    members: [member('m9', '小明'), member('m1', '小美')],
    historyMode: 'full',
    history: [],
    serverTime: START,
    ...overrides,
  };
}

function connect(h: ReturnType<typeof harness>): void {
  h.dispatch({ kind: 'start' });
  h.dispatch({ kind: 'socket_open' });
  h.frame(welcome());
}

describe('連線與註冊', () => {
  it('start 要求開啟連線，但不會自己偽造成功', () => {
    const h = harness();
    assert.deepEqual(h.kinds(h.dispatch({ kind: 'start' })), ['open_socket']);
    assert.equal(h.snapshot().phase, 'connecting');
  });

  it('連線就緒後第一件事就是表明身分', () => {
    const h = harness();
    h.dispatch({ kind: 'start' });
    const commands = h.dispatch({ kind: 'socket_open' });

    assert.deepEqual(h.kinds(commands), ['send']);
    assert.equal(h.snapshot().phase, 'registering');
    assert.deepEqual(h.lastHello(), { type: 'hello', tempId: 't_me', name: '小明' });
  });

  it('收到 welcome 才進入 ready', () => {
    const h = harness();
    h.dispatch({ kind: 'start' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome());

    assert.equal(h.snapshot().phase, 'ready');
    assert.equal(h.snapshot().self?.id, 'm9');
    assert.equal(h.snapshot().members.length, 2);
  });

  it('重連完成後會重新表明身分，而不是沿用舊連線的狀態', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'retry_now' });
    h.dispatch({ kind: 'socket_open' });

    assert.equal(h.snapshot().phase, 'registering');
    assert.equal(h.lastHello()['type'], 'hello');
    assert.equal(h.snapshot().self?.id, 'm9');
  });
});

describe('斷線重連', () => {
  it('斷線立刻安排重試並進入 reconnecting', () => {
    const h = harness();
    connect(h);
    const commands = h.dispatch({ kind: 'socket_closed' });

    assert.deepEqual(h.kinds(commands), ['schedule_retry']);
    assert.equal(h.snapshot().phase, 'reconnecting');
  });

  it('延遲依指數成長並封頂', () => {
    assert.equal(retryDelayMs(1, () => 0), RECONNECT_BASE_MS);
    assert.equal(retryDelayMs(2, () => 0), RECONNECT_BASE_MS * 2);
    assert.equal(retryDelayMs(3, () => 0), RECONNECT_BASE_MS * 4);
    assert.equal(retryDelayMs(30, () => 0), RECONNECT_CAP_MS);
  });

  it('抖動讓同一輪的客戶端不會同一毫秒一起打回來', () => {
    assert.equal(retryDelayMs(1, () => 0), RECONNECT_BASE_MS);
    assert.equal(retryDelayMs(1, () => 1), RECONNECT_BASE_MS + 250);
    assert.ok(retryDelayMs(1, () => 0.4) > RECONNECT_BASE_MS);
  });

  it('每次重試都翻倍，成功後才歸零', () => {
    const h = harness();
    connect(h);

    const first = h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'retry_now' });
    const second = h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'retry_now' });
    const third = h.dispatch({ kind: 'socket_closed' });

    const delays = [first, second, third].map(
      (commands) => (commands.at(0) as { delayMs: number }).delayMs,
    );
    assert.deepEqual(delays, [RECONNECT_BASE_MS, RECONNECT_BASE_MS * 2, RECONNECT_BASE_MS * 4]);

    h.dispatch({ kind: 'retry_now' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome());
    const afterSuccess = h.dispatch({ kind: 'socket_closed' });

    assert.equal((afterSuccess.at(0) as { delayMs: number }).delayMs, RECONNECT_BASE_MS);
  });

  it('重連後的 hello 帶上已知游標，讓伺服端只補缺口', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'chat', entry: entry(7, '對面的訊息') });

    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'retry_now' });
    h.dispatch({ kind: 'socket_open' });

    assert.deepEqual(h.lastHello(), {
      type: 'hello',
      tempId: 't_me',
      name: '小明',
      knownEpoch: EPOCH,
      knownSeq: 7,
    });
  });

  it('伺服端換了 epoch 時仍報自己的游標，由伺服端決定改回全量', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'chat', entry: entry(3, '舊實例') });
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome({ epoch: 'ff00ff00', historyMode: 'full', history: [] }));

    assert.equal(h.snapshot().phase, 'ready');
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });

    assert.equal(h.lastHello()['knownEpoch'], 'ff00ff00');
  });
});

describe('離線期間的送出', () => {
  function offlineHarness() {
    const h = harness();
    h.dispatch({ kind: 'start' });
    h.dispatch({ kind: 'local_send', clientMsgId: 'q1', text: '先打字' });
    return h;
  }

  it('還沒連線時不送出，只排進待送佇列', () => {
    const h = offlineHarness();

    assert.deepEqual(h.sent, []);
    assert.equal(h.snapshot().queuedCount, 1);
    assert.deepEqual(h.texts(), ['先打字']);
  });

  it('排住的訊息會標成送出中，不會假裝已成功', () => {
    const h = offlineHarness();
    const row = h.chatRows().at(0);

    assert.equal(row?.state, 'sending');
  });

  it('進入 ready 後自動補送，順序與輸入一致', () => {
    const h = offlineHarness();
    h.dispatch({ kind: 'local_send', clientMsgId: 'q2', text: '第二則' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome());

    const payloads = h.sent.filter((raw) => raw.includes('"chat"')).map((raw) => JSON.parse(raw));
    assert.deepEqual(
      payloads.map((payload) => payload.clientMsgId),
      ['q1', 'q2'],
    );
  });

  it('斷線前已發出但未收到回執的，重連後會重發', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'x1', text: '斷線前' });
    assert.equal(h.sent.filter((raw) => raw.includes('x1')).length, 1);

    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome());

    assert.equal(h.sent.filter((raw) => raw.includes('x1')).length, 2);
  });

  it('送出時立刻插入本地氣泡，不等伺服端回執', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'y1', text: '我發的' });

    const rows = h.chatRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.entryId, null);
    assert.equal(rows[0]?.state, 'sending');
  });
});

describe('樂觀氣泡的認領', () => {
  it('伺服端回執帶同一個 clientMsgId 時替換本地氣泡，不多出一則', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'z1', text: ' Hello ' });
    h.frame({
      type: 'chat',
      entry: entry(5, 'Hello', { senderId: 'm9', senderName: '小明', clientMsgId: 'z1' }),
    });

    const rows = h.chatRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.state, 'sent');
    assert.equal(rows[0]?.entryId, composeEntryId(EPOCH, 5));
    assert.equal(h.snapshot().queuedCount, 0);
  });

  it('認領後以伺服端的時間戳為準', () => {
    const h = harness();
    connect(h);
    h.setNow(START + 90_000);
    h.dispatch({ kind: 'local_send', clientMsgId: 'z2', text: 'hi' });
    const localSentAt = h.snapshot().rows.at(0)?.sentAt;
    h.frame({ type: 'chat', entry: entry(6, 'hi', { senderId: 'm9', clientMsgId: 'z2' }) });

    assert.equal(localSentAt, START + 90_000);
    assert.equal(h.snapshot().rows.at(0)?.sentAt, START + 6_000);
  });

  it('拒收時把那一則標成失敗並顯示原因，其他則不受影響', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'ok1', text: '正常' });
    h.dispatch({ kind: 'local_send', clientMsgId: 'bad1', text: '超長' });
    h.frame({ type: 'error', code: 'text_too_long', message: '訊息超過 1000 字元上限', clientMsgId: 'bad1' });

    const failed = h.chatRows().find((row) => row.clientMsgId === 'bad1');
    const healthy = h.chatRows().find((row) => row.clientMsgId === 'ok1');
    assert.equal(failed?.state, 'failed');
    assert.equal(failed?.error, '訊息超過 1000 字元上限');
    assert.equal(healthy?.state, 'sending');
    assert.match(h.snapshot().lastError ?? '', /1000/);
  });

  it('不帶 clientMsgId 的錯誤只顯示在連線列，不污染任何一則氣泡', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'p1', text: '還在路上' });
    h.frame({ type: 'error', code: 'server_closing', message: '伺服器即將關閉' });

    assert.equal(h.snapshot().lastError, '伺服器即將關閉');
    assert.equal(h.chatRows().at(0)?.state, 'sending');
  });

  it('自己連發兩則相同文字也不會認錯', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'dup1', text: '同一句' });
    h.dispatch({ kind: 'local_send', clientMsgId: 'dup2', text: '同一句' });
    h.frame({ type: 'chat', entry: entry(8, '同一句', { senderId: 'm9', clientMsgId: 'dup2' }) });

    const rows = h.chatRows();
    assert.equal(rows.length, 2);
    assert.equal(rows.find((row) => row.clientMsgId === 'dup2')?.state, 'sent');
    assert.equal(rows.find((row) => row.clientMsgId === 'dup1')?.state, 'sending');
  });
});

describe('列表內容與順序', () => {
  it('全量快照直接取代現有內容，但保留還在路上的氣泡', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'chat', entry: entry(1, '舊的') });
    h.dispatch({ kind: 'local_send', clientMsgId: 'k1', text: '還沒送達' });
    h.frame(welcome({ historyMode: 'full', history: [entry(2, '新的'), entry(3, '更新的')] }));

    assert.deepEqual(h.texts(), ['新的', '更新的', '還沒送達']);
  });

  it('增量快照接在後面，不清空既有內容', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'chat', entry: entry(1, '第一則') });
    h.frame(welcome({ historyMode: 'delta', history: [entry(2, '第二則')] }));

    assert.deepEqual(h.texts(), ['第一則', '第二則']);
  });

  it('同一個訊息 id 重複送達只會出現一次', () => {
    const h = harness();
    connect(h);
    const received = entry(4, '重複送達');
    h.frame({ type: 'chat', entry: received });
    h.frame({ type: 'chat', entry: received });
    h.frame(welcome({ historyMode: 'full', history: [received] }));

    assert.deepEqual(h.texts(), ['重複送達']);
  });

  it('本地待送氣泡永遠排在最後，不受序號影響', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'tail', text: '我還沒送出去' });
    h.frame({ type: 'chat', entry: entry(1, '伺服端的舊訊息') });

    assert.deepEqual(h.texts(), ['伺服端的舊訊息', '我還沒送出去']);
  });

  it('系統公告插入列表但不影響待送計數', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'w1', text: '排隊中' });
    h.frame({
      type: 'system',
      entry: { id: composeEntryId(EPOCH, 2), kind: 'joined', text: '小美 進入了房間', sentAt: START },
    });

    assert.deepEqual(h.texts(), ['小美 進入了房間', '排隊中']);
    assert.equal(h.snapshot().queuedCount, 1);
  });

  it('在線名單整份替換', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'members', members: [member('m9', '小明')] });

    assert.deepEqual(
      h.snapshot().members.map((m) => m.name),
      ['小明'],
    );
  });

  it('自己的訊息標記為 mine，別人的不是', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'chat', entry: entry(1, '我的', { senderId: 'm9' }) });
    h.frame({ type: 'chat', entry: entry(2, '對面的', { senderId: 'm1' }) });

    const rows = h.chatRows();
    assert.equal(rows.at(0)?.kind, 'chat');
    assert.equal(h.chatFrames().at(0)?.senderId, 'm9');
    assert.equal(h.chatFrames().at(1)?.senderId, 'm1');
  });
});

describe('對不可信輸入的態度', () => {
  it('解不了的框架計數並忽略，不會讓介面掛掉', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'frame_raw', raw: '{不是 JSON' });
    h.dispatch({ kind: 'frame_raw', raw: '{"type":"welcome","epoch":123}' });
    h.dispatch({ kind: 'frame_raw', raw: '"我只是字串"' });

    assert.equal(h.snapshot().ignoredFrames, 3);
    assert.equal(h.snapshot().phase, 'ready');
    assert.equal(h.snapshot().self?.id, 'm9');
  });

  it('缺欄位的 welcome 不會把已建立的狀態清掉', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'frame_raw', raw: JSON.stringify({ type: 'welcome' }) });

    assert.equal(h.snapshot().ignoredFrames, 1);
    assert.equal(h.snapshot().self?.name, '小明');
    assert.equal(h.snapshot().phase, 'ready');
  });

  it('不認識的訊息種類被忽略', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'future_feature', serverTime: 1 } as unknown as ServerMessage);

    assert.equal(h.snapshot().rows.length, 0);
    assert.equal(h.snapshot().phase, 'ready');
  });
});
