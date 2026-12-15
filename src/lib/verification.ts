import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, VERIFY_CODE_LENGTH } from '../../shared/protocol';
import type { AccountRole } from '../../shared/protocol';
import { countChars } from '../../shared/validate';
import { parseAddress } from '../../shared/validate';

export type VerificationStatus = 'unknown' | 'anonymous' | 'requested' | 'submitting' | 'verified';

export type SignInMode = 'code' | 'password';

export type VerificationNotice =
  | 'invalid_address'
  | 'invalid_code'
  | 'invalid_request'
  | 'invalid_credentials'
  | 'rate_limited'
  | 'network'
  | 'weak_password'
  | 'forbidden';

export type BusyAction =
  | 'none'
  | 'request'
  | 'confirm'
  | 'login'
  | 'password'
  | 'sign_out';

export interface VerificationState {
  status: VerificationStatus;
  mode: SignInMode;
  address: string;
  code: string;
  password: string;
  currentPassword: string;
  newPassword: string;
  passwordSet: boolean;
  role: AccountRole | null;
  notice: VerificationNotice | null;
  retryAfterMs: number;
  busy: BusyAction;
}

export type VerificationCommand =
  | { kind: 'request'; address: string }
  | { kind: 'confirm'; address: string; code: string }
  | { kind: 'login'; address: string; password: string }
  | { kind: 'setPassword'; currentPassword: string | null; newPassword: string }
  | { kind: 'signOut' }
  | { kind: 'wait'; delayMs: number };

export type VerificationEvent =
  | { kind: 'address_changed'; address: string }
  | { kind: 'code_changed'; code: string }
  | { kind: 'request_pressed' }
  | { kind: 'confirm_pressed' }
  | { kind: 'sign_out_pressed' }
  | { kind: 'requested' }
  | { kind: 'confirmed'; address: string }
  | { kind: 'rejected'; notice: VerificationNotice }
  | { kind: 'limited'; retryAfterMs: number }
  | { kind: 'limit_expired' }
  | { kind: 'session'; verified: boolean; passwordSet?: boolean; role?: AccountRole }
  | { kind: 'logged_in'; passwordSet: boolean; role: AccountRole }
  | { kind: 'password_stored'; passwordSet: boolean }
  | { kind: 'mode_changed'; mode: SignInMode }
  | { kind: 'password_changed'; password: string }
  | { kind: 'current_changed'; currentPassword: string }
  | { kind: 'new_password_changed'; newPassword: string }
  | { kind: 'login_pressed' }
  | { kind: 'set_password_pressed' }
  | { kind: 'transport_failed' };

export const initialVerificationState: VerificationState = {
  status: 'unknown',
  mode: 'code',
  address: '',
  code: '',
  password: '',
  currentPassword: '',
  newPassword: '',
  passwordSet: false,
  role: null,
  notice: null,
  retryAfterMs: 0,
  busy: 'none',
};

export function codeIsComplete(code: string): boolean {
  return code.length === VERIFY_CODE_LENGTH && /^[0-9]+$/.test(code);
}

export function addressIsUsable(address: string): boolean {
  return parseAddress(address) !== null;
}

export function canRequest(state: VerificationState): boolean {
  return (
    state.busy === 'none'
    && state.retryAfterMs === 0
    && state.status !== 'submitting'
    && addressIsUsable(state.address)
  );
}

export function canConfirm(state: VerificationState): boolean {
  return (
    state.busy === 'none'
    && state.status !== 'submitting'
    && addressIsUsable(state.address)
    && codeIsComplete(state.code)
  );
}

export function canSignOut(state: VerificationState): boolean {
  return state.busy === 'none' && state.status === 'verified';
}

export function passwordIsAcceptable(password: string): boolean {
  const length = countChars(password);
  return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH && password.trim().length > 0;
}

export function mustSetPassword(state: VerificationState): boolean {
  return state.status === 'verified' && !state.passwordSet;
}

export function canLogin(state: VerificationState): boolean {
  return (
    state.busy === 'none'
    && state.status !== 'submitting'
    && addressIsUsable(state.address)
    && state.password.length > 0
  );
}

export function canSetPassword(state: VerificationState): boolean {
  return (
    state.busy === 'none'
    && state.status === 'verified'
    && passwordIsAcceptable(state.newPassword)
    && (state.passwordSet || state.currentPassword.length === 0
      ? true
      : state.currentPassword.length > 0)
  );
}

export type AccountSection = 'signIn' | 'setPassword' | 'managePassword' | 'devices' | 'admin';

export function accountSections(state: VerificationState): AccountSection[] {
  if (state.status !== 'verified') {
    return ['signIn'];
  }
  if (!state.passwordSet) {
    return ['setPassword'];
  }
  const sections: AccountSection[] = ['managePassword', 'devices'];
  if (state.role === 'admin') {
    sections.push('admin');
  }
  return sections;
}

