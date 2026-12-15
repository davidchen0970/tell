import type { VerificationEvent, VerificationNotice } from './verification';

const NOTICES = new Set<VerificationNotice>([
  'invalid_address',
  'invalid_code',
  'invalid_request',
  'invalid_credentials',
  'rate_limited',
  'network',
  'weak_password',
  'forbidden',
]);

export interface HttpReply {
  status: number;
  body: unknown;
}

export const REQUEST_ACCEPTED = 202;
export const CONFIRM_ACCEPTED = 200;
export const SIGN_OUT_ACCEPTED = 204;
export const TOO_MANY_REQUESTS = 429;

const FALLBACK_LIMIT_MS = 60_000;

function noticeOf(value: unknown): VerificationNotice {
  return typeof value === 'string' && NOTICES.has(value as VerificationNotice)
    ? (value as VerificationNotice)
    : 'invalid_request';
}

function reasonOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null ? (body as { reason?: unknown }).reason : undefined;
}

function retryAfterOf(body: unknown): number {
  if (typeof body !== 'object' || body === null) {
    return FALLBACK_LIMIT_MS;
  }
  const value = (body as { retryAfterMs?: unknown }).retryAfterMs;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : FALLBACK_LIMIT_MS;
}

export function requestEvent(reply: HttpReply): VerificationEvent {
  if (reply.status === REQUEST_ACCEPTED) {
    return { kind: 'requested' };
  }
  if (reply.status === TOO_MANY_REQUESTS) {
    return { kind: 'limited', retryAfterMs: retryAfterOf(reply.body) };
  }
  return { kind: 'rejected', notice: noticeOf(reasonOf(reply.body)) };
}

export function confirmEvent(address: string, reply: HttpReply): VerificationEvent {
  if (reply.status === CONFIRM_ACCEPTED) {
    return { kind: 'confirmed', address };
  }
  return { kind: 'rejected', notice: noticeOf(reasonOf(reply.body)) };
}

export function signOutEvent(reply: HttpReply): VerificationEvent {
  return reply.status === SIGN_OUT_ACCEPTED
    ? { kind: 'session', verified: false }
    : { kind: 'rejected', notice: noticeOf(reasonOf(reply.body)) };
}

export function sessionEvent(reply: HttpReply): VerificationEvent {
  const verified =
    reply.status === CONFIRM_ACCEPTED
    && typeof reply.body === 'object'
    && reply.body !== null
    && (reply.body as { verified?: unknown }).verified === true;
  if (!verified) {
    return { kind: 'session', verified: false };
  }
  const body = (reply.body ?? {}) as { passwordSet?: unknown; role?: unknown };
  return {
    kind: 'session',
    verified: true,
    passwordSet: body.passwordSet === true,
    role: body.role === 'admin' ? 'admin' : 'member',
  };
}

export function loginEvent(reply: HttpReply): VerificationEvent {
  if (reply.status === CONFIRM_ACCEPTED) {
    const body = (reply.body ?? {}) as { passwordSet?: unknown; role?: unknown };
    return {
      kind: 'logged_in',
      passwordSet: body.passwordSet === true,
      role: body.role === 'admin' ? 'admin' : 'member',
    };
  }
  if (reply.status === TOO_MANY_REQUESTS) {
    return { kind: 'limited', retryAfterMs: retryAfterOf(reply.body) };
  }
  return { kind: 'rejected', notice: noticeOf(reasonOf(reply.body)) };
}

export function passwordStoredEvent(reply: HttpReply): VerificationEvent {
  if (reply.status === CONFIRM_ACCEPTED) {
    const body = (reply.body ?? {}) as { passwordSet?: unknown };
    return { kind: 'password_stored', passwordSet: body.passwordSet === true };
  }
  return { kind: 'rejected', notice: noticeOf(reasonOf(reply.body)) };
}

export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
