import {
  ADDRESS_MAX_LENGTH,
  EPOCH_PATTERN,
  ID_PATTERN,
  MAX_RAW_MESSAGE_LENGTH,
  NAME_MAX_LENGTH,
  NAME_MIN_LENGTH,
  REJECT_LABEL,
  TEXT_MAX_LENGTH,
  VERIFY_CODE_PATTERN,
} from './protocol';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  ROOM_HANDLE_PATTERN,
  ROOM_NAME_MAX_LENGTH,
  ROOM_NAME_MIN_LENGTH,
  ROOM_VISIBILITIES,
} from './protocol';
import type { RoomVisibility } from './protocol';
import type { AuthFailure, RoomFailure, VerifyFailure } from './protocol';
import type {
  ChatEntry,
  ClientMessage,
  ClientMsgId,
  Epoch,
  Member,
  RejectCode,
  SelfIdentity,
  ServerMessage,
  SystemEntry,
} from './protocol';

export interface ParseFailure {
  code: RejectCode;
  message: string;
  clientMsgId?: ClientMsgId;
}

export type ParseOutcome =
  | { ok: true; message: ClientMessage }
  | { ok: false; failure: ParseFailure };

const C0_LOWER = 0x00;
const C0_UPPER = 0x1f;
const DEL = 0x7f;
const C1_LOWER = 0x80;
const C1_UPPER = 0x9f;
const TAB = 0x09;
const LF = 0x0a;

const ZERO_WIDTH_AND_BIDI = new Set([
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2061,
  0x2062, 0x2063, 0x2064, 0xfeff,
]);

function isDiscarded(codePoint: number, keepLineBreaks: boolean): boolean {
  if (ZERO_WIDTH_AND_BIDI.has(codePoint)) {
    return true;
  }
  if (codePoint >= C1_LOWER && codePoint <= C1_UPPER) {
    return true;
  }
  if (codePoint === DEL) {
    return true;
  }
  if (codePoint >= C0_LOWER && codePoint <= C0_UPPER) {
    return !(keepLineBreaks && (codePoint === TAB || codePoint === LF));
  }
  return false;
}

function stripInvisible(value: string, keepLineBreaks: boolean): string {
  let kept = '';
  for (const char of value) {
    const codePoint = char.codePointAt(0);
    if (codePoint === undefined || !isDiscarded(codePoint, keepLineBreaks)) {
      kept += char;
    }
  }
  return kept;
}

export function countChars(value: string): number {
  return Array.from(value).length;
}

export function truncateChars(value: string, limit: number): string {
  const chars = Array.from(value);
  return chars.length <= limit ? value : chars.slice(0, limit).join('');
}

export function normalizeName(value: string): string {
  return truncateChars(stripInvisible(value, false).replace(/\s+/g, ' ').trim(), NAME_MAX_LENGTH);
}

export function normalizeText(value: string): string {
  return stripInvisible(value.replace(/\r\n?/g, '\n'), true).trim();
}

