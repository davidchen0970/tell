import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  confirmEvent,
  loginEvent,
  parseJson,
  passwordStoredEvent,
  requestEvent,
  sessionEvent,
  signOutEvent,
} from '../src/lib/verification-transport';

const ADDRESS = 'you@example.com';

describe('verification transport mapping', () => {
  it('a request that returned 202 with an empty body is accepted, whatever the address was before', () => {
    assert.deepEqual(requestEvent({ status: 202, body: null }), { kind: 'requested' });
  });

  it('the 429 body carries how long to wait, and that number is used rather than guessed', () => {
    assert.deepEqual(
      requestEvent({ status: 429, body: { reason: 'rate_limited', retryAfterMs: 59_932 } }),
      { kind: 'limited', retryAfterMs: 59_932 },
    );
  });

  it('a limit answer without a usable number still ends, using the fallback window', () => {
    assert.deepEqual(requestEvent({ status: 429, body: null }), { kind: 'limited', retryAfterMs: 60_000 });
    assert.deepEqual(
      requestEvent({ status: 429, body: { reason: 'rate_limited', retryAfterMs: -5 } }),
      { kind: 'limited', retryAfterMs: 60_000 },
    );
  });

  it('400 for a malformed address and 403 for a refused origin stay different notices only if the server said so', () => {
    assert.deepEqual(
      requestEvent({ status: 400, body: { reason: 'invalid_request' } }),
      { kind: 'rejected', notice: 'invalid_request' },
    );
    assert.deepEqual(
      requestEvent({ status: 403, body: { verified: false, reason: 'invalid_request' } }),
      { kind: 'rejected', notice: 'invalid_request' },
    );
  });

  it('a reason the panel has no wording for becomes the generic refusal, never a made up notice', () => {
    assert.deepEqual(
      requestEvent({ status: 500, body: { reason: 'database_exploded' } }),
      { kind: 'rejected', notice: 'invalid_request' },
    );
    assert.deepEqual(
      confirmEvent(ADDRESS, { status: 403, body: 'not json' as unknown }),
      { kind: 'rejected', notice: 'invalid_request' },
    );
  });

  it('a confirmed code reports the address that was typed, because the answer body only says verified', () => {
    assert.deepEqual(confirmEvent(ADDRESS, { status: 200, body: { verified: true } }), {
      kind: 'confirmed',
      address: ADDRESS,
    });
  });

  it('a spent code answers 403 with invalid_code, and that is the 1 notice that says try another code', () => {
    assert.deepEqual(
      confirmEvent(ADDRESS, { status: 403, body: { verified: false, reason: 'invalid_code' } }),
      { kind: 'rejected', notice: 'invalid_code' },
    );
  });

  it('signing out answers 204 with no body, and anything else is a refusal', () => {
    assert.deepEqual(signOutEvent({ status: 204, body: null }), { kind: 'session', verified: false });
    assert.deepEqual(signOutEvent({ status: 403, body: { reason: 'invalid_request' } }), {
      kind: 'rejected',
      notice: 'invalid_request',
    });
  });

  it('the session answer is read from the boolean, not from the status code alone', () => {
    assert.deepEqual(sessionEvent({ status: 200, body: { verified: true, passwordSet: true, role: 'admin' } }), {
      kind: 'session',
      verified: true,
      passwordSet: true,
      role: 'admin',
    });
    assert.deepEqual(sessionEvent({ status: 200, body: { verified: true } }), {
      kind: 'session',
      verified: true,
      passwordSet: false,
      role: 'member',
    });
    assert.deepEqual(sessionEvent({ status: 200, body: { verified: false } }), {
      kind: 'session',
      verified: false,
    });
    assert.deepEqual(sessionEvent({ status: 500, body: { verified: true } }), {
      kind: 'session',
      verified: false,
    });
  });

  it('a login answer keeps the role the server named and drops anything it did not name', () => {
    assert.deepEqual(loginEvent({ status: 200, body: { verified: true, passwordSet: true, role: 'admin' } }), {
      kind: 'logged_in',
      passwordSet: true,
      role: 'admin',
    });
    assert.deepEqual(loginEvent({ status: 200, body: { verified: true, passwordSet: true, role: 'root' } }), {
      kind: 'logged_in',
      passwordSet: true,
      role: 'member',
    });
  });

  it('a login that hit the guess budget waits, exactly like a rate limited code request', () => {
    assert.deepEqual(
      loginEvent({ status: 429, body: { verified: false, reason: 'rate_limited', retryAfterMs: 899_276 } }),
      { kind: 'limited', retryAfterMs: 899_276 },
    );
  });

  it('a stored password is reported from the answer, not assumed from the attempt', () => {
    assert.deepEqual(passwordStoredEvent({ status: 200, body: { verified: true, passwordSet: true } }), {
      kind: 'password_stored',
      passwordSet: true,
    });
    assert.deepEqual(passwordStoredEvent({ status: 400, body: { verified: false, reason: 'weak_password' } }), {
      kind: 'rejected',
      notice: 'weak_password',
    });
    assert.deepEqual(passwordStoredEvent({ status: 403, body: { verified: false, reason: 'forbidden' } }), {
      kind: 'rejected',
      notice: 'forbidden',
    });
  });

  it('a body that is not JSON reads as no body, because the server sends 202 and 204 empty', () => {
    assert.equal(parseJson(''), null);
    assert.equal(parseJson('<html>gateway noise</html>'), null);
    assert.deepEqual(parseJson('{"a":1}'), { a: 1 });
  });
});
