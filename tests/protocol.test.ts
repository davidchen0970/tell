import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_RAW_MESSAGE_LENGTH,
  NAME_MAX_LENGTH,
  REJECT_LABEL,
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
    assert.fail(`預期被拒收，卻通過：${raw.slice(0, 60)}`);
  }
  return outcome;
}

function messageOf(raw: string): ClientMessage {
  const outcome = parseClientMessage(raw);
  if (!outcome.ok) {
    assert.fail(`預期通過解析，卻被拒收（${outcome.failure.code}）`);
  }
  return outcome.message;
}

function helloOf(raw: string): HelloMessage {
  const message = messageOf(raw);
  if (message.type !== 'hello') {
    assert.fail('預期是 hello 訊息');
  }
  return message;
}

function chatFrame(text: string, clientMsgId = 'c1'): string {
  return JSON.stringify({ type: 'chat', clientMsgId, text });
}

function helloFrame(name: string, tempId = 't_1'): string {
  return JSON.stringify({ type: 'hello', tempId, name });
}

describe('分層不變量', () => {
  it('傳輸層上限必須寬於協議層最壞情況，否則細分錯誤永遠觸發不到', () => {
    const worstCaseRaw = chatFrame('"'.repeat(TEXT_MAX_LENGTH)).length;
    assert.ok(
      worstCaseRaw < MAX_RAW_MESSAGE_LENGTH,
      `協議層可達 ${worstCaseRaw}，卻被傳輸層 ${MAX_RAW_MESSAGE_LENGTH} 先擋下`,
    );
  });

  it('文字過長回 text_too_long，不得被陰影化成 invalid_json', () => {
    assert.equal(codeOf(chatFrame('a'.repeat(5000))), 'text_too_long');
  });

  it('框架過大回 payload_too_large，與解析失敗區分', () => {
    assert.equal(codeOf(chatFrame('a'.repeat(MAX_RAW_MESSAGE_LENGTH))), 'payload_too_large');
  });
});

