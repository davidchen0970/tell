export const NAME_MIN_LENGTH = 1;
export const NAME_MAX_LENGTH = 24;
export const TEXT_MAX_LENGTH = 1000;
export const HISTORY_LIMIT = 200;
export const MAX_RAW_MESSAGE_LENGTH = 8192;
export const MAX_FRAME_BYTES = 16 * 1024;
export const WS_PATH = '/ws';
export const DEV_HOST = '127.0.0.1';
export const DEV_PORT = 5173;
export const DEV_SAME_MACHINE_ORIGINS = [
  `http://localhost:${String(DEV_PORT)}`,
  `https://localhost:${String(DEV_PORT)}`,
  `http://127.0.0.1:${String(DEV_PORT)}`,
  `https://127.0.0.1:${String(DEV_PORT)}`,
];
export const ROOM_NAME_MIN_LENGTH = 1;
export const ROOM_NAME_MAX_LENGTH = 32;
export const ROOMS_PER_ACCOUNT = 20;
export const ROOM_MEMBERS_MAX = 50;
export const ROOM_HANDLE_BYTES = 8;

export const SYSTEM_ROOM_HANDLE = 'system';

export const SYSTEM_ROOM_NAME = '公共大廳';

export const ROOM_QUERY_PARAM = 'room';

export const ROOM_PATH_PREFIX = '/rooms';

export const ROOMS_PATH = '/rooms';
export const ROOM_CREATE_PATH = '/rooms/create';
export const ROOM_LEAVE_PATH = '/rooms/leave';
export const ROOM_INVITE_PATH = '/rooms/invite';
export const ROOM_UNINVITE_PATH = '/rooms/uninvite';
export const ROOM_DEACTIVATE_PATH = '/rooms/deactivate';
export const ROOM_REACTIVATE_PATH = '/rooms/reactivate';
export const ROOM_RENAME_PATH = '/rooms/rename';

export const ROOM_PATHS = [
  ROOMS_PATH,
  ROOM_CREATE_PATH,
  ROOM_LEAVE_PATH,
  ROOM_INVITE_PATH,
  ROOM_UNINVITE_PATH,
  ROOM_DEACTIVATE_PATH,
  ROOM_REACTIVATE_PATH,
  ROOM_RENAME_PATH,
];

export const ROOM_HANDLE_PATTERN = /^[A-Za-z0-9_-]{1,44}$/;

export type RoomVisibility = 'public' | 'link' | 'invite';

export const ROOM_VISIBILITIES: RoomVisibility[] = ['public', 'link', 'invite'];

export const VERIFY_PATH_PREFIX = '/verify';
export const ACCOUNT_PATH_PREFIX = '/account';
export const ACCOUNT_LOGIN_PATH = '/account/login';
export const ACCOUNT_PASSWORD_PATH = '/account/password';
export const ACCOUNT_ADMIN_RESET_PATH = '/account/admin/reset';
export const ACCOUNT_SESSIONS_PATH = '/account/sessions';
export const ACCOUNT_SESSION_REVOKE_PATH = '/account/sessions/revoke';

export const ACCOUNT_NICKNAME_PATH = '/account/nickname';
export const VERIFY_REQUEST_PATH = '/verify/request';
export const VERIFY_CONFIRM_PATH = '/verify/confirm';
export const VERIFY_SESSION_PATH = '/verify/session';
export const HELLO_TIMEOUT_MS = 16_000;
export const SERVER_PING_INTERVAL_MS = 30_000;
export const CLIENT_PING_INTERVAL_MS = 25_000;
export const RECONNECT_BASE_MS = 500;
export const RECONNECT_CAP_MS = 8_000;
export const RECONNECT_JITTER_MS = 250;
export const RATE_LIMIT_WINDOW_MS = 10_000;
export const ADDRESS_MAX_LENGTH = 254;
export const VERIFY_CODE_LENGTH = 6;
export const VERIFY_CODE_TTL_MS = 600_000;
export const VERIFY_MAX_ATTEMPTS = 5;
export const VERIFY_REQUEST_INTERVAL_MS = 60_000;
export const VERIFY_ADDRESS_HOURLY_LIMIT = 5;
export const VERIFY_SOURCE_HOURLY_LIMIT = 20;
export const VERIFY_WINDOW_MS = 3_600_000;
export const MAX_HTTP_BODY_BYTES = 4_096;
export const VERIFY_CODE_PATTERN = /^\d{6}$/;
export const SESSION_COOKIE_NAME = 'tell.session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
export const SESSION_BYTES = 32;
export const SESSION_MAX_PER_ADDRESS = 10;
export const RATE_LIMIT_MAX_MESSAGES = 20;
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const EPOCH_PATTERN = /^[A-Za-z0-9]{8}$/;

export type Epoch = string;
export type MemberId = string;
export type EntryId = string;
export type TempId = string;
export type ClientMsgId = string;

export type HistoryMode = 'full' | 'delta';

export type SystemKind = 'joined' | 'left' | 'notice';

export type RejectCode =
  | 'invalid_json'
  | 'invalid_type'
  | 'invalid_temp_id'
  | 'invalid_name'
  | 'invalid_text'
  | 'text_too_long'
  | 'payload_too_large'
  | 'not_identified'
  | 'rate_limited'
  | 'server_closing'
  | 'room_not_found'
  | 'room_deactivated'
  | 'not_invited'
  | 'room_full'
  | 'sign_in_required'
  | 'password_required';