function fail(code: RejectCode, clientMsgId?: ClientMsgId): ParseOutcome {
  const message = REJECT_LABEL[code];
  return clientMsgId === undefined
    ? { ok: false, failure: { code, message } }
    : { ok: false, failure: { code, message, clientMsgId } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCursor(source: Record<string, unknown>): { knownEpoch?: Epoch; knownSeq?: number } {
  const { knownEpoch, knownSeq } = source;
  if (typeof knownEpoch !== 'string' || !EPOCH_PATTERN.test(knownEpoch)) {
    return {};
  }
  if (typeof knownSeq !== 'number' || !Number.isSafeInteger(knownSeq) || knownSeq < 0) {
    return {};
  }
  return { knownEpoch, knownSeq };
}

function parseHello(source: Record<string, unknown>): ParseOutcome {
  const { tempId, name } = source;
  if (typeof tempId !== 'string' || !ID_PATTERN.test(tempId)) {
    return fail('invalid_temp_id');
  }
  if (typeof name !== 'string') {
    return fail('invalid_name');
  }
  const normalizedName = normalizeName(name);
  if (normalizedName.length === 0) {
    return fail('invalid_name');
  }
  return {
    ok: true,
    message: { type: 'hello', tempId, name: normalizedName, ...readCursor(source) },
  };
}

function parseChat(source: Record<string, unknown>): ParseOutcome {
  const { clientMsgId, text } = source;
  if (typeof clientMsgId !== 'string' || !ID_PATTERN.test(clientMsgId)) {
    return fail('invalid_type');
  }
  if (typeof text !== 'string') {
    return fail('invalid_text', clientMsgId);
  }
  const normalizedText = normalizeText(text);
  if (normalizedText.length === 0) {
    return fail('invalid_text', clientMsgId);
  }
  if (countChars(normalizedText) > TEXT_MAX_LENGTH) {
    return fail('text_too_long', clientMsgId);
  }
  return { ok: true, message: { type: 'chat', clientMsgId, text: normalizedText } };
}

function parsePing(source: Record<string, unknown>): ParseOutcome {
  const { sentAt } = source;
  if (typeof sentAt !== 'number' || !Number.isFinite(sentAt)) {
    return fail('invalid_type');
  }
  return { ok: true, message: { type: 'ping', sentAt } };
}

export function parseClientMessage(raw: string): ParseOutcome {
  if (raw.length > MAX_RAW_MESSAGE_LENGTH) {
    return fail('payload_too_large');
  }
  if (raw.length === 0) {
    return fail('invalid_json');
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return fail('invalid_json');
  }
  if (!isRecord(payload)) {
    return fail('invalid_json');
  }

  switch (payload['type']) {
    case 'hello':
      return parseHello(payload);
    case 'chat':
      return parseChat(payload);
    case 'ping':
      return parsePing(payload);
    default:
      return fail('invalid_type');
  }
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isMember(value: unknown): value is Member {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isString(value['id']) &&
    isString(value['name']) &&
    isNumber(value['joinedAt']) &&
    (value['verified'] === undefined || value['verified'] === true)
  );
}

function isMemberList(value: unknown): value is Member[] {
  return Array.isArray(value) && value.every(isMember);
}

function isChatEntry(value: unknown): value is ChatEntry {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isString(value['id']) &&
    isString(value['senderId']) &&
    isString(value['senderName']) &&
    isString(value['text']) &&
    isNumber(value['sentAt'])
  );
}

function isChatEntryList(value: unknown): value is ChatEntry[] {
  return Array.isArray(value) && value.every(isChatEntry);
}

function isSystemEntry(value: unknown): value is SystemEntry {
  if (!isRecord(value)) {
    return false;
  }
  const kind = value['kind'];
  return (
    isString(value['id']) &&
    isString(value['text']) &&
    isNumber(value['sentAt']) &&
    (kind === 'joined' || kind === 'left' || kind === 'notice')
  );
}

function isRejectCode(value: unknown): value is RejectCode {
  return isString(value) && value in REJECT_LABEL;
}

function parseSelf(value: unknown): SelfIdentity | null {
  if (!isRecord(value)) {
    return null;
  }
  const { id, tempId, name } = value;
  return isString(id) && isString(tempId) && isString(name) ? { id, tempId, name } : null;
}

function parseWelcome(source: Record<string, unknown>): ServerMessage | null {
  const { epoch, self, members, historyMode, history, serverTime } = source;
  if (!isString(epoch) || !isNumber(serverTime)) {
    return null;
  }
  if ((historyMode !== 'full' && historyMode !== 'delta') || !isChatEntryList(history)) {
    return null;
  }
  const identity = parseSelf(self);
  if (identity === null || !isMemberList(members)) {
    return null;
  }
  const roomName = source['roomName'];
  if (roomName !== undefined && !isString(roomName)) {
    return null;
  }
  return {
    type: 'welcome',
    epoch,
    self: identity,
    members,
    historyMode,
    history,
    serverTime,
    ...(roomName === undefined ? {} : { roomName }),
  };
}

function parseError(source: Record<string, unknown>): ServerMessage | null {
  const { code, message, clientMsgId } = source;
  if (!isRejectCode(code) || !isString(message)) {
    return null;
  }
  if (clientMsgId === undefined) {
    return { type: 'error', code, message };
  }
  return isString(clientMsgId) ? { type: 'error', code, message, clientMsgId } : null;
}

export function parseServerMessage(raw: string): ServerMessage | null {
  if (raw.length === 0 || raw.length > MAX_RAW_MESSAGE_LENGTH) {
    return null;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(payload)) {
    return null;
  }

  switch (payload['type']) {
    case 'welcome':
      return parseWelcome(payload);
    case 'chat':
      return isChatEntry(payload['entry']) ? { type: 'chat', entry: payload['entry'] } : null;
    case 'system':
      return isSystemEntry(payload['entry']) ? { type: 'system', entry: payload['entry'] } : null;
    case 'members':
      return isMemberList(payload['members']) ? { type: 'members', members: payload['members'] } : null;
    case 'error':
      return parseError(payload);
    case 'pong':
      return isNumber(payload['serverTime']) ? { type: 'pong', serverTime: payload['serverTime'] } : null;
    default:
      return null;
  }
}

const ADDRESS_LOCAL = "a-z0-9!#$%&'*+/=?^_`{|}~-";
const ADDRESS_PATTERN = new RegExp(
  `^[${ADDRESS_LOCAL}]+(?:\\.[${ADDRESS_LOCAL}]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$`,
);

export type HttpReject = VerifyFailure | AuthFailure | RoomFailure | 'invalid_request';

export type HttpOutcome<T> = { ok: true; value: T } | { ok: false; reason: HttpReject };

function containsUnsafeCodePoint(value: string): boolean {
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint <= C0_UPPER || codePoint === DEL || (codePoint >= C1_LOWER && codePoint <= C1_UPPER)) {
      return true;
    }
    if (ZERO_WIDTH_AND_BIDI.has(codePoint)) {
      return true;
    }
  }
  return false;
}

