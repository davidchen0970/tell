import { useCallback, useEffect, useState } from 'react';
import {
  ACCOUNT_ADMIN_RESET_PATH,
  ACCOUNT_SESSION_REVOKE_PATH,
  ACCOUNT_SESSIONS_PATH,
} from '../../shared/protocol';

export interface CredentialRow {
  handle: string;
  createdAt: number;
  expiresAt: number;
  current: boolean;
}

export interface CredentialList {
  rows: CredentialRow[];
  loading: boolean;
  notice: string | null;
  refresh: () => void;
  revoke: (handle: string) => void;
  resetAddress: (address: string) => void;
  resetNotice: string | null;
}

interface SessionAnswer {
  sessions?: unknown;
  reason?: unknown;
}

function isRow(value: unknown): value is CredentialRow {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.handle === 'string'
    && typeof record.createdAt === 'number'
    && typeof record.expiresAt === 'number'
    && typeof record.current === 'boolean'
  );
}

export function useCredentials(active: boolean, isAdmin: boolean): CredentialList {
  const [rows, setRows] = useState<CredentialRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  const read = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(ACCOUNT_SESSIONS_PATH);
      const body = (await response.json().catch(() => ({}))) as SessionAnswer;
      const listed = Array.isArray(body.sessions) ? body.sessions.filter(isRow) : [];
      setRows(response.ok ? listed : []);
      setNotice(response.ok ? null : '讀取失敗');
    } catch {
      setRows([]);
      setNotice('讀取失敗');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) {
      setRows([]);
      setNotice(null);
      return;
    }
    void read();
  }, [active, read]);

  async function revoke(handle: string): Promise<void> {
    try {
      const response = await fetch(ACCOUNT_SESSION_REVOKE_PATH, {
        method: 'POST',
        body: JSON.stringify({ handle }),
      });
      const body = (await response.json().catch(() => ({}))) as { revoked?: unknown };
      if (!response.ok) {
        setNotice('撤銷失敗');
        return;
      }
      if (body.revoked !== true) {
        // 識別符受帳號約束，拿別人的來撤銷得到的是「沒撤銷任何東西」而不是錯誤。這句話要說出來，
        // 否則畫面上什麼都沒變，看起來像按鈕壞了。這裡也不重讀清單：重讀的成功路徑會把這句蓋掉。
        setNotice('那份憑證不屬於這個帳號，沒有撤銷任何東西');
        return;
      }
      setNotice(null);
      void read();
    } catch {
      setNotice('撤銷失敗');
    }
  }

  async function resetAddress(address: string): Promise<void> {
    if (!isAdmin) {
      return;
    }
    setResetNotice(null);
    try {
      const response = await fetch(ACCOUNT_ADMIN_RESET_PATH, {
        method: 'POST',
        body: JSON.stringify({ address }),
      });
      const body = (await response.json().catch(() => ({}))) as { cleared?: unknown; revoked?: unknown };
      setResetNotice(
        response.ok
          ? `已重設：密碼${body.cleared === true ? '已清除' : '本來就沒有'}，撤銷憑證 ${String(Number(body.revoked ?? 0))} 份`
          : '重設失敗：需要管理者權限，或地址不合法',
      );
    } catch {
      setResetNotice('重設失敗：連不上伺服端');
    }
  }

  return {
    rows,
    loading,
    notice,
    refresh: () => void read(),
    revoke: (handle) => void revoke(handle),
    resetAddress: (address) => void resetAddress(address),
    resetNotice,
  };
}
