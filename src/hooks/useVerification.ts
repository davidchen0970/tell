import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ACCOUNT_LOGIN_PATH,
  ACCOUNT_PASSWORD_PATH,
  VERIFY_CONFIRM_PATH,
  VERIFY_REQUEST_PATH,
  VERIFY_SESSION_PATH,
} from '../../shared/protocol';
import {
  confirmEvent,
  loginEvent,
  parseJson,
  passwordStoredEvent,
  requestEvent,
  sessionEvent,
  signOutEvent,
} from '../lib/verification-transport';
import type { HttpReply } from '../lib/verification-transport';
import { createVerificationController, initialVerificationState } from '../lib/verification';
import type {
  SignInMode,
  VerificationCommand,
  VerificationEvent,
  VerificationState,
} from '../lib/verification';

export interface VerificationController {
  state: VerificationState;
  setAddress: (address: string) => void;
  setCode: (code: string) => void;
  setPasswordDraft: (password: string) => void;
  setCurrentDraft: (current: string) => void;
  setNewPasswordDraft: (password: string) => void;
  setMode: (mode: SignInMode) => void;
  request: () => void;
  confirm: () => void;
  login: () => void;
  savePassword: () => void;
  signOut: () => void;
}

async function call(path: string, init: RequestInit): Promise<HttpReply> {
  const response = await fetch(path, init);
  const raw = await response.text();
  return { status: response.status, body: raw.length === 0 ? null : parseJson(raw) };
}

export function useVerification(): VerificationController {
  const [state, setState] = useState<VerificationState>(initialVerificationState);
  const controllerRef = useRef(createVerificationController());
  const timersRef = useRef<number[]>([]);

  function dispatch(event: VerificationEvent): void {
    const commands = controllerRef.current.dispatch(event);
    setState(controllerRef.current.snapshot());
    for (const command of commands) {
      void run(command);
    }
  }

  async function run(command: VerificationCommand): Promise<void> {
    if (command.kind === 'wait') {
      const timer = window.setTimeout(() => {
        dispatch({ kind: 'limit_expired' });
      }, command.delayMs + 50);
      timersRef.current.push(timer);
      return;
    }

    let reply: HttpReply;
    try {
      if (command.kind === 'login') {
        reply = await call(ACCOUNT_LOGIN_PATH, {
          method: 'POST',
          body: JSON.stringify({ address: command.address, password: command.password }),
        });
        dispatch(loginEvent(reply));
        return;
      }
      if (command.kind === 'setPassword') {
        reply = await call(ACCOUNT_PASSWORD_PATH, {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: command.currentPassword,
            newPassword: command.newPassword,
          }),
        });
        dispatch(passwordStoredEvent(reply));
        return;
      }
      if (command.kind === 'signOut') {
        reply = await call(VERIFY_SESSION_PATH, { method: 'DELETE' });
        dispatch(signOutEvent(reply));
        return;
      }
      if (command.kind === 'request') {
        reply = await call(VERIFY_REQUEST_PATH, {
          method: 'POST',
          body: JSON.stringify({ address: command.address }),
        });
        dispatch(requestEvent(reply));
        return;
      }
      if (command.kind === 'confirm') {
        reply = await call(VERIFY_CONFIRM_PATH, {
          method: 'POST',
          body: JSON.stringify({ address: command.address, code: command.code }),
        });
        dispatch(confirmEvent(command.address, reply));
        return;
      }
      throw new Error('unreachable command');
    } catch {
      dispatch({ kind: 'transport_failed' });
    }
  }

  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  useEffect(() => {
    const timers = timersRef.current;
    let cancelled = false;

    call(VERIFY_SESSION_PATH, { method: 'GET' })
      .then((reply) => {
        if (!cancelled) {
          dispatchRef.current(sessionEvent(reply));
        }
      })
      .catch(() => {
        if (!cancelled) {
          dispatchRef.current({ kind: 'session', verified: false });
        }
      });

    return () => {
      cancelled = true;
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
      timers.length = 0;
    };
  }, []);

  return {
    state,
    setAddress: useCallback((address: string) => dispatchRef.current({ kind: 'address_changed', address }), []),
    setCode: useCallback((code: string) => dispatchRef.current({ kind: 'code_changed', code }), []),
    setPasswordDraft: useCallback(
      (password: string) => dispatchRef.current({ kind: 'password_changed', password }),
      [],
    ),
    setCurrentDraft: useCallback(
      (currentPassword: string) => dispatchRef.current({ kind: 'current_changed', currentPassword }),
      [],
    ),
    setNewPasswordDraft: useCallback(
      (newPassword: string) => dispatchRef.current({ kind: 'new_password_changed', newPassword }),
      [],
    ),
    setMode: useCallback((mode: SignInMode) => dispatchRef.current({ kind: 'mode_changed', mode }), []),
    request: useCallback(() => dispatchRef.current({ kind: 'request_pressed' }), []),
    confirm: useCallback(() => dispatchRef.current({ kind: 'confirm_pressed' }), []),
    login: useCallback(() => dispatchRef.current({ kind: 'login_pressed' }), []),
    savePassword: useCallback(() => dispatchRef.current({ kind: 'set_password_pressed' }), []),
    signOut: useCallback(() => dispatchRef.current({ kind: 'sign_out_pressed' }), []),
  };
}