export function hasUnsafeCodePoint(value: string): boolean {
  return containsUnsafeCodePoint(value);
}

export type PasswordOutcome = { ok: true; value: string } | { ok: false; reason: HttpReject };

export function parsePassword(value: unknown): PasswordOutcome {
  if (typeof value !== 'string') {
    return { ok: false, reason: 'invalid_request' };
  }
  const length = countChars(value);
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
    return { ok: false, reason: 'weak_password' };
  }
  if (value.trim().length === 0 || containsUnsafeCodePoint(value)) {
    return { ok: false, reason: 'weak_password' };
  }
  return { ok: true, value };
}

export function normalizeAddress(value: string): string {
  return value.trim().toLowerCase();
}

export function parseAddress(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = normalizeAddress(value);
  if (normalized.length === 0 || countChars(normalized) > ADDRESS_MAX_LENGTH) {
    return null;
  }
  if (containsUnsafeCodePoint(normalized)) {
    return null;
  }
  return ADDRESS_PATTERN.test(normalized) ? normalized : null;
}

function recordOf(raw: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

export function parseRoomName(value: unknown): { ok: true; value: string } | { ok: false; reason: HttpReject } {
  if (typeof value !== 'string') {
    return { ok: false, reason: 'invalid_request' };
  }
  const name = stripInvisible(value, false).replace(/\s+/g, ' ').trim();
  const length = countChars(name);
  if (length < ROOM_NAME_MIN_LENGTH || length > ROOM_NAME_MAX_LENGTH) {
    return { ok: false, reason: 'invalid_request' };
  }
  if (containsUnsafeCodePoint(name)) {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: name };
}

export function parseLogin(raw: string): HttpOutcome<{ address: string; password: string }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const address = parseAddress(body['address']);
  if (address === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const password = body['password'];
  if (typeof password !== 'string') {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: { address, password } };
}

export function parsePasswordSet(
  raw: string,
): HttpOutcome<{ currentPassword: string | null; newPassword: string }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const current = body['currentPassword'];
  if (current !== undefined && current !== null && typeof current !== 'string') {
    return { ok: false, reason: 'invalid_request' };
  }
  const parsed = parsePassword(body['newPassword']);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason };
  }
  return {
    ok: true,
    value: { currentPassword: typeof current === 'string' ? current : null, newPassword: parsed.value },
  };
}

