import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAddress, parsePassword } from '../../shared/validate.ts';
import {
  passphraseFor,
  person,
  proxyPerson,
  runTag,
  SEED_PASSWORD,
  storePerson,
  uniqueText,
  witnessPerson,
  WRONG_PASSPHRASE,
} from './fixtures.ts';

describe('the end-to-end fixtures are data the server can accept', () => {
  it('hands out an address the real validator accepts, because a rejected seed is a mysterious red suite', () => {
    for (const role of ['chief', 'apiOwner', 'readerE2e', 'nameOwner']) {
      const address = person(role);
      assert.notEqual(parseAddress(address), null, `${address} is not a usable mailbox address`);
      assert.equal(address, address.toLowerCase(), 'the server normalizes before it logs, and the suites search the log');
    }
  });

  it('gives the same role the same person, so a suite can come back to the account it created', () => {
    assert.equal(person('devices'), person('devices'));
    assert.notEqual(person('devices'), person('peer'));
  });

  it('keeps a person apart from another run of the same suite', () => {
    assert.ok(person('devices').includes(runTag()), 'a shared development database must not see 2 runs collide');
  });

  it('mints passphrases that pass the policy, so no suite fails on its own fixture', () => {
    for (const role of ['chief', 'changeFirst', 'witness', 'roomApi']) {
      assert.equal(parsePassword(passphraseFor(role)).ok, true, `${role}'s passphrase is refused by the server`);
    }
    assert.equal(parsePassword(SEED_PASSWORD).ok, true);
    assert.equal(parsePassword(WRONG_PASSPHRASE).ok, true,
      'the wrong passphrase has to be a real passphrase, or a refused login proves nothing');
  });

  it('seeds the store people through the same names the suites read back', () => {
    assert.equal(storePerson(0), 'seed0@e2e.test');
    assert.equal(witnessPerson(3), 'witness3@e2e.test');
    assert.equal(proxyPerson('ab12'), 'proxy.ab12@e2e.test');
  });

  it('numbers message text so a search finds the one it sent', () => {
    const first = uniqueText('甲到乙');
    const second = uniqueText('甲到乙');

    assert.notEqual(first, second);
    assert.ok(first.startsWith('甲到乙.'), 'the label stays readable when a case fails');
  });
});
