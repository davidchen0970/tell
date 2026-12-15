import {
  EPOCH_PATTERN,
  ID_PATTERN,
  MAX_RAW_MESSAGE_LENGTH,
  NAME_MAX_LENGTH,
  REJECT_LABEL,
  TEXT_MAX_LENGTH,
} from './protocol';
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
  return isString(value['id']) && isString(value['name']) && isNumber(value['joinedAt']);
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
  return { type: 'welcome', epoch, self: identity, members, historyMode, history, serverTime };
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
