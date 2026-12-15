import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { VERIFY_CODE_LENGTH } from '../shared/protocol';
import {
  accountSections,
  addressIsUsable,
  canConfirm,
  canLogin,
  canRequest,
  canSetPassword,
  canSignOut,
  mustSetPassword,
  passwordIsAcceptable,
  codeIsComplete,
  createVerificationController,
  initialVerificationState,
} from '../src/lib/verification';
import type { VerificationCommand, VerificationEvent } from '../src/lib/verification';

const GOODOFF = 'Bob@Example.com';

function run(events: VerificationEvent[]): {
  commands: VerificationCommand[];
  state: ReturnType<ReturnType<typeof createVerificationController>['snapshot']>;
} {
  const controller = createVerificationController();
  const commands: VerificationCommand[] = [];
  for (const event of events) {
    commands.push(...controller.dispatch(event));
  }
  return { commands, state: controller.snapshot() };
}

describe('verification panel state machine', () => {
  it('starts unknown, because a reload must not look like a signed out state', () => {
    assert.equal(initialVerificationState.status, 'unknown');
    const { commands } = run([{ kind: 'request_pressed' }]);
    assert.deepEqual(commands, [], 'a press before the session was read still validates first');
  });

  it('reads the session and reports the browser as verified without a code', () => {
    const { state } = run([{ kind: 'session', verified: true }]);
    assert.equal(state.status, 'verified');
    assert.equal(canSignOut(state), true);
  });

  it('refuses an address outside the shared rule before a request leaves the browser', () => {
    const { commands, state } = run([{ kind: 'address_changed', address: 'plain' }, { kind: 'request_pressed' }]);
    assert.deepEqual(commands, []);
    assert.equal(state.notice, 'invalid_address');
    assert.equal(addressIsUsable('plain'), false);
  });

  it('normalizes the address with the 1 rule the server also uses, and sends that value', () => {
    const { commands, state } = run([
      { kind: 'address_changed', address: `  ${GOODOFF}  ` },
      { kind: 'request_pressed' },
    ]);
    assert.deepEqual(commands, [{ kind: 'request', address: 'bob@example.com' }]);
    assert.equal(state.address, 'bob@example.com');
    assert.equal(state.status, 'unknown', 'requesting a code does not change the identity yet');
  });

  it('keeps only digits in the code field and never more than the protocol length', () => {
    const { state } = run([{ kind: 'code_changed', code: '12a4 567890' }]);
    assert.equal(state.code.length, VERIFY_CODE_LENGTH);
    assert.equal(state.code, '124567');
  });

  it('does not send an incomplete code, and says the code is the problem', () => {
    const { commands, state } = run([
      { kind: 'address_changed', address: GOODOFF },
      { kind: 'code_changed', code: '12345' },
      { kind: 'confirm_pressed' },
    ]);
    assert.deepEqual(commands, []);
    assert.equal(state.notice, 'invalid_code');
    assert.equal(codeIsComplete('12345'), false);
  });

  it('a spent or wrong code answered by the server leaves the panel ready to try again', () => {
    const { state } = run([
      { kind: 'address_changed', address: GOODOFF },
      { kind: 'code_changed', code: '123456' },
      { kind: 'confirm_pressed' },
      { kind: 'rejected', notice: 'invalid_code' },
    ]);
    assert.equal(state.status, 'requested');
    assert.equal(state.notice, 'invalid_code');
    assert.equal(canConfirm(state), true, 'the typed code is still there, so trying again needs 1 press');
  });

  it('a rate limit disables requesting until the window passes and schedules its own end', () => {
    const controller = createVerificationController();
    controller.dispatch({ kind: 'address_changed', address: GOODOFF });
    controller.dispatch({ kind: 'request_pressed' });
    controller.dispatch({ kind: 'requested' });
    controller.dispatch({ kind: 'address_changed', address: GOODOFF });
    controller.dispatch({ kind: 'request_pressed' });
    const commands = controller.dispatch({ kind: 'limited', retryAfterMs: 59_932 });
    assert.deepEqual(commands, [{ kind: 'wait', delayMs: 59_932 }]);
    assert.equal(canRequest(controller.snapshot()), false);
    assert.equal(controller.snapshot().notice, 'rate_limited');

    controller.dispatch({ kind: 'limit_expired' });
    assert.equal(controller.snapshot().retryAfterMs, 0);
    assert.equal(controller.snapshot().notice, null, 'an expired window removes its own message');
    assert.equal(canRequest(controller.snapshot()), true);
  });

  it('the limit notice survives typing, because the wait is about the address not the code', () => {
    const { state } = run([
      { kind: 'address_changed', address: GOODOFF },
      { kind: 'limited', retryAfterMs: 30_000 },
      { kind: 'code_changed', code: '123456' },
    ]);
    assert.equal(state.notice, 'rate_limited');
  });

  it('confirming while a request is in flight is refused, so 1 press cannot issue 2 credentials', () => {
    const { commands, state } = run([
      { kind: 'address_changed', address: GOODOFF },
      { kind: 'code_changed', code: '123456' },
      { kind: 'request_pressed' },
      { kind: 'confirm_pressed' },
    ]);
    assert.deepEqual(commands, [{ kind: 'request', address: 'bob@example.com' }]);
    assert.equal(state.busy, 'request');
    assert.equal(canConfirm(state), false);
  });

  it('a transport failure says the network, and never that the code was wrong', () => {
    const { state } = run([
      { kind: 'address_changed', address: GOODOFF },
      { kind: 'code_changed', code: '123456' },
      { kind: 'confirm_pressed' },
      { kind: 'transport_failed' },
    ]);
    assert.equal(state.notice, 'network');
    assert.equal(state.status, 'requested');
    assert.equal(state.busy, 'none');
  });

  it('signing out is only offered while verified and only issues 1 command', () => {
    const anonymous = run([{ kind: 'session', verified: false }, { kind: 'sign_out_pressed' }]);
    assert.deepEqual(anonymous.commands, []);
    const signed = run([
      { kind: 'session', verified: true },
      { kind: 'sign_out_pressed' },
    ]);
    assert.deepEqual(signed.commands, [{ kind: 'signOut' }]);
    assert.equal(signed.state.status, 'verified', 'the state changes when the server confirms the sign out');
  });

  it('a confirmed code moves the panel to verified and forgets the code', () => {
    const { commands, state } = run([
      { kind: 'address_changed', address: GOODOFF },
      { kind: 'code_changed', code: '123456' },
      { kind: 'confirm_pressed' },
      { kind: 'confirmed', address: 'bob@example.com' },
    ]);
    assert.deepEqual(commands[0], { kind: 'confirm', address: 'bob@example.com', code: '123456' });
    assert.equal(state.status, 'verified');
    assert.equal(state.code, '');
    assert.equal(state.notice, null);
    assert.equal(canRequest(state), true, 'another address can be verified from the same panel');
  });
});

