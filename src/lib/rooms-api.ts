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
  network: '連不到伺服端',
};

export function reasonLabel(reason: string | null): string {
  if (reason === null) {
    return '動作沒有成功';
  }
  return REASON_LABEL[reason] ?? reason;
}

async function call(path: string, init: RequestInit = {}): Promise<Reply> {
  try {
    const response = await fetch(path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    });
    const text = await response.text();
    const body: unknown = text.length === 0 ? null : JSON.parse(text);
    const reason = typeof body === 'object' && body !== null
      ? (body as { reason?: unknown }).reason ?? null
      : null;
    return { ok: response.ok, status: response.status, body, reason: typeof reason === 'string' ? reason : null };
  } catch {
    return { ok: false, status: 0, body: null, reason: 'network' };
  }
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
