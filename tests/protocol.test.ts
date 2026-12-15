import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_RAW_MESSAGE_LENGTH,
  NAME_MAX_LENGTH,
  REJECT_LABEL,
  ROOM_NAME_MAX_LENGTH,
  TEXT_MAX_LENGTH,
  composeEntryId,
  epochOf,
  isSameEpoch,
  seqOf,
  splitEntryId,
} from '../shared/protocol.ts';
import {
  countChars,
  normalizeName,
  normalizeText,
  parseClientMessage,
  parseRoomName,
} from '../shared/validate.ts';
import type { ClientMessage, HelloMessage } from '../shared/protocol.ts';
import type { ParseOutcome } from '../shared/validate.ts';

const CP = {
  NUL: String.fromCodePoint(0x00),
  BEL: String.fromCodePoint(0x07),
  ESC: String.fromCodePoint(0x1b),
  TAB: String.fromCodePoint(0x09),
  LF: String.fromCodePoint(0x0a),
  CR: String.fromCodePoint(0x0d),
  DEL: String.fromCodePoint(0x7f),
  NEL: String.fromCodePoint(0x85),
  ZWSP: String.fromCodePoint(0x200b),
  ZWJ: String.fromCodePoint(0x200d),
  LRM: String.fromCodePoint(0x200e),
  RLO: String.fromCodePoint(0x202e),
  BOM: String.fromCodePoint(0xfeff),
};

function codeOf(raw: string): string {
  const outcome = parseClientMessage(raw);
  return outcome.ok ? 'ok' : outcome.failure.code;
}

function failureOf(raw: string): Extract<ParseOutcome, { ok: false }> {
  const outcome = parseClientMessage(raw);
  if (outcome.ok) {
    assert.fail(`expected a rejection, it parsed: ${raw.slice(0, 60)}`);
  }
  return outcome;
}

function messageOf(raw: string): ClientMessage {
  const outcome = parseClientMessage(raw);
  if (!outcome.ok) {
    assert.fail(`expected it to parse, it was rejected (${outcome.failure.code})`);
  }
  return outcome.message;
}

function helloOf(raw: string): HelloMessage {
  const message = messageOf(raw);
  if (message.type !== 'hello') {
    assert.fail('expected a hello message');
  }
  return message;
}

function chatFrame(text: string, clientMsgId = 'c1'): string {
  return JSON.stringify({ type: 'chat', clientMsgId, text });
}

function helloFrame(name: string, tempId = 't_1'): string {
  return JSON.stringify({ type: 'hello', tempId, name });
}

describe('layering invariant', () => {
  it('the transport layer ceiling must stay above the protocol layer worst case, or the distinct error categories can never fire', () => {
    const worstCaseRaw = chatFrame('"'.repeat(TEXT_MAX_LENGTH)).length;
    assert.ok(
      worstCaseRaw < MAX_RAW_MESSAGE_LENGTH,
      `協議層可達 ${worstCaseRaw}，卻被傳輸層 ${MAX_RAW_MESSAGE_LENGTH} 先擋下`,
    );
  });

  it('over-long text answers text_too_long and must not be shadowed into invalid_json', () => {
    assert.equal(codeOf(chatFrame('a'.repeat(5000))), 'text_too_long');
  });

  it('an oversized frame answers payload_too_large, distinct from a parse failure', () => {
    assert.equal(codeOf(chatFrame('a'.repeat(MAX_RAW_MESSAGE_LENGTH))), 'payload_too_large');
  });
});

describe('happy path', () => {
  it('accepts a basic hello', () => {
    assert.equal(codeOf(helloFrame('小明')), 'ok');
  });

  it('accepts a hello that carries a cursor', () => {
    const raw = JSON.stringify({
      type: 'hello',
      tempId: 't_1',
      name: '小明',
      knownEpoch: 'ab12CD34',
      knownSeq: 7,
    });
    assert.deepEqual(helloOf(raw), {
      type: 'hello',
      tempId: 't_1',
      name: '小明',
      knownEpoch: 'ab12CD34',
      knownSeq: 7,
    });
  });

  it('an invalid cursor format degrades to a full snapshot instead of rejecting the whole hello', () => {
    const broken = helloOf(
      JSON.stringify({ type: 'hello', tempId: 't_1', name: '小明', knownEpoch: 'bad!' }),
    );
    assert.equal(broken.knownEpoch, undefined);
    assert.equal(broken.knownSeq, undefined);
  });

  it('when only knownSeq is present without knownEpoch both are dropped, to avoid misjudging new against old', () => {
    const half = helloOf(
      JSON.stringify({ type: 'hello', tempId: 't_1', name: '小明', knownSeq: 7 }),
    );
    assert.equal(half.knownSeq, undefined);
  });

  it('accepts a message exactly at the length limit', () => {
    assert.equal(codeOf(chatFrame('a'.repeat(TEXT_MAX_LENGTH))), 'ok');
  });
});

