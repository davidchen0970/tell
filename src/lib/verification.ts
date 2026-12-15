import { VERIFY_CODE_LENGTH } from '../../shared/protocol';
import { parseAddress } from '../../shared/validate';

export type VerificationStatus = 'unknown' | 'anonymous' | 'requested' | 'submitting' | 'verified';

export type VerificationNotice =
  | 'invalid_address'
  | 'invalid_code'
  | 'invalid_request'
  | 'rate_limited'
  | 'network';

export type BusyAction = 'none' | 'request' | 'confirm' | 'sign_out';

export interface VerificationState {
  status: VerificationStatus;
  address: string;
  code: string;
  notice: VerificationNotice | null;
  retryAfterMs: number;
  busy: BusyAction;
}

export type VerificationCommand =
  | { kind: 'request'; address: string }
  | { kind: 'confirm'; address: string; code: string }
  | { kind: 'sign_out' }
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
  | { kind: 'session'; verified: boolean }
  | { kind: 'transport_failed' };

export const initialVerificationState: VerificationState = {
  status: 'unknown',
  address: '',
  code: '',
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
        return [{ kind: 'sign_out' }, ...replace({ busy: 'sign_out' })];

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
          status: state.status === 'submitting' ? 'requested' : state.status,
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
          notice: event.verified ? null : state.notice,
        });

      case 'transport_failed': {
        if (state.busy === 'confirm') {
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