describe('signing in with a password and setting one', () => {
  it('offers 2 ways in and remembers which one the person chose', () => {
    const { state } = run([{ kind: 'mode_changed', mode: 'password' }]);
    assert.equal(state.mode, 'password');
  });

  it('refuses to send a login without a password, so 1 empty press cannot burn a guess', () => {
    const { commands, state } = run([
      { kind: 'address_changed', address: GOODOFF },
      { kind: 'mode_changed', mode: 'password' },
      { kind: 'login_pressed' },
    ]);
    assert.deepEqual(commands, []);
    assert.equal(state.notice, 'invalid_credentials');
    assert.equal(canLogin(state), false);
  });

  it('sends the normalized address with the password exactly as typed, including a trailing space', () => {
    const { commands } = run([
      { kind: 'address_changed', address: `  ${GOODOFF}  ` },
      { kind: 'password_changed', password: 'space-matters- ' },
      { kind: 'login_pressed' },
    ]);
    assert.deepEqual(commands, [{ kind: 'login', address: 'bob@example.com', password: 'space-matters- ' }]);
  });

  it('a successful login marks the account verified and reports whether a password exists', () => {
    const { state } = run([{ kind: 'logged_in', passwordSet: true, role: 'admin' }]);
    assert.equal(state.status, 'verified');
    assert.equal(state.passwordSet, true);
    assert.equal(state.role, 'admin');
    assert.equal(mustSetPassword(state), false);
    assert.equal(state.password, '', 'the typed password is not kept around');
  });

  it('an account verified by code but without a password is flagged as needing one', () => {
    const { state } = run([
      { kind: 'session', verified: true, passwordSet: false, role: 'member' },
    ]);
    assert.equal(mustSetPassword(state), true);
    assert.equal(canSignOut(state), true);
  });

  it('a too short password is refused before it is sent, with its own reason', () => {
    const { commands, state } = run([
      { kind: 'session', verified: true, passwordSet: false, role: 'member' },
      { kind: 'new_password_changed', newPassword: 'short' },
      { kind: 'set_password_pressed' },
    ]);
    assert.deepEqual(commands, []);
    assert.deepEqual(state.notice, 'weak_password');
    assert.equal(passwordIsAcceptable('short'), false);
    assert.equal(passwordIsAcceptable('long-enough-and-blank-friendly'), true);
  });

  it('changing a password that exists must carry the current one, setting a first one must not', () => {
    const changing = run([
      { kind: 'session', verified: true, passwordSet: true, role: 'member' },
      { kind: 'new_password_changed', newPassword: 'brand-new-passw0rd' },
      { kind: 'set_password_pressed' },
    ]);
    assert.deepEqual(changing.commands, []);
    assert.deepEqual(changing.state.notice, 'invalid_credentials');

    const sending = run([
      { kind: 'session', verified: true, passwordSet: true, role: 'member' },
      { kind: 'current_changed', currentPassword: 'old-passw0rd-here' },
      { kind: 'new_password_changed', newPassword: 'brand-new-passw0rd' },
      { kind: 'set_password_pressed' },
    ]);
    assert.deepEqual(sending.commands, [
      { kind: 'setPassword', currentPassword: 'old-passw0rd-here', newPassword: 'brand-new-passw0rd' },
    ]);

    const firstTime = run([
      { kind: 'session', verified: true, passwordSet: false, role: 'member' },
      { kind: 'new_password_changed', newPassword: 'brand-new-passw0rd' },
      { kind: 'set_password_pressed' },
    ]);
    assert.deepEqual(firstTime.commands, [
      { kind: 'setPassword', currentPassword: null, newPassword: 'brand-new-passw0rd' },
    ]);
  });

  it('a stored password clears both draft fields and stops the request to set one', () => {
    const { state } = run([
      { kind: 'session', verified: true, passwordSet: false, role: 'member' },
      { kind: 'new_password_changed', newPassword: 'brand-new-passw0rd' },
      { kind: 'set_password_pressed' },
      { kind: 'password_stored', passwordSet: true },
    ]);
    assert.equal(state.passwordSet, true);
    assert.equal(state.newPassword, '');
    assert.equal(state.currentPassword, '');
    assert.equal(mustSetPassword(state), false);
    assert.equal(state.busy, 'none');
  });

  it('a refused password change leaves the drafts alone but releases the lock', () => {
    const { state } = run([
      { kind: 'session', verified: true, passwordSet: true, role: 'member' },
      { kind: 'current_changed', currentPassword: 'wrong-old-one-here' },
      { kind: 'new_password_changed', newPassword: 'brand-new-passw0rd' },
      { kind: 'set_password_pressed' },
      { kind: 'rejected', notice: 'invalid_credentials' },
    ]);
    assert.equal(state.busy, 'none');
    assert.equal(state.notice, 'invalid_credentials');
    assert.equal(state.newPassword, 'brand-new-passw0rd', 'the person does not have to retype what was not rejected');
    assert.equal(state.status, 'verified');
  });
});