describe('reject path', () => {
  it('1 code point over the limit is rejected', () => {
    assert.equal(codeOf(chatFrame('a'.repeat(TEXT_MAX_LENGTH + 1))), 'text_too_long');
  });

  it('whitespace only and an empty string both count as an empty message', () => {
    assert.equal(codeOf(chatFrame(`   ${CP.LF}  `)), 'invalid_text');
    assert.equal(codeOf(chatFrame('')), 'invalid_text');
  });

  it('a missing required field and a type mismatch are both rejected', () => {
    assert.equal(codeOf('{"type":"chat","text":"hi"}'), 'invalid_type');
    assert.equal(codeOf('{"type":"chat","clientMsgId":"c1"}'), 'invalid_text');
    assert.equal(codeOf('{"type":"chat","clientMsgId":"c1","text":{"a":1}}'), 'invalid_text');
  });

  it('an unknown or a missing type is rejected', () => {
    assert.equal(codeOf('{"type":"exploit"}'), 'invalid_type');
    assert.equal(codeOf('{"text":"hi"}'), 'invalid_type');
  });

  it('JSON that is not an object is always rejected', () => {
    for (const raw of ['{"type":', 'null', '[1,2]', '42', '"hello"', '']) {
      assert.equal(codeOf(raw), 'invalid_json', `輸入 ${raw} 應被視為壞框架`);
    }
  });

  it('tempId is restricted to a safe character set, so paths and control characters cannot get in', () => {
    assert.equal(codeOf(helloFrame('小明', '../../etc')), 'invalid_temp_id');
    assert.equal(codeOf(helloFrame('小明', 't'.repeat(65))), 'invalid_temp_id');
    assert.equal(codeOf(helloFrame('小明', 'has space')), 'invalid_temp_id');
  });

  it('a name that is empty after filtering is rejected, not silently replaced by a default name', () => {
    assert.equal(codeOf(helloFrame(CP.ZWSP + CP.ZWJ)), 'invalid_name');
    assert.equal(codeOf(helloFrame(CP.BEL + CP.ESC)), 'invalid_name');
    assert.equal(codeOf('{"type":"hello","tempId":"t_1","name":42}'), 'invalid_name');
  });

  it('the sentAt of ping must be a finite number', () => {
    assert.equal(codeOf('{"type":"ping","sentAt":"x"}'), 'invalid_type');
    assert.equal(codeOf('{"type":"ping","sentAt":1e999}'), 'invalid_type');
    assert.equal(codeOf('{"type":"ping"}'), 'invalid_type');
  });
});

describe('rejections carry clientMsgId back', () => {
  it('over-long text echoes clientMsgId back, so the client can mark that bubble as failed', () => {
    assert.equal(failureOf(chatFrame('a'.repeat(5000), 'cX')).failure.clientMsgId, 'cX');
  });

  it('every reject code has a label that can be displayed as it is', () => {
    for (const [code, label] of Object.entries(REJECT_LABEL)) {
      assert.ok(label.length > 0, `${code} 缺少文案`);
    }
  });
});

describe('prototype pollution', () => {
  it('special fields neither pollute the prototype nor get into the parsed result', () => {
    parseClientMessage(
      '{"__proto__":{"polluted":true},"type":"chat","clientMsgId":"c1","text":"hi"}',
    );
    parseClientMessage(
      '{"constructor":{"prototype":{"polluted2":true}},"type":"hello","tempId":"t_1","name":"小明"}',
    );
    assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
    assert.equal(Object.hasOwn(Object.prototype, 'polluted2'), false);
    assert.deepEqual(Object.keys(messageOf(chatFrame('hi'))).sort(), [
      'clientMsgId',
      'text',
      'type',
    ]);
  });
});

describe('name normalisation', () => {
  it('collapses runs of whitespace and trims both ends', () => {
    assert.equal(normalizeName('  張   三  '), '張 三');
  });

  it('removes ESC, so a name cannot pollute the terminal output of the server', () => {
    assert.equal(normalizeName(`x${CP.ESC}[31mred`), 'x[31mred');
  });

  it('removes DEL, C1, BOM and directional overrides', () => {
    assert.equal(normalizeName(`a${CP.DEL}b`), 'ab');
    assert.equal(normalizeName(`x${CP.NEL}y`), 'xy');
    assert.equal(normalizeName(`${CP.BOM}小明`), '小明');
    assert.equal(normalizeName(`${CP.LRM}${CP.RLO}`), '');
  });

  it('truncates by code point, so an emoji is never cut in half', () => {
    assert.equal(countChars(normalizeName('名'.repeat(60))), NAME_MAX_LENGTH);
    assert.ok(normalizeName(`ab${'👋'.repeat(20)}`).endsWith('👋'));
  });
});