export function createVerificationController() {
  let state: VerificationState = { ...initialVerificationState };

  function replace(patch: Partial<VerificationState>): VerificationCommand[] {
    state = { ...state, ...patch };
    return [];
  }

  function dispatch(event: VerificationEvent): VerificationCommand[] {
    switch (event.kind) {
      case 'address_changed':
        return replace({
          address: event.address,
          notice: state.notice === 'rate_limited' ? state.notice : null,
        });

      case 'code_changed':
        return replace({
          code: event.code.replace(/[^0-9]/g, '').slice(0, VERIFY_CODE_LENGTH),
          notice: state.notice === 'rate_limited' ? state.notice : null,
        });

      case 'request_pressed': {
        if (state.busy !== 'none') {
          return [];
        }
        const address = parseAddress(state.address);
        if (address === null) {
          return replace({ notice: 'invalid_address' });
        }
        if (state.retryAfterMs > 0) {
          return replace({ notice: 'rate_limited' });
        }
        return [
          { kind: 'request', address },
          ...replace({ busy: 'request', notice: null, address }),
        ];
      }

      case 'confirm_pressed': {
        if (state.busy !== 'none') {
          return [];
        }
        const address = parseAddress(state.address);
        if (address === null) {
          return replace({ notice: 'invalid_address' });
        }
        if (!codeIsComplete(state.code)) {
          return replace({ notice: 'invalid_code' });
        }
        return [
          { kind: 'confirm', address, code: state.code },
          ...replace({ busy: 'confirm', status: 'submitting', notice: null }),
        ];
      }

      case 'sign_out_pressed':
        if (state.busy !== 'none' || state.status !== 'verified') {
          return [];
        }
        return [{ kind: 'signOut' }, ...replace({ busy: 'sign_out' })];

      case 'mode_changed':
        return replace({ mode: event.mode, notice: null });

      case 'password_changed':
        return replace({ password: event.password, notice: null });

      case 'current_changed':
        return replace({ currentPassword: event.currentPassword, notice: null });

      case 'new_password_changed':
        return replace({ newPassword: event.newPassword, notice: null });

      case 'login_pressed': {
        if (state.busy !== 'none') {
          return [];
        }
        const address = parseAddress(state.address);
        if (address === null || state.password.length === 0) {
          return replace({ notice: address === null ? 'invalid_address' : 'invalid_credentials' });
        }
        return [
          { kind: 'login', address, password: state.password },
          ...replace({ busy: 'login', notice: null, address }),
        ];
      }

      case 'set_password_pressed': {
        if (state.busy !== 'none' || state.status !== 'verified') {
          return [];
        }
        if (!passwordIsAcceptable(state.newPassword)) {
          return replace({ notice: 'weak_password' });
        }
        if (state.passwordSet && state.currentPassword.length === 0) {
          return replace({ notice: 'invalid_credentials' });
        }
        const current = state.passwordSet ? state.currentPassword : null;
        return [
          { kind: 'setPassword', currentPassword: current, newPassword: state.newPassword },
          ...replace({ busy: 'password', notice: null }),
        ];
      }

      case 'logged_in':
        return replace({
          busy: 'none',
          status: 'verified',
          passwordSet: event.passwordSet,
          role: event.role,
          password: '',
          code: '',
          notice: null,
        });

      case 'password_stored':
        return replace({
          busy: 'none',
          passwordSet: event.passwordSet,
          currentPassword: '',
          newPassword: '',
          notice: null,
        });

      case 'requested':
        return replace({
          busy: 'none',
          status: state.status === 'verified' ? 'verified' : 'requested',
          notice: null,
        });

      case 'confirmed':
        return replace({
          busy: 'none',
          status: 'verified',
          address: event.address,
          code: '',
          notice: null,
          retryAfterMs: 0,
        });

      case 'rejected':
        return replace({
          busy: 'none',
          status: state.busy === 'confirm' && state.status === 'submitting' ? 'requested' : state.status,
          notice: event.notice,
        });

      case 'limited': {
        const delayMs = Math.max(0, Math.trunc(event.retryAfterMs));
        return [
          { kind: 'wait', delayMs },
          ...replace({
            busy: 'none',
            status: state.status === 'submitting' ? 'requested' : state.status,
            notice: 'rate_limited',
            retryAfterMs: event.retryAfterMs,
          }),
        ];
      }

      case 'limit_expired':
        return replace({ retryAfterMs: 0, notice: state.notice === 'rate_limited' ? null : state.notice });

      case 'session':
        return replace({
          status: event.verified ? 'verified' : 'anonymous',
          passwordSet: event.verified ? event.passwordSet === true : false,
          role: event.verified ? (event.role ?? 'member') : null,
          notice: event.verified ? null : state.notice,
        });

      case 'transport_failed': {
        if (state.busy === 'confirm' || state.busy === 'login' || state.busy === 'password') {
          return replace({ busy: 'none', status: 'requested', notice: 'network' });
        }
        return replace({ busy: 'none', notice: 'network' });
      }

      default:
        return [];
    }
  }

  return {
    dispatch,
    snapshot: (): VerificationState => state,
  };
}
