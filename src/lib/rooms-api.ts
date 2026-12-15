import {
  ROOM_CREATE_PATH,
  ROOM_DEACTIVATE_PATH,
  ROOM_INVITE_PATH,
  ROOM_LEAVE_PATH,
  ROOM_REACTIVATE_PATH,
  ROOM_RENAME_PATH,
  ROOM_UNINVITE_PATH,
  ROOMS_PATH,
} from '../../shared/protocol';
import type { RoomVisibility } from '../../shared/protocol';

export interface Reply {
  ok: boolean;
  status: number;
  body: unknown;
  reason: string | null;
}

export const REASON_LABEL: Record<string, string> = {
  invalid_request: '填寫的內容不合格式',
  forbidden: '要先登入',
  duplicate_name: '這個名字已經被別的房間用掉了',
  room_limit: '你的房間數量已達上限，先停用 1 間再建',
  not_owner: '只有房東能改這個房間',
  owner_cannot_leave: '房東離開會留下沒人開得了的房間，請改用停用',
  room_not_found: '這個房間不存在',
  room_deactivated: '這個房間已經停用',
  not_invited: '這個房間只開放給受邀的人',
  room_full: '這個房間已經滿了',
  sign_in_required: '這個房間要先登入才能進入',
  network: '連不到伺服端，確認它是否在跑',
  unexpected_answer: '伺服端回的不是房間資料。最常見的原因是開發代理沒有轉發這個路徑',
};

export function reasonLabel(reason: string | null): string {
  if (reason === null) {
    return '動作沒有成功';
  }
  return REASON_LABEL[reason] ?? reason;
}

const JSON_CONTENT_TYPE = /application\/json/i;

async function call(path: string, init: RequestInit = {}): Promise<Reply> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    return { ok: false, status: 0, body: null, reason: 'network' };
  }

  const text = await response.text();
  const type = response.headers.get('content-type') ?? '';
  if (text.length > 0 && !JSON_CONTENT_TYPE.test(type)) {
    // 開發代理沒轉發時會拿到頁面 HTML，那 1 定不是「連不到」，說謊的錯誤訊息會把人帶去錯方向。
    return { ok: false, status: response.status, body: null, reason: 'unexpected_answer' };
  }

  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      return { ok: false, status: response.status, body: null, reason: 'unexpected_answer' };
    }
  }

  const reason = typeof body === 'object' && body !== null
    ? (body as { reason?: unknown }).reason ?? null
    : null;
  return { ok: response.ok, status: response.status, body, reason: typeof reason === 'string' ? reason : null };
}

function post(path: string, payload: Record<string, unknown>): Promise<Reply> {
  return call(path, { method: 'POST', body: JSON.stringify(payload) });
}

export const roomsApi = {
  list: () => call(ROOMS_PATH),
  create: (name: string, visibility: RoomVisibility) => post(ROOM_CREATE_PATH, { name, visibility }),
  leave: (handle: string) => post(ROOM_LEAVE_PATH, { handle }),
  invite: (handle: string, address: string) => post(ROOM_INVITE_PATH, { handle, address }),
  uninvite: (handle: string, address: string) => post(ROOM_UNINVITE_PATH, { handle, address }),
  deactivate: (handle: string) => post(ROOM_DEACTIVATE_PATH, { handle }),
  reactivate: (handle: string) => post(ROOM_REACTIVATE_PATH, { handle }),
  rename: (handle: string, name: string) => post(ROOM_RENAME_PATH, { handle, name }),
};