describe('room names are refused, never shortened', () => {
  it('accepts a name inside the limit and trims the edges', () => {
    assert.deepEqual(parseRoomName('  產品討論  '), { ok: true, value: '產品討論' });
  });

  it('accepts exactly the limit and refuses 1 code point past it', () => {
    assert.equal(parseRoomName('名'.repeat(ROOM_NAME_MAX_LENGTH)).ok, true);
    assert.deepEqual(parseRoomName('名'.repeat(ROOM_NAME_MAX_LENGTH + 1)), { ok: false, reason: 'invalid_request' });
  });

  it('refuses the too-long name instead of handing back a shortened one', () => {
    const long = '名字'.repeat(30);
    const outcome = parseRoomName(long);
    assert.equal(outcome.ok, false, 'a silent cut would leave the owner looking for a room under a name they never typed');
  });

  it('refuses a name that is only whitespace or only invisible marks', () => {
    assert.deepEqual(parseRoomName('   '), { ok: false, reason: 'invalid_request' });
    assert.deepEqual(parseRoomName('\u200b\u200e'), { ok: false, reason: 'invalid_request' });
  });

  it('never lets a terminal escape reach the stored name, the same rule member names use', () => {
    const outcome = parseRoomName(`房間\u001b]0;pwned\u0007`);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.ok && outcome.value.includes('\u001b'), false, 'the escape byte survived into the name');
    assert.equal(outcome.ok && outcome.value.includes('\u0007'), false, 'the bell survived into the name');

    assert.deepEqual(parseRoomName('\u0001\u0002'), { ok: false, reason: 'invalid_request' }, 'nothing left to name it with');
  });

  it('collapses runs of spaces to 1, so 2 names that differ only in spacing are the same name', () => {
    assert.deepEqual(parseRoomName('大型  會議   室'), { ok: true, value: '大型 會議 室' });
  });
});

describe('message content normalisation', () => {
  it('keeps newlines and tabs so that multi-line content is not distorted', () => {
    assert.equal(normalizeText(`第一行${CP.LF}第二行`), `第一行${CP.LF}第二行`);
    assert.equal(normalizeText(`a${CP.TAB}b`), `a${CP.TAB}b`);
  });

  it('normalises CRLF and CR into LF', () => {
    assert.equal(normalizeText(`a${CP.CR}${CP.LF}b${CP.CR}c`), `a${CP.LF}b${CP.LF}c`);
  });

  it('removes NUL, zero-width characters, directional overrides and C1', () => {
    assert.equal(normalizeText(`a${CP.NUL}b`), 'ab');
    assert.equal(normalizeText(`a${CP.ZWJ}b`), 'ab');
    assert.equal(normalizeText(`abc${CP.RLO}def`), 'abcdef');
    assert.equal(normalizeText(`x${CP.NEL}y`), 'xy');
  });

  it('trims leading and trailing whitespace', () => {
    assert.equal(normalizeText(`${CP.LF}${CP.LF}  hi  ${CP.LF}`), 'hi');
  });
});

describe('message id encoding', () => {
  it('recovers the epoch and the sequence number', () => {
    const id = composeEntryId('ab12CD34', 42);
    assert.deepEqual(splitEntryId(id), { epoch: 'ab12CD34', seq: 42 });
    assert.equal(seqOf(id), 42);
    assert.equal(epochOf(id), 'ab12CD34');
  });

  it('a server that changed epoch is recognisable, and a full redraw is decided from that', () => {
    assert.equal(isSameEpoch(composeEntryId('aaaa1111', 5), composeEntryId('aaaa1111', 9)), true);
    assert.equal(isSameEpoch(composeEntryId('aaaa1111', 5), composeEntryId('bbbb2222', 1)), false);
  });

  it('an invalid id returns null and -1 instead of throwing an exception', () => {
    assert.equal(splitEntryId('no-separator'), null);
    assert.equal(splitEntryId('ab12CD34.x'), null);
    assert.equal(splitEntryId('ab12CD34.-3'), null);
    assert.equal(seqOf('garbage'), -1);
    assert.equal(epochOf('garbage'), null);
  });
});