export interface Member {
  id: MemberId;
  name: string;
  joinedAt: number;
  verified?: true;
}

export interface SelfIdentity {
  id: MemberId;
  tempId: TempId;
  name: string;
}

export interface ChatEntry {
  id: EntryId;
  senderId: MemberId;
  senderName: string;
  text: string;
  sentAt: number;
  clientMsgId?: ClientMsgId;
}

export interface SystemEntry {
  id: EntryId;
  kind: SystemKind;
  text: string;
  sentAt: number;
}

export interface HelloMessage {
  type: 'hello';
  tempId: TempId;
  name: string;
  knownEpoch?: Epoch;
  knownSeq?: number;
}

export interface ChatSend {
  type: 'chat';
  clientMsgId: ClientMsgId;
  text: string;
}

export interface PingMessage {
  type: 'ping';
  sentAt: number;
}

export type ClientMessage = HelloMessage | ChatSend | PingMessage;

export interface WelcomeMessage {
  type: 'welcome';
  epoch: Epoch;
  roomName?: string;
  self: SelfIdentity;
  members: Member[];
  historyMode: HistoryMode;
  history: ChatEntry[];
  serverTime: number;
}

export interface ChatBroadcast {
  type: 'chat';
  entry: ChatEntry;
}

export interface SystemBroadcast {
  type: 'system';
  entry: SystemEntry;
}

export interface MembersSnapshot {
  type: 'members';
  members: Member[];
}

export interface RejectMessage {
  type: 'error';
  code: RejectCode;
  message: string;
  clientMsgId?: ClientMsgId;
}

export interface PongMessage {
  type: 'pong';
  serverTime: number;
}

export type ServerMessage =
  | WelcomeMessage
  | ChatBroadcast
  | SystemBroadcast
  | MembersSnapshot
  | RejectMessage
  | PongMessage;

export type ClientMessageType = ClientMessage['type'];
export type ServerMessageType = ServerMessage['type'];

const EPOCH_SEPARATOR = '.';

export function composeEntryId(epoch: Epoch, seq: number): EntryId {
  return `${epoch}${EPOCH_SEPARATOR}${seq}`;
}

export function splitEntryId(id: EntryId): { epoch: Epoch; seq: number } | null {
  const at = id.indexOf(EPOCH_SEPARATOR);
  if (at <= 0) {
    return null;
  }
  const epoch = id.slice(0, at);
  const seq = Number(id.slice(at + EPOCH_SEPARATOR.length));
  if (!Number.isSafeInteger(seq) || seq < 0) {
    return null;
  }
  return { epoch, seq };
}

export function seqOf(id: EntryId): number {
  return splitEntryId(id)?.seq ?? -1;
}

export function epochOf(id: EntryId): Epoch | null {
  return splitEntryId(id)?.epoch ?? null;
}

export function isSameEpoch(a: EntryId, b: EntryId): boolean {
  const left = epochOf(a);
  return left !== null && left === epochOf(b);
}

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 512;

export type AuthFailure =
  | 'weak_password'
  | 'invalid_credentials'
  | 'password_required'
  | 'forbidden'
  | 'name_taken';

export type AccountRole = 'member' | 'admin';

export const LOGIN_MAX_FAILURES = 10;
export const LOGIN_WINDOW_MS = 900_000;

export type VerifyFailure = 'invalid_code' | 'rate_limited';

export type RoomFailure =
  | 'duplicate_name'
  | 'room_limit'
  | 'not_owner'
  | 'owner_cannot_leave'
  | 'room_not_found'
  | 'room_deactivated';

export const ROOM_FAILURE_LABEL: Record<RoomFailure, string> = {
  duplicate_name: '已經有 1 個房間用這個名字了',
  room_limit: `每個帳號最多 ${String(ROOMS_PER_ACCOUNT)} 個啟用中的房間`,
  not_owner: '只有房東能改這個房間',
  owner_cannot_leave: '房東離開會留下沒人開得了的房間，要關請用停用',
  room_not_found: '這個房間不存在',
  room_deactivated: '這個房間已經停用',
};

export const VERIFY_FAILURE_LABEL: Record<VerifyFailure, string> = {
  invalid_code: '驗證碼不正確或已失效',
  rate_limited: '申請太頻繁，請稍後再試',
};

export const REJECT_LABEL: Record<RejectCode, string> = {
  invalid_json: '收到的資料無法解析',
  invalid_type: '不支援的訊息種類',
  invalid_temp_id: '身分識別碼不合法',
  invalid_name: '名稱不合法',
  invalid_text: '訊息內容是空的',
  text_too_long: `訊息超過 ${TEXT_MAX_LENGTH} 字元上限`,
  payload_too_large: '訊息整體過大',
  not_identified: '尚未完成註冊',
  rate_limited: '送出太快，請稍後再試',
  server_closing: '伺服器即將關閉',
  room_not_found: '這個房間不存在',
  room_deactivated: '這個房間已經停用',
  not_invited: '這個房間只開放給受邀的人',
  room_full: '這個房間已經滿了',
  sign_in_required: '這個房間要先登入才能進入',
  password_required: '這個帳號還沒有密碼，先設定密碼才能使用',
};

export const TERMINAL_REJECT_CODES: RejectCode[] = [
  'password_required',
  'room_not_found',
  'room_deactivated',
  'not_invited',
  'room_full',
  'sign_in_required',
];