export const SESSION_HANDLE_LENGTH = 10;

export function parseSessionRevoke(raw: string): HttpOutcome<{ handle: string }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const handle = body['handle'];
  if (typeof handle !== 'string' || !/^[0-9a-fA-F]{10}$/.test(handle)) {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: { handle } };
}

export function parseNickname(value: unknown): { ok: true; value: string } | { ok: false; reason: HttpReject } {
  if (typeof value !== 'string') {
    return { ok: false, reason: 'invalid_request' };
  }
  const name = stripInvisible(value, false).replace(/\s+/g, ' ').trim();
  const length = countChars(name);
  if (length < NAME_MIN_LENGTH || length > NAME_MAX_LENGTH) {
    return { ok: false, reason: 'invalid_request' };
  }
  if (containsUnsafeCodePoint(name)) {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: name };
}

export function parseNicknameSet(raw: string): HttpOutcome<{ name: string }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const name = parseNickname(body['name']);
  return name.ok ? { ok: true, value: { name: name.value } } : name;
}

export function parseRoomHandle(raw: string): HttpOutcome<{ handle: string }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const handle = body['handle'];
  if (typeof handle !== 'string' || !ROOM_HANDLE_PATTERN.test(handle)) {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: { handle } };
}

export function parseRoomCreate(raw: string): HttpOutcome<{ name: string; visibility: RoomVisibility }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const name = parseRoomName(body['name']);
  if (!name.ok) {
    return name;
  }
  const visibility = body['visibility'];
  if (typeof visibility !== 'string' || !ROOM_VISIBILITIES.includes(visibility as RoomVisibility)) {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: { name: name.value, visibility: visibility as RoomVisibility } };
}

export function parseRoomRename(raw: string): HttpOutcome<{ handle: string; name: string }> {
  const parsed = parseRoomHandle(raw);
  if (!parsed.ok) {
    return parsed;
  }
  const name = parseRoomName(recordOf(raw)?.['name']);
  return name.ok ? { ok: true, value: { handle: parsed.value.handle, name: name.value } } : name;
}

export function parseRoomInvite(raw: string): HttpOutcome<{ handle: string; address: string }> {
  const parsed = parseRoomHandle(raw);
  if (!parsed.ok) {
    return parsed;
  }
  const address = parseAddress(recordOf(raw)?.['address']);
  return address === null ? { ok: false, reason: 'invalid_request' } : { ok: true, value: { handle: parsed.value.handle, address } };
}

export function parseAdminReset(raw: string): HttpOutcome<{ address: string }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const address = parseAddress(body['address']);
  if (address === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: { address } };
}

export function parseVerifyRequest(raw: string): HttpOutcome<{ address: string }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const address = parseAddress(body['address']);
  if (address === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: { address } };
}

export function parseVerifyConfirm(
  raw: string,
): HttpOutcome<{ address: string; code: string }> {
  const body = recordOf(raw);
  if (body === null) {
    return { ok: false, reason: 'invalid_request' };
  }
  const address = parseAddress(body['address']);
  const code = body['code'];
  if (address === null || typeof code !== 'string' || !VERIFY_CODE_PATTERN.test(code)) {
    return { ok: false, reason: 'invalid_request' };
  }
  return { ok: true, value: { address, code } };
}