describe('which account sections the page shows', () => {
  it('an unverified browser sees the way in and nothing else', () => {
    assert.deepEqual(accountSections({ ...initialVerificationState }), ['signIn']);
    assert.deepEqual(
      accountSections({ ...initialVerificationState, status: 'anonymous' }),
      ['signIn'],
    );
    assert.deepEqual(
      accountSections({ ...initialVerificationState, status: 'requested' }),
      ['signIn'],
    );
  });

  it('a verified account without a password sees exactly 1 demand, not a menu', () => {
    assert.deepEqual(
      accountSections({ ...initialVerificationState, status: 'verified', passwordSet: false, role: 'member' }),
      ['setPassword'],
    );
  });

  it('an account with a password manages itself, and the administrator block appears for nobody else', () => {
    assert.deepEqual(
      accountSections({ ...initialVerificationState, status: 'verified', passwordSet: true, role: 'member' }),
      ['managePassword', 'devices'],
    );
    assert.deepEqual(
      accountSections({ ...initialVerificationState, status: 'verified', passwordSet: true, role: 'admin' }),
      ['managePassword', 'devices', 'admin'],
    );
  });

  it('the administrator block never appears before a password exists', () => {
    const adminWithoutPassword = accountSections({
      ...initialVerificationState,
      status: 'verified',
      passwordSet: false,
      role: 'admin',
    });
    assert.equal(adminWithoutPassword.includes('admin'), false);
    assert.deepEqual(adminWithoutPassword, ['setPassword']);
  });
});
