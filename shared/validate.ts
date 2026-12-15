import {
  EPOCH_PATTERN,
  ID_PATTERN,
  MAX_RAW_MESSAGE_LENGTH,
  NAME_MAX_LENGTH,
  REJECT_LABEL,
  TEXT_MAX_LENGTH,
} from './protocol';
import type { ClientMessage, ClientMsgId, Epoch, RejectCode } from './protocol';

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
