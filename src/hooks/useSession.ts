import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { VERIFY_SESSION_PATH } from '../../shared/protocol';
import type { AccountRole } from '../../shared/protocol';

export interface SessionInfo {
  loading: boolean;
  verified: boolean;
  passwordSet: boolean;
  role: AccountRole;
  nickname: string | null;
}

export type Session = SessionInfo & { refresh: () => void };

const unknown: SessionInfo = {
  loading: true,
  verified: false,
  passwordSet: false,
  role: 'member',
  nickname: null,
};

const SessionContext = createContext<Session | null>(null);

/**
 * Who this browser is, asked 1 time per page load and shared by everybody who reads it.
 *
 * The sharing is the point. The page decides 3 separate things from this answer - whether to draw a room
 * or the home page, whether the room list may be fetched, and whether a room link saved earlier is still
 * owed - and when each of those held its own copy, completing an account updated only the copy the home
 * page was reading. The visible result was a person who had done everything asked of them, sitting on the
 * home page with the room still in the address bar.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  return createElement(SessionContext.Provider, { value: useSessionFetch() }, children);
}

export function useSession(): Session {
  const value = useContext(SessionContext);
  if (value === null) {
    throw new Error(
      'useSession was read outside SessionProvider. The session is 1 answer shared on purpose: wrap the '
      + 'tree in the provider rather than handing this hook a second fetch of its own',
    );
  }
  return value;
}

function useSessionFetch(): Session {
  const [info, setInfo] = useState<SessionInfo>(unknown);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((current) => current + 1), []);

  useEffect(() => {
    let cancelled = false;
    fetch(VERIFY_SESSION_PATH)
      .then((response) => response.json().catch(() => null))
      .then((body: unknown) => {
        if (!cancelled) {
          setInfo(parseSession(body));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInfo({ ...unknown, loading: false });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [tick]);

  return { ...info, refresh };
}

function parseSession(body: unknown): SessionInfo {
  if (typeof body !== 'object' || body === null) {
    return { ...unknown, loading: false };
  }
  const record = body as Record<string, unknown>;
  if (record['verified'] !== true) {
    return { ...unknown, loading: false };
  }
  return {
    loading: false,
    verified: true,
    passwordSet: record['passwordSet'] === true,
    nickname: typeof record['nickname'] === 'string' && record['nickname'].length > 0 ? record['nickname'] : null,
    role: record['role'] === 'admin' ? 'admin' : 'member',
  };
}
