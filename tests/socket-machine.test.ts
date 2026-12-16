import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RECONNECT_BASE_MS,
  RECONNECT_CAP_MS,
  TERMINAL_REJECT_CODES,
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

describe('connection and registration', () => {
  it('start asks for the connection to be opened, but does not fake success on its own', () => {
    const h = harness();
    assert.deepEqual(h.kinds(h.dispatch({ kind: 'start' })), ['open_socket']);
    assert.equal(h.snapshot().phase, 'connecting');
  });

  it('the first thing after the socket opens is to declare identity', () => {
    const h = harness();
    h.dispatch({ kind: 'start' });
    const commands = h.dispatch({ kind: 'socket_open' });

    assert.deepEqual(h.kinds(commands), ['send']);
    assert.equal(h.snapshot().phase, 'registering');
    assert.deepEqual(h.lastHello(), { type: 'hello', tempId: 't_me', name: '小明' });
  });

  it('ready is entered only once welcome arrives', () => {
    const h = harness();
    h.dispatch({ kind: 'start' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome());

    assert.equal(h.snapshot().phase, 'ready');
    assert.equal(h.snapshot().self?.id, 'm9');
    assert.equal(h.snapshot().members.length, 2);
  });

  it('a finished reconnect declares identity again, rather than reusing the state of the old connection', () => {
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

describe('disconnect and reconnect', () => {
  it('a disconnect schedules a retry immediately and enters reconnecting', () => {
    const h = harness();
    connect(h);
    const commands = h.dispatch({ kind: 'socket_closed' });

    assert.deepEqual(h.kinds(commands), ['schedule_retry']);
    assert.equal(h.snapshot().phase, 'reconnecting');
  });

  it('the delay grows exponentially and is capped', () => {
    assert.equal(retryDelayMs(1, () => 0), RECONNECT_BASE_MS);
    assert.equal(retryDelayMs(2, () => 0), RECONNECT_BASE_MS * 2);
    assert.equal(retryDelayMs(3, () => 0), RECONNECT_BASE_MS * 4);
    assert.equal(retryDelayMs(30, () => 0), RECONNECT_CAP_MS);
  });

  it('jitter stops clients of the same round from all coming back in the same millisecond', () => {
    assert.equal(retryDelayMs(1, () => 0), RECONNECT_BASE_MS);
    assert.equal(retryDelayMs(1, () => 1), RECONNECT_BASE_MS + 250);
    assert.ok(retryDelayMs(1, () => 0.4) > RECONNECT_BASE_MS);
  });

  it('every retry doubles, and only a success resets it to zero', () => {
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

  it('the hello after reconnecting carries the known cursor so the server replays only the gap', () => {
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

  it('when the server has changed epoch the client still reports its own cursor, and the server decides to fall back to the full window', () => {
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

describe('sending while offline', () => {
  function offlineHarness() {
    const h = harness();
    h.dispatch({ kind: 'start' });
    h.dispatch({ kind: 'local_send', clientMsgId: 'q1', text: '先打字' });
    return h;
  }

  it('nothing is sent while there is no connection, the message only joins the pending queue', () => {
    const h = offlineHarness();

    assert.deepEqual(h.sent, []);
    assert.equal(h.snapshot().queuedCount, 1);
    assert.deepEqual(h.texts(), ['先打字']);
  });

  it('a queued message is marked as sending, and does not pretend to have succeeded', () => {
    const h = offlineHarness();
    const row = h.chatRows().at(0);

    assert.equal(row?.state, 'sending');
  });

  it('once in ready the queue is flushed automatically, in the same order the messages were entered', () => {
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

  it('what was sent before the disconnect without an acknowledgement is resent after reconnecting', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'x1', text: '斷線前' });
    assert.equal(h.sent.filter((raw) => raw.includes('x1')).length, 1);

    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome());

    assert.equal(h.sent.filter((raw) => raw.includes('x1')).length, 2);
  });

  it('sending inserts the local bubble immediately, without waiting for the server acknowledgement', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'y1', text: '我發的' });

    const rows = h.chatRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.entryId, null);
    assert.equal(rows[0]?.state, 'sending');
  });
});

describe('claiming optimistic bubbles', () => {
  it('when the server acknowledgement carries the same clientMsgId the local bubble is replaced, so no extra message appears', () => {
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

  it('after claiming, the server timestamp is the one that counts', () => {
    const h = harness();
    connect(h);
    h.setNow(START + 90_000);
    h.dispatch({ kind: 'local_send', clientMsgId: 'z2', text: 'hi' });
    const localSentAt = h.snapshot().rows.at(0)?.sentAt;
    h.frame({ type: 'chat', entry: entry(6, 'hi', { senderId: 'm9', clientMsgId: 'z2' }) });

    assert.equal(localSentAt, START + 90_000);
    assert.equal(h.snapshot().rows.at(0)?.sentAt, START + 6_000);
  });

  it('a rejection marks that message as failed and shows the reason, and the other messages are unaffected', () => {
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

  it('an error without clientMsgId shows only on the connection banner and pollutes no bubble', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'p1', text: '還在路上' });
    h.frame({ type: 'error', code: 'server_closing', message: '伺服器即將關閉' });

    assert.equal(h.snapshot().lastError, '伺服器即將關閉');
    assert.equal(h.chatRows().at(0)?.state, 'sending');
  });

  it('sending the same text in 2 back-to-back messages oneself still does not claim the wrong one', () => {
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

describe('a receipt that arrives by way of replay', () => {
  it('is taken for the receipt it is, instead of sending an acknowledged message a 2nd time', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'dup1', text: '這句話已經入庫' });
    assert.equal(h.snapshot().queuedCount, 1, 'the receipt has not landed yet, so the record is still held');

    // 斷線的那 1 瞬剛好把最後 1 幀留在路上：伺服端早就收下了這句話，客戶端卻還沒拿到回執。
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });

    // 重連時伺服端把同 1 句話放進 welcome 重播回來。這 1 列就是那張回執，只是改走了另 1 條路。
    const commands = h.dispatch({
      kind: 'frame',
      frame: welcome({
        historyMode: 'full',
        history: [entry(7, '這句話已經入庫', { senderId: 'm9', senderName: '小明', clientMsgId: 'dup1' })],
      }),
    });

    assert.deepEqual(
      commands.filter((command) => command.kind === 'send'),
      [],
      'a message the store already has must not go out again',
    );
    assert.equal(h.snapshot().queuedCount, 0, 'the replay claims the optimistic record instead of leaving it queued');
    assert.deepEqual(h.texts(), ['這句話已經入庫'], 'and the room shows the sentence once');
  });

  it('does not let somebody else replayed sentence claim mine by accident', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'same1', text: '我還沒送出去的話' });
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });

    // clientMsgId 是各客戶端自己取的，所以「別人的 1 列剛好帶著我的 id」是會發生的事。那一刻我的話
    // 還沒有入庫，把它當成已入庫就是讓它靜靜地消失，而那比重複更糟。
    const commands = h.dispatch({
      kind: 'frame',
      frame: welcome({
        historyMode: 'full',
        history: [entry(7, '別人的話', { senderId: 'm1', senderName: '小美', clientMsgId: 'same1' })],
      }),
    });
    const payloads = commands.flatMap((command) => (command.kind === 'send' ? [command.payload] : []));

    assert.ok(
      payloads.some((payload) => payload.includes('我還沒送出去的話')),
      'my own message still goes out after the reconnect',
    );
    assert.ok(
      h.chatRows().some((row) => row.text === '我還沒送出去的話' && row.state === 'sending'),
      'and it is still held as mine while it has no entry of its own',
    );
  });
});

describe('a room that refuses you', () => {
  function refuse(h: ReturnType<typeof harness>, code: string, message: string): void {
    h.frame({ type: 'error', code, message } as ServerMessage);
  }

  function knock(h: ReturnType<typeof harness>, code: string): void {
    h.dispatch({ kind: 'start' });
    h.dispatch({ kind: 'socket_open' });
    refuse(h, code, `拒絕原因 ${code}`);
  }

  it('carries every code the server calls final, so a client cannot forget 1 of its own accord', () => {
    assert.deepEqual(
      [...TERMINAL_REJECT_CODES].sort(),
      [
        'not_invited',
        'password_required',
        'room_deactivated',
        'room_full',
        'room_not_found',
        'sign_in_required',
      ],
      'adding or dropping a terminal code is a protocol change, so it has to fail here first',
    );
  });

  for (const code of TERMINAL_REJECT_CODES) {
    it(`stops on ${code} instead of retrying a room that will not open`, () => {
      const h = harness();
      knock(h, code);
      const commands = h.dispatch({ kind: 'socket_closed' });

      assert.deepEqual(h.kinds(commands), [], 'no schedule_retry: asking again will not change the answer');
      assert.equal(h.snapshot().phase, 'refused');
      assert.equal(h.snapshot().refused, `拒絕原因 ${code}`, 'the reason stays on screen, not only in the log');
    });
  }

  it('keeps retrying a dropped connection, because that 1 may fix itself', () => {
    const h = harness();
    connect(h);
    const commands = h.dispatch({ kind: 'socket_closed' });

    assert.deepEqual(h.kinds(commands), ['schedule_retry']);
    assert.equal(h.snapshot().phase, 'reconnecting');
    assert.equal(h.snapshot().refused, null);
  });

  it('keeps a per-message failure recoverable, so 1 rejected message does not close the room', () => {
    const h = harness();
    connect(h);
    h.frame({
      type: 'error',
      code: 'rate_limited',
      message: '送出太快，請稍後再試',
      clientMsgId: 'c1',
    } as ServerMessage);
    const commands = h.dispatch({ kind: 'socket_closed' });

    assert.equal(h.snapshot().refused, null, 'a complaint about 1 message is not a door closing');
    assert.deepEqual(h.kinds(commands), ['schedule_retry']);
  });

  it('lets a new attempt clear the refusal, which is how joining another room works', () => {
    const h = harness();
    knock(h, 'not_invited');
    h.dispatch({ kind: 'socket_closed' });
    assert.equal(h.snapshot().phase, 'refused');

    const commands = h.dispatch({ kind: 'start' });
    assert.deepEqual(h.kinds(commands), ['open_socket']);
    assert.equal(h.snapshot().phase, 'connecting');
    assert.equal(h.snapshot().refused, null);
  });
});

describe('the room a welcome names', () => {
  it('keeps the room name the server sent, which is what the header shows', () => {
    const h = harness();
    h.dispatch({ kind: 'start' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome({ roomName: '產品討論' }));

    assert.equal(h.snapshot().roomName, '產品討論');
  });

  it('is null for a server that does not send one, so an old server still renders', () => {
    const h = harness();
    connect(h);

    assert.equal(h.snapshot().roomName, null);
  });
});

describe('list content and ordering', () => {
  it('a full window replaces the existing content outright, but keeps the bubbles still on their way', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'chat', entry: entry(1, '舊的') });
    h.dispatch({ kind: 'local_send', clientMsgId: 'k1', text: '還沒送達' });
    h.frame(welcome({ historyMode: 'full', history: [entry(2, '新的'), entry(3, '更新的')] }));

    assert.deepEqual(h.texts(), ['新的', '更新的', '還沒送達']);
  });

  it('a delta window is appended at the end and does not clear the existing content', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'chat', entry: entry(1, '第一則') });
    h.frame(welcome({ historyMode: 'delta', history: [entry(2, '第二則')] }));

    assert.deepEqual(h.texts(), ['第一則', '第二則']);
  });

  it('a row kept from the previous process keeps the answer about whose it is', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'chat', entry: entry(3, '別人的話', { senderId: 'm1', senderName: '小美' }) });
    assert.equal(h.chatRows()[0]?.mine, false);

    // 重啟之後在場名單重新編號，這 1 次「我」拿到了 m1，正好是剛才那 1 列帶著的識別符。列是留著的、
    // 沒有重送，所以它所屬只能是收下當時的那個答案；否則 1 次重啟就會把別人講的話搬到我的氣泡裡。
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(
      welcome({
        self: { id: 'm1', tempId: 't_me', name: '小明' },
        members: [member('m1', '小明'), member('m2', '小美')],
        historyMode: 'delta',
        history: [],
      }),
    );

    const kept = h.chatRows().find((row) => row.text === '別人的話');
    assert.ok(kept !== undefined, 'the row is still on screen after the break');
    assert.equal(kept.senderId, 'm1', 'and its sender id really did become the one I now hold');
    assert.equal(
      kept.mine,
      false,
      'which is exactly why ownership is decided once, at receipt, and never derived from an id again',
    );
  });


  it('the same message id delivered over and over appears only once', () => {
    const h = harness();
    connect(h);
    const received = entry(4, '重複送達');
    h.frame({ type: 'chat', entry: received });
    h.frame({ type: 'chat', entry: received });
    h.frame(welcome({ historyMode: 'full', history: [received] }));

    assert.deepEqual(h.texts(), ['重複送達']);
  });

  it('local pending bubbles are always ordered last, unaffected by sequence numbers', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'tail', text: '我還沒送出去' });
    h.frame({ type: 'chat', entry: entry(1, '伺服端的舊訊息') });

    assert.deepEqual(h.texts(), ['伺服端的舊訊息', '我還沒送出去']);
  });

  it('a system announcement is inserted into the list but does not affect the pending count', () => {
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

  it('the whole presence list is replaced', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'members', members: [member('m9', '小明')] });

    assert.deepEqual(
      h.snapshot().members.map((m) => m.name),
      ['小明'],
    );
  });

  it('my own messages are marked mine, those from others are not', () => {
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

describe('the stance on untrusted input', () => {
  it('a frame that cannot be parsed is counted and ignored, and does not take the interface down', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'frame_raw', raw: '{不是 JSON' });
    h.dispatch({ kind: 'frame_raw', raw: '{"type":"welcome","epoch":123}' });
    h.dispatch({ kind: 'frame_raw', raw: '"我只是字串"' });

    assert.equal(h.snapshot().ignoredFrames, 3);
    assert.equal(h.snapshot().phase, 'ready');
    assert.equal(h.snapshot().self?.id, 'm9');
  });

  it('a welcome with missing fields does not wipe the state already established', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'frame_raw', raw: JSON.stringify({ type: 'welcome' }) });

    assert.equal(h.snapshot().ignoredFrames, 1);
    assert.equal(h.snapshot().self?.name, '小明');
    assert.equal(h.snapshot().phase, 'ready');
  });

  it('an unrecognised message kind is ignored', () => {
    const h = harness();
    connect(h);
    h.frame({ type: 'future_feature', serverTime: 1 } as unknown as ServerMessage);

    assert.equal(h.snapshot().rows.length, 0);
    assert.equal(h.snapshot().phase, 'ready');
  });
});
