import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { composeEntryId } from '../shared/protocol.ts';
import type { ChatEntry, Member, ServerMessage } from '../shared/protocol.ts';
import { createMachine } from '../src/lib/socket-machine.ts';
import type { MachineCommand, MachineEvent } from '../src/lib/socket-machine.ts';

const EPOCH = 'ab12CD34';
const START = 1_700_000_000_000;

/**
 * Drives the connection state machine directly. The browser lane found a message arriving twice after
 * a server restart, and the question - did the client send it twice, or did the server store it twice -
 * has an exact answer at this layer and only a probabilistic one up there.
 */
function harness() {
  const machine = createMachine({
    credentials: { tempId: 't_me', name: '小明' },
    now: () => START,
    random: () => 0,
  });
  const sent: string[] = [];

  function dispatch(event: MachineEvent): MachineCommand[] {
    const commands = machine.dispatch(event);
    for (const command of commands) {
      if (command.kind === 'send') {
        sent.push(command.payload);
      }
    }
    return commands;
  }

  return {
    sent,
    dispatch,
    frame: (message: ServerMessage) => dispatch({ kind: 'frame', frame: message }),
    texts: () => machine.snapshot().rows.map((row) => row.text),
    lastHello: () =>
      JSON.parse([...sent].reverse().find((raw) => raw.includes('"hello"')) ?? '{}') as Record<string, unknown>,
    chatSends: () =>
      sent
        .map((raw) => JSON.parse(raw) as { type?: string; clientMsgId?: string })
        .filter((payload) => payload.type === 'chat')
        .map((payload) => payload.clientMsgId ?? ''),
  };
}

function member(id: string, name: string): Member {
  return { id, name, joinedAt: START };
}

function entry(seq: number, text: string, extra: Partial<ChatEntry> = {}): ChatEntry {
  return {
    id: composeEntryId(EPOCH, seq),
    senderId: 'm9',
    senderName: '小明',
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

/** What the server sends back to the sender: the stored entry, carrying the client's own id. */
function receipt(seq: number, text: string, clientMsgId: string): ServerMessage {
  return { type: 'chat', entry: entry(seq, text, { clientMsgId }) };
}

describe('what a restart does to a message that was already acknowledged', () => {
  it('does not send it a 2nd time once the receipt landed', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'k1', text: '那一句' });
    h.frame(receipt(3, '那一句', 'k1'));

    assert.deepEqual(h.chatSends(), ['k1']);

    h.frame({ type: 'error', code: 'server_closing', message: '伺服器即將關閉' });
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome({ historyMode: 'delta', history: [] }));

    assert.deepEqual(
      h.chatSends(),
      ['k1'],
      'a receipt that has landed closes the matter; sending it again puts a 2nd copy of 1 sentence in the room',
    );
    assert.deepEqual(h.texts(), ['那一句']);
  });

  it('does send it again while no receipt has landed, because nothing may vanish quietly', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'k1', text: '那一句' });
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });
    h.frame(welcome({ historyMode: 'delta', history: [] }));

    assert.deepEqual(h.chatSends(), ['k1', 'k1']);
  });

  it('still carries the cursor on the hello that follows, so the gap stays a gap', () => {
    const h = harness();
    connect(h);
    h.dispatch({ kind: 'local_send', clientMsgId: 'k1', text: '那一句' });
    h.frame(receipt(3, '那一句', 'k1'));
    h.dispatch({ kind: 'socket_closed' });
    h.dispatch({ kind: 'socket_open' });

    assert.equal(h.lastHello()['knownEpoch'], EPOCH);
    assert.equal(h.lastHello()['knownSeq'], 3);
  });
});
