import { useCallback, useEffect, useState } from 'react';
import { ACCOUNT_NICKNAME_PATH, VERIFY_SESSION_PATH } from '../../shared/protocol';
import type { AccountRole } from '../../shared/protocol';

export interface SessionInfo {
  loading: boolean;
  verified: boolean;
  nickname: string | null;
  passwordSet: boolean;
  role: AccountRole;
}

const unknown: SessionInfo = {
  loading: true,
  verified: false,
  nickname: null,
  passwordSet: false,
  role: 'member',
};

export function parseSession(body: unknown): SessionInfo {
  if (typeof body !== 'object' || body === null) {
    return { ...unknown, loading: false };
  }
  const record = body as Record<string, unknown>;
  const verified = record['verified'] === true;
  return {
    loading: false,
    verified,
    nickname: typeof record['nickname'] === 'string' && record['nickname'].length > 0 ? record['nickname'] : null,
    passwordSet: record['passwordSet'] === true,
    role: record['role'] === 'admin' ? 'admin' : 'member',
  };
}

export function useSession(watch: boolean): SessionInfo & { refresh: () => void } {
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
  }, [tick, watch]);

  return { ...info, refresh };
}

export async function saveNickname(name: string): Promise<{ ok: boolean; nickname: string | null; reason: string | null }> {
  try {
    const response = await fetch(ACCOUNT_NICKNAME_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return {
      ok: response.ok,
      nickname: typeof body?.['nickname'] === 'string' ? body['nickname'] : null,
      reason: typeof body?.['reason'] === 'string' ? body['reason'] : null,
    };
  } catch {
    return { ok: false, nickname: null, reason: 'network' };
  }
}
