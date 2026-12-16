import { ACCOUNT_NICKNAME_PATH, ACCOUNT_PASSWORD_PATH, PASSWORD_MIN_LENGTH } from '../../shared/protocol';

const AUTH_REASON_LABEL: Record<string, string> = {
  weak_password: `密碼至少 ${String(PASSWORD_MIN_LENGTH)} 個字元`,
  invalid_credentials: '舊密碼不對，或這個帳號的密碼不對',
  invalid_request: '填寫的內容不合格式',
  forbidden: '這個動作需要有效的憑證',
  password_required: '這個帳號還沒有密碼，先設定密碼才能使用',
  name_taken: '這個名字已經登記在別的帳號上，換 1 個再用',
  network: '連不到伺服端，確認它是否在跑',
};

export function accountReasonLabel(reason: string | null): string {
  if (reason === null) {
    return '動作沒有成功';
  }
  return AUTH_REASON_LABEL[reason] ?? reason;
}

export interface AccountWrite {
  ok: boolean;
  status: number;
  reason: string | null;
}

async function write(path: string, payload: Record<string, unknown>): Promise<AccountWrite> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const reason = typeof body?.['reason'] === 'string' ? body['reason'] : null;
    return { ok: response.ok, status: response.status, reason };
  } catch {
    return { ok: false, status: 0, reason: 'network' };
  }
}

export function saveNickname(name: string): Promise<AccountWrite> {
  return write(ACCOUNT_NICKNAME_PATH, { name });
}

export function setPassword(newPassword: string, currentPassword?: string): Promise<AccountWrite> {
  return write(ACCOUNT_PASSWORD_PATH, {
    newPassword,
    ...(currentPassword === undefined ? {} : { currentPassword }),
  });
}
