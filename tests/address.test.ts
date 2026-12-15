import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADDRESS_MAX_LENGTH } from '../shared/protocol';
import { normalizeAddress, parseAddress, parseVerifyConfirm, parseVerifyRequest } from '../shared/validate';

describe('地址的正規化與驗證', () => {
  it('去首尾空白並轉小寫', () => {
    assert.equal(normalizeAddress('  ReadEr@Mail-Corp.COM  '), 'reader@mail-corp.com');
    assert.equal(parseAddress('  ReadEr@Mail-Corp.COM  '), 'reader@mail-corp.com');
  });

  it('點號與 + 後綴保留，不被當成同一個信箱', () => {
    const first = parseAddress('a.b@corp.com');
    const second = parseAddress('ab@corp.com');
    const tagged = parseAddress('a+b@corp.com');
    assert.equal(first, 'a.b@corp.com');
    assert.equal(second, 'ab@corp.com');
    assert.equal(tagged, 'a+b@corp.com');
    assert.notEqual(first, second);
  });

  it('缺 @、多個 @、空白與無點域名都拒絕', () => {
    for (const value of ['plain', 'a@b@c.com', 'a b@c.com', 'a@localhost', '@c.com', 'a@', 'a@b.', 'a@.com']) {
      assert.equal(parseAddress(value), null, `${value} 應該被拒收`);
    }
  });

  it('控制字元與零寬字元是拒收而不是刪除', () => {
    assert.equal(parseAddress('a\u0007@corp.com'), null);
    assert.equal(parseAddress('a\u200b@corp.com'), null);
    assert.equal(parseAddress('a\u202e@corp.com'), null);
  });

  it('超過長度上限就拒收', () => {
    const long = `${'a'.repeat(ADDRESS_MAX_LENGTH)}@corp.com`;
    assert.equal(parseAddress(long), null);
    assert.notEqual(parseAddress(`${'a'.repeat(60)}@corp.com`), null);
  });

  it('非字串與空字串一律 null', () => {
    for (const value of [null, undefined, 42, {}, [], true]) {
      assert.equal(parseAddress(value), null);
    }
  });
});

describe('驗證端點的請求解析', () => {
  it('申請請求接受合法地址並忽略多餘欄位', () => {
    const parsed = parseVerifyRequest('{"address":"A@Corp.com","debug":true}');
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.value, { address: 'a@corp.com' });
    }
  });

  it('申請請求對壞 JSON、陣列與壞地址給同一個形狀錯誤', () => {
    for (const raw of ['not json', '[1,2]', '{"address":"plain"}', '{}', '{"address":7}', '{"address":""}']) {
      const parsed = parseVerifyRequest(raw);
      assert.equal(parsed.ok, false, `${raw} 應該被拒`);
      if (!parsed.ok) {
        assert.equal(parsed.reason, 'invalid_request');
      }
    }
  });

  it('確認請求要求 6 位數字驗證碼', () => {
    for (const raw of ['{"address":"a@corp.com","code":"12345"}', '{"address":"a@corp.com","code":"1234567"}', '{"address":"a@corp.com","code":"abc123"}', '{"address":"a@corp.com"}']) {
      const parsed = parseVerifyConfirm(raw);
      assert.equal(parsed.ok, false, `${raw} 應該被拒`);
    }
    const good = parseVerifyConfirm('{"address":"a@Corp.com","code":"421376"}');
    assert.equal(good.ok, true);
    if (good.ok) {
      assert.deepEqual(good.value, { address: 'a@corp.com', code: '421376' });
    }
  });

  it('解析結果是全新的物件，未知欄位不會透傳', () => {
    const parsed = parseVerifyConfirm('{"address":"a@corp.com","code":"123456","__proto__":{"polluted":true}}');
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.value, '__proto__'), false);
      assert.deepEqual(Object.keys(parsed.value).sort(), ['address', 'code']);
    }
  });
});
