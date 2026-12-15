import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADDRESS_MAX_LENGTH } from '../shared/protocol';
import { normalizeAddress, parseAddress, parseVerifyConfirm, parseVerifyRequest } from '../shared/validate';

describe('address normalisation and validation', () => {
  it('trims leading and trailing whitespace and lowercases', () => {
    assert.equal(normalizeAddress('  ReadEr@Mail-Corp.COM  '), 'reader@mail-corp.com');
    assert.equal(parseAddress('  ReadEr@Mail-Corp.COM  '), 'reader@mail-corp.com');
  });

  it('dots and the + suffix are preserved, so they are not taken for the same mailbox', () => {
    const first = parseAddress('a.b@corp.com');
    const second = parseAddress('ab@corp.com');
    const tagged = parseAddress('a+b@corp.com');
    assert.equal(first, 'a.b@corp.com');
    assert.equal(second, 'ab@corp.com');
    assert.equal(tagged, 'a+b@corp.com');
    assert.notEqual(first, second);
  });

  it('a missing @, multiple @ signs, whitespace and a domain without a dot are all rejected', () => {
    for (const value of ['plain', 'a@b@c.com', 'a b@c.com', 'a@localhost', '@c.com', 'a@', 'a@b.', 'a@.com']) {
      assert.equal(parseAddress(value), null, `${value} 應該被拒收`);
    }
  });

  it('control characters and zero-width characters are rejected rather than stripped out', () => {
    assert.equal(parseAddress('a\u0007@corp.com'), null);
    assert.equal(parseAddress('a\u200b@corp.com'), null);
    assert.equal(parseAddress('a\u202e@corp.com'), null);
  });

  it('anything over the length ceiling is rejected', () => {
    const long = `${'a'.repeat(ADDRESS_MAX_LENGTH)}@corp.com`;
    assert.equal(parseAddress(long), null);
    assert.notEqual(parseAddress(`${'a'.repeat(60)}@corp.com`), null);
  });

  it('non-strings and the empty string all give null', () => {
    for (const value of [null, undefined, 42, {}, [], true]) {
      assert.equal(parseAddress(value), null);
    }
  });
});

describe('request parsing for the verification endpoints', () => {
  it('a request accepts a valid address and ignores extra fields', () => {
    const parsed = parseVerifyRequest('{"address":"A@Corp.com","debug":true}');
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.value, { address: 'a@corp.com' });
    }
  });

  it('a request gives broken JSON, an array and a bad address the same shape error', () => {
    for (const raw of ['not json', '[1,2]', '{"address":"plain"}', '{}', '{"address":7}', '{"address":""}']) {
      const parsed = parseVerifyRequest(raw);
      assert.equal(parsed.ok, false, `${raw} 應該被拒`);
      if (!parsed.ok) {
        assert.equal(parsed.reason, 'invalid_request');
      }
    }
  });

  it('a confirm request requires a verification code of 6 digits', () => {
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

  it('the parse result is a brand new object, and unknown fields are not passed through', () => {
    const parsed = parseVerifyConfirm('{"address":"a@corp.com","code":"123456","__proto__":{"polluted":true}}');
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.value, '__proto__'), false);
      assert.deepEqual(Object.keys(parsed.value).sort(), ['address', 'code']);
    }
  });
});