describe('正常路徑', () => {
  it('接受基本 hello', () => {
    assert.equal(codeOf(helloFrame('小明')), 'ok');
  });

  it('接受帶游標的 hello', () => {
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

  it('游標格式不合法時降級為全量快照，而不是拒絕整個 hello', () => {
    const broken = helloOf(
      JSON.stringify({ type: 'hello', tempId: 't_1', name: '小明', knownEpoch: 'bad!' }),
    );
    assert.equal(broken.knownEpoch, undefined);
    assert.equal(broken.knownSeq, undefined);
  });

  it('只有 knownSeq 沒有 knownEpoch 時一併丟棄，避免誤判新舊', () => {
    const half = helloOf(
      JSON.stringify({ type: 'hello', tempId: 't_1', name: '小明', knownSeq: 7 }),
    );
    assert.equal(half.knownSeq, undefined);
  });

  it('接受恰好在長度上限的訊息', () => {
    assert.equal(codeOf(chatFrame('a'.repeat(TEXT_MAX_LENGTH))), 'ok');
  });
});

describe('拒收路徑', () => {
  it('比上限多 1 字即拒收', () => {
    assert.equal(codeOf(chatFrame('a'.repeat(TEXT_MAX_LENGTH + 1))), 'text_too_long');
  });

  it('純空白與空字串都算空訊息', () => {
    assert.equal(codeOf(chatFrame(`   ${CP.LF}  `)), 'invalid_text');
    assert.equal(codeOf(chatFrame('')), 'invalid_text');
  });

  it('缺必要欄位與型別不符都拒收', () => {
    assert.equal(codeOf('{"type":"chat","text":"hi"}'), 'invalid_type');
    assert.equal(codeOf('{"type":"chat","clientMsgId":"c1"}'), 'invalid_text');
    assert.equal(codeOf('{"type":"chat","clientMsgId":"c1","text":{"a":1}}'), 'invalid_text');
  });

  it('未知或缺失的 type 拒收', () => {
    assert.equal(codeOf('{"type":"exploit"}'), 'invalid_type');
    assert.equal(codeOf('{"text":"hi"}'), 'invalid_type');
  });

  it('非物件的 JSON 一律拒收', () => {
    for (const raw of ['{"type":', 'null', '[1,2]', '42', '"hello"', '']) {
      assert.equal(codeOf(raw), 'invalid_json', `輸入 ${raw} 應被視為壞框架`);
    }
  });

  it('tempId 限制在安全字元集，避免路徑與控制字元混入', () => {
    assert.equal(codeOf(helloFrame('小明', '../../etc')), 'invalid_temp_id');
    assert.equal(codeOf(helloFrame('小明', 't'.repeat(65))), 'invalid_temp_id');
    assert.equal(codeOf(helloFrame('小明', 'has space')), 'invalid_temp_id');
  });

  it('名稱被過濾後為空時拒收，而不是靜默換成預設名', () => {
    assert.equal(codeOf(helloFrame(CP.ZWSP + CP.ZWJ)), 'invalid_name');
    assert.equal(codeOf(helloFrame(CP.BEL + CP.ESC)), 'invalid_name');
    assert.equal(codeOf('{"type":"hello","tempId":"t_1","name":42}'), 'invalid_name');
  });

  it('ping 的 sentAt 必須是有限數字', () => {
    assert.equal(codeOf('{"type":"ping","sentAt":"x"}'), 'invalid_type');
    assert.equal(codeOf('{"type":"ping","sentAt":1e999}'), 'invalid_type');
    assert.equal(codeOf('{"type":"ping"}'), 'invalid_type');
  });
});

describe('拒收時要帶回 clientMsgId', () => {
  it('文字過長帶回 clientMsgId，前端才能標記該則氣泡失敗', () => {
    assert.equal(failureOf(chatFrame('a'.repeat(5000), 'cX')).failure.clientMsgId, 'cX');
  });

  it('每個拒收碼都有可直接顯示的文案', () => {
    for (const [code, label] of Object.entries(REJECT_LABEL)) {
      assert.ok(label.length > 0, `${code} 缺少文案`);
    }
  });
});

describe('原型污染', () => {
  it('特殊欄位不會污染原型，也不會混進解析結果', () => {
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

describe('名稱正規化', () => {
  it('折疊連續空白並修剪首尾', () => {
    assert.equal(normalizeName('  張   三  '), '張 三');
  });

  it('移除 ESC，避免名稱污染伺服器終端輸出', () => {
    assert.equal(normalizeName(`x${CP.ESC}[31mred`), 'x[31mred');
  });

  it('移除 DEL、C1、BOM 與方向覆蓋', () => {
    assert.equal(normalizeName(`a${CP.DEL}b`), 'ab');
    assert.equal(normalizeName(`x${CP.NEL}y`), 'xy');
    assert.equal(normalizeName(`${CP.BOM}小明`), '小明');
    assert.equal(normalizeName(`${CP.LRM}${CP.RLO}`), '');
  });

  it('按碼點截斷，不會把 emoji 切成一半', () => {
    assert.equal(countChars(normalizeName('名'.repeat(60))), NAME_MAX_LENGTH);
    assert.ok(normalizeName(`ab${'👋'.repeat(20)}`).endsWith('👋'));
  });
});

describe('訊息內容正規化', () => {
  it('保留換行與 tab，讓多行內容不失真', () => {
    assert.equal(normalizeText(`第一行${CP.LF}第二行`), `第一行${CP.LF}第二行`);
    assert.equal(normalizeText(`a${CP.TAB}b`), `a${CP.TAB}b`);
  });

  it('CRLF 與 CR 歸一成 LF', () => {
    assert.equal(normalizeText(`a${CP.CR}${CP.LF}b${CP.CR}c`), `a${CP.LF}b${CP.LF}c`);
  });

  it('移除 NUL、零寬字元、方向覆蓋與 C1', () => {
    assert.equal(normalizeText(`a${CP.NUL}b`), 'ab');
    assert.equal(normalizeText(`a${CP.ZWJ}b`), 'ab');
    assert.equal(normalizeText(`abc${CP.RLO}def`), 'abcdef');
    assert.equal(normalizeText(`x${CP.NEL}y`), 'xy');
  });

  it('修剪首尾空白', () => {
    assert.equal(normalizeText(`${CP.LF}${CP.LF}  hi  ${CP.LF}`), 'hi');
  });
});

describe('訊息 id 編碼', () => {
  it('可還原出 epoch 與序號', () => {
    const id = composeEntryId('ab12CD34', 42);
    assert.deepEqual(splitEntryId(id), { epoch: 'ab12CD34', seq: 42 });
    assert.equal(seqOf(id), 42);
    assert.equal(epochOf(id), 'ab12CD34');
  });

  it('伺服器換過 epoch 時可辨識，據此決定全量重繪', () => {
    assert.equal(isSameEpoch(composeEntryId('aaaa1111', 5), composeEntryId('aaaa1111', 9)), true);
    assert.equal(isSameEpoch(composeEntryId('aaaa1111', 5), composeEntryId('bbbb2222', 1)), false);
  });

  it('不合法的 id 回傳 null 與 -1，不拋例外', () => {
    assert.equal(splitEntryId('no-separator'), null);
    assert.equal(splitEntryId('ab12CD34.x'), null);
    assert.equal(splitEntryId('ab12CD34.-3'), null);
    assert.equal(seqOf('garbage'), -1);
    assert.equal(epochOf('garbage'), null);
  });
});
